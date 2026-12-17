import { and, eq, sql, schema, type DbOrTx, type ApprovalRequest, type Budget } from '@nexora/database';
import { formatUsd } from '@nexora/contracts';
import { computeActionHash, createApproval, GovernanceError } from '@nexora/policy-engine';
import { BudgetError } from './errors';
import { assertMicro, crossesWarn } from './cost';

export const BUDGET_INCREASE_TOOL = 'increase_budget_limit';

export interface RequestIncreaseInput { workspaceId: string; budgetId: string; newLimitMicro: number; reason: string; requestedBy: string }

/** Creates a kind='budget_increase' approval. The limit does NOT change until the approval is approved and applied. */
export async function requestIncrease(db: DbOrTx, i: RequestIncreaseInput): Promise<ApprovalRequest> {
  assertMicro(i.newLimitMicro, 'newLimitMicro');
  if (!i.reason?.trim()) throw new BudgetError('INVALID_INPUT', 'reason is required');
  const [b] = await db.select().from(schema.budgets).where(and(eq(schema.budgets.id, i.budgetId), eq(schema.budgets.workspaceId, i.workspaceId)));
  if (!b) throw new BudgetError('BUDGET_NOT_FOUND', `budget ${i.budgetId} not found in workspace`);
  if (i.newLimitMicro <= b.limitMicro) throw new BudgetError('INVALID_INCREASE', `new limit ${i.newLimitMicro} must exceed the current limit ${b.limitMicro}`);
  return createApproval(db, {
    workspaceId: i.workspaceId, kind: 'budget_increase', title: `Increase budget "${b.name}" to ${formatUsd(i.newLimitMicro, 4)}`,
    tool: BUDGET_INCREASE_TOOL, params: { budgetId: b.id, newLimitMicro: i.newLimitMicro },
    riskLevel: 'high', riskCategory: 'budget_change', estimatedCostMicro: i.newLimitMicro - b.limitMicro, affectedResources: [`budget:${b.id}`],
    context: { reason: i.reason, requestedBy: i.requestedBy, budgetName: b.name, scope: b.scope, currentLimitMicro: b.limitMicro, newLimitMicro: i.newLimitMicro },
  });
}

/**
 * Applies an APPROVED budget_increase approval: in one transaction it consumes the approval (replay guard), raises the limit,
 * writes a 'limit_change' ledger row and re-arms the warning if usage is back under the threshold. If anything fails the
 * consumption rolls back too. Throws APPROVAL_NOT_APPLICABLE when not approved / already consumed / wrong kind.
 */
export async function applyApprovedIncrease(db: DbOrTx, approvalId: string): Promise<Budget> {
  return db.transaction(async (tx) => {
    const [a] = await tx.select().from(schema.approvalRequests).where(eq(schema.approvalRequests.id, approvalId)).for('update');
    if (!a) throw new GovernanceError('APPROVAL_NOT_FOUND', `approval ${approvalId} not found`);
    if (a.kind !== 'budget_increase') throw new GovernanceError('APPROVAL_NOT_APPLICABLE', 'approval is not a budget_increase');
    if (a.status !== 'approved') throw new GovernanceError('APPROVAL_NOT_APPLICABLE', `approval is ${a.status}, not approved`);
    if (a.consumedAt) throw new GovernanceError('APPROVAL_NOT_APPLICABLE', 'approval was already consumed (an increase is applied once)');
    if (computeActionHash({ kind: a.kind, runId: a.runId, stepId: a.stepId, tool: a.proposedTool, params: a.proposedParams }) !== a.actionHash)
      throw new GovernanceError('HASH_MISMATCH', 'stored approval does not match its action hash');
    const p = a.proposedParams as { budgetId?: unknown; newLimitMicro?: unknown };
    if (typeof p.budgetId !== 'string') throw new BudgetError('INVALID_INPUT', 'approval has no budgetId');
    assertMicro(p.newLimitMicro, 'newLimitMicro');

    const [b] = await tx.select().from(schema.budgets).where(eq(schema.budgets.id, p.budgetId)).for('update');
    if (!b || b.workspaceId !== a.workspaceId) throw new BudgetError('BUDGET_NOT_FOUND', `budget ${p.budgetId} not found`);
    if (p.newLimitMicro <= b.limitMicro) throw new BudgetError('INVALID_INCREASE', `limit is already ${b.limitMicro}; approved ${p.newLimitMicro} is no longer an increase`);

    const consumed = await tx.update(schema.approvalRequests).set({ consumedAt: sql`now()` })
      .where(and(eq(schema.approvalRequests.id, a.id), eq(schema.approvalRequests.status, 'approved'), sql`consumed_at is null`, eq(schema.approvalRequests.actionHash, a.actionHash)))
      .returning({ id: schema.approvalRequests.id });
    if (consumed.length !== 1) throw new GovernanceError('APPROVAL_NOT_APPLICABLE', 'approval could not be consumed');

    const delta = p.newLimitMicro - b.limitMicro;
    const warned = b.warned && crossesWarn(b.reservedMicro + b.settledMicro, p.newLimitMicro, b.warnPercent);
    const [nb] = await tx.update(schema.budgets).set({ limitMicro: p.newLimitMicro, warned, version: sql`${schema.budgets.version} + 1`, updatedAt: new Date() })
      .where(eq(schema.budgets.id, b.id)).returning();
    const ctx = a.context as { reason?: string; requestedBy?: string };
    await tx.insert(schema.budgetLedgerEntries).values({
      workspaceId: b.workspaceId, budgetId: b.id, kind: 'limit_change', deltaLimitMicro: delta, simulated: false,
      memo: `limit ${b.limitMicro} -> ${p.newLimitMicro} uUSD; approval ${a.id} by ${a.decidedBy ?? 'unknown'}; requested by ${ctx.requestedBy ?? 'unknown'}: ${ctx.reason ?? ''}`.slice(0, 1000),
    });
    return nb!;
  });
}
