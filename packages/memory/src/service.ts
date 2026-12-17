import { createHash } from 'node:crypto';
import { z } from 'zod';
import { MemoryInputSchema, MemoryVisibility, type Page } from '@nexora/contracts';
import {
  and, appendEvent, asc, desc, eq, memoryEntries as m, memoryRevisions as rev, sql,
  type DbOrTx,
} from '@nexora/database';
import { canDelete, canRead, canWrite, visibleTo } from './visibility';
import { MemoryError, type MemoryCtx, type MemoryEntryRow, type MemoryHit, type MemoryRevisionRow } from './types';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const MemoryWriteSchema = MemoryInputSchema.omit({ source: true }).extend({
  source: z.string().max(300).optional(),
  allowedAgentIds: z.array(z.string().uuid()).max(50).default([]),
});
export type MemoryWriteInput = z.input<typeof MemoryWriteSchema>;

export const MemoryPatchSchema = z.object({
  title: z.string().min(1).max(200).optional(),
  content: z.string().min(1).max(20000).optional(),
  tags: z.array(z.string().max(40)).max(20).optional(),
  visibility: MemoryVisibility.optional(),
  allowedAgentIds: z.array(z.string().uuid()).max(50).optional(),
  /** optimistic concurrency: the version the caller last saw; a mismatch raises version_conflict */
  expectedVersion: z.number().int().min(1).optional(),
}).strict();
export type MemoryPatch = z.input<typeof MemoryPatchSchema>;

/** sha256 over whitespace-normalised content (case preserved). Used for duplicate detection. */
export function contentHash(content: string): string {
  return createHash('sha256').update(content.normalize('NFC').replace(/\s+/g, ' ').trim()).digest('hex');
}

