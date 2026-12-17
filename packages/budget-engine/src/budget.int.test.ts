import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { sql, schema, eq, and } from '@nexora/database';
import { createTestDb, type TestDb } from '../../../tests/helpers/testdb';
import { decideApproval } from '@nexora/policy-engine';
import {
  getPriceTable, ensureBudget, reserve, settle, release, summarize, requestIncrease, applyApprovedIncrease, listLedger, BudgetError,
  type ReserveInput,
} from './index';

let t: TestDb;
beforeAll(async () => { t = await createTestDb(); });
afterAll(async () => t.cleanup());

/** 1 µUSD per token, so token counts == µUSD and the arithmetic in assertions stays readable. */
const price = { inputPerMTokMicro: 1_000_000, outputPerMTokMicro: 1_000_000 };

async function world(simulatedRun = true) {
  const [w] = await t.db.insert(schema.workspaces).values({ slug: `w-${randomUUID()}`, name: 'W' }).returning();
  const [a] = await t.db.insert(schema.agents).values({ workspaceId: w!.id, name: 'Analyst', role: 'analyst', systemInstructions: 'x' }).returning();
  const [r] = await t.db.insert(schema.workflowRuns).values({ workspaceId: w!.id, name: 'run', graphSnapshot: {}, simulated: simulatedRun }).returning();
  return { ws: w!.id, agent: a!.id, run: r!.id };
}
type W = Awaited<ReturnType<typeof world>>;
const mk = (w: W, o: Partial<ReserveInput> = {}): ReserveInput => ({
  workspaceId: w.ws, runId: w.run, stepId: randomUUID(), agentId: w.agent, purpose: 'test call',
  estInputTokens: 60, maxOutputTokens: 40, price, idempotencyKey: randomUUID(), simulated: true, ...o,
});
const budgetRow = async (id: string) => (await t.db.select().from(schema.budgets).where(eq(schema.budgets.id, id)))[0]!;
const events = async (runId: string, type?: string) => (await t.db.select().from(schema.executionEvents).where(eq(schema.executionEvents.runId, runId)).orderBy(schema.executionEvents.seq)).filter((e) => !type || e.type === type);

/** The ledger must always reconstruct the budget columns exactly. */
async function expectLedgerMatchesBudgets(ws: string, initialLimits: Record<string, number> = {}) {
  const budgets = await t.db.select().from(schema.budgets).where(eq(schema.budgets.workspaceId, ws));
  for (const b of budgets) {
    const [s] = (await t.db.execute(sql`select coalesce(sum(delta_reserved_micro),0)::bigint r, coalesce(sum(delta_settled_micro),0)::bigint s, coalesce(sum(delta_limit_micro),0)::bigint l
      from budget_ledger_entries where budget_id = ${b.id}`)).rows as Array<{ r: number; s: number; l: number }>;
    expect(Number(s!.r), `reserved of ${b.name}`).toBe(b.reservedMicro);
    expect(Number(s!.s), `settled of ${b.name}`).toBe(b.settledMicro);
    if (initialLimits[b.id] !== undefined) expect(initialLimits[b.id]! + Number(s!.l), `limit of ${b.name}`).toBe(b.limitMicro);
    expect(b.reservedMicro + b.settledMicro).toBeLessThanOrEqual(b.limitMicro);
  }
}

