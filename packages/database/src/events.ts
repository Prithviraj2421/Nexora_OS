import { eq, sql } from 'drizzle-orm';
import { sanitizePayload, type ExecutionEvent, type NewExecutionEvent } from '@nexora/contracts';
import type { DbOrTx } from './client';
import { executionEvents, workflowRuns } from './schema';

/**
 * Append an event to the durable log. MUST be called inside the same transaction as the state change it describes
 * so the log and state can never disagree. Allocates a gap-free per-run `seq` by locking the run row.
 */
export async function appendEvent(tx: DbOrTx, workspaceId: string, ev: NewExecutionEvent, opts: { simulated?: boolean } = {}): Promise<ExecutionEvent> {
  let seq = 0; let simulated = opts.simulated ?? true;
  if (ev.runId) {
    const [r] = await tx.update(workflowRuns).set({ eventSeq: sql`${workflowRuns.eventSeq} + 1` })
      .where(eq(workflowRuns.id, ev.runId)).returning({ seq: workflowRuns.eventSeq, simulated: workflowRuns.simulated });
    if (!r) throw new Error(`appendEvent: run ${ev.runId} not found`);
    seq = r.seq; simulated = r.simulated;
  }
  const [row] = await tx.insert(executionEvents).values({
    workspaceId, runId: ev.runId, seq, type: ev.type, agentId: ev.agentId, taskId: ev.taskId, stepId: ev.stepId,
    simulated, payload: sanitizePayload(ev.payload ?? {}),
  }).returning();
  await tx.execute(sql`select pg_notify('nexora_events', ${String(row!.globalSeq)})`);
  return { ...row!, ts: row!.ts.toISOString(), type: row!.type as ExecutionEvent['type'], payload: row!.payload } as ExecutionEvent;
}

export function toEventDto(row: typeof executionEvents.$inferSelect): ExecutionEvent {
  return { ...row, ts: row.ts.toISOString(), type: row.type as ExecutionEvent['type'] };
}
