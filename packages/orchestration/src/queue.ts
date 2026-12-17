import { and, eq, inArray, sql, schema, type DbOrTx, type Job } from '@nexora/database';
import { toDate } from './util';
import type { JobKind } from '@nexora/contracts';

export interface EnqueueInput {
  kind: JobKind; payload: Record<string, unknown>; runId?: string | null;
  /** at most ONE queued-or-active job may carry a given key (partial unique index); a duplicate enqueue returns null */
  dedupeKey?: string | null; runAt?: Date; maxAttempts?: number;
}

/** Insert a job. Returns null when a queued/active job with the same dedupeKey already exists. */
export async function enqueue(db: DbOrTx, i: EnqueueInput): Promise<Job | null> {
  const [row] = await db.insert(schema.jobs).values({
    kind: i.kind, payload: i.payload, runId: i.runId ?? null, dedupeKey: i.dedupeKey ?? null,
    runAt: i.runAt ?? new Date(), ...(i.maxAttempts ? { maxAttempts: i.maxAttempts } : {}),
  }).onConflictDoNothing().returning();
  return row ?? null;
}

function rowToJob(r: Record<string, unknown>): Job {
  return {
    id: r.id as string, kind: r.kind as string, payload: (r.payload ?? {}) as Record<string, unknown>, runId: (r.run_id as string | null) ?? null,
    dedupeKey: (r.dedupe_key as string | null) ?? null, status: r.status as string, attempts: Number(r.attempts), maxAttempts: Number(r.max_attempts),
    runAt: toDate(r.run_at), lockedBy: (r.locked_by as string | null) ?? null, lockedUntil: toDate(r.locked_until, true),
    lastError: (r.last_error as string | null) ?? null, createdAt: toDate(r.created_at), finishedAt: toDate(r.finished_at, true),
  };
}

export interface ClaimInput { workerId: string; limit: number; leaseMs: number; now?: Date; kinds?: JobKind[] }

/**
 * Atomic claim: ONE statement `UPDATE ... WHERE id IN (SELECT ... FOR UPDATE SKIP LOCKED)` moves due queued jobs to `active`,
 * stamps the lease (locked_by / locked_until) and increments attempts. Two concurrent callers can never receive the same job.
 */
export async function claimJobs(db: DbOrTx, i: ClaimInput): Promise<Job[]> {
  if (!Number.isInteger(i.limit) || i.limit <= 0) return [];
  const now = i.now ?? new Date();
  const until = new Date(now.getTime() + i.leaseMs);
  const kindFilter = i.kinds?.length ? sql`and kind in (${sql.join(i.kinds.map((k) => sql`${k}`), sql`, `)})` : sql``;
  const res = await db.execute(sql`
    update jobs set status = 'active', locked_by = ${i.workerId}, locked_until = ${until.toISOString()}::timestamptz, attempts = attempts + 1
    where id in (
      select id from jobs where status = 'queued' and run_at <= ${now.toISOString()}::timestamptz ${kindFilter}
      order by run_at, created_at, id limit ${i.limit} for update skip locked
    ) returning *`);
  return (res.rows as Array<Record<string, unknown>>).map(rowToJob).sort((a, b) => a.runAt.getTime() - b.runAt.getTime() || a.createdAt.getTime() - b.createdAt.getTime());
}

/** Extend the lease of a job this worker still owns. Returns false when the lease was lost (expired and re-claimed / completed). */
export async function heartbeat(db: DbOrTx, jobId: string, workerId: string, leaseMs: number, now: Date = new Date()): Promise<boolean> {
  const rows = await db.update(schema.jobs).set({ lockedUntil: new Date(now.getTime() + leaseMs) })
    .where(and(eq(schema.jobs.id, jobId), eq(schema.jobs.status, 'active'), eq(schema.jobs.lockedBy, workerId))).returning({ id: schema.jobs.id });
  return rows.length === 1;
}
export const extendLease = heartbeat;