describe('pricing & ensureBudget', () => {
  it('getPriceTable returns the latest version and fails clearly for unknown models', async () => {
    await t.db.insert(schema.modelPricing).values([
      { provider: 'p', model: 'm', version: 1, inputPerMTokMicro: 1, outputPerMTokMicro: 2, simulated: true },
      { provider: 'p', model: 'm', version: 3, inputPerMTokMicro: 30, outputPerMTokMicro: 60, simulated: false },
      { provider: 'p', model: 'm', version: 2, inputPerMTokMicro: 10, outputPerMTokMicro: 20 },
    ]);
    expect(await getPriceTable(t.db, 'p', 'm')).toEqual({ inputPerMTokMicro: 30, outputPerMTokMicro: 60, version: 3, simulated: false });
    await expect(getPriceTable(t.db, 'p', 'nope')).rejects.toMatchObject({ code: 'UNKNOWN_MODEL_PRICING' });
  });

  it('ensureBudget is idempotent (also under concurrency) and never changes an existing limit', async () => {
    const w = await world();
    const rows = await Promise.all(Array.from({ length: 8 }, () => ensureBudget(t.db, { workspaceId: w.ws, scope: 'agent', scopeId: w.agent, name: 'A', limitMicro: 500 })));
    expect(new Set(rows.map((r) => r.id)).size).toBe(1);
    const again = await ensureBudget(t.db, { workspaceId: w.ws, scope: 'agent', scopeId: w.agent, name: 'renamed', limitMicro: 999_999 });
    expect(again.limitMicro).toBe(500); expect(again.name).toBe('A');
    const ws1 = await ensureBudget(t.db, { workspaceId: w.ws, scope: 'workspace', name: 'WS', limitMicro: 10 });
    const ws2 = await ensureBudget(t.db, { workspaceId: w.ws, scope: 'workspace', name: 'WS', limitMicro: 10 });
    expect(ws1.id).toBe(ws2.id); expect(ws1.scopeId).toBe(w.ws);
    await expect(ensureBudget(t.db, { workspaceId: w.ws, scope: 'run', name: 'x', limitMicro: 1 })).rejects.toBeInstanceOf(BudgetError);
  });
});

