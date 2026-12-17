import { and, appendEvent, asc, eq, isNotNull, lte, schedules, type DbOrTx, type Schedule } from '@nexora/database';
import { MISSED_RUN_POLICIES, type MissedRunPolicy } from '@nexora/contracts';
import { CronError, nextOccurrence, occurrencesAfter, planFires, validateCron } from './cron';

/** How long a claim stays marked in-flight (informational lease; exclusivity comes from the row lock + advanced next_run_at). */
export const CLAIM_TTL_MS = 5 * 60_000;

export class ScheduleValidationError extends Error { constructor(msg: string) { super(msg); this.name = 'ScheduleValidationError'; } }

export interface ClaimedSchedule {
  /** the row AFTER the claim (nextRunAt already advanced) */
  schedule: Schedule;
  /** occurrences to start runs for, oldest first */
  fires: Date[];
  /** late occurrences (see planFires); informational */
  missed: Date[];
  /** nextRunAt before the claim */
  previousNextRunAt: Date;
}

/** Stable per-occurrence key; pass as the job/run dedupeKey so a re-delivered claim can never start the same occurrence twice. */
export const fireDedupeKey = (scheduleId: string, fire: Date) => `schedule:${scheduleId}:${fire.toISOString()}`;

/**
 * Atomically claim due schedules. SELECT ... FOR UPDATE SKIP LOCKED inside one transaction, then advance next_run_at per the
 * missed-run policy, so concurrent schedulers can never fire the same occurrence (a second caller either skips the locked
 * row or re-reads the already advanced next_run_at). Pass a transaction as `db` to make claim + enqueue atomic; with a plain
 * Db handle claiming is at-most-once (a crash after the claim loses those fires, by design for the 'skip' policy).
 * Appends SCHEDULE_MISSED (runId null) in the same transaction when late occurrences were detected.
 */
export async function claimDueSchedules(db: DbOrTx, now: Date, limit: number): Promise<ClaimedSchedule[]> {
  if (!Number.isInteger(limit) || limit <= 0) return [];
  return db.transaction(async (tx) => {
    const due = await tx.select().from(schedules)
      .where(and(eq(schedules.enabled, true), isNotNull(schedules.nextRunAt), lte(schedules.nextRunAt, now)))
      .orderBy(asc(schedules.nextRunAt), asc(schedules.id)).limit(limit).for('update', { skipLocked: true });
    const out: ClaimedSchedule[] = [];
    for (const row of due) {
      let plan;
      try { plan = planFires({ cron: row.cron, timezone: row.timezone, missedRunPolicy: row.missedRunPolicy, nextRunAt: row.nextRunAt }, now); }
      catch (e) {
        // an invalid stored schedule must not wedge the scheduler: disable it and record why
        const [d] = await tx.update(schedules).set({ enabled: false, nextRunAt: null, lastOutcome: `invalid: ${(e as Error).message}`.slice(0, 500), updatedAt: now }).where(eq(schedules.id, row.id)).returning();
        if (d) await appendEvent(tx, row.workspaceId, { runId: null, agentId: null, taskId: null, stepId: null, type: 'SCHEDULE_MISSED', payload: { scheduleId: row.id, missedCount: 0, policy: row.missedRunPolicy, reason: 'invalid_schedule_disabled' } }, { simulated: false });
        continue;
      }
      const [updated] = await tx.update(schedules).set({ nextRunAt: plan.nextRunAt, claimedUntil: plan.fires.length ? new Date(now.getTime() + CLAIM_TTL_MS) : null, updatedAt: now })
        .where(eq(schedules.id, row.id)).returning();
      if (plan.missedTotal > 0 || plan.missed.length > 0) {
        await appendEvent(tx, row.workspaceId, { runId: null, agentId: null, taskId: null, stepId: null, type: 'SCHEDULE_MISSED',
          payload: { scheduleId: row.id, missedCount: Math.max(plan.missedTotal, plan.missed.length), policy: row.missedRunPolicy, firstMissed: plan.missed[0]?.toISOString() ?? null, truncated: plan.truncated } }, { simulated: false });
      }
      out.push({ schedule: updated!, fires: plan.fires, missed: plan.missed, previousNextRunAt: row.nextRunAt! });
    }
    return out;
  });
}

export type ScheduleOutcome = 'started' | 'failed' | 'skipped';

/**
 * Record what happened to a claimed fire. 'started' => SCHEDULE_FIRED {scheduleId, runId}; 'failed'/'skipped' (e.g. preflight
 * refused, previous run still active) => SCHEDULE_MISSED with the reason. Clears the claim lease. Events carry runId null at the envelope.
 */
