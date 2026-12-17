import { z } from 'zod';
import { Priority, TASK_TRANSITIONS, TaskStatus, canTransitionTask, type TaskStatus as TaskStatusT } from '@nexora/contracts';
import { and, desc, eq, inArray, or, sql, schema, type DbOrTx, type Db } from '@nexora/database';
import { routeTask, type RoutingDecision } from '@nexora/agents';
import { cancelRun, moveTask, runTask } from '@nexora/orchestration';
import type { RunListItemDto, TaskDetailDto, TaskDto, TaskRouteResponse, TaskRunResponse } from '../../api-types';
import { conflict, HttpError, notFound, unprocessable } from '../errors';
import { decodeOffset, created, Reply, encodeOffset, iso, likeEscape, qCsv, qCursor, qLimit, qText, uuidParam, UUID } from '../http';
import { TaskCreateSchema, TaskPatchBodySchema, WorkflowRunBodySchema, type TaskCreate, type TaskPatchBody } from '../schemas';
import { liveConfigured } from '../env';
import { withApi } from '../with-api';
import { toEvent } from '../dto';
import { toRunListItem } from './runs';

const T = schema.tasks;

async function loadDtos(db: DbOrTx, rows: Array<typeof T.$inferSelect>): Promise<TaskDto[]> {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const deps = await db.select().from(schema.taskDependencies).where(inArray(schema.taskDependencies.taskId, ids));
  const agentIds = [...new Set(rows.map((r) => r.assignedAgentId).filter((x): x is string => !!x))];
  const agents = agentIds.length ? await db.select({ id: schema.agents.id, name: schema.agents.name }).from(schema.agents).where(inArray(schema.agents.id, agentIds)) : [];
  const subs = await db.select({ p: T.parentTaskId, n: sql<number>`count(*)::int` }).from(T).where(inArray(T.parentTaskId, ids)).groupBy(T.parentTaskId);
  return rows.map((t) => ({
    id: t.id, title: t.title, objective: t.objective, status: t.status as TaskStatusT, priority: t.priority as TaskDto['priority'], deadline: iso(t.deadline),
    assignedAgentId: t.assignedAgentId, assignedAgentName: agents.find((a) => a.id === t.assignedAgentId)?.name ?? null, routing: t.routing === 'auto' ? 'auto' : 'manual',
    routingDecision: (t.routingDecision ?? null) as RoutingDecision | null, requiredCapabilities: t.requiredCapabilities, expectedDeliverables: t.expectedDeliverables,
    parentTaskId: t.parentTaskId, runId: t.runId, attempts: t.attempts, failureReason: t.failureReason,
    dependsOn: deps.filter((d) => d.taskId === t.id).map((d) => d.dependsOnTaskId).sort(), subtaskCount: Number(subs.find((s) => s.p === t.id)?.n ?? 0),
    createdAt: t.createdAt.toISOString(), updatedAt: t.updatedAt.toISOString(), completedAt: iso(t.completedAt),
  }));
}

async function taskRow(db: DbOrTx, wsId: string, id: string): Promise<typeof T.$inferSelect> {
  const [t] = await db.select().from(T).where(and(eq(T.id, id), eq(T.workspaceId, wsId)));
  if (!t) throw notFound('task');
  return t;
}

async function detail(db: DbOrTx, wsId: string, id: string): Promise<TaskDetailDto> {
  const t = await taskRow(db, wsId, id);
  const [dto] = await loadDtos(db, [t]);
  const depRows = dto!.dependsOn.length ? await db.select({ id: T.id, title: T.title, status: T.status }).from(T).where(inArray(T.id, dto!.dependsOn)) : [];
  const subs = await db.select({ id: T.id, title: T.title, status: T.status, priority: T.priority }).from(T).where(eq(T.parentTaskId, id)).orderBy(T.createdAt);
  const [run] = t.runId ? await db.select({ id: schema.workflowRuns.id, name: schema.workflowRuns.name, status: schema.workflowRuns.status, simulated: schema.workflowRuns.simulated }).from(schema.workflowRuns).where(eq(schema.workflowRuns.id, t.runId)) : [];
  const events = await db.select().from(schema.executionEvents).where(eq(schema.executionEvents.taskId, id)).orderBy(desc(schema.executionEvents.globalSeq)).limit(100);
  return {
    ...dto!,
    dependencies: depRows.map((d) => ({ id: d.id, title: d.title, status: d.status as TaskStatusT })),
    subtasks: subs.map((s) => ({ id: s.id, title: s.title, status: s.status as TaskStatusT, priority: s.priority as TaskDto['priority'] })),
    run: run ? { id: run.id, name: run.name, status: run.status as RunListItemDto['status'], simulated: run.simulated } : null,
    history: events.map((e) => { const x = toEvent(e); return { eventId: x.id, globalSeq: x.globalSeq, type: x.type, ts: x.ts, runId: x.runId, stepId: x.stepId, agentId: x.agentId, simulated: x.simulated, payload: x.payload }; }),
    allowedTransitions: [...TASK_TRANSITIONS[t.status as TaskStatusT]],
  };
}