describe('reserve', () => {
  it('40 concurrent reserves against a budget that fits 10: exactly 10 succeed, ledger == columns, cap never exceeded', async () => {
    const w = await world();
    const ws = await ensureBudget(t.db, { workspaceId: w.ws, scope: 'workspace', name: 'WS', limitMicro: 1_000_000 });
    const ag = await ensureBudget(t.db, { workspaceId: w.ws, scope: 'agent', scopeId: w.agent, name: 'Agent', limitMicro: 1000 });
    const run = await ensureBudget(t.db, { workspaceId: w.ws, scope: 'run', scopeId: w.run, name: 'Run', limitMicro: 5000 });
    const results = await Promise.all(Array.from({ length: 40 }, () => reserve(t.db, mk(w))));
    const ok = results.filter((r) => r.ok); const bad = results.filter((r) => !r.ok);
    expect(ok.length).toBe(10); expect(bad.length).toBe(30);
    for (const r of bad) if (!r.ok) { expect(r.blocked.scope).toBe('agent'); expect(r.requestedMicro).toBe(100); }
    const a = await budgetRow(ag.id);
    expect(a.reservedMicro).toBe(1000); expect(a.settledMicro).toBe(0);
    expect((await budgetRow(run.id)).reservedMicro).toBe(1000);   // blocked attempts reserved NOTHING on the other scopes
    expect((await budgetRow(ws.id)).reservedMicro).toBe(1000);
    await expectLedgerMatchesBudgets(w.ws, { [ag.id]: 1000, [run.id]: 5000, [ws.id]: 1_000_000 });
    const incidents = await t.db.select().from(schema.budgetIncidents).where(and(eq(schema.budgetIncidents.workspaceId, w.ws), eq(schema.budgetIncidents.kind, 'breach')));
    expect(incidents.length).toBe(30);
    expect((await events(w.run, 'BUDGET_RESERVED')).length).toBe(10);
    expect((await events(w.run, 'BUDGET_BLOCKED')).length).toBe(30);
    const seqs = (await events(w.run)).map((e) => e.seq);
    expect(seqs).toEqual(seqs.map((_, i) => i + 1)); // gap-free event sequence under contention
  });

  it('every scope is enforced: a tight run budget blocks even when agent/workspace have room (and vice versa)', async () => {
    const w = await world();
    const ws = await ensureBudget(t.db, { workspaceId: w.ws, scope: 'workspace', name: 'WS', limitMicro: 10_000 });
    const ag = await ensureBudget(t.db, { workspaceId: w.ws, scope: 'agent', scopeId: w.agent, name: 'Agent', limitMicro: 10_000 });
    const run = await ensureBudget(t.db, { workspaceId: w.ws, scope: 'run', scopeId: w.run, name: 'Run', limitMicro: 150 });
    expect((await reserve(t.db, mk(w))).ok).toBe(true);
    const r2 = await reserve(t.db, mk(w));
    expect(r2.ok).toBe(false);
    if (!r2.ok) { expect(r2.blocked).toMatchObject({ budgetId: run.id, scope: 'run', name: 'Run', remainingMicro: 50 }); expect(r2.requestedMicro).toBe(100); }
    expect((await budgetRow(ag.id)).reservedMicro).toBe(100); expect((await budgetRow(ws.id)).reservedMicro).toBe(100);

    const w2 = await world();
    await ensureBudget(t.db, { workspaceId: w2.ws, scope: 'run', scopeId: w2.run, name: 'Run', limitMicro: 10_000 });
    const ag2 = await ensureBudget(t.db, { workspaceId: w2.ws, scope: 'agent', scopeId: w2.agent, name: 'Agent', limitMicro: 99 });
    const r3 = await reserve(t.db, mk(w2));
    expect(r3.ok).toBe(false); if (!r3.ok) expect(r3.blocked.budgetId).toBe(ag2.id);
  });

  it('workflow-scope budget participates when workflowId is given', async () => {
    const w = await world();
    const [wf] = await t.db.insert(schema.workflows).values({ workspaceId: w.ws, name: 'wf' }).returning();
    await ensureBudget(t.db, { workspaceId: w.ws, scope: 'workspace', name: 'WS', limitMicro: 10_000 });
    const wfb = await ensureBudget(t.db, { workspaceId: w.ws, scope: 'workflow', scopeId: wf!.id, name: 'WF', limitMicro: 150 });
    expect((await reserve(t.db, mk(w, { workflowId: wf!.id }))).ok).toBe(true);
    const r = await reserve(t.db, mk(w, { workflowId: wf!.id }));
    expect(r.ok).toBe(false); if (!r.ok) expect(r.blocked.budgetId).toBe(wfb.id);
    expect((await reserve(t.db, mk(w))).ok).toBe(true); // without workflowId the workflow budget does not apply
  });

  it('breach records an incident + BUDGET_BLOCKED event with the payload convention and reserves nothing', async () => {
    const w = await world();
    const b = await ensureBudget(t.db, { workspaceId: w.ws, scope: 'run', scopeId: w.run, name: 'Tiny', limitMicro: 50 });
    const r = await reserve(t.db, mk(w, { agentId: w.agent }));
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.reason).toBe('insufficient_budget');
    const [inc] = await t.db.select().from(schema.budgetIncidents).where(eq(schema.budgetIncidents.id, r.incidentId));
    expect(inc).toMatchObject({ kind: 'breach', budgetId: b.id, runId: w.run, agentId: w.agent, requestedMicro: 100, remainingMicro: 50 });
    const [ev] = await events(w.run, 'BUDGET_BLOCKED');
    expect(ev!.payload).toMatchObject({ budgetName: 'Tiny', scope: 'run', requestedMicro: 100, remainingMicro: 50, incidentId: r.incidentId });
    expect(typeof (ev!.payload as { reason: unknown }).reason).toBe('string');
    expect(ev!.agentId).toBe(w.agent);
    expect(await t.db.select().from(schema.budgetReservations).where(eq(schema.budgetReservations.runId, w.run))).toHaveLength(0);
    expect(await t.db.select().from(schema.budgetLedgerEntries).where(eq(schema.budgetLedgerEntries.workspaceId, w.ws))).toHaveLength(0);
    const after = await budgetRow(b.id); expect([after.reservedMicro, after.settledMicro]).toEqual([0, 0]);
  });

  it('fails closed when no budget applies', async () => {
    const w = await world();
    await expect(reserve(t.db, mk(w))).rejects.toMatchObject({ code: 'NO_APPLICABLE_BUDGET' });
    expect(await events(w.run)).toHaveLength(0);
  });

  it('is idempotent per key, also when the same key arrives concurrently', async () => {
    const w = await world();
    const b = await ensureBudget(t.db, { workspaceId: w.ws, scope: 'run', scopeId: w.run, name: 'R', limitMicro: 1000 });
    const input = mk(w, { idempotencyKey: 'same-key' });
    const rs = await Promise.all(Array.from({ length: 6 }, () => reserve(t.db, input)));
    expect(rs.every((r) => r.ok)).toBe(true);
    expect(new Set(rs.map((r) => (r.ok ? r.reservationId : ''))).size).toBe(1);
    expect((await budgetRow(b.id)).reservedMicro).toBe(100);
    expect(await events(w.run, 'BUDGET_RESERVED')).toHaveLength(1);
    const again = await reserve(t.db, input);
    expect(again).toMatchObject({ ok: true, amountMicro: 100, budgetIds: [b.id] });
    await expectLedgerMatchesBudgets(w.ws);
  });

  it('warning fires exactly once when settled+reserved crosses warnPercent', async () => {
    const w = await world();
    const b = await ensureBudget(t.db, { workspaceId: w.ws, scope: 'run', scopeId: w.run, name: 'R', limitMicro: 1000, warnPercent: 80 });
    const r1 = await reserve(t.db, mk(w, { estInputTokens: 500, maxOutputTokens: 0 }));   // 50%
    expect(await events(w.run, 'BUDGET_WARNING')).toHaveLength(0);
    const r2 = await reserve(t.db, mk(w, { estInputTokens: 350, maxOutputTokens: 0 }));   // 85%
    const warn = await events(w.run, 'BUDGET_WARNING');
    expect(warn).toHaveLength(1);
    expect(warn[0]!.payload).toMatchObject({ budgetName: 'R', scope: 'run', percentUsed: 85 });
    expect((await budgetRow(b.id)).warned).toBe(true);
    await reserve(t.db, mk(w, { estInputTokens: 50, maxOutputTokens: 0 }));              // 90%
    if (r1.ok) await settle(t.db, r1.reservationId, { inputTokens: 500, outputTokens: 0, providerReported: true, price });
    if (r2.ok) await release(t.db, r2.reservationId);
    expect(await events(w.run, 'BUDGET_WARNING')).toHaveLength(1);
    const inc = await t.db.select().from(schema.budgetIncidents).where(and(eq(schema.budgetIncidents.budgetId, b.id), eq(schema.budgetIncidents.kind, 'warning')));
    expect(inc).toHaveLength(1);
  });

  it('rejects invalid money input', async () => {
    const w = await world();
    await ensureBudget(t.db, { workspaceId: w.ws, scope: 'run', scopeId: w.run, name: 'R', limitMicro: 1000 });
    await expect(reserve(t.db, mk(w, { estInputTokens: -1 }))).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(reserve(t.db, mk(w, { extraMicro: 1.5 }))).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });
});

