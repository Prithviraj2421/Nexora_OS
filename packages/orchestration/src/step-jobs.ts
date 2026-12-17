import type { DbOrTx, RunStep } from '@nexora/database';
import { enqueue } from './queue';
import { cpOf } from './types';

/** Attempt a freshly enqueued job will run: the open attempt is CONTINUED (resume / unblock), otherwise a new attempt starts. */
export const nextAttemptNumber = (step: Pick<RunStep, 'attempt' | 'checkpoint'>) => (cpOf(step.checkpoint).attemptOpen ? step.attempt : step.attempt + 1);

export const stepJobKey = (step: Pick<RunStep, 'id' | 'attempt' | 'checkpoint'>) =>
  `step:${step.id}:attempt:${nextAttemptNumber(step)}:r${cpOf(step.checkpoint).resumes ?? 0}`;

export function enqueueStepJob(db: DbOrTx, step: Pick<RunStep, 'id' | 'runId' | 'attempt' | 'checkpoint'>, runAt?: Date) {
  return enqueue(db, { kind: 'execute_step', payload: { runId: step.runId, stepId: step.id }, runId: step.runId, dedupeKey: stepJobKey(step), runAt });
}

/**
 * Wake the run's advance loop. The dedupe key carries the CAUSE: an advance that is already running must never swallow a
 * wake-up caused by something that committed after it read state, so different causes never collide (advance is idempotent
 * and serialised by the run row lock, extra wake-ups are cheap no-ops).
 */
export function enqueueAdvance(db: DbOrTx, runId: string, cause: string, runAt?: Date) {
  return enqueue(db, { kind: 'advance_run', payload: { runId }, runId, dedupeKey: `advance:${runId}:${cause}`, runAt });
}