const activeRunOf = async (db: DbOrTx, runId: string | null): Promise<string | null> => {
  if (!runId) return null;
  const [r] = await db.select({ id: schema.workflowRuns.id, status: schema.workflowRuns.status }).from(schema.workflowRuns).where(eq(schema.workflowRuns.id, runId));
  return r && ['created', 'running', 'paused_approval', 'paused_budget'].includes(r.status) ? r.id : null;
};

async function assertAgent(db: DbOrTx, wsId: string, agentId: string | null | undefined) {
  if (!agentId) return;
  const [a] = await db.select({ ws: schema.agents.workspaceId, status: schema.agents.status }).from(schema.agents).where(eq(schema.agents.id, agentId));
  if (!a || a.ws !== wsId) throw unprocessable('TASK_INVALID', `assigned agent ${agentId} not found in this workspace`);
  if (a.status === 'archived') throw unprocessable('TASK_INVALID', 'archived agents cannot be assigned');
}
async function assertTasks(db: DbOrTx, wsId: string, ids: string[], what: string) {
  if (!ids.length) return;
  const found = await db.select({ id: T.id }).from(T).where(and(eq(T.workspaceId, wsId), inArray(T.id, ids)));
  const have = new Set(found.map((f) => f.id));
  const missing = ids.filter((i) => !have.has(i));
  if (missing.length) throw unprocessable('TASK_INVALID', `${what} not found in this workspace: ${missing.join(', ')}`);
}

/* ------------------------------------------------------------------ list / create */
const ListQuery = z.object({
  q: qText, status: qCsv.refine((v) => !v || v.every((s) => TaskStatus.safeParse(s).success), 'unknown status'), priority: Priority.optional(),
  agent: UUID.optional(), runId: UUID.optional(), parentTaskId: UUID.optional(), limit: qLimit(50, 200), cursor: qCursor,
});

/** GET /api/tasks?q=&status=a,b&priority=&agent=&runId=&cursor=&limit= (newest update first) */
export const listTasks = withApi<undefined, z.infer<typeof ListQuery>>(async ({ db, query, workspace }) => {
  const ws = await workspace();
  const conds = [eq(T.workspaceId, ws.id)];
  if (query.q) { const p = `%${likeEscape(query.q)}%`; conds.push(or(sql`${T.title} ilike ${p}`, sql`${T.objective} ilike ${p}`)!); }
  if (query.status?.length) conds.push(inArray(T.status, query.status));
  if (query.priority) conds.push(eq(T.priority, query.priority));
  if (query.agent) conds.push(eq(T.assignedAgentId, query.agent));
  if (query.runId) conds.push(eq(T.runId, query.runId));
  if (query.parentTaskId) conds.push(eq(T.parentTaskId, query.parentTaskId));
  const off = decodeOffset(query.cursor);
  const rows = await db.select().from(T).where(and(...conds)).orderBy(desc(T.updatedAt), desc(T.id)).limit(query.limit + 1).offset(off);
  const [tot] = await db.select({ n: sql<number>`count(*)::int` }).from(T).where(and(...conds));
  const items = await loadDtos(db, rows.slice(0, query.limit));
  return { items, nextCursor: rows.length > query.limit ? encodeOffset(off + query.limit) : null, total: Number(tot?.n ?? 0) };
}, { query: ListQuery });

