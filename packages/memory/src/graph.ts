import { and, asc, eq, executionEvents as ee, memoryEntries as m, agents, tasks, inArray, sql, type DbOrTx } from '@nexora/database';

export type GraphNodeKind = 'agent' | 'memory' | 'task' | 'run';
export type GraphEdgeKind = 'authored_by' | 'derived_in_task' | 'derived_in_run' | 'read_by';
export interface GraphNode { id: string; kind: GraphNodeKind; label: string; meta?: Record<string, unknown> }
export interface GraphEdge { id: string; kind: GraphEdgeKind; source: string; target: string; weight?: number; lastTs?: string }

/**
 * Operator-level view (it exposes titles of every non-deleted entry, whatever its visibility; do not expose to agents).
 * Nodes are `<kind>:<uuid>`. read_by edges are aggregated from MEMORY_READ events (weight = number of reads);
 * they reflect the event log only, so reads that were never logged cannot appear.
 */
export async function knowledgeGraph(db: DbOrTx, workspaceId: string): Promise<{ nodes: GraphNode[]; edges: GraphEdge[] }> {
  const entries = await db.select().from(m).where(and(eq(m.workspaceId, workspaceId), eq(m.deleted, false))).orderBy(asc(m.createdAt), asc(m.id));
  const live = new Set(entries.map((e) => e.id));
  const reads = await db.select({ agentId: ee.agentId, payload: ee.payload, ts: ee.ts }).from(ee)
    .where(and(eq(ee.workspaceId, workspaceId), eq(ee.type, 'MEMORY_READ'), sql`${ee.agentId} is not null`)).orderBy(asc(ee.globalSeq)).limit(20000);

  const nodes = new Map<string, GraphNode>(); const edges: GraphEdge[] = [];
  const agentRows = await db.select({ id: agents.id, name: agents.name, role: agents.role, status: agents.status }).from(agents)
    .where(and(eq(agents.workspaceId, workspaceId), sql`${agents.status} <> 'archived'`)).orderBy(asc(agents.name));
  for (const a of agentRows) nodes.set(`agent:${a.id}`, { id: `agent:${a.id}`, kind: 'agent', label: a.name, meta: { role: a.role, status: a.status } });

  const taskIds = new Set<string>();
  for (const e of entries) {
    nodes.set(`memory:${e.id}`, { id: `memory:${e.id}`, kind: 'memory', label: e.title, meta: { visibility: e.visibility, version: e.version, tags: e.tags } });
    if (e.authorAgentId) {
      if (!nodes.has(`agent:${e.authorAgentId}`)) nodes.set(`agent:${e.authorAgentId}`, { id: `agent:${e.authorAgentId}`, kind: 'agent', label: e.authorLabel });
      edges.push({ id: `authored_by:${e.id}`, kind: 'authored_by', source: `memory:${e.id}`, target: `agent:${e.authorAgentId}` });
    }
    if (e.taskId) { taskIds.add(e.taskId); edges.push({ id: `derived_in_task:${e.id}`, kind: 'derived_in_task', source: `memory:${e.id}`, target: `task:${e.taskId}` }); }
    if (e.runId) {
      if (!nodes.has(`run:${e.runId}`)) nodes.set(`run:${e.runId}`, { id: `run:${e.runId}`, kind: 'run', label: `run ${e.runId.slice(0, 8)}` });
      edges.push({ id: `derived_in_run:${e.id}`, kind: 'derived_in_run', source: `memory:${e.id}`, target: `run:${e.runId}` });
    }
  }
  if (taskIds.size) {
    const rows = await db.select({ id: tasks.id, title: tasks.title, status: tasks.status }).from(tasks)
      .where(and(eq(tasks.workspaceId, workspaceId), inArray(tasks.id, [...taskIds])));
    for (const t of rows) nodes.set(`task:${t.id}`, { id: `task:${t.id}`, kind: 'task', label: t.title, meta: { status: t.status } });
  }
  // drop edges to tasks that no longer exist in this workspace
  const validEdges = edges.filter((e) => e.kind !== 'derived_in_task' || nodes.has(e.target));

  const agg = new Map<string, GraphEdge>();
  for (const r of reads) {
    const p = r.payload as { memoryId?: unknown; memoryIds?: unknown };
    const ids = [...(typeof p.memoryId === 'string' ? [p.memoryId] : []), ...(Array.isArray(p.memoryIds) ? p.memoryIds.filter((x): x is string => typeof x === 'string') : [])];
    for (const id of new Set(ids)) {
      if (!live.has(id) || !r.agentId) continue;
      if (!nodes.has(`agent:${r.agentId}`)) nodes.set(`agent:${r.agentId}`, { id: `agent:${r.agentId}`, kind: 'agent', label: r.agentId.slice(0, 8) });
      const key = `read_by:${id}:${r.agentId}`; const cur = agg.get(key);
      const ts = r.ts.toISOString();
      if (cur) { cur.weight = (cur.weight ?? 0) + 1; cur.lastTs = ts; } else agg.set(key, { id: key, kind: 'read_by', source: `memory:${id}`, target: `agent:${r.agentId}`, weight: 1, lastTs: ts });
    }
  }
  return { nodes: [...nodes.values()], edges: [...validEdges, ...agg.values()] };
}
