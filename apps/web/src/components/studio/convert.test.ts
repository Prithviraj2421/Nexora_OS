import { describe, expect, it } from 'vitest';
import { WorkflowGraphSchema, validateGraph } from '@nexora/contracts';
import { LAB_GRAPH } from '../../app/lab/synthetic';
import { graphToFlow, flowToGraph } from './convert';
import { computeIssues, schemaIssues } from './issues';
import { defaultNode, nextNodeId, NODE_META, NODE_ORDER } from './nodeMeta';

describe('graph <-> flow conversion', () => {
  it('the lab graph is a valid contract graph (fixture sanity)', () => {
    expect(WorkflowGraphSchema.safeParse(LAB_GRAPH).success).toBe(true);
    expect(validateGraph(LAB_GRAPH).filter((i) => i.severity === 'error')).toEqual([]);
  });

  it('round-trips losslessly (graph -> flow -> graph)', () => {
    const { nodes, edges } = graphToFlow(LAB_GRAPH);
    expect(flowToGraph(nodes, edges)).toEqual(LAB_GRAPH);
  });

  it('maps node types/ids/handles to React Flow and keeps data in config', () => {
    const { nodes, edges } = graphToFlow(LAB_GRAPH);
    expect(nodes).toHaveLength(LAB_GRAPH.nodes.length);
    expect(nodes.find((n) => n.id === 'n_check')!.type).toBe('conditional');
    expect(nodes.find((n) => n.id === 'n_plan')!.data.config).toBe(LAB_GRAPH.nodes.find((n) => n.id === 'n_plan')!.data);
    expect(edges.find((e) => e.id === 'e9')!.sourceHandle).toBe('true');
    expect(edges.find((e) => e.id === 'e1')!.sourceHandle).toBeUndefined();
  });

  it('normalises null source handles to omitted and preserves moved positions', () => {
    const { nodes, edges } = graphToFlow(LAB_GRAPH);
    const moved = nodes.map((n) => (n.id === 'n_plan' ? { ...n, position: { x: 12.5, y: -4 } } : n));
    const g = flowToGraph(moved, edges.map((e) => ({ ...e, sourceHandle: e.sourceHandle ?? null })));
    expect(g.nodes.find((n) => n.id === 'n_plan')!.position).toEqual({ x: 12.5, y: -4 });
    expect('sourceHandle' in g.edges.find((e) => e.id === 'e1')!).toBe(false);
    expect(g.edges.find((e) => e.id === 'e10')!.sourceHandle).toBe('false');
    expect(WorkflowGraphSchema.safeParse(g).success).toBe(true);
  });
});

describe('node defaults', () => {
  const agents = [{ id: 'aaaaaaaa-0000-4000-8000-000000000001', name: 'A', accent: '#fff', status: 'active', capabilityTags: [] }];
  const tools = [{ name: 'calculate' }, { name: 'publish_report', requiresApproval: true }];
  it('every node type has a schema-valid default (given agents + tools)', () => {
    const nodes = NODE_ORDER.map((t, i) => defaultNode(t, `${t}_1`, { x: i * 10, y: 0 }, { agents, tools }));
    for (const n of nodes) expect(NODE_META[n.type].mono.length).toBeGreaterThan(0);
    const r = WorkflowGraphSchema.safeParse({ nodes, edges: [] });
    // conditional default references the run input variable "input"; only that kind of semantic problem is allowed
    expect(r.success).toBe(true);
  });
  it('gated tool is preselected for approval nodes', () => {
    const n = defaultNode('approval', 'approval_1', { x: 0, y: 0 }, { agents, tools });
    expect(n.type === 'approval' && n.data.proposedTool).toBe('publish_report');
  });
  it('nextNodeId avoids collisions', () => { expect(nextNodeId('end', ['end_1', 'end_2', 'x'])).toBe('end_3'); });
});

describe('live issues', () => {
  it('reports structural problems from the shared validateGraph and field problems from the schema', () => {
    const g = structuredClone(LAB_GRAPH);
    g.edges = g.edges.filter((e) => e.id !== 'e10'); // conditional loses its false branch
    const t = g.nodes.find((n) => n.id === 'n_publish')!; if (t.type === 'tool_action') t.data.toolName = '';
    const issues = computeIssues(g, [], [{ name: 'publish_report' }]);
    expect(issues.some((i) => i.code === 'CONDITIONAL_BRANCHES' && i.nodeId === 'n_check')).toBe(true);
    expect(issues.some((i) => i.code === 'UNKNOWN_TOOL' && i.nodeId === 'n_publish')).toBe(true);
    expect(issues.find((i) => i.code === 'UNREACHABLE' && i.nodeId === 'n_reject')).toBeTruthy();
  });
  it('flags an empty condition reference through the schema', () => {
    const g = structuredClone(LAB_GRAPH); const c = g.nodes.find((n) => n.id === 'n_check')!; if (c.type === 'conditional') c.data.condition.ref = '';
    expect(schemaIssues(g).some((i) => i.nodeId === 'n_check')).toBe(true);
  });
  it('errors sort before warnings and external issues are merged without duplicates', () => {
    const ext = [{ severity: 'warning' as const, code: 'X', message: 'ext', nodeId: 'n_plan' }];
    const issues = computeIssues(LAB_GRAPH, [], [], [...ext, ...ext]);
    expect(issues.filter((i) => i.code === 'X')).toHaveLength(1);
    const firstWarn = issues.findIndex((i) => i.severity === 'warning');
    if (firstWarn >= 0) expect(issues.slice(firstWarn).every((i) => i.severity === 'warning')).toBe(true);
  });
});