function parse<T>(schema: z.ZodType<T>, v: unknown): T {
  const r = schema.safeParse(v);
  if (!r.success) throw new MemoryError('invalid', r.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; '));
  return r.data;
}

const ev = (ctx: MemoryCtx) => ({ runId: ctx.runId ?? null, agentId: ctx.agentId ?? null, taskId: ctx.taskId ?? null, stepId: ctx.stepId ?? null });
const sim = (ctx: MemoryCtx) => ({ simulated: ctx.simulated ?? true });

/**
 * Create an entry (+ revision v1 + MEMORY_WRITTEN) atomically. If an entry with identical normalised content that the caller
 * may READ already exists, nothing is written and `duplicateOf` names it (entries invisible to the caller are never revealed:
 * they do not count as duplicates). A per-(workspace,hash) advisory lock makes concurrent identical writes converge on one row.
 */
export async function writeMemory(db: DbOrTx, ctx: MemoryCtx, input: MemoryWriteInput): Promise<{ entry: MemoryEntryRow; duplicateOf?: string }> {
  const v = parse(MemoryWriteSchema, input);
  const hash = contentHash(v.content);
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`mem:${ctx.workspaceId}:${hash}`}, 0))`);
    const [dup] = await tx.select().from(m)
      .where(and(visibleTo(ctx), eq(m.contentHash, hash), eq(m.deleted, false))).orderBy(asc(m.createdAt)).limit(1);
    if (dup) return { entry: dup, duplicateOf: dup.id };

    const [entry] = await tx.insert(m).values({
      workspaceId: ctx.workspaceId, title: v.title, content: v.content,
      authorAgentId: ctx.agentId ?? null, authorLabel: ctx.actorLabel,
      source: v.source ?? (ctx.agentId ? `agent:${ctx.agentId}` : 'operator'),
      taskId: ctx.taskId ?? null, runId: ctx.runId ?? null, tags: v.tags, visibility: v.visibility,
      allowedAgentIds: v.visibility === 'restricted' ? [...new Set(v.allowedAgentIds)] : [],
      contentHash: hash, version: 1,
    }).returning();
    await tx.insert(rev).values({
      memoryId: entry!.id, version: 1, title: entry!.title, content: entry!.content,
      editedByAgentId: ctx.agentId ?? null, editedByLabel: ctx.actorLabel, runId: ctx.runId ?? null,
    });
    await appendEvent(tx, ctx.workspaceId, { type: 'MEMORY_WRITTEN', ...ev(ctx),
      payload: { memoryId: entry!.id, title: entry!.title, version: 1, action: 'created', visibility: entry!.visibility } }, sim(ctx));
    return { entry: entry! };
  });
}

async function lockEntry(tx: DbOrTx, ctx: MemoryCtx, id: string): Promise<MemoryEntryRow> {
  if (!UUID_RE.test(id)) throw new MemoryError('not_found', 'memory entry not found');
  const [row] = await tx.select().from(m).where(and(eq(m.id, id), eq(m.workspaceId, ctx.workspaceId))).for('update');
  // not-found and not-visible are indistinguishable on purpose
  if (!row || row.deleted || !canRead(row, ctx)) throw new MemoryError('not_found', 'memory entry not found');
  return row;
}

/** Edit an entry: bumps version, appends a revision, emits MEMORY_WRITTEN. `expectedVersion` gives optimistic concurrency. */
export async function updateMemory(db: DbOrTx, ctx: MemoryCtx, id: string, patch: MemoryPatch): Promise<MemoryEntryRow> {
  const p = parse(MemoryPatchSchema, patch);
  return db.transaction(async (tx) => {
    const cur = await lockEntry(tx, ctx, id);
    if (!canWrite(cur, ctx)) throw new MemoryError('forbidden', 'not allowed to edit this memory entry');
    if (p.expectedVersion !== undefined && p.expectedVersion !== cur.version) {
      throw new MemoryError('version_conflict', `entry is at version ${cur.version}, caller expected ${p.expectedVersion}`, { currentVersion: cur.version, expectedVersion: p.expectedVersion });
    }
    // only the author or an operator may change who can see an entry
    if ((p.visibility !== undefined || p.allowedAgentIds !== undefined) && ctx.agentId && cur.authorAgentId !== ctx.agentId) {
      throw new MemoryError('forbidden', 'only the author or an operator may change visibility');
    }
    const title = p.title ?? cur.title; const content = p.content ?? cur.content;
    const visibility = p.visibility ?? cur.visibility;
    const allowed = visibility === 'restricted' ? [...new Set(p.allowedAgentIds ?? cur.allowedAgentIds)] : [];
    const version = cur.version + 1;
    const [next] = await tx.update(m).set({
      title, content, tags: p.tags ?? cur.tags, visibility, allowedAgentIds: allowed,
      contentHash: contentHash(content), version, updatedAt: sql`now()`,
    }).where(and(eq(m.id, id), eq(m.version, cur.version))).returning();
    if (!next) throw new MemoryError('version_conflict', 'concurrent modification', { currentVersion: cur.version });
    await tx.insert(rev).values({
      memoryId: id, version, title, content, editedByAgentId: ctx.agentId ?? null, editedByLabel: ctx.actorLabel, runId: ctx.runId ?? null,
    });
    await appendEvent(tx, ctx.workspaceId, { type: 'MEMORY_WRITTEN', ...ev(ctx),
      payload: { memoryId: id, title, version, action: 'updated', visibility } }, sim(ctx));
    return next;
  });
}

/** Soft delete: row stays (deleted=true) and all revisions are kept; it disappears from reads/search/graph. */
export async function deleteMemory(db: DbOrTx, ctx: MemoryCtx, id: string): Promise<{ id: string; deleted: true }> {
  return db.transaction(async (tx) => {
    const cur = await lockEntry(tx, ctx, id);
    if (!canDelete(cur, ctx)) throw new MemoryError('forbidden', 'only the author or an operator may delete this memory entry');
    await tx.update(m).set({ deleted: true, updatedAt: sql`now()` }).where(eq(m.id, id));
    await appendEvent(tx, ctx.workspaceId, { type: 'MEMORY_WRITTEN', ...ev(ctx),
      payload: { memoryId: id, title: cur.title, version: cur.version, action: 'deleted' } }, sim(ctx));
    return { id, deleted: true as const };
  });
}

export interface MemorySearchInput {
  query?: string; tags?: string[]; visibility?: MemoryVisibility; authorAgentId?: string;
  limit?: number; cursor?: string | null;
}

const encodeCursor = (o: number) => Buffer.from(JSON.stringify({ o })).toString('base64url');
function decodeCursor(c?: string | null): number {
  if (!c) return 0;
  try { const o = (JSON.parse(Buffer.from(c, 'base64url').toString()) as { o?: unknown }).o; if (Number.isSafeInteger(o) && (o as number) >= 0) return o as number; } catch { /* fallthrough */ }
  throw new MemoryError('invalid', 'invalid cursor');
}

/**
 * Full-text search (generated `search_tsv`, English config, websearch syntax so arbitrary user/agent text can never break the
 * query) ranked with ts_rank; without a query, newest first. Visibility is applied IN SQL. Agent callers append MEMORY_READ.
 */
export async function searchMemory(db: DbOrTx, ctx: MemoryCtx, input: MemorySearchInput = {}): Promise<Page<MemoryHit>> {
  const limit = Math.min(Math.max(Math.trunc(input.limit ?? 20), 1), 100);
  const offset = decodeCursor(input.cursor);
  const q = input.query?.trim() || undefined;
  const tsq = q ? sql`websearch_to_tsquery('english', ${q})` : null;
  const conds = [visibleTo(ctx), eq(m.deleted, false)];
  if (tsq) conds.push(sql`search_tsv @@ ${tsq}`);
  if (input.tags?.length) conds.push(sql`${m.tags} @> ${JSON.stringify(input.tags)}::jsonb`);
  if (input.visibility) conds.push(eq(m.visibility, input.visibility));
  if (input.authorAgentId) {
    if (!UUID_RE.test(input.authorAgentId)) throw new MemoryError('invalid', 'authorAgentId must be a uuid');
    conds.push(eq(m.authorAgentId, input.authorAgentId));
  }
  const where = and(...conds);
  const rank = tsq ? sql<number>`ts_rank(search_tsv, ${tsq})` : sql<number | null>`null`;
  const snippet = tsq ? sql<string>`ts_headline('english', ${m.content}, ${tsq}, 'StartSel=<<,StopSel=>>,MaxWords=30,MinWords=10,MaxFragments=1')` : sql<string | null>`null`;

  return db.transaction(async (tx) => {
    const rows = await tx.select({ e: m, rank, snippet }).from(m).where(where)
      .orderBy(...(tsq ? [desc(rank), desc(m.updatedAt), asc(m.id)] : [desc(m.updatedAt), asc(m.id)]))
      .limit(limit + 1).offset(offset);
    const [{ n } = { n: 0 }] = await tx.select({ n: sql<number>`count(*)::int` }).from(m).where(where);
    const page = rows.slice(0, limit);
    const items: MemoryHit[] = page.map((r) => ({ ...r.e, rank: r.rank === null ? null : Number(r.rank), snippet: r.snippet }));
    if (ctx.agentId) {
      await appendEvent(tx, ctx.workspaceId, { type: 'MEMORY_READ', ...ev(ctx),
        payload: { query: q ?? null, hits: items.length, memoryIds: items.slice(0, 50).map((i) => i.id) } }, sim(ctx));
    }
    return { items, nextCursor: rows.length > limit ? encodeCursor(offset + limit) : null, total: n };
  });
}

/** Fetch one entry; null if missing, deleted, or not visible to the caller. Agent reads append MEMORY_READ. */
export async function getMemory(db: DbOrTx, ctx: MemoryCtx, id: string): Promise<MemoryEntryRow | null> {
  if (!UUID_RE.test(id)) return null;
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(m).where(and(eq(m.id, id), visibleTo(ctx), eq(m.deleted, false)));
    if (!row) return null;
    if (ctx.agentId) await appendEvent(tx, ctx.workspaceId, { type: 'MEMORY_READ', ...ev(ctx), payload: { memoryId: id, hits: 1 } }, sim(ctx));
    return row;
  });
}

/** Revision history, oldest first (kept after soft delete). Not visibility-filtered: callers must gate access via getMemory first. */
export async function listRevisions(db: DbOrTx, id: string): Promise<MemoryRevisionRow[]> {
  if (!UUID_RE.test(id)) return [];
  return db.select().from(rev).where(eq(rev.memoryId, id)).orderBy(asc(rev.version));
}
