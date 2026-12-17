import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createTestDb, type TestDb } from '../../../tests/helpers/testdb';
import { workspaces, toolDefinitions, workflowRuns, runSteps, tasks, budgets, executionEvents, appendEvent, eq, and } from '@nexora/database';
import { TOOL_NAMES } from '@nexora/contracts';
import { createAgent, updateAgent, cloneAgent, setAgentStatus, getAgentWithMetrics, listAgentsWithMetrics, AgentServiceError } from './agent-service';
import { routeTask, persistRoutingDecision, validateRecommendation } from './routing';

let t: TestDb; let ws: string; let ws2: string;
const input = (name: string, extra: Record<string, unknown> = {}) => ({
  name, role: 'Analyst', description: 'desc', systemInstructions: 'Do the work.', capabilityTags: ['market_research'], allowedTools: ['search_company_data'], budgetLimitMicro: 1_000_000, ...extra,
});
const code = async (p: Promise<unknown>) => { try { await p; return null; } catch (e) { return e instanceof AgentServiceError ? e.code : `other:${(e as Error).message}`; } };

async function seedRun(w = ws) {
  const [run] = await t.db.insert(workflowRuns).values({ workspaceId: w, name: 'r', graphSnapshot: { nodes: [], edges: [] }, status: 'running' }).returning();
  return run!;
}

beforeAll(async () => {
  t = await createTestDb();
  [{ id: ws }, { id: ws2 }] = await t.db.insert(workspaces).values([{ slug: 'a', name: 'A' }, { slug: 'b', name: 'B' }]).returning({ id: workspaces.id }) as [{ id: string }, { id: string }];
  await t.db.insert(toolDefinitions).values(TOOL_NAMES.map((name) => ({ name, description: name, permission: `tool:${name}`, risk: 'low', riskCategory: 'none', sideEffect: 'none', timeoutMs: 1000 })));
});
afterAll(async () => { await t?.cleanup(); });

describe('agent CRUD', () => {
  it('creates an agent with capabilities, tool permissions and an agent budget row', async () => {
    const a = await createAgent(t.db, ws, input('Crud', { capabilityTags: ['b', 'a', 'a'], allowedTools: ['calculate', 'search_company_data'] }));
    expect(a.capabilityTags).toEqual(['a', 'b']); expect(a.allowedTools).toEqual(['calculate', 'search_company_data']);
    expect(a.budget).toEqual({ limitMicro: 1_000_000, reservedMicro: 0, settledMicro: 0, remainingMicro: 1_000_000 });
    const [b] = await t.db.select().from(budgets).where(and(eq(budgets.scope, 'agent'), eq(budgets.scopeId, a.id)));
    expect(b!.name).toBe('Agent: Crud');
  });

  it('validates input with AgentInputSchema and tool names against tool_definitions', async () => {
    expect(await code(createAgent(t.db, ws, { name: '', role: 'x', systemInstructions: 'y' }))).toBe('VALIDATION');
    expect(await code(createAgent(t.db, ws, input('BadTool', { allowedTools: ['rm_rf'] })))).toBe('UNKNOWN_TOOL');
    // nothing half-created
    expect((await listAgentsWithMetrics(t.db, ws, { includeArchived: true })).some((x) => x.name === 'BadTool')).toBe(false);
  });

  it('rejects duplicate active names per workspace (also under concurrency) but allows the same name in another workspace', async () => {
    await createAgent(t.db, ws, input('Dup'));
    expect(await code(createAgent(t.db, ws, input('Dup')))).toBe('DUPLICATE_NAME');
    const results = await Promise.all([createAgent(t.db, ws, input('Race')), createAgent(t.db, ws, input('Race'))].map((p) => p.then(() => 'ok', (e: AgentServiceError) => e.code)));
    expect(results.sort()).toEqual(['DUPLICATE_NAME', 'ok']);
    await expect(createAgent(t.db, ws2, input('Dup'))).resolves.toMatchObject({ name: 'Dup' });
  });

  it('partial update changes only given fields (defaults are not re-applied), replaces tags/tools, and syncs the budget', async () => {
    const a = await createAgent(t.db, ws, input('Upd', { maxIterations: 9, maxConcurrency: 3 }));
    const u = await updateAgent(t.db, a.id, { role: 'Lead', capabilityTags: ['x'], allowedTools: ['calculate'], budgetLimitMicro: 2_500_000 });
    expect(u).toMatchObject({ role: 'Lead', maxIterations: 9, maxConcurrency: 3, capabilityTags: ['x'], allowedTools: ['calculate'], name: 'Upd' });
    expect(u.budget!.limitMicro).toBe(2_500_000);
    expect(await code(updateAgent(t.db, a.id, { maxIterations: 99 }))).toBe('VALIDATION');
    expect(await code(updateAgent(t.db, a.id, { bogus: 1 }))).toBe('VALIDATION');
    expect(await code(updateAgent(t.db, a.id, { name: 'Dup' }))).toBe('DUPLICATE_NAME');
    expect(await code(updateAgent(t.db, a.id, { allowedTools: ['nope'] }))).toBe('UNKNOWN_TOOL');
    expect((await updateAgent(t.db, a.id, { name: 'Upd2' })).budget).toBeTruthy();
  });

  it('refuses to lower the budget below what is already reserved + settled', async () => {
    const a = await createAgent(t.db, ws, input('Spent'));
    await t.db.update(budgets).set({ settledMicro: 600_000 }).where(and(eq(budgets.scope, 'agent'), eq(budgets.scopeId, a.id)));
    expect(await code(updateAgent(t.db, a.id, { budgetLimitMicro: 500_000 }))).toBe('BUDGET_BELOW_USAGE');
    expect((await updateAgent(t.db, a.id, { budgetLimitMicro: 600_000 })).budget!.remainingMicro).toBe(0);
  });
});

