import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TOOL_NAMES, validateGraph, WorkflowGraphSchema } from '@nexora/contracts';
import { and, appendEvent, eq, inArray, schema, sql, type Db } from '@nexora/database';
import { ensureBudget, reserve, settle } from '@nexora/budget-engine';
import { searchMemory } from '@nexora/memory';
import { getPolicy } from '@nexora/policy-engine';
import { SIM_MODEL, SIM_PRICING } from '@nexora/providers';
import { createTestDb, type TestDb } from '../../../tests/helpers/testdb';
import { expectDbError } from '../../../tests/helpers/expect';
import {
  BUDGET_BREACH_LIMIT_MICRO, DEMO_AGENTS, DEMO_MEMORY, DEMO_SCHEDULES, DEMO_TASKS, DEMO_WORKFLOWS, SCENARIOS, ids, resetDemo, scenarioStartArgs, seedDemo, seedUuid, demoCounts,
  getDemoRegistry, type DemoCounts,
} from './index';

const { workspaces, agents, agentCapabilities, agentToolPermissions, tasks, taskDependencies, workflows, workflowVersions, workflowRuns, runSteps, budgets,
  budgetLedgerEntries, budgetReservations, memoryEntries, schedules, outputArtifacts, executionEvents, jobs, operators, modelPricing, toolDefinitions } = schema;

const NOW = new Date('2026-12-16T10:00:00.000Z');
const EXPECTED: DemoCounts = {
  agents: 5, tasks: 20, taskDependencies: 4, workflows: 7, workflowVersions: 7, schedules: 2, memoryEntries: 11, artifacts: 5, budgets: 6, toolDefinitions: 11, modelPricing: 2,
};

let t: TestDb; let db: Db; let wsId: string;

/** every seeded row of every demo table, in a stable order: used to prove "re-running changes nothing" */
async function fingerprint(d: Db, ws: string) {
  const reg = await getDemoRegistry(d, ws); if (!reg) throw new Error('no registry');
  const strip = <T extends Record<string, unknown>>(rows: T[]) => JSON.stringify(rows);
  return {
    workspace: strip(await d.select().from(workspaces)),
    operators: strip(await d.select().from(operators)),
    agents: strip(await d.select().from(agents).orderBy(agents.id)),
    caps: strip(await d.select().from(agentCapabilities).orderBy(agentCapabilities.agentId, agentCapabilities.tag)),
    tools: strip(await d.select().from(agentToolPermissions).orderBy(agentToolPermissions.agentId, agentToolPermissions.toolName)),
    tasks: strip(await d.select().from(tasks).orderBy(tasks.id)),
    deps: strip(await d.select().from(taskDependencies).orderBy(taskDependencies.taskId, taskDependencies.dependsOnTaskId)),
    workflows: strip(await d.select().from(workflows).orderBy(workflows.id)),
    versions: strip(await d.select().from(workflowVersions).orderBy(workflowVersions.id)),
    schedules: strip(await d.select().from(schedules).orderBy(schedules.id)),
    memory: strip(await d.select().from(memoryEntries).orderBy(memoryEntries.id)),
    budgets: strip(await d.select().from(budgets).orderBy(budgets.id)),
    artifacts: strip(await d.select().from(outputArtifacts).orderBy(outputArtifacts.id)),
    events: (await d.select({ n: sql<number>`count(*)::int` }).from(executionEvents))[0]!.n,
  };
}

beforeAll(async () => { t = await createTestDb(); db = t.db; }, 120_000);
afterAll(async () => { await t?.cleanup(); });

