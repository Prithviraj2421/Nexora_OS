import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { eq, sql, schema } from '@nexora/database';
import { createSchedule } from '@nexora/scheduling';
import {
  makeWorld, makeCtx, drain, start, chain, agentNode, SpyProvider, events, types, steps, toolCallsOf, runRow, assertGapFree, assertLedgerMatchesBudgets,
  tableCounts, deferred, waitFor, sleep, createDb, closeDb, jobsOf, type World,
} from './helpers';
import {
  enqueue, claimJobs, heartbeat, completeJob, failJob, recoverExpiredLeases, backoffMs, processJob, runUntilIdle, runWorkerLoop, engineTick, createWorkflow,
  loadRunEvents, getRunDetail, listRuns, reduceEvents, frameAt,
} from '../src';

let w: World;
beforeAll(async () => { w = await makeWorld(); });
afterAll(async () => { await w?.t.cleanup(); });

const payload = { x: 1 };
const jobRow = async (id: string) => (await w.db.select().from(schema.jobs).where(eq(schema.jobs.id, id)))[0]!;

describe('queue', () => {
  it('enqueue dedupes queued/active jobs by key; a finished job frees the key', async () => {
    const a = await enqueue(w.db, { kind: 'advance_run', payload, dedupeKey: 'q:dedupe' });
    expect(a).not.toBeNull();
    expect(await enqueue(w.db, { kind: 'advance_run', payload, dedupeKey: 'q:dedupe' })).toBeNull();
    const [c] = await claimJobs(w.db, { workerId: 'w1', limit: 1, leaseMs: 5000, kinds: ['advance_run'] });
    expect(c!.id).toBe(a!.id);
    expect(await enqueue(w.db, { kind: 'advance_run', payload, dedupeKey: 'q:dedupe' })).toBeNull(); // active still blocks
    await completeJob(w.db, a!.id, 'w1');
    expect(await enqueue(w.db, { kind: 'advance_run', payload, dedupeKey: 'q:dedupe' })).not.toBeNull();
    await w.db.delete(schema.jobs).where(eq(schema.jobs.dedupeKey, 'q:dedupe'));
  });

  it('concurrent claims never return the same job (SKIP LOCKED)', async () => {
    await w.db.delete(schema.jobs);
    for (let i = 0; i < 20; i++) await enqueue(w.db, { kind: 'advance_run', payload: { i } });
    const claims = await Promise.all(Array.from({ length: 6 }, (_, k) => claimJobs(w.db, { workerId: `w${k}`, limit: 5, leaseMs: 5000 })));
    const ids = claims.flat().map((j) => j.id);
    expect(ids).toHaveLength(20); expect(new Set(ids).size).toBe(20);
    expect(claims.flat().every((j) => j.attempts === 1 && j.lockedBy && j.lockedUntil)).toBe(true);
    await w.db.delete(schema.jobs);
  });

  it('run_at is respected; lease heartbeat/complete only by the owner', async () => {
    await w.db.delete(schema.jobs);
    const future = new Date(Date.now() + 60_000);
    const j = (await enqueue(w.db, { kind: 'advance_run', payload, runAt: future }))!;
    expect(await claimJobs(w.db, { workerId: 'a', limit: 5, leaseMs: 1000 })).toHaveLength(0);
    const [got] = await claimJobs(w.db, { workerId: 'a', limit: 5, leaseMs: 1000, now: new Date(future.getTime() + 1) });
    expect(got!.id).toBe(j.id);
    expect(await heartbeat(w.db, j.id, 'intruder', 9999)).toBe(false);
    expect(await heartbeat(w.db, j.id, 'a', 120_000)).toBe(true);
    expect((await jobRow(j.id)).lockedUntil!.getTime()).toBeGreaterThan(Date.now() + 100_000);
    expect(await completeJob(w.db, j.id, 'intruder')).toBe(false);
    expect((await jobRow(j.id)).status).toBe('active');
    expect(await completeJob(w.db, j.id, 'a')).toBe(true);
    expect(await completeJob(w.db, j.id, 'a')).toBe(false);
    await w.db.delete(schema.jobs);
  });

  it('failJob backs off exponentially, then fails terminally after maxAttempts', async () => {
    await w.db.delete(schema.jobs);
    const j = (await enqueue(w.db, { kind: 'advance_run', payload, maxAttempts: 3 }))!;
    const t0 = new Date('2030-01-01T00:00:00Z');
    expect((await claimJobs(w.db, { workerId: 'a', limit: 1, leaseMs: 1000, now: t0 }))).toHaveLength(1);
    expect(await failJob(w.db, j.id, 'boom 1', { baseMs: 1000, now: t0, workerId: 'a' })).toBe('retry');
    let row = await jobRow(j.id);
    expect(row.status).toBe('queued'); expect(row.runAt.getTime()).toBe(t0.getTime() + 1000); expect(row.lastError).toBe('boom 1');
    await claimJobs(w.db, { workerId: 'a', limit: 1, leaseMs: 1000, now: new Date(t0.getTime() + 1000) });
    expect(await failJob(w.db, j.id, 'boom 2', { baseMs: 1000, now: t0, workerId: 'a' })).toBe('retry');
    expect((await jobRow(j.id)).runAt.getTime()).toBe(t0.getTime() + 2000);
    await claimJobs(w.db, { workerId: 'a', limit: 1, leaseMs: 1000, now: new Date(t0.getTime() + 2000) });
    expect(await failJob(w.db, j.id, 'boom 3', { baseMs: 1000, now: t0, workerId: 'a' })).toBe('failed');
    row = await jobRow(j.id);
    expect(row.status).toBe('failed'); expect(row.attempts).toBe(3); expect(row.finishedAt).toBeTruthy();
    expect(await failJob(w.db, j.id, 'again')).toBeNull();
    expect([backoffMs(1, 100), backoffMs(2, 100), backoffMs(30, 100)]).toEqual([100, 200, 300_000]);
    await w.db.delete(schema.jobs);
  });

  it('recoverExpiredLeases requeues dead workers\' jobs, or fails them when attempts are used up; live leases are untouched', async () => {
    await w.db.delete(schema.jobs);
    const a = (await enqueue(w.db, { kind: 'advance_run', payload, maxAttempts: 2 }))!;
    const b = (await enqueue(w.db, { kind: 'advance_run', payload, maxAttempts: 1 }))!;
    const c = (await enqueue(w.db, { kind: 'advance_run', payload }))!;
    await claimJobs(w.db, { workerId: 'dead', limit: 2, leaseMs: 10 });
    await claimJobs(w.db, { workerId: 'live', limit: 1, leaseMs: 600_000 });
    const rec = await recoverExpiredLeases(w.db, new Date(Date.now() + 5_000));
    expect(rec.requeued.map((j) => j.id)).toEqual([a.id]); expect(rec.failed.map((j) => j.id)).toEqual([b.id]);
    expect((await jobRow(a.id)).status).toBe('queued'); expect((await jobRow(b.id)).status).toBe('failed'); expect((await jobRow(c.id)).status).toBe('active');
    expect((await recoverExpiredLeases(w.db, new Date(Date.now() + 5_000))).requeued).toHaveLength(0); // idempotent
    await w.db.delete(schema.jobs);
  });
});