describe('clone and status', () => {
  it('clones as "<name> (copy)" then "(copy 2)" with identical config, tools, caps and a fresh budget', async () => {
    const src = await createAgent(t.db, ws, input('Orig', { capabilityTags: ['p', 'q'], allowedTools: ['calculate'] }), { accent: '#123456', shape: 'torus' });
    await t.db.update(budgets).set({ settledMicro: 5 }).where(and(eq(budgets.scope, 'agent'), eq(budgets.scopeId, src.id)));
    const c1 = await cloneAgent(t.db, src.id); const c2 = await cloneAgent(t.db, src.id); const c3 = await cloneAgent(t.db, c1.id);
    expect(c1.name).toBe('Orig (copy)'); expect(c2.name).toBe('Orig (copy 2)'); expect(c3.name).toBe('Orig (copy 3)');
    expect(c1).toMatchObject({ capabilityTags: ['p', 'q'], allowedTools: ['calculate'], accent: '#123456', shape: 'torus', status: 'active' });
    expect(c1.budget).toEqual({ limitMicro: 1_000_000, reservedMicro: 0, settledMicro: 0, remainingMicro: 1_000_000 });
    expect(c1.id).not.toBe(src.id);
  });

  it('concurrent clones all get distinct names', async () => {
    const src = await createAgent(t.db, ws, input('Multi'));
    const clones = await Promise.all([1, 2, 3, 4].map(() => cloneAgent(t.db, src.id)));
    expect(new Set(clones.map((c) => c.name)).size).toBe(4);
  });

  it('enforces the status machine: archived -> active is refused, archived -> disabled allowed, clone of archived works', async () => {
    const a = await createAgent(t.db, ws, input('Life'));
    expect((await setAgentStatus(t.db, a.id, 'disabled')).status).toBe('disabled');
    expect((await setAgentStatus(t.db, a.id, 'active')).status).toBe('active');
    expect((await setAgentStatus(t.db, a.id, 'archived')).status).toBe('archived');
    expect(await code(setAgentStatus(t.db, a.id, 'active'))).toBe('INVALID_TRANSITION');
    expect(await code(updateAgent(t.db, a.id, { role: 'x' }))).toBe('ARCHIVED');
    const clone = await cloneAgent(t.db, a.id);
    expect(clone.status).toBe('active'); expect(clone.name).toBe('Life (copy)');
    // archiving frees the name; re-using it blocks un-archiving until renamed
    await createAgent(t.db, ws, input('Life'));
    expect(await code(setAgentStatus(t.db, a.id, 'disabled'))).toBe('DUPLICATE_NAME');
    expect(await code(setAgentStatus(t.db, '00000000-0000-4000-8000-00000000dead', 'active'))).toBe('NOT_FOUND');
  });
});

