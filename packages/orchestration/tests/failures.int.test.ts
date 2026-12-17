import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { eq, schema } from '@nexora/database';
import { ProviderError, type ProviderResponse } from '@nexora/contracts';
import { setAgentStatus } from '@nexora/agents';
import {
  makeWorld, makeCtx, drain, start, chain, graph, agentNode, autoNode, E, START, END, SpyProvider, events, types, steps, toolCallsOf, jobsOf, runRow, assertGapFree,
  assertLedgerMatchesBudgets, addAgent, type World,
} from './helpers';
import { OrchestrationError, PreflightFailedError, recoverFailedStep, startRunDetailed } from '../src';

let w: World;
beforeAll(async () => { w = await makeWorld(); });
afterAll(async () => { await w?.t.cleanup(); });

const usage = { inputTokens: 50, outputTokens: 10, providerReported: false };
const finalResp = (text = 'done'): ProviderResponse => ({ action: { kind: 'final', output: { summary: text, text } }, usage, latencyMs: 0, model: 'sim-1', mode: 'simulation' });
const one = () => chain([agentNode('r', w.sentinel.id, 'Review the pricing memo')]);

describe('provider failures', () => {
  it('malformed provider output: bounded retries with backoff events, then the step and run fail', async () => {
    const spy = new SpyProvider(); const ctx = makeCtx(w, { provider: spy, retry: { baseMs: 10, maxAttempts: 3 } });
    const run = await start(w, one(), { simulation: { malformed: true } });
    await drain(ctx);
    expect(spy.count).toBe(3);
    const evs = await events(w.db, run.id); assertGapFree(evs);
    const retries = evs.filter((e) => e.type === 'RETRY_SCHEDULED');
    expect(retries.map((e) => [e.payload.attempt, e.payload.delayMs])).toEqual([[1, 10], [2, 20]]); // exponential backoff
    expect(retries[0]!.payload.error).toMatch(/malformed/);
    expect(types(evs).filter((t) => t === 'STEP_FAILED')).toHaveLength(1);
    const r = await runRow(w.db, run.id);
    expect(r.status).toBe('failed'); expect(r.error).toMatch(/malformed_output/);
    const st = (await steps(w.db, run.id)).r!;
    expect(st.status).toBe('failed'); expect(st.attempt).toBe(3);
    const [task] = await w.db.select().from(schema.tasks).where(eq(schema.tasks.runId, run.id));
    expect(task!.status).toBe('failed'); expect(task!.failureReason).toMatch(/malformed/);
    // the usage the failed calls carried was settled (real spend), nothing stays reserved
    expect(st.costMicro).toBeGreaterThan(0);
    await assertLedgerMatchesBudgets(w.db);
    expect(await w.db.select().from(schema.budgetReservations).then((x) => x.filter((y) => y.runId === run.id && y.status === 'active'))).toHaveLength(0);
  });

  it('a schema-invalid action from the model is treated as malformed output (retry, then fail); nothing executes', async () => {
    const spy = new SpyProvider();
    spy.setHook(() => ({ action: { kind: 'tool_call', tool: 42, input: 'x' } as never, usage, latencyMs: 0, model: 'sim-1', mode: 'simulation' }));
    const ctx = makeCtx(w, { provider: spy, retry: { baseMs: 1, maxAttempts: 2 } });
    const run = await start(w, one());
    await drain(ctx);
    expect(spy.count).toBe(2);
    expect((await runRow(w.db, run.id)).status).toBe('failed');
    expect(await toolCallsOf(w.db, run.id)).toHaveLength(0);
    expect((await events(w.db, run.id)).filter((e) => e.type === 'RETRY_SCHEDULED')).toHaveLength(1);
  });

  it('transient failures recover after N failures (retry then success) and the failed calls cost nothing', async () => {
    const spy = new SpyProvider(); const ctx = makeCtx(w, { provider: spy, retry: { baseMs: 1, maxAttempts: 4 } });
    const run = await start(w, one(), { simulation: { failTransientTimes: 2 } });
    await drain(ctx);
    const r = await runRow(w.db, run.id);
    expect(r.status, r.error ?? '').toBe('completed');
    expect(spy.count).toBe(3);
    const st = (await steps(w.db, run.id)).r!;
    expect(st.attempt).toBe(3); expect(st.status).toBe('completed');
    const evs = await events(w.db, run.id);
    expect(evs.filter((e) => e.type === 'RETRY_SCHEDULED')).toHaveLength(2);
    expect(evs.filter((e) => e.type === 'AGENT_STARTED').map((e) => e.payload.attempt)).toEqual([1, 2, 3]);
    expect(evs.filter((e) => e.type === 'BUDGET_RELEASED')).toHaveLength(2); // the two failed calls released their reservations
    expect(evs.filter((e) => e.type === 'MODEL_CALL_COMPLETED')).toHaveLength(1);
    const ledger = await w.db.select().from(schema.budgetLedgerEntries).where(eq(schema.budgetLedgerEntries.runId, run.id));
    expect(ledger.filter((l) => l.kind === 'settle').every((l) => l.deltaSettledMicro > 0)).toBe(true);
    await assertLedgerMatchesBudgets(w.db);
    // the retry waited: the job carried a future run_at until fast-forwarded, and the step recorded nextAttemptAt
    assertGapFree(evs);
  });

  it('retries are bounded: always-failing transient errors stop after maxAttempts', async () => {
    const spy = new SpyProvider(); const ctx = makeCtx(w, { provider: spy, retry: { baseMs: 1, maxAttempts: 3 } });
    const run = await start(w, one(), { simulation: { failTransientTimes: 5 } });
    await drain(ctx);
    expect(spy.count).toBe(3);
    expect((await runRow(w.db, run.id)).status).toBe('failed');
    expect((await steps(w.db, run.id)).r!.error).toMatch(/gave up after 3 attempts/);
  });

  it('the retry delay is honoured: nothing runs until the delayed job is due', async () => {
    const spy = new SpyProvider(); const ctx = makeCtx(w, { provider: spy, retry: { baseMs: 60_000, maxAttempts: 3 } });
    const run = await start(w, one(), { simulation: { failTransientTimes: 1 } });
    await drain(ctx, { fastForward: false });
    expect(spy.count).toBe(1);
    const st = (await steps(w.db, run.id)).r!;
    expect(st.status).toBe('ready'); expect(st.nextAttemptAt!.getTime()).toBeGreaterThan(Date.now() + 50_000);
    const queued = (await jobsOf(w.db, run.id, 'queued')).filter((j) => j.kind === 'execute_step');
    expect(queued).toHaveLength(1); expect(queued[0]!.runAt.getTime()).toBeGreaterThan(Date.now() + 50_000);
    await drain(ctx, { fastForward: false }); expect(spy.count).toBe(1); // still not due
    await drain(ctx, { fastForward: true });
    expect((await runRow(w.db, run.id)).status).toBe('completed'); expect(spy.count).toBe(2);
  });

  it('a provider timeout is retried; a later healthy attempt completes the run', async () => {
    const spy = new SpyProvider(); spy.setHook((_r, n) => (n <= 2 ? new Promise<never>(() => undefined) : undefined)); // hangs, ignores the abort signal
    const ctx = makeCtx(w, { provider: spy, modelTimeoutMs: 40, retry: { baseMs: 1, maxAttempts: 3 } });
    const run = await start(w, one());
    await drain(ctx);
    const r = await runRow(w.db, run.id);
    expect(r.status, r.error ?? '').toBe('completed');
    expect(spy.count).toBe(3);
    const retries = (await events(w.db, run.id)).filter((e) => e.type === 'RETRY_SCHEDULED');
    expect(retries).toHaveLength(2); expect(retries[0]!.payload.code).toBe('timeout');
    await assertLedgerMatchesBudgets(w.db);
  });

  it('persistent timeouts fail the run; operator recovery (retry) then completes it', async () => {
    const spy = new SpyProvider(); spy.setHook(() => new Promise<never>(() => undefined));
    const ctx = makeCtx(w, { provider: spy, modelTimeoutMs: 30, retry: { baseMs: 1, maxAttempts: 2 } });
    const run = await start(w, chain([agentNode('r', w.sentinel.id, 'Review the pricing memo'), agentNode('after', w.archivist.id, 'Archive the result')]));
    await drain(ctx);
    expect((await runRow(w.db, run.id)).status).toBe('failed');
    expect((await steps(w.db, run.id)).r!.error).toMatch(/timeout/);
    expect((await steps(w.db, run.id)).after!.status).toBe('skipped');
    spy.setHook(undefined);
    const st = (await steps(w.db, run.id)).r!;
    const rec = await recoverFailedStep(w.db, { runId: run.id, stepId: st.id, mode: 'retry', by: 'operator' });
    expect(rec.step.status).toBe('ready');
    expect((await runRow(w.db, run.id)).status).toBe('running');
    await drain(ctx);
    const r = await runRow(w.db, run.id);
    expect(r.status, r.error ?? '').toBe('completed');
    expect(await steps(w.db, run.id).then((s) => [s.r!.status, s.after!.status])).toEqual(['completed', 'completed']);
    const evs = await events(w.db, run.id); assertGapFree(evs);
    expect(evs.find((e) => e.type === 'RUN_RESUMED' && e.payload.recovered === true)).toBeTruthy();
    expect(evs.filter((e) => e.type === 'RUN_FAILED')).toHaveLength(1);
    await assertLedgerMatchesBudgets(w.db);
  });

  it('non-retryable errors fail immediately (no retry); unexpected exceptions are contained as fatal', async () => {
    const spy = new SpyProvider(); spy.setHook(() => { throw new ProviderError('auth', 'invalid api key', false); });
    const ctx = makeCtx(w, { provider: spy });
    const run = await start(w, one());
    await drain(ctx);
    expect(spy.count).toBe(1);
    expect(types(await events(w.db, run.id))).not.toContain('RETRY_SCHEDULED');
    expect((await steps(w.db, run.id)).r!.error).toMatch(/auth/);
    const spy2 = new SpyProvider(); spy2.setHook(() => { throw new TypeError('boom: sk-abcdefghijklmnopqrstuvwxyz012345'); });
    const run2 = await start(w, one());
    await drain(makeCtx(w, { provider: spy2 }));
    expect(spy2.count).toBe(1);
    expect((await runRow(w.db, run2.id)).status).toBe('failed');
    expect(JSON.stringify((await events(w.db, run2.id)).map((e) => e.payload))).not.toMatch(/sk-[A-Za-z0-9]{16,}/);
  });

  it('exceeding maxIterations fails the step (node.maxIterations tightens the agent limit)', async () => {
    const spy = new SpyProvider();
    spy.setHook((req) => ({ action: { kind: 'tool_call', tool: 'search_company_data', input: { dataset: 'competitors', query: `q${req.iteration}` } }, usage, latencyMs: 0, model: 'sim-1', mode: 'simulation' }));
    const ctx = makeCtx(w, { provider: spy });
    const run = await start(w, chain([agentNode('r', w.atlas.id, 'Research pricing', { maxIterations: 2 })]));
    await drain(ctx);
    expect(spy.count).toBe(2);
    expect((await steps(w.db, run.id)).r!.error).toMatch(/exceeded maxIterations \(2\)/);
    expect((await runRow(w.db, run.id)).status).toBe('failed');
    expect((await toolCallsOf(w.db, run.id))).toHaveLength(2);
  });

  it('a live run is NEVER silently served by the simulation provider', async () => {
    // preflight refuses when no live provider is configured...
    await expect(start(w, one(), { providerOverride: 'openai', openaiConfigured: false })).rejects.toBeInstanceOf(PreflightFailedError);
    // ...and even if a live run exists (provider configured at start time) a worker without that provider refuses instead of falling back
    await w.db.insert(schema.modelPricing).values({ provider: 'openai', model: 'sim-1', inputPerMTokMicro: 1000, outputPerMTokMicro: 2000, notes: 'test-only price row' }).onConflictDoNothing();
    const spy = new SpyProvider();
    const run = await start(w, one(), { providerOverride: 'openai', openaiConfigured: true });
    expect(run.simulated).toBe(false); expect(run.providerName).toBe('openai');
    await drain(makeCtx(w, { provider: spy }));
    expect(spy.count).toBe(0);
    const st = (await steps(w.db, run.id)).r!;
    expect(st.status).toBe('failed'); expect(st.error).toMatch(/provider unavailable.*refusing to fall back to simulation/);
    expect((await runRow(w.db, run.id)).status).toBe('failed');
    expect((await events(w.db, run.id)).every((e) => e.simulated === false)).toBe(true);
  });
});

