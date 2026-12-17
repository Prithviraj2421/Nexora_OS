import {
  AgentInputSchema, TOOL_NAMES, canonicalJson, usdToMicro, validateGraph,
  type WorkflowGraph,
} from '@nexora/contracts';
import {
  and, appendEvent, eq, inArray, isNotNull, sql, schema, type DbOrTx,
} from '@nexora/database';
import { syncToolDefinitions } from '@nexora/agents';
import { contentHash } from '@nexora/memory';
import { defaultPolicy, updatePolicy } from '@nexora/policy-engine';
import { pricingSeedRows } from '@nexora/providers';
import { nextOccurrence, validateCron } from '@nexora/scheduling';
import { DEMO_AGENTS, agentSpec, type DemoAgentKey, type DemoAgentSpec } from './agents';
import { DEMO_SLUG, DEMO_WORKSPACE_NAME, ids } from './ids';
import { DEMO_MEMORY, type DemoMemorySpec } from './memory';
import { DEMO_SCHEDULES, type DemoScheduleSpec } from './schedules';
import { SCENARIOS } from './scenarios';
import { DEMO_TASKS, type DemoTaskSpec } from './tasks';
import { DEMO_WORKFLOWS, type DemoWorkflowSpec } from './workflows';

const { workspaces, operators, agents, agentCapabilities, agentToolPermissions, modelPricing, workflows, workflowVersions, tasks, taskDependencies,
  budgets, memoryEntries, memoryRevisions, schedules, outputArtifacts } = schema;

export const DEFAULT_WORKSPACE_BUDGET_MICRO = usdToMicro('25.00');
export const DEMO_OPERATOR = { name: 'Demo Operator', email: 'operator@asteriq.example', role: 'operator' } as const;
const SEED_LOCK = 'nexora-demo-seed';

export class DemoSeedError extends Error {
  constructor(public code: 'NAME_CONFLICT' | 'INVALID_SEED' | 'NOT_SEEDED', message: string) { super(message); this.name = 'DemoSeedError'; }
}

export interface SeedOptions {
  /** clock used for schedule next_run_at (default: now). Pass a fixed Date in tests. */
  now?: Date;
  /** workspace budget in µUSD (default 25,000,000 = 25.00 USD) */
  workspaceBudgetMicro?: number;
}

export interface DemoCounts {
  agents: number; tasks: number; taskDependencies: number; workflows: number; workflowVersions: number; schedules: number;
  memoryEntries: number; artifacts: number; budgets: number; toolDefinitions: number; modelPricing: number;
}

/** What `workspaces.settings.demo` stores: every seeded id, so reset/lookup never has to guess what is demo data. */
export interface DemoRegistry {
  version: 1; slug: string; workspaceId: string; operatorId: string;
  agents: Record<string, string>; agentBudgets: Record<string, string>; workspaceBudgetId: string;
  workflows: Record<string, string>; schedules: Record<string, string>; memory: Record<string, string>;
  tasks: Record<string, string>; artifacts: Record<string, string>; scenarios: string[];
}

export function buildRegistry(workspaceId: string): DemoRegistry {
  return {
    version: 1, slug: DEMO_SLUG, workspaceId, operatorId: ids.operator(),
    agents: Object.fromEntries(DEMO_AGENTS.map((a) => [a.key, ids.agent(a.key)])),
    agentBudgets: Object.fromEntries(DEMO_AGENTS.map((a) => [a.key, ids.agentBudget(a.key)])),
    workspaceBudgetId: ids.workspaceBudget(),
    workflows: Object.fromEntries(DEMO_WORKFLOWS.map((w) => [w.key, ids.workflow(w.key)])),
    schedules: Object.fromEntries(DEMO_SCHEDULES.map((s) => [s.key, ids.schedule(s.key)])),
    memory: Object.fromEntries(DEMO_MEMORY.map((m) => [m.key, ids.memory(m.key)])),
    tasks: Object.fromEntries(DEMO_TASKS.map((t) => [t.key, ids.task(t.key)])),
    artifacts: Object.fromEntries(DEMO_TASKS.filter((t) => t.artifact).map((t) => [t.artifact!.key, ids.artifact(t.artifact!.key)])),
    scenarios: SCENARIOS.map((s) => s.key),
  };
}

