import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { and, eq, schema, sql } from '@nexora/database';
import type { ProviderResponse } from '@nexora/contracts';
import {
  makeWorld, makeCtx, drain, start, chain, graph, agentNode, parNode, E, START, END, SpyProvider, events, types, steps, stepStatuses, artifacts, toolCallsOf, jobsOf,
  runRow, budgetsOfRun, assertGapFree, assertLedgerMatchesBudgets, addAgent, type World,
} from './helpers';
import { resumeBudgetBlocked } from '../src';

let w: World;
beforeAll(async () => { w = await makeWorld(); });
afterAll(async () => { await w?.t.cleanup(); });

const setRunLimit = (runId: string, limit: number) =>
  w.db.update(schema.budgets).set({ limitMicro: limit }).where(and(eq(schema.budgets.scope, 'run'), eq(schema.budgets.scopeId, runId)));

describe('budget hard stop', () => {
  it('blocks BEFORE the provider is called: step/task budget_blocked, run paused_budget, event + incident + notification; resumes after an increase', async () => {
    const spy = new SpyProvider(); const ctx = makeCtx(w, { provider: spy });
    const run = await start(w, chain([agentNode('r', w.atlas.id, 'Research competitor pricing'), agentNode('after', w.archivist.id)]));
    await setRunLimit(run.id, 10); // far below one model call
    await drain(ctx);
    expect(spy.count).toBe(0); // THE invariant: the provider is never called once the budget refuses
    const r = await runRow(w.db, run.id);
    expect(r.status).toBe('paused_budget'); expect(r.pauseReason).toBe('budget');
    expect(await stepStatuses(w.db, run.id)).toMatchObject({ r: 'budget_blocked', after: 'pending' });
    const st = await steps(w.db, run.id);
    const [task] = await w.db.select().from(schema.tasks).where(eq(schema.tasks.id, st.r!.taskId!));
    expect(task!.status).toBe('budget_blocked');
    const evs = await events(w.db, run.id); assertGapFree(evs);
    const blocked = evs.filter((e) => e.type === 'BUDGET_BLOCKED');
    expect(blocked).toHaveLength(1);
    expect(blocked[0]!.payload).toMatchObject({ scope: 'run', requestedMicro: expect.any(Number), remainingMicro: 10 });
    expect(blocked[0]!.payload.requestedMicro as number).toBeGreaterThan(10);
    expect(evs.filter((e) => e.type === 'RUN_PAUSED').map((e) => e.payload.reason)).toEqual(['budget']);
    expect(types(evs)).not.toContain('MODEL_CALL_STARTED');
    const inc = await w.db.select().from(schema.budgetIncidents).where(eq(schema.budgetIncidents.runId, run.id));
    expect(inc.map((i) => i.kind)).toEqual(['breach']);
    const notes = await w.db.select().from(schema.notifications).where(eq(schema.notifications.workspaceId, w.ws));
    expect(notes.some((n) => n.link === `/runs/${run.id}` && n.level === 'warning')).toBe(true);
    expect((await budgetsOfRun(w.db, run.id)).reservedMicro).toBe(0);
    // nothing is queued: a further drain (and further ticks) never calls the provider either
    expect((await jobsOf(w.db, run.id, 'queued')).length + (await jobsOf(w.db, run.id, 'active')).length).toBe(0);
    await drain(ctx); await drain(ctx);
    expect(spy.count).toBe(0);
    await assertLedgerMatchesBudgets(w.db);

    // increase applied -> resume
    await setRunLimit(run.id, 5_000_000);
    expect(await resumeBudgetBlocked(w.db, run.id)).toEqual({ resumed: 1 });
    expect(await resumeBudgetBlocked(w.db, run.id)).toEqual({ resumed: 0 }); // idempotent
    await drain(ctx);
    expect((await runRow(w.db, run.id)).status).toBe('completed');
    expect(spy.count).toBeGreaterThan(0);
    expect(types(await events(w.db, run.id))).toContain('RUN_RESUMED');
    assertGapFree(await events(w.db, run.id));
    await assertLedgerMatchesBudgets(w.db);
  });

  it('a hungry model exhausts the run budget mid-run: later iterations are refused and the provider stops being called', async () => {
    const spy = new SpyProvider(); const ctx = makeCtx(w, { provider: spy });
    const run = await start(w, chain([agentNode('r', w.atlas.id, 'Research competitor pricing')]), { simulation: { scenario: 'budget_hog' }, budgetLimitMicro: 14_000 });
    await drain(ctx);
    const r = await runRow(w.db, run.id);
    expect(r.status).toBe('paused_budget');
    const callsAtBlock = spy.count;
    expect(callsAtBlock).toBeGreaterThanOrEqual(1);
    const b = await budgetsOfRun(w.db, run.id);
    expect(b.settledMicro + b.reservedMicro).toBeLessThanOrEqual(b.limitMicro);
    expect(b.reservedMicro).toBe(0);
    const evs = await events(w.db, run.id);
    expect(evs.filter((e) => e.type === 'BUDGET_BLOCKED')).toHaveLength(1);
    // the BLOCK comes right after the last settle; there is no MODEL_CALL_STARTED after it
    const idx = evs.findIndex((e) => e.type === 'BUDGET_BLOCKED');
    expect(evs.slice(idx).some((e) => e.type === 'MODEL_CALL_STARTED')).toBe(false);
    await drain(ctx); await drain(ctx);
    expect(spy.count).toBe(callsAtBlock);
    // ledger sums == budget columns for every budget (agent, run, workspace)
    await assertLedgerMatchesBudgets(w.db);
    const stepsRow = (await steps(w.db, run.id)).r!;
    expect(stepsRow.status).toBe('budget_blocked');
    expect(stepsRow.costMicro).toBe(b.settledMicro);
  });

  it('concurrent reservations from parallel steps can never exceed the cap', async () => {
    const mk = (n: string) => addAgent(w, n, 'Researcher', ['search_company_data'], { maxOutputTokens: 2000 });
    const [c1, c2, c3] = [await mk('Conc1'), await mk('Conc2'), await mk('Conc3')];
    const spy = new SpyProvider(); const ctx = makeCtx(w, { provider: spy });
    const g = graph([START, parNode(3), agentNode('a', c1.id, 'Research alpha pricing'), agentNode('b', c2.id, 'Research beta pricing'), agentNode('c', c3.id, 'Research gamma pricing'), END()],
      [E('start', 'par'), E('par', 'a'), E('par', 'b'), E('par', 'c'), E('a', 'end'), E('b', 'end'), E('c', 'end')]);
    const run = await start(w, g, { budgetLimitMicro: 16_000, simulation: { latencyMs: 900 } });
    const res = await drain(ctx, { concurrency: 3 });
    expect(res.failed).toBe(0); // no job blew up on a CHECK violation
    expect(spy.maxInFlight).toBeGreaterThanOrEqual(2); // the reservations really overlapped
    const b = await budgetsOfRun(w.db, run.id);
    expect(b.reservedMicro + b.settledMicro).toBeLessThanOrEqual(b.limitMicro);
    const evs = await events(w.db, run.id); assertGapFree(evs);
    expect(evs.filter((e) => e.type === 'BUDGET_BLOCKED').length).toBeGreaterThanOrEqual(1);
    const st = await stepStatuses(w.db, run.id);
    expect(Object.values(st)).toContain('budget_blocked');
    expect((await runRow(w.db, run.id)).status).toBe('paused_budget');
    // every reservation that exists is accounted for in the ledger
    await assertLedgerMatchesBudgets(w.db);
    const resv = await w.db.select().from(schema.budgetReservations).where(eq(schema.budgetReservations.runId, run.id));
    expect(resv.filter((r) => r.status === 'active')).toHaveLength(0);
    // raise the limit: everything finishes
    await setRunLimit(run.id, 5_000_000);
    await resumeBudgetBlocked(w.db, run.id);
    await drain(ctx, { concurrency: 3 });
    expect((await runRow(w.db, run.id)).status).toBe('completed');
    await assertLedgerMatchesBudgets(w.db);
  });

  it('the tool cost is reserved BEFORE the tool runs: a blocked tool never executes; after an increase it runs once and is charged', async () => {
    const spy = new SpyProvider();
    const ok: ProviderResponse['usage'] = { inputTokens: 100, outputTokens: 20, providerReported: false };
    spy.setHook(async (req, n) => {
      if (req.agent.name !== 'Scribe' || n !== 1) return;
      // while the model reservation is active, shrink the run cap to "model reservation + 100" so the tool cost (1500) cannot fit after settlement
      const [resv] = await w.db.select().from(schema.budgetReservations).where(and(eq(schema.budgetReservations.runId, req.runId), eq(schema.budgetReservations.status, 'active')));
      await setRunLimit(req.runId, resv!.amountMicro + 100);
      // the call "uses" exactly its reservation (1 µUSD per input token in the simulated price table) => only 100 µUSD remain
      return { action: { kind: 'tool_call', tool: 'generate_report', input: { title: 'Cost test', markdown: '# body' } }, usage: { ...ok, inputTokens: resv!.amountMicro, outputTokens: 0 }, latencyMs: 0, model: 'sim-1', mode: 'simulation' };
    });
    const ctx = makeCtx(w, { provider: spy });
    const run = await start(w, chain([agentNode('write', w.scribe.id, 'Write the report')]));
    await drain(ctx);
    expect((await runRow(w.db, run.id)).status).toBe('paused_budget');
    expect(await artifacts(w.db, run.id)).toHaveLength(0); // the tool did NOT run
    const tcs = await toolCallsOf(w.db, run.id);
    expect(tcs).toHaveLength(1); expect(tcs[0]!.status).toBe('requested');
    expect(types(await events(w.db, run.id)).filter((t) => t === 'TOOL_CALL_COMPLETED')).toHaveLength(0);
    const callsBefore = spy.count;
    await setRunLimit(run.id, 5_000_000);
    await resumeBudgetBlocked(w.db, run.id);
    await drain(ctx);
    const r = await runRow(w.db, run.id);
    expect(r.status, r.error ?? '').toBe('completed');
    expect((await artifacts(w.db, run.id, 'report'))).toHaveLength(1);
    const [tc] = await toolCallsOf(w.db, run.id);
    expect(tc!.status).toBe('completed'); expect(tc!.costMicro).toBe(1500);
    expect(spy.count).toBe(callsBefore + 1); // only the follow-up iteration called the model; the tool call itself was not re-requested
    const evs = await events(w.db, run.id);
    expect(evs.filter((e) => e.type === 'COST_RECORDED' && e.payload.purpose === 'tool:generate_report')).toHaveLength(1);
    const st = (await steps(w.db, run.id)).write!;
    const [led] = await w.db.select({ s: sql<number>`sum(delta_settled_micro)::int` }).from(schema.budgetLedgerEntries)
      .where(and(eq(schema.budgetLedgerEntries.runId, run.id), eq(schema.budgetLedgerEntries.agentId, w.scribe.id)));
    expect(st.costMicro * 3).toBe(Number(led!.s)); // agent + run + workspace budgets each recorded the same spend (model + tool)
    await assertLedgerMatchesBudgets(w.db);
  });

  it('settles real spend: step cost equals the ledger and the simulated flag is carried everywhere', async () => {
    const ctx = makeCtx(w);
    const run = await start(w, chain([agentNode('write', w.scribe.id, 'Write the pricing report')]));
    await drain(ctx);
    const ledger = await w.db.select().from(schema.budgetLedgerEntries).where(eq(schema.budgetLedgerEntries.runId, run.id));
    expect(ledger.length).toBeGreaterThan(0);
    expect(ledger.every((l) => l.simulated)).toBe(true);
    const settle = ledger.filter((l) => l.kind === 'settle' && l.providerReported === false);
    expect(settle.length).toBeGreaterThan(0);
    const evs = await events(w.db, run.id);
    expect(evs.filter((e) => e.type === 'COST_RECORDED').every((e) => e.simulated && typeof e.payload.runCostMicro === 'number')).toBe(true);
    const last = evs.filter((e) => e.type === 'COST_RECORDED').at(-1)!;
    expect(last.payload.runCostMicro).toBe((await steps(w.db, run.id)).write!.costMicro);
  });
});
