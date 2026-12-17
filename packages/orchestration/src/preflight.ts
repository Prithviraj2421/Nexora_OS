import { and, eq, inArray, schema, type DbOrTx, type Workflow, type Agent } from '@nexora/database';
import {
  WorkflowGraphSchema, validateGraph, maxCostMicro, topoOrder,
  type GraphIssue, type WorkflowGraph, type WorkflowNode, type PriceTable,
} from '@nexora/contracts';
import { TOOL_REGISTRY, routeTask } from '@nexora/agents';
import { getPriceTable } from '@nexora/budget-engine';
import { getPolicy } from '@nexora/policy-engine';
import { collectRefs, interpolateValue } from './interpolate';
import { applyAliases, RUNTIME_RESOLVED_FIELDS } from './tool-input';
import { OrchestrationError } from './errors';
import { isObj, modelFor } from './util';
import { isControlNode } from './ready';

export const ESTIMATE_LABEL = 'ESTIMATE — upper bound from configured token limits, not a guaranteed cost' as const;
/** Assumed worst-case prompt size per model call used ONLY for the estimate (documented heuristic). */
export const ESTIMATE_INPUT_TOKENS = 4_000;
export const DEFAULT_RUN_BUDGET_MICRO = 5_000_000;
export const DEFAULT_WORKSPACE_BUDGET_MICRO = 50_000_000;

export interface PreflightInput {
  workspaceId: string; workflowId?: string | null; graph?: unknown; versionId?: string;
  inputs?: Record<string, string>; budgetLimitMicro?: number;
  /** provider the run WOULD use; default derives from workspace mode */
  providerName?: 'simulation' | 'openai';
  /** whether a live provider is configured in the executing process (default: OPENAI_API_KEY presence) */
  openaiConfigured?: boolean;
}
export interface PreflightCheck { id: string; label: string; status: 'pass' | 'warn' | 'fail'; detail: string; nodeId?: string; settingsLink?: string }
export interface PreflightAgentEstimate { agentId: string; name: string; maxCostMicro: number; remainingBudgetMicro: number | null; sufficient: boolean }
export interface PreflightReport {
  ok: boolean; checks: PreflightCheck[]; blocking: PreflightCheck[]; warnings: PreflightCheck[];
  estimate: { maxCostMicro: number; perAgent: PreflightAgentEstimate[]; label: typeof ESTIMATE_LABEL };
  expectedSequence: Array<{ nodeId: string; label: string; agentName?: string; parallelGroup: number }>;
  approvalCheckpoints: Array<{ nodeId: string; tool: string; title: string }>;
  missingInputs: string[];
  providerName: 'simulation' | 'openai';
  graphIssues: GraphIssue[];
}

export interface GraphSource { workflow: Workflow | null; versionId: string | null; version: number | null; rawGraph: unknown }

/** Resolve the graph to run: an explicit graph, or workflow (+ optional version, default current). */
export async function loadGraphSource(db: DbOrTx, i: { workspaceId: string; workflowId?: string | null; versionId?: string; graph?: unknown }): Promise<GraphSource> {
  if (i.graph !== undefined && !i.workflowId) return { workflow: null, versionId: null, version: null, rawGraph: i.graph };
  if (!i.workflowId) throw new OrchestrationError('INVALID_INPUT', 'a workflowId or a graph is required');
  const [wf] = await db.select().from(schema.workflows).where(and(eq(schema.workflows.id, i.workflowId), eq(schema.workflows.workspaceId, i.workspaceId)));
  if (!wf) throw new OrchestrationError('NOT_FOUND', `workflow ${i.workflowId} not found in workspace`);
  const [v] = await db.select().from(schema.workflowVersions).where(i.versionId
    ? and(eq(schema.workflowVersions.workflowId, wf.id), eq(schema.workflowVersions.id, i.versionId))
    : and(eq(schema.workflowVersions.workflowId, wf.id), eq(schema.workflowVersions.version, wf.currentVersion)));
  if (!v) throw new OrchestrationError('NOT_FOUND', i.versionId ? `workflow version ${i.versionId} not found` : `workflow ${wf.id} has no current version`);
  return { workflow: wf, versionId: v.id, version: v.version, rawGraph: v.graph };
}

