import { and, eq, inArray, sql, schema, type Db, type Job } from '@nexora/database';
import type { JobKind } from '@nexora/contracts';
import { claimDueSchedules, fireDedupeKey, getSchedule, recordScheduleOutcome } from '@nexora/scheduling';
import { expirePending } from '@nexora/policy-engine';
import { advanceRun } from './advance';
import { OrchestrationError, PreflightFailedError, WorkflowValidationError } from './errors';
import { executeStep } from './execute-step';
import { claimJobs, completeJob, enqueue, failJob, heartbeat, recoverExpiredLeases } from './queue';
import { cancelRun, runTask, startRunDetailed } from './runs';
import { failStepTx, lockRunAndStep } from './step-common';
import { findReleasedUnstartedTasks, moveTask } from './task-service';
import { resumeAfterApproval } from './tool-flow';
import { nowOf, retryOf, type EngineContext } from './types';
import { errMsg, sleep } from './util';

/** Raised for jobs that can never succeed (bad payload / unknown kind): the job goes straight to `failed`, no retries. */
export class PermanentJobError extends Error {
  constructor(message: string) { super(message); this.name = 'PermanentJobError'; }
}

const str = (v: unknown, what: string): string => {
  if (typeof v !== 'string' || !v) throw new PermanentJobError(`job payload is missing "${what}"`);
  return v;
};

/** Dispatch ONE claimed job. Throws on failure (the caller records it through failJob). */
export async function processJob(ctx: EngineContext, job: Job): Promise<void> {
  const p = (job.payload ?? {}) as Record<string, unknown>;
  switch (job.kind as JobKind) {
    case 'advance_run': await advanceRun(ctx, str(p.runId, 'runId')); return;
    case 'execute_step': await executeStep(ctx, str(p.stepId, 'stepId')); return;
    case 'resume_after_approval': await resumeAfterApproval(ctx, str(p.approvalId, 'approvalId')); return;
    case 'scheduler_fire': await fireSchedule(ctx, str(p.scheduleId, 'scheduleId'), str(p.fireAt, 'fireAt')); return;
    default: throw new PermanentJobError(`unknown job kind "${String(job.kind)}"`);
  }
}

/**
 * scheduler_fire: start the run for ONE claimed schedule occurrence. The occurrence timestamp is the run idempotency key, so a
 * re-delivered job (crash after the run was created) returns the existing run instead of starting a second one.
 */
async function fireSchedule(ctx: EngineContext, scheduleId: string, fireAt: string): Promise<void> {
  const sched = await getSchedule(ctx.db, scheduleId);
  if (!sched) return;
  const fire = new Date(fireAt);
  try {
    const { run, created } = await startRunDetailed(ctx.db, {
      workspaceId: sched.workspaceId, workflowId: sched.workflowId, inputs: (sched.inputs ?? {}) as Record<string, string>,
      trigger: 'schedule', scheduleId: sched.id, idempotencyKey: fireDedupeKey(sched.id, fire), openaiConfigured: Boolean(ctx.providers.openai),
    });
    if (created || sched.lastRunId !== run.id) await recordScheduleOutcome(ctx.db, sched.id, run.id, 'started', { now: nowOf(ctx) });
  } catch (e) {
    if (e instanceof PreflightFailedError || e instanceof WorkflowValidationError || (e instanceof OrchestrationError && (e.code === 'NOT_FOUND' || e.code === 'INVALID_INPUT'))) {
      await recordScheduleOutcome(ctx.db, sched.id, null, 'failed', { now: nowOf(ctx), detail: e.message.slice(0, 300) });
      return;
    }
    throw e;
  }
}

/* ------------------------------------------------------------------ job completion / dead letters */

/** A job exhausted its attempts: make sure the work it carried does not stay "running" forever. */
async function deadLetter(ctx: EngineContext, job: Job, error: string): Promise<void> {
  const p = (job.payload ?? {}) as Record<string, unknown>;
  ctx.logger.error('job failed permanently', { jobId: job.id, kind: job.kind, runId: job.runId ?? undefined, error });
  if (job.kind === 'execute_step' && typeof p.stepId === 'string' && job.runId) {
    await ctx.db.transaction(async (tx) => {
      const L = await lockRunAndStep(tx, job.runId!, p.stepId as string, ['ready', 'running', 'awaiting_approval', 'budget_blocked']);
      if (L) await failStepTx(tx, L.run, L.step, `execution job failed permanently: ${error.slice(0, 300)}`);
    });
  }
}

