import type { WorkflowEdge, WorkflowGraph, WorkflowNode } from '@nexora/contracts';
import type { StudioEdge, StudioNode } from './types';

export const EDGE_TYPE = 'flow';

/** Contract graph -> React Flow elements. Lossless: node data is carried verbatim in `data.config`. */
export function graphToFlow(graph: WorkflowGraph): { nodes: StudioNode[]; edges: StudioEdge[] } {
  const nodes: StudioNode[] = graph.nodes.map((n) => ({
    id: n.id, type: n.type, position: { x: n.position.x, y: n.position.y },
    data: { ...(n.label !== undefined ? { label: n.label } : {}), config: n.data },
  }));
  const edges: StudioEdge[] = graph.edges.map((e) => ({
    id: e.id, source: e.source, target: e.target, type: EDGE_TYPE,
    ...(e.sourceHandle ? { sourceHandle: e.sourceHandle } : {}),
  }));
  return { nodes, edges };
}

/** React Flow elements -> contract graph (what is saved / validated / run). `null` handles are normalised to "omitted". */
export function flowToGraph(nodes: readonly StudioNode[], edges: readonly StudioEdge[]): WorkflowGraph {
  return {
    nodes: nodes.map((n) => ({
      id: n.id, type: n.type, position: { x: n.position.x, y: n.position.y },
      ...(n.data.label !== undefined ? { label: n.data.label } : {}),
      data: n.data.config,
    }) as WorkflowNode),
    edges: edges.map((e): WorkflowEdge => ({
      id: e.id, source: e.source, target: e.target,
      ...(typeof e.sourceHandle === 'string' && e.sourceHandle ? { sourceHandle: e.sourceHandle } : {}),
    })),
  };
}

export function edgeId(source: string, sourceHandle: string | null | undefined, target: string): string {
  return `e:${source}${sourceHandle ? `:${sourceHandle}` : ''}->${target}`;
}
