import { and, eq, sql, schema, type Agent, type DbOrTx, type RunStep, type WorkflowRun } from '@nexora/database';
import type { WorkflowGraph, WorkflowNode } from '@nexora/contracts';
import { emit } from './events';
import { enqueueAdvance } from './step-jobs';
import { moveTask } from './task-service';
import { pauseRun, reconcilePause } from './runs';
import { cpOf, type EngineContext, type StepCheckpoint } from './types';
import { clip, isRunActive } from './util';

/** Everything a flow needs about the step being executed (immutable snapshot taken at begin). */
export interface Session {
  ctx: EngineContext;
  run: WorkflowRun;
  step: RunStep;
  node: WorkflowNode;
  graph: WorkflowGraph;
  agent: Agent | null;
  allowedTools: Set<string>;
}

export type FlowResult = 'continue' | 'stop';

export async function loadStep(db: DbOrTx, stepId: string): Promise<RunStep | null> {
  const [s] = await db.select().from(schema.runSteps).where(eq(schema.runSteps.id, stepId));
  return s ?? null;
}

/** Lock run then step (the global lock order). Returns null when the run is no longer active or the step is not RUNNING any more. */
export async function lockRunAndStep(tx: DbOrTx, runId: string, stepId: string, expect: Array<RunStep['status']> = ['running']): Promise<{ run: WorkflowRun; step: RunStep } | null> {
  const [run] = await tx.select().from(schema.workflowRuns).where(eq(schema.workflowRuns.id, runId)).for('update');
  if (!run || !isRunActive(run.status)) return null;
  const [step] = await tx.select().from(schema.runSteps).where(eq(schema.runSteps.id, stepId)).for('update');
  if (!step || !expect.includes(step.status)) return null;
  return { run, step };
}

export async function writeCheckpoint(tx: DbOrTx, stepId: string, cp: StepCheckpoint, extra: Partial<typeof schema.runSteps.$inferInsert> = {}): Promise<RunStep> {
  const [u] = await tx.update(schema.runSteps).set({ checkpoint: cp, iteration: cp.iteration ?? 0, updatedAt: new Date(), ...extra }).where(eq(schema.runSteps.id, stepId)).returning();
  return u!;
}

/** Step -> failed (+task failed, STEP_FAILED, advance wake-up). Caller holds the run lock. */
export async function failStepTx(tx: DbOrTx, run: WorkflowRun, step: RunStep, error: string): Promise<void> {
  const cp = cpOf(step.checkpoint);
  await tx.update(schema.runSteps).set({ status: 'failed', error: clip(error, 2000), finishedAt: new Date(), checkpoint: { ...cp, attemptOpen: false, pending: null, pendingApproval: null, lastError: clip(error, 500) }, updatedAt: new Date() })
    .where(eq(schema.runSteps.id, step.id));
  await moveTask(tx, step.taskId, 'failed', { failureReason: clip(error, 500) });
  await emit(tx, run, 'STEP_FAILED', { stepId: step.id, agentId: step.agentId, taskId: step.taskId, payload: { nodeId: step.nodeId, error: clip(error, 500) } });
  await enqueueAdvance(tx, run.id, `step:${step.id}:failed:${step.attempt}`);
  await reconcileAfterStep(tx, run);
}

export async function completeStepTx(tx: DbOrTx, run: WorkflowRun, step: RunStep, output: Record<string, unknown>): Promise<void> {
  const cp = cpOf(step.checkpoint);
  const artifacts = cp.artifacts?.length ? { artifacts: cp.artifacts } : {};
  const out = { ...output, ...artifacts };
  await tx.update(schema.runSteps).set({ status: 'completed', output: out, error: null, finishedAt: new Date(), checkpoint: { ...cp, attemptOpen: false, pending: null, pendingApproval: null }, updatedAt: new Date() })
    .where(eq(schema.runSteps.id, step.id));
  await moveTask(tx, step.taskId, 'completed');
  await emit(tx, run, 'STEP_COMPLETED', { stepId: step.id, agentId: step.agentId, taskId: step.taskId, payload: { nodeId: step.nodeId, summary: clip(String(output.summary ?? ''), 500) } });
  await enqueueAdvance(tx, run.id, `step:${step.id}:done`);
  await reconcileAfterStep(tx, run);
}

async function reconcileAfterStep(tx: DbOrTx, run: WorkflowRun): Promise<void> {
  await reconcilePause(tx, run);
}

/** Budget block: step -> budget_blocked, task -> budget_blocked, run -> paused_budget (+RUN_PAUSED), notification. BUDGET_BLOCKED was emitted by the engine. */
export async function blockStepTx(tx: DbOrTx, run: WorkflowRun, step: RunStep, info: { budgetName: string; requestedMicro: number; remainingMicro: number }): Promise<void> {
  await tx.update(schema.runSteps).set({ status: 'budget_blocked', updatedAt: new Date() }).where(eq(schema.runSteps.id, step.id));
  await moveTask(tx, step.taskId, 'budget_blocked');
  await pauseRun(tx, run, 'budget');
  await tx.insert(schema.notifications).values({
    workspaceId: run.workspaceId, level: 'warning', title: `Run paused: budget "${info.budgetName}" exhausted`,
    body: `Step "${step.label}" needs ${info.requestedMicro} µUSD but only ${info.remainingMicro} µUSD remain in "${info.budgetName}". The model/tool was NOT called. Request a budget increase to resume.`,
    link: `/runs/${run.id}`,
  });
}

export async function addStepUsage(tx: DbOrTx, stepId: string, u: { inputTokens: number; outputTokens: number; costMicro: number }): Promise<void> {
  await tx.update(schema.runSteps).set({
    inputTokens: sql`${schema.runSteps.inputTokens} + ${u.inputTokens}`, outputTokens: sql`${schema.runSteps.outputTokens} + ${u.outputTokens}`,
    costMicro: sql`${schema.runSteps.costMicro} + ${u.costMicro}`, updatedAt: new Date(),
  }).where(eq(schema.runSteps.id, stepId));
}

export async function runCostMicro(tx: DbOrTx, runId: string): Promise<number> {
  const [r] = await tx.select({ c: sql<number>`coalesce(sum(${schema.runSteps.costMicro}), 0)::bigint` }).from(schema.runSteps).where(eq(schema.runSteps.runId, runId));
  return Number(r?.c ?? 0);
}

export { and };
