import { and, desc, eq, sql, schema, toEventDto } from '@nexora/database';
import { RUN_STATUSES, TASK_STATUSES, type RunStatus, type TaskStatus } from '@nexora/contracts';
import { summarize } from '@nexora/budget-engine';
import { queueStats } from '@nexora/orchestration';
import type { OverviewAgent, OverviewResponse } from '../../api-types';
import { withApi } from '../with-api';
import { sanitizePayload } from '../sanitize';
import { toIncident } from '../dto';

const zeroed = <K extends string>(keys: readonly K[]) => Object.fromEntries(keys.map((k) => [k, 0])) as Record<K, number>;

/** GET /api/overview — everything computed from stored rows at request time. */
export const overview = withApi(async ({ db, workspace }) => {
  const ws = await workspace();

  const agentRows = await db.execute(sql`
    select a.id, a.name, a.role, a.status, a.is_manager, a.accent, a.shape,
      (select count(*)::int from run_steps s where s.agent_id = a.id and s.status in ('running','ready','awaiting_approval','budget_blocked')) as active_steps,
      (select count(*)::int from tasks t where t.assigned_agent_id = a.id and t.status in ('queued','running')) as queued_tasks,
      (select b.limit_micro - b.reserved_micro - b.settled_micro from budgets b where b.scope = 'agent' and b.scope_id = a.id) as remaining
    from agents a where a.workspace_id = ${ws.id} and a.status <> 'archived' order by a.name`);
  const items: OverviewAgent[] = (agentRows.rows as Array<Record<string, unknown>>).map((r) => {
    const status = r.status as OverviewAgent['status']; const active = Number(r.active_steps);
    return {
      id: r.id as string, name: r.name as string, role: r.role as string, status, isManager: Boolean(r.is_manager), accent: r.accent as string, shape: r.shape as string,
      availability: status === 'disabled' ? 'disabled' : status === 'archived' ? 'archived' : active > 0 ? 'busy' : 'idle',
      activeSteps: active, queuedTasks: Number(r.queued_tasks), budgetRemainingMicro: r.remaining === null || r.remaining === undefined ? null : Number(r.remaining),
    };
  });

  const taskRows = await db.select({ status: schema.tasks.status, n: sql<number>`count(*)::int` }).from(schema.tasks).where(eq(schema.tasks.workspaceId, ws.id)).groupBy(schema.tasks.status);
  const byTask = zeroed(TASK_STATUSES as readonly TaskStatus[]);
  for (const r of taskRows) byTask[r.status as TaskStatus] = Number(r.n);

  const runRows = await db.select({ status: schema.workflowRuns.status, n: sql<number>`count(*)::int` }).from(schema.workflowRuns).where(eq(schema.workflowRuns.workspaceId, ws.id)).groupBy(schema.workflowRuns.status);
  const byRun = zeroed(RUN_STATUSES as readonly RunStatus[]);
  for (const r of runRows) byRun[r.status as RunStatus] = Number(r.n);
  const [last24] = await db.select({ n: sql<number>`count(*)::int` }).from(schema.workflowRuns)
    .where(and(eq(schema.workflowRuns.workspaceId, ws.id), sql`${schema.workflowRuns.createdAt} > now() - interval '24 hours'`));

  const active = await db.execute(sql`
    select r.id, r.name, r.status, r.simulated, r.created_at, coalesce(sum(s.cost_micro), 0)::bigint as cost, count(s.id)::int as steps, (count(s.id) filter (where s.status = 'completed'))::int as done
    from workflow_runs r left join run_steps s on s.run_id = r.id
    where r.workspace_id = ${ws.id} and r.status in ('created','running','paused_approval','paused_budget')
    group by r.id order by r.created_at desc limit 12`);

  const [pending] = await db.select({ n: sql<number>`count(*)::int` }).from(schema.approvalRequests)
    .where(and(eq(schema.approvalRequests.workspaceId, ws.id), eq(schema.approvalRequests.status, 'pending')));

  const sum = await summarize(db, ws.id);
  const wsBudget = sum.budgets.find((b) => b.scope === 'workspace') ?? null;
  const [open] = await db.select({ n: sql<number>`count(*)::int` }).from(schema.budgetIncidents)
    .where(and(eq(schema.budgetIncidents.workspaceId, ws.id), eq(schema.budgetIncidents.kind, 'breach'), eq(schema.budgetIncidents.acknowledged, false)));
  const incidents = await db.select().from(schema.budgetIncidents).where(eq(schema.budgetIncidents.workspaceId, ws.id))
    .orderBy(desc(schema.budgetIncidents.createdAt), desc(schema.budgetIncidents.id)).limit(5);

  const events = await db.select().from(schema.executionEvents).where(eq(schema.executionEvents.workspaceId, ws.id)).orderBy(desc(schema.executionEvents.globalSeq)).limit(12);

  const limit = wsBudget?.limitMicro ?? 0;
  const used = (wsBudget?.reservedMicro ?? 0) + (wsBudget?.settledMicro ?? 0);
  const out: OverviewResponse = {
    workspace: { id: ws.id, slug: ws.slug, name: ws.name, providerMode: ws.providerMode === 'live' ? 'live' : 'simulation' },
    agents: {
      total: items.length, active: items.filter((a) => a.status === 'active').length, busy: items.filter((a) => a.availability === 'busy').length,
      idle: items.filter((a) => a.availability === 'idle').length, disabled: items.filter((a) => a.status === 'disabled').length, items,
    },
    tasks: { total: Object.values(byTask).reduce((a, b) => a + b, 0), byStatus: byTask },
    runs: { total: Object.values(byRun).reduce((a, b) => a + b, 0), byStatus: byRun, last24h: Number(last24?.n ?? 0) },
    activeRuns: (active.rows as Array<Record<string, unknown>>).map((r) => ({
      id: r.id as string, name: r.name as string, status: r.status as RunStatus, simulated: Boolean(r.simulated), createdAt: new Date(r.created_at as string).toISOString(),
      costMicro: Number(r.cost), stepCount: Number(r.steps), completedSteps: Number(r.done),
    })),
    budget: {
      workspace: wsBudget, utilisationPercent: limit > 0 ? Math.floor((used * 100) / limit) : null, reservedMicro: wsBudget?.reservedMicro ?? 0,
      settledMicro: wsBudget?.settledMicro ?? 0, limitMicro: limit, spend: sum.spend, openIncidents: Number(open?.n ?? 0),
    },
    pendingApprovals: Number(pending?.n ?? 0),
    recentIncidents: incidents.map(toIncident),
    queue: await queueStats(db),
    recentEvents: events.map((e) => ({ ...toEventDto(e), payload: sanitizePayload(e.payload) })),
    generatedAt: new Date().toISOString(),
  };
  return out;
});

