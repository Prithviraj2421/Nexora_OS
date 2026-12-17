import { and, asc, desc, eq, sql, schema, type DbOrTx, type Workflow } from '@nexora/database';
import { WorkflowGraphSchema, validateGraph, type GraphIssue, type WorkflowGraph } from '@nexora/contracts';
import { TOOL_REGISTRY } from '@nexora/agents';
import { OrchestrationError, WorkflowValidationError } from './errors';

export const WORKFLOW_EXPORT_FORMAT = 'nexora.workflow';
export const WORKFLOW_EXPORT_VERSION = 1;

type AgentLite = { status: 'active' | 'disabled' | 'archived'; name: string };

async function agentMap(db: DbOrTx, workspaceId: string): Promise<Map<string, AgentLite>> {
  const rows = await db.select({ id: schema.agents.id, name: schema.agents.name, status: schema.agents.status }).from(schema.agents).where(eq(schema.agents.workspaceId, workspaceId));
  return new Map(rows.map((a) => [a.id, { name: a.name, status: a.status as AgentLite['status'] }]));
}

export interface ValidatedGraph { graph: WorkflowGraph; issues: GraphIssue[] }

/**
 * Server-side authoritative validation: schema parse (applies defaults) + structural validateGraph with agent/tool context.
 * Inactive agents are a RUN-time concern (preflight blocks the run) so they are downgraded to warnings here: a draft that
 * references a disabled agent can still be saved. Everything else that is an error rejects the graph with structured issues.
 */
export async function validateWorkflowGraph(db: DbOrTx, workspaceId: string, raw: unknown): Promise<ValidatedGraph> {
  const parsed = WorkflowGraphSchema.safeParse(raw);
  if (!parsed.success) {
    const issues: GraphIssue[] = parsed.error.issues.slice(0, 20).map((i) => ({ severity: 'error' as const, code: 'SCHEMA', message: `${i.path.map(String).join('.') || '(root)'}: ${i.message}` }));
    throw new WorkflowValidationError(issues, 'workflow graph does not match the schema');
  }
  const issues = validateGraph(parsed.data, { agents: await agentMap(db, workspaceId), knownTools: new Set(TOOL_REGISTRY.keys()) })
    .map((i) => (i.code === 'AGENT_INACTIVE' ? { ...i, severity: 'warning' as const } : i));
  if (issues.some((i) => i.severity === 'error')) throw new WorkflowValidationError(issues);
  return { graph: parsed.data, issues };
}

export interface CreateWorkflowInput { workspaceId: string; name: string; description?: string; graph: unknown; budgetLimitMicro?: number | null; note?: string; scenarioKey?: string | null }
export interface WorkflowWithVersion { workflow: Workflow; version: typeof schema.workflowVersions.$inferSelect; issues: GraphIssue[] }

const checkName = (name: string) => { if (!name?.trim() || name.length > 120) throw new OrchestrationError('INVALID_INPUT', 'workflow name must be 1..120 characters'); };
const checkBudget = (b: number | null | undefined) => { if (b !== null && b !== undefined && (!Number.isSafeInteger(b) || b < 0)) throw new OrchestrationError('INVALID_INPUT', 'budgetLimitMicro must be a non-negative integer (µUSD)'); };

export async function createWorkflow(db: DbOrTx, i: CreateWorkflowInput): Promise<WorkflowWithVersion> {
  checkName(i.name); checkBudget(i.budgetLimitMicro);
  const { graph, issues } = await validateWorkflowGraph(db, i.workspaceId, i.graph);
  return db.transaction(async (tx) => {
    const [wf] = await tx.insert(schema.workflows).values({
      workspaceId: i.workspaceId, name: i.name.trim(), description: i.description ?? '', currentVersion: 1,
      budgetLimitMicro: i.budgetLimitMicro ?? null, scenarioKey: i.scenarioKey ?? null,
    }).returning();
    const [v] = await tx.insert(schema.workflowVersions).values({ workflowId: wf!.id, version: 1, graph, note: i.note ?? 'initial version' }).returning();
    return { workflow: wf!, version: v!, issues };
  });
}

export interface UpdateWorkflowInput { name?: string; description?: string; graph?: unknown; budgetLimitMicro?: number | null; note?: string }