export async function resolveProviderName(db: DbOrTx, workspaceId: string, override?: string | null): Promise<'simulation' | 'openai'> {
  if (override === 'simulation') return 'simulation';
  if (override === 'openai' || override === 'live') return 'openai';
  const [w] = await db.select({ m: schema.workspaces.providerMode }).from(schema.workspaces).where(eq(schema.workspaces.id, workspaceId));
  if (!w) throw new OrchestrationError('NOT_FOUND', `workspace ${workspaceId} not found`);
  return w.m === 'live' ? 'openai' : 'simulation';
}

/** nodes that name an agent, with the agent id (manual agent tasks, tool/memory actions, approval requesters) */
export function nodeAgentId(n: WorkflowNode): string | null {
  switch (n.type) {
    case 'agent_task': return n.data.routing === 'manual' ? n.data.agentId : null;
    case 'tool_action': case 'memory_action': return n.data.agentId;
    case 'approval': return n.data.requestingAgentId;
    default: return null;
  }
}

export function stepIterationBudgetMicro(agent: Pick<Agent, 'maxOutputTokens'>, price: PriceTable, maxToolCostMicro: number): number {
  return maxCostMicro(ESTIMATE_INPUT_TOKENS, agent.maxOutputTokens, price) + maxToolCostMicro;
}

const maxToolCost = (names: string[]) => names.reduce((m, n) => Math.max(m, TOOL_REGISTRY.get(n)?.costMicro ?? 0), 0);

function layers(graph: WorkflowGraph): Map<string, number> {
  const depth = new Map<string, number>(graph.nodes.map((n) => [n.id, 0] as const));
  for (const id of topoOrder(graph)) for (const e of graph.edges) if (e.source === id && depth.has(e.target)) depth.set(e.target, Math.max(depth.get(e.target)!, depth.get(id)! + 1));
  return depth;
}

