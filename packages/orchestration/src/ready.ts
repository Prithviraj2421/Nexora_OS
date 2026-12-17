import type { Condition, StepStatus, WorkflowEdge, WorkflowGraph, WorkflowNode } from '@nexora/contracts';
import { getPath } from './interpolate';

/** Nodes executed inline by advance_run (no model, no tools). */
export const CONTROL_TYPES = ['start', 'end', 'parallel', 'conditional'] as const;
export const isControlNode = (n: Pick<WorkflowNode, 'type'>) => (CONTROL_TYPES as readonly string[]).includes(n.type);
/** Nodes that go through execute_step. */
export const isWorkNode = (n: Pick<WorkflowNode, 'type'>) => !isControlNode(n);

export interface StepState { status: StepStatus; /** for completed conditional nodes: the branch taken */ branch?: 'true' | 'false' | null }
export type StepStateMap = Record<string, StepState>;

export interface ReadyOptions {
  /** nodeId -> agent that will run it (only known for manually assigned nodes) */
  agentOf?: Record<string, string | null | undefined>;
  agentMaxConcurrency?: Record<string, number>;
}
export interface ReadyResult { ready: string[]; skip: string[] }

const BUSY: readonly StepStatus[] = ['ready', 'running'];
const PARALLEL_BUSY: readonly StepStatus[] = ['ready', 'running', 'awaiting_approval', 'budget_blocked'];

/**
 * PURE readiness computation for the CURRENT pending nodes (one pass; advance_run iterates to a fixpoint after applying the result).
 *  - an incoming edge is RESOLVED when its source is completed or skipped; a completed conditional source makes the edge live only
 *    when the edge handle equals the branch taken; a skipped source makes the edge dead; failed/cancelled sources BLOCK the node
 *  - all edges resolved and >=1 live  => ready      - all edges resolved and none live => skipped (cascading, over passes)
 *  - nodes without incoming edges are ready
 *  - concurrency: a parallel node's maxConcurrency caps how many of its (non-control) children are in flight;
 *    an agent's maxConcurrency caps ready+running steps of that agent. Capped nodes simply stay pending (retried next pass).
 */
export function computeReadySteps(graph: WorkflowGraph, states: StepStateMap, opts: ReadyOptions = {}): ReadyResult {
  const incoming = new Map<string, WorkflowEdge[]>(); const outgoing = new Map<string, WorkflowEdge[]>();
  const byId = new Map<string, WorkflowNode>();
  for (const n of graph.nodes) { incoming.set(n.id, []); outgoing.set(n.id, []); byId.set(n.id, n); }
  for (const e of graph.edges) { if (byId.has(e.source) && byId.has(e.target)) { incoming.get(e.target)!.push(e); outgoing.get(e.source)!.push(e); } }

  const candidates: string[] = []; const skip: string[] = [];
  for (const n of graph.nodes) {
    if (states[n.id]?.status !== 'pending') continue;
    const edges = incoming.get(n.id)!;
    if (edges.length === 0) { candidates.push(n.id); continue; }
    let resolved = true; let live = 0;
    for (const e of edges) {
      const ps = states[e.source];
      if (!ps) { resolved = false; break; }
      if (ps.status === 'completed') {
        const src = byId.get(e.source)!;
        if (src.type === 'conditional') { if ((e.sourceHandle ?? null) === (ps.branch ?? null)) live++; } else live++;
      } else if (ps.status !== 'skipped') { resolved = false; break; }
    }
    if (!resolved) continue;
    if (live > 0) candidates.push(n.id); else skip.push(n.id);
  }

  const agentBusy = new Map<string, number>();
  if (opts.agentOf) for (const [nodeId, agentId] of Object.entries(opts.agentOf)) {
    if (agentId && BUSY.includes(states[nodeId]?.status as StepStatus)) agentBusy.set(agentId, (agentBusy.get(agentId) ?? 0) + 1);
  }
  const parallelBusy = new Map<string, number>();
  for (const n of graph.nodes) if (n.type === 'parallel') {
    parallelBusy.set(n.id, (outgoing.get(n.id) ?? []).filter((e) => {
      const t = byId.get(e.target); return t && isWorkNode(t) && PARALLEL_BUSY.includes(states[e.target]?.status as StepStatus);
    }).length);
  }

  const ready: string[] = [];
  for (const id of candidates) {
    const n = byId.get(id)!;
    if (isWorkNode(n)) {
      const parents = (incoming.get(id) ?? []).map((e) => byId.get(e.source)!).filter((p) => p.type === 'parallel');
      const blockedByParallel = parents.some((p) => (parallelBusy.get(p.id) ?? 0) >= (p as Extract<WorkflowNode, { type: 'parallel' }>).data.maxConcurrency);
      if (blockedByParallel) continue;
      const agentId = opts.agentOf?.[id];
      if (agentId) {
        const cap = opts.agentMaxConcurrency?.[agentId];
        if (cap !== undefined && (agentBusy.get(agentId) ?? 0) >= cap) continue;
        agentBusy.set(agentId, (agentBusy.get(agentId) ?? 0) + 1);
      }
      for (const p of parents) parallelBusy.set(p.id, (parallelBusy.get(p.id) ?? 0) + 1);
    }
    ready.push(id);
  }
  return { ready, skip };
}

