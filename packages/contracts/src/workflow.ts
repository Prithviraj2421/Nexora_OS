import { z } from 'zod';
import { RiskCategory, RiskLevel } from './enums';

export const NODE_TYPES = ['start', 'agent_task', 'parallel', 'conditional', 'tool_action', 'memory_action', 'approval', 'end'] as const;
export const NodeType = z.enum(NODE_TYPES);
export type NodeType = z.infer<typeof NodeType>;

const Pos = z.object({ x: z.number(), y: z.number() });
const base = { id: z.string().min(1).max(64), position: Pos, label: z.string().max(120).optional() };

export const ConditionSchema = z.object({
  /** where to read the value: output of an earlier node (path into its JSON output) or a run input variable */
  source: z.enum(['step_output', 'variable']),
  ref: z.string().min(1),               // nodeId or variable name
  path: z.string().optional(),          // dot path into output e.g. "data.sentiment"
  op: z.enum(['eq', 'neq', 'contains', 'gt', 'lt', 'exists']),
  value: z.union([z.string(), z.number(), z.boolean()]).optional(),
});
export type Condition = z.infer<typeof ConditionSchema>;

export const WorkflowNodeSchema = z.discriminatedUnion('type', [
  z.object({ ...base, type: z.literal('start'), data: z.object({ inputVariables: z.array(z.object({ name: z.string(), required: z.boolean().default(true), description: z.string().optional(), default: z.string().optional() })).default([]) }) }),
  z.object({ ...base, type: z.literal('agent_task'), data: z.object({
    routing: z.enum(['manual', 'auto']).default('manual'),
    agentId: z.string().uuid().nullable().default(null),       // required when routing=manual
    requiredCapabilities: z.array(z.string()).default([]),     // used by manager routing when routing=auto
    title: z.string().min(1).max(160),
    instructions: z.string().max(4000).default(''),            // may contain {{input.x}} / {{steps.nodeId.text}}
    expectedDeliverable: z.string().max(500).optional(),
    maxIterations: z.number().int().min(1).max(12).optional(),
  }) }),
  z.object({ ...base, type: z.literal('parallel'), data: z.object({ maxConcurrency: z.number().int().min(1).max(8).default(3) }).default({ maxConcurrency: 3 }) }),
  z.object({ ...base, type: z.literal('conditional'), data: z.object({ condition: ConditionSchema }) }),
  z.object({ ...base, type: z.literal('tool_action'), data: z.object({
    agentId: z.string().uuid(), toolName: z.string(), input: z.record(z.string(), z.unknown()).default({}),
  }) }),
  z.object({ ...base, type: z.literal('memory_action'), data: z.object({
    agentId: z.string().uuid(), operation: z.enum(['read', 'write']),
    query: z.string().optional(), title: z.string().optional(), content: z.string().optional(), tags: z.array(z.string()).default([]),
  }) }),
  z.object({ ...base, type: z.literal('approval'), data: z.object({
    title: z.string().min(1).max(160), description: z.string().max(1000).default(''),
    riskLevel: RiskLevel.default('medium'), riskCategory: RiskCategory.default('publication'),
    requestingAgentId: z.string().uuid().nullable().default(null),
    /** The exact operation that executes ONLY if a human approves. */
    proposedTool: z.string(), proposedInput: z.record(z.string(), z.unknown()).default({}),
    expiresInMinutes: z.number().int().min(1).max(60 * 24 * 14).optional(),
  }) }),
  z.object({ ...base, type: z.literal('end'), data: z.object({ outputFrom: z.string().optional() }).default({}) }),
]);
export type WorkflowNode = z.infer<typeof WorkflowNodeSchema>;

export const WorkflowEdgeSchema = z.object({
  id: z.string().min(1), source: z.string(), target: z.string(),
  /** 'true' | 'false' for conditional nodes; otherwise omitted. */
  sourceHandle: z.string().nullable().optional(),
});
export type WorkflowEdge = z.infer<typeof WorkflowEdgeSchema>;

export const WorkflowGraphSchema = z.object({
  nodes: z.array(WorkflowNodeSchema).min(1).max(100),
  edges: z.array(WorkflowEdgeSchema).max(300),
});
export type WorkflowGraph = z.infer<typeof WorkflowGraphSchema>;

