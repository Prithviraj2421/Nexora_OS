import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { eq, schema } from '@nexora/database';
import { reduceEvents } from '@nexora/contracts';
import {
  makeWorld, makeCtx, drain, start, startAndDrain, chain, graph, agentNode, parNode, condNode, E, START, END, SpyProvider, events, types, steps, stepStatuses,
  artifacts, assertGapFree, assertLedgerMatchesBudgets, runRow, jobsOf, type World,
} from './helpers';

let w: World;
beforeAll(async () => { w = await makeWorld(); });
afterAll(async () => { await w?.t.cleanup(); });

describe('sequential run with five agents', () => {
  it('completes with handoffs, gap-free ordered events, tasks, artifacts and a balanced ledger', async () => {
    const spy = new SpyProvider();
    const ctx = makeCtx(w, { provider: spy });
    const g = chain([
      agentNode('research', w.atlas.id, 'Research competitor pricing for the market'),
      agentNode('analyze', w.vector.id, 'Analyse pricing {{steps.research.text}}'),
      agentNode('write', w.scribe.id, 'Write the pricing report'),
      agentNode('review', w.sentinel.id, 'Review the report'),
      agentNode('archive', w.archivist.id, 'Archive the outcome'),
    ]);
    const run = await startAndDrain(w, ctx, g);
    const r = await runRow(w.db, run.id);
    expect(r.status, r.error ?? '').toBe('completed');
    expect(r.simulated).toBe(true);
    expect(r.output).toMatchObject({ summary: expect.any(String) });

    const st = await steps(w.db, run.id);
    for (const id of ['research', 'analyze', 'write', 'review', 'archive']) {
      expect(st[id]!.status, id).toBe('completed');
      expect(st[id]!.attempt).toBe(1);
      expect(st[id]!.costMicro).toBeGreaterThan(0);
      expect(st[id]!.taskId, `${id} has a task`).toBeTruthy();
    }
    expect(st.start!.status).toBe('completed'); expect(st.end!.status).toBe('completed');

    // events: gap-free, ordered, complete lifecycle
    const evs = await events(w.db, run.id);
    assertGapFree(evs);
    const ty = types(evs);
    expect(ty[0]).toBe('RUN_CREATED'); expect(ty[1]).toBe('RUN_STARTED'); expect(ty.at(-1)).toBe('RUN_COMPLETED');
    expect(ty.filter((t) => t === 'AGENT_STARTED')).toHaveLength(5);
    expect(ty.filter((t) => t === 'STEP_COMPLETED')).toHaveLength(7); // 5 agents + start + end
    expect(ty.filter((t) => t === 'TASK_ASSIGNED')).toHaveLength(5);
    expect(ty).toContain('MODEL_CALL_STARTED'); expect(ty).toContain('MODEL_CALL_COMPLETED'); expect(ty).toContain('COST_RECORDED');
    expect(evs.every((e) => e.simulated)).toBe(true);
    // agents ran strictly in order
    const started = evs.filter((e) => e.type === 'AGENT_STARTED').map((e) => e.payload.nodeId);
    expect(started).toEqual(['research', 'analyze', 'write', 'review', 'archive']);
    // RUN_CREATED carries the graph per replay conventions
    const created = evs[0]!;
    expect((created.payload.nodes as unknown[]).length).toBe(7);
    expect(created.payload.nodes).toEqual(expect.arrayContaining([expect.objectContaining({ nodeId: 'research', stepId: st.research!.id, type: 'agent_task', agentId: w.atlas.id })]));
    expect((created.payload.edges as unknown[]).length).toBe(6);

    // handoffs: four edges between work steps, all accepted, with events
    const hs = await w.db.select().from(schema.handoffs).where(eq(schema.handoffs.runId, run.id));
    expect(hs).toHaveLength(4);
    expect(hs.every((h) => h.status === 'accepted' && h.acceptedAt)).toBe(true);
    expect(ty.filter((t) => t === 'HANDOFF_CREATED')).toHaveLength(4); expect(ty.filter((t) => t === 'HANDOFF_ACCEPTED')).toHaveLength(4);
    const h0 = evs.find((e) => e.type === 'HANDOFF_CREATED')!;
    expect(h0.payload).toMatchObject({ fromStepId: st.research!.id, toStepId: st.analyze!.id, fromAgentId: w.atlas.id, toAgentId: w.vector.id, summary: expect.any(String) });

    // upstream outputs reached the next agent (untrusted data channel) and interpolation worked
    const analyzeReq = spy.calls.find((c) => c.stepId === st.analyze!.id)!;
    expect(analyzeReq.upstream).toHaveLength(1);
    expect(analyzeReq.upstream[0]!.agentName).toBe('Atlas');
    expect(analyzeReq.objective).toContain('Analyse pricing ## Research findings');
    expect(analyzeReq.objective).not.toContain('{{');

    // artifacts persisted by the writer's tool call, linked to run/step
    const reps = await artifacts(w.db, run.id, 'report');
    expect(reps).toHaveLength(1);
    expect(reps[0]!.stepId).toBe(st.write!.id); expect(reps[0]!.simulated).toBe(true);
    expect(ty).toContain('ARTIFACT_CREATED');
    expect(await artifacts(w.db, run.id, 'published_report')).toHaveLength(0);

    // tasks mirror the steps
    const tasks = await w.db.select().from(schema.tasks).where(eq(schema.tasks.runId, run.id));
    expect(tasks).toHaveLength(5);
    expect(tasks.every((t) => t.status === 'completed' && t.completedAt && t.stepKey)).toBe(true);

    // money: run cost == sum(step cost) == RUN_COMPLETED.costMicro == run budget settled; ledger sums == columns
    const sum = Object.values(st).reduce((s, x) => s + x.costMicro, 0);
    expect(evs.at(-1)!.payload.costMicro).toBe(sum);
    const [rb] = await w.db.select().from(schema.budgets).where(eq(schema.budgets.scopeId, run.id));
    expect(rb!.settledMicro).toBe(sum); expect(rb!.reservedMicro).toBe(0);
    await assertLedgerMatchesBudgets(w.db);
    // no job left behind
    expect(await jobsOf(w.db, run.id, 'queued')).toHaveLength(0); expect(await jobsOf(w.db, run.id, 'active')).toHaveLength(0);
  });

  it('replaying the stored events reproduces the final state exactly', async () => {
    const ctx = makeCtx(w);
    const run = await startAndDrain(w, ctx, chain([agentNode('a', w.atlas.id), agentNode('b', w.scribe.id)]));
    const evs = await events(w.db, run.id);
    const state = reduceEvents(evs);
    const st = await steps(w.db, run.id);
    expect(state.status).toBe('completed'); expect(state.eventCount).toBe(evs.length);
    for (const s of Object.values(st)) expect(state.steps[s.id]!.status, s.nodeId).toBe(s.status);
    expect(state.runCostMicro).toBe(Object.values(st).reduce((a, s) => a + s.costMicro, 0));
  });
});