describe('seedDemo', () => {
  it('seeds exactly the expected rows and is idempotent (second and third run change nothing)', async () => {
    const first = await seedDemo(db, { now: NOW });
    wsId = first.workspaceId;
    expect(first.created).toBe(true);
    expect(first.counts).toEqual(EXPECTED);
    const before = await fingerprint(db, wsId);

    const second = await seedDemo(db, { now: new Date('2027-01-01T00:00:00Z') }); // different clock must not matter either
    expect(second.created).toBe(false);
    expect(second.workspaceId).toBe(wsId);
    expect(second.counts).toEqual(EXPECTED);
    await seedDemo(db);
    expect(await fingerprint(db, wsId)).toEqual(before);
    expect((await db.select().from(workspaces)).length).toBe(1);
  });

  it('creates the workspace with simulation mode, default policy and a registry listing every seeded id', async () => {
    const [ws] = await db.select().from(workspaces).where(eq(workspaces.id, wsId));
    expect(ws!.slug).toBe('asteriq'); expect(ws!.providerMode).toBe('simulation');
    expect((ws!.settings as { provider: { mode: string } }).provider.mode).toBe('simulation');
    const pol = await getPolicy(db, wsId);
    expect(Object.values(pol.requireApproval).every(Boolean)).toBe(true);
    const reg = (await getDemoRegistry(db, wsId))!;
    expect(Object.keys(reg.agents).sort()).toEqual(['atlas', 'nexus', 'scribe', 'sentinel', 'vector']);
    expect(Object.keys(reg.tasks)).toHaveLength(20);
    expect(Object.values(reg.workflows)).toHaveLength(7);
    expect(reg.scenarios).toEqual(SCENARIOS.map((s) => s.key));
    expect((await db.select().from(operators)).map((o) => o.name)).toEqual(['Demo Operator']);
    expect((await db.select().from(toolDefinitions)).length).toBe(TOOL_NAMES.length);
    expect((await db.select().from(modelPricing)).map((p) => `${p.provider}/${p.model}`).sort()).toEqual(['openai/gpt-4o-mini', 'simulation/sim-1']);
  });

  it('has deterministic ids: same keys give the same ids in a second, independent database', async () => {
    expect(seedUuid('agent:atlas')).toBe(seedUuid('agent:atlas'));
    expect(seedUuid('agent:atlas')).not.toBe(seedUuid('agent:vector'));
    expect(seedUuid('agent:atlas')).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    const t2 = await createTestDb();
    try {
      const s2 = await seedDemo(t2.db, { now: NOW });
      const reg1 = (await getDemoRegistry(db, wsId))!;
      expect(s2.registry).toEqual(reg1);
      const a1 = (await db.select({ id: agents.id, name: agents.name }).from(agents).orderBy(agents.name));
      const a2 = (await t2.db.select({ id: agents.id, name: agents.name }).from(agents).orderBy(agents.name));
      expect(a2).toEqual(a1);
      expect(a1.find((a) => a.name === 'Atlas')!.id).toBe(ids.agent('atlas'));
    } finally { await t2.cleanup(); }
  });

  it('creates exactly five agents with the specified tools, capabilities, accents, shapes and budgets', async () => {
    const rows = await db.select().from(agents).where(eq(agents.workspaceId, wsId));
    expect(rows.map((a) => a.name).sort()).toEqual(['Atlas', 'Nexus', 'Scribe', 'Sentinel', 'Vector']);
    expect(rows.filter((a) => a.isManager).map((a) => a.name)).toEqual(['Nexus']);
    expect(new Set(rows.map((a) => a.accent)).size).toBe(5);
    expect(new Set(rows.map((a) => a.shape)).size).toBe(5);
    const SHAPES = ['octahedron', 'dodecahedron', 'torusknot', 'icosahedron', 'box', 'conestack', 'tetrahedron', 'torus'];
    for (const a of rows) { expect(SHAPES).toContain(a.shape); expect(a.systemInstructions.length).toBeGreaterThan(900); expect(a.status).toBe('active'); }
    const toolsOf = async (name: string) => {
      const a = rows.find((x) => x.name === name)!;
      return (await db.select().from(agentToolPermissions).where(eq(agentToolPermissions.agentId, a.id))).map((x) => x.toolName).sort();
    };
    expect(await toolsOf('Scribe')).toEqual(['create_draft_notification', 'generate_report', 'publish_report', 'send_external_email', 'write_memory']);
    expect(await toolsOf('Atlas')).toEqual(['read_document', 'search_company_data', 'write_memory']);
    expect(await toolsOf('Vector')).toEqual(['calculate', 'export_confidential_records', 'read_document', 'search_company_data']);
    expect(await toolsOf('Sentinel')).toEqual(['calculate', 'read_document', 'search_company_data']);
    expect(await toolsOf('Nexus')).toEqual(['read_document', 'request_approval']);
    const caps = await db.select().from(agentCapabilities).where(inArray(agentCapabilities.agentId, rows.map((r) => r.id)));
    expect(caps.length).toBe(DEMO_AGENTS.reduce((n, a) => n + a.capabilityTags.length, 0));
    const buds = await db.select().from(budgets).where(eq(budgets.workspaceId, wsId));
    const lim = (scope: string, id?: string) => buds.find((b) => b.scope === scope && (!id || b.scopeId === id))!.limitMicro;
    expect(lim('workspace')).toBe(25_000_000);
    expect(lim('agent', ids.agent('atlas'))).toBe(4_000_000); expect(lim('agent', ids.agent('vector'))).toBe(4_000_000); expect(lim('agent', ids.agent('scribe'))).toBe(4_000_000);
    expect(lim('agent', ids.agent('sentinel'))).toBe(3_000_000); expect(lim('agent', ids.agent('nexus'))).toBe(2_000_000);
    expect(buds.every((b) => b.reservedMicro === 0 && b.settledMicro === 0)).toBe(true);
  });

  it('seeds exactly 20 truthful tasks (no running/awaiting_approval/budget_blocked) covering all priorities', async () => {
    const rows = await db.select().from(tasks).where(eq(tasks.workspaceId, wsId));
    expect(rows).toHaveLength(20);
    expect(new Set(rows.map((r) => r.seedKey)).size).toBe(20);
    const states = new Set(rows.map((r) => r.status));
    expect([...states].sort()).toEqual(['cancelled', 'completed', 'draft', 'failed', 'queued', 'waiting_dependency']);
    expect(new Set(rows.map((r) => r.priority))).toEqual(new Set(['low', 'medium', 'high', 'critical']));
    expect(new Set(rows.map((r) => r.routing))).toEqual(new Set(['manual', 'auto']));
    expect(rows.filter((r) => r.deadline).length).toBeGreaterThan(3);
    expect(rows.every((r) => r.expectedDeliverables.length > 0)).toBe(true);
    for (const r of rows.filter((x) => x.status === 'failed')) expect(r.failureReason).toBeTruthy();
    for (const r of rows.filter((x) => x.status === 'completed')) expect(r.completedAt).not.toBeNull();
    for (const r of rows.filter((x) => x.status !== 'completed')) expect(r.completedAt).toBeNull();
    expect(rows.every((r) => r.runId === null)).toBe(true);
    // completed tasks have a seeded artifact clearly marked
    const done = rows.filter((x) => x.status === 'completed');
    const arts = await db.select().from(outputArtifacts).where(inArray(outputArtifacts.taskId, done.map((d) => d.id)));
    expect(arts).toHaveLength(done.length);
    for (const a of arts) { expect((a.metadata as { seeded?: boolean }).seeded).toBe(true); expect(a.content).toContain('Seeded demonstration artifact'); expect(a.runId).toBeNull(); }
    // subtask via parentTaskId
    const parent = rows.find((r) => r.seedKey === 'retention-plan')!;
    expect(rows.filter((r) => r.parentTaskId === parent.id)).toHaveLength(2);
  });

  it('has acyclic task dependencies with a chain of three and waiting tasks backed by real rows', async () => {
    const deps = await db.select().from(taskDependencies);
    expect(deps).toHaveLength(EXPECTED.taskDependencies);
    const rows = await db.select().from(tasks);
    const waiting = rows.filter((r) => r.status === 'waiting_dependency');
    expect(waiting.length).toBeGreaterThanOrEqual(3);
    for (const w of waiting) expect(deps.some((d) => d.taskId === w.id)).toBe(true);
    // acyclic (DFS) and longest chain >= 3
    const next = new Map<string, string[]>();
    for (const d of deps) next.set(d.taskId, [...(next.get(d.taskId) ?? []), d.dependsOnTaskId]);
    const depth = new Map<string, number>(); const stack = new Set<string>();
    const visit = (id: string): number => {
      if (stack.has(id)) throw new Error('cycle');
      if (depth.has(id)) return depth.get(id)!;
      stack.add(id); const d = 1 + Math.max(0, ...(next.get(id) ?? []).map(visit)); stack.delete(id); depth.set(id, d); return d;
    };
    for (const r of rows) visit(r.id);
    expect(Math.max(...depth.values())).toBeGreaterThanOrEqual(3);
    // the database also refuses a cycle
    const memo = ids.task('pricing-memo'); const collect = ids.task('pricing-collect');
    await expectDbError(db.insert(taskDependencies).values({ taskId: collect, dependsOnTaskId: memo }), /dependency cycle/);
  });

  it('seeds the company knowledge as memory with varied visibility that agents see according to permissions', async () => {
    const rows = await db.select().from(memoryEntries).where(eq(memoryEntries.workspaceId, wsId));
    expect(rows).toHaveLength(DEMO_MEMORY.length);
    const vis = (v: string) => rows.filter((r) => r.visibility === v).length;
    expect(vis('restricted')).toBe(1); expect(vis('private')).toBe(1); expect(vis('agents')).toBe(1); expect(vis('workspace')).toBeGreaterThan(5);
    for (const r of rows) { expect(r.tags.length).toBeGreaterThan(1); expect(r.source.length).toBeGreaterThan(5); expect(r.version).toBe(1); }
    const ctx = (agentKey?: 'atlas' | 'scribe' | 'sentinel') => ({ workspaceId: wsId, agentId: agentKey ? ids.agent(agentKey) : undefined, actorLabel: agentKey ?? 'operator', simulated: true });
    const titlesFor = async (c: ReturnType<typeof ctx>) => (await searchMemory(db, c, { limit: 50 })).items.map((m) => m.title);
    const [op, atlas, scribe, sentinel] = [await titlesFor(ctx()), await titlesFor(ctx('atlas')), await titlesFor(ctx('scribe')), await titlesFor(ctx('sentinel'))];
    expect(op).toHaveLength(11);
    expect(scribe.some((x) => x.startsWith('Security and data-handling'))).toBe(false); // restricted
    expect(sentinel.some((x) => x.startsWith('Security and data-handling'))).toBe(true);
    expect(atlas.some((x) => x.startsWith('Atlas private'))).toBe(true);
    expect(scribe.some((x) => x.startsWith('Atlas private'))).toBe(false);
    expect(sentinel.some((x) => x.startsWith('Atlas private'))).toBe(false);
    const ev = await db.select().from(executionEvents).where(eq(executionEvents.type, 'MEMORY_WRITTEN'));
    expect(ev).toHaveLength(11);
  });

  it('seeds seven versioned workflows whose graphs pass validateGraph, and scenarios that reference them', async () => {
    const wfs = await db.select().from(workflows).where(eq(workflows.workspaceId, wsId));
    expect(wfs.map((w) => w.scenarioKey).sort()).toEqual(['budget-breach', 'confidential-export', 'content-publishing', 'customer-insight', 'market-intelligence', 'sensitive-outreach', 'transient-failure-recovery']);
    const agentMap = new Map((await db.select().from(agents)).map((a) => [a.id, { status: a.status as 'active', name: a.name }]));
    for (const w of wfs) {
      expect(w.currentVersion).toBe(1);
      const [v] = await db.select().from(workflowVersions).where(eq(workflowVersions.workflowId, w.id));
      const g = WorkflowGraphSchema.parse(v!.graph);
      const errs = validateGraph(g, { agents: agentMap, knownTools: new Set<string>(TOOL_NAMES) });
      expect(errs.filter((e) => e.severity === 'error'), w.scenarioKey!).toEqual([]);
      for (const n of g.nodes) if (n.type === 'agent_task') { expect(n.data.routing).toBe('manual'); expect(agentMap.has(n.data.agentId!)).toBe(true); }
    }
    for (const s of SCENARIOS) {
      const a = await scenarioStartArgs(db, wsId, s.key);
      expect(a.workflowId).toBe(ids.workflow(s.workflowKey));
      expect(s.expectedOutcome.length).toBeGreaterThan(2);
      expect(a.inputs).toEqual(s.inputs);
    }
    expect((await scenarioStartArgs(db, wsId, 'transient-failure-recovery')).simulation).toEqual({ failTransientTimes: 2 });
    expect((await scenarioStartArgs(db, wsId, 'budget-breach')).budgetLimitMicro).toBe(BUDGET_BREACH_LIMIT_MICRO);
    await expect(scenarioStartArgs(db, wsId, 'nope')).rejects.toThrow(/unknown demo scenario/);
    // approval nodes propose the real gated tools
    const proposed = (key: string) => DEMO_WORKFLOWS.find((w) => w.key === key)!.graph.nodes.filter((n) => n.type === 'approval').map((n) => (n as { data: { proposedTool: string } }).data.proposedTool);
    expect(proposed('content-publishing')).toEqual(['publish_report']);
    expect(proposed('sensitive-outreach')).toEqual(['send_external_email']);
    expect(proposed('confidential-export')).toEqual(['export_confidential_records']);
  });

  it('seeds two schedules with computed next_run_at and missed-run policies', async () => {
    const rows = await db.select().from(schedules).where(eq(schedules.workspaceId, wsId));
    expect(rows).toHaveLength(2);
    const weekly = rows.find((r) => r.name === 'Weekly market intelligence')!; const daily = rows.find((r) => r.name === 'Daily customer insight digest')!;
    expect(weekly.enabled).toBe(true); expect(weekly.nextRunAt!.getTime()).toBeGreaterThan(NOW.getTime()); expect(weekly.missedRunPolicy).toBe('run_once'); expect(weekly.timezone).toBe('Europe/London');
    expect(weekly.nextRunAt!.toISOString()).toBe('2026-12-21T09:00:00.000Z'); // Monday 09:00 London (GMT in December)
    expect(weekly.workflowId).toBe(ids.workflow('market-intelligence'));
    expect(daily.enabled).toBe(false); expect(daily.nextRunAt).toBeNull(); expect(daily.missedRunPolicy).toBe('skip');
    expect(DEMO_SCHEDULES).toHaveLength(2);
  });
});