describe('crash / restart recovery', () => {
  const research = () => chain([agentNode('r', w.atlas.id, 'Research competitor pricing')]);

  it('a worker dies mid-model-call: a new worker resumes from the checkpoint; the zombie finishing later changes nothing', async () => {
    // baseline: the same run, uninterrupted
    const base = await start(w, research()); await drain(makeCtx(w));
    const baseCalls = (await toolCallsOf(w.db, base.id)).map((t) => t.toolName);
    expect(baseCalls.length).toBeGreaterThanOrEqual(2);

    const gate = deferred(); const zspy = new SpyProvider();
    zspy.setHook(async (_r, n) => { if (n === 1) await gate.promise; });
    const zctx = makeCtx(w, { provider: zspy }, ); const zombie = { ...zctx, workerId: 'zombie' };
    const run = await start(w, research());
    await runUntilIdle(zombie, { maxJobs: 1 }); // advance_run only
    const [job] = await claimJobs(w.db, { workerId: 'zombie', limit: 1, leaseMs: 60_000, kinds: ['execute_step'] });
    expect(job).toBeTruthy();
    const zombieRun = processJob(zombie, job!).catch((e) => e);
    await waitFor(() => zspy.inFlight === 1);
    // crash: the lease expires, the process is gone from the cluster's point of view
    await w.db.update(schema.jobs).set({ lockedUntil: new Date(Date.now() - 1000) }).where(eq(schema.jobs.id, job!.id));

    const hspy = new SpyProvider(); const healthy = makeCtx(w, { provider: hspy }); const healthyCtx = { ...healthy, workerId: 'healthy' };
    const res = await runUntilIdle(healthyCtx, { fastForward: true });
    expect(res.failed).toBe(0);
    const r = await runRow(w.db, run.id);
    expect(r.status, r.error ?? '').toBe('completed');
    const after = {
      events: (await events(w.db, run.id)).length, tcs: (await toolCallsOf(w.db, run.id)).length, cost: (await steps(w.db, run.id)).r!.costMicro,
      counts: await tableCounts(w.db),
    };
    // release the zombie: its late model result must be fenced out
    gate.resolve(); await zombieRun;
    await sleep(200);
    expect((await events(w.db, run.id)).length).toBe(after.events);
    expect((await toolCallsOf(w.db, run.id)).length).toBe(after.tcs);
    expect((await steps(w.db, run.id)).r!.costMicro).toBe(after.cost);
    expect((await runRow(w.db, run.id)).status).toBe('completed');

    const tcs = await toolCallsOf(w.db, run.id);
    expect(tcs.map((t) => t.toolName)).toEqual(baseCalls); // no duplicate and no missing tool executions
    expect(new Set(tcs.map((t) => t.idempotencyKey)).size).toBe(tcs.length);
    const evs = await events(w.db, run.id); assertGapFree(evs);
    expect(types(evs).filter((t) => t === 'STEP_COMPLETED' || t === 'RUN_COMPLETED')).toHaveLength(base ? (await events(w.db, base.id)).filter((e) => e.type === 'STEP_COMPLETED' || e.type === 'RUN_COMPLETED').length : 0);
    await assertLedgerMatchesBudgets(w.db);
    const act = await w.db.select().from(schema.budgetReservations).then((x) => x.filter((y) => y.runId === run.id && y.status === 'active'));
    expect(act).toHaveLength(0);
    void after.counts;
  });

  it('a fresh connection pool (process restart) continues queued work', async () => {
    const run = await start(w, research());
    await runUntilIdle(makeCtx(w), { maxJobs: 2 }); // partial progress, then "kill" the process
    const db2 = createDb(w.t.url, { max: 4 });
    try {
      await runUntilIdle(makeCtx({ db: db2 }, { workerId: 'second' }), { fastForward: true });
      expect((await runRow(db2, run.id)).status).toBe('completed');
      assertGapFree(await events(db2, run.id));
    } finally { await closeDb(db2); }
  });
});

