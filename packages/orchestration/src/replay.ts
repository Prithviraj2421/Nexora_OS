import { and, asc, desc, eq, gt, sql, schema, toEventDto, type DbOrTx } from '@nexora/database';
import type { ExecutionEvent } from '@nexora/contracts';
import { toDate } from './util';

/**
 * READ-ONLY replay / run-detail queries. Nothing in this file writes: replay re-folds STORED events (reduceEvents) and never
 * calls a provider or a tool, never appends events and never touches the queue or the ledger.
 */
export { reduceEvents, frameAt, applyEvent, emptyReplayState } from '@nexora/contracts';
export type { ReplayState } from '@nexora/contracts';

export interface LoadEventsOptions { afterSeq?: number; limit?: number }
export interface EventPage { events: ExecutionEvent[]; nextAfterSeq: number | null; hasMore: boolean }

/** Run events in per-run `seq` order, paginated by `afterSeq` (exclusive). limit is clamped to 1..2000 (default 500). */
export async function loadRunEvents(db: DbOrTx, runId: string, o: LoadEventsOptions = {}): Promise<EventPage> {
  const limit = Math.min(2000, Math.max(1, Math.floor(o.limit ?? 500)));
  const after = Math.max(0, Math.floor(o.afterSeq ?? 0));
  const rows = await db.select().from(schema.executionEvents)
    .where(and(eq(schema.executionEvents.runId, runId), gt(schema.executionEvents.seq, after))).orderBy(asc(schema.executionEvents.seq)).limit(limit + 1);
  const hasMore = rows.length > limit;
  const page = rows.slice(0, limit).map(toEventDto);
  return { events: page, nextAfterSeq: hasMore ? page[page.length - 1]!.seq : null, hasMore };
}

/** Every event of a run (follows the pagination). */
export async function loadAllRunEvents(db: DbOrTx, runId: string): Promise<ExecutionEvent[]> {
  const out: ExecutionEvent[] = []; let after = 0;
  for (;;) {
    const p = await loadRunEvents(db, runId, { afterSeq: after, limit: 1000 });
    out.push(...p.events);
    if (!p.hasMore || p.nextAfterSeq === null) return out;
    after = p.nextAfterSeq;
  }
}

export interface RunListItem {
  id: string; name: string; status: string; workflowId: string | null; simulated: boolean; providerName: string; trigger: string;
  createdAt: Date; startedAt: Date | null; finishedAt: Date | null; costMicro: number; stepCount: number; completedSteps: number;
}

/** Newest first. Cost / step counts are COMPUTED from run_steps (no stored aggregates, no fabricated numbers). */
export async function listRuns(db: DbOrTx, workspaceId: string, o: { limit?: number; offset?: number; status?: string; workflowId?: string } = {}): Promise<RunListItem[]> {
  const limit = Math.min(200, Math.max(1, o.limit ?? 50));
  const res = await db.execute(sql`
    select r.id, r.name, r.status, r.workflow_id, r.simulated, r.provider_name, r.trigger, r.created_at, r.started_at, r.finished_at,
      coalesce(sum(s.cost_micro), 0)::bigint as cost, count(s.id)::int as steps, (count(s.id) filter (where s.status = 'completed'))::int as done
    from workflow_runs r left join run_steps s on s.run_id = r.id
    where r.workspace_id = ${workspaceId}
      ${o.status ? sql`and r.status = ${o.status}` : sql``} ${o.workflowId ? sql`and r.workflow_id = ${o.workflowId}` : sql``}
    group by r.id order by r.created_at desc, r.id desc limit ${limit} offset ${Math.max(0, o.offset ?? 0)}`);
  return (res.rows as Array<Record<string, unknown>>).map((r) => ({
    id: r.id as string, name: r.name as string, status: r.status as string, workflowId: (r.workflow_id as string | null) ?? null, simulated: r.simulated as boolean,
    providerName: r.provider_name as string, trigger: r.trigger as string, createdAt: toDate(r.created_at), startedAt: toDate(r.started_at, true),
    finishedAt: toDate(r.finished_at, true), costMicro: Number(r.cost), stepCount: Number(r.steps), completedSteps: Number(r.done),
  }));
}

export interface RunBudgetView { limitMicro: number; reservedMicro: number; settledMicro: number; remainingMicro: number }
export interface RunDetail {
  run: typeof schema.workflowRuns.$inferSelect;
  steps: Array<typeof schema.runSteps.$inferSelect>;
  handoffs: Array<typeof schema.handoffs.$inferSelect>;
  toolCalls: Array<typeof schema.toolCalls.$inferSelect>;
  approvals: Array<typeof schema.approvalRequests.$inferSelect>;
  artifacts: Array<typeof schema.outputArtifacts.$inferSelect>;
  budget: RunBudgetView | null;
  /** cost summed from the settled ledger (authoritative) and from step rows; they are equal unless something is wrong */
  costMicro: number; ledgerSettledMicro: number; simulated: boolean; eventCount: number;
}

export async function getRunDetail(db: DbOrTx, runId: string): Promise<RunDetail | null> {
  const [run] = await db.select().from(schema.workflowRuns).where(eq(schema.workflowRuns.id, runId));
  if (!run) return null;
  const steps = await db.select().from(schema.runSteps).where(eq(schema.runSteps.runId, runId)).orderBy(asc(schema.runSteps.createdAt), asc(schema.runSteps.nodeId));
  const handoffs = await db.select().from(schema.handoffs).where(eq(schema.handoffs.runId, runId)).orderBy(asc(schema.handoffs.createdAt), asc(schema.handoffs.id));
  const toolCalls = await db.select().from(schema.toolCalls).where(eq(schema.toolCalls.runId, runId)).orderBy(asc(schema.toolCalls.createdAt), asc(schema.toolCalls.id));
  const approvals = await db.select().from(schema.approvalRequests).where(eq(schema.approvalRequests.runId, runId)).orderBy(asc(schema.approvalRequests.createdAt), asc(schema.approvalRequests.id));
  const artifacts = await db.select().from(schema.outputArtifacts).where(eq(schema.outputArtifacts.runId, runId)).orderBy(asc(schema.outputArtifacts.createdAt), asc(schema.outputArtifacts.id));
  const [b] = await db.select().from(schema.budgets).where(and(eq(schema.budgets.scope, 'run'), eq(schema.budgets.scopeId, runId)));
  const [led] = await db.select({ s: sql<number>`coalesce(sum(${schema.budgetLedgerEntries.deltaSettledMicro}), 0)::bigint` }).from(schema.budgetLedgerEntries)
    .where(and(eq(schema.budgetLedgerEntries.budgetId, b?.id ?? '00000000-0000-0000-0000-000000000000')));
  const [ec] = await db.select({ n: sql<number>`count(*)::int` }).from(schema.executionEvents).where(eq(schema.executionEvents.runId, runId));
  return {
    run, steps, handoffs, toolCalls, approvals, artifacts,
    budget: b ? { limitMicro: b.limitMicro, reservedMicro: b.reservedMicro, settledMicro: b.settledMicro, remainingMicro: b.limitMicro - b.reservedMicro - b.settledMicro } : null,
    costMicro: steps.reduce((s, x) => s + x.costMicro, 0), ledgerSettledMicro: Number(led?.s ?? 0), simulated: run.simulated, eventCount: Number(ec?.n ?? 0),
  };
}

export { desc };