describe('metrics derive only from stored records', () => {
  it('returns explicit no-data for an agent with no history', async () => {
    const a = await createAgent(t.db, ws, input('Blank'));
    const m = (await getAgentWithMetrics(t.db, a.id)).metrics;
    expect(m).toMatchObject({ hasData: false, dataNote: 'no data', completedSteps: 0, failedSteps: 0, successRate: null, avgDurationMs: null, lastActivityAt: null, stepCostMicro: 0, inputTokens: 0, outputTokens: 0 });
    expect(m.recentActivity).toEqual([]); expect(m.workload.total).toBe(0);
  });

  it('computes counts, tokens, cost, average duration, workload, last activity and recent events from rows', async () => {
    const a = await createAgent(t.db, ws, input('Busy'));
    const other = await createAgent(t.db, ws, input('Other'));
    const run = await seedRun();
    const T0 = new Date('2026-01-01T10:00:00Z');
    const ms = (n: number) => new Date(T0.getTime() + n);
    const base = { runId: run.id, nodeType: 'agent_task', agentId: a.id };
    await t.db.insert(runSteps).values([
      { ...base, nodeId: 's1', status: 'completed', inputTokens: 100, outputTokens: 50, costMicro: 1200, startedAt: ms(0), finishedAt: ms(2000) },
      { ...base, nodeId: 's2', status: 'completed', inputTokens: 300, outputTokens: 70, costMicro: 800, startedAt: ms(0), finishedAt: ms(4000) },
      { ...base, nodeId: 's3', status: 'failed', inputTokens: 10, outputTokens: 0, costMicro: 5, startedAt: ms(0), finishedAt: ms(9000) },
      { ...base, nodeId: 's4', status: 'running', startedAt: ms(10_000) },
      { ...base, nodeId: 's5', status: 'ready' },
      { ...base, nodeId: 's6', status: 'pending' },
      { runId: run.id, nodeType: 'agent_task', agentId: other.id, nodeId: 'o1', status: 'completed', costMicro: 99_999, startedAt: ms(0), finishedAt: ms(1) },
    ]);
    await t.db.insert(tasks).values([{ workspaceId: ws, title: 't', objective: 'o', status: 'queued', assignedAgentId: a.id }, { workspaceId: ws, title: 't2', objective: 'o', status: 'draft', assignedAgentId: a.id }]);
    await t.db.update(budgets).set({ settledMicro: 2005 }).where(and(eq(budgets.scope, 'agent'), eq(budgets.scopeId, a.id)));
    for (let i = 0; i < 12; i++) await appendEvent(t.db, ws, { runId: run.id, type: 'COST_RECORDED', agentId: a.id, taskId: null, stepId: null, payload: { i, costMicro: 1 } });

    const m = (await getAgentWithMetrics(t.db, a.id)).metrics;
    expect(m).toMatchObject({ hasData: true, completedSteps: 2, failedSteps: 1, inputTokens: 410, outputTokens: 120, stepCostMicro: 2005, budgetSettledMicro: 2005 });
    expect(m.successRate).toBeCloseTo(2 / 3, 10);
    expect(m.avgDurationMs).toBe(3000); // (2000 + 4000) / 2, failed step excluded
    expect(m.workload).toEqual({ activeSteps: 2, queuedTasks: 1, total: 3 });
    expect(m.recentActivity).toHaveLength(10);
    expect(m.recentActivity[0]!.globalSeq).toBeGreaterThan(m.recentActivity[9]!.globalSeq);
    expect(m.recentActivity[0]!.payload).toMatchObject({ i: 11 });
    const [lastEv] = await t.db.select({ ts: executionEvents.ts }).from(executionEvents).where(eq(executionEvents.agentId, a.id)).orderBy(executionEvents.globalSeq);
    expect(new Date(m.lastActivityAt!).getTime()).toBeGreaterThanOrEqual(lastEv!.ts.getTime());
    // the other agent's spend does not leak in
    expect((await getAgentWithMetrics(t.db, other.id)).metrics.stepCostMicro).toBe(99_999);
    const list = await listAgentsWithMetrics(t.db, ws);
    expect(list.find((x) => x.id === a.id)!.metrics.completedSteps).toBe(2);
    expect(list.map((x) => x.name)).toEqual([...list.map((x) => x.name)].sort());
  });
});