/** Process a claimed job and record the outcome (complete / retry with backoff / dead-letter). Never throws. */
export async function runClaimedJob(ctx: EngineContext, job: Job): Promise<'done' | 'retry' | 'failed' | 'lease_lost'> {
  const log = ctx.logger.child({ jobId: job.id, runId: job.runId ?? undefined, workerId: ctx.workerId });
  try {
    await processJob(ctx, job);
    const ok = await completeJob(ctx.db, job.id, ctx.workerId, nowOf(ctx));
    if (!ok) { log.warn('job lease was lost before completion; another worker owns it now', { kind: job.kind }); return 'lease_lost'; }
    return 'done';
  } catch (e) {
    const msg = errMsg(e);
    log.error('job failed', { kind: job.kind, attempt: job.attempts, err: e instanceof Error ? e : new Error(msg) });
    try {
      if (e instanceof PermanentJobError) {
        await ctx.db.update(schema.jobs).set({ status: 'failed', lastError: msg.slice(0, 2000), lockedBy: null, lockedUntil: null, finishedAt: nowOf(ctx) })
          .where(and(eq(schema.jobs.id, job.id), eq(schema.jobs.status, 'active'), eq(schema.jobs.lockedBy, ctx.workerId)));
        await deadLetter(ctx, job, msg);
        return 'failed';
      }
      const r = await failJob(ctx.db, job.id, msg, { baseMs: retryOf(ctx).baseMs, now: nowOf(ctx), workerId: ctx.workerId });
      if (r === 'failed') { await deadLetter(ctx, job, msg); return 'failed'; }
      return r === 'retry' ? 'retry' : 'lease_lost';
    } catch (e2) {
      log.error('could not record job failure', { err: e2 instanceof Error ? e2 : new Error(errMsg(e2)) });
      return 'failed';
    }
  }
}

/* ------------------------------------------------------------------ housekeeping tick */

export interface TickResult {
  leasesRecovered: number; leasesDeadLettered: number; approvalsExpired: number; approvalsWoken: number;
  schedulesClaimed: number; schedulesFired: number; tasksStarted: number;
}

/**
 * Re-enqueue the resume job for every DECIDED (approved / rejected / changes_requested / expired) tool approval whose step is
 * still waiting - covers an API crash between the decision and handleApprovalDecision, and approvals that expired by timeout
 * (expired == rejected). A 'cancelled' (cancel_run) decision whose run is still active cancels the run.
 */
export async function sweepDecidedApprovals(ctx: EngineContext, limit = 50): Promise<number> {
  const res = await ctx.db.execute(sql`
    select a.id, a.status, a.run_id from approval_requests a join run_steps s on s.id = a.step_id
    where a.kind = 'tool_call' and a.status <> 'pending' and s.status = 'awaiting_approval'
      and s.checkpoint->'pendingApproval'->>'approvalId' = a.id::text
    order by a.created_at limit ${limit}`);
  let n = 0;
  for (const r of res.rows as Array<{ id: string; status: string; run_id: string }>) {
    if (r.status === 'cancelled') { await cancelRun(ctx.db, r.run_id, 'approval decision: cancel run', { by: 'system' }); n++; continue; }
    const j = await enqueue(ctx.db, { kind: 'resume_after_approval', payload: { approvalId: r.id, runId: r.run_id }, runId: r.run_id, dedupeKey: `resume:${r.id}` });
    if (j) n++;
  }
  return n;
}

/** Tasks whose dependencies completed (released) but that never got a run (crash between release and start). */
export async function sweepReleasedTasks(ctx: EngineContext, limit = 20): Promise<number> {
  let n = 0;
  for (const t of await findReleasedUnstartedTasks(ctx.db, limit)) {
    try {
      const r = await runTask(ctx.db, { workspaceId: t.workspaceId, taskId: t.id, openaiConfigured: Boolean(ctx.providers.openai) });
      if (r.status === 'started') n++;
    } catch (e) {
      if (e instanceof PreflightFailedError || (e instanceof OrchestrationError && e.code !== 'INVALID_STATE')) {
        await moveTask(ctx.db, t.id, 'failed', { failureReason: errMsg(e).slice(0, 400) });
        ctx.logger.warn('released task cannot start; marked failed', { taskId: t.id, error: errMsg(e) });
      } else ctx.logger.warn('released task start failed', { taskId: t.id, error: errMsg(e) });
    }
  }
  return n;
}