/**
 * Nearest WORK ancestors (agent_task / tool_action / memory_action / approval) feeding `nodeId`, looking THROUGH control nodes
 * (start, parallel, conditional, end). Order is deterministic (graph order).
 */
export function workAncestors(graph: WorkflowGraph, nodeId: string): string[] {
  const byId = new Map(graph.nodes.map((n) => [n.id, n] as const));
  const found = new Set<string>(); const seen = new Set<string>([nodeId]); const stack = [nodeId];
  while (stack.length) {
    const cur = stack.pop()!;
    for (const e of graph.edges) {
      if (e.target !== cur || seen.has(e.source)) continue;
      seen.add(e.source);
      const p = byId.get(e.source); if (!p) continue;
      if (isWorkNode(p)) found.add(p.id); else stack.push(p.id);
    }
  }
  return graph.nodes.filter((n) => found.has(n.id)).map((n) => n.id);
}

/** Every node transitively reachable from `nodeId` via outgoing edges (excluding itself). */
export function descendants(graph: WorkflowGraph, nodeId: string): Set<string> {
  const out = new Set<string>(); const stack = [nodeId];
  while (stack.length) { const cur = stack.pop()!; for (const e of graph.edges) if (e.source === cur && !out.has(e.target)) { out.add(e.target); stack.push(e.target); } }
  return out;
}

/* ------------------------------------------------------------------ conditions */

export interface ConditionContext { inputs: Record<string, string>; outputs: Record<string, unknown> }

const isNumeric = (v: unknown) => (typeof v === 'number' && Number.isFinite(v)) || (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)));
const norm = (v: unknown) => (typeof v === 'string' ? v.trim().toLowerCase() : v);

/** Resolve the value a condition reads: a run input variable, or a dot path into a completed step's output (falls back to output.data.<path>). */
export function conditionValue(c: Condition, ctx: ConditionContext): unknown {
  if (c.source === 'variable') return Object.prototype.hasOwnProperty.call(ctx.inputs, c.ref) ? ctx.inputs[c.ref] : undefined;
  const out = Object.prototype.hasOwnProperty.call(ctx.outputs, c.ref) ? ctx.outputs[c.ref] : undefined;
  if (out === undefined || out === null) return undefined;
  if (!c.path) return out;
  const segs = c.path.split('.').filter(Boolean);
  const direct = getPath(out, segs);
  if (direct !== undefined) return direct;
  return getPath(out, ['data', ...segs]);
}

/** Pure condition evaluation. String comparison is case-insensitive and trimmed; gt/lt need numeric operands (else false). */
export function evaluateCondition(c: Condition, ctx: ConditionContext): boolean {
  const v = conditionValue(c, ctx);
  switch (c.op) {
    case 'exists': return v !== undefined && v !== null && v !== '';
    case 'eq': return v !== undefined && (isNumeric(v) && isNumeric(c.value) ? Number(v) === Number(c.value) : norm(v) === norm(c.value));
    case 'neq': return !(v !== undefined && (isNumeric(v) && isNumeric(c.value) ? Number(v) === Number(c.value) : norm(v) === norm(c.value)));
    case 'contains': {
      if (v === undefined || v === null || c.value === undefined) return false;
      if (Array.isArray(v)) return v.some((x) => norm(x) === norm(c.value));
      const hay = typeof v === 'string' ? v : JSON.stringify(v);
      return hay.toLowerCase().includes(String(c.value).toLowerCase());
    }
    case 'gt': return isNumeric(v) && isNumeric(c.value) && Number(v) > Number(c.value);
    case 'lt': return isNumeric(v) && isNumeric(c.value) && Number(v) < Number(c.value);
    default: return false;
  }
}