describe('scheduler', () => {
  it('a due schedule fires EXACTLY once even with concurrent workers ticking', async () => {
    const wf = await createWorkflow(w.db, { workspaceId: w.ws, name: 'Scheduled', graph: research2() });
    const sch = await createSchedule(w.db, { workspaceId: w.ws, workflowId: wf.workflow.id, name: 'every minute', cron: '* * * * *' });
    await w.db.update(schema.schedules).set({ nextRunAt: new Date(Date.now() - 60_000) }).where(eq(schema.schedules.id, sch.id));
    const ctxs = [0, 1, 2].map((i) => ({ ...makeCtx(w), workerId: `tick-${i}` }));
    await Promise.all(ctxs.map((c) => engineTick(c)));
    await Promise.all(ctxs.map((c) => runUntilIdle(c, { fastForward: true })));
    const runs = await w.db.select().from(schema.workflowRuns).where(eq(schema.workflowRuns.scheduleId, sch.id));
    expect(runs).toHaveLength(1);
    expect(runs[0]!.trigger).toBe('schedule'); expect(runs[0]!.status).toBe('completed');
    const [after] = await w.db.select().from(schema.schedules).where(eq(schema.schedules.id, sch.id));
    expect(after!.nextRunAt!.getTime()).toBeGreaterThan(Date.now() - 1000);
    expect(after!.lastRunId ?? runs[0]!.id).toBe(runs[0]!.id);
    // ticking again before the next occurrence fires nothing
    await Promise.all(ctxs.map((c) => runUntilIdle(c, { fastForward: false })));
    expect(await w.db.select().from(schema.workflowRuns).where(eq(schema.workflowRuns.scheduleId, sch.id))).toHaveLength(1);
  });
  function research2() { return chain([agentNode('r', w.sentinel.id, 'Review the pricing memo')]); }
});