export const registryIds = (r: DemoRegistry) => ({
  agents: Object.values(r.agents), workflows: Object.values(r.workflows), schedules: Object.values(r.schedules),
  memory: Object.values(r.memory), tasks: Object.values(r.tasks), artifacts: Object.values(r.artifacts),
  budgets: [r.workspaceBudgetId, ...Object.values(r.agentBudgets)],
});

/** Reads the registry stored on the workspace; null when the workspace is missing or was never seeded. */
export async function getDemoRegistry(db: DbOrTx, workspaceId: string): Promise<DemoRegistry | null> {
  const [w] = await db.select({ settings: workspaces.settings }).from(workspaces).where(eq(workspaces.id, workspaceId));
  const demo = (w?.settings as Record<string, unknown> | undefined)?.demo;
  return demo && typeof demo === 'object' ? (demo as DemoRegistry) : null;
}

export async function findDemoWorkspaceId(db: DbOrTx): Promise<string | null> {
  const [w] = await db.select({ id: workspaces.id }).from(workspaces).where(eq(workspaces.slug, DEMO_SLUG));
  return w?.id ?? null;
}

/* ------------------------------------------------------------------ row builders (shared with reset) */
export function agentValues(workspaceId: string, s: DemoAgentSpec) {
  const v = AgentInputSchema.parse({
    name: s.name, role: s.role, description: s.description, systemInstructions: s.systemInstructions, provider: 'simulation', model: 'sim-1',
    capabilityTags: s.capabilityTags, allowedTools: s.allowedTools, budgetLimitMicro: s.budgetLimitMicro,
    maxOutputTokens: s.maxOutputTokens, maxIterations: s.maxIterations, maxConcurrency: s.maxConcurrency, permissionPolicies: { _demo: { key: s.key } },
  });
  return {
    row: {
      id: ids.agent(s.key), workspaceId, name: v.name, role: v.role, description: v.description, systemInstructions: v.systemInstructions,
      provider: v.provider, model: v.model, permissionPolicies: v.permissionPolicies, maxOutputTokens: v.maxOutputTokens,
      maxIterations: v.maxIterations, maxConcurrency: v.maxConcurrency, status: 'active' as const, isManager: s.isManager, accent: s.accent, shape: s.shape,
    },
    capabilityTags: [...new Set(v.capabilityTags)], allowedTools: [...new Set(v.allowedTools)],
  };
}

export function workflowGraphFor(w: DemoWorkflowSpec): WorkflowGraph { return w.graph; }

export function validateSeedWorkflows(): void {
  const agentMap = new Map(DEMO_AGENTS.map((a) => [ids.agent(a.key), { status: 'active' as const, name: a.name }]));
  const known = new Set<string>(TOOL_NAMES);
  for (const w of DEMO_WORKFLOWS) {
    const errs = validateGraph(w.graph, { agents: agentMap, knownTools: known }).filter((i) => i.severity === 'error');
    if (errs.length) throw new DemoSeedError('INVALID_SEED', `seed workflow ${w.key} is invalid: ${errs.map((e) => `${e.code}: ${e.message}`).join('; ')}`);
  }
}

export function taskValues(workspaceId: string, t: DemoTaskSpec) {
  const agentId = (k: DemoAgentKey | null) => (k ? ids.agent(k) : null);
  return {
    id: ids.task(t.key), workspaceId, title: t.title, objective: t.objective, status: t.status, priority: t.priority,
    deadline: t.deadline ? new Date(t.deadline) : null, assignedAgentId: agentId(t.assignedAgent), routing: t.routing, routingDecision: null,
    requiredCapabilities: t.requiredCapabilities, expectedDeliverables: t.expectedDeliverables,
    parentTaskId: t.parent ? ids.task(t.parent) : null, runId: null, stepKey: null, attempts: t.attempts, failureReason: t.failureReason,
    seedKey: t.key, createdAt: new Date(t.createdAt), updatedAt: new Date(t.completedAt ?? t.createdAt), completedAt: t.completedAt ? new Date(t.completedAt) : null,
  };
}

