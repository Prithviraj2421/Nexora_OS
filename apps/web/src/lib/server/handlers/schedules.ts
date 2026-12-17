import { z } from 'zod';
import { ScheduleInputSchema, type RunStatus } from '@nexora/contracts';
import { and, eq, inArray, schema, type Db, type Schedule } from '@nexora/database';
import { createSchedule, deleteSchedule, describeCron, getSchedule, listSchedules, recordScheduleOutcome, updateSchedule, upcomingOccurrences } from '@nexora/scheduling';
import { startRun } from '@nexora/orchestration';
import type { ScheduleDto } from '../../api-types';
import { liveConfigured } from '../env';
import { HttpError, notFound } from '../errors';
import { accepted, created, paginateArray, qBool, qCursor, qLimit, uuidParam } from '../http';
import { SchedulePatchBodySchema } from '../schemas';
import { withApi } from '../with-api';
import { toRunListItem } from './runs';

async function toDtos(db: Db, rows: Schedule[]): Promise<ScheduleDto[]> {
  if (!rows.length) return [];
  const wfIds = [...new Set(rows.map((r) => r.workflowId))];
  const wfs = await db.select({ id: schema.workflows.id, name: schema.workflows.name }).from(schema.workflows).where(inArray(schema.workflows.id, wfIds));
  const runIds = rows.map((r) => r.lastRunId).filter((x): x is string => !!x);
  const runs = runIds.length ? await db.select({ id: schema.workflowRuns.id, status: schema.workflowRuns.status, finishedAt: schema.workflowRuns.finishedAt }).from(schema.workflowRuns).where(inArray(schema.workflowRuns.id, runIds)) : [];
  return rows.map((s) => {
    const run = runs.find((r) => r.id === s.lastRunId);
    let description = ''; try { description = describeCron(s.cron); } catch { description = s.cron; }
    return {
      id: s.id, workflowId: s.workflowId, workflowName: wfs.find((w) => w.id === s.workflowId)?.name ?? null, name: s.name, cron: s.cron, description, timezone: s.timezone, enabled: s.enabled,
      missedRunPolicy: s.missedRunPolicy as ScheduleDto['missedRunPolicy'], inputs: s.inputs, nextRunAt: s.nextRunAt?.toISOString() ?? null, lastRunAt: s.lastRunAt?.toISOString() ?? null,
      lastOutcome: s.lastOutcome, lastRun: run ? { id: run.id, status: run.status as RunStatus, finishedAt: run.finishedAt?.toISOString() ?? null } : null,
      upcoming: s.enabled ? upcomingOccurrences(s, 5).map((d) => d.toISOString()) : [], createdAt: s.createdAt.toISOString(), updatedAt: s.updatedAt.toISOString(),
    };
  });
}

async function ownedSchedule(db: Db, wsId: string, id: string): Promise<Schedule> {
  const s = await getSchedule(db, id);
  if (!s || s.workspaceId !== wsId) throw notFound('schedule');
  return s;
}
async function assertWorkflow(db: Db, wsId: string, workflowId: string) {
  const [w] = await db.select({ archived: schema.workflows.archived }).from(schema.workflows).where(and(eq(schema.workflows.id, workflowId), eq(schema.workflows.workspaceId, wsId)));
  if (!w) throw new HttpError(422, 'INVALID_INPUT', `workflow ${workflowId} not found in this workspace`);
  if (w.archived) throw new HttpError(409, 'WORKFLOW_ARCHIVED', 'archived workflows cannot be scheduled');
}

const ListQuery = z.object({ enabled: qBool, limit: qLimit(100, 500), cursor: qCursor });

/** GET /api/schedules — with next occurrences (computed from the cron) and the last outcome */
export const listSchedulesRoute = withApi<undefined, z.infer<typeof ListQuery>>(async ({ db, query, workspace }) => {
  const ws = await workspace();
  const all = await listSchedules(db, ws.id, { enabled: query.enabled });
  const page = paginateArray(all, query.limit, query.cursor);
  return { ...page, items: await toDtos(db, page.items) };
}, { query: ListQuery });

/** POST /api/schedules — cron + timezone are validated (400 INVALID_SCHEDULE) */
export const postSchedule = withApi<z.infer<typeof ScheduleInputSchema>>(async ({ db, body, workspace }) => {
  const ws = await workspace();
  await assertWorkflow(db, ws.id, body.workflowId);
  const s = await createSchedule(db, { workspaceId: ws.id, ...body });
  return created((await toDtos(db, [s]))[0]);
}, { body: ScheduleInputSchema });

/** PATCH /api/schedules/:id */
export const patchSchedule = withApi<z.infer<typeof SchedulePatchBodySchema>>(async ({ db, params, body, workspace }) => {
  const ws = await workspace(); const id = uuidParam(params);
  await ownedSchedule(db, ws.id, id);
  if (!Object.keys(body).length) throw new HttpError(400, 'VALIDATION_ERROR', 'at least one field is required');
  if (body.workflowId) await assertWorkflow(db, ws.id, body.workflowId);
  return (await toDtos(db, [await updateSchedule(db, id, body)]))[0];
}, { body: SchedulePatchBodySchema });

/** DELETE /api/schedules/:id */
export const removeSchedule = withApi(async ({ db, params, workspace }) => {
  const ws = await workspace(); const id = uuidParam(params);
  await ownedSchedule(db, ws.id, id);
  return { id, deleted: await deleteSchedule(db, id) };
});

/** POST /api/schedules/:id/run-now — starts the workflow immediately (does not move next_run_at); the worker executes it */
export const runScheduleNow = withApi(async ({ db, params, workspace }) => {
  const ws = await workspace(); const id = uuidParam(params);
  const s = await ownedSchedule(db, ws.id, id);
  await assertWorkflow(db, ws.id, s.workflowId);
  const run = await startRun(db, { workspaceId: ws.id, workflowId: s.workflowId, inputs: s.inputs, trigger: 'schedule', scheduleId: s.id, openaiConfigured: liveConfigured() });
  await recordScheduleOutcome(db, s.id, run.id, 'started');
  return accepted({ run: await toRunListItem(db, run.id), schedule: (await toDtos(db, [await ownedSchedule(db, ws.id, id)]))[0] });
});
