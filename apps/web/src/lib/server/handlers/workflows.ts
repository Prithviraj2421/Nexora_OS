import { z } from 'zod';
import { WorkflowGraphSchema, type RunStatus } from '@nexora/contracts';
import { and, desc, eq, schema, sql, type Db } from '@nexora/database';
import {
  archiveWorkflow, createWorkflow, duplicateWorkflow, exportWorkflow, generateWorkflowDraft, getWorkflow, getWorkflowVersion, importWorkflow, listWorkflows,
  preflight, updateWorkflow, type WorkflowWithVersion,
} from '@nexora/orchestration';
import type { WorkflowDetailDto, WorkflowDraftResponse, WorkflowDto, WorkflowSaveResponse, WorkflowVersionDto } from '../../api-types';
import { liveConfigured } from '../env';
import { HttpError, notFound } from '../errors';
import { accepted, created, paginateArray, qBool, qCursor, qLimit, uuidParam } from '../http';
import { PreflightBodySchema, WorkflowCreateSchema, WorkflowRunBodySchema, WorkflowUpdateSchema } from '../schemas';
import { withApi } from '../with-api';
import { startWorkflowRun } from './runs';

type WfRow = typeof schema.workflows.$inferSelect;
const baseDto = (w: WfRow): WorkflowDetailDto['workflow'] => ({
  id: w.id, name: w.name, description: w.description, currentVersion: w.currentVersion, archived: w.archived, budgetLimitMicro: w.budgetLimitMicro, scenarioKey: w.scenarioKey,
  createdAt: w.createdAt.toISOString(), updatedAt: w.updatedAt.toISOString(),
});
const nodeCountOf = (graph: unknown): number => { const n = (graph as { nodes?: unknown[] } | null)?.nodes; return Array.isArray(n) ? n.length : 0; };
const versionDto = (v: { id: string; version: number; note: string; createdAt: Date; graph?: unknown }): WorkflowVersionDto => ({ id: v.id, version: v.version, note: v.note, createdAt: v.createdAt.toISOString(), nodeCount: nodeCountOf(v.graph) });
const saveDto = (r: WorkflowWithVersion): WorkflowSaveResponse => ({ workflow: baseDto(r.workflow), version: versionDto(r.version), graph: WorkflowGraphSchema.parse(r.version.graph), issues: r.issues });

async function ownedWorkflow(db: Db, wsId: string, id: string): Promise<WfRow> {
  const [w] = await db.select().from(schema.workflows).where(and(eq(schema.workflows.id, id), eq(schema.workflows.workspaceId, wsId)));
  if (!w) throw notFound('workflow');
  return w;
}

const ListQuery = z.object({ includeArchived: qBool, limit: qLimit(100, 500), cursor: qCursor });

/** GET /api/workflows */
export const listWorkflowsRoute = withApi<undefined, z.infer<typeof ListQuery>>(async ({ db, query, workspace }) => {
  const ws = await workspace();
  const all = await listWorkflows(db, ws.id, { includeArchived: query.includeArchived });
  const page = paginateArray(all, query.limit, query.cursor);
  const ids = page.items.map((w) => w.id);
  const last = ids.length ? await db.execute(sql`select distinct on (workflow_id) workflow_id, id, status, created_at from workflow_runs
    where workflow_id in (${sql.join(ids.map((i) => sql`${i}::uuid`), sql`, `)}) order by workflow_id, created_at desc`) : { rows: [] };
  const items: WorkflowDto[] = page.items.map((w) => {
    const r = (last.rows as Array<Record<string, unknown>>).find((x) => x.workflow_id === w.id);
    return { ...baseDto(w), nodeCount: w.nodeCount, versionCount: w.versionCount, lastRun: r ? { id: r.id as string, status: r.status as RunStatus, createdAt: new Date(String(r.created_at)).toISOString() } : null };
  });
  return { ...page, items };
}, { query: ListQuery });

/** POST /api/workflows { name, description?, graph, budgetLimitMicro?, note? } — invalid graph => 422 WORKFLOW_INVALID with structured issues */
export const postWorkflow = withApi<z.infer<typeof WorkflowCreateSchema>>(async ({ db, body, workspace }) => {
  const ws = await workspace();
  return created(saveDto(await createWorkflow(db, { workspaceId: ws.id, name: body.name, description: body.description, graph: body.graph, budgetLimitMicro: body.budgetLimitMicro, note: body.note })));
}, { body: WorkflowCreateSchema, maxBodyBytes: 2_000_000 });

/** GET /api/workflows/:id (current graph + version list) */
export const getWorkflowRoute = withApi(async ({ db, params, workspace }) => {
  const ws = await workspace(); const id = uuidParam(params);
  await ownedWorkflow(db, ws.id, id);
  const d = (await getWorkflow(db, id))!;
  const vs = await db.select({ id: schema.workflowVersions.id, graph: schema.workflowVersions.graph }).from(schema.workflowVersions).where(eq(schema.workflowVersions.workflowId, id));
  return { workflow: baseDto(d.workflow), graph: d.graph, versions: d.versions.map((v) => versionDto({ ...v, graph: vs.find((x) => x.id === v.id)?.graph })) } satisfies WorkflowDetailDto;
});

