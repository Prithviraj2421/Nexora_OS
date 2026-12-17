import { WorkflowGraphSchema, validateGraph, type GraphIssue, type WorkflowGraph } from '@nexora/contracts';
import type { StudioAgent, StudioTool } from './types';

/** Field-level contract problems (e.g. empty tool name, non-UUID agent) attributed to the node that owns them. */
export function schemaIssues(graph: WorkflowGraph): GraphIssue[] {
  const r = WorkflowGraphSchema.safeParse(graph);
  if (r.success) return [];
  const out: GraphIssue[] = [];
  for (const i of r.error.issues) {
    const path = i.path;
    if (path[0] === 'nodes' && typeof path[1] === 'number') {
      const node = graph.nodes[path[1]]; if (!node) continue;
      const field = path.slice(path[2] === 'data' ? 3 : 2).join('.');
      out.push({ severity: 'error', code: 'SCHEMA', message: `${field ? field + ': ' : ''}${i.message}`, nodeId: node.id });
    } else if (path[0] === 'edges' && typeof path[1] === 'number') {
      const e = graph.edges[path[1]]; if (e) out.push({ severity: 'error', code: 'SCHEMA', message: i.message, edgeId: e.id });
    }
  }
  return out;
}

const key = (i: GraphIssue) => `${i.severity}|${i.code}|${i.nodeId ?? ''}|${i.edgeId ?? ''}|${i.message}`;

/** Live issues = shared validateGraph (same function the server uses) + contract field checks + externally supplied issues. */
export function computeIssues(graph: WorkflowGraph, agents: readonly StudioAgent[], tools: readonly StudioTool[], external: readonly GraphIssue[] = []): GraphIssue[] {
  const ctx = {
    agents: new Map(agents.map((a) => [a.id, { status: (['active', 'disabled', 'archived'].includes(a.status) ? a.status : 'active') as 'active' | 'disabled' | 'archived', name: a.name }])),
    knownTools: tools.length ? new Set(tools.map((t) => t.name)) : undefined,
  };
  const seen = new Set<string>(); const out: GraphIssue[] = [];
  for (const i of [...validateGraph(graph, ctx), ...schemaIssues(graph), ...external]) { const k = key(i); if (!seen.has(k)) { seen.add(k); out.push(i); } }
  // errors first, stable otherwise
  return out.map((i, idx) => ({ i, idx })).sort((a, b) => (a.i.severity === b.i.severity ? a.idx - b.idx : a.i.severity === 'error' ? -1 : 1)).map((x) => x.i);
}
