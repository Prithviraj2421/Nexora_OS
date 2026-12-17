import { and, eq, inArray, schema, type DbOrTx, type RunStep, type WorkflowRun } from '@nexora/database';
import { WorkflowGraphSchema, type WorkflowGraph, type WorkflowNode } from '@nexora/contracts';
import { emit } from './events';
import { interpolate, type InterpolationContext } from './interpolate';
import {
  computeReadySteps, evaluateCondition, isControlNode, workAncestors, type StepStateMap,
} from './ready';
import { enqueueStepJob } from './step-jobs';
import { createStepTask, moveTask } from './task-service';
import { reconcilePause, setRunStatus } from './runs';
import { cpOf, type EngineContext } from './types';
import { clip, isObj, isRunActive, STEP_LIVE } from './util';

/** Output views of completed steps, for template interpolation / conditions. */
export function outputsOf(steps: RunStep[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const s of steps) if (s.status === 'completed' && s.output !== null && s.output !== undefined) out[s.nodeId] = s.output;
  return out;
}

export function interpolationContext(run: Pick<WorkflowRun, 'inputs'>, steps: RunStep[]): InterpolationContext {
  const view: InterpolationContext['steps'] = {};
  for (const s of steps) {
    if (s.status !== 'completed' || !isObj(s.output)) continue;
    const o = s.output;
    view[s.nodeId] = { text: typeof o.text === 'string' ? o.text : undefined, summary: typeof o.summary === 'string' ? o.summary : undefined, data: o.data, output: o };
  }
  return { input: (run.inputs ?? {}) as Record<string, string>, steps: view };
}

const CONTROL_SUMMARY = (n: WorkflowNode, extra?: string) =>
  n.type === 'start' ? 'Run started' : n.type === 'end' ? 'Workflow finished' : n.type === 'parallel' ? 'Parallel fan-out' : (extra ?? 'Condition evaluated');

async function skipStep(tx: DbOrTx, run: WorkflowRun, s: RunStep, reason: string): Promise<void> {
  const [u] = await tx.update(schema.runSteps).set({ status: 'skipped', output: { skipped: true, reason }, finishedAt: new Date(), updatedAt: new Date() }).where(eq(schema.runSteps.id, s.id)).returning();
  s.status = 'skipped'; s.output = u!.output;
  await moveTask(tx, s.taskId, 'cancelled');
  await emit(tx, run, 'STEP_SKIPPED', { stepId: s.id, agentId: s.agentId, taskId: s.taskId, payload: { nodeId: s.nodeId, reason } });
}

async function completeControl(tx: DbOrTx, run: WorkflowRun, s: RunStep, node: WorkflowNode, steps: RunStep[]): Promise<void> {
  let output: Record<string, unknown> = { summary: CONTROL_SUMMARY(node), control: true };
  let summary = CONTROL_SUMMARY(node);
  if (node.type === 'conditional') {
    const result = evaluateCondition(node.data.condition, { inputs: (run.inputs ?? {}) as Record<string, string>, outputs: outputsOf(steps) });
    const branch = result ? 'true' : 'false';
    summary = `Condition ${result ? 'met' : 'not met'}: took the "${branch}" branch`;
    output = { summary, control: true, branch, result };
  }
  const now = new Date();
  const [u] = await tx.update(schema.runSteps).set({ status: 'completed', output, startedAt: now, finishedAt: now, updatedAt: now }).where(eq(schema.runSteps.id, s.id)).returning();
  s.status = 'completed'; s.output = u!.output;
  await emit(tx, run, 'STEP_COMPLETED', { stepId: s.id, payload: { nodeId: s.nodeId, summary, ...(node.type === 'conditional' ? { branch: output.branch } : {}) } });
}

