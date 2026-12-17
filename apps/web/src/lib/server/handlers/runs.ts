import { z } from 'zod';
import { RUN_STATUSES, RunStartSchema, WorkflowGraphSchema, type RunStatus } from '@nexora/contracts';
import { and, eq, sql, schema, type Db } from '@nexora/database';
import { cancelRun, getRunDetail, loadRunEvents, recoverFailedStep, resumeBudgetBlocked, startRun } from '@nexora/orchestration';
import type { RunCancelResponse, RunDetailDto, RunEventsPage, RunListItemDto, RunResumeResponse } from '../../api-types';
import { conflict, HttpError, notFound } from '../errors';
import { accepted, decodeOffset, encodeOffset, likeEscape, qBool, qCsv, qCursor, qDate, qLimit, qText, uuidParam, UUID } from '../http';
import { WorkflowRunBodySchema } from '../schemas';
import { liveConfigured } from '../env';
import { toArtifactSummary, toHandoff, toRun, toStep, toToolCall } from '../dto';
import { withApi } from '../with-api';
import { sanitizePayload } from '../sanitize';
import { toApprovalDtos } from './approvals';

const asDate = (v: unknown): Date => (v instanceof Date ? v : new Date(String(v)));
const asDateOrNull = (v: unknown): Date | null => (v === null || v === undefined ? null : asDate(v));

function rowToItem(r: Record<string, unknown>): RunListItemDto {
  return {
    id: r.id as string, name: r.name as string, status: r.status as RunStatus, workflowId: (r.workflow_id as string | null) ?? null, workflowName: (r.workflow_name as string | null) ?? null,
    simulated: Boolean(r.simulated), providerName: r.provider_name as string, trigger: r.trigger as string, createdAt: asDate(r.created_at).toISOString(),
    startedAt: asDateOrNull(r.started_at)?.toISOString() ?? null, finishedAt: asDateOrNull(r.finished_at)?.toISOString() ?? null,
    costMicro: Number(r.cost), stepCount: Number(r.steps), completedSteps: Number(r.done), pendingApprovals: Number(r.pending),
  };
}

const SELECT = sql`select r.id, r.name, r.status, r.workflow_id, w.name as workflow_name, r.simulated, r.provider_name, r.trigger, r.created_at, r.started_at, r.finished_at,
    coalesce(sum(s.cost_micro), 0)::bigint as cost, count(s.id)::int as steps, (count(s.id) filter (where s.status = 'completed'))::int as done,
    (select count(*)::int from approval_requests a where a.run_id = r.id and a.status = 'pending') as pending
  from workflow_runs r left join run_steps s on s.run_id = r.id left join workflows w on w.id = r.workflow_id`;

export async function toRunListItem(db: Db, runId: string): Promise<RunListItemDto> {
  const res = await db.execute(sql`${SELECT} where r.id = ${runId} group by r.id, w.name`);
  const row = res.rows[0] as Record<string, unknown> | undefined;
  if (!row) throw notFound('run');
  return rowToItem(row);
}

const ListQuery = z.object({
  status: qCsv.refine((v) => !v || v.every((s) => (RUN_STATUSES as readonly string[]).includes(s)), 'unknown status'),
  workflowId: UUID.optional(), q: qText, trigger: z.string().max(40).optional(), simulated: qBool, since: qDate, until: qDate, limit: qLimit(50, 200), cursor: qCursor,
});

