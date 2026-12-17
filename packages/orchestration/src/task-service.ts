import {
  and, eq, inArray, sql, schema, type DbOrTx, type RunStep, type Task, type WorkflowRun,
} from '@nexora/database';
import { TASK_TRANSITIONS, type TaskStatus, type WorkflowNode } from '@nexora/contracts';
import { OrchestrationError } from './errors';

/** Shortest legal path between two task states (BFS over the contracts state machine); null when unreachable. */
export function taskPath(from: TaskStatus, to: TaskStatus): TaskStatus[] | null {
  if (from === to) return [];
  const prev = new Map<TaskStatus, TaskStatus | null>([[from, null]]); const q: TaskStatus[] = [from];
  while (q.length) {
    const cur = q.shift()!;
    for (const nxt of TASK_TRANSITIONS[cur]) {
      if (prev.has(nxt)) continue;
      prev.set(nxt, cur);
      if (nxt === to) { const path: TaskStatus[] = [to]; let p = cur; while (p !== from) { path.unshift(p); p = prev.get(p)!; } return path; }
      q.push(nxt);
    }
  }
  return null;
}

/**
 * Move a task to `target` through legal transitions only (the DB trigger enforces the same machine). Returns false when the
 * target is unreachable from the current state (e.g. completed tasks never move) - callers treat that as a no-op.
 */
export async function moveTask(db: DbOrTx, taskId: string | null | undefined, target: TaskStatus, patch: { failureReason?: string | null } = {}): Promise<boolean> {
  if (!taskId) return false;
  const [t] = await db.select({ status: schema.tasks.status }).from(schema.tasks).where(eq(schema.tasks.id, taskId));
  if (!t) return false;
  const path = taskPath(t.status as TaskStatus, target);
  if (path === null) return false;
  for (const hop of path) {
    await db.update(schema.tasks).set({
      status: hop, updatedAt: new Date(),
      ...(hop === 'completed' ? { completedAt: new Date() } : {}),
      ...(hop === 'failed' ? { failureReason: patch.failureReason ?? null } : {}),
      ...(hop === 'queued' || hop === 'running' ? { failureReason: null } : {}),
    }).where(eq(schema.tasks.id, taskId));
  }
  return true;
}

/** Create (status queued) the Task row that mirrors an agent_task step, and link it both ways. */
export async function createStepTask(
  tx: DbOrTx,
  run: Pick<WorkflowRun, 'id' | 'workspaceId'>, step: Pick<RunStep, 'id' | 'nodeId' | 'agentId'>,
  node: Extract<WorkflowNode, { type: 'agent_task' }>, objective: string,
): Promise<Task> {
  const [task] = await tx.insert(schema.tasks).values({
    workspaceId: run.workspaceId, title: node.data.title, objective: objective || node.data.title, status: 'queued', priority: 'medium',
    assignedAgentId: step.agentId ?? null, routing: node.data.routing, requiredCapabilities: node.data.requiredCapabilities,
    expectedDeliverables: node.data.expectedDeliverable ? [node.data.expectedDeliverable] : [], runId: run.id, stepKey: node.id,
  }).returning();
  await tx.update(schema.runSteps).set({ taskId: task!.id, updatedAt: new Date() }).where(eq(schema.runSteps.id, step.id));
  return task!;
}

export async function unmetDependencies(db: DbOrTx, taskId: string): Promise<string[]> {
  const rows = await db.select({ id: schema.tasks.id, status: schema.tasks.status }).from(schema.taskDependencies)
    .innerJoin(schema.tasks, eq(schema.tasks.id, schema.taskDependencies.dependsOnTaskId)).where(eq(schema.taskDependencies.taskId, taskId));
  return rows.filter((r) => r.status !== 'completed').map((r) => r.id);
}

export interface ReleaseResult { released: string[]; started: Array<{ taskId: string; runId: string }> }

/**
 * Called when `taskId` completed: tasks in waiting_dependency whose dependencies are ALL completed become queued, and (when
 * `autoStart`) are started through runTask so a board task "auto-starts when released". Safe to call repeatedly.
 */
export async function releaseDependents(
  db: import('@nexora/database').Db, taskId: string,
  opts: { autoStart?: boolean; start?: (workspaceId: string, taskId: string) => Promise<{ runId: string } | null> } = {},
): Promise<ReleaseResult> {
  const out: ReleaseResult = { released: [], started: [] };
  const waiting = await db.transaction(async (tx) => {
    const rows = await tx.select({ id: schema.tasks.id, workspaceId: schema.tasks.workspaceId }).from(schema.taskDependencies)
      .innerJoin(schema.tasks, eq(schema.tasks.id, schema.taskDependencies.taskId))
      .where(and(eq(schema.taskDependencies.dependsOnTaskId, taskId), eq(schema.tasks.status, 'waiting_dependency'))).for('update', { of: schema.tasks });
    const released: Array<{ id: string; workspaceId: string }> = [];
    for (const t of rows) {
      if ((await unmetDependencies(tx, t.id)).length === 0 && await moveTask(tx, t.id, 'queued')) released.push(t);
    }
    return released;
  });
  out.released = waiting.map((w) => w.id);
  if (opts.autoStart !== false && opts.start) {
    for (const w of waiting) {
      try { const r = await opts.start(w.workspaceId, w.id); if (r) out.started.push({ taskId: w.id, runId: r.runId }); } catch { /* stays queued; the engine tick sweeps it */ }
    }
  }
  return out;
}

/** Tasks that were released (queued, all deps completed) but never started - the engine tick starts them (crash safety net). */
export async function findReleasedUnstartedTasks(db: DbOrTx, limit = 20): Promise<Array<{ id: string; workspaceId: string }>> {
  const res = await db.execute(sql`
    select t.id, t.workspace_id from tasks t
    where t.status = 'queued' and t.run_id is null
      and exists (select 1 from task_dependencies d where d.task_id = t.id)
      and not exists (select 1 from task_dependencies d join tasks x on x.id = d.depends_on_task_id where d.task_id = t.id and x.status <> 'completed')
    order by t.created_at limit ${limit}`);
  return (res.rows as Array<{ id: string; workspace_id: string }>).map((r) => ({ id: r.id, workspaceId: r.workspace_id }));
}

export async function taskOrThrow(db: DbOrTx, workspaceId: string, taskId: string): Promise<Task> {
  const [t] = await db.select().from(schema.tasks).where(and(eq(schema.tasks.id, taskId), eq(schema.tasks.workspaceId, workspaceId)));
  if (!t) throw new OrchestrationError('NOT_FOUND', `task ${taskId} not found`);
  return t;
}
export const TASK_TERMINAL_FOR_RUN: TaskStatus[] = ['completed', 'failed', 'cancelled'];
export { inArray };