describe('parallel branches and merge', () => {
  const par = (max: number) => graph(
    [START, parNode(max), agentNode('p1', w.atlas.id, 'Research alpha market'), agentNode('p2', w.vector.id, 'Research beta market'), agentNode('p3', w.archivist.id, 'Research gamma market'),
      agentNode('merge', w.scribe.id, 'Merge {{steps.p1.summary}} and {{steps.p2.summary}} and {{steps.p3.summary}}'), END('merge')],
    [E('start', 'par'), E('par', 'p1'), E('par', 'p2'), E('par', 'p3'), E('p1', 'merge'), E('p2', 'merge'), E('p3', 'merge'), E('merge', 'end')],
  );

  it('fans out up to maxConcurrency, runs the merge only after every branch, and merges all outputs', async () => {
    const spy = new SpyProvider();
    const ctx = makeCtx(w, { provider: spy });
    const run = await start(w, par(2));
    // one advance: both slots are filled, the third branch waits, the merge is pending
    await drain(ctx, { maxJobs: 1 });
    let st = await stepStatuses(w.db, run.id);
    expect(Object.values({ p1: st.p1, p2: st.p2, p3: st.p3 }).sort()).toEqual(['pending', 'ready', 'ready']);
    expect(st.merge).toBe('pending');
    const queued = await jobsOf(w.db, run.id, 'queued');
    expect(queued.filter((j) => j.kind === 'execute_step')).toHaveLength(2);
    await drain(ctx);
    st = await stepStatuses(w.db, run.id);
    expect(Object.values(st).every((s) => s === 'completed'), JSON.stringify(st)).toBe(true);
    const evs = await events(w.db, run.id); assertGapFree(evs);
    const order = evs.filter((e) => e.type === 'AGENT_STARTED').map((e) => e.payload.nodeId as string);
    expect(order.at(-1)).toBe('merge');
    expect(order.slice(0, 3).sort()).toEqual(['p1', 'p2', 'p3']);
    // the third branch only started after one of the first two completed (max 2 in flight)
    const completedBeforeP3 = evs.slice(0, evs.findIndex((e) => e.type === 'AGENT_STARTED' && e.payload.nodeId === order[2])).filter((e) => e.type === 'STEP_COMPLETED' && e.payload.nodeId !== 'start' && e.payload.nodeId !== 'par');
    expect(completedBeforeP3.length).toBeGreaterThanOrEqual(1);
    // merge saw all three outputs, both as upstream data and through interpolation
    const s = await steps(w.db, run.id);
    const mergeReq = spy.calls.find((c) => c.stepId === s.merge!.id)!;
    expect(mergeReq.upstream.map((u) => u.stepId).sort()).toEqual([s.p1!.id, s.p2!.id, s.p3!.id].sort());
    expect(mergeReq.objective).not.toContain('{{');
    for (const id of ['p1', 'p2', 'p3']) expect(mergeReq.objective).toContain(String((s[id]!.output as { summary: string }).summary));
    const hs = await w.db.select().from(schema.handoffs).where(eq(schema.handoffs.toStepId, s.merge!.id));
    expect(hs).toHaveLength(3);
  });

  it('with maxConcurrency 3 all branches are in flight together', async () => {
    const ctx = makeCtx(w);
    const run = await start(w, par(3));
    await drain(ctx, { maxJobs: 1 });
    const st = await stepStatuses(w.db, run.id);
    expect([st.p1, st.p2, st.p3]).toEqual(['ready', 'ready', 'ready']);
    await drain(ctx);
    expect((await runRow(w.db, run.id)).status).toBe('completed');
  });

  it('respects a per-agent maxConcurrency of 1 even when the parallel node allows more', async () => {
    const solo = await (await import('./helpers')).addAgent(w, 'Solo', 'Researcher', ['search_company_data'], { maxConcurrency: 1 });
    const g = graph([START, parNode(3), agentNode('s1', solo.id, 'Research one'), agentNode('s2', solo.id, 'Research two'), END()],
      [E('start', 'par'), E('par', 's1'), E('par', 's2'), E('s1', 'end'), E('s2', 'end')]);
    const run = await start(w, g);
    const ctx = makeCtx(w);
    await drain(ctx, { maxJobs: 1 });
    const st = await stepStatuses(w.db, run.id);
    expect([st.s1, st.s2].sort()).toEqual(['pending', 'ready']);
    await drain(ctx);
    expect((await runRow(w.db, run.id)).status).toBe('completed');
  });
});