describe('failure recovery: reassign and retry', () => {
  /** Atlas fails fatally on its 2nd model call (after it already used search_company_data); other agents are healthy. */
  const flaky = () => {
    const spy = new SpyProvider();
    spy.setHook((req) => { if (req.agent.name === 'Atlas' && req.iteration >= 2) throw new ProviderError('fatal', 'model exploded', false); });
    return spy;
  };
  const g = () => chain([agentNode('r', w.atlas.id, 'Research competitor pricing'), agentNode('after', w.archivist.id, 'Archive the result')]);

  async function failedRun() {
    const spy = flaky(); const ctx = makeCtx(w, { provider: spy });
    const run = await start(w, g());
    await drain(ctx);
    expect((await runRow(w.db, run.id)).status).toBe('failed');
    return { spy, ctx, run, step: (await steps(w.db, run.id)).r! };
  }

  it('reassign to a qualified agent: the failed step re-runs on it, skipped downstream revives, the run completes', async () => {
    const { spy, ctx, run, step } = await failedRun();
    const rep = await addAgent(w, 'Backup', 'Researcher', ['search_company_data', 'read_document', 'write_memory']);
    spy.setHook(undefined);
    const out = await recoverFailedStep(w.db, { runId: run.id, stepId: step.id, mode: 'reassign', agentId: rep.id, by: 'operator' });
    expect(out.step.agentId).toBe(rep.id); expect(out.step.status).toBe('ready');
    await drain(ctx);
    const r = await runRow(w.db, run.id);
    expect(r.status, r.error ?? '').toBe('completed');
    const st = await steps(w.db, run.id);
    expect(st.r!.status).toBe('completed'); expect(st.r!.agentId).toBe(rep.id); expect(st.after!.status).toBe('completed');
    const evs = await events(w.db, run.id); assertGapFree(evs);
    expect(evs.find((e) => e.type === 'TASK_ASSIGNED' && e.payload.recovered === true)!.agentId).toBe(rep.id);
    expect(evs.find((e) => e.type === 'RUN_RESUMED' && e.payload.recovered === true)).toBeTruthy();
    expect(evs.filter((e) => e.type === 'RETRY_SCHEDULED' && e.payload.recovered === true)).toHaveLength(1);
    const [task] = await w.db.select().from(schema.tasks).where(eq(schema.tasks.id, st.r!.taskId!));
    expect(task!.assignedAgentId).toBe(rep.id); expect(task!.status).toBe('completed');
    // the recovered attempt started from a clean slate (fresh attempt, new tool-call keys): no duplicate keys, all calls attributed
    const tcs = await toolCallsOf(w.db, run.id);
    expect(new Set(tcs.map((t) => t.idempotencyKey)).size).toBe(tcs.length);
    expect(tcs.some((t) => t.agentId === rep.id)).toBe(true);
    await assertLedgerMatchesBudgets(w.db);
  });

  it('reassign is refused for an inactive agent, one lacking the tools the step used, one without budget, and for non-failed steps', async () => {
    const { run, step } = await failedRun();
    const code = async (p: Promise<unknown>) => { try { await p; return 'no error'; } catch (e) { return e instanceof OrchestrationError ? `${e.code}: ${e.message}` : `other: ${String(e)}`; } };
    const inactive = await addAgent(w, 'Dormant', 'Researcher', ['search_company_data', 'read_document', 'write_memory']);
    await setAgentStatus(w.db, inactive.id, 'disabled');
    expect(await code(recoverFailedStep(w.db, { runId: run.id, stepId: step.id, mode: 'reassign', agentId: inactive.id, by: 'op' }))).toMatch(/RECOVERY_REFUSED.*disabled/);
    expect(await code(recoverFailedStep(w.db, { runId: run.id, stepId: step.id, mode: 'reassign', agentId: w.sentinel.id, by: 'op' }))).toMatch(/RECOVERY_REFUSED.*lacks required tool permission.*search_company_data/);
    const poor = await addAgent(w, 'Poor', 'Researcher', ['search_company_data', 'read_document', 'write_memory'], { budgetLimitMicro: 50 });
    expect(await code(recoverFailedStep(w.db, { runId: run.id, stepId: step.id, mode: 'reassign', agentId: poor.id, by: 'op' }))).toMatch(/RECOVERY_REFUSED.*insufficient budget/);
    expect(await code(recoverFailedStep(w.db, { runId: run.id, stepId: step.id, mode: 'reassign', by: 'op' }))).toMatch(/RECOVERY_REFUSED.*agentId/);
    const st = await steps(w.db, run.id);
    expect(await code(recoverFailedStep(w.db, { runId: run.id, stepId: st.after!.id, mode: 'retry', by: 'op' }))).toMatch(/RECOVERY_REFUSED.*skipped, not failed/);
    // nothing changed
    expect((await runRow(w.db, run.id)).status).toBe('failed');
    expect((await steps(w.db, run.id)).r!.status).toBe('failed');
    expect(await code(recoverFailedStep(w.db, { runId: run.id, stepId: '00000000-0000-4000-8000-000000000000', mode: 'retry', by: 'op' }))).toMatch(/NOT_FOUND/);
  });

  it('retry mode re-runs the same agent from a fresh attempt', async () => {
    const { spy, ctx, run, step } = await failedRun();
    spy.setHook(undefined);
    await recoverFailedStep(w.db, { runId: run.id, stepId: step.id, mode: 'retry', by: 'operator' });
    await drain(ctx);
    expect((await runRow(w.db, run.id)).status).toBe('completed');
    expect((await steps(w.db, run.id)).r!.agentId).toBe(w.atlas.id);
  });
});

