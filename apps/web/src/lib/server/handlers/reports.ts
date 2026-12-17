import { z } from 'zod';
import { formatUsd } from '@nexora/contracts';
import { and, eq, gte, lt, sql, schema, type Db } from '@nexora/database';
import type { PrintableReport, WeeklyReport } from '../../api-types';
import { toIncident } from '../dto';
import { withApi } from '../with-api';

const DAY = 86_400_000;
const num = (v: unknown) => Number(v ?? 0);
const WORK_NODES = ['agent_task', 'tool_action', 'memory_action'];

/** Monday 00:00 UTC of the week containing `d`. */
export function mondayOf(d: Date): Date {
  const x = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const dow = (x.getUTCDay() + 6) % 7; // Monday = 0
  return new Date(x.getTime() - dow * DAY);
}

// every reservation writes one ledger row per budget it touched; counting the row of its lowest budget id counts each reservation once
const DEDUP = sql.raw(`l.kind = 'settle' and l.reservation_id is not null and l.budget_id::text = (select min(x.budget_id::text) from budget_ledger_entries x where x.reservation_id = l.reservation_id and x.kind = 'settle')`);

function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b); const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : Math.round((s[m - 1]! + s[m]!) / 2);
}

/**
 * The weekly report for [start, start + 7d) UTC, computed ONLY from stored rows (workflow_runs, run_steps, tasks, approval_requests,
 * budget_ledger_entries, budget_incidents). Nothing is estimated; empty weeks yield zeros/nulls.
 */
