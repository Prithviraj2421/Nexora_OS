import { z } from 'zod';
import { BudgetIncreaseRequestSchema, type RunStatus } from '@nexora/contracts';
import { and, desc, eq, sql, schema } from '@nexora/database';
import { listLedger, requestIncrease, summarize } from '@nexora/budget-engine';
import type { BudgetsResponse, IncidentDto, RunBudgetLine } from '../../api-types';
import { notFound } from '../errors';
import { created, decodeOffset, encodeOffset, qBool, qCursor, qDate, qLimit, uuidParam, UUID } from '../http';
import { toIncident, toLedger } from '../dto';
import { withApi } from '../with-api';
import { toApprovalDtos } from './approvals';

/** GET /api/budgets — summarize() (budgets, per-agent cost, estimate-vs-actual, simulated/live spend) + per-run budgets + pending increase requests */
export const getBudgets = withApi(async ({ db, workspace }) => {
  const ws = await workspace();
  const sum = await summarize(db, ws.id);
  const runRows = await db.execute(sql`
    select b.id as budget_id, b.scope_id as run_id, r.name, r.status, r.simulated, b.limit_micro, b.reserved_micro, b.settled_micro
    from budgets b join workflow_runs r on r.id = b.scope_id
    where b.workspace_id = ${ws.id} and b.scope = 'run' order by b.settled_micro desc, r.created_at desc limit 25`);
  const byRun: RunBudgetLine[] = (runRows.rows as Array<Record<string, unknown>>).map((r) => {
    const limit = Number(r.limit_micro); const reserved = Number(r.reserved_micro); const settled = Number(r.settled_micro);
    return {
      runId: r.run_id as string, runName: r.name as string, runStatus: r.status as RunStatus, simulated: Boolean(r.simulated), budgetId: r.budget_id as string,
      limitMicro: limit, reservedMicro: reserved, settledMicro: settled, remainingMicro: limit - reserved - settled, percentUsed: limit > 0 ? Math.floor(((reserved + settled) * 100) / limit) : 0,
    };
  });
  const pending = await db.select().from(schema.approvalRequests)
    .where(and(eq(schema.approvalRequests.workspaceId, ws.id), eq(schema.approvalRequests.kind, 'budget_increase'), eq(schema.approvalRequests.status, 'pending')))
    .orderBy(schema.approvalRequests.createdAt);
  const inc = await db.select().from(schema.budgetIncidents).where(eq(schema.budgetIncidents.workspaceId, ws.id)).orderBy(desc(schema.budgetIncidents.createdAt)).limit(20);
  return {
    budgets: sum.budgets, byAgent: sum.byAgent, byRun, estimateVsActual: sum.estimateVsActual, spend: sum.spend, incidents: inc.map(toIncident),
    pendingIncreaseRequests: await toApprovalDtos(db, pending),
    label: 'Simulated spend uses the simulated price table and is never billed. Live estimates are heuristic upper bounds; settled live cost is provider-reported.',
  } satisfies BudgetsResponse;
});

const LedgerQuery = z.object({
  budgetId: UUID.optional(), runId: UUID.optional(), agentId: UUID.optional(), reservationId: UUID.optional(),
  kind: z.enum(['reserve', 'settle', 'release', 'limit_change', 'adjustment']).optional(), simulated: qBool, since: qDate, until: qDate, limit: qLimit(50, 500), cursor: qCursor,
});

/** GET /api/budgets/ledger — append-only ledger, newest first, keyset pagination */
export const getLedger = withApi<undefined, z.infer<typeof LedgerQuery>>(async ({ db, query, workspace }) => {
  const ws = await workspace();
  const p = await listLedger(db, ws.id, { ...query });
  return { items: p.items.map(toLedger), nextCursor: p.nextCursor, total: p.total };
}, { query: LedgerQuery });

/** POST /api/budgets/increase-requests — creates a budget_increase APPROVAL; the limit does not change until it is approved */
export const postIncreaseRequest = withApi<z.infer<typeof BudgetIncreaseRequestSchema>>(async ({ db, body, workspace, principal }) => {
  const ws = await workspace();
  const a = await requestIncrease(db, { workspaceId: ws.id, budgetId: body.budgetId, newLimitMicro: body.newLimitMicro, reason: body.reason, requestedBy: principal?.label ?? 'operator' });
  const [dto] = await toApprovalDtos(db, [a]);
  return created({ approval: dto! });
}, { body: BudgetIncreaseRequestSchema });

const IncidentsQuery = z.object({ kind: z.enum(['warning', 'breach']).optional(), acknowledged: qBool, runId: UUID.optional(), limit: qLimit(50, 200), cursor: qCursor });

/** GET /api/budgets/incidents */
export const listIncidents = withApi<undefined, z.infer<typeof IncidentsQuery>>(async ({ db, query, workspace }) => {
  const ws = await workspace(); const I = schema.budgetIncidents;
  const conds = [eq(I.workspaceId, ws.id)];
  if (query.kind) conds.push(eq(I.kind, query.kind));
  if (query.acknowledged !== undefined) conds.push(eq(I.acknowledged, query.acknowledged));
  if (query.runId) conds.push(eq(I.runId, query.runId));
  const off = decodeOffset(query.cursor);
  const rows = await db.select().from(I).where(and(...conds)).orderBy(desc(I.createdAt), desc(I.id)).limit(query.limit + 1).offset(off);
  const [tot] = await db.select({ n: sql<number>`count(*)::int` }).from(I).where(and(...conds));
  const items: IncidentDto[] = rows.slice(0, query.limit).map(toIncident);
  return { items, nextCursor: rows.length > query.limit ? encodeOffset(off + query.limit) : null, total: Number(tot?.n ?? 0) };
}, { query: IncidentsQuery });

/** POST /api/budgets/incidents/:id/acknowledge */
export const acknowledgeIncident = withApi(async ({ db, params, workspace }) => {
  const ws = await workspace(); const id = uuidParam(params);
  const [row] = await db.update(schema.budgetIncidents).set({ acknowledged: true })
    .where(and(eq(schema.budgetIncidents.id, id), eq(schema.budgetIncidents.workspaceId, ws.id))).returning();
  if (!row) throw notFound('incident');
  return { incident: toIncident(row) };
});
