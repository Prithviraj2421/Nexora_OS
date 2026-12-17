import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { and, eq, schema } from '@nexora/database';
import type { ProviderResponse } from '@nexora/contracts';
import {
  makeWorld, makeCtx, drain, start, chain, agentNode, SpyProvider, steps, approvalsOf, jobsOf, runRow, events, assertGapFree, assertLedgerMatchesBudgets, deferred, waitFor, type World,
} from './helpers';
import { cancelRun } from '../src';

/**
 * Regression guard for "cancelling a paused_budget run seemed to take ~15s": cancelRun must never wait on another run's long-running job
 * (the provider call happens outside any transaction) and must leave nothing active behind. The 15s seen in the dev stack was Next dev
 * on-demand route compilation / machine load (GET /api/health stalled the same way), not a database lock.
 */
let w: World;
beforeAll(async () => { w = await makeWorld(); });
afterAll(async () => { await w?.t.cleanup(); });

const resp = (action: ProviderResponse['action']): ProviderResponse => ({ action, usage: { inputTokens: 100, outputTokens: 20, providerReported: false }, latencyMs: 0, model: 'sim-1', mode: 'simulation' });
const PROMPT = 2_000; // generous CI bound; a healthy cancel takes tens of ms

async function timed<T>(fn: () => Promise<T>): Promise<{ ms: number; value: T }> { const t = performance.now(); const value = await fn(); return { ms: performance.now() - t, value }; }

async function assertNothingActive(runId: string, o: { inFlightJob?: boolean } = {}) {
  const res = await w.db.select().from(schema.budgetReservations).where(and(eq(schema.budgetReservations.runId, runId), eq(schema.budgetReservations.status, 'active')));
  expect(res).toHaveLength(0);
  expect((await approvalsOf(w.db, runId)).filter((a) => a.status === 'pending')).toHaveLength(0);
  expect(await jobsOf(w.db, runId, 'queued')).toHaveLength(0);
  // the leased job whose provider call is still pending is allowed to exist until that call returns (its result is then discarded)
  expect(await jobsOf(w.db, runId, 'active')).toHaveLength(o.inFlightJob ? 1 : 0);
  const st = await steps(w.db, runId);
  expect(Object.values(st).filter((s) => !['completed', 'failed', 'cancelled', 'skipped'].includes(s.status))).toHaveLength(0);
  assertGapFree(await events(w.db, runId));
}

describe('cancel latency', () => {
  it('paused_budget, paused_approval and a running run (slow model call in flight) all cancel promptly without waiting on any job', async () => {
    // 1. a run paused on its budget (provider never called)
    const budgetRun = await start(w, chain([agentNode('r', w.atlas.id, 'Research competitor pricing')]));
    await w.db.update(schema.budgets).set({ limitMicro: 10 }).where(and(eq(schema.budgets.scope, 'run'), eq(schema.budgets.scopeId, budgetRun.id)));
    await drain(makeCtx(w, { provider: new SpyProvider() }));
    expect((await runRow(w.db, budgetRun.id)).status).toBe('paused_budget');

    // 2. a run paused on an approval
    const approvalRun = await start(w, chain([agentNode('write', w.scribe.id, 'Write the pricing report')]), { simulation: { scenario: 'sensitive_publish' } });
    await drain(makeCtx(w));
    expect((await runRow(w.db, approvalRun.id)).status).toBe('paused_approval');
    expect((await approvalsOf(w.db, approvalRun.id)).filter((a) => a.status === 'pending')).toHaveLength(1);

    // 3. a third run whose model call is stuck "in the provider" (simulated slow latency) while the other two are cancelled
    const gate = deferred(); const slow = new SpyProvider();
    slow.setHook(async () => { await gate.promise; return resp({ kind: 'final', output: 'too late' } as ProviderResponse['action']); });
    const runningRun = await start(w, chain([agentNode('slow', w.atlas.id, 'Research competitor pricing')]));
    const worker = drain(makeCtx(w, { provider: slow }));
    await waitFor(() => slow.inFlight === 1);
    expect((await runRow(w.db, runningRun.id)).status).toBe('running');

    const a = await timed(() => cancelRun(w.db, budgetRun.id, 'regression: paused_budget', { by: 'tester' }));
    expect(a.value!.status).toBe('cancelled'); expect(a.ms).toBeLessThan(PROMPT);
    expect((await runRow(w.db, budgetRun.id)).status).toBe('cancelled');
    await assertNothingActive(budgetRun.id);

    const b = await timed(() => cancelRun(w.db, approvalRun.id, 'regression: paused_approval', { by: 'tester' }));
    expect(b.ms).toBeLessThan(PROMPT);
    expect((await runRow(w.db, approvalRun.id)).status).toBe('cancelled');
    await assertNothingActive(approvalRun.id);

    const c = await timed(() => cancelRun(w.db, runningRun.id, 'regression: running', { by: 'tester' }));
    expect(c.ms).toBeLessThan(PROMPT); // the provider call is still pending: cancel does not wait for it
    expect(slow.inFlight).toBe(1);
    expect((await runRow(w.db, runningRun.id)).status).toBe('cancelled');
    await assertNothingActive(runningRun.id, { inFlightJob: true });

    gate.resolve(); await worker; // the late response is discarded
    expect((await runRow(w.db, runningRun.id)).status).toBe('cancelled');
    await assertNothingActive(runningRun.id);
    await assertLedgerMatchesBudgets(w.db);
  });
});
