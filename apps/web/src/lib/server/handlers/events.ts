import { z } from 'zod';
import type { Logger } from '@nexora/observability';
import { EVENT_TYPES, SSE_EVENT_NAME, type ExecutionEvent } from '@nexora/contracts';
import { and, desc, asc, eq, gt, gte, inArray, lt, sql, schema, type Db } from '@nexora/database';
import { ssePollMs, sseHeartbeatMs, sseMaxMs } from '../env';
import { HttpError } from '../errors';
import { likeEscape, qBool, qCsv, qDate, qLimit, qText, UUID } from '../http';
import { toEvent } from '../dto';
import { withApi } from '../with-api';

const E = schema.executionEvents;

const ListQuery = z.object({
  type: qCsv.refine((v) => !v || v.every((t) => (EVENT_TYPES as readonly string[]).includes(t)), 'unknown event type'),
  agentId: UUID.optional(), agent: UUID.optional(), runId: UUID.optional(), run: UUID.optional(), taskId: UUID.optional(), task: UUID.optional(),
  q: qText, since: qDate, until: qDate, simulated: qBool, includeTotal: qBool, cursor: z.string().regex(/^\d{1,18}$/, 'cursor must be a global sequence number').optional(), limit: qLimit(50, 200),
});

/** GET /api/events — searchable audit log, newest first. Keyset cursor = globalSeq of the last item. */
export const listEvents = withApi<undefined, z.infer<typeof ListQuery>>(async ({ db, query, workspace }) => {
  const ws = await workspace();
  const conds = [eq(E.workspaceId, ws.id)];
  if (query.type?.length) conds.push(inArray(E.type, query.type));
  const agent = query.agentId ?? query.agent; if (agent) conds.push(eq(E.agentId, agent));
  const run = query.runId ?? query.run; if (run) conds.push(eq(E.runId, run));
  const task = query.taskId ?? query.task; if (task) conds.push(eq(E.taskId, task));
  if (query.since) conds.push(gte(E.ts, query.since));
  if (query.until) conds.push(lt(E.ts, query.until));
  if (query.simulated !== undefined) conds.push(eq(E.simulated, query.simulated));
  if (query.q) { const p = `%${likeEscape(query.q)}%`; conds.push(sql`(${E.type} ilike ${p} or ${E.payload}::text ilike ${p})`); }
  const where = and(...conds);
  const page = [...conds];
  if (query.cursor) page.push(lt(E.globalSeq, Number(query.cursor)));
  const rows = await db.select().from(E).where(and(...page)).orderBy(desc(E.globalSeq)).limit(query.limit + 1);
  const items = rows.slice(0, query.limit).map(toEvent);
  let total: number | undefined;
  if (query.includeTotal) { const [t] = await db.select({ n: sql<number>`count(*)::int` }).from(E).where(where); total = Number(t?.n ?? 0); }
  return { items, nextCursor: rows.length > query.limit ? String(items[items.length - 1]!.globalSeq) : null, ...(total !== undefined ? { total } : {}) };
}, { query: ListQuery });

/* ------------------------------------------------------------------ SSE */
const StreamQuery = z.object({
  after: z.coerce.number().int().min(0).optional(), runId: UUID.optional(), backlog: z.coerce.number().int().min(0).max(500).optional(),
});
const BATCH = 200;
const MAX_QUEUED_CHUNKS = 500;

interface StreamOpts { db: Db; workspaceId: string; after: number; runId?: string; signal: AbortSignal; log: Logger }

export function frame(e: ExecutionEvent): string {
  return `id: ${e.globalSeq}\nevent: ${SSE_EVENT_NAME}\ndata: ${JSON.stringify(e)}\n\n`;
}

/**
 * Backlog after `after`, then live: polls global_seq every NEXORA_SSE_POLL_MS (default 500). Heartbeat comment every 15s, bounded batches,
 * ends after NEXORA_SSE_MAX_MS (clients reconnect with Last-Event-ID, which also re-checks their session), stops on abort/cancel.
 */
