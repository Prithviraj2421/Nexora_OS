import {
  and, or, eq, isNull, inArray, sql, schema, appendEvent, type DbOrTx, type Budget,
} from '@nexora/database';
import { formatUsd, type PriceTable } from '@nexora/contracts';
import { BudgetError } from './errors';
import { actualCostMicro, assertMicro, crossesWarn, percentUsed, planSettlement, reservationAmountMicro } from './cost';

type Tx = import('@nexora/database').Tx;

/* ------------------------------------------------------------------ pricing & budgets */

export async function getPriceTable(db: DbOrTx, provider: string, model: string): Promise<PriceTable & { version: number; simulated: boolean }> {
  const [p] = await db.select().from(schema.modelPricing)
    .where(and(eq(schema.modelPricing.provider, provider), eq(schema.modelPricing.model, model)))
    .orderBy(sql`${schema.modelPricing.version} desc`).limit(1);
  if (!p) throw new BudgetError('UNKNOWN_MODEL_PRICING', `no pricing configured for ${provider}/${model}; add a model_pricing row before running this model`, { provider, model });
  return { inputPerMTokMicro: p.inputPerMTokMicro, outputPerMTokMicro: p.outputPerMTokMicro, version: p.version, simulated: p.simulated };
}

export interface EnsureBudgetInput {
  workspaceId: string; scope: 'workspace' | 'agent' | 'workflow' | 'run'; scopeId?: string | null;
  name: string; limitMicro: number; warnPercent?: number;
}

/**
 * Idempotent: creates the budget if missing, otherwise returns the existing row UNCHANGED (limits change only through an
 * approved increase). Workspace-scope budgets use scopeId = workspaceId so the (workspace, scope, scopeId) unique index applies
 * (a NULL scope_id would never conflict in PostgreSQL).
 */
export async function ensureBudget(db: DbOrTx, input: EnsureBudgetInput): Promise<Budget> {
  assertMicro(input.limitMicro, 'limitMicro');
  const warn = input.warnPercent ?? 80;
  if (!Number.isInteger(warn) || warn < 0 || warn > 100) throw new BudgetError('INVALID_INPUT', 'warnPercent must be an integer 0..100');
  const scopeId = input.scope === 'workspace' ? (input.scopeId ?? input.workspaceId) : input.scopeId;
  if (!scopeId) throw new BudgetError('INVALID_INPUT', `scopeId is required for scope "${input.scope}"`);
  await db.insert(schema.budgets).values({
    workspaceId: input.workspaceId, scope: input.scope, scopeId, name: input.name, limitMicro: input.limitMicro, warnPercent: warn,
  }).onConflictDoNothing({ target: [schema.budgets.workspaceId, schema.budgets.scope, schema.budgets.scopeId] });
  const [b] = await db.select().from(schema.budgets).where(and(
    eq(schema.budgets.workspaceId, input.workspaceId), eq(schema.budgets.scope, input.scope), eq(schema.budgets.scopeId, scopeId)));
  return b!;
}

/* ------------------------------------------------------------------ internals */

const remaining = (b: Budget) => b.limitMicro - b.reservedMicro - b.settledMicro;

async function lockRun(tx: Tx, runId: string | null) {
  // Same lock order everywhere (run row -> budget rows) so callers that already hold the run row cannot deadlock with us.
  if (runId) await tx.execute(sql`select id from workflow_runs where id = ${runId} for no key update`);
}

async function lockBudgetsById(tx: Tx, ids: string[]): Promise<Budget[]> {
  if (!ids.length) return [];
  return tx.select().from(schema.budgets).where(inArray(schema.budgets.id, ids)).orderBy(schema.budgets.id).for('update');
}

async function bumpBudget(tx: Tx, b: Budget, dReserved: number, dSettled: number, dLimit = 0): Promise<void> {
  await tx.update(schema.budgets).set({
    reservedMicro: sql`${schema.budgets.reservedMicro} + ${dReserved}`,
    settledMicro: sql`${schema.budgets.settledMicro} + ${dSettled}`,
    limitMicro: sql`${schema.budgets.limitMicro} + ${dLimit}`,
    version: sql`${schema.budgets.version} + 1`, updatedAt: new Date(),
  }).where(eq(schema.budgets.id, b.id));
  b.reservedMicro += dReserved; b.settledMicro += dSettled; b.limitMicro += dLimit;
}

interface Ctx { workspaceId: string; runId: string | null; stepId: string | null; agentId: string | null; taskId?: string | null; simulated: boolean }