/**
 * One scheduler / housekeeping pass (safe to run from every worker, concurrently):
 *  1. lease recovery (crashed workers' jobs go back to the queue / dead-letter)   2. approval expiry (+ wake the paused steps)
 *  3. due schedules: CLAIM + ENQUEUE in ONE transaction (SKIP LOCKED => each occurrence is claimed by exactly one scheduler;
 *     the scheduler_fire job's dedupe key + the run idempotency key make a re-delivery harmless)   4. released board tasks
 */
export async function engineTick(ctx: EngineContext, o: { scheduleLimit?: number } = {}): Promise<TickResult> {
  const now = nowOf(ctx);
  const out: TickResult = { leasesRecovered: 0, leasesDeadLettered: 0, approvalsExpired: 0, approvalsWoken: 0, schedulesClaimed: 0, schedulesFired: 0, tasksStarted: 0 };

  const rec = await recoverExpiredLeases(ctx.db, now);
  out.leasesRecovered = rec.requeued.length; out.leasesDeadLettered = rec.failed.length;
  for (const j of rec.failed) await deadLetter(ctx, j, j.lastError ?? 'lease expired');
  if (rec.requeued.length || rec.failed.length) ctx.logger.warn('recovered jobs from expired leases', { requeued: rec.requeued.length, failed: rec.failed.length });

  out.approvalsExpired = await expirePending(ctx.db, now);
  out.approvalsWoken = await sweepDecidedApprovals(ctx);

  const claimed = await ctx.db.transaction(async (tx) => {
    const cs = await claimDueSchedules(tx, now, o.scheduleLimit ?? 20);
    let fires = 0;
    for (const c of cs) for (const f of c.fires) {
      const j = await enqueue(tx, { kind: 'scheduler_fire', payload: { scheduleId: c.schedule.id, fireAt: f.toISOString() }, dedupeKey: fireDedupeKey(c.schedule.id, f) });
      if (j) fires++;
    }
    return { schedules: cs.length, fires };
  });
  out.schedulesClaimed = claimed.schedules; out.schedulesFired = claimed.fires;

  out.tasksStarted = await sweepReleasedTasks(ctx);
  return out;
}

/* ------------------------------------------------------------------ deterministic drain (tests / scripts) */

export interface RunUntilIdleOptions {
  /** stop after this many jobs (default 500) */
  maxJobs?: number;
  /** stop after this many ms of wall clock (default 30_000) */
  maxMs?: number;
  /** jobs claimed per round and processed concurrently (default 1 => fully sequential and deterministic) */
  concurrency?: number;
  /** when nothing is due, pull the earliest FUTURE queued job forward (skips retry backoff / scheduled delays). Default false. */
  fastForward?: boolean;
  /** run engineTick (lease recovery, approval expiry, schedules) whenever the queue is idle. Default true. */
  tick?: boolean;
  /** recover expired leases before starting (restart simulation). Default true. */
  recoverLeases?: boolean;
}
export interface RunUntilIdleResult { processed: number; failed: number; byKind: Record<string, number>; stoppedBy: 'idle' | 'maxJobs' | 'maxMs' }

export async function runUntilIdle(ctx: EngineContext, o: RunUntilIdleOptions = {}): Promise<RunUntilIdleResult> {
  const maxJobs = o.maxJobs ?? 500; const maxMs = o.maxMs ?? 30_000; const conc = Math.max(1, o.concurrency ?? 1);
  const t0 = Date.now();
  const res: RunUntilIdleResult = { processed: 0, failed: 0, byKind: {}, stoppedBy: 'idle' };
  if (o.recoverLeases !== false) await recoverExpiredLeases(ctx.db, nowOf(ctx));
  for (;;) {
    if (res.processed >= maxJobs) { res.stoppedBy = 'maxJobs'; return res; }
    if (Date.now() - t0 > maxMs) { res.stoppedBy = 'maxMs'; return res; }
    const jobs = await claimJobs(ctx.db, { workerId: ctx.workerId, limit: Math.min(conc, maxJobs - res.processed), leaseMs: ctx.leaseMs ?? 60_000, now: nowOf(ctx) });
    if (!jobs.length) {
      if (o.tick !== false) {
        const t = await engineTick(ctx);
        if (t.schedulesFired || t.approvalsWoken || t.tasksStarted || t.leasesRecovered) continue;
      }
      if (o.fastForward) {
        // pull the earliest queued job (backoff / delayed retry) to "now". No `run_at > now` guard: a job that became due while the
        // tick ran must still be picked up instead of ending the drain early.
        const moved = await ctx.db.execute(sql`
          update jobs set run_at = least(run_at, ${nowOf(ctx).toISOString()}::timestamptz)
          where id = (select id from jobs where status = 'queued' order by run_at, id limit 1)
          returning id`);
        if (moved.rows.length) continue;
      }
      return res;
    }
    const outcomes = await Promise.all(jobs.map((j) => runClaimedJob(ctx, j)));
    jobs.forEach((j, i) => { res.processed++; res.byKind[j.kind] = (res.byKind[j.kind] ?? 0) + 1; if (outcomes[i] === 'failed') res.failed++; });
  }
}

