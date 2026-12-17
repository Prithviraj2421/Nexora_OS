import { appendEvent, type DbOrTx } from '@nexora/database';
import type { EventType } from '@nexora/contracts';

export interface EventExtras { stepId?: string | null; agentId?: string | null; taskId?: string | null; payload?: Record<string, unknown> }

/** Append a run-scoped event (same transaction as the state change). `simulated` is stamped from the run row by appendEvent. */
export function emit(tx: DbOrTx, run: { id: string; workspaceId: string }, type: EventType, o: EventExtras = {}) {
  return appendEvent(tx, run.workspaceId, {
    type, runId: run.id, stepId: o.stepId ?? null, agentId: o.agentId ?? null, taskId: o.taskId ?? null, payload: o.payload ?? {},
  });
}