/** GET /api/runs?status=a,b&workflowId=&q=&trigger=&simulated=&since=&until=&cursor=&limit= (newest first) */
export const listRuns = withApi<undefined, z.infer<typeof ListQuery>>(async ({ db, query, workspace }) => {
  const ws = await workspace();
  const c = [sql`r.workspace_id = ${ws.id}`];
  if (query.status?.length) c.push(sql`r.status in (${sql.join(query.status.map((s) => sql`${s}`), sql`, `)})`);
  if (query.workflowId) c.push(sql`r.workflow_id = ${query.workflowId}`);
  if (query.q) c.push(sql`r.name ilike ${`%${likeEscape(query.q)}%`}`);
  if (query.trigger) c.push(sql`r.trigger = ${query.trigger}`);
  if (query.simulated !== undefined) c.push(sql`r.simulated = ${query.simulated}`);
  if (query.since) c.push(sql`r.created_at >= ${query.since.toISOString()}::timestamptz`);
  if (query.until) c.push(sql`r.created_at < ${query.until.toISOString()}::timestamptz`);
  const where = sql.join(c, sql` and `);
  const off = decodeOffset(query.cursor);
  const res = await db.execute(sql`${SELECT} where ${where} group by r.id, w.name order by r.created_at desc, r.id desc limit ${query.limit + 1} offset ${off}`);
  const tot = await db.execute(sql`select count(*)::int as n from workflow_runs r where ${where}`);
  const rows = res.rows as Array<Record<string, unknown>>;
  return { items: rows.slice(0, query.limit).map(rowToItem), nextCursor: rows.length > query.limit ? encodeOffset(off + query.limit) : null, total: Number((tot.rows[0] as { n: number }).n) };
}, { query: ListQuery });

/** Shared by POST /api/runs and POST /api/workflows/:id/run. Preflight refusal => PreflightFailedError => 422 + report. */
export async function startWorkflowRun(db: Db, wsId: string, workflowId: string, b: z.infer<typeof WorkflowRunBodySchema>): Promise<RunListItemDto> {
  const [wf] = await db.select({ archived: schema.workflows.archived }).from(schema.workflows).where(and(eq(schema.workflows.id, workflowId), eq(schema.workflows.workspaceId, wsId)));
  if (!wf) throw notFound('workflow');
  if (wf.archived) throw conflict('WORKFLOW_ARCHIVED', 'archived workflows cannot be run; duplicate it or un-archive it first');
  const run = await startRun(db, {
    workspaceId: wsId, workflowId, versionId: b.versionId, inputs: b.inputs, budgetLimitMicro: b.budgetLimitMicro, simulation: b.simulation, trigger: 'manual', openaiConfigured: liveConfigured(),
  });
  return toRunListItem(db, run.id);
}

/** POST /api/runs — start a run (the worker executes it; the request returns as soon as the run is enqueued) */
export const postRun = withApi<z.infer<typeof RunStartSchema>>(async ({ db, body, workspace }) => {
  const ws = await workspace();
  return accepted({ run: await startWorkflowRun(db, ws.id, body.workflowId, { versionId: body.versionId, inputs: body.inputs, budgetLimitMicro: body.budgetLimitMicro, simulation: body.simulation }) });
}, { body: RunStartSchema });

async function ownedRun(db: Db, wsId: string, id: string) {
  const [r] = await db.select().from(schema.workflowRuns).where(and(eq(schema.workflowRuns.id, id), eq(schema.workflowRuns.workspaceId, wsId)));
  if (!r) throw notFound('run');
  return r;
}

/** GET /api/runs/:id */
export const getRun = withApi(async ({ db, params, workspace }) => {
  const ws = await workspace(); const id = uuidParam(params);
  await ownedRun(db, ws.id, id);
  const d = (await getRunDetail(db, id))!;
  const approvals = await toApprovalDtos(db, d.approvals);
  const graph = WorkflowGraphSchema.safeParse(d.run.graphSnapshot);
  return {
    run: toRun(d.run), graph: graph.success ? graph.data : { nodes: [], edges: [] }, steps: d.steps.map(toStep), handoffs: d.handoffs.map(toHandoff),
    toolCalls: d.toolCalls.map(toToolCall), approvals, artifacts: d.artifacts.map(toArtifactSummary), budget: d.budget, costMicro: d.costMicro,
    ledgerSettledMicro: d.ledgerSettledMicro, simulated: d.simulated, eventCount: d.eventCount,
  } satisfies RunDetailDto;
});