export async function computeWeeklyReport(db: Db, workspaceId: string, start: Date): Promise<WeeklyReport> {
  const s = start.toISOString(); const e = new Date(start.getTime() + 7 * DAY).toISOString();
  const inWin = (col: string) => sql.raw(`${col} >= '${s}'::timestamptz and ${col} < '${e}'::timestamptz`);

  const runRes = await db.execute(sql`select
      count(*) filter (where ${inWin('created_at')})::int as created,
      count(*) filter (where status = 'completed' and ${inWin('coalesce(finished_at, updated_at)')})::int as completed,
      count(*) filter (where status = 'failed' and ${inWin('coalesce(finished_at, updated_at)')})::int as failed,
      count(*) filter (where status = 'cancelled' and ${inWin('coalesce(finished_at, updated_at)')})::int as cancelled,
      count(*) filter (where simulated and ${inWin('created_at')})::int as simulated,
      count(*) filter (where not simulated and ${inWin('created_at')})::int as live
    from workflow_runs where workspace_id = ${workspaceId}`);
  const r = runRes.rows[0] as Record<string, unknown>;

  const failedTasks = await db.execute(sql`select t.id, t.title, t.failure_reason, t.updated_at, a.name as agent_name
    from tasks t left join agents a on a.id = t.assigned_agent_id
    where t.workspace_id = ${workspaceId} and t.status = 'failed' and ${inWin('t.updated_at')} order by t.updated_at, t.id`);

  const taskRes = await db.execute(sql`select count(*)::int as n,
      count(*) filter (where exists (select 1 from run_steps s where s.task_id = t.id))::int as with_cost,
      coalesce(sum((select coalesce(sum(s.cost_micro), 0) from run_steps s where s.task_id = t.id)), 0)::bigint as cost
    from tasks t where t.workspace_id = ${workspaceId} and t.status = 'completed' and ${inWin('t.completed_at')}`);
  const tk = taskRes.rows[0] as Record<string, unknown>;
  const withCost = num(tk.with_cost);

  const costRes = await db.execute(sql`select l.agent_id, max(a.name) as agent_name,
      coalesce(sum(l.delta_settled_micro), 0)::bigint as total, coalesce(sum(l.delta_settled_micro) filter (where l.simulated), 0)::bigint as sim, count(*)::int as calls
    from budget_ledger_entries l left join agents a on a.id = l.agent_id
    where l.workspace_id = ${workspaceId} and ${DEDUP} and ${inWin('l.created_at')} group by l.agent_id order by total desc, l.agent_id`);
  const perAgent = (costRes.rows as Array<Record<string, unknown>>).map((x) => ({
    agentId: (x.agent_id as string | null) ?? null, agentName: (x.agent_name as string | null) ?? null, costMicro: num(x.total), simulatedMicro: num(x.sim), liveMicro: num(x.total) - num(x.sim), calls: num(x.calls),
  }));
  const totalMicro = perAgent.reduce((a, b) => a + b.costMicro, 0); const simMicro = perAgent.reduce((a, b) => a + b.simulatedMicro, 0);

  const stepRes = await db.execute(sql`select st.agent_id, max(a.name) as agent_name, count(*)::int as n,
      coalesce(sum((extract(epoch from (st.finished_at - st.started_at)) * 1000)::bigint), 0)::bigint as total_ms
    from run_steps st join workflow_runs r on r.id = st.run_id left join agents a on a.id = st.agent_id
    where r.workspace_id = ${workspaceId} and st.status = 'completed' and st.node_type in (${sql.join(WORK_NODES.map((n) => sql`${n}`), sql`, `)})
      and st.started_at is not null and ${inWin('st.finished_at')} group by st.agent_id order by st.agent_id`);
  const stepRows = stepRes.rows as Array<Record<string, unknown>>;
  const stepN = stepRows.reduce((a, b) => a + num(b.n), 0); const stepMs = stepRows.reduce((a, b) => a + num(b.total_ms), 0);

  const apRes = await db.execute(sql`select status, decided_by, (extract(epoch from (decided_at - created_at)) * 1000)::bigint as wait_ms
    from approval_requests where workspace_id = ${workspaceId} and decided_at is not null and ${inWin('decided_at')}`);
  const aps = apRes.rows as Array<{ status: string; decided_by: string | null; wait_ms: string | number }>;
  const human = aps.filter((a) => a.status !== 'expired' && a.decided_by !== 'system');
  const waits = human.map((a) => num(a.wait_ms));
  const [pendingNow] = await db.select({ n: sql<number>`count(*)::int` }).from(schema.approvalRequests).where(and(eq(schema.approvalRequests.workspaceId, workspaceId), eq(schema.approvalRequests.status, 'pending')));

  const incidents = await db.select().from(schema.budgetIncidents).where(and(eq(schema.budgetIncidents.workspaceId, workspaceId),
    gte(schema.budgetIncidents.createdAt, start), lt(schema.budgetIncidents.createdAt, new Date(start.getTime() + 7 * DAY)))).orderBy(schema.budgetIncidents.createdAt);
  const breaches = incidents.filter((i) => i.kind === 'breach');

  const dayRuns = await db.execute(sql`select (coalesce(finished_at, updated_at) at time zone 'UTC')::date::text as d, status, count(*)::int as n from workflow_runs
    where workspace_id = ${workspaceId} and status in ('completed','failed') and ${inWin('coalesce(finished_at, updated_at)')} group by 1, 2`);
  const dayCost = await db.execute(sql`select (l.created_at at time zone 'UTC')::date::text as d, coalesce(sum(l.delta_settled_micro), 0)::bigint as c
    from budget_ledger_entries l where l.workspace_id = ${workspaceId} and ${DEDUP} and ${inWin('l.created_at')} group by 1`);
  const daily: WeeklyReport['daily'] = [];
  for (let i = 0; i < 7; i++) {
    const date = new Date(start.getTime() + i * DAY).toISOString().slice(0, 10);
    const rr = (dayRuns.rows as Array<{ d: string; status: string; n: number }>).filter((x) => x.d === date);
    daily.push({
      date, runsCompleted: num(rr.find((x) => x.status === 'completed')?.n), runsFailed: num(rr.find((x) => x.status === 'failed')?.n),
      costMicro: num((dayCost.rows as Array<{ d: string; c: unknown }>).find((x) => x.d === date)?.c),
    });
  }

  const sim = num(r.simulated) > 0 || simMicro > 0; const live = num(r.live) > 0 || totalMicro - simMicro > 0;
  return {
    weekStart: s.slice(0, 10), weekEnd: new Date(start.getTime() + 7 * DAY - 1).toISOString().slice(0, 10), generatedAt: new Date().toISOString(), timezone: 'UTC',
    mode: sim && live ? 'mixed' : sim ? 'simulated' : live ? 'live' : 'none',
    runs: { created: num(r.created), completed: num(r.completed), failed: num(r.failed), cancelled: num(r.cancelled), simulated: num(r.simulated), live: num(r.live) },
    failedTasks: (failedTasks.rows as Array<Record<string, unknown>>).map((t) => ({
      id: t.id as string, title: t.title as string, failureReason: (t.failure_reason as string | null) ?? null, failedAt: new Date(String(t.updated_at)).toISOString(), assignedAgentName: (t.agent_name as string | null) ?? null,
    })),
    tasks: { completed: num(tk.n), completedWithRecordedCost: withCost, failed: failedTasks.rows.length },
    cost: {
      totalMicro, simulatedMicro: simMicro, liveMicro: totalMicro - simMicro, perAgent,
      perCompletedTaskMicro: withCost > 0 ? Math.floor(num(tk.cost) / withCost) : null,
      label: 'Settled cost from the budget ledger. "simulated" cost uses the simulated price table and is never billed; per-completed-task cost covers only tasks that have recorded run steps.',
    },
    steps: {
      averageDurationMs: stepN > 0 ? Math.round(stepMs / stepN) : null, measured: stepN,
      perAgent: stepRows.filter((x) => num(x.n) > 0).map((x) => ({ agentId: (x.agent_id as string | null) ?? null, agentName: (x.agent_name as string | null) ?? null, averageDurationMs: Math.round(num(x.total_ms) / num(x.n)), steps: num(x.n) })),
      scope: 'completed agent_task / tool_action / memory_action steps that finished in the week (start to finish, including any approval wait inside the step)',
    },
    approvals: {
      decided: human.length, approved: human.filter((a) => a.status === 'approved').length, rejected: human.filter((a) => a.status === 'rejected').length,
      other: human.filter((a) => a.status !== 'approved' && a.status !== 'rejected').length, expired: aps.filter((a) => a.status === 'expired').length, pendingNow: num(pendingNow?.n),
      averageWaitMs: waits.length ? Math.round(waits.reduce((a, b) => a + b, 0) / waits.length) : null, medianWaitMs: median(waits), maxWaitMs: waits.length ? Math.max(...waits) : null,
      waitDefinition: 'decided_at - created_at of approvals decided by a human in the week (expired approvals are counted separately)',
    },
    budget: { breaches: breaches.length, warnings: incidents.length - breaches.length, incidents: breaches.map(toIncident) },
    daily,
  };
}