/** PUT /api/workflows/:id — metadata edits update the row; a graph edit creates a NEW immutable version */
export const putWorkflow = withApi<z.infer<typeof WorkflowUpdateSchema>>(async ({ db, params, body, workspace }) => {
  const ws = await workspace(); const id = uuidParam(params);
  await ownedWorkflow(db, ws.id, id);
  return saveDto(await updateWorkflow(db, id, body));
}, { body: WorkflowUpdateSchema, maxBodyBytes: 2_000_000 });

/** DELETE /api/workflows/:id — archives (never hard-deletes: runs and schedules reference it) */
export const deleteWorkflow = withApi(async ({ db, params, workspace }) => {
  const ws = await workspace(); const id = uuidParam(params);
  await ownedWorkflow(db, ws.id, id);
  return { workflow: baseDto(await archiveWorkflow(db, id, true)), archived: true };
});

/** GET /api/workflows/:id/export — attachment, nexora.workflow format v1 */
export const exportWorkflowRoute = withApi(async ({ db, params, workspace }) => {
  const ws = await workspace(); const id = uuidParam(params);
  const w = await ownedWorkflow(db, ws.id, id);
  const doc = await exportWorkflow(db, id);
  const file = `${w.name.replace(/[^\w.-]+/g, '_').slice(0, 60) || 'workflow'}.nexora-workflow.json`;
  return new Response(JSON.stringify(doc, null, 2), { status: 200, headers: { 'content-type': 'application/json; charset=utf-8', 'content-disposition': `attachment; filename="${file}"` } });
});

/** POST /api/workflows/import { json: object|string, name? } */
export const importWorkflowRoute = withApi<{ json: unknown; name?: string }>(async ({ db, body, workspace }) => {
  const ws = await workspace();
  return created(saveDto(await importWorkflow(db, { workspaceId: ws.id, json: body.json, name: body.name })));
}, { body: z.object({ json: z.unknown().refine((v) => v !== undefined, 'json is required'), name: z.string().min(1).max(120).optional() }), maxBodyBytes: 2_000_000 });

/** POST /api/workflows/generate { objective } — deterministic draft; NEVER saved or run automatically */
export const generateWorkflow = withApi<{ objective: string }>(async ({ db, body, workspace }) => {
  const ws = await workspace();
  const d = await generateWorkflowDraft(db, { workspaceId: ws.id, objective: body.objective });
  return { graph: d.graph, rationale: d.rationale, issues: d.issues, stages: d.stages, saved: false } satisfies WorkflowDraftResponse;
}, { body: z.object({ objective: z.string().min(3).max(2000) }) });

const VersionsQuery = z.object({ version: z.coerce.number().int().min(1).optional() });

/** GET /api/workflows/:id/versions[?version=N] — list, or one version's graph */
export const getVersions = withApi<undefined, z.infer<typeof VersionsQuery>>(async ({ db, params, query, workspace }) => {
  const ws = await workspace(); const id = uuidParam(params);
  await ownedWorkflow(db, ws.id, id);
  if (query.version !== undefined) {
    const v = await getWorkflowVersion(db, id, query.version);
    if (!v) throw notFound('workflow version');
    return { ...versionDto(v), graph: v.graph };
  }
  const rows = await db.select().from(schema.workflowVersions).where(eq(schema.workflowVersions.workflowId, id)).orderBy(desc(schema.workflowVersions.version));
  const items = rows.map(versionDto);
  return { items, nextCursor: null, total: items.length };
}, { query: VersionsQuery });

const ActionBody = z.record(z.string(), z.unknown());

/** POST /api/workflows/:id/(duplicate|preflight|run) */
export const workflowAction = withApi<Record<string, unknown>>(async ({ db, params, body, workspace }) => {
  const ws = await workspace(); const id = uuidParam(params);
  await ownedWorkflow(db, ws.id, id);
  switch (params.action) {
    case 'duplicate': {
      const b = z.object({ name: z.string().min(1).max(120).optional() }).parse(body);
      return created(saveDto(await duplicateWorkflow(db, id, { name: b.name })));
    }
    case 'preflight': {
      const b = PreflightBodySchema.parse(body);
      return preflight(db, { workspaceId: ws.id, workflowId: id, versionId: b.versionId, inputs: b.inputs, budgetLimitMicro: b.budgetLimitMicro, openaiConfigured: liveConfigured() });
    }
    case 'run': return accepted({ run: await startWorkflowRun(db, ws.id, id, WorkflowRunBodySchema.parse(body)) });
    default: throw new HttpError(404, 'NOT_FOUND', `unknown workflow action "${params.action}"`);
  }
}, { body: ActionBody, bodyOptional: true, maxBodyBytes: 2_000_000 });


/** POST /api/workflows/:id/versions { graph, note? } — saves a new immutable version (same as PUT with a graph) */
export const postVersion = withApi<z.infer<typeof WorkflowUpdateSchema>>(async ({ db, params, body, workspace }) => {
  const ws = await workspace(); const id = uuidParam(params);
  await ownedWorkflow(db, ws.id, id);
  if (body.graph === undefined) throw new HttpError(400, 'VALIDATION_ERROR', 'graph is required to create a version');
  return created(saveDto(await updateWorkflow(db, id, { graph: body.graph, note: body.note })));
}, { body: WorkflowUpdateSchema, maxBodyBytes: 2_000_000 });