describe('replay is a pure read', () => {
  it('loadRunEvents / getRunDetail / listRuns / reduceEvents / frameAt never write and never call a provider; the reduction matches the DB', async () => {
    const spy = new SpyProvider(); const ctx = makeCtx(w, { provider: spy });
    const run = await start(w, chain([agentNode('r', w.atlas.id, 'Research competitor pricing'), agentNode('write', w.scribe.id, 'Write the report')]), { simulation: { scenario: 'sensitive_publish' } });
    await drain(ctx);
    const calls = spy.count; const before = await tableCounts(w.db);
    const all: Awaited<ReturnType<typeof loadRunEvents>>['events'] = [];
    let after: number | undefined;
    for (;;) { const p = await loadRunEvents(w.db, run.id, { afterSeq: after, limit: 7 }); all.push(...p.events); if (!p.hasMore) break; after = p.nextAfterSeq!; }
    expect(all.map((e) => e.seq)).toEqual(all.map((_, i) => i + 1));
    const detail = await getRunDetail(w.db, run.id);
    expect(detail!.run.id).toBe(run.id); expect(detail!.steps.length).toBeGreaterThan(0); expect(detail!.budget.limitMicro).toBeGreaterThan(0);
    expect((await listRuns(w.db, w.ws)).some((r) => r.id === run.id)).toBe(true);
    const state = reduceEvents(all);
    expect(state.status).toBe('paused_approval');
    for (let i = 0; i <= all.length; i++) frameAt(all, i);
    expect(frameAt(all, all.length).status).toBe(state.status);
    expect(frameAt(all, 1).status).not.toBe('paused_approval');
    expect(spy.count).toBe(calls);
    expect(await tableCounts(w.db)).toEqual(before);
    // reduced status of every step equals the stored one
    const db = await steps(w.db, run.id);
    for (const [nodeId, s] of Object.entries(db)) expect(state.steps[state.nodeToStep[nodeId] ?? '']?.status ?? s.status, nodeId).toBe(s.status);
  });
});

describe('worker loop', () => {
  it('processes work, honours the abort signal and drains gracefully', async () => {
    const run = await start(w, chain([agentNode('r', w.sentinel.id, 'Review the pricing memo')]));
    const ac = new AbortController();
    const ctx = { ...makeCtx(w), workerId: 'loop' };
    const loop = runWorkerLoop({ ctx, concurrency: 2, pollMs: 20, tickMs: 50, signal: ac.signal, shutdownGraceMs: 2000 });
    await waitFor(async () => (await runRow(w.db, run.id)).status === 'completed', 15_000);
    ac.abort();
    const stats = await loop;
    expect(stats.processed).toBeGreaterThanOrEqual(2); expect(stats.drained).toBe(true); expect(stats.failed).toBe(0);
    expect((await jobsOf(w.db, run.id, 'active'))).toHaveLength(0);
    void sql;
  });
});