/* ------------------------------------------------------------------ long-running worker */

export interface WorkerLoopOptions {
  ctx: EngineContext;
  /** max jobs processed in parallel by this process (default 4) */
  concurrency?: number;
  /** idle poll interval (default 500ms) */
  pollMs?: number;
  /** scheduler / housekeeping interval (default 5000ms) */
  tickMs?: number;
  /** abort => graceful shutdown: stop claiming, let in-flight jobs finish (up to shutdownGraceMs) */
  signal?: AbortSignal;
  shutdownGraceMs?: number;
}
export interface WorkerLoopStats { processed: number; failed: number; ticks: number; drained: boolean }

function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (!signal) return sleep(ms);
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const t = setTimeout(() => { signal.removeEventListener('abort', done); resolve(); }, ms);
    const done = () => { clearTimeout(t); resolve(); };
    signal.addEventListener('abort', done, { once: true });
  });
}

export async function runWorkerLoop(o: WorkerLoopOptions): Promise<WorkerLoopStats> {
  const { ctx, signal } = o;
  const concurrency = Math.max(1, o.concurrency ?? 4); const pollMs = o.pollMs ?? 500; const tickMs = o.tickMs ?? 5_000;
  const leaseMs = ctx.leaseMs ?? 60_000; const grace = o.shutdownGraceMs ?? 30_000;
  const stats: WorkerLoopStats = { processed: 0, failed: 0, ticks: 0, drained: true };
  const inflight = new Set<Promise<void>>();
  let lastTick = 0;
  ctx.logger.info('worker loop started', { workerId: ctx.workerId, concurrency, pollMs, tickMs, leaseMs });

  const start = (job: Job) => {
    // lease heartbeat: keeps a long step from being "recovered" (and double-run) while this process is alive
    const hb = setInterval(() => {
      heartbeat(ctx.db, job.id, ctx.workerId, leaseMs).then((ok) => { if (!ok) ctx.logger.warn('lease lost', { jobId: job.id }); }, () => undefined);
    }, Math.max(250, Math.floor(leaseMs / 3)));
    hb.unref?.();
    const p: Promise<void> = runClaimedJob(ctx, job).then((r) => { stats.processed++; if (r === 'failed') stats.failed++; }, () => { stats.failed++; })
      .finally(() => { clearInterval(hb); inflight.delete(p); });
    inflight.add(p);
  };

  while (!signal?.aborted) {
    try {
      if (Date.now() - lastTick >= tickMs) {
        lastTick = Date.now(); stats.ticks++;
        try { await engineTick(ctx); } catch (e) { ctx.logger.error('tick failed', { err: e instanceof Error ? e : new Error(errMsg(e)) }); }
      }
      const free = concurrency - inflight.size;
      const claimed = free > 0 ? await claimJobs(ctx.db, { workerId: ctx.workerId, limit: free, leaseMs }) : [];
      for (const j of claimed) start(j);
      if (claimed.length > 0 && inflight.size < concurrency) continue;
      await Promise.race([abortableSleep(pollMs, signal), ...inflight]);
    } catch (e) {
      ctx.logger.error('worker loop error', { err: e instanceof Error ? e : new Error(errMsg(e)) });
      await abortableSleep(pollMs, signal);
    }
  }
  ctx.logger.info('worker shutting down: draining in-flight jobs', { inflight: inflight.size });
  if (inflight.size) {
    const drained = await Promise.race([Promise.allSettled([...inflight]).then(() => true), sleep(grace).then(() => false)]);
    stats.drained = drained;
    if (!drained) ctx.logger.warn('shutdown grace elapsed with jobs still running; their leases will expire and be recovered', { inflight: inflight.size });
  }
  ctx.logger.info('worker stopped', { ...stats });
  return stats;
}

export type { Db };
export { inArray };