describe('conditional branching', () => {
  const g = () => graph(
    [{ ...START, data: { inputVariables: [{ name: 'depth', required: false, default: 'shallow' }] } },
      condNode({ source: 'variable', ref: 'depth', op: 'eq', value: 'deep' }),
      agentNode('deep', w.vector.id, 'Deep analysis of pricing'), agentNode('quick', w.archivist.id, 'Quick note on pricing'),
      agentNode('wrap', w.scribe.id, 'Wrap up'), END('wrap')],
    [E('start', 'cond'), E('cond', 'deep', 'true'), E('cond', 'quick', 'false'), E('deep', 'wrap'), E('quick', 'wrap'), E('wrap', 'end')],
  );

  it('takes the true branch and skips the other (with STEP_SKIPPED), then joins', async () => {
    const ctx = makeCtx(w);
    const run = await startAndDrain(w, ctx, g(), { inputs: { depth: 'DEEP' } });
    const st = await stepStatuses(w.db, run.id);
    expect(st).toMatchObject({ cond: 'completed', deep: 'completed', quick: 'skipped', wrap: 'completed', end: 'completed' });
    const evs = await events(w.db, run.id);
    const skipped = evs.filter((e) => e.type === 'STEP_SKIPPED');
    expect(skipped).toHaveLength(1); expect(skipped[0]!.payload.nodeId).toBe('quick');
    const condDone = evs.find((e) => e.type === 'STEP_COMPLETED' && e.payload.nodeId === 'cond')!;
    expect(condDone.payload.branch).toBe('true');
    expect(evs.filter((e) => e.type === 'AGENT_STARTED').map((e) => e.payload.nodeId)).toEqual(['deep', 'wrap']);
    // skipped branch never created a task or a model call
    const s = await steps(w.db, run.id);
    expect(s.quick!.taskId).toBeNull(); expect(s.quick!.attempt).toBe(0);
    assertGapFree(evs);
  });

  it('takes the false branch (input default applies) and skips the true branch', async () => {
    const ctx = makeCtx(w);
    const run = await startAndDrain(w, ctx, g());
    expect((await runRow(w.db, run.id)).inputs).toMatchObject({ depth: 'shallow' });
    expect(await stepStatuses(w.db, run.id)).toMatchObject({ deep: 'skipped', quick: 'completed', wrap: 'completed' });
    const state = reduceEvents(await events(w.db, run.id));
    const st = await steps(w.db, run.id);
    expect(state.steps[st.deep!.id]!.status).toBe('skipped');
  });

  it('a condition can read a previous step output (data path)', async () => {
    const ctx = makeCtx(w);
    const gr = graph(
      [START, agentNode('review', w.sentinel.id, 'Review the draft'),
        condNode({ source: 'step_output', ref: 'review', path: 'data.verdict', op: 'eq', value: 'changes_requested' }),
        agentNode('rework', w.scribe.id, 'Rework'), agentNode('ship', w.archivist.id, 'Ship'), END()],
      [E('start', 'review'), E('review', 'cond'), E('cond', 'rework', 'true'), E('cond', 'ship', 'false'), E('rework', 'end'), E('ship', 'end')],
    );
    const run = await startAndDrain(w, ctx, gr);
    const s = await steps(w.db, run.id);
    // the simulated reviewer has no upstream content, so it requests changes (grounded in its checklist)
    expect((s.review!.output as { data: { verdict: string } }).data.verdict).toBe('changes_requested');
    expect(await stepStatuses(w.db, run.id)).toMatchObject({ rework: 'completed', ship: 'skipped', end: 'completed' });
  });
});

describe('run completion output', () => {
  it('uses the end node outputFrom; falls back to the last completed work step', async () => {
    const ctx = makeCtx(w);
    const a = await startAndDrain(w, ctx, chain([agentNode('x', w.atlas.id), agentNode('y', w.archivist.id)], 'x'));
    const s1 = await steps(w.db, a.id);
    expect((await runRow(w.db, a.id)).output).toMatchObject({ summary: (s1.x!.output as { summary: string }).summary });
    const b = await startAndDrain(w, ctx, chain([agentNode('x', w.atlas.id), agentNode('y', w.archivist.id)], 'does_not_exist'));
    const s2 = await steps(w.db, b.id);
    expect((await runRow(w.db, b.id)).output).toMatchObject({ summary: (s2.y!.output as { summary: string }).summary });
  });
});