/** Work node becomes ready: task row, handoffs from completed upstream work steps, TASK_ASSIGNED (when the agent is known). */
async function markWorkReady(tx: DbOrTx, run: WorkflowRun, s: RunStep, node: WorkflowNode, graph: WorkflowGraph, steps: RunStep[]): Promise<void> {
  const ictx = interpolationContext(run, steps);
  await tx.update(schema.runSteps).set({ status: 'ready', updatedAt: new Date() }).where(eq(schema.runSteps.id, s.id));
  s.status = 'ready';
  if (node.type === 'agent_task') {
    if (s.taskId) await moveTask(tx, s.taskId, 'queued');
    else { const t = await createStepTask(tx, run, s, node, interpolate(node.data.instructions, ictx).text); s.taskId = t.id; }
  }
  const byNode = new Map(steps.map((x) => [x.nodeId, x] as const));
  for (const aid of workAncestors(graph, node.id)) {
    const from = byNode.get(aid); if (!from || from.status !== 'completed') continue;
    const out = isObj(from.output) ? from.output : {};
    const summary = clip(String(out.summary ?? out.text ?? ''), 400);
    const [h] = await tx.insert(schema.handoffs).values({
      runId: run.id, fromStepId: from.id, toStepId: s.id, fromAgentId: from.agentId, toAgentId: s.agentId,
      payload: { summary, fromNodeId: from.nodeId, toNodeId: s.nodeId, textPreview: clip(String(out.text ?? ''), 1200) },
    }).onConflictDoNothing().returning();
    if (h) await emit(tx, run, 'HANDOFF_CREATED', { stepId: from.id, agentId: from.agentId, taskId: from.taskId, payload: { handoffId: h.id, fromStepId: from.id, toStepId: s.id, fromAgentId: from.agentId, toAgentId: s.agentId, summary } });
  }
  if (s.agentId) await emit(tx, run, 'TASK_ASSIGNED', { stepId: s.id, agentId: s.agentId, taskId: s.taskId, payload: { nodeId: s.nodeId, reason: node.type === 'agent_task' ? 'manual assignment' : `assigned to ${node.type} node` } });
}

/**
 * advance_run: ONE transaction with the run row locked. Marks steps skipped / ready (control nodes execute inline), creates tasks +
 * handoffs, enqueues one execute_step job per ready work step, and completes or fails the run when everything is terminal.
 * Idempotent: running it twice changes nothing the second time (jobs are deduplicated).
 */
export async function advanceRun(ctx: Pick<EngineContext, 'db' | 'now'>, runId: string): Promise<{ status: string; ready: number }> {
  return ctx.db.transaction(async (tx) => {
    const [run] = await tx.select().from(schema.workflowRuns).where(eq(schema.workflowRuns.id, runId)).for('update');
    if (!run) return { status: 'missing', ready: 0 };
    if (!isRunActive(run.status)) return { status: run.status, ready: 0 };
    const graph = WorkflowGraphSchema.parse(run.graphSnapshot);
    const nodeById = new Map(graph.nodes.map((n) => [n.id, n] as const));

    if (run.status === 'created') {
      await setRunStatus(tx, run, 'running', { startedAt: new Date() });
      await emit(tx, run, 'RUN_STARTED', {});
    }
    const steps = await tx.select().from(schema.runSteps).where(eq(schema.runSteps.runId, runId));
    const stepByNode = new Map(steps.map((s) => [s.nodeId, s] as const));
    const frozen = run.status === 'paused_budget';

    const agentIds = [...new Set(steps.map((s) => s.agentId).filter((x): x is string => !!x))];
    const agentRows = agentIds.length ? await tx.select({ id: schema.agents.id, c: schema.agents.maxConcurrency }).from(schema.agents).where(inArray(schema.agents.id, agentIds)) : [];
    const agentMax = Object.fromEntries(agentRows.map((a) => [a.id, a.c]));

    const newlyReady: RunStep[] = [];
    if (!frozen) {
      for (let pass = 0; pass < graph.nodes.length + 4; pass++) {
        const states: StepStateMap = {};
        for (const s of steps) states[s.nodeId] = { status: s.status as never, branch: isObj(s.output) && (s.output.branch === 'true' || s.output.branch === 'false') ? s.output.branch : null };
        const agentOf = Object.fromEntries(steps.map((s) => [s.nodeId, s.agentId]));
        const { ready, skip } = computeReadySteps(graph, states, { agentOf, agentMaxConcurrency: agentMax });
        if (!ready.length && !skip.length) break;
        for (const id of skip) await skipStep(tx, run, stepByNode.get(id)!, 'branch_not_taken');
        for (const id of ready) {
          const node = nodeById.get(id)!; const s = stepByNode.get(id)!;
          if (isControlNode(node)) await completeControl(tx, run, s, node, steps);
          else { await markWorkReady(tx, run, s, node, graph, steps); newlyReady.push(s); }
        }
      }
    }

    // safety net: every ready work step must have a queued/active execute job (dedupe makes this free when one exists)
    let readyCount = 0;
    if (!frozen) for (const s of steps) if (s.status === 'ready' && !isControlNode(nodeById.get(s.nodeId)!)) {
      readyCount++; await enqueueStepJob(tx, s);
    }

    await reconcilePause(tx, run);

    const live = steps.filter((s) => (STEP_LIVE as readonly string[]).includes(s.status));
    const pending = steps.filter((s) => s.status === 'pending');
    const failed = steps.filter((s) => s.status === 'failed');
    if (live.length === 0) {
      if (failed.length) await failRun(tx, run, steps, failed[0]!);
      else if (pending.length === 0) await completeRun(tx, run, graph, steps);
      else if (!frozen) await failRun(tx, run, steps, null, `workflow stalled: ${pending.length} step(s) can never become ready (${pending.map((p) => p.nodeId).join(', ')})`);
    }
    return { status: run.status, ready: readyCount };
  });
}