/** POST /api/tasks — task + dependencies + optional subtasks, atomically. */
export const postTask = withApi<TaskCreate>(async ({ db, body, workspace }) => {
  const ws = await workspace();
  await assertAgent(db, ws.id, body.assignedAgentId);
  await assertTasks(db, ws.id, [...(body.parentTaskId ? [body.parentTaskId] : []), ...body.dependsOn], 'task');
  for (const s of body.subtasks) await assertAgent(db, ws.id, s.assignedAgentId);
  const id = await db.transaction(async (tx) => {
    const [t] = await tx.insert(T).values({
      workspaceId: ws.id, title: body.title, objective: body.objective, priority: body.priority, deadline: body.deadline ? new Date(body.deadline) : null,
      assignedAgentId: body.assignedAgentId ?? null, routing: body.routing, requiredCapabilities: body.requiredCapabilities,
      expectedDeliverables: body.expectedDeliverables, parentTaskId: body.parentTaskId ?? null,
    }).returning();
    const uniqueDeps = [...new Set(body.dependsOn)];
    if (uniqueDeps.includes(t!.id)) throw unprocessable('TASK_INVALID', 'a task cannot depend on itself');
    if (uniqueDeps.length) await tx.insert(schema.taskDependencies).values(uniqueDeps.map((d) => ({ taskId: t!.id, dependsOnTaskId: d })));
    for (const s of body.subtasks) {
      await tx.insert(T).values({
        workspaceId: ws.id, title: s.title, objective: s.objective ?? s.title, priority: s.priority ?? body.priority, assignedAgentId: s.assignedAgentId ?? null,
        routing: s.assignedAgentId ? 'manual' : body.routing, requiredCapabilities: s.requiredCapabilities ?? body.requiredCapabilities, parentTaskId: t!.id,
      });
    }
    return t!.id;
  });
  return created(await detail(db, ws.id, id));
}, { body: TaskCreateSchema });

/* ------------------------------------------------------------------ one task */
/** GET /api/tasks/:id — with dependencies, subtasks, run and event history (events by task). */
export const getTask = withApi(async ({ db, params, workspace }) => detail(db, (await workspace()).id, uuidParam(params)));

/** PATCH /api/tasks/:id — status changes are validated against the task state machine (canTransitionTask) before the DB trigger sees them. */
export const patchTask = withApi<TaskPatchBody>(async ({ db, params, body, workspace }) => {
  const ws = await workspace(); const id = uuidParam(params);
  if (!Object.keys(body).length) throw new HttpError(400, 'VALIDATION_ERROR', 'at least one field is required');
  const cur = await taskRow(db, ws.id, id);
  await assertAgent(db, ws.id, body.assignedAgentId);
  if (body.dependsOn) await assertTasks(db, ws.id, body.dependsOn, 'dependency task');
  if (body.parentTaskId) {
    await assertTasks(db, ws.id, [body.parentTaskId], 'parent task');
    let p: string | null = body.parentTaskId; let guard = 0;
    while (p && guard++ < 50) {
      if (p === id) throw unprocessable('TASK_INVALID', 'a task cannot be its own ancestor');
      const [row] = await db.select({ p: T.parentTaskId }).from(T).where(eq(T.id, p)); p = row?.p ?? null;
    }
  }
  const runActive = await activeRunOf(db, cur.runId);
  const statusChange = body.status !== undefined && body.status !== cur.status;
  if (statusChange && !canTransitionTask(cur.status as TaskStatusT, body.status!)) {
    throw conflict('ILLEGAL_TASK_TRANSITION', `task cannot move from ${cur.status} to ${body.status}`, { from: cur.status, to: body.status, allowed: TASK_TRANSITIONS[cur.status as TaskStatusT] });
  }
  if (runActive && (statusChange || body.assignedAgentId !== undefined || body.routing !== undefined)) {
    throw conflict('TASK_RUN_ACTIVE', `task is attached to the active run ${runActive}; cancel the run (POST /api/tasks/${id}/cancel) instead of editing status or assignment`, { runId: runActive });
  }
  await db.transaction(async (tx) => {
    await tx.execute(sql`select 1 from tasks where id = ${id} for update`);
    const set: Partial<typeof T.$inferInsert> = { updatedAt: new Date() };
    if (body.title !== undefined) set.title = body.title;
    if (body.objective !== undefined) set.objective = body.objective;
    if (body.priority !== undefined) set.priority = body.priority;
    if (body.deadline !== undefined) set.deadline = body.deadline ? new Date(body.deadline) : null;
    if (body.assignedAgentId !== undefined) set.assignedAgentId = body.assignedAgentId;
    if (body.routing !== undefined) set.routing = body.routing;
    if (body.requiredCapabilities !== undefined) set.requiredCapabilities = body.requiredCapabilities;
    if (body.expectedDeliverables !== undefined) set.expectedDeliverables = body.expectedDeliverables;
    if (body.parentTaskId !== undefined) set.parentTaskId = body.parentTaskId;
    if (statusChange) {
      set.status = body.status!;
      if (body.status === 'completed') set.completedAt = new Date();
      if (body.status === 'failed') set.failureReason = 'marked failed by an operator';
      if (body.status === 'queued' || body.status === 'running') set.failureReason = null;
    }
    await tx.update(T).set(set).where(eq(T.id, id));
    if (body.dependsOn !== undefined) {
      const next = [...new Set(body.dependsOn)];
      if (next.includes(id)) throw unprocessable('TASK_INVALID', 'a task cannot depend on itself');
      await tx.delete(schema.taskDependencies).where(eq(schema.taskDependencies.taskId, id));
      if (next.length) await tx.insert(schema.taskDependencies).values(next.map((d) => ({ taskId: id, dependsOnTaskId: d })));
    }
  });
  return detail(db, ws.id, id);
}, { body: TaskPatchBodySchema });