/** Fires the one-time warning (incident + event + budgets.warned) when settled+reserved crosses warnPercent. */
async function checkWarning(tx: Tx, b: Budget, c: Ctx): Promise<void> {
  if (b.warned || !crossesWarn(b.reservedMicro + b.settledMicro, b.limitMicro, b.warnPercent)) return;
  const pct = percentUsed(b.reservedMicro + b.settledMicro, b.limitMicro);
  await tx.update(schema.budgets).set({ warned: true }).where(eq(schema.budgets.id, b.id));
  b.warned = true;
  await tx.insert(schema.budgetIncidents).values({
    workspaceId: c.workspaceId, budgetId: b.id, runId: c.runId, stepId: c.stepId, agentId: c.agentId, kind: 'warning',
    remainingMicro: remaining(b), message: `Budget "${b.name}" (${b.scope}) is ${pct}% used (warn threshold ${b.warnPercent}%).`,
  });
  await appendEvent(tx, c.workspaceId, { type: 'BUDGET_WARNING', runId: c.runId, stepId: c.stepId, agentId: c.agentId, taskId: c.taskId ?? null,
    payload: { budgetId: b.id, budgetName: b.name, scope: b.scope, percentUsed: pct, remainingMicro: remaining(b) } }, { simulated: c.simulated });
}

/* ------------------------------------------------------------------ reserve */

export interface ReserveInput {
  workspaceId: string; runId: string; stepId: string; agentId: string; workflowId?: string | null; taskId?: string | null;
  purpose: string; estInputTokens: number; maxOutputTokens: number; price: PriceTable; extraMicro?: number;
  idempotencyKey: string; simulated: boolean;
}
export type ReserveResult =
  | { ok: true; reservationId: string; amountMicro: number; budgetIds: string[] }
  | { ok: false; reason: 'insufficient_budget'; blocked: { budgetId: string; scope: string; name: string; remainingMicro: number }; requestedMicro: number; incidentId: string };

/**
 * Atomic reservation across every applicable budget (agent, run, workflow, workspace - those that exist). One transaction:
 * advisory lock on the idempotency key -> run row -> budget rows FOR UPDATE ordered by id -> headroom check on EVERY scope ->
 * increments + reservation + one ledger row per budget + BUDGET_RESERVED. On shortage nothing is reserved; a breach incident and
 * BUDGET_BLOCKED event are recorded instead. Throws NO_APPLICABLE_BUDGET (fail closed) when no budget exists at all.
 */