/** Metadata edits update the row; a graph edit appends a NEW immutable workflow_versions row and bumps current_version. */
export async function updateWorkflow(db: DbOrTx, workflowId: string, p: UpdateWorkflowInput): Promise<WorkflowWithVersion> {
  if (p.name !== undefined) checkName(p.name);
  if (p.budgetLimitMicro !== undefined) checkBudget(p.budgetLimitMicro);
  const [probe] = await db.select().from(schema.workflows).where(eq(schema.workflows.id, workflowId));
  if (!probe) throw new OrchestrationError('NOT_FOUND', `workflow ${workflowId} not found`);
  const validated = p.graph !== undefined ? await validateWorkflowGraph(db, probe.workspaceId, p.graph) : null;
  return db.transaction(async (tx) => {
    const [cur] = await tx.select().from(schema.workflows).where(eq(schema.workflows.id, workflowId)).for('update');
    if (!cur) throw new OrchestrationError('NOT_FOUND', `workflow ${workflowId} not found`);
    let version = cur.currentVersion;
    if (validated) {
      const [latest] = await tx.select({ v: sql<number>`coalesce(max(${schema.workflowVersions.version}), 0)::int` }).from(schema.workflowVersions).where(eq(schema.workflowVersions.workflowId, workflowId));
      version = Math.max(cur.currentVersion, latest?.v ?? 0) + 1;
      await tx.insert(schema.workflowVersions).values({ workflowId, version, graph: validated.graph, note: p.note ?? `version ${version}` });
    }
    const [wf] = await tx.update(schema.workflows).set({
      ...(p.name !== undefined ? { name: p.name.trim() } : {}), ...(p.description !== undefined ? { description: p.description } : {}),
      ...(p.budgetLimitMicro !== undefined ? { budgetLimitMicro: p.budgetLimitMicro } : {}),
      currentVersion: version, updatedAt: new Date(),
    }).where(eq(schema.workflows.id, workflowId)).returning();
    const [v] = await tx.select().from(schema.workflowVersions).where(and(eq(schema.workflowVersions.workflowId, workflowId), eq(schema.workflowVersions.version, version)));
    return { workflow: wf!, version: v!, issues: validated?.issues ?? [] };
  });
}

export interface WorkflowDetail { workflow: Workflow; graph: WorkflowGraph; versions: Array<{ id: string; version: number; note: string; createdAt: Date }> }

export async function getWorkflow(db: DbOrTx, workflowId: string): Promise<WorkflowDetail | null> {
  const [wf] = await db.select().from(schema.workflows).where(eq(schema.workflows.id, workflowId));
  if (!wf) return null;
  const versions = await db.select().from(schema.workflowVersions).where(eq(schema.workflowVersions.workflowId, workflowId)).orderBy(desc(schema.workflowVersions.version));
  const cur = versions.find((v) => v.version === wf.currentVersion) ?? versions[0];
  if (!cur) throw new OrchestrationError('INVALID_STATE', `workflow ${workflowId} has no versions`);
  return { workflow: wf, graph: WorkflowGraphSchema.parse(cur.graph), versions: versions.map((v) => ({ id: v.id, version: v.version, note: v.note, createdAt: v.createdAt })) };
}

export async function getWorkflowVersion(db: DbOrTx, workflowId: string, version: number) {
  const [v] = await db.select().from(schema.workflowVersions).where(and(eq(schema.workflowVersions.workflowId, workflowId), eq(schema.workflowVersions.version, version)));
  return v ? { ...v, graph: WorkflowGraphSchema.parse(v.graph) } : null;
}

export interface WorkflowListItem extends Workflow { nodeCount: number; versionCount: number }
export async function listWorkflows(db: DbOrTx, workspaceId: string, opts: { includeArchived?: boolean } = {}): Promise<WorkflowListItem[]> {
  const rows = await db.select().from(schema.workflows)
    .where(and(eq(schema.workflows.workspaceId, workspaceId), ...(opts.includeArchived ? [] : [eq(schema.workflows.archived, false)]))).orderBy(asc(schema.workflows.name), asc(schema.workflows.id));
  const out: WorkflowListItem[] = [];
  for (const w of rows) {
    const vs = await db.select({ version: schema.workflowVersions.version, graph: schema.workflowVersions.graph }).from(schema.workflowVersions).where(eq(schema.workflowVersions.workflowId, w.id));
    const cur = vs.find((v) => v.version === w.currentVersion);
    const nodes = (cur?.graph as { nodes?: unknown[] } | undefined)?.nodes;
    out.push({ ...w, nodeCount: Array.isArray(nodes) ? nodes.length : 0, versionCount: vs.length });
  }
  return out;
}

export async function duplicateWorkflow(db: DbOrTx, workflowId: string, opts: { name?: string } = {}): Promise<WorkflowWithVersion> {
  const src = await getWorkflow(db, workflowId);
  if (!src) throw new OrchestrationError('NOT_FOUND', `workflow ${workflowId} not found`);
  return createWorkflow(db, {
    workspaceId: src.workflow.workspaceId, name: opts.name ?? `${src.workflow.name} (copy)`.slice(0, 120), description: src.workflow.description,
    graph: src.graph, budgetLimitMicro: src.workflow.budgetLimitMicro, note: `duplicated from ${src.workflow.name} v${src.workflow.currentVersion}`,
  });
}