export interface GraphIssue {
  severity: 'error' | 'warning';
  code: string;
  message: string;
  nodeId?: string;
  edgeId?: string;
}

export interface GraphValidationContext {
  /** known agents -> status/capabilities; omit to skip agent checks */
  agents?: Map<string, { status: 'active' | 'disabled' | 'archived'; name: string }>;
  knownTools?: Set<string>;
}

/** Pure structural validation shared by the editor (client) and the server (authoritative). */
export function validateGraph(graph: WorkflowGraph, ctx: GraphValidationContext = {}): GraphIssue[] {
  const issues: GraphIssue[] = [];
  const err = (code: string, message: string, extra: Partial<GraphIssue> = {}) => issues.push({ severity: 'error', code, message, ...extra });
  const warn = (code: string, message: string, extra: Partial<GraphIssue> = {}) => issues.push({ severity: 'warning', code, message, ...extra });
  const byId = new Map<string, WorkflowNode>();
  for (const n of graph.nodes) {
    if (byId.has(n.id)) err('DUPLICATE_NODE_ID', `Duplicate node id ${n.id}`, { nodeId: n.id });
    byId.set(n.id, n);
  }
  const starts = graph.nodes.filter((n) => n.type === 'start');
  const ends = graph.nodes.filter((n) => n.type === 'end');
  if (starts.length !== 1) err('START_COUNT', `Workflow needs exactly one start node (found ${starts.length})`);
  if (ends.length < 1) err('NO_END', 'Workflow needs at least one end node');

  const out = new Map<string, WorkflowEdge[]>(); const inc = new Map<string, WorkflowEdge[]>();
  for (const n of graph.nodes) { out.set(n.id, []); inc.set(n.id, []); }
  const seenEdges = new Set<string>();
  for (const e of graph.edges) {
    if (!byId.has(e.source) || !byId.has(e.target)) { err('DANGLING_EDGE', `Edge ${e.id} references a missing node`, { edgeId: e.id }); continue; }
    if (e.source === e.target) { err('SELF_LOOP', 'A node cannot connect to itself', { edgeId: e.id, nodeId: e.source }); continue; }
    const key = `${e.source}|${e.target}|${e.sourceHandle ?? ''}`;
    if (seenEdges.has(key)) { warn('DUPLICATE_EDGE', `Duplicate edge ${e.source} → ${e.target}`, { edgeId: e.id }); continue; }
    seenEdges.add(key);
    out.get(e.source)!.push(e); inc.get(e.target)!.push(e);
  }

  // cycle detection (Kahn)
  const indeg = new Map<string, number>();
  for (const n of graph.nodes) indeg.set(n.id, inc.get(n.id)!.length);
  const queue = [...indeg.entries()].filter(([, d]) => d === 0).map(([id]) => id);
  let visited = 0;
  while (queue.length) {
    const id = queue.shift()!; visited++;
    for (const e of out.get(id)!) { const d = indeg.get(e.target)! - 1; indeg.set(e.target, d); if (d === 0) queue.push(e.target); }
  }
  if (visited !== graph.nodes.length) {
    const cyc = [...indeg.entries()].filter(([, d]) => d > 0).map(([id]) => id);
    err('CYCLE', `Dependency cycle detected involving: ${cyc.join(', ')}`, { nodeId: cyc[0] });
  }

  // reachability from start
  const start = starts[0];
  if (start) {
    const seen = new Set<string>([start.id]); const stack = [start.id];
    while (stack.length) { for (const e of out.get(stack.pop()!) ?? []) if (!seen.has(e.target)) { seen.add(e.target); stack.push(e.target); } }
    for (const n of graph.nodes) if (!seen.has(n.id)) err('UNREACHABLE', `Node "${n.label ?? n.id}" is not reachable from start`, { nodeId: n.id });
    if (inc.get(start.id)!.length) err('START_HAS_INPUT', 'Start node cannot have incoming edges', { nodeId: start.id });
  }
  // every node must be able to reach an end
  const canReachEnd = new Set<string>(ends.map((e) => e.id)); let changed = true;
  while (changed) { changed = false; for (const n of graph.nodes) if (!canReachEnd.has(n.id) && out.get(n.id)!.some((e) => canReachEnd.has(e.target))) { canReachEnd.add(n.id); changed = true; } }
  for (const n of graph.nodes) if (!canReachEnd.has(n.id) && !isCycleOnly(n.id)) err('DEAD_END', `Node "${n.label ?? n.id}" cannot reach an end node`, { nodeId: n.id });
  function isCycleOnly(_id: string) { return false; }

  for (const n of graph.nodes) {
    const o = out.get(n.id)!;
    if (n.type === 'end' && o.length) err('END_HAS_OUTPUT', 'End node cannot have outgoing edges', { nodeId: n.id });
    if (n.type === 'conditional') {
      const handles = new Set(o.map((e) => e.sourceHandle));
      if (!handles.has('true') || !handles.has('false')) err('CONDITIONAL_BRANCHES', 'Conditional node needs both a "true" and a "false" outgoing edge', { nodeId: n.id });
      if (o.some((e) => e.sourceHandle !== 'true' && e.sourceHandle !== 'false')) err('CONDITIONAL_HANDLE', 'Conditional edges must use handle "true" or "false"', { nodeId: n.id });
      const c = n.data.condition;
      if (c.source === 'step_output' && !byId.has(c.ref)) err('CONDITION_REF', `Condition references unknown node ${c.ref}`, { nodeId: n.id });
    }
    if (n.type === 'parallel' && o.length < 2) warn('PARALLEL_FANOUT', 'Parallel branch has fewer than two outgoing edges', { nodeId: n.id });
    if (n.type === 'agent_task') {
      const d = n.data;
      if (d.routing === 'manual') {
        if (!d.agentId) err('MISSING_AGENT', `Agent task "${d.title}" has no agent assigned`, { nodeId: n.id });
        else if (ctx.agents) {
          const a = ctx.agents.get(d.agentId);
          if (!a) err('UNKNOWN_AGENT', `Agent task "${d.title}" references an agent that does not exist`, { nodeId: n.id });
          else if (a.status !== 'active') err('AGENT_INACTIVE', `Agent ${a.name} is ${a.status}`, { nodeId: n.id });
        }
      } else if (!d.requiredCapabilities.length) warn('AUTO_NO_CAPS', 'Auto-routed task has no required capabilities; routing will rely on the objective text', { nodeId: n.id });
    }
    if ((n.type === 'tool_action' || n.type === 'memory_action') && ctx.agents && !ctx.agents.has(n.data.agentId)) err('UNKNOWN_AGENT', 'Node references an unknown agent', { nodeId: n.id });
    if (n.type === 'tool_action' && ctx.knownTools && !ctx.knownTools.has(n.data.toolName)) err('UNKNOWN_TOOL', `Unknown tool ${n.data.toolName}`, { nodeId: n.id });
    if (n.type === 'approval' && ctx.knownTools && !ctx.knownTools.has(n.data.proposedTool)) err('UNKNOWN_TOOL', `Unknown tool ${n.data.proposedTool}`, { nodeId: n.id });
    if (n.type !== 'start' && inc.get(n.id)!.length === 0 && start) { /* reported as UNREACHABLE */ }
  }
  return issues;
}

/** Topological order of node ids (assumes acyclic; returns what it can otherwise). */
export function topoOrder(graph: WorkflowGraph): string[] {
  const indeg = new Map(graph.nodes.map((n) => [n.id, 0] as [string, number]));
  for (const e of graph.edges) if (indeg.has(e.target)) indeg.set(e.target, indeg.get(e.target)! + 1);
  const q = graph.nodes.filter((n) => indeg.get(n.id) === 0).map((n) => n.id); const res: string[] = [];
  while (q.length) { const id = q.shift()!; res.push(id); for (const e of graph.edges) if (e.source === id) { const d = indeg.get(e.target)! - 1; indeg.set(e.target, d); if (d === 0) q.push(e.target); } }
  return res;
}

export const WorkflowCreateSchema = z.object({
  name: z.string().min(1).max(120), description: z.string().max(1000).default(''), graph: WorkflowGraphSchema,
  budgetLimitMicro: z.number().int().min(0).optional(),
});
export type WorkflowCreate = z.infer<typeof WorkflowCreateSchema>;
