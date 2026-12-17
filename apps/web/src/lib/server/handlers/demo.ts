import { z } from 'zod';
import { RUN_TERMINAL, type RunStatus } from '@nexora/contracts';
import { and, eq, inArray, notInArray, sql, schema } from '@nexora/database';
import { DEMO_WORKFLOWS, SCENARIOS, resetDemo, scenarioStartArgs } from '@nexora/demo';
import { cancelRun, startRun } from '@nexora/orchestration';
import type { DemoResetResponse, DemoScenarioDto } from '../../api-types';
import { HttpError, notFound } from '../errors';
import { accepted } from '../http';
import { withApi } from '../with-api';
import { toRunListItem } from './runs';

/** GET /api/demo/scenarios — the scripted demo scenarios with their checkable expected outcomes and the latest run of each */
export const listScenarios = withApi(async ({ db, workspace }) => {
  const ws = await workspace();
  const wfs = await db.select({ id: schema.workflows.id, key: schema.workflows.scenarioKey }).from(schema.workflows).where(eq(schema.workflows.workspaceId, ws.id));
  const items: DemoScenarioDto[] = [];
  for (const sc of SCENARIOS) {
    const wf = wfs.find((w) => w.key === sc.workflowKey);
    let latest: DemoScenarioDto['latestRun'] = null;
    if (wf) {
      const res = await db.execute(sql`select r.id, r.status, r.created_at, coalesce((select sum(s.cost_micro) from run_steps s where s.run_id = r.id), 0)::bigint as cost
        from workflow_runs r where r.workflow_id = ${wf.id} and r.trigger = 'demo' ${sc.simulation?.scenario ? sql`and r.simulation_options->>'scenario' = ${sc.simulation.scenario}` : sql``}
        order by r.created_at desc limit 1`);
      const r = res.rows[0] as Record<string, unknown> | undefined;
      if (r) latest = { id: r.id as string, status: r.status as RunStatus, createdAt: new Date(String(r.created_at)).toISOString(), costMicro: Number(r.cost) };
    }
    items.push({
      key: sc.key, title: sc.title, description: sc.description, workflowKey: sc.workflowKey, workflowId: wf?.id ?? null, seeded: Boolean(wf), tags: sc.tags, inputs: sc.inputs,
      budgetLimitMicro: sc.budgetLimitMicro ?? null, simulation: sc.simulation ?? null, expectedOutcome: sc.expectedOutcome, latestRun: latest,
    });
  }
  return { items, nextCursor: null, total: items.length };
});

/** POST /api/demo/scenarios/:key/start — ALWAYS starts with the simulation provider (a demo never spends live money). The worker executes it. */
export const startScenario = withApi(async ({ db, params, workspace }) => {
  const ws = await workspace();
  const key = params.key ?? '';
  if (!SCENARIOS.some((s) => s.key === key)) throw notFound('demo scenario');
  let args;
  try { args = await scenarioStartArgs(db, ws.id, key); } catch (e) { throw new HttpError(409, 'NOT_SEEDED', e instanceof Error ? e.message : 'scenario workflow is not seeded'); }
  const run = await startRun(db, {
    workspaceId: ws.id, workflowId: args.workflowId, inputs: args.inputs, simulation: args.simulation, budgetLimitMicro: args.budgetLimitMicro,
    trigger: 'demo', providerOverride: 'simulation', openaiConfigured: false,
  });
  return accepted({ scenarioKey: key, run: await toRunListItem(db, run.id), note: 'Simulated run enqueued; the worker executes it.' });
});

const ResetBody = z.object({ confirm: z.literal('RESET DEMO DATA', { error: 'confirm must be exactly "RESET DEMO DATA"' }) }).strict();

/**
 * POST /api/demo/reset { confirm: "RESET DEMO DATA" } — removes demo runs and restores seeded rows; user-created agents/tasks/workflows/memory/schedules are untouched.
 * In-flight demo runs are cancelled first.
 */
export const resetDemoRoute = withApi<z.infer<typeof ResetBody>>(async ({ db, workspace, principal }) => {
  const ws = await workspace();
  const wfIds = (await db.select({ id: schema.workflows.id }).from(schema.workflows)
    .where(and(eq(schema.workflows.workspaceId, ws.id), inArray(schema.workflows.scenarioKey, DEMO_WORKFLOWS.map((w) => w.key))))).map((w) => w.id);
  let cancelled = 0;
  if (wfIds.length) {
    const live = await db.select({ id: schema.workflowRuns.id }).from(schema.workflowRuns)
      .where(and(eq(schema.workflowRuns.workspaceId, ws.id), inArray(schema.workflowRuns.workflowId, wfIds), notInArray(schema.workflowRuns.status, [...RUN_TERMINAL])));
    for (const r of live) { try { await cancelRun(db, r.id, 'demo reset', { by: principal?.label ?? 'operator' }); cancelled++; } catch { /* already finished */ } }
  }
  const summary = await resetDemo(db, ws.id);
  return {
    ok: true, cancelledRuns: cancelled,
    summary: { runsDeleted: summary.runsDeleted, runGeneratedTasksDeleted: summary.runGeneratedTasksDeleted, runMemoryEntriesDeleted: summary.runMemoryEntriesDeleted, ledgerRowsDeleted: summary.ledgerRowsDeleted, jobsDeleted: summary.jobsDeleted, restored: { ...summary.restored } },
    label: 'Only seeded demo data was removed/restored; records you created were not touched.',
  } satisfies DemoResetResponse;
}, { body: ResetBody });