export async function reserve(db: DbOrTx, input: ReserveInput): Promise<ReserveResult> {
  const amount = reservationAmountMicro(input.estInputTokens, input.maxOutputTokens, input.price, input.extraMicro ?? 0);
  if (!input.idempotencyKey) throw new BudgetError('INVALID_INPUT', 'idempotencyKey is required');

  return db.transaction(async (tx): Promise<ReserveResult> => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${'budget-reservation:' + input.idempotencyKey})::bigint)`);
    const [prior] = await tx.select().from(schema.budgetReservations).where(eq(schema.budgetReservations.idempotencyKey, input.idempotencyKey));
    if (prior) return { ok: true, reservationId: prior.id, amountMicro: prior.amountMicro, budgetIds: prior.budgetIds };

    await lockRun(tx, input.runId);
    const scopes = [
      and(eq(schema.budgets.scope, 'agent'), eq(schema.budgets.scopeId, input.agentId)),
      and(eq(schema.budgets.scope, 'run'), eq(schema.budgets.scopeId, input.runId)),
      input.workflowId ? and(eq(schema.budgets.scope, 'workflow'), eq(schema.budgets.scopeId, input.workflowId)) : undefined,
      and(eq(schema.budgets.scope, 'workspace'), or(eq(schema.budgets.scopeId, input.workspaceId), isNull(schema.budgets.scopeId))),
    ].filter((x) => x !== undefined);
    const locked = await tx.select().from(schema.budgets)
      .where(and(eq(schema.budgets.workspaceId, input.workspaceId), or(...scopes))).orderBy(schema.budgets.id).for('update');
    if (!locked.length) throw new BudgetError('NO_APPLICABLE_BUDGET', `no budget exists for agent ${input.agentId} / run ${input.runId} / workspace ${input.workspaceId}; refusing to spend without a cap`);

    const ctx: Ctx = { workspaceId: input.workspaceId, runId: input.runId, stepId: input.stepId, agentId: input.agentId, taskId: input.taskId, simulated: input.simulated };

    const short = locked.filter((b) => remaining(b) < amount).sort((a, b) => remaining(a) - remaining(b));
    if (short.length) {
      const b = short[0]!;
      const message = `Budget "${b.name}" (${b.scope}) has ${formatUsd(remaining(b), 6)} remaining but ${formatUsd(amount, 6)} was requested for "${input.purpose}".`;
      const [inc] = await tx.insert(schema.budgetIncidents).values({
        workspaceId: input.workspaceId, budgetId: b.id, runId: input.runId, stepId: input.stepId, agentId: input.agentId,
        kind: 'breach', requestedMicro: amount, remainingMicro: remaining(b), message,
      }).returning();
      await appendEvent(tx, input.workspaceId, { type: 'BUDGET_BLOCKED', runId: input.runId, stepId: input.stepId, agentId: input.agentId, taskId: input.taskId ?? null,
        payload: { budgetId: b.id, budgetName: b.name, scope: b.scope, requestedMicro: amount, remainingMicro: remaining(b), reason: message, incidentId: inc!.id } }, { simulated: input.simulated });
      return { ok: false, reason: 'insufficient_budget', blocked: { budgetId: b.id, scope: b.scope, name: b.name, remainingMicro: remaining(b) }, requestedMicro: amount, incidentId: inc!.id };
    }

    const budgetIds = locked.map((b) => b.id);
    const [res] = await tx.insert(schema.budgetReservations).values({
      runId: input.runId, stepId: input.stepId, agentId: input.agentId, purpose: input.purpose, amountMicro: amount, budgetIds,
      idempotencyKey: input.idempotencyKey, estInputTokens: input.estInputTokens, maxOutputTokens: input.maxOutputTokens,
    }).returning();
    for (const b of locked) {
      await bumpBudget(tx, b, amount, 0);
      await tx.insert(schema.budgetLedgerEntries).values({
        workspaceId: input.workspaceId, budgetId: b.id, reservationId: res!.id, runId: input.runId, stepId: input.stepId, agentId: input.agentId,
        kind: 'reserve', deltaReservedMicro: amount, estimatedMicro: amount, simulated: input.simulated, memo: input.purpose,
      });
    }
    await appendEvent(tx, input.workspaceId, { type: 'BUDGET_RESERVED', runId: input.runId, stepId: input.stepId, agentId: input.agentId, taskId: input.taskId ?? null,
      payload: { reservationId: res!.id, amountMicro: amount, budgetIds, purpose: input.purpose } }, { simulated: input.simulated });
    for (const b of locked) await checkWarning(tx, b, ctx);
    return { ok: true, reservationId: res!.id, amountMicro: amount, budgetIds };
  });
}

/* ------------------------------------------------------------------ settle / release */

type Reservation = typeof schema.budgetReservations.$inferSelect;

/** Locks run -> budgets -> reservation (consistent order). Returns null when the reservation does not exist. */
async function lockReservation(tx: Tx, reservationId: string): Promise<{ r: Reservation; budgets: Budget[]; ctx: Ctx } | null> {
  const [probe] = await tx.select().from(schema.budgetReservations).where(eq(schema.budgetReservations.id, reservationId));
  if (!probe) return null;
  await lockRun(tx, probe.runId);
  const budgets = await lockBudgetsById(tx, probe.budgetIds);
  const [r] = await tx.select().from(schema.budgetReservations).where(eq(schema.budgetReservations.id, reservationId)).for('update');
  const [first] = await tx.select({ w: schema.budgetLedgerEntries.workspaceId, s: schema.budgetLedgerEntries.simulated }).from(schema.budgetLedgerEntries)
    .where(and(eq(schema.budgetLedgerEntries.reservationId, reservationId), eq(schema.budgetLedgerEntries.kind, 'reserve'))).limit(1);
  const workspaceId = first?.w ?? budgets[0]?.workspaceId;
  if (!workspaceId) throw new BudgetError('RESERVATION_NOT_FOUND', `reservation ${reservationId} has no budgets`);
  return { r: r!, budgets, ctx: { workspaceId, runId: r!.runId, stepId: r!.stepId, agentId: r!.agentId, simulated: first?.s ?? true } };
}

export interface SettleInput { inputTokens: number; outputTokens: number; providerReported: boolean; price: PriceTable; extraMicro?: number }

/**
 * Moves reserved -> settled using ACTUAL usage (integer math from the price table). Lower actual => remainder released.
 * Higher actual => settled grows only as far as every budget has room; the clamp is recorded in the ledger memo.
 * Idempotent: a second call returns the first result and changes nothing. Settling a released reservation throws
 * RESERVATION_CLOSED (that spend would otherwise go unrecorded).
 */
export async function settle(db: DbOrTx, reservationId: string, u: SettleInput): Promise<{ settledMicro: number; releasedMicro: number }> {
  const actual = actualCostMicro(u.inputTokens, u.outputTokens, u.price, u.extraMicro ?? 0);
  return db.transaction(async (tx) => {
    const L = await lockReservation(tx, reservationId);
    if (!L) throw new BudgetError('RESERVATION_NOT_FOUND', `reservation ${reservationId} not found`);
    const { r, budgets, ctx } = L;
    if (r.status === 'settled') { const s = r.settledMicro ?? 0; return { settledMicro: s, releasedMicro: Math.max(0, r.amountMicro - s) }; }
    if (r.status === 'released') throw new BudgetError('RESERVATION_CLOSED', `reservation ${reservationId} was released; it cannot be settled`);

    const plan = planSettlement(actual, r.amountMicro, budgets.map(remaining));
    const settleReserved = Math.min(plan.settledMicro, r.amountMicro);
    let memo = `actual ${actual} uUSD (${u.inputTokens} in / ${u.outputTokens} out tokens${u.providerReported ? ', provider-reported' : ', estimated usage'}); reserved ${r.amountMicro}`;
    if (plan.overageMicro > 0) {
      memo += `; OVERAGE ${plan.overageMicro} uUSD over reservation`;
      if (plan.unbilledMicro > 0) memo += `, clamped: settled ${plan.settledMicro}, ${plan.unbilledMicro} uUSD exceeded budget headroom and is NOT recorded`;
      else memo += ', fully covered by budget headroom';
    }
    for (const b of budgets) {
      await bumpBudget(tx, b, -r.amountMicro, plan.settledMicro);
      await tx.insert(schema.budgetLedgerEntries).values({
        workspaceId: ctx.workspaceId, budgetId: b.id, reservationId, runId: r.runId, stepId: r.stepId, agentId: r.agentId, kind: 'settle',
        deltaReservedMicro: -settleReserved, deltaSettledMicro: plan.settledMicro, inputTokens: u.inputTokens, outputTokens: u.outputTokens,
        estimatedMicro: r.amountMicro, simulated: ctx.simulated, providerReported: u.providerReported, memo,
      });
      if (plan.releasedMicro > 0) await tx.insert(schema.budgetLedgerEntries).values({
        workspaceId: ctx.workspaceId, budgetId: b.id, reservationId, runId: r.runId, stepId: r.stepId, agentId: r.agentId, kind: 'release',
        deltaReservedMicro: -plan.releasedMicro, simulated: ctx.simulated, memo: 'unused remainder of reservation after settlement',
      });
    }
    await tx.update(schema.budgetReservations).set({ status: 'settled', settledMicro: plan.settledMicro, closedAt: new Date() }).where(eq(schema.budgetReservations.id, reservationId));
    await appendEvent(tx, ctx.workspaceId, { type: 'BUDGET_SETTLED', runId: r.runId, stepId: r.stepId, agentId: r.agentId, taskId: null,
      payload: { reservationId, settledMicro: plan.settledMicro, releasedMicro: plan.releasedMicro, actualMicro: actual,
        ...(plan.overageMicro > 0 ? { overageMicro: plan.overageMicro, unbilledMicro: plan.unbilledMicro } : {}) } }, { simulated: ctx.simulated });
    for (const b of budgets) await checkWarning(tx, b, ctx);
    return { settledMicro: plan.settledMicro, releasedMicro: plan.releasedMicro };
  });
}

/** Returns the whole reservation to the budgets (e.g. provider call failed before spend). Idempotent; no-op once closed. */
export async function release(db: DbOrTx, reservationId: string, memo = 'reservation released'): Promise<void> {
  await db.transaction(async (tx) => {
    const L = await lockReservation(tx, reservationId);
    if (!L) throw new BudgetError('RESERVATION_NOT_FOUND', `reservation ${reservationId} not found`);
    const { r, budgets, ctx } = L;
    if (r.status !== 'active') return;
    for (const b of budgets) {
      await bumpBudget(tx, b, -r.amountMicro, 0);
      await tx.insert(schema.budgetLedgerEntries).values({
        workspaceId: ctx.workspaceId, budgetId: b.id, reservationId, runId: r.runId, stepId: r.stepId, agentId: r.agentId, kind: 'release',
        deltaReservedMicro: -r.amountMicro, estimatedMicro: r.amountMicro, simulated: ctx.simulated, memo,
      });
    }
    await tx.update(schema.budgetReservations).set({ status: 'released', closedAt: new Date() }).where(eq(schema.budgetReservations.id, reservationId));
    await appendEvent(tx, ctx.workspaceId, { type: 'BUDGET_RELEASED', runId: r.runId, stepId: r.stepId, agentId: r.agentId, taskId: null,
      payload: { reservationId, releasedMicro: r.amountMicro, reason: memo } }, { simulated: ctx.simulated });
  });
}