describe('settle & release', () => {
  async function setup(limit = 1000, simulated = true) {
    const w = await world(simulated);
    const ws = await ensureBudget(t.db, { workspaceId: w.ws, scope: 'workspace', name: 'WS', limitMicro: 100_000 });
    const ag = await ensureBudget(t.db, { workspaceId: w.ws, scope: 'agent', scopeId: w.agent, name: 'Agent', limitMicro: limit });
    const r = await reserve(t.db, mk(w, { simulated }));
    if (!r.ok) throw new Error('setup reserve failed');
    return { w, ws, ag, r };
  }

  it('lower actual usage: settles actual, releases the remainder, flags simulated in the ledger', async () => {
    const { w, ag, ws, r } = await setup();
    const out = await settle(t.db, r.reservationId, { inputTokens: 20, outputTokens: 10, providerReported: false, price });
    expect(out).toEqual({ settledMicro: 30, releasedMicro: 70 });
    const b = await budgetRow(ag.id); expect([b.reservedMicro, b.settledMicro]).toEqual([0, 30]);
    const rows = await t.db.select().from(schema.budgetLedgerEntries).where(eq(schema.budgetLedgerEntries.reservationId, r.reservationId));
    expect(rows.every((x) => x.simulated)).toBe(true);
    const settleRows = rows.filter((x) => x.kind === 'settle');
    expect(settleRows).toHaveLength(2); // agent + workspace
    expect(settleRows[0]).toMatchObject({ deltaSettledMicro: 30, deltaReservedMicro: -30, inputTokens: 20, outputTokens: 10, estimatedMicro: 100, providerReported: false });
    expect(rows.filter((x) => x.kind === 'release').every((x) => x.deltaReservedMicro === -70)).toBe(true);
    const [ev] = await events(w.run, 'BUDGET_SETTLED');
    expect(ev!.payload).toMatchObject({ reservationId: r.reservationId, settledMicro: 30, releasedMicro: 70 });
    await expectLedgerMatchesBudgets(w.ws, { [ag.id]: 1000, [ws.id]: 100_000 });
  });

  it('live (non-simulated) spend is labelled simulated=false', async () => {
    const { r } = await setup(1000, false);
    await settle(t.db, r.reservationId, { inputTokens: 50, outputTokens: 0, providerReported: true, price });
    const rows = await t.db.select().from(schema.budgetLedgerEntries).where(eq(schema.budgetLedgerEntries.reservationId, r.reservationId));
    expect(rows.length).toBeGreaterThan(0); expect(rows.every((x) => !x.simulated)).toBe(true);
    expect(rows.find((x) => x.kind === 'settle')!.providerReported).toBe(true);
  });

  it('higher actual usage with headroom: settles the full actual cost and records the overage', async () => {
    const { w, ag, ws, r } = await setup(1000);
    const out = await settle(t.db, r.reservationId, { inputTokens: 120, outputTokens: 30, providerReported: true, price });
    expect(out).toEqual({ settledMicro: 150, releasedMicro: 0 });
    const b = await budgetRow(ag.id); expect([b.reservedMicro, b.settledMicro]).toEqual([0, 150]);
    const memo = (await t.db.select().from(schema.budgetLedgerEntries).where(and(eq(schema.budgetLedgerEntries.reservationId, r.reservationId), eq(schema.budgetLedgerEntries.kind, 'settle'))))[0]!.memo;
    expect(memo).toMatch(/OVERAGE 50 uUSD/); expect(memo).toMatch(/covered by budget headroom/);
    await expectLedgerMatchesBudgets(w.ws, { [ag.id]: 1000, [ws.id]: 100_000 });
  });

  it('higher actual usage beyond headroom is clamped to the tightest budget (cap never broken) and the clamp is recorded', async () => {
    const { w, ag, ws, r } = await setup(120); // agent limit 120, reservation 100 => at most 120 can settle
    const out = await settle(t.db, r.reservationId, { inputTokens: 150, outputTokens: 50, providerReported: true, price });
    expect(out).toEqual({ settledMicro: 120, releasedMicro: 0 });
    const b = await budgetRow(ag.id); expect([b.reservedMicro, b.settledMicro, b.limitMicro]).toEqual([0, 120, 120]);
    expect((await budgetRow(ws.id)).settledMicro).toBe(120);
    const memo = (await t.db.select().from(schema.budgetLedgerEntries).where(and(eq(schema.budgetLedgerEntries.reservationId, r.reservationId), eq(schema.budgetLedgerEntries.kind, 'settle'))))[0]!.memo;
    expect(memo).toMatch(/OVERAGE 100 uUSD/); expect(memo).toMatch(/clamped: settled 120, 80 uUSD exceeded budget headroom/);
    expect((await events(w.run, 'BUDGET_SETTLED'))[0]!.payload).toMatchObject({ overageMicro: 100, unbilledMicro: 80, settledMicro: 120 });
    await expectLedgerMatchesBudgets(w.ws, { [ag.id]: 120, [ws.id]: 100_000 });
  });

  it('settle is idempotent (sequential + concurrent) and later calls cannot change the outcome', async () => {
    const { w, ag, r } = await setup();
    const results = await Promise.all(Array.from({ length: 5 }, () => settle(t.db, r.reservationId, { inputTokens: 40, outputTokens: 0, providerReported: true, price })));
    for (const x of results) expect(x).toEqual({ settledMicro: 40, releasedMicro: 60 });
    expect(await settle(t.db, r.reservationId, { inputTokens: 999, outputTokens: 0, providerReported: true, price })).toEqual({ settledMicro: 40, releasedMicro: 60 });
    const b = await budgetRow(ag.id); expect([b.reservedMicro, b.settledMicro]).toEqual([0, 40]);
    expect(await events(w.run, 'BUDGET_SETTLED')).toHaveLength(1);
  });

  it('release returns the whole hold, is idempotent, and a settled reservation cannot be released', async () => {
    const { w, ag, r } = await setup();
    await Promise.all([release(t.db, r.reservationId, 'provider failed'), release(t.db, r.reservationId), release(t.db, r.reservationId)]);
    const b = await budgetRow(ag.id); expect([b.reservedMicro, b.settledMicro]).toEqual([0, 0]);
    expect(await events(w.run, 'BUDGET_RELEASED')).toHaveLength(1);
    const [res] = await t.db.select().from(schema.budgetReservations).where(eq(schema.budgetReservations.id, r.reservationId));
    expect(res!.status).toBe('released');
    await expect(settle(t.db, r.reservationId, { inputTokens: 1, outputTokens: 1, providerReported: true, price })).rejects.toMatchObject({ code: 'RESERVATION_CLOSED' });
    await expectLedgerMatchesBudgets(w.ws);

    const s = await setup();
    await settle(t.db, s.r.reservationId, { inputTokens: 10, outputTokens: 0, providerReported: true, price });
    await release(t.db, s.r.reservationId); // no-op
    const sb = await budgetRow(s.ag.id); expect([sb.reservedMicro, sb.settledMicro]).toEqual([0, 10]);
    await expect(release(t.db, randomUUID())).rejects.toMatchObject({ code: 'RESERVATION_NOT_FOUND' });
  });

  it('concurrent settle + release of the same reservation resolves to exactly one outcome', async () => {
    const { w, ag, r } = await setup();
    const out = await Promise.allSettled([
      settle(t.db, r.reservationId, { inputTokens: 25, outputTokens: 0, providerReported: true, price }),
      release(t.db, r.reservationId),
    ]);
    expect(out.length).toBe(2);
    const b = await budgetRow(ag.id);
    expect(b.reservedMicro).toBe(0);
    expect([0, 25]).toContain(b.settledMicro);
    await expectLedgerMatchesBudgets(w.ws);
  });
});