const agentId = (t: DemoTaskSpec) => (t.assignedAgent ? ids.agent(t.assignedAgent) : null);
export function artifactValues(workspaceId: string, t: DemoTaskSpec) {
  const a = t.artifact!;
  return {
    id: ids.artifact(a.key), workspaceId, runId: null, stepId: null, taskId: ids.task(t.key), agentId: agentId(t),
    kind: 'report', title: a.title, mimeType: 'text/markdown', content: a.content,
    metadata: { seeded: true, demonstration: true, seedKey: a.key, simulated: true, source: 'demo seed (fictional Asteriq dataset)' }, simulated: true,
    createdAt: new Date(t.completedAt!),
  };
}

export function scheduleValues(workspaceId: string, s: DemoScheduleSpec, now: Date) {
  const v = validateCron(s.cron, s.timezone);
  if (!v.ok) throw new DemoSeedError('INVALID_SEED', `seed schedule ${s.key}: ${v.error}`);
  return {
    id: ids.schedule(s.key), workspaceId, workflowId: ids.workflow(s.workflowKey), name: s.name, cron: v.normalized, timezone: s.timezone,
    enabled: s.enabled, missedRunPolicy: s.missedRunPolicy, inputs: s.inputs, nextRunAt: s.enabled ? nextOccurrence(v.normalized, s.timezone, now) : null,
  };
}

export function memoryValues(workspaceId: string, m: DemoMemorySpec) {
  const authorAgentId = m.author === 'operator' ? null : ids.agent(m.author);
  return {
    id: ids.memory(m.key), workspaceId, title: m.title, content: m.content, authorAgentId, authorLabel: authorAgentId ? `agent:${authorAgentId}` : 'operator',
    source: m.source, tags: m.tags, visibility: m.visibility,
    allowedAgentIds: m.visibility === 'restricted' ? m.allowedAgents.map((k) => ids.agent(k)) : [], contentHash: contentHash(m.content),
  };
}

/* ------------------------------------------------------------------ counts */
export async function demoCounts(db: DbOrTx, workspaceId: string): Promise<DemoCounts> {
  const reg = buildRegistry(workspaceId); const r = registryIds(reg);
  const n = async (q: PromiseLike<Array<{ c: number }>>) => Number((await q)[0]?.c ?? 0);
  const c = sql<number>`count(*)::int`;
  return {
    agents: await n(db.select({ c }).from(agents).where(and(eq(agents.workspaceId, workspaceId), inArray(agents.id, r.agents)))),
    tasks: await n(db.select({ c }).from(tasks).where(and(eq(tasks.workspaceId, workspaceId), isNotNull(tasks.seedKey), inArray(tasks.id, r.tasks)))),
    taskDependencies: await n(db.select({ c }).from(taskDependencies).where(and(inArray(taskDependencies.taskId, r.tasks), inArray(taskDependencies.dependsOnTaskId, r.tasks)))),
    workflows: await n(db.select({ c }).from(workflows).where(and(eq(workflows.workspaceId, workspaceId), inArray(workflows.id, r.workflows)))),
    workflowVersions: await n(db.select({ c }).from(workflowVersions).where(inArray(workflowVersions.workflowId, r.workflows))),
    schedules: await n(db.select({ c }).from(schedules).where(and(eq(schedules.workspaceId, workspaceId), inArray(schedules.id, r.schedules)))),
    memoryEntries: await n(db.select({ c }).from(memoryEntries).where(and(eq(memoryEntries.workspaceId, workspaceId), inArray(memoryEntries.id, r.memory)))),
    artifacts: await n(db.select({ c }).from(outputArtifacts).where(and(eq(outputArtifacts.workspaceId, workspaceId), inArray(outputArtifacts.id, r.artifacts)))),
    budgets: await n(db.select({ c }).from(budgets).where(and(eq(budgets.workspaceId, workspaceId), inArray(budgets.id, r.budgets)))),
    toolDefinitions: await n(db.select({ c }).from(schema.toolDefinitions)),
    modelPricing: await n(db.select({ c }).from(modelPricing)),
  };
}