const Query = z.object({ weekStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'weekStart must be YYYY-MM-DD').refine((v) => !Number.isNaN(Date.parse(`${v}T00:00:00Z`)), 'invalid date').optional() });
const startOf = (q: z.infer<typeof Query>) => (q.weekStart ? new Date(`${q.weekStart}T00:00:00.000Z`) : mondayOf(new Date()));

/** GET /api/reports/weekly?weekStart=YYYY-MM-DD (default: Monday of the current UTC week) */
export const weeklyReport = withApi<undefined, z.infer<typeof Query>>(async ({ db, query, workspace }) => computeWeeklyReport(db, (await workspace()).id, startOf(query)), { query: Query });

const csvCell = (v: unknown): string => {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // defuse spreadsheet formula injection
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function reportToCsv(r: WeeklyReport): string {
  const rows: Array<[string, string, string, string | number | null, string]> = [];
  const add = (section: string, item: string, metric: string, value: string | number | null, unit = '') => rows.push([section, item, metric, value, unit]);
  add('meta', 'report', 'weekStart', r.weekStart); add('meta', 'report', 'weekEnd', r.weekEnd); add('meta', 'report', 'mode', r.mode); add('meta', 'report', 'timezone', r.timezone);
  for (const k of ['created', 'completed', 'failed', 'cancelled', 'simulated', 'live'] as const) add('runs', 'all', k, r.runs[k], 'count');
  add('tasks', 'all', 'completed', r.tasks.completed, 'count'); add('tasks', 'all', 'completedWithRecordedCost', r.tasks.completedWithRecordedCost, 'count'); add('tasks', 'all', 'failed', r.tasks.failed, 'count');
  for (const t of r.failedTasks) add('failed_tasks', t.title, 'failure', t.failureReason ?? '', t.failedAt);
  add('cost', 'all', 'totalMicro', r.cost.totalMicro, 'µUSD'); add('cost', 'all', 'simulatedMicro', r.cost.simulatedMicro, 'µUSD'); add('cost', 'all', 'liveMicro', r.cost.liveMicro, 'µUSD');
  add('cost', 'all', 'perCompletedTaskMicro', r.cost.perCompletedTaskMicro, 'µUSD');
  for (const a of r.cost.perAgent) { add('cost_per_agent', a.agentName ?? '(unattributed)', 'costMicro', a.costMicro, 'µUSD'); add('cost_per_agent', a.agentName ?? '(unattributed)', 'calls', a.calls, 'count'); }
  add('steps', 'all', 'averageDurationMs', r.steps.averageDurationMs, 'ms'); add('steps', 'all', 'measured', r.steps.measured, 'count');
  for (const a of r.steps.perAgent) add('steps_per_agent', a.agentName ?? '(unattributed)', 'averageDurationMs', a.averageDurationMs, 'ms');
  for (const k of ['decided', 'approved', 'rejected', 'other', 'expired', 'pendingNow'] as const) add('approvals', 'all', k, r.approvals[k], 'count');
  add('approvals', 'all', 'averageWaitMs', r.approvals.averageWaitMs, 'ms'); add('approvals', 'all', 'medianWaitMs', r.approvals.medianWaitMs, 'ms'); add('approvals', 'all', 'maxWaitMs', r.approvals.maxWaitMs, 'ms');
  add('budget', 'all', 'breaches', r.budget.breaches, 'count'); add('budget', 'all', 'warnings', r.budget.warnings, 'count');
  for (const d of r.daily) { add('daily', d.date, 'runsCompleted', d.runsCompleted, 'count'); add('daily', d.date, 'runsFailed', d.runsFailed, 'count'); add('daily', d.date, 'costMicro', d.costMicro, 'µUSD'); }
  return ['section,item,metric,value,unit', ...rows.map((x) => x.map(csvCell).join(','))].join('\n') + '\n';
}

/** GET /api/reports/weekly.csv?weekStart= */
export const weeklyCsv = withApi<undefined, z.infer<typeof Query>>(async ({ db, query, workspace }) => {
  const r = await computeWeeklyReport(db, (await workspace()).id, startOf(query));
  return new Response('﻿' + reportToCsv(r), { status: 200, headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="nexora-weekly-${r.weekStart}.csv"` } });
}, { query: Query });

const dur = (ms: number | null) => (ms === null ? 'no data' : ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`);

export function reportToPrintable(r: WeeklyReport): PrintableReport {
  const usd = (m: number) => `${formatUsd(m, 6)}`;
  return {
    title: 'NEXORA OS — Weekly operations report', subtitle: `${r.weekStart} to ${r.weekEnd} (UTC)`, generatedAt: r.generatedAt,
    labels: [`mode: ${r.mode}`, 'all figures computed from stored records', 'simulated cost is never billed'],
    sections: [
      { id: 'runs', heading: 'Runs', columns: ['Metric', 'Count'], rows: [['Created', r.runs.created], ['Completed', r.runs.completed], ['Failed', r.runs.failed], ['Cancelled', r.runs.cancelled], ['Simulated', r.runs.simulated], ['Live', r.runs.live]].map(([a, b]) => [String(a), String(b)]) },
      { id: 'tasks', heading: 'Tasks', columns: ['Task', 'Agent', 'Failure reason'], rows: r.failedTasks.map((t) => [t.title, t.assignedAgentName ?? '-', t.failureReason ?? '-']), note: `${r.tasks.completed} completed (${r.tasks.completedWithRecordedCost} with recorded run steps), ${r.tasks.failed} failed` },
      { id: 'cost', heading: 'Cost per agent', columns: ['Agent', 'Settled', 'Simulated', 'Live', 'Calls'], rows: r.cost.perAgent.map((a) => [a.agentName ?? '(unattributed)', usd(a.costMicro), usd(a.simulatedMicro), usd(a.liveMicro), String(a.calls)]),
        note: `Total ${usd(r.cost.totalMicro)}; per completed task ${r.cost.perCompletedTaskMicro === null ? 'no data' : usd(r.cost.perCompletedTaskMicro)}. ${r.cost.label}` },
      { id: 'steps', heading: 'Step duration', columns: ['Agent', 'Average', 'Steps'], rows: r.steps.perAgent.map((a) => [a.agentName ?? '(unattributed)', dur(a.averageDurationMs), String(a.steps)]), note: `Overall average ${dur(r.steps.averageDurationMs)} over ${r.steps.measured} steps. ${r.steps.scope}` },
      { id: 'approvals', heading: 'Approvals', columns: ['Metric', 'Value'], rows: [['Decided by a human', String(r.approvals.decided)], ['Approved', String(r.approvals.approved)], ['Rejected', String(r.approvals.rejected)], ['Expired', String(r.approvals.expired)], ['Pending now', String(r.approvals.pendingNow)],
        ['Average wait', dur(r.approvals.averageWaitMs)], ['Median wait', dur(r.approvals.medianWaitMs)], ['Longest wait', dur(r.approvals.maxWaitMs)]], note: r.approvals.waitDefinition },
      { id: 'budget', heading: 'Budget violations', columns: ['When', 'Message'], rows: r.budget.incidents.map((i) => [i.createdAt, i.message]), note: `${r.budget.breaches} breach(es), ${r.budget.warnings} warning(s)` },
    ],
    footer: 'Generated by NEXORA OS. Figures are derived from the local database; "no data" means no matching records, not zero.',
  };
}

/** GET /api/reports/weekly/print?weekStart= — printable, HTML-friendly JSON (sections with columns/rows) */
export const weeklyPrint = withApi<undefined, z.infer<typeof Query>>(async ({ db, query, workspace }) =>
  reportToPrintable(await computeWeeklyReport(db, (await workspace()).id, startOf(query))), { query: Query });

