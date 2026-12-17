import { and, asc, desc, eq, inArray, ne, sql, agents, agentCapabilities, agentToolPermissions, toolDefinitions, budgets, runSteps, tasks, executionEvents } from '@nexora/database';
import type { DbOrTx, Agent } from '@nexora/database';
import { AgentInputSchema, AGENT_STATUSES, type AgentStatus } from '@nexora/contracts';

/**
 * Agent lifecycle + metrics.
 *
 * Status rules (documented decision): active <-> disabled; active|disabled -> archived; archived -> disabled ONLY.
 * An archived agent can never jump straight back to active: it has to be re-enabled deliberately (archived -> disabled -> active)
 * or cloned. Archiving frees the agent's name (unique index is on non-archived agents), so un-archiving can fail with
 * DUPLICATE_NAME if the name was reused meanwhile.
 *
 * Note: agent configuration changes are not written to execution_events because the contracts EVENT_TYPES have no agent-admin type
 * (events are run-scoped); the agents row keeps updated_at.
 *
 * Metrics are derived ONLY from stored records (run_steps, budgets, execution_events, tasks). Where there is nothing to
 * derive from, values are null/0 and `hasData` is false (marker 'no data'); nothing is estimated.
 */

export type AgentServiceErrorCode = 'VALIDATION' | 'DUPLICATE_NAME' | 'UNKNOWN_TOOL' | 'NOT_FOUND' | 'INVALID_TRANSITION' | 'ARCHIVED' | 'BUDGET_BELOW_USAGE';
export class AgentServiceError extends Error {
  constructor(public readonly code: AgentServiceErrorCode, message: string, public readonly details?: unknown) { super(message); this.name = 'AgentServiceError'; }
}

export interface AgentBudgetView { limitMicro: number; reservedMicro: number; settledMicro: number; remainingMicro: number }
export interface AgentView {
  id: string; workspaceId: string; name: string; role: string; description: string; systemInstructions: string;
  provider: string; model: string; permissionPolicies: Record<string, unknown>;
  capabilityTags: string[]; allowedTools: string[];
  maxOutputTokens: number; maxIterations: number; maxConcurrency: number;
  status: AgentStatus; isManager: boolean; accent: string; shape: string;
  budget: AgentBudgetView | null; budgetLimitMicro: number;
  createdAt: string; updatedAt: string;
}

export interface AgentActivity { eventId: string; globalSeq: number; type: string; ts: string; runId: string | null; stepId: string | null; taskId: string | null; payload: Record<string, unknown> }
export interface AgentMetrics {
  /** false when there are no run_steps, events or spend for this agent: every number below is then 0/null, never an estimate */
  hasData: boolean;
  dataNote: 'no data' | 'derived from stored run_steps, budgets and execution_events';
  completedSteps: number; failedSteps: number;
  /** completed / (completed + failed); null when no step has finished */
  successRate: number | null;
  inputTokens: number; outputTokens: number;
  /** sum of run_steps.cost_micro (settled provider cost recorded on steps), µUSD */
  stepCostMicro: number;
  /** budgets.settled for the agent budget row, µUSD (0 when no row) */
  budgetSettledMicro: number;
  /** mean(finished_at - started_at) in ms over completed steps that have both timestamps; null when none */
  avgDurationMs: number | null;
  workload: { activeSteps: number; queuedTasks: number; total: number };
  lastActivityAt: string | null;
  recentActivity: AgentActivity[];
}
export interface AgentWithMetrics extends AgentView { metrics: AgentMetrics }

export type CreateAgentExtras = { accent?: string; shape?: string; isManager?: boolean };

/* ---------- helpers ---------- */
function pgCode(e: unknown): string | undefined {
  let x: unknown = e;
  while (x) { const c = (x as { code?: unknown }).code; if (typeof c === 'string' && /^[0-9A-Z]{5}$/.test(c)) return c; x = (x as Error).cause; }
  return undefined;
}
const isUniqueViolation = (e: unknown) => pgCode(e) === '23505';