const EventsQuery = z.object({ cursor: qCursor, afterSeq: z.coerce.number().int().min(0).optional(), limit: qLimit(500, 2000) });

/** GET /api/runs/:id/events?afterSeq=&limit= — per-run seq order; nextCursor is the last seq of the page (pass as ?cursor= or ?afterSeq=) */
export const runEvents = withApi<undefined, z.infer<typeof EventsQuery>>(async ({ db, params, query, workspace }) => {
  const ws = await workspace(); const id = uuidParam(params);
  await ownedRun(db, ws.id, id);
  let after = query.afterSeq ?? 0;
  if (query.cursor) { const n = Number(query.cursor); if (!Number.isInteger(n) || n < 0) throw new HttpError(400, 'INVALID_CURSOR', 'invalid cursor'); after = n; }
  const p = await loadRunEvents(db, id, { afterSeq: after, limit: query.limit });
  return { items: p.events.map((e) => ({ ...e, payload: sanitizePayload(e.payload) })), nextCursor: p.nextAfterSeq === null ? null : String(p.nextAfterSeq), hasMore: p.hasMore } satisfies RunEventsPage;
}, { query: EventsQuery });

const CancelBody = z.object({ reason: z.string().max(300).optional() });
const ResumeBody = z.object({ action: z.enum(['auto', 'retry', 'reassign']).default('auto'), stepId: UUID.optional(), agentId: UUID.optional() });

/** POST /api/runs/:id/(cancel|resume) */
export const runAction = withApi<Record<string, unknown>>(async ({ db, params, body, workspace, principal }) => {
  const ws = await workspace(); const id = uuidParam(params);
  const run = await ownedRun(db, ws.id, id);
  const by = principal?.label ?? 'operator';
  if (params.action === 'cancel') {
    const b = CancelBody.parse(body);
    const r = await cancelRun(db, id, b.reason?.trim() || 'cancelled by an operator', { by });
    return { run: { id, status: (r?.status ?? run.status) as RunStatus } } satisfies RunCancelResponse;
  }
  if (params.action === 'resume') {
    const b = ResumeBody.parse(body);
    const failed = await db.select({ id: schema.runSteps.id, label: schema.runSteps.label, nodeId: schema.runSteps.nodeId }).from(schema.runSteps)
      .where(and(eq(schema.runSteps.runId, id), eq(schema.runSteps.status, 'failed')));
    const blocked = await db.select({ id: schema.runSteps.id }).from(schema.runSteps).where(and(eq(schema.runSteps.runId, id), eq(schema.runSteps.status, 'budget_blocked')));
    if (b.action === 'auto' && (run.status === 'paused_budget' || blocked.length)) {
      const r = await resumeBudgetBlocked(db, id);
      return { action: 'budget_resumed', resumed: r.resumed, note: 'Blocked steps were re-queued. If the budget is still too small they will block again; raise the limit first via POST /api/budgets/increase-requests.' } satisfies RunResumeResponse;
    }
    const mode = b.action === 'reassign' ? 'reassign' : 'retry';
    let stepId = b.stepId;
    if (!stepId) {
      if (failed.length === 0) throw conflict('NOTHING_TO_RESUME', `run is ${run.status}; it has no budget-blocked or failed step to resume`);
      if (failed.length > 1) throw conflict('RECOVERY_REFUSED', 'several steps failed; specify stepId', { failedSteps: failed });
      stepId = failed[0]!.id;
    }
    const r = await recoverFailedStep(db, { runId: id, stepId, mode, agentId: b.agentId, by });
    return { action: 'step_recovered', stepId, mode, runStatus: r.runStatus } satisfies RunResumeResponse;
  }
  throw new HttpError(404, 'NOT_FOUND', `unknown run action "${params.action}"`);
}, { body: z.record(z.string(), z.unknown()), bodyOptional: true });
