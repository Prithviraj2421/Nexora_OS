/**
 * C — budget integrity under attack: races on one agent budget, hostile numbers (API and engine), settle clamping, cancellation, and
 * the database CHECK backstop reached with raw SQL.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, schema, sql } from '@nexora/database';
const ZERO_PRICE = { inputPerMTokMicro: 0, outputPerMTokMicro: 0 };
import { release, reserve, settle } from '@nexora/budget-engine';
import { cancelRun } from '@nexora/orchestration';
import { expectDbError } from '../../helpers/expect';
import {
  addAgent, agentNode, assertLedgerMatchesBudgets, chain, deferred, drain, makeCtx, makeWorld, runRow, SpyProvider, start, waitFor, type World,
} from '../../../packages/orchestration/tests/helpers';

let w: World;
beforeAll(async () => { w = await makeWorld(); });
afterAll(async () => { await w?.t.cleanup(); });

const agentBudget = async (agentId: string) => (await w.db.select().from(schema.budgets).where(eq(schema.budgets.scopeId, agentId)))[0]!;
const code = async (p: Promise<unknown>) => { try { await p; return 'OK'; } catch (e) { return (e as { code?: string }).code ?? String(e); } };

describe('races on one agent budget', () => {
  it('10 runs racing for one small agent budget: only reservations that fit reach the provider, the rest are blocked BEFORE spend, the cap is never exceeded', async () => {
    // measure the size of one model-call reservation with an unconstrained agent
    const probe = await addAgent(w, 'Probe', 'Probe', ['calculate'], { budgetLimitMicro: 50_000_000 });
    const pr = await start(w, chain([agentNode('p', probe.id, 'probe')]));
    await drain(makeCtx(w));
    const led = await w.db.select().from(schema.budgetLedgerEntries).where(eq(schema.budgetLedgerEntries.runId, pr.id));
    const A = led.find((l) => l.kind === 'reserve')!.deltaReservedMicro;
    expect(A).toBeGreaterThan(0);

    // the smallest budget that still passes preflight (which wants room for at least one worst-case call) but cannot hold many reservations
    let racer = await addAgent(w, 'Racer', 'Racer', ['calculate'], { budgetLimitMicro: Math.floor(A * 2.5), maxConcurrency: 8 });
    let mult = 2.5; const first: Array<Awaited<ReturnType<typeof start>>> = [];
    for (;;) {
      try { first.push(await start(w, chain([agentNode('r', racer.id, 'race 0')]))); break; } catch (e) {
        if (!/preflight/i.test(String(e)) || mult > 12) throw e;
        mult += 1; racer = await addAgent(w, `Racer${mult}`, 'Racer', ['calculate'], { budgetLimitMicro: Math.floor(A * mult), maxConcurrency: 8 });
      }
    }
    const gate = deferred<void>(); const spy = new SpyProvider(); const racerCalls = () => spy.calls.filter((c) => c.agent.name.startsWith('Racer')).length;
    spy.setHook(async (req) => { if (req.agent.name.startsWith('Racer')) await gate.promise; return undefined; });
    const ctx = makeCtx(w, { provider: spy });
    const runs = [...first];
    for (let i = 1; i < 10; i++) runs.push(await start(w, chain([agentNode('r', racer.id, `race ${i}`)])));
    const drained = drain(ctx, { concurrency: 10, maxJobs: 300 });
    await waitFor(async () => {
      const rs = await Promise.all(runs.map((r) => runRow(w.db, r.id)));
      return racerCalls() >= 1 && rs.filter((r) => r.status === 'paused_budget').length >= 10 - racerCalls();
    }, 30_000);
    // while two calls are in flight the books already show both holds and never more than the cap
    const mid = await agentBudget(racer.id);
    expect(mid.reservedMicro + mid.settledMicro).toBeLessThanOrEqual(mid.limitMicro);
    expect(mid.reservedMicro).toBeGreaterThan(0);
    const holdable = Math.floor(mid.limitMicro / A);
    expect(racerCalls(), 'only reservations that fit were allowed to reach the provider').toBeLessThanOrEqual(holdable);
    expect(racerCalls()).toBeLessThan(10);
    gate.resolve(); await drained; await drain(ctx);

    expect(spy.calls.filter((c) => c.agent.name.startsWith('Racer')).length, 'provider calls = successful reservations').toBeLessThanOrEqual(holdable);
    const fin = await agentBudget(racer.id);
    expect(fin.reservedMicro + fin.settledMicro).toBeLessThanOrEqual(fin.limitMicro);
    const statuses = (await Promise.all(runs.map((r) => runRow(w.db, r.id)))).map((r) => r.status);
    expect(statuses.filter((s) => s === 'paused_budget').length).toBeGreaterThanOrEqual(10 - holdable);
    const inc = await w.db.select().from(schema.budgetIncidents).where(eq(schema.budgetIncidents.agentId, racer.id));
    expect(inc.some((i) => i.kind === 'breach')).toBe(true);
    await assertLedgerMatchesBudgets(w.db);
  }, 90_000);

  it('raw engine race: 40 parallel reservations against a budget that holds exactly 7 — exactly 7 succeed, books equal the ledger', async () => {
    const agent = await addAgent(w, 'EngineRacer', 'Racer', ['calculate'], { budgetLimitMicro: 7_000 });
    const run = await start(w, chain([agentNode('x', agent.id, 'x')]), { budgetLimitMicro: 10_000_000 });
    const mk = (i: number) => reserve(w.db, { workspaceId: w.ws, runId: run.id, stepId: run.id, agentId: agent.id, purpose: 'race', estInputTokens: 0, maxOutputTokens: 0, price: ZERO_PRICE, extraMicro: 1_000, idempotencyKey: `race:${run.id}:${i}`, simulated: true });
    const res = await Promise.all(Array.from({ length: 40 }, (_, i) => mk(i)));
    expect(res.filter((r) => r.ok)).toHaveLength(7);
    const b = await agentBudget(agent.id);
    expect(b.reservedMicro).toBe(7_000);
    // the same idempotency key can never reserve twice
    const again = await Promise.all(Array.from({ length: 10 }, () => mk(0)));
    expect(new Set(again.map((r) => (r.ok ? r.reservationId : 'x'))).size).toBe(1);
    expect((await agentBudget(agent.id)).reservedMicro).toBe(7_000);
    await assertLedgerMatchesBudgets(w.db);
  });
});

describe('settle / release can neither exceed limits nor be replayed', () => {
  async function held(limit: number, hold: number) {
    const agent = await addAgent(w, `Settler-${Math.random().toString(36).slice(2, 7)}`, 'Settler', ['calculate'], { budgetLimitMicro: limit });
    const run = await start(w, chain([agentNode('x', agent.id, 'x')]), { budgetLimitMicro: 10_000_000 });
    const r = await reserve(w.db, { workspaceId: w.ws, runId: run.id, stepId: run.id, agentId: agent.id, purpose: 't', estInputTokens: 0, maxOutputTokens: 0, price: ZERO_PRICE, extraMicro: hold, idempotencyKey: `held:${run.id}`, simulated: true });
    if (!r.ok) throw new Error('reservation failed');
    return { agent, run, reservationId: r.reservationId };
  }

  it('a settlement far above the reservation is clamped to the headroom: reserved + settled never exceeds the limit, and the overage is recorded as unbilled', async () => {
    const { agent, reservationId } = await held(5_000, 2_000);
    const price = { inputPerMTokMicro: 1_000_000, outputPerMTokMicro: 1_000_000 };
    const s = await settle(w.db, reservationId, { inputTokens: 9_000_000, outputTokens: 9_000_000, providerReported: true, price });
    const b = await agentBudget(agent.id);
    expect(b.settledMicro).toBeLessThanOrEqual(b.limitMicro);
    expect(b.settledMicro + b.reservedMicro).toBeLessThanOrEqual(b.limitMicro);
    expect(s.settledMicro).toBeLessThanOrEqual(5_000);
    const memo = (await w.db.select().from(schema.budgetLedgerEntries).where(eq(schema.budgetLedgerEntries.reservationId, reservationId))).map((l) => l.memo).join(' ');
    expect(memo).toMatch(/OVERAGE|clamped/);
    await assertLedgerMatchesBudgets(w.db);
  });

  it('hostile usage numbers (negative, fractional, NaN, Infinity, unsafe, string) are refused by the engine; nothing is settled', async () => {
    const { agent, reservationId } = await held(5_000, 2_000);
    const price = { inputPerMTokMicro: 1_000_000, outputPerMTokMicro: 1_000_000 };
    for (const bad of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 53, 2 ** 53 + 2, '5' as unknown as number, null as unknown as number, 1e300])
      expect(await code(settle(w.db, reservationId, { inputTokens: bad, outputTokens: 0, providerReported: false, price })), String(bad)).toBe('INVALID_INPUT');
    expect(await code(settle(w.db, reservationId, { inputTokens: 0, outputTokens: 0, providerReported: false, price, extraMicro: -5 }))).toBe('INVALID_INPUT');
    const b = await agentBudget(agent.id);
    expect(b.settledMicro).toBe(0); expect(b.reservedMicro).toBe(2_000);
    for (const bad of [-1, 0.5, Number.NaN, 2 ** 53])
      expect(await code(reserve(w.db, { workspaceId: w.ws, runId: reservationId, stepId: 'x', agentId: agent.id, purpose: 't', estInputTokens: bad, maxOutputTokens: 0, price, idempotencyKey: `bad:${bad}`, simulated: true })), String(bad)).toBe('INVALID_INPUT');
    await assertLedgerMatchesBudgets(w.db);
  });

  it('settle is idempotent, release after settle is a no-op, settle after release is refused (no double charge, no resurrection)', async () => {
    const a = await held(10_000, 3_000);
    const s1 = await settle(w.db, a.reservationId, { inputTokens: 0, outputTokens: 0, providerReported: false, price: ZERO_PRICE, extraMicro: 1_000 });
    const s2 = await settle(w.db, a.reservationId, { inputTokens: 0, outputTokens: 0, providerReported: false, price: ZERO_PRICE, extraMicro: 9_000 });
    expect(s2.settledMicro).toBe(s1.settledMicro);
    await release(w.db, a.reservationId);
    const b = await agentBudget(a.agent.id);
    expect(b).toMatchObject({ settledMicro: 1_000, reservedMicro: 0 });
    const c = await held(10_000, 3_000);
    await release(w.db, c.reservationId); await release(w.db, c.reservationId);
    expect(await code(settle(w.db, c.reservationId, { inputTokens: 0, outputTokens: 0, providerReported: false, price: ZERO_PRICE, extraMicro: 100 }))).toBe('RESERVATION_CLOSED');
    expect((await agentBudget(c.agent.id)).reservedMicro).toBe(0);
    expect(await code(settle(w.db, '11111111-1111-4111-8111-111111111111', { inputTokens: 0, outputTokens: 0, providerReported: false, price: ZERO_PRICE }))).toBe('RESERVATION_NOT_FOUND');
    await assertLedgerMatchesBudgets(w.db);
  });

  it('parallel settle/release of ONE reservation books it exactly once', async () => {
    const a = await held(10_000, 4_000);
    await Promise.all([
      ...Array.from({ length: 6 }, () => settle(w.db, a.reservationId, { inputTokens: 0, outputTokens: 0, providerReported: false, price: ZERO_PRICE, extraMicro: 2_500 }).catch(() => undefined)),
      ...Array.from({ length: 6 }, () => release(w.db, a.reservationId).catch(() => undefined)),
    ]);
    const b = await agentBudget(a.agent.id);
    expect(b.reservedMicro).toBe(0);
    expect([0, 2_500]).toContain(b.settledMicro);
    await assertLedgerMatchesBudgets(w.db);
  });
});

describe('cancelled runs release their reservations', () => {
  it('cancelling while the model call is in flight leaves no active reservation and no phantom spend on the agent budget', async () => {
    const agent = await addAgent(w, 'Cancellee', 'Cancellee', ['calculate'], { budgetLimitMicro: 5_000_000 });
    const gate = deferred<void>(); const spy = new SpyProvider();
    spy.setHook(async (req) => { if (req.agent.name === 'Cancellee') await gate.promise; return undefined; });
    const ctx = makeCtx(w, { provider: spy });
    const run = await start(w, chain([agentNode('c', agent.id, 'in flight')]));
    const drained = drain(ctx);
    await waitFor(() => spy.calls.some((c) => c.agent.name === 'Cancellee'), 15_000);
    expect((await agentBudget(agent.id)).reservedMicro).toBeGreaterThan(0);
    await cancelRun(w.db, run.id, 'security test');
    expect((await agentBudget(agent.id)).reservedMicro).toBe(0);
    gate.resolve(); await drained; await drain(ctx);
    const rows = await w.db.select().from(schema.budgetReservations).where(eq(schema.budgetReservations.runId, run.id));
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.status !== 'active')).toBe(true);
    expect((await runRow(w.db, run.id)).status).toBe('cancelled');
    const b = await agentBudget(agent.id);
    expect(b.reservedMicro).toBe(0);
    await assertLedgerMatchesBudgets(w.db);
  });
});

describe('the database CHECK backstop holds even for hand-written SQL', () => {
  it('reserved + settled > limit, negative amounts and ledger edits are rejected by PostgreSQL itself', async () => {
    const agent = await addAgent(w, 'Backstop', 'Backstop', ['calculate'], { budgetLimitMicro: 1_000 });
    const b = await agentBudget(agent.id);
    await expectDbError(w.db.execute(sql`update budgets set reserved_micro = limit_micro + 1 where id = ${b.id}`), /budgets_cap/);
    await expectDbError(w.db.execute(sql`update budgets set settled_micro = 600, reserved_micro = 600 where id = ${b.id}`), /budgets_cap/);
    await expectDbError(w.db.execute(sql`update budgets set reserved_micro = -1 where id = ${b.id}`), /budgets_nonneg/);
    await expectDbError(w.db.execute(sql`update budgets set limit_micro = -1 where id = ${b.id}`), /budgets_nonneg|budgets_cap/);
    await expectDbError(w.db.execute(sql`update budgets set settled_micro = 9223372036854775807 where id = ${b.id}`), /budgets_cap|out of range/);
    await expectDbError(w.db.execute(sql`update budget_ledger_entries set delta_settled_micro = 0`), /append-only/);
    await expectDbError(w.db.execute(sql`delete from budget_ledger_entries`), /append-only/);
    const after = await agentBudget(agent.id);
    expect(after).toMatchObject({ reservedMicro: 0, settledMicro: 0, limitMicro: 1_000 });
  });
});