describe('routing against the database', () => {
  it('derives workload from run_steps/tasks and budget from the agent budget row, and persists the decision with a ROUTING_DECIDED event', async () => {
    const w = (await t.db.insert(workspaces).values({ slug: 'routing', name: 'R' }).returning())[0]!.id;
    const mk = (name: string, extra: Record<string, unknown> = {}) => createAgent(t.db, w, input(name, { capabilityTags: ['market_research', 'source_analysis'], allowedTools: ['search_company_data', 'read_document'], maxConcurrency: 2, ...extra }));
    const busy = await mk('Alpha'); const idle = await mk('Beta'); const broke = await mk('Gamma', { budgetLimitMicro: 10 });
    const manager = await createAgent(t.db, w, input('Boss', { capabilityTags: ['market_research', 'source_analysis'] }), { isManager: true });
    const run = await seedRun(w);
    await t.db.insert(runSteps).values([{ runId: run.id, nodeId: 'a', nodeType: 'agent_task', agentId: busy.id, status: 'running' }, { runId: run.id, nodeId: 'b', nodeType: 'agent_task', agentId: busy.id, status: 'ready' }]);

    const req = { workspaceId: w, objective: 'Market research on sources', requiredCapabilities: ['market_research', 'source_analysis'], requiredTools: ['search_company_data'], estimatedCostMicro: 1000 };
    const d = await routeTask(t.db, req);
    expect(d.chosenAgentId).toBe(idle.id);
    const byName = Object.fromEntries(d.candidates.map((c) => [c.name, c]));
    expect(byName.Alpha!.factors.workload).toBe(0);
    expect(byName.Gamma!.disqualified).toMatch(/insufficient remaining budget/);
    expect(d.candidates.some((c) => c.agentId === manager.id)).toBe(false);
    expect(d.explanation).toMatch(/^Assigned to Beta because this task requires market research and source analysis\./);
    expect((await routeTask(t.db, { ...req, excludeAgentIds: [idle.id] })).chosenAgentId).toBe(busy.id);

    // validateRecommendation protects against an LLM choosing the broke/manager agent
    expect(validateRecommendation(d, [broke.id, manager.id, idle.id]).accepted).toEqual([idle.id]);

    const [task] = await t.db.insert(tasks).values({ workspaceId: w, title: 'T', objective: 'o' }).returning();
    const [step] = await t.db.select().from(runSteps).where(eq(runSteps.nodeId, 'a'));
    await persistRoutingDecision(t.db, { workspaceId: w, decision: d, taskId: task!.id, stepId: step!.id, runId: run.id, assign: true });
    const [tk] = await t.db.select().from(tasks).where(eq(tasks.id, task!.id));
    expect(tk!.assignedAgentId).toBe(idle.id); expect((tk!.routingDecision as { chosenAgentId: string }).chosenAgentId).toBe(idle.id);
    const [st] = await t.db.select().from(runSteps).where(eq(runSteps.id, step!.id));
    expect((st!.routingDecision as { explanation: string }).explanation).toBe(d.explanation);
    const evs = await t.db.select().from(executionEvents).where(and(eq(executionEvents.runId, run.id), eq(executionEvents.type, 'ROUTING_DECIDED')));
    expect(evs).toHaveLength(1);
    expect(evs[0]).toMatchObject({ agentId: idle.id, taskId: task!.id, stepId: step!.id });
    expect((evs[0]!.payload as { candidates: unknown[] }).candidates).toHaveLength(3);

    // a failing persist rolls back everything (unknown step) - no event, no task change
    const [t2] = await t.db.insert(tasks).values({ workspaceId: w, title: 'T2', objective: 'o' }).returning();
    await expect(persistRoutingDecision(t.db, { workspaceId: w, decision: d, taskId: t2!.id, stepId: '00000000-0000-4000-8000-00000000dead', runId: run.id })).rejects.toThrow(/step .* not found/);
    expect((await t.db.select().from(tasks).where(eq(tasks.id, t2!.id)))[0]!.routingDecision).toBeNull();
    expect(await t.db.select().from(executionEvents).where(and(eq(executionEvents.runId, run.id), eq(executionEvents.type, 'ROUTING_DECIDED')))).toHaveLength(1);
  });

  it('returns a null decision when no active agent qualifies', async () => {
    const w = (await t.db.insert(workspaces).values({ slug: 'empty', name: 'E' }).returning())[0]!.id;
    const d = await routeTask(t.db, { workspaceId: w, objective: 'anything', requiredCapabilities: ['x'] });
    expect(d.chosenAgentId).toBeNull(); expect(d.explanation).toMatch(/no active, non-manager agents/);
  });
});