function parseInput(input: unknown): ReturnType<typeof AgentInputSchema.parse> {
  const r = AgentInputSchema.safeParse(input);
  if (!r.success) throw new AgentServiceError('VALIDATION', r.error.issues.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; '), r.error.issues);
  return r.data;
}

const uniq = (xs: string[]) => [...new Set(xs.map((x) => x.trim()).filter(Boolean))];

async function assertToolsExist(tx: DbOrTx, tools: string[]) {
  if (!tools.length) return;
  const found = await tx.select({ name: toolDefinitions.name }).from(toolDefinitions).where(inArray(toolDefinitions.name, tools));
  const have = new Set(found.map((f) => f.name));
  const missing = tools.filter((t) => !have.has(t));
  if (missing.length) throw new AgentServiceError('UNKNOWN_TOOL', `Unknown tool(s): ${missing.join(', ')}. Tools must exist in tool_definitions.`, { missing });
}

async function assertNameFree(tx: DbOrTx, workspaceId: string, name: string, exceptId?: string) {
  const rows = await tx.select({ id: agents.id }).from(agents)
    .where(and(eq(agents.workspaceId, workspaceId), eq(agents.name, name), ne(agents.status, 'archived'), exceptId ? ne(agents.id, exceptId) : undefined));
  if (rows.length) throw new AgentServiceError('DUPLICATE_NAME', `An active agent named "${name}" already exists in this workspace. Choose a different name.`);
}

/** tiny local upsert of the per-agent budget (scope 'agent'); refuses to set a limit below what is already reserved+settled. */
async function upsertAgentBudget(tx: DbOrTx, workspaceId: string, agentId: string, name: string, limitMicro: number) {
  const rows = await tx.insert(budgets).values({ workspaceId, scope: 'agent', scopeId: agentId, name: `Agent: ${name}`, limitMicro })
    .onConflictDoUpdate({
      target: [budgets.workspaceId, budgets.scope, budgets.scopeId],
      set: { limitMicro, name: `Agent: ${name}`, version: sql`${budgets.version} + 1`, updatedAt: new Date() },
      setWhere: sql`${budgets.reservedMicro} + ${budgets.settledMicro} <= ${limitMicro}`,
    }).returning({ id: budgets.id });
  if (!rows.length) throw new AgentServiceError('BUDGET_BELOW_USAGE', `Budget limit ${limitMicro} µUSD is below what this agent has already reserved or spent.`);
}

async function replaceCapabilities(tx: DbOrTx, agentId: string, tags: string[]) {
  await tx.delete(agentCapabilities).where(eq(agentCapabilities.agentId, agentId));
  if (tags.length) await tx.insert(agentCapabilities).values(tags.map((tag) => ({ agentId, tag })));
}
async function replaceTools(tx: DbOrTx, agentId: string, tools: string[]) {
  await tx.delete(agentToolPermissions).where(eq(agentToolPermissions.agentId, agentId));
  if (tools.length) await tx.insert(agentToolPermissions).values(tools.map((toolName) => ({ agentId, toolName })));
}

async function viewsFor(tx: DbOrTx, rows: Agent[]): Promise<AgentView[]> {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const caps = await tx.select().from(agentCapabilities).where(inArray(agentCapabilities.agentId, ids));
  const tools = await tx.select().from(agentToolPermissions).where(inArray(agentToolPermissions.agentId, ids));
  const buds = await tx.select().from(budgets).where(and(eq(budgets.scope, 'agent'), inArray(budgets.scopeId, ids)));
  return rows.map((a) => {
    const b = buds.find((x) => x.scopeId === a.id);
    return {
      id: a.id, workspaceId: a.workspaceId, name: a.name, role: a.role, description: a.description, systemInstructions: a.systemInstructions,
      provider: a.provider, model: a.model, permissionPolicies: a.permissionPolicies,
      capabilityTags: caps.filter((c) => c.agentId === a.id).map((c) => c.tag).sort(),
      allowedTools: tools.filter((t) => t.agentId === a.id).map((t) => t.toolName).sort(),
      maxOutputTokens: a.maxOutputTokens, maxIterations: a.maxIterations, maxConcurrency: a.maxConcurrency,
      status: a.status as AgentStatus, isManager: a.isManager, accent: a.accent, shape: a.shape,
      budget: b ? { limitMicro: b.limitMicro, reservedMicro: b.reservedMicro, settledMicro: b.settledMicro, remainingMicro: b.limitMicro - b.reservedMicro - b.settledMicro } : null,
      budgetLimitMicro: b?.limitMicro ?? 0,
      createdAt: a.createdAt.toISOString(), updatedAt: a.updatedAt.toISOString(),
    };
  });
}

async function loadOne(tx: DbOrTx, agentId: string): Promise<AgentView> {
  const [row] = await tx.select().from(agents).where(eq(agents.id, agentId));
  if (!row) throw new AgentServiceError('NOT_FOUND', `Agent ${agentId} not found`);
  return (await viewsFor(tx, [row]))[0]!;
}

/* ---------- create ---------- */
export async function createAgent(db: DbOrTx, workspaceId: string, input: unknown, extras: CreateAgentExtras = {}): Promise<AgentView> {
  const v = parseInput(input);
  const tags = uniq(v.capabilityTags); const tools = uniq(v.allowedTools);
  try {
    return await db.transaction(async (tx) => {
      await assertNameFree(tx, workspaceId, v.name);
      await assertToolsExist(tx, tools);
      const [row] = await tx.insert(agents).values({
        workspaceId, name: v.name, role: v.role, description: v.description, systemInstructions: v.systemInstructions,
        provider: v.provider, model: v.model, permissionPolicies: v.permissionPolicies,
        maxOutputTokens: v.maxOutputTokens, maxIterations: v.maxIterations, maxConcurrency: v.maxConcurrency, status: v.status,
        isManager: extras.isManager ?? false, ...(extras.accent ? { accent: extras.accent } : {}), ...(extras.shape ? { shape: extras.shape } : {}),
      }).returning();
      await replaceCapabilities(tx, row!.id, tags);
      await replaceTools(tx, row!.id, tools);
      await upsertAgentBudget(tx, workspaceId, row!.id, v.name, v.budgetLimitMicro);
      return loadOne(tx, row!.id);
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw new AgentServiceError('DUPLICATE_NAME', `An active agent named "${v.name}" already exists in this workspace. Choose a different name.`);
    throw e;
  }
}

/* ---------- update ---------- */
const PATCHABLE = Object.keys(AgentInputSchema.shape) as Array<keyof typeof AgentInputSchema.shape>;

/** Partial update. Only keys present in `patch` change (each is validated against the AgentInputSchema field; defaults are NOT re-applied). */
export async function updateAgent(db: DbOrTx, agentId: string, patch: Record<string, unknown>): Promise<AgentView> {
  const clean: Record<string, unknown> = {};
  for (const [k, raw] of Object.entries(patch)) {
    if (raw === undefined) continue;
    if (!(PATCHABLE as string[]).includes(k)) throw new AgentServiceError('VALIDATION', `${k}: unknown agent field`);
    const field = AgentInputSchema.shape[k as keyof typeof AgentInputSchema.shape];
    const r = field.safeParse(raw);
    if (!r.success) throw new AgentServiceError('VALIDATION', `${k}: ${r.error.issues.map((i) => i.message).join('; ')}`, r.error.issues);
    clean[k] = r.data;
  }
  let nameForError = '';
  try {
    return await db.transaction(async (tx) => {
      const [cur] = await tx.select().from(agents).where(eq(agents.id, agentId)).for('update');
      if (!cur) throw new AgentServiceError('NOT_FOUND', `Agent ${agentId} not found`);
      if (cur.status === 'archived' && Object.keys(clean).some((k) => k !== 'status')) throw new AgentServiceError('ARCHIVED', 'Archived agents cannot be edited; set status to disabled first or clone the agent.');
      const set: Partial<typeof agents.$inferInsert> = { updatedAt: new Date() };
      for (const k of ['name', 'role', 'description', 'provider', 'model', 'permissionPolicies', 'maxOutputTokens', 'maxIterations', 'maxConcurrency'] as const) {
        if (k in clean) (set as Record<string, unknown>)[k] = clean[k];
      }
      if ('systemInstructions' in clean) set.systemInstructions = clean.systemInstructions as string;
      if (typeof clean.name === 'string' && clean.name !== cur.name) { nameForError = clean.name; if (cur.status !== 'archived') await assertNameFree(tx, cur.workspaceId, clean.name, cur.id); }
      if ('status' in clean) { checkTransition(cur.status as AgentStatus, clean.status as AgentStatus); set.status = clean.status as AgentStatus; if (cur.status === 'archived') await assertNameFree(tx, cur.workspaceId, (clean.name as string | undefined) ?? cur.name, cur.id); }
      if ('allowedTools' in clean) { const t = uniq(clean.allowedTools as string[]); await assertToolsExist(tx, t); await replaceTools(tx, cur.id, t); }
      if ('capabilityTags' in clean) await replaceCapabilities(tx, cur.id, uniq(clean.capabilityTags as string[]));
      await tx.update(agents).set(set).where(eq(agents.id, cur.id));
      if ('budgetLimitMicro' in clean) await upsertAgentBudget(tx, cur.workspaceId, cur.id, (set.name as string | undefined) ?? cur.name, clean.budgetLimitMicro as number);
      else if (set.name && set.name !== cur.name) await tx.update(budgets).set({ name: `Agent: ${set.name}` }).where(and(eq(budgets.scope, 'agent'), eq(budgets.scopeId, cur.id)));
      return loadOne(tx, cur.id);
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw new AgentServiceError('DUPLICATE_NAME', `An active agent named "${nameForError}" already exists in this workspace. Choose a different name.`);
    throw e;
  }
}

/* ---------- status ---------- */
export const AGENT_STATUS_TRANSITIONS: Record<AgentStatus, readonly AgentStatus[]> = {
  active: ['disabled', 'archived'],
  disabled: ['active', 'archived'],
  archived: ['disabled'],
};
function checkTransition(from: AgentStatus, to: AgentStatus) {
  if (from === to) return;
  if (!(AGENT_STATUSES as readonly string[]).includes(to)) throw new AgentServiceError('VALIDATION', `Unknown status ${String(to)}`);
  if (!AGENT_STATUS_TRANSITIONS[from].includes(to)) throw new AgentServiceError('INVALID_TRANSITION', `Cannot change agent status from ${from} to ${to}${from === 'archived' ? ' (archived agents can only be re-enabled as disabled, or cloned)' : ''}.`);
}

export async function setAgentStatus(db: DbOrTx, agentId: string, status: AgentStatus): Promise<AgentView> {
  if (!(AGENT_STATUSES as readonly string[]).includes(status)) throw new AgentServiceError('VALIDATION', `Unknown status ${String(status)}`);
  try {
    return await db.transaction(async (tx) => {
      const [cur] = await tx.select().from(agents).where(eq(agents.id, agentId)).for('update');
      if (!cur) throw new AgentServiceError('NOT_FOUND', `Agent ${agentId} not found`);
      checkTransition(cur.status as AgentStatus, status);
      if (cur.status !== status) {
        if (cur.status === 'archived') await assertNameFree(tx, cur.workspaceId, cur.name, cur.id);
        await tx.update(agents).set({ status, updatedAt: new Date() }).where(eq(agents.id, cur.id));
      }
      return loadOne(tx, cur.id);
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw new AgentServiceError('DUPLICATE_NAME', 'Another active agent already uses this name; rename one of them first.');
    throw e;
  }
}

/* ---------- clone ---------- */
/** Clone as "<name> (copy)" (then "(copy 2)", ...), always status 'active' with a fresh budget row (same limit, zero spend). Works for archived sources too. */
export async function cloneAgent(db: DbOrTx, agentId: string): Promise<AgentView> {
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      return await db.transaction(async (tx) => {
        const [src] = await tx.select().from(agents).where(eq(agents.id, agentId));
        if (!src) throw new AgentServiceError('NOT_FOUND', `Agent ${agentId} not found`);
        const view = (await viewsFor(tx, [src]))[0]!;
        const existing = new Set((await tx.select({ name: agents.name }).from(agents).where(and(eq(agents.workspaceId, src.workspaceId), ne(agents.status, 'archived')))).map((r) => r.name));
        const base = src.name.replace(/ \(copy(?: \d+)?\)$/, '');
        let n = 1; let name: string;
        for (;;) {
          const suffix = n === 1 ? ' (copy)' : ` (copy ${n})`;
          name = base.slice(0, Math.max(1, 60 - suffix.length)) + suffix;
          if (!existing.has(name)) break; n++;
        }
        const [row] = await tx.insert(agents).values({
          workspaceId: src.workspaceId, name, role: src.role, description: src.description, systemInstructions: src.systemInstructions,
          provider: src.provider, model: src.model, permissionPolicies: src.permissionPolicies, maxOutputTokens: src.maxOutputTokens,
          maxIterations: src.maxIterations, maxConcurrency: src.maxConcurrency, status: 'active', isManager: src.isManager, accent: src.accent, shape: src.shape,
        }).returning();
        await replaceCapabilities(tx, row!.id, view.capabilityTags);
        await replaceTools(tx, row!.id, view.allowedTools);
        await upsertAgentBudget(tx, src.workspaceId, row!.id, name, view.budget?.limitMicro ?? 0);
        return loadOne(tx, row!.id);
      });
    } catch (e) {
      if (isUniqueViolation(e) && attempt < 4) continue; // concurrent clone grabbed the same name: recompute
      if (isUniqueViolation(e)) throw new AgentServiceError('DUPLICATE_NAME', 'Could not allocate a unique clone name; try again.');
      throw e;
    }
  }
  throw new AgentServiceError('DUPLICATE_NAME', 'Could not allocate a unique clone name; try again.');
}

/* ---------- metrics ---------- */
async function metricsFor(tx: DbOrTx, views: AgentView[]): Promise<Map<string, AgentMetrics>> {
  const out = new Map<string, AgentMetrics>();
  if (!views.length) return out;
  const ids = views.map((v) => v.id);
  const stepAgg = await tx.select({
    agentId: runSteps.agentId,
    completed: sql<number>`count(*) filter (where ${runSteps.status} = 'completed')::int`,
    failed: sql<number>`count(*) filter (where ${runSteps.status} = 'failed')::int`,
    active: sql<number>`count(*) filter (where ${runSteps.status} in ('running','ready'))::int`,
    inTok: sql<number>`coalesce(sum(${runSteps.inputTokens}), 0)::float8`,
    outTok: sql<number>`coalesce(sum(${runSteps.outputTokens}), 0)::float8`,
    cost: sql<number>`coalesce(sum(${runSteps.costMicro}), 0)::float8`,
    avgMs: sql<number | null>`(avg(extract(epoch from (${runSteps.finishedAt} - ${runSteps.startedAt})) * 1000) filter (where ${runSteps.status} = 'completed' and ${runSteps.startedAt} is not null and ${runSteps.finishedAt} is not null))::float8`,
    lastStep: sql<Date | null>`max(coalesce(${runSteps.finishedAt}, ${runSteps.startedAt}))`,
    n: sql<number>`count(*)::int`,
  }).from(runSteps).where(inArray(runSteps.agentId, ids)).groupBy(runSteps.agentId);
  const taskAgg = await tx.select({ agentId: tasks.assignedAgentId, n: sql<number>`count(*)::int` }).from(tasks)
    .where(and(inArray(tasks.assignedAgentId, ids), inArray(tasks.status, ['running', 'queued']))).groupBy(tasks.assignedAgentId);
  const evAgg = await tx.select({ agentId: executionEvents.agentId, last: sql<Date | null>`max(${executionEvents.ts})`, n: sql<number>`count(*)::int` })
    .from(executionEvents).where(inArray(executionEvents.agentId, ids)).groupBy(executionEvents.agentId);

  for (const v of views) {
    const s = stepAgg.find((x) => x.agentId === v.id); const t = taskAgg.find((x) => x.agentId === v.id); const e = evAgg.find((x) => x.agentId === v.id);
    const recent = await tx.select().from(executionEvents).where(eq(executionEvents.agentId, v.id)).orderBy(desc(executionEvents.globalSeq)).limit(10);
    const completed = Number(s?.completed ?? 0); const failed = Number(s?.failed ?? 0);
    const queuedTasks = Number(t?.n ?? 0); const activeSteps = Number(s?.active ?? 0);
    const times = [s?.lastStep ? new Date(s.lastStep as unknown as string) : null, e?.last ? new Date(e.last as unknown as string) : null].filter((d): d is Date => !!d && !Number.isNaN(d.getTime()));
    const last = times.length ? new Date(Math.max(...times.map((d) => d.getTime()))) : null;
    const settled = v.budget?.settledMicro ?? 0;
    const hasData = Number(s?.n ?? 0) > 0 || Number(e?.n ?? 0) > 0 || settled > 0 || queuedTasks > 0;
    out.set(v.id, {
      hasData, dataNote: hasData ? 'derived from stored run_steps, budgets and execution_events' : 'no data',
      completedSteps: completed, failedSteps: failed,
      successRate: completed + failed > 0 ? completed / (completed + failed) : null,
      inputTokens: Number(s?.inTok ?? 0), outputTokens: Number(s?.outTok ?? 0), stepCostMicro: Number(s?.cost ?? 0), budgetSettledMicro: settled,
      avgDurationMs: s?.avgMs === null || s?.avgMs === undefined ? null : Math.round(Number(s.avgMs)),
      workload: { activeSteps, queuedTasks, total: activeSteps + queuedTasks },
      lastActivityAt: last ? last.toISOString() : null,
      recentActivity: recent.map((r) => ({ eventId: r.id, globalSeq: r.globalSeq, type: r.type, ts: r.ts.toISOString(), runId: r.runId, stepId: r.stepId, taskId: r.taskId, payload: r.payload })),
    });
  }
  return out;
}

export async function getAgentWithMetrics(db: DbOrTx, agentId: string): Promise<AgentWithMetrics> {
  const v = await loadOne(db, agentId);
  const m = await metricsFor(db, [v]);
  return { ...v, metrics: m.get(v.id)! };
}

export async function listAgentsWithMetrics(db: DbOrTx, workspaceId: string, opts: { includeArchived?: boolean; status?: AgentStatus } = {}): Promise<AgentWithMetrics[]> {
  const rows = await db.select().from(agents)
    .where(and(eq(agents.workspaceId, workspaceId), opts.status ? eq(agents.status, opts.status) : opts.includeArchived ? undefined : ne(agents.status, 'archived')))
    .orderBy(asc(agents.name));
  const views = await viewsFor(db, rows);
  const m = await metricsFor(db, views);
  return views.map((v) => ({ ...v, metrics: m.get(v.id)! }));
}

export async function getAgent(db: DbOrTx, agentId: string): Promise<AgentView> { return loadOne(db, agentId); }

/** Namespace object matching the architecture doc (`agentService.createAgent` …). */
export const agentService = { createAgent, updateAgent, cloneAgent, setStatus: setAgentStatus, setAgentStatus, getAgentWithMetrics, listAgentsWithMetrics, getAgent };