describe('auto routing', () => {
  it('routes at execution time: ROUTING_DECIDED + TASK_ASSIGNED events, decision stored on step and task', async () => {
    const ctx = makeCtx(w);
    const run = await start(w, chain([autoNode('r', ['market_research'], 'research competitor pricing')]));
    await drain(ctx);
    const r = await runRow(w.db, run.id);
    expect(r.status, r.error ?? '').toBe('completed');
    const st = (await steps(w.db, run.id)).r!;
    expect(st.agentId).toBe(w.atlas.id);
    expect(st.routingDecision).toMatchObject({ chosenAgentId: w.atlas.id });
    const [task] = await w.db.select().from(schema.tasks).where(eq(schema.tasks.id, st.taskId!));
    expect(task!.assignedAgentId).toBe(w.atlas.id); expect(task!.routingDecision).toMatchObject({ chosenAgentId: w.atlas.id });
    const evs = await events(w.db, run.id);
    const rd = evs.find((e) => e.type === 'ROUTING_DECIDED')!;
    expect(rd.payload.chosenAgentId).toBe(w.atlas.id); expect(rd.payload.candidates).toEqual(expect.any(Array)); expect(rd.payload.explanation).toEqual(expect.any(String));
    const ta = evs.find((e) => e.type === 'TASK_ASSIGNED' && e.payload.routing === 'auto')!;
    expect(ta.agentId).toBe(w.atlas.id);
    expect(evs.findIndex((e) => e.type === 'ROUTING_DECIDED')).toBeLessThan(evs.findIndex((e) => e.type === 'AGENT_STARTED'));
  });

  it('no eligible agent => the step fails with the routing explanation', async () => {
    const solo = await makeWorld();
    try {
      const ctx = makeCtx(solo);
      // disable everyone: preflight cannot route, so create the run with routing that is valid at start, then disable agents
      const run = await start(solo, chain([autoNode('r', ['market_research'], 'research competitor pricing')]));
      for (const a of [solo.atlas, solo.vector, solo.scribe, solo.sentinel, solo.archivist]) await setAgentStatus(solo.db, a.id, 'disabled');
      await drain(ctx);
      const st = (await steps(solo.db, run.id)).r!;
      expect(st.status).toBe('failed'); expect(st.error).toMatch(/no eligible agent.*No agent was assigned/);
      expect((await runRow(solo.db, run.id)).status).toBe('failed');
      expect(types(await events(solo.db, run.id))).toContain('ROUTING_DECIDED');
      // and preflight refuses to start such a run in the first place
      await expect(start(solo, chain([autoNode('r', ['market_research'])]))).rejects.toBeInstanceOf(PreflightFailedError);
    } finally { await solo.t.cleanup(); }
  });
});

describe('startRun idempotency', () => {
  it('the same idempotency key returns the same run and creates nothing twice', async () => {
    const a = await startRunDetailed(w.db, { workspaceId: w.ws, graph: one(), idempotencyKey: 'key-1' });
    const b = await startRunDetailed(w.db, { workspaceId: w.ws, graph: one(), idempotencyKey: 'key-1' });
    expect(b.run.id).toBe(a.run.id); expect(a.created).toBe(true); expect(b.created).toBe(false);
    const [c, d] = await Promise.all([startRunDetailed(w.db, { workspaceId: w.ws, graph: one(), idempotencyKey: 'key-2' }), startRunDetailed(w.db, { workspaceId: w.ws, graph: one(), idempotencyKey: 'key-2' })]);
    expect(c.run.id).toBe(d.run.id);
    expect(await w.db.select().from(schema.runSteps).where(eq(schema.runSteps.runId, c.run.id))).toHaveLength(3);
  });
});

void graph; void START; void END; void E;