export interface SeedSummary { workspaceId: string; slug: string; created: boolean; counts: DemoCounts; registry: DemoRegistry }

/* ------------------------------------------------------------------ seed (insert what is missing, never overwrite) */
/**
 * Idempotent, deterministic, transactional seed of the fictional "Asteriq Technologies" demo workspace.
 *
 * "Insert what is missing" semantics: every row has a stable id (seedUuid). A row that already exists is NEVER modified, and the
 * child rows of an existing parent (capabilities, tool permissions, dependencies, versions, artifacts) are only written when the parent
 * is newly inserted, so a second run changes nothing and user edits survive a re-seed. Use `resetDemo` to restore pristine state.
 *
 * Deviation (documented): agents and memory entries are inserted directly with stable ids instead of through `createAgent` /
 * `writeMemory`, because those services always generate random ids. The same validation (AgentInputSchema, tool existence via
 * syncToolDefinitions, content hash) and the same companion rows/events (budget, revision v1, MEMORY_WRITTEN) are produced.
 */
export async function seedDemo(db: DbOrTx, opts: SeedOptions = {}): Promise<SeedSummary> {
  const now = opts.now ?? new Date();
  const wsBudget = opts.workspaceBudgetMicro ?? DEFAULT_WORKSPACE_BUDGET_MICRO;
  validateSeedWorkflows();

  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${SEED_LOCK}))`);

    // --- workspace ---
    let [ws] = await tx.select().from(workspaces).where(eq(workspaces.slug, DEMO_SLUG));
    const created = !ws;
    if (!ws) {
      [ws] = await tx.insert(workspaces).values({ id: ids.workspace(), slug: DEMO_SLUG, name: DEMO_WORKSPACE_NAME, providerMode: 'simulation',
        settings: { provider: { mode: 'simulation' } } }).returning();
      await updatePolicy(tx, ws!.id, defaultPolicy());
    }
    const workspaceId = ws!.id;

    await tx.insert(operators).values({ id: ids.operator(), workspaceId, name: DEMO_OPERATOR.name, email: DEMO_OPERATOR.email, role: DEMO_OPERATOR.role }).onConflictDoNothing();

    // --- tools + pricing ---
    await syncToolDefinitions(tx);
    await tx.insert(modelPricing).values(pricingSeedRows().map((p) => ({ id: ids.pricing(p.provider, p.model, p.version), ...p }))).onConflictDoNothing();

    // --- workspace budget ---
    await tx.insert(budgets).values({ id: ids.workspaceBudget(), workspaceId, scope: 'workspace', scopeId: workspaceId, name: 'Workspace budget', limitMicro: wsBudget })
      .onConflictDoNothing();

    // --- agents (+ capabilities, tool allowlist, per-agent budget) ---
    for (const spec of DEMO_AGENTS) {
      const v = agentValues(workspaceId, spec);
      const [dup] = await tx.select({ id: agents.id }).from(agents)
        .where(and(eq(agents.workspaceId, workspaceId), eq(agents.name, spec.name), sql`${agents.status} <> 'archived'`));
      if (dup && dup.id !== v.row.id) throw new DemoSeedError('NAME_CONFLICT', `an active agent named "${spec.name}" already exists in this workspace and is not demo data; rename or archive it before seeding`);
      const ins = await tx.insert(agents).values(v.row).onConflictDoNothing().returning({ id: agents.id });
      if (ins.length) {
        await tx.insert(agentCapabilities).values(v.capabilityTags.map((tag) => ({ agentId: v.row.id, tag })));
        await tx.insert(agentToolPermissions).values(v.allowedTools.map((toolName) => ({ agentId: v.row.id, toolName })));
      }
      await tx.insert(budgets).values({ id: ids.agentBudget(spec.key), workspaceId, scope: 'agent', scopeId: v.row.id, name: `Agent: ${spec.name}`, limitMicro: spec.budgetLimitMicro })
        .onConflictDoNothing();
    }

    // --- shared memory (company knowledge documents + one private note) ---
    for (const m of DEMO_MEMORY) {
      const v = memoryValues(workspaceId, m);
      const ins = await tx.insert(memoryEntries).values(v).onConflictDoNothing().returning({ id: memoryEntries.id });
      if (!ins.length) continue;
      await tx.insert(memoryRevisions).values({ memoryId: v.id, version: 1, title: v.title, content: v.content, editedByAgentId: v.authorAgentId, editedByLabel: v.authorLabel, runId: null });
      await appendEvent(tx, workspaceId, { type: 'MEMORY_WRITTEN', runId: null, agentId: v.authorAgentId, taskId: null, stepId: null,
        payload: { memoryId: v.id, title: v.title, version: 1, action: 'created', visibility: v.visibility, seeded: true } }, { simulated: true });
    }

    // --- workflows (v1, scenarioKey) ---
    for (const w of DEMO_WORKFLOWS) {
      const ins = await tx.insert(workflows).values({ id: ids.workflow(w.key), workspaceId, name: w.name, description: w.description, currentVersion: 1,
        budgetLimitMicro: w.budgetLimitMicro, scenarioKey: w.key }).onConflictDoNothing().returning({ id: workflows.id });
      if (ins.length) await tx.insert(workflowVersions).values({ id: ids.workflowVersion(w.key, 1), workflowId: ids.workflow(w.key), version: 1, graph: w.graph, note: 'Seeded demo scenario workflow (v1)' });
    }

    // --- tasks, dependencies, seeded artifacts ---
    const newTasks = new Set<string>();
    for (const t of DEMO_TASKS) {
      const ins = await tx.insert(tasks).values(taskValues(workspaceId, t)).onConflictDoNothing().returning({ id: tasks.id });
      if (!ins.length) continue;
      newTasks.add(t.key);
      if (t.artifact) {
        const a = artifactValues(workspaceId, t);
        await tx.insert(outputArtifacts).values(a).onConflictDoNothing();
        await appendEvent(tx, workspaceId, { type: 'ARTIFACT_CREATED', runId: null, agentId: a.agentId, taskId: a.taskId, stepId: null,
          payload: { artifactId: a.id, kind: a.kind, title: a.title, seeded: true } }, { simulated: true });
      }
    }
    // dependency rows are inserted after ALL tasks exist (a task may depend on a later-declared one); the DB trigger rejects cycles
    for (const t of DEMO_TASKS) if (newTasks.has(t.key)) for (const d of t.dependsOn) {
      await tx.insert(taskDependencies).values({ taskId: ids.task(t.key), dependsOnTaskId: ids.task(d) }).onConflictDoNothing();
    }

    // --- schedules ---
    for (const s of DEMO_SCHEDULES) await tx.insert(schedules).values(scheduleValues(workspaceId, s, now)).onConflictDoNothing();

    // --- registry ---
    const registry = buildRegistry(workspaceId);
    const [fresh] = await tx.select({ settings: workspaces.settings }).from(workspaces).where(eq(workspaces.id, workspaceId));
    const stored = (fresh!.settings as Record<string, unknown> | null)?.demo;
    if (!stored || canonicalJson(stored) !== canonicalJson(registry)) {
      await tx.update(workspaces).set({ settings: sql`jsonb_set(coalesce(${workspaces.settings}, '{}'::jsonb), '{demo}', ${JSON.stringify(registry)}::jsonb, true)` })
        .where(eq(workspaces.id, workspaceId));
    }

    return { workspaceId, slug: DEMO_SLUG, created, counts: await demoCounts(tx, workspaceId), registry };
  });
}

export { agentSpec };