export function eventStream(o: StreamOpts): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  let closed = false; let after = o.after;
  let poll: ReturnType<typeof setTimeout> | undefined; let hb: ReturnType<typeof setInterval> | undefined; let maxT: ReturnType<typeof setTimeout> | undefined;
  let ctl: ReadableStreamDefaultController<Uint8Array> | undefined;

  const close = () => {
    if (closed) return; closed = true;
    clearTimeout(poll); clearInterval(hb); clearTimeout(maxT);
    o.signal.removeEventListener('abort', close);
    try { ctl?.close(); } catch { /* already closed */ }
  };
  const send = (s: string) => {
    if (closed || !ctl) return;
    if (ctl.desiredSize !== null && ctl.desiredSize < -MAX_QUEUED_CHUNKS) { o.log.warn('closing slow SSE consumer'); close(); return; }
    try { ctl.enqueue(enc.encode(s)); } catch { close(); }
  };

  const tick = async () => {
    if (closed) return;
    try {
      for (;;) {
        const conds = [eq(E.workspaceId, o.workspaceId), gt(E.globalSeq, after)];
        if (o.runId) conds.push(eq(E.runId, o.runId));
        const rows = await o.db.select().from(E).where(and(...conds)).orderBy(asc(E.globalSeq)).limit(BATCH);
        if (closed) return;
        for (const r of rows) send(frame(toEvent(r)));
        if (rows.length) after = rows[rows.length - 1]!.globalSeq;
        if (rows.length < BATCH) break;
      }
    } catch (e) {
      o.log.warn('SSE poll failed; closing stream', { err: e instanceof Error ? e : new Error(String(e)) });
      send('event: error\ndata: {"code":"STREAM_ERROR"}\n\n');
      close(); return;
    }
    if (!closed) poll = setTimeout(() => void tick(), ssePollMs());
  };

  return new ReadableStream<Uint8Array>({
    start(controller) {
      ctl = controller;
      if (o.signal.aborted) { close(); return; }
      o.signal.addEventListener('abort', close, { once: true });
      send('retry: 3000\n\n: connected\n\n');
      hb = setInterval(() => send(': heartbeat\n\n'), sseHeartbeatMs());
      maxT = setTimeout(() => { send('event: end\ndata: {"reason":"max-duration"}\n\n'); close(); }, sseMaxMs());
      void tick();
    },
    cancel() { close(); },
  });
}

/** GET /api/events/stream?after=<globalSeq>&runId=&backlog=N — Server-Sent Events (`event: nexora`, `id: <globalSeq>`); honours Last-Event-ID. */
export const eventsStream = withApi<undefined, z.infer<typeof StreamQuery>>(async ({ req, db, query, workspace, log }) => {
  const ws = await workspace();
  let after = query.after;
  if (after === undefined) {
    const h = req.headers.get('last-event-id');
    if (h !== null && h !== '') { const n = Number(h); if (!Number.isSafeInteger(n) || n < 0) throw new HttpError(400, 'INVALID_CURSOR', 'invalid Last-Event-ID'); after = n; }
  }
  if (after === undefined) {
    // no cursor: live only (optionally the last ~N events)
    const [m] = await db.select({ max: sql<number>`coalesce(max(${E.globalSeq}), 0)::bigint` }).from(E).where(eq(E.workspaceId, ws.id));
    after = Math.max(0, Number(m?.max ?? 0) - (query.backlog ?? 0));
  }
  const body = eventStream({ db, workspaceId: ws.id, after, runId: query.runId, signal: req.signal, log });
  return new Response(body, { status: 200, headers: {
    'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache, no-transform', connection: 'keep-alive', 'x-accel-buffering': 'no',
  } });
}, { query: StreamQuery, rateLimit: false });