export async function preflight(db: DbOrTx, input: PreflightInput): Promise<PreflightReport> {
  const checks: PreflightCheck[] = [];
  const add = (c: PreflightCheck) => { checks.push(c); };
  const providerName = input.providerName ?? await resolveProviderName(db, input.workspaceId);
  const openaiConfigured = input.openaiConfigured ?? Boolean(process.env.OPENAI_API_KEY);
  const report = (extra: Partial<PreflightReport> = {}): PreflightReport => {
    const blocking = checks.filter((c) => c.status === 'fail'); const warnings = checks.filter((c) => c.status === 'warn');
    return {
      ok: blocking.length === 0, checks, blocking, warnings,
      estimate: { maxCostMicro: 0, perAgent: [], label: ESTIMATE_LABEL }, expectedSequence: [], approvalCheckpoints: [], missingInputs: [],
      providerName, graphIssues: [], ...extra,
    };
  };

  const src = await loadGraphSource(db, input);
  if (src.workflow?.archived) add({ id: 'workflow_archived', label: 'Workflow is active', status: 'fail', detail: `Workflow "${src.workflow.name}" is archived and cannot be run.` });
  const parsed = WorkflowGraphSchema.safeParse(src.rawGraph);
  if (!parsed.success) {
    add({ id: 'graph_schema', label: 'Workflow graph is well-formed', status: 'fail', detail: parsed.error.issues.slice(0, 5).map((i) => `${i.path.map(String).join('.') || '(root)'}: ${i.message}`).join('; ') });
    return report();
  }
  const graph = parsed.data;
  const inputs = input.inputs ?? {};

  /* ---------- agents / tools context ---------- */
  const agentIds = new Set<string>();
  for (const n of graph.nodes) { const a = nodeAgentId(n); if (a) agentIds.add(a); }
  const allAgents = await db.select().from(schema.agents).where(eq(schema.agents.workspaceId, input.workspaceId));
  const agentById = new Map(allAgents.map((a) => [a.id, a] as const));
  const perms = agentIds.size ? await db.select().from(schema.agentToolPermissions).where(inArray(schema.agentToolPermissions.agentId, [...agentIds])) : [];
  const allowed = new Map<string, Set<string>>(); for (const p of perms) { if (!allowed.has(p.agentId)) allowed.set(p.agentId, new Set()); allowed.get(p.agentId)!.add(p.toolName); }

  /* ---------- 1. graph validity (structure, cycles, agents, tools) ---------- */
  const issues = validateGraph(graph, { agents: new Map(allAgents.map((a) => [a.id, { status: a.status as 'active' | 'disabled' | 'archived', name: a.name }] as const)), knownTools: new Set(TOOL_REGISTRY.keys()) });
  issues.forEach((iss, i) => add({
    id: `graph:${iss.code}:${i}`, label: iss.code === 'CYCLE' ? 'No dependency cycles' : 'Graph structure', status: iss.severity === 'error' ? 'fail' : 'warn', detail: iss.message, ...(iss.nodeId ? { nodeId: iss.nodeId } : {}),
  }));
  if (!issues.some((i) => i.severity === 'error')) add({ id: 'graph_valid', label: 'Graph is valid (acyclic, connected, branches complete)', status: 'pass', detail: `${graph.nodes.length} nodes, ${graph.edges.length} edges` });

  /* ---------- 2. agents exist & are active (validateGraph covers manual agent_task / unknown agents) ---------- */
  const reportedInactive = new Set(issues.filter((i) => i.code === 'AGENT_INACTIVE' || i.code === 'UNKNOWN_AGENT' || i.code === 'MISSING_AGENT').map((i) => i.nodeId));
  for (const n of graph.nodes) {
    const aid = nodeAgentId(n); if (!aid || reportedInactive.has(n.id)) continue;
    const a = agentById.get(aid);
    if (!a) add({ id: `agent:${n.id}`, label: 'Agent exists', status: 'fail', detail: `Node "${n.label ?? n.id}" references an agent that does not exist.`, nodeId: n.id });
    else if (a.status !== 'active') add({ id: `agent:${n.id}`, label: 'Agent is active', status: 'fail', detail: `Agent ${a.name} is ${a.status}; enable it or reassign node "${n.label ?? n.id}".`, nodeId: n.id, settingsLink: `/agents?agent=${a.id}` });
  }

  /* ---------- 3. tool permissions + approval checkpoints + tool inputs ---------- */
  const startNode = graph.nodes.find((n) => n.type === 'start');
  const vars = startNode && startNode.type === 'start' ? startNode.data.inputVariables : [];
  const resolvedInputs: Record<string, string> = { ...inputs };
  for (const v of vars) if ((resolvedInputs[v.name] === undefined || resolvedInputs[v.name]!.trim() === '') && v.default !== undefined) resolvedInputs[v.name] = v.default;
  const approvalCheckpoints: PreflightReport['approvalCheckpoints'] = [];
  const policy = await getPolicy(db, input.workspaceId);

  const checkToolInput = (n: WorkflowNode, toolName: string, rawInput: Record<string, unknown>) => {
    const def = TOOL_REGISTRY.get(toolName);
    if (!def) return; // UNKNOWN_TOOL already reported by validateGraph
    const { value } = interpolateValue(rawInput, { input: resolvedInputs, steps: {} });
    const parsedIn = def.inputSchema.safeParse(applyAliases(toolName, isObj(value) ? value : {}));
    if (parsedIn.success) { add({ id: `tool_input:${n.id}`, label: 'Tool input is valid', status: 'pass', detail: `${toolName} input validates against its schema.`, nodeId: n.id }); return; }
    const runtime = new Set(RUNTIME_RESOLVED_FIELDS[toolName] ?? []);
    const real = parsedIn.error.issues.filter((iss) => {
      const top = String(iss.path[0] ?? '');
      if (runtime.has(top)) return false;
      const raw = (rawInput as Record<string, unknown>)[top];
      return !(typeof raw === 'string' && raw.includes('{{steps.'));
    });
    if (real.length) add({ id: `tool_input:${n.id}`, label: 'Tool input is valid', status: 'fail', nodeId: n.id,
      detail: `Node "${n.label ?? n.id}": invalid input for ${toolName}: ${real.slice(0, 4).map((i) => `${i.path.map(String).join('.') || '(root)'}: ${i.message}`).join('; ')}` });
  };

  for (const n of graph.nodes) {
    if (n.type === 'tool_action') {
      const def = TOOL_REGISTRY.get(n.data.toolName);
      const al = allowed.get(n.data.agentId);
      if (def && agentById.get(n.data.agentId) && !al?.has(n.data.toolName))
        add({ id: `perm:${n.id}`, label: 'Agent may use the tool', status: 'fail', nodeId: n.id, settingsLink: `/agents?agent=${n.data.agentId}`, detail: `Agent ${agentById.get(n.data.agentId)!.name} is not permitted to use ${n.data.toolName}.` });
      if (def) {
        const gated = def.requiresApprovalByDefault || (def.riskCategory !== 'none' && policy.requireApproval[def.riskCategory]);
        if (gated) approvalCheckpoints.push({ nodeId: n.id, tool: def.name, title: n.label ?? `Approve ${def.name}` });
        checkToolInput(n, n.data.toolName, n.data.input);
      }
    } else if (n.type === 'approval') {
      approvalCheckpoints.push({ nodeId: n.id, tool: n.data.proposedTool, title: n.data.title });
      if (!n.data.requestingAgentId) add({ id: `perm:${n.id}`, label: 'Approval has a requesting agent', status: 'fail', nodeId: n.id, detail: `Approval "${n.data.title}" needs a requesting agent that holds ${n.data.proposedTool}.` });
      else if (TOOL_REGISTRY.has(n.data.proposedTool) && agentById.get(n.data.requestingAgentId) && !allowed.get(n.data.requestingAgentId)?.has(n.data.proposedTool))
        add({ id: `perm:${n.id}`, label: 'Agent may use the tool', status: 'fail', nodeId: n.id, settingsLink: `/agents?agent=${n.data.requestingAgentId}`, detail: `Requesting agent ${agentById.get(n.data.requestingAgentId)!.name} is not permitted to use ${n.data.proposedTool}.` });
      checkToolInput(n, n.data.proposedTool, n.data.proposedInput);
    } else if (n.type === 'memory_action' && n.data.operation === 'write' && agentById.get(n.data.agentId) && !allowed.get(n.data.agentId)?.has('write_memory')) {
      add({ id: `perm:${n.id}`, label: 'Agent may write memory', status: 'warn', nodeId: n.id, detail: `Agent ${agentById.get(n.data.agentId)!.name} does not hold write_memory; the write is attributed to it by the workflow author.` });
    }
  }
  if (approvalCheckpoints.length) add({ id: 'approvals', label: 'Human approval checkpoints', status: 'pass', detail: `${approvalCheckpoints.length} step(s) will pause for a human decision: ${approvalCheckpoints.map((c) => c.tool).join(', ')}.` });

  /* ---------- 4. routing for auto nodes ---------- */
  const routedAgents = new Map<string, string>();
  for (const n of graph.nodes) {
    if (n.type !== 'agent_task' || n.data.routing !== 'auto') continue;
    const d = await routeTask(db, { workspaceId: input.workspaceId, objective: `${n.data.title} ${n.data.instructions}`, requiredCapabilities: n.data.requiredCapabilities });
    if (!d.chosenAgentId) add({ id: `routing:${n.id}`, label: 'Auto-routing finds an agent', status: 'fail', nodeId: n.id, detail: `Task "${n.data.title}": ${d.explanation}` });
    else { routedAgents.set(n.id, d.chosenAgentId); add({ id: `routing:${n.id}`, label: 'Auto-routing finds an agent', status: 'pass', nodeId: n.id, detail: d.explanation }); }
  }

  /* ---------- 5. provider / model configuration ---------- */
  if (providerName === 'openai' && !openaiConfigured)
    add({ id: 'provider', label: 'Live provider is configured', status: 'fail', detail: 'This run requires the live OpenAI-compatible provider but no API key is configured. It will NOT fall back to simulation. Configure OPENAI_API_KEY (Settings) or run in simulation mode.', settingsLink: '/settings' });
  else add({ id: 'provider', label: 'Provider', status: 'pass', detail: providerName === 'simulation' ? 'Simulation provider (deterministic, no external model calls; all costs are labelled simulated).' : 'Live OpenAI-compatible provider is configured.' });

  const involved = new Set<string>([...agentIds, ...routedAgents.values()]);
  const prices = new Map<string, (PriceTable & { version: number; simulated: boolean }) | null>();
  for (const aid of involved) {
    const a = agentById.get(aid); if (!a) continue;
    const model = modelFor(providerName, a);
    const key = `${providerName}/${model}`;
    if (!prices.has(key)) {
      try { prices.set(key, await getPriceTable(db, providerName, model)); }
      catch { prices.set(key, null); }
    }
    if (!prices.get(key)) add({ id: `model:${a.id}`, label: 'Model is configured and priced', status: 'fail', settingsLink: `/agents?agent=${a.id}`, detail: `Agent ${a.name}: no pricing configured for ${key}; add a model_pricing row or change the agent's model.` });
    if (providerName === 'openai' && a.provider !== 'openai') add({ id: `model_provider:${a.id}`, label: 'Agent provider matches the run', status: 'warn', settingsLink: `/agents?agent=${a.id}`, detail: `Agent ${a.name} is configured for provider "${a.provider}" but this run is live; its model name "${a.model}" will be sent to the live provider.` });
  }

  /* ---------- 6. budget sufficiency (ESTIMATE) ---------- */
  const budRows = involved.size ? await db.select().from(schema.budgets).where(and(eq(schema.budgets.workspaceId, input.workspaceId), eq(schema.budgets.scope, 'agent'), inArray(schema.budgets.scopeId, [...involved]))) : [];
  const perAgentMax = new Map<string, number>(); const callCosts: number[] = [];
  const addAgentCost = (aid: string, v: number) => perAgentMax.set(aid, (perAgentMax.get(aid) ?? 0) + v);
  for (const n of graph.nodes) {
    if (n.type === 'agent_task') {
      const aid = nodeAgentId(n) ?? routedAgents.get(n.id); const a = aid ? agentById.get(aid) : undefined; if (!a) continue;
      const price = prices.get(`${providerName}/${modelFor(providerName, a)}`); if (!price) continue;
      const iters = Math.min(a.maxIterations, n.data.maxIterations ?? a.maxIterations);
      const per = stepIterationBudgetMicro(a, price, maxToolCost([...(allowed.get(a.id) ?? [])]));
      callCosts.push(per); addAgentCost(a.id, per * iters);
    } else if (n.type === 'tool_action' && TOOL_REGISTRY.has(n.data.toolName)) addAgentCost(n.data.agentId, TOOL_REGISTRY.get(n.data.toolName)!.costMicro);
    else if (n.type === 'approval' && n.data.requestingAgentId && TOOL_REGISTRY.has(n.data.proposedTool)) addAgentCost(n.data.requestingAgentId, TOOL_REGISTRY.get(n.data.proposedTool)!.costMicro);
  }
  const perAgent: PreflightAgentEstimate[] = [];
  for (const [aid, max] of perAgentMax) {
    const a = agentById.get(aid)!; const b = budRows.find((x) => x.scopeId === aid);
    const remaining = b ? b.limitMicro - b.reservedMicro - b.settledMicro : null;
    const sufficient = remaining === null || remaining >= max;
    perAgent.push({ agentId: aid, name: a.name, maxCostMicro: max, remainingBudgetMicro: remaining, sufficient });
    if (remaining !== null) {
      const minCall = Math.min(...callCosts.filter(() => true), Number.MAX_SAFE_INTEGER);
      if (remaining <= 0 || (callCosts.length && remaining < minCall && max > 0)) add({ id: `budget:agent:${aid}`, label: 'Agent budget', status: 'fail', settingsLink: '/budget', detail: `Agent ${a.name} has ${remaining} µUSD remaining, not enough for a single model call; the step would be blocked immediately.` });
      else if (!sufficient) add({ id: `budget:agent:${aid}`, label: 'Agent budget', status: 'warn', settingsLink: '/budget', detail: `Agent ${a.name} has ${remaining} µUSD remaining; the upper-bound estimate is ${max} µUSD. The run may pause for a budget increase.` });
    }
  }
  perAgent.sort((a, b) => a.name.localeCompare(b.name));
  const total = perAgent.reduce((s, a) => s + a.maxCostMicro, 0);
  const runLimit = input.budgetLimitMicro ?? src.workflow?.budgetLimitMicro ?? DEFAULT_RUN_BUDGET_MICRO;
  const firstCall = callCosts.length ? Math.min(...callCosts) : 0;
  if (runLimit < firstCall) add({ id: 'budget:run', label: 'Run budget', status: 'fail', settingsLink: '/budget', detail: `Run budget ${runLimit} µUSD cannot cover even one model call (~${firstCall} µUSD upper bound).` });
  else if (runLimit < total) add({ id: 'budget:run', label: 'Run budget', status: 'warn', settingsLink: '/budget', detail: `Run budget ${runLimit} µUSD is below the upper-bound estimate ${total} µUSD; the run may pause for a budget increase (actual cost is usually lower).` });
  else add({ id: 'budget:run', label: 'Run budget', status: 'pass', detail: `Run budget ${runLimit} µUSD covers the upper-bound estimate ${total} µUSD.` });
  const [wsb] = await db.select().from(schema.budgets).where(and(eq(schema.budgets.workspaceId, input.workspaceId), eq(schema.budgets.scope, 'workspace')));
  if (wsb) {
    const rem = wsb.limitMicro - wsb.reservedMicro - wsb.settledMicro;
    if (rem < firstCall) add({ id: 'budget:workspace', label: 'Workspace budget', status: 'fail', settingsLink: '/budget', detail: `Workspace budget has ${rem} µUSD remaining; not enough for a single model call.` });
    else if (rem < total) add({ id: 'budget:workspace', label: 'Workspace budget', status: 'warn', settingsLink: '/budget', detail: `Workspace budget has ${rem} µUSD remaining, below the estimate ${total} µUSD.` });
  }

  /* ---------- 7. template references & inputs ---------- */
  const used = new Set<string>();
  const nodeIds = new Set(graph.nodes.map((n) => n.id));
  for (const n of graph.nodes) {
    const refs = collectRefs(n.type === 'start' ? null : n.data);
    for (const r of refs) {
      if (r.startsWith('input.')) used.add(r.slice(6));
      else if (r.startsWith('steps.')) {
        const target = r.split('.')[1] ?? '';
        if (!nodeIds.has(target)) add({ id: `ref:${n.id}:${r}`, label: 'Template reference resolves', status: 'warn', nodeId: n.id, detail: `Node "${n.label ?? n.id}" references {{${r}}} but there is no node "${target}"; the placeholder will stay visible in the prompt.` });
      } else add({ id: `ref:${n.id}:${r}`, label: 'Template reference resolves', status: 'warn', nodeId: n.id, detail: `Unknown reference {{${r}}} will be left unresolved.` });
    }
  }
  const missing = new Set<string>();
  const declared = new Map(vars.map((v) => [v.name, v] as const));
  for (const v of vars) if (v.required && (resolvedInputs[v.name] === undefined || resolvedInputs[v.name]!.trim() === '')) missing.add(v.name);
  for (const u of used) if (!declared.has(u) && (resolvedInputs[u] === undefined || resolvedInputs[u]!.trim() === '')) missing.add(u);
  for (const m of missing) add({ id: `input:${m}`, label: 'Required input is provided', status: 'fail', detail: `Input variable "${m}" is required but was not provided and has no default.` });
  for (const v of vars) if (!v.required && used.has(v.name) && !missing.has(v.name) && (resolvedInputs[v.name] === undefined || resolvedInputs[v.name]!.trim() === ''))
    add({ id: `input:${v.name}`, label: 'Optional input is provided', status: 'warn', detail: `Optional input "${v.name}" is used but empty.` });
  if (!missing.size) add({ id: 'inputs', label: 'Inputs', status: 'pass', detail: vars.length ? `${vars.length} input variable(s) declared.` : 'No input variables.' });

  /* ---------- sequence ---------- */
  const depth = layers(graph);
  const expectedSequence = graph.nodes.filter((n) => !isControlNode(n) || n.type === 'conditional').map((n) => {
    const aid = nodeAgentId(n) ?? routedAgents.get(n.id);
    return { nodeId: n.id, label: n.label ?? (n.type === 'agent_task' ? n.data.title : n.type), ...(aid && agentById.get(aid) ? { agentName: agentById.get(aid)!.name } : {}), parallelGroup: depth.get(n.id) ?? 0 };
  }).sort((a, b) => a.parallelGroup - b.parallelGroup);

  return report({
    estimate: { maxCostMicro: total, perAgent, label: ESTIMATE_LABEL }, expectedSequence, approvalCheckpoints,
    missingInputs: [...missing].sort(), graphIssues: issues,
  });
}