async function runCost(tx: DbOrTx, runId: string): Promise<number> {
  const rows = await tx.select({ c: schema.runSteps.costMicro }).from(schema.runSteps).where(eq(schema.runSteps.runId, runId));
  return rows.reduce((s, r) => s + r.c, 0);
}

async function completeRun(tx: DbOrTx, run: WorkflowRun, graph: WorkflowGraph, steps: RunStep[]): Promise<void> {
  const end = graph.nodes.find((n) => n.type === 'end');
  const from = end && end.type === 'end' ? end.data.outputFrom : undefined;
  let outStep = from ? steps.find((s) => s.nodeId === from && s.status === 'completed') : undefined;
  if (!outStep) {
    const done = steps.filter((s) => s.status === 'completed' && !isControlNode(graph.nodes.find((n) => n.id === s.nodeId)!));
    outStep = done.sort((a, b) => (a.finishedAt?.getTime() ?? 0) - (b.finishedAt?.getTime() ?? 0)).at(-1);
  }
  const cost = await runCost(tx, run.id);
  await setRunStatus(tx, run, 'completed', { output: outStep?.output ?? null, finishedAt: new Date(), pauseReason: null, error: null });
  await emit(tx, run, 'RUN_COMPLETED', { payload: { costMicro: cost, ...(outStep ? { outputFrom: outStep.nodeId } : {}) } });
}

/** Fail the run: remaining pending steps are skipped (reason upstream_failed - recoverable), tasks settled, RUN_FAILED appended. */
export async function failRun(tx: DbOrTx, run: WorkflowRun, steps: RunStep[], failedStep: RunStep | null, message?: string): Promise<void> {
  for (const s of steps) if (s.status === 'pending') await skipStep(tx, run, s, 'upstream_failed');
  const error = message ?? (failedStep?.error && failedStep.error.startsWith('approval_') ? failedStep.error : `step "${failedStep?.label ?? failedStep?.nodeId}" failed: ${failedStep?.error ?? 'unknown error'}`);
  await setRunStatus(tx, run, 'failed', { error, finishedAt: new Date(), pauseReason: null });
  await emit(tx, run, 'RUN_FAILED', { payload: { error, ...(failedStep ? { stepId: failedStep.id, nodeId: failedStep.nodeId } : {}) } });
}

export { cpOf, and };