/** active -> done. Only the current lease holder can complete (a zombie whose lease expired is ignored). */
export async function completeJob(db: DbOrTx, jobId: string, workerId?: string, now: Date = new Date()): Promise<boolean> {
  const rows = await db.update(schema.jobs).set({ status: 'done', lockedBy: null, lockedUntil: null, finishedAt: now })
    .where(and(eq(schema.jobs.id, jobId), eq(schema.jobs.status, 'active'), ...(workerId ? [eq(schema.jobs.lockedBy, workerId)] : []))).returning({ id: schema.jobs.id });
  return rows.length === 1;
}

export const DEFAULT_RETRY = { baseMs: 1_000, maxAttempts: 4 } as const;
export const backoffMs = (attempt: number, baseMs: number, capMs = 5 * 60_000) => Math.min(capMs, baseMs * 2 ** Math.max(0, attempt - 1));

export interface FailOptions { baseMs?: number; now?: Date; workerId?: string }
/**
 * Record a failure. attempts < maxAttempts => back to `queued` with exponential backoff (run_at in the future);
 * otherwise terminal `failed`. Returns the resulting status (or null if the job was not active / not owned).
 */
export async function failJob(db: DbOrTx, jobId: string, error: string, opts: FailOptions = {}): Promise<'retry' | 'failed' | null> {
  const now = opts.now ?? new Date(); const base = opts.baseMs ?? DEFAULT_RETRY.baseMs;
  return db.transaction(async (tx) => {
    const [j] = await tx.select().from(schema.jobs).where(eq(schema.jobs.id, jobId)).for('update');
    if (!j || j.status !== 'active' || (opts.workerId && j.lockedBy !== opts.workerId)) return null;
    const msg = error.slice(0, 2000);
    if (j.attempts >= j.maxAttempts) {
      await tx.update(schema.jobs).set({ status: 'failed', lastError: msg, lockedBy: null, lockedUntil: null, finishedAt: now }).where(eq(schema.jobs.id, jobId));
      return 'failed';
    }
    await tx.update(schema.jobs).set({ status: 'queued', lastError: msg, lockedBy: null, lockedUntil: null, runAt: new Date(now.getTime() + backoffMs(j.attempts, base)) })
      .where(eq(schema.jobs.id, jobId));
    return 'retry';
  });
}

export interface RecoveredJobs { requeued: Job[]; failed: Job[] }
/**
 * Restart recovery: active jobs whose lease expired belong to a dead worker. They go back to `queued` (attempts already
 * counted by the claim) or, once maxAttempts is used up, to `failed`. Idempotent and safe to call from every worker.
 */
export async function recoverExpiredLeases(db: DbOrTx, now: Date = new Date()): Promise<RecoveredJobs> {
  const res = await db.execute(sql`
    update jobs set
      status = case when attempts >= max_attempts then 'failed' else 'queued' end,
      locked_by = null, locked_until = null, last_error = 'lease expired (worker presumed dead)',
      finished_at = case when attempts >= max_attempts then ${now.toISOString()}::timestamptz else null end
    where status = 'active' and locked_until is not null and locked_until < ${now.toISOString()}::timestamptz
    returning *`);
  const jobs = (res.rows as Array<Record<string, unknown>>).map(rowToJob);
  return { requeued: jobs.filter((j) => j.status === 'queued'), failed: jobs.filter((j) => j.status === 'failed') };
}

/** Cancel queued (not yet claimed) jobs of a run. Active jobs finish on their own and re-check run status. */
export async function cancelQueuedJobs(db: DbOrTx, runId: string, now: Date = new Date()): Promise<number> {
  const rows = await db.update(schema.jobs).set({ status: 'done', lastError: 'cancelled: run cancelled', finishedAt: now })
    .where(and(eq(schema.jobs.runId, runId), inArray(schema.jobs.status, ['queued']))).returning({ id: schema.jobs.id });
  return rows.length;
}

export async function queueStats(db: DbOrTx): Promise<{ queued: number; active: number; done: number; failed: number; dueNow: number }> {
  const res = await db.execute(sql`select status, count(*)::int as n, count(*) filter (where status = 'queued' and run_at <= now())::int as due from jobs group by status`);
  const out = { queued: 0, active: 0, done: 0, failed: 0, dueNow: 0 };
  for (const r of res.rows as Array<{ status: 'queued' | 'active' | 'done' | 'failed'; n: number; due: number }>) { out[r.status] = Number(r.n); out.dueNow += Number(r.due); }
  return out;
}