export async function archiveWorkflow(db: DbOrTx, workflowId: string, archived = true): Promise<Workflow> {
  const [wf] = await db.update(schema.workflows).set({ archived, updatedAt: new Date() }).where(eq(schema.workflows.id, workflowId)).returning();
  if (!wf) throw new OrchestrationError('NOT_FOUND', `workflow ${workflowId} not found`);
  return wf;
}

/* ------------------------------------------------------------------ import / export */
export interface WorkflowExport {
  format: typeof WORKFLOW_EXPORT_FORMAT; formatVersion: number; exportedAt: string;
  name: string; description: string; budgetLimitMicro: number | null; graph: WorkflowGraph;
  /** id -> name/role of every agent referenced, so an import into another workspace can re-bind agents by name */
  agents: Array<{ id: string; name: string; role: string }>;
}

function referencedAgentIds(g: WorkflowGraph): string[] {
  const ids = new Set<string>();
  for (const n of g.nodes) {
    if (n.type === 'agent_task' && n.data.agentId) ids.add(n.data.agentId);
    if ((n.type === 'tool_action' || n.type === 'memory_action')) ids.add(n.data.agentId);
    if (n.type === 'approval' && n.data.requestingAgentId) ids.add(n.data.requestingAgentId);
  }
  return [...ids];
}

export async function exportWorkflow(db: DbOrTx, workflowId: string): Promise<WorkflowExport> {
  const d = await getWorkflow(db, workflowId);
  if (!d) throw new OrchestrationError('NOT_FOUND', `workflow ${workflowId} not found`);
  const ids = referencedAgentIds(d.graph);
  const ags = (await db.select({ id: schema.agents.id, name: schema.agents.name, role: schema.agents.role }).from(schema.agents).where(eq(schema.agents.workspaceId, d.workflow.workspaceId))).filter((a) => ids.includes(a.id));
  return {
    format: WORKFLOW_EXPORT_FORMAT, formatVersion: WORKFLOW_EXPORT_VERSION, exportedAt: new Date().toISOString(),
    name: d.workflow.name, description: d.workflow.description, budgetLimitMicro: d.workflow.budgetLimitMicro, graph: d.graph, agents: ags,
  };
}

/** Validates the envelope + graph; re-binds unknown agent ids to same-named active agents of the target workspace. */
export async function importWorkflow(db: DbOrTx, input: { workspaceId: string; json: string | unknown; name?: string }): Promise<WorkflowWithVersion> {
  let doc: unknown = input.json;
  if (typeof doc === 'string') { try { doc = JSON.parse(doc); } catch { throw new OrchestrationError('IMPORT_INVALID', 'import file is not valid JSON'); } }
  if (!doc || typeof doc !== 'object') throw new OrchestrationError('IMPORT_INVALID', 'import file must be a JSON object');
  const d = doc as Partial<WorkflowExport>;
  if (d.format !== WORKFLOW_EXPORT_FORMAT) throw new OrchestrationError('IMPORT_INVALID', `unsupported format tag "${String(d.format)}" (expected "${WORKFLOW_EXPORT_FORMAT}")`);
  if (typeof d.formatVersion !== 'number' || d.formatVersion > WORKFLOW_EXPORT_VERSION) throw new OrchestrationError('IMPORT_INVALID', `unsupported format version ${String(d.formatVersion)}`);
  if (typeof d.name !== 'string') throw new OrchestrationError('IMPORT_INVALID', 'import file has no name');

  const have = await agentMap(db, input.workspaceId);
  const byName = new Map<string, string>(); for (const [id, a] of have) if (a.status === 'active') byName.set(a.name, id);
  const remap = new Map<string, string>();
  for (const a of Array.isArray(d.agents) ? d.agents : []) if (a && typeof a.id === 'string' && !have.has(a.id) && byName.has(a.name)) remap.set(a.id, byName.get(a.name)!);
  const text = JSON.stringify(d.graph ?? null).replace(/"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"/gi, (m) => { const id = m.slice(1, -1); return JSON.stringify(remap.get(id) ?? id); });
  let graph: unknown; try { graph = JSON.parse(text); } catch { throw new OrchestrationError('IMPORT_INVALID', 'import graph is malformed'); }
  return createWorkflow(db, {
    workspaceId: input.workspaceId, name: input.name ?? d.name, description: typeof d.description === 'string' ? d.description : '',
    graph, budgetLimitMicro: typeof d.budgetLimitMicro === 'number' ? d.budgetLimitMicro : null, note: 'imported',
  });
}