/* ------------------------------------------------------------------ actions */
const RunBody = WorkflowRunBodySchema.pick({ budgetLimitMicro: true, simulation: true });
const RouteBody = z.object({
  requiredCapabilities: z.array(z.string()).max(20).optional(), requiredTools: z.array(z.string()).max(20).optional(), excludeAgentIds: z.array(UUID).max(50).optional(),
});
const ActionBody = z.record(z.string(), z.unknown());

async function startTask(db: Db, wsId: string, id: string, b: z.infer<typeof RunBody>): Promise<TaskRunResponse> {
  const r = await runTask(db, { workspaceId: wsId, taskId: id, budgetLimitMicro: b.budgetLimitMicro, simulation: b.simulation, openaiConfigured: liveConfigured() });
  if (r.status === 'waiting_dependency') return { status: 'waiting_dependency', unmetDependencies: r.unmet };

  return { status: 'started', runId: r.run.id, run: await toRunListItem(db, r.run.id) };
}

/** POST /api/tasks/:id/(run|cancel|retry|route) */
export const taskAction = withApi<z.infer<typeof ActionBody>>(async ({ db, params, body, workspace }) => {
  const ws = await workspace(); const id = uuidParam(params);
  const t = await taskRow(db, ws.id, id);
  switch (params.action) {
    case 'run': {
      const r = await startTask(db, ws.id, id, RunBody.parse(body));
      return r.status === 'started' ? new Reply(r, 202) : r;
    }
    case 'retry': {
      if (t.status !== 'failed' && t.status !== 'cancelled') throw conflict('ILLEGAL_TASK_TRANSITION', `only failed or cancelled tasks can be retried (task is ${t.status})`, { from: t.status });
      if (t.status === 'cancelled' && !(await moveTask(db, id, 'draft'))) throw conflict('ILLEGAL_TASK_TRANSITION', 'cancelled task could not be re-opened');
      await db.update(T).set({ attempts: sql`${T.attempts} + 1`, updatedAt: new Date() }).where(eq(T.id, id));
      const r = await startTask(db, ws.id, id, RunBody.parse(body));
      return r.status === 'started' ? new Reply(r, 202) : r;
    }
    case 'cancel': {
      const runId = await activeRunOf(db, t.runId);
      if (runId) await cancelRun(db, runId, `task ${id} cancelled by operator`, { by: 'operator' });
      else if (!(await moveTask(db, id, 'cancelled'))) throw conflict('ILLEGAL_TASK_TRANSITION', `task cannot be cancelled from ${t.status}`, { from: t.status, allowed: TASK_TRANSITIONS[t.status as TaskStatusT] });
      return detail(db, ws.id, id);
    }
    case 'route': {
      const b = RouteBody.parse(body);
      const decision = await routeTask(db, {
        workspaceId: ws.id, objective: `${t.title}\n${t.objective}`, requiredCapabilities: b.requiredCapabilities ?? t.requiredCapabilities,
        requiredTools: b.requiredTools, excludeAgentIds: b.excludeAgentIds,
      });
      return { decision, applied: false, note: 'Preview only: nothing was assigned. Routing is deterministic and computed from capability tags, keywords, workload, budget and tool permissions.' } satisfies TaskRouteResponse;
    }
    default: throw new HttpError(404, 'NOT_FOUND', `unknown task action "${params.action}"`);
  }
}, { body: ActionBody, bodyOptional: true });