describe('summarize & listLedger', () => {
  it('summarize derives numbers from stored rows only and counts each reservation once', async () => {
    const w = await world(true);
    await ensureBudget(t.db, { workspaceId: w.ws, scope: 'workspace', name: 'WS', limitMicro: 10_000 });
    await ensureBudget(t.db, { workspaceId: w.ws, scope: 'agent', scopeId: w.agent, name: 'Agent', limitMicro: 5_000 });
    await ensureBudget(t.db, { workspaceId: w.ws, scope: 'run', scopeId: w.run, name: 'Run', limitMicro: 1_000 });
    const a = await reserve(t.db, mk(w)); const b = await reserve(t.db, mk(w)); const c = await reserve(t.db, mk(w));
    if (!a.ok || !b.ok || !c.ok) throw new Error('setup');
    await settle(t.db, a.reservationId, { inputTokens: 30, outputTokens: 20, providerReported: true, price });   // 50 of 100
    await settle(t.db, b.reservationId, { inputTokens: 80, outputTokens: 40, providerReported: true, price });   // 120 of 100
    // c stays active (100 reserved); then force a breach
    await reserve(t.db, mk(w, { estInputTokens: 5000, maxOutputTokens: 0 }));
    const s = await summarize(t.db, w.ws);
    expect(s.budgets.map((x) => x.scope).sort()).toEqual(['agent', 'run', 'workspace']);
    const run = s.budgets.find((x) => x.scope === 'run')!;
    expect(run).toMatchObject({ limitMicro: 1000, settledMicro: 170, reservedMicro: 100, remainingMicro: 730, percentUsed: 27 });
    expect(s.byAgent).toHaveLength(1);
    expect(s.byAgent[0]).toMatchObject({ agentId: w.agent, agentName: 'Analyst', settledMicro: 170, simulatedSettledMicro: 170, reservedMicro: 100, inputTokens: 110, outputTokens: 60, calls: 2 });
    expect(s.estimateVsActual).toMatchObject({ settledReservations: 2, estimatedMicro: 200, actualMicro: 170, varianceMicro: -30, actualPercentOfEstimate: 85 });
    expect(s.estimateVsActual.recent).toHaveLength(2);
    expect(s.spend).toEqual({ simulatedMicro: 170, liveMicro: 0 });
    expect(s.incidents.filter((i) => i.kind === 'breach')).toHaveLength(1);
  });

  it('listLedger paginates with a stable cursor (no duplicates / gaps) and filters', async () => {
    const w = await world(false);
    await ensureBudget(t.db, { workspaceId: w.ws, scope: 'run', scopeId: w.run, name: 'Run', limitMicro: 100_000 });
    for (let i = 0; i < 7; i++) {
      const r = await reserve(t.db, mk(w, { simulated: false }));
      if (r.ok && i % 2 === 0) await settle(t.db, r.reservationId, { inputTokens: 10, outputTokens: 0, providerReported: true, price });
    }
    const all = await listLedger(t.db, w.ws, { limit: 500 });
    expect(all.total).toBe(7 + 4 * 2); expect(all.items.length).toBe(all.total); expect(all.nextCursor).toBeNull();
    const seen: string[] = []; let cursor: string | null = null; let pages = 0;
    do {
      const p = await listLedger(t.db, w.ws, { limit: 4, cursor });
      seen.push(...p.items.map((x) => x.id)); cursor = p.nextCursor; pages++;
    } while (cursor);
    expect(pages).toBe(4); expect(seen).toEqual(all.items.map((x) => x.id)); expect(new Set(seen).size).toBe(seen.length);
    expect((await listLedger(t.db, w.ws, { kind: 'settle' })).total).toBe(4);
    expect((await listLedger(t.db, w.ws, { simulated: true })).total).toBe(0);
    expect((await listLedger(t.db, w.ws, { runId: w.run, kind: 'reserve', limit: 3 })).items).toHaveLength(3);
    await expect(listLedger(t.db, w.ws, { cursor: 'garbage' })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });
});

describe('budget increase requires an approved + consumed approval', () => {
  it('limit only changes after approval; apply consumes it once and writes a limit_change ledger entry', async () => {
    const w = await world();
    const b = await ensureBudget(t.db, { workspaceId: w.ws, scope: 'run', scopeId: w.run, name: 'Run', limitMicro: 1000, warnPercent: 50 });
    const r = await reserve(t.db, mk(w, { estInputTokens: 700, maxOutputTokens: 0 })); // 70% -> warned
    expect(r.ok).toBe(true); expect((await budgetRow(b.id)).warned).toBe(true);

    await expect(requestIncrease(t.db, { workspaceId: w.ws, budgetId: b.id, newLimitMicro: 1000, reason: 'same', requestedBy: 'op' })).rejects.toMatchObject({ code: 'INVALID_INCREASE' });
    const ap = await requestIncrease(t.db, { workspaceId: w.ws, budgetId: b.id, newLimitMicro: 2000, reason: 'need more headroom', requestedBy: 'op' });
    expect(ap).toMatchObject({ kind: 'budget_increase', status: 'pending', riskCategory: 'budget_change', estimatedCostMicro: 1000 });
    expect((await requestIncrease(t.db, { workspaceId: w.ws, budgetId: b.id, newLimitMicro: 2000, reason: 'need more headroom', requestedBy: 'op' })).id).toBe(ap.id); // identical pending request is reused
    expect((await events(w.run)).filter((e) => e.type === 'APPROVAL_REQUESTED')).toHaveLength(0); // run-less event, not on the run stream

    // pending => cannot apply; limit untouched
    await expect(applyApprovedIncrease(t.db, ap.id)).rejects.toMatchObject({ code: 'APPROVAL_NOT_APPLICABLE' });
    expect((await budgetRow(b.id)).limitMicro).toBe(1000);

    await decideApproval(t.db, { approvalId: ap.id, decision: 'approve', actionHash: ap.actionHash, decidedBy: 'boss' });
    expect((await budgetRow(b.id)).limitMicro).toBe(1000); // approved but not yet applied
    const nb = await applyApprovedIncrease(t.db, ap.id);
    expect(nb.limitMicro).toBe(2000); expect(nb.warned).toBe(false); // 35% < 50% => warning re-armed
    const [consumed] = await t.db.select().from(schema.approvalRequests).where(eq(schema.approvalRequests.id, ap.id));
    expect(consumed!.consumedAt).not.toBeNull();
    const lc = await listLedger(t.db, w.ws, { kind: 'limit_change' });
    expect(lc.items).toHaveLength(1); expect(lc.items[0]).toMatchObject({ deltaLimitMicro: 1000, budgetId: b.id });
    expect(lc.items[0]!.memo).toMatch(/need more headroom/);
    await expectLedgerMatchesBudgets(w.ws, { [b.id]: 1000 });

    // replay: second apply (even concurrently) fails, limit unchanged
    await expect(applyApprovedIncrease(t.db, ap.id)).rejects.toMatchObject({ code: 'APPROVAL_NOT_APPLICABLE' });
    expect((await budgetRow(b.id)).limitMicro).toBe(2000);
    expect((await listLedger(t.db, w.ws, { kind: 'limit_change' })).total).toBe(1);
  });

  it('rejected approval and tool_call approvals can never raise a limit; concurrent applies raise it once', async () => {
    const w = await world();
    const b = await ensureBudget(t.db, { workspaceId: w.ws, scope: 'run', scopeId: w.run, name: 'Run', limitMicro: 1000 });
    const rej = await requestIncrease(t.db, { workspaceId: w.ws, budgetId: b.id, newLimitMicro: 5000, reason: 'please', requestedBy: 'op' });
    await decideApproval(t.db, { approvalId: rej.id, decision: 'reject', actionHash: rej.actionHash, decidedBy: 'boss' });
    await expect(applyApprovedIncrease(t.db, rej.id)).rejects.toMatchObject({ code: 'APPROVAL_NOT_APPLICABLE' });

    const [tc] = await t.db.insert(schema.approvalRequests).values({ workspaceId: w.ws, kind: 'tool_call', title: 't', proposedTool: 'x', proposedParams: { budgetId: b.id, newLimitMicro: 9 }, actionHash: 'a'.repeat(64), riskLevel: 'high', riskCategory: 'budget_change', status: 'approved', decidedAt: new Date(), decidedBy: 'x' }).returning();
    await expect(applyApprovedIncrease(t.db, tc!.id)).rejects.toMatchObject({ code: 'APPROVAL_NOT_APPLICABLE' });

    const ok = await requestIncrease(t.db, { workspaceId: w.ws, budgetId: b.id, newLimitMicro: 3000, reason: 'ok', requestedBy: 'op' });
    await decideApproval(t.db, { approvalId: ok.id, decision: 'approve', actionHash: ok.actionHash, decidedBy: 'boss' });
    const res = await Promise.allSettled(Array.from({ length: 5 }, () => applyApprovedIncrease(t.db, ok.id)));
    expect(res.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    expect((await budgetRow(b.id)).limitMicro).toBe(3000);
    expect((await listLedger(t.db, w.ws, { kind: 'limit_change' })).total).toBe(1);
  });
});