export async function recordScheduleOutcome(db: DbOrTx, scheduleId: string, runId: string | null, outcome: ScheduleOutcome, opts: { now?: Date; detail?: string } = {}): Promise<void> {
  const now = opts.now ?? new Date();
  await db.transaction(async (tx) => {
    const [row] = await tx.select().from(schedules).where(eq(schedules.id, scheduleId)).for('update');
    if (!row) throw new Error(`schedule ${scheduleId} not found`);
    await tx.update(schedules).set({
      lastRunAt: now, lastRunId: runId ?? row.lastRunId, lastOutcome: opts.detail ? `${outcome}: ${opts.detail}`.slice(0, 500) : outcome,
      claimedUntil: null, updatedAt: now,
    }).where(eq(schedules.id, scheduleId));
    const env = { runId: null, agentId: null, taskId: null, stepId: null } as const;
    if (outcome === 'started') await appendEvent(tx, row.workspaceId, { ...env, type: 'SCHEDULE_FIRED', payload: { scheduleId, runId } }, { simulated: false });
    else await appendEvent(tx, row.workspaceId, { ...env, type: 'SCHEDULE_MISSED', payload: { scheduleId, missedCount: 1, policy: row.missedRunPolicy, reason: outcome, detail: opts.detail ?? null } }, { simulated: false });
  });
}

export interface NewSchedule {
  workspaceId: string; workflowId: string; name: string; cron: string; timezone?: string;
  enabled?: boolean; missedRunPolicy?: MissedRunPolicy; inputs?: Record<string, string>;
}

function check(cron: string, tz: string, policy: string) {
  const v = validateCron(cron, tz);
  if (!v.ok) throw new ScheduleValidationError(v.error);
  if (!(MISSED_RUN_POLICIES as readonly string[]).includes(policy)) throw new ScheduleValidationError(`unknown missed-run policy "${policy}"`);
  return v.normalized;
}

export async function createSchedule(db: DbOrTx, input: NewSchedule, now: Date = new Date()): Promise<Schedule> {
  const tz = input.timezone ?? 'UTC'; const policy = input.missedRunPolicy ?? 'skip'; const enabled = input.enabled ?? true;
  const cron = check(input.cron, tz, policy);
  const [row] = await db.insert(schedules).values({
    workspaceId: input.workspaceId, workflowId: input.workflowId, name: input.name, cron, timezone: tz, enabled,
    missedRunPolicy: policy, inputs: input.inputs ?? {}, nextRunAt: enabled ? nextOccurrence(cron, tz, now) : null,
  }).returning();
  return row!;
}

export type SchedulePatch = Partial<Pick<NewSchedule, 'name' | 'cron' | 'timezone' | 'enabled' | 'missedRunPolicy' | 'inputs' | 'workflowId'>>;

/** Recomputes next_run_at when cron/timezone change or the schedule is (re-)enabled (from `now`; the disabled period is never caught up). */
export async function updateSchedule(db: DbOrTx, id: string, patch: SchedulePatch, now: Date = new Date()): Promise<Schedule> {
  return db.transaction(async (tx) => {
    const [cur] = await tx.select().from(schedules).where(eq(schedules.id, id)).for('update');
    if (!cur) throw new ScheduleValidationError(`schedule ${id} not found`);
    const cron = patch.cron ?? cur.cron; const tz = patch.timezone ?? cur.timezone;
    const policy = patch.missedRunPolicy ?? cur.missedRunPolicy; const enabled = patch.enabled ?? cur.enabled;
    const normalized = check(cron, tz, policy);
    const timingChanged = normalized !== cur.cron || tz !== cur.timezone;
    let nextRunAt = cur.nextRunAt;
    if (!enabled) nextRunAt = null;
    else if (!cur.enabled || timingChanged || !nextRunAt) nextRunAt = nextOccurrence(normalized, tz, now);
    const [row] = await tx.update(schedules).set({
      name: patch.name ?? cur.name, workflowId: patch.workflowId ?? cur.workflowId, cron: normalized, timezone: tz, enabled, missedRunPolicy: policy,
      inputs: patch.inputs ?? cur.inputs, nextRunAt, updatedAt: now,
    }).where(eq(schedules.id, id)).returning();
    return row!;
  });
}

export async function deleteSchedule(db: DbOrTx, id: string): Promise<boolean> {
  const r = await db.delete(schedules).where(eq(schedules.id, id)).returning({ id: schedules.id });
  return r.length > 0;
}

export async function getSchedule(db: DbOrTx, id: string): Promise<Schedule | null> {
  const [r] = await db.select().from(schedules).where(eq(schedules.id, id)); return r ?? null;
}

export async function listSchedules(db: DbOrTx, workspaceId: string, filter: { enabled?: boolean } = {}): Promise<Schedule[]> {
  const conds = [eq(schedules.workspaceId, workspaceId)];
  if (filter.enabled !== undefined) conds.push(eq(schedules.enabled, filter.enabled));
  return db.select().from(schedules).where(and(...conds)).orderBy(asc(schedules.name), asc(schedules.id));
}

/** Next `n` occurrences (preview). Computed from the cron, independent of stored state. */
export function upcomingOccurrences(schedule: Pick<Schedule, 'cron' | 'timezone'>, n: number, from: Date = new Date()): Date[] {
  if (!Number.isInteger(n) || n <= 0) return [];
  try { return occurrencesAfter(schedule.cron, schedule.timezone, from, Math.min(n, 100)); } catch (e) { if (e instanceof CronError) return []; throw e; }
}