/* ------------------------------------------------------------------------------------------------ resetDemo */
describe('resetDemo', () => {
  const price = SIM_PRICING[SIM_MODEL]!;
  let userAgentId: string; let userTaskId: string; let userWfId: string; let userMemId: string; let userSchedId: string; let userRunId: string;
  let demoRunId: string; let demoRun2Id: string;

  async function spendInRun(runId: string, workflowId: string | null, agentKey: 'atlas' | 'nexus', stepNode: string, key: string, runLimit?: number) {
    const [step] = await db.insert(runSteps).values({ runId, nodeId: stepNode, nodeType: 'agent_task', agentId: ids.agent(agentKey), status: 'completed' }).returning();
    if (runLimit) await ensureBudget(db, { workspaceId: wsId, scope: 'run', scopeId: runId, name: 'Run budget', limitMicro: runLimit });
    const r = await reserve(db, { workspaceId: wsId, runId, stepId: step!.id, agentId: ids.agent(agentKey), workflowId, purpose: key, estInputTokens: 500, maxOutputTokens: 200, price, idempotencyKey: `${key}:${runId}`, simulated: true });
    if (!r.ok) throw new Error('reserve failed');
    await settle(db, r.reservationId, { inputTokens: 400, outputTokens: 100, providerReported: false, price });
    return { stepId: step!.id, settled: 700 };
  }

  it('removes only demo runs/spend and restores pristine seeded data; user-created data is untouched', async () => {
    const pristine = await fingerprint(db, wsId);

    // ---- user-created data (no seed markers) ----
    const [ua] = await db.insert(agents).values({ workspaceId: wsId, name: 'My Custom Agent', role: 'Helper', systemInstructions: 'help', status: 'active' }).returning();
    userAgentId = ua!.id; await ensureBudget(db, { workspaceId: wsId, scope: 'agent', scopeId: userAgentId, name: 'Agent: My Custom Agent', limitMicro: 1_000_000 });
    const [ut] = await db.insert(tasks).values({ workspaceId: wsId, title: 'My own task', objective: 'do things', status: 'queued', priority: 'low' }).returning();
    userTaskId = ut!.id;
    await db.insert(taskDependencies).values({ taskId: userTaskId, dependsOnTaskId: ids.task('pricing-collect') }); // user task depends on a seeded task
    const [uw] = await db.insert(workflows).values({ workspaceId: wsId, name: 'My workflow', scenarioKey: null }).returning();
    userWfId = uw!.id;
    await db.insert(workflowVersions).values({ workflowId: userWfId, version: 1, graph: DEMO_WORKFLOWS[0]!.graph });
    const [um] = await db.insert(memoryEntries).values({ workspaceId: wsId, title: 'My note', content: 'user note', contentHash: 'h-user', tags: ['mine'], visibility: 'workspace' }).returning();
    userMemId = um!.id;
    const [us] = await db.insert(schedules).values({ workspaceId: wsId, workflowId: userWfId, name: 'My schedule', cron: '0 6 * * *', timezone: 'UTC', enabled: true }).returning();
    userSchedId = us!.id;
    const [ur] = await db.insert(workflowRuns).values({ workspaceId: wsId, workflowId: userWfId, name: 'user run', status: 'completed', graphSnapshot: { nodes: [], edges: [] } }).returning();
    userRunId = ur!.id;
    await appendEvent(db, wsId, { type: 'RUN_CREATED', runId: userRunId, agentId: null, taskId: null, stepId: null, payload: { name: 'user run' } });
    const userSpend = await spendInRun(userRunId, userWfId, 'atlas', 'user-step', 'user-spend');

    // ---- demo runs with spend, events, run-scope budget, jobs, run-created task + memory ----
    const mkRun = async (name: string, workflowKey: string, trigger = 'manual', scheduleId: string | null = null) => {
      const [r] = await db.insert(workflowRuns).values({ workspaceId: wsId, workflowId: ids.workflow(workflowKey), name, status: 'paused_budget', graphSnapshot: { nodes: [], edges: [] }, trigger, scheduleId }).returning();
      await appendEvent(db, wsId, { type: 'RUN_CREATED', runId: r!.id, agentId: null, taskId: null, stepId: null, payload: { name } });
      return r!.id;
    };
    demoRunId = await mkRun('demo budget breach', 'budget-breach');
    demoRun2Id = await mkRun('scheduled market intel', 'market-intelligence', 'schedule', ids.schedule('weekly-market-intelligence'));
    const s1 = await spendInRun(demoRunId, ids.workflow('budget-breach'), 'nexus', 'plan', 'demo-1', 8_000);
    await spendInRun(demoRun2Id, ids.workflow('market-intelligence'), 'atlas', 'research', 'demo-2');
    await db.insert(jobs).values({ kind: 'advance_run', runId: demoRunId, payload: {} });
    const [rt] = await db.insert(tasks).values({ workspaceId: wsId, title: 'task made by run', objective: 'x', status: 'running', priority: 'low', runId: demoRunId, stepKey: 'plan' }).returning();
    await db.update(runSteps).set({ taskId: rt!.id }).where(eq(runSteps.id, s1.stepId));
    await db.insert(memoryEntries).values({ workspaceId: wsId, title: 'run memory', content: 'from run', contentHash: 'h-run', runId: demoRunId, tags: [], visibility: 'workspace' });
    // a seeded task that was started from a demo run
    await db.update(tasks).set({ runId: demoRunId }).where(eq(tasks.id, ids.task('onboarding-gaps')));

    // sanity: demo spend is visible in the shared budgets before reset
    const atlasBefore = (await db.select().from(budgets).where(eq(budgets.id, ids.agentBudget('atlas'))))[0]!;
    expect(atlasBefore.settledMicro).toBe(1400); // user 700 + demo 700
    expect((await db.select().from(budgetLedgerEntries).where(eq(budgetLedgerEntries.runId, demoRunId))).length).toBeGreaterThan(0);
    await expectDbError(db.delete(budgetLedgerEntries).where(eq(budgetLedgerEntries.runId, demoRunId)), /append-only/); // ledger really is protected

    // ---- tamper with seeded rows ----
    await db.update(agents).set({ name: 'Atlas (edited)', status: 'disabled', accent: '#000000' }).where(eq(agents.id, ids.agent('atlas')));
    await db.delete(agentToolPermissions).where(and(eq(agentToolPermissions.agentId, ids.agent('scribe')), eq(agentToolPermissions.toolName, 'publish_report')));
    await db.update(budgets).set({ limitMicro: 9_000_000 }).where(eq(budgets.id, ids.agentBudget('vector')));
    await db.update(tasks).set({ status: 'cancelled', title: 'tampered' }).where(eq(tasks.id, ids.task('pricing-collect')));
    await expectDbError(db.update(tasks).set({ status: 'queued' }).where(eq(tasks.id, ids.task('q3-financials'))), /illegal task transition/);
    await db.delete(taskDependencies).where(eq(taskDependencies.taskId, ids.task('pricing-model')));
    await db.update(memoryEntries).set({ content: 'vandalised', deleted: true }).where(eq(memoryEntries.id, ids.memory('doc-003')));
    await db.update(workflows).set({ currentVersion: 2, name: 'renamed' }).where(eq(workflows.id, ids.workflow('market-intelligence')));
    await db.insert(workflowVersions).values({ workflowId: ids.workflow('market-intelligence'), version: 2, graph: DEMO_WORKFLOWS[0]!.graph });
    await db.update(schedules).set({ enabled: false, nextRunAt: null, lastOutcome: 'started' }).where(eq(schedules.id, ids.schedule('weekly-market-intelligence')));
    await db.update(outputArtifacts).set({ content: 'changed' }).where(eq(outputArtifacts.id, ids.artifact('q3-financials')));

    const r = await resetDemo(db, wsId, { now: NOW });
    expect(r.runsDeleted).toBe(2);
    expect(r.ledgerRowsDeleted).toBeGreaterThanOrEqual(4);
    expect(r.runGeneratedTasksDeleted).toBe(1);
    expect(r.runMemoryEntriesDeleted).toBe(1);
    expect(r.jobsDeleted).toBe(1);
    expect(r.counts).toEqual(EXPECTED);

    // ---- demo data pristine again ----
    expect((await db.select().from(workflowRuns).where(inArray(workflowRuns.id, [demoRunId, demoRun2Id])))).toHaveLength(0);
    expect(await db.select().from(budgetReservations).where(inArray(budgetReservations.runId, [demoRunId, demoRun2Id]))).toHaveLength(0);
    expect(await db.select().from(budgetLedgerEntries).where(inArray(budgetLedgerEntries.runId, [demoRunId, demoRun2Id]))).toHaveLength(0);
    expect(await db.select().from(executionEvents).where(inArray(executionEvents.runId, [demoRunId, demoRun2Id]))).toHaveLength(0);
    expect(await db.select().from(budgets).where(and(eq(budgets.scope, 'run'), eq(budgets.scopeId, demoRunId)))).toHaveLength(0);
    const after = await fingerprint(db, wsId);
    // everything seeded equals the pristine snapshot, except user rows that were added (compare per-table below) and memory version history
    const pristineAgents = JSON.parse(pristine.agents) as Array<{ id: string }>; const afterAgents = (JSON.parse(after.agents) as Array<{ id: string; name: string }>).filter((a) => a.name !== 'My Custom Agent');
    expect(afterAgents.map((a) => a.id)).toEqual(pristineAgents.map((a) => a.id));
    const seededAgentRows = await db.select().from(agents).where(inArray(agents.id, DEMO_AGENTS.map((a) => ids.agent(a.key))));
    expect(seededAgentRows.every((a) => a.status === 'active' && a.name === DEMO_AGENTS.find((d) => ids.agent(d.key) === a.id)!.name)).toBe(true);
    expect((await db.select().from(agentToolPermissions).where(eq(agentToolPermissions.agentId, ids.agent('scribe')))).map((x) => x.toolName).sort())
      .toEqual(['create_draft_notification', 'generate_report', 'publish_report', 'send_external_email', 'write_memory']);
    expect(afterAgents.find((a) => (a as { accent?: string }).accent === '#000000')).toBeUndefined();
    const bAfter = await db.select().from(budgets).where(inArray(budgets.id, [ids.agentBudget('vector'), ids.agentBudget('nexus'), ids.agentBudget('atlas'), ids.workspaceBudget()]));
    expect(bAfter.find((b) => b.id === ids.agentBudget('vector'))!.limitMicro).toBe(4_000_000);
    expect(bAfter.find((b) => b.id === ids.agentBudget('nexus'))!.settledMicro).toBe(0);
    expect(bAfter.find((b) => b.id === ids.agentBudget('nexus'))!.reservedMicro).toBe(0);
    // the USER's spend on a shared seeded agent budget survives; only the demo run's 700 is gone
    const atlasAfter = bAfter.find((b) => b.id === ids.agentBudget('atlas'))!;
    expect(atlasAfter.settledMicro).toBe(userSpend.settled); expect(atlasAfter.reservedMicro).toBe(0);
    expect(bAfter.find((b) => b.id === ids.workspaceBudget())!.settledMicro).toBe(userSpend.settled);
    expect(await db.select().from(budgetLedgerEntries).where(eq(budgetLedgerEntries.runId, userRunId))).not.toHaveLength(0);

    const seededTasks = await db.select().from(tasks).where(inArray(tasks.id, DEMO_TASKS.map((x) => ids.task(x.key))));
    expect(seededTasks).toHaveLength(20);
    expect(seededTasks.find((x) => x.seedKey === 'pricing-collect')).toMatchObject({ status: 'queued', title: DEMO_TASKS.find((x) => x.key === 'pricing-collect')!.title });
    expect(seededTasks.find((x) => x.seedKey === 'onboarding-gaps')!.runId).toBeNull();
    expect(seededTasks.some((x) => ['running', 'awaiting_approval', 'budget_blocked'].includes(x.status))).toBe(false);
    expect(await db.select().from(tasks).where(eq(tasks.id, rt!.id))).toHaveLength(0);
    expect((await db.select().from(taskDependencies).where(eq(taskDependencies.taskId, ids.task('pricing-model')))).map((d) => d.dependsOnTaskId)).toEqual([ids.task('pricing-collect')]);
    const m3 = (await db.select().from(memoryEntries).where(eq(memoryEntries.id, ids.memory('doc-003'))))[0]!;
    expect(m3.deleted).toBe(false); expect(m3.content).toBe(DEMO_MEMORY.find((m) => m.key === 'doc-003')!.content); expect(m3.version).toBe(2); // edits are history, not erased
    const wf = (await db.select().from(workflows).where(eq(workflows.id, ids.workflow('market-intelligence'))))[0]!;
    expect(wf.currentVersion).toBe(1); expect(wf.name).toBe(DEMO_WORKFLOWS[0]!.name);
    expect((await db.select().from(workflowVersions).where(eq(workflowVersions.workflowId, wf.id)))).toHaveLength(1);
    const sch = (await db.select().from(schedules).where(eq(schedules.id, ids.schedule('weekly-market-intelligence'))))[0]!;
    expect(sch.enabled).toBe(true); expect(sch.lastOutcome).toBeNull(); expect(sch.nextRunAt!.toISOString()).toBe('2026-12-21T09:00:00.000Z');
    expect((await db.select().from(outputArtifacts).where(eq(outputArtifacts.id, ids.artifact('q3-financials'))))[0]!.content).toContain('Quarterly financial summary');

    // ---- user data untouched ----
    expect((await db.select().from(agents).where(eq(agents.id, userAgentId)))[0]).toMatchObject({ name: 'My Custom Agent', status: 'active' });
    expect((await db.select().from(tasks).where(eq(tasks.id, userTaskId)))[0]).toMatchObject({ title: 'My own task', status: 'queued' });
    expect(await db.select().from(taskDependencies).where(and(eq(taskDependencies.taskId, userTaskId), eq(taskDependencies.dependsOnTaskId, ids.task('pricing-collect'))))).toHaveLength(1);
    expect((await db.select().from(workflows).where(eq(workflows.id, userWfId)))[0]!.name).toBe('My workflow');
    expect((await db.select().from(workflowVersions).where(eq(workflowVersions.workflowId, userWfId)))).toHaveLength(1);
    expect((await db.select().from(memoryEntries).where(eq(memoryEntries.id, userMemId)))[0]!.content).toBe('user note');
    expect((await db.select().from(schedules).where(eq(schedules.id, userSchedId)))[0]!.name).toBe('My schedule');
    expect((await db.select().from(workflowRuns).where(eq(workflowRuns.id, userRunId)))).toHaveLength(1);
    expect((await db.select().from(executionEvents).where(eq(executionEvents.runId, userRunId))).length).toBeGreaterThan(0);
    expect((await db.select().from(budgets).where(and(eq(budgets.scope, 'agent'), eq(budgets.scopeId, userAgentId))))).toHaveLength(1);
    expect(await demoCounts(db, wsId)).toEqual(EXPECTED);
  });

  it('is idempotent: a second reset deletes and restores nothing', async () => {
    const r2 = await resetDemo(db, wsId, { now: NOW });
    expect(r2.runsDeleted).toBe(0); expect(r2.ledgerRowsDeleted).toBe(0);
    expect(r2.restored).toEqual({ agents: 0, budgets: 0, memory: 0, workflows: 0, schedules: 0, tasks: 0, artifacts: 0 });
    expect(r2.counts).toEqual(EXPECTED);
  });

  it('refuses to reset a workspace that was never seeded', async () => {
    const [other] = await db.insert(workspaces).values({ slug: 'other-ws', name: 'Other' }).returning();
    await expect(resetDemo(db, other!.id)).rejects.toThrow(/no demo registry/);
  });
});
