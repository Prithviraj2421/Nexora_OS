import {
  and, eq, inArray, sql, schema, type Db, type DbOrTx, type Task, type WorkflowRun,
} from '@nexora/database';
import {
  WorkflowGraphSchema, validateGraph, type WorkflowGraph, type WorkflowNode, canTransitionRun, type RunStatus,
} from '@nexora/contracts';
import { TOOL_REGISTRY } from '@nexora/agents';
import { ensureBudget, getPriceTable, release } from '@nexora/budget-engine';
import { decideApproval, isGovernanceError } from '@nexora/policy-engine';
import { OrchestrationError, PreflightFailedError, WorkflowValidationError } from './errors';
import { emit } from './events';
import {
  DEFAULT_RUN_BUDGET_MICRO, DEFAULT_WORKSPACE_BUDGET_MICRO, loadGraphSource, nodeAgentId, preflight, resolveProviderName, stepIterationBudgetMicro,
} from './preflight';
import { cancelQueuedJobs, enqueue } from './queue';
import { enqueueAdvance, enqueueStepJob } from './step-jobs';
import { moveTask, taskOrThrow, unmetDependencies } from './task-service';
import { cpOf } from './types';
import { isRunActive, modelFor, STEP_TERMINAL } from './util';

export interface SimulationOptions { scenario?: string; failTransientTimes?: number; malformed?: boolean; latencyMs?: number }

export interface StartRunInput {
  workspaceId: string;
  workflowId?: string | null; versionId?: string;
  /** explicit graph (ad-hoc runs, e.g. runTask); mutually exclusive with workflowId */
  graph?: WorkflowGraph; name?: string;
  inputs?: Record<string, string>;
  trigger?: string; scheduleId?: string | null;
  /** deterministic failure injection for the simulation provider */
  simulation?: SimulationOptions;
  budgetLimitMicro?: number;
  /** 'simulation' | 'openai' | 'live'; default follows the workspace provider mode. A live request is NEVER downgraded. */
  providerOverride?: 'simulation' | 'openai' | 'live';
  taskId?: string | null;
  /** makes the call idempotent: the same key returns the already created run */
  idempotencyKey?: string;
  openaiConfigured?: boolean;
}

const PLACEHOLDER = (s: string | undefined) => s === undefined || s.trim() === '';

export function applyInputDefaults(graph: WorkflowGraph, inputs: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = { ...inputs };
  const start = graph.nodes.find((n) => n.type === 'start');
  if (start && start.type === 'start') for (const v of start.data.inputVariables) if (PLACEHOLDER(out[v.name]) && v.default !== undefined) out[v.name] = v.default;
  return out;
}

/** Steps created for a node: which agent is known up-front (manual assignment). */
function stepAgentId(n: WorkflowNode): string | null { return nodeAgentId(n); }

export async function startRunDetailed(db: Db, i: StartRunInput): Promise<{ run: WorkflowRun; created: boolean }> {
  const src = await loadGraphSource(db, { workspaceId: i.workspaceId, workflowId: i.workflowId, versionId: i.versionId, graph: i.graph });
  const providerName = await resolveProviderName(db, i.workspaceId, i.providerOverride);
  const rawInputs = i.inputs ?? {};

  const report = await preflight(db, {
    workspaceId: i.workspaceId, workflowId: i.workflowId, versionId: i.versionId, graph: i.graph, inputs: rawInputs,
    budgetLimitMicro: i.budgetLimitMicro, providerName, openaiConfigured: i.openaiConfigured,
  });
  if (!report.ok) throw new PreflightFailedError(report);
  const graph = WorkflowGraphSchema.parse(src.rawGraph);
  const structural = validateGraph(graph).filter((x) => x.severity === 'error');
  if (structural.length) throw new WorkflowValidationError(structural);

  const inputs = applyInputDefaults(graph, rawInputs);
  const runLimit = i.budgetLimitMicro ?? src.workflow?.budgetLimitMicro ?? DEFAULT_RUN_BUDGET_MICRO;
  const simulated = providerName === 'simulation';
  const name = i.name ?? src.workflow?.name ?? 'Ad-hoc run';

  return db.transaction(async (tx) => {
    if (i.idempotencyKey) {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`start-run:${i.idempotencyKey}`})::bigint)`);
      const [existing] = await tx.select().from(schema.workflowRuns).where(and(
        eq(schema.workflowRuns.workspaceId, i.workspaceId), sql`${schema.workflowRuns.simulationOptions}->>'idempotencyKey' = ${i.idempotencyKey}`));
      if (existing) return { run: existing, created: false };
    }
    let task: Task | null = null;
    if (i.taskId) {
      task = await taskOrThrow(tx, i.workspaceId, i.taskId);
      if (task.runId) {
        const [prev] = await tx.select({ status: schema.workflowRuns.status }).from(schema.workflowRuns).where(eq(schema.workflowRuns.id, task.runId));
        if (prev && isRunActive(prev.status)) throw new OrchestrationError('INVALID_STATE', `task ${task.id} is already attached to active run ${task.runId}`);
      }
    }
    const [run] = await tx.insert(schema.workflowRuns).values({
      workspaceId: i.workspaceId, workflowId: src.workflow?.id ?? null, versionId: src.versionId, name, status: 'created', inputs, graphSnapshot: graph,
      simulated, providerName, simulationOptions: { ...(i.simulation ?? {}), ...(i.idempotencyKey ? { idempotencyKey: i.idempotencyKey } : {}) },
      trigger: i.trigger ?? 'manual', scheduleId: i.scheduleId ?? null,
    }).returning();
    const steps = await tx.insert(schema.runSteps).values(graph.nodes.map((n) => ({
      runId: run!.id, nodeId: n.id, nodeType: n.type, label: n.label ?? (n.type === 'agent_task' ? n.data.title : n.type),
      agentId: stepAgentId(n), taskId: i.taskId && n.id === 'task' ? i.taskId : null,
    }))).returning();
    await ensureBudget(tx, { workspaceId: i.workspaceId, scope: 'run', scopeId: run!.id, name: `Run: ${name}`.slice(0, 120), limitMicro: runLimit });
    await ensureBudget(tx, { workspaceId: i.workspaceId, scope: 'workspace', scopeId: i.workspaceId, name: 'Workspace budget', limitMicro: DEFAULT_WORKSPACE_BUDGET_MICRO });

    if (task) {
      await tx.update(schema.tasks).set({ runId: run!.id, stepKey: 'task', updatedAt: new Date() }).where(eq(schema.tasks.id, task.id));
      if (task.status === 'failed' || task.status === 'draft') await moveTask(tx, task.id, 'queued');
    }
    const stepByNode = new Map(steps.map((s) => [s.nodeId, s] as const));
    await emit(tx, run!, 'RUN_CREATED', { payload: {
      name, workflowId: src.workflow?.id ?? null, simulated, providerName, trigger: i.trigger ?? 'manual',
      nodes: graph.nodes.map((n) => { const s = stepByNode.get(n.id)!; const a = stepAgentId(n); return { nodeId: n.id, stepId: s.id, type: n.type, label: s.label, ...(a ? { agentId: a } : {}) }; }),
      edges: graph.edges.map((e) => ({ source: e.source, target: e.target, ...(e.sourceHandle ? { sourceHandle: e.sourceHandle } : {}) })),
    } });
    await enqueueAdvance(tx, run!.id, 'start');
    return { run: run!, created: true };
  });
}

/** Create a run. REFUSES (PreflightFailedError) when preflight has blocking failures. */
export async function startRun(db: Db, i: StartRunInput): Promise<WorkflowRun> {
  return (await startRunDetailed(db, i)).run;
}

/* ------------------------------------------------------------------ run state helpers */

export async function lockRun(tx: DbOrTx, runId: string): Promise<WorkflowRun | null> {
  const [r] = await tx.select().from(schema.workflowRuns).where(eq(schema.workflowRuns.id, runId)).for('update');
  return r ?? null;
}

/** Legal run status change + (separate) event is the caller's job. Throws on an illegal transition (programming error). */
export async function setRunStatus(tx: DbOrTx, run: WorkflowRun, to: RunStatus, patch: Partial<typeof schema.workflowRuns.$inferInsert> = {}): Promise<void> {
  if (run.status !== to && !canTransitionRun(run.status as RunStatus, to)) throw new OrchestrationError('INVALID_STATE', `illegal run transition ${run.status} -> ${to}`);
  await tx.update(schema.workflowRuns).set({ status: to, updatedAt: new Date(), ...patch }).where(eq(schema.workflowRuns.id, run.id));
  run.status = to;
}

/** Pause the run for a reason (running -> paused_*; switching between pause reasons goes through running). */
export async function pauseRun(tx: DbOrTx, run: WorkflowRun, reason: 'approval' | 'budget'): Promise<void> {
  const target: RunStatus = reason === 'budget' ? 'paused_budget' : 'paused_approval';
  if (run.status === target) return;
  if (run.status === 'paused_budget' && reason === 'approval') return; // budget pause already holds the run; approval step stays awaiting
  if (run.status === 'paused_approval') { await setRunStatus(tx, run, 'running', { pauseReason: null }); await emit(tx, run, 'RUN_RESUMED', { payload: { via: 'pause_switch' } }); }
  if (run.status !== 'running') return;
  await setRunStatus(tx, run, target, { pauseReason: reason });
  await emit(tx, run, 'RUN_PAUSED', { payload: { reason } });
}

/** After pause causes may have cleared: resume (or re-pause with the remaining cause). */
export async function reconcilePause(tx: DbOrTx, run: WorkflowRun): Promise<void> {
  if (run.status !== 'paused_approval' && run.status !== 'paused_budget') return;
  const res = await tx.execute(sql`select
      count(*) filter (where status = 'budget_blocked')::int as blocked, count(*) filter (where status = 'awaiting_approval')::int as awaiting
    from run_steps where run_id = ${run.id}`);
  const r = (res.rows as Array<{ blocked: number; awaiting: number }>)[0]!;
  const want: 'budget' | 'approval' | null = r.blocked > 0 ? 'budget' : r.awaiting > 0 ? 'approval' : null;
  const have = run.status === 'paused_budget' ? 'budget' : 'approval';
  if (want === have) return;
  await setRunStatus(tx, run, 'running', { pauseReason: null });
  await emit(tx, run, 'RUN_RESUMED', { payload: {} });
  if (want) await pauseRun(tx, run, want);
}

/* ------------------------------------------------------------------ cancel */

export interface CancelOptions { by?: string }

/**
 * Cancel a run: run + every non-terminal step + their tasks -> cancelled, pending approvals -> 'cancelled' through the guarded
 * decideApproval path, active budget reservations released, queued jobs cancelled, RUN_CANCELLED appended. Idempotent. In-flight
 * execute_step jobs re-check the run status (under the run row lock) before reserving, before running a tool and before persisting
 * a result, so nothing happens after this transaction commits.
 */
export async function cancelRun(db: Db, runId: string, reason: string, opts: CancelOptions = {}): Promise<WorkflowRun | null> {
  const by = opts.by ?? 'system';
  return db.transaction(async (tx) => {
    const run = await lockRun(tx, runId);
    if (!run) return null;
    if (!isRunActive(run.status)) return run;
    const steps = await tx.select().from(schema.runSteps).where(eq(schema.runSteps.runId, runId));
    const open = steps.filter((s) => !STEP_TERMINAL.includes(s.status as never));
    const now = new Date();
    if (open.length) await tx.update(schema.runSteps).set({ status: 'cancelled', finishedAt: now, updatedAt: now }).where(inArray(schema.runSteps.id, open.map((s) => s.id)));
    const taskIds = [...new Set(open.map((s) => s.taskId).filter((x): x is string => !!x))];
    for (const t of taskIds) await moveTask(tx, t, 'cancelled');

    const pending = await tx.select().from(schema.approvalRequests).where(and(eq(schema.approvalRequests.runId, runId), eq(schema.approvalRequests.status, 'pending')));
    for (const a of pending) {
      try { await decideApproval(tx, { approvalId: a.id, decision: 'cancel_run', actionHash: a.actionHash, decidedBy: by, comment: `run cancelled: ${reason}` }); }
      catch (e) { if (!isGovernanceError(e)) throw e; }
    }
    // tool calls waiting on those approvals can never run now
    await tx.update(schema.toolCalls).set({ status: 'cancelled', error: `run cancelled: ${reason}`, completedAt: now })
      .where(and(eq(schema.toolCalls.runId, runId), inArray(schema.toolCalls.status, ['awaiting_approval', 'requested'])));

    const reservations = await tx.select({ id: schema.budgetReservations.id }).from(schema.budgetReservations)
      .where(and(eq(schema.budgetReservations.runId, runId), eq(schema.budgetReservations.status, 'active')));
    for (const r of reservations) await release(tx, r.id, `run cancelled: ${reason}`);
    await cancelQueuedJobs(tx, runId, now);

    await setRunStatus(tx, run, 'cancelled', { finishedAt: now, pauseReason: null, error: null });
    await emit(tx, run, 'RUN_CANCELLED', { payload: { reason, by } });
    return run;
  });
}

/* ------------------------------------------------------------------ approvals -> engine */

/**
 * Called by the API after policy-engine decideApproval. approved / rejected / changes_requested / expired => enqueue the
 * resume job (it re-reads the approval, so it is correct whatever the decision). cancel_run => cancelRun.
 * Duplicate/replayed calls are harmless (job dedupe key + the resume job's own state checks).
 */
export async function handleApprovalDecision(db: Db, approvalId: string): Promise<{ action: 'resume_enqueued' | 'run_cancelled' | 'noop' }> {
  const [a] = await db.select().from(schema.approvalRequests).where(eq(schema.approvalRequests.id, approvalId));
  if (!a || a.kind !== 'tool_call' || !a.runId || a.status === 'pending') return { action: 'noop' };
  if (a.status === 'cancelled') { await cancelRun(db, a.runId, 'approval decision: cancel run', { by: a.decidedBy ?? 'operator' }); return { action: 'run_cancelled' }; }
  await enqueue(db, { kind: 'resume_after_approval', payload: { approvalId, runId: a.runId, stepId: a.stepId }, runId: a.runId, dedupeKey: `resume:${approvalId}` });
  return { action: 'resume_enqueued' };
}

/* ------------------------------------------------------------------ budget resume */

/** After an approved budget increase: budget_blocked steps -> ready (same attempt, checkpoint kept), run -> running, jobs enqueued. */
export async function resumeBudgetBlocked(db: Db, runId: string): Promise<{ resumed: number }> {
  return db.transaction(async (tx) => {
    const run = await lockRun(tx, runId);
    if (!run || !isRunActive(run.status)) return { resumed: 0 };
    const blocked = await tx.select().from(schema.runSteps).where(and(eq(schema.runSteps.runId, runId), eq(schema.runSteps.status, 'budget_blocked')));
    for (const s of blocked) {
      const cp = cpOf(s.checkpoint); const next = { ...cp, resumes: (cp.resumes ?? 0) + 1 };
      const [u] = await tx.update(schema.runSteps).set({ status: 'ready', checkpoint: next, updatedAt: new Date() }).where(eq(schema.runSteps.id, s.id)).returning();
      await moveTask(tx, s.taskId, 'queued');
      await emit(tx, run, 'TASK_ASSIGNED', { stepId: s.id, agentId: s.agentId, taskId: s.taskId, payload: { nodeId: s.nodeId, reason: 'budget unblocked', resumed: true } });
      await enqueueStepJob(tx, u!);
    }
    await reconcilePause(tx, run);
    await enqueueAdvance(tx, runId, `unblock:${Date.now()}`);
    return { resumed: blocked.length };
  });
}

/* ------------------------------------------------------------------ recovery */

export interface RecoverInput { runId: string; stepId: string; mode: 'retry' | 'reassign'; agentId?: string; by: string }

/**
 * Operator recovery of a FAILED step. retry: fresh attempt (checkpoint reset, generation bumped). reassign: the replacement agent
 * must be active, hold every tool the node needs (and tools the failed step used) and have budget for at least one call.
 * The step -> ready (RETRY_SCHEDULED), a failed run -> running (RUN_RESUMED {recovered:true}); steps skipped because of the
 * failure go back to pending so the rest of the workflow can proceed.
 */
export async function recoverFailedStep(db: Db, i: RecoverInput): Promise<{ step: typeof schema.runSteps.$inferSelect; runStatus: string }> {
  return db.transaction(async (tx) => {
    const run = await lockRun(tx, i.runId);
    if (!run) throw new OrchestrationError('NOT_FOUND', `run ${i.runId} not found`);
    if (run.status !== 'failed' && !isRunActive(run.status)) throw new OrchestrationError('RECOVERY_REFUSED', `run is ${run.status}; only failed or active runs can be recovered`);
    const [step] = await tx.select().from(schema.runSteps).where(and(eq(schema.runSteps.id, i.stepId), eq(schema.runSteps.runId, i.runId))).for('update');
    if (!step) throw new OrchestrationError('NOT_FOUND', `step ${i.stepId} not found in run`);
    if (step.status !== 'failed') throw new OrchestrationError('RECOVERY_REFUSED', `step is ${step.status}, not failed`);
    const graph = WorkflowGraphSchema.parse(run.graphSnapshot);
    const node = graph.nodes.find((n) => n.id === step.nodeId)!;
    let agentId = step.agentId;

    if (i.mode === 'reassign') {
      if (!i.agentId) throw new OrchestrationError('RECOVERY_REFUSED', 'reassign requires agentId');
      if (node.type === 'start' || node.type === 'end' || node.type === 'parallel' || node.type === 'conditional') throw new OrchestrationError('RECOVERY_REFUSED', 'control nodes cannot be reassigned');
      const [agent] = await tx.select().from(schema.agents).where(and(eq(schema.agents.id, i.agentId), eq(schema.agents.workspaceId, run.workspaceId)));
      if (!agent) throw new OrchestrationError('RECOVERY_REFUSED', 'replacement agent not found in this workspace');
      if (agent.status !== 'active') throw new OrchestrationError('RECOVERY_REFUSED', `replacement agent ${agent.name} is ${agent.status}, not active`);
      const perms = await tx.select({ t: schema.agentToolPermissions.toolName }).from(schema.agentToolPermissions).where(eq(schema.agentToolPermissions.agentId, agent.id));
      const held = new Set(perms.map((p) => p.t));
      const required = new Set<string>();
      if (node.type === 'tool_action') required.add(node.data.toolName);
      if (node.type === 'approval') required.add(node.data.proposedTool);
      const used = await tx.select({ t: schema.toolCalls.toolName }).from(schema.toolCalls).where(eq(schema.toolCalls.stepId, step.id));
      for (const u of used) required.add(u.t);
      const missing = [...required].filter((t) => !held.has(t));
      if (missing.length) throw new OrchestrationError('RECOVERY_REFUSED', `replacement agent ${agent.name} lacks required tool permission(s): ${missing.join(', ')}`, { missing });
      const [b] = await tx.select().from(schema.budgets).where(and(eq(schema.budgets.scope, 'agent'), eq(schema.budgets.scopeId, agent.id)));
      if (b) {
        const remaining = b.limitMicro - b.reservedMicro - b.settledMicro;
        let need = 1;
        if (node.type === 'agent_task') { try { need = stepIterationBudgetMicro(agent, await getPriceTable(tx, run.providerName, modelFor(run.providerName, agent)), 0); } catch { need = 1; } }
        if (remaining < need) throw new OrchestrationError('RECOVERY_REFUSED', `replacement agent ${agent.name} has insufficient budget (${remaining} µUSD < ${need} µUSD needed for one call)`);
      }
      agentId = agent.id;
    }

    const cp = cpOf(step.checkpoint);
    const fresh = i.mode === 'retry' || agentId !== step.agentId;
    const nextCp = fresh ? { generation: (cp.generation ?? 0) + 1, resumes: (cp.resumes ?? 0) + 1 } : { ...cp, attemptOpen: false, resumes: (cp.resumes ?? 0) + 1 };
    const [u] = await tx.update(schema.runSteps).set({
      status: 'ready', agentId, checkpoint: nextCp, error: null, output: null, finishedAt: null, nextAttemptAt: null, updatedAt: new Date(),
    }).where(eq(schema.runSteps.id, step.id)).returning();
    await moveTask(tx, step.taskId, 'queued');
    if (agentId && agentId !== step.agentId && step.taskId) await tx.update(schema.tasks).set({ assignedAgentId: agentId, updatedAt: new Date() }).where(eq(schema.tasks.id, step.taskId));

    await emit(tx, run, 'RETRY_SCHEDULED', { stepId: step.id, agentId, taskId: step.taskId, payload: { attempt: step.attempt + 1, delayMs: 0, error: `manual recovery (${i.mode}) by ${i.by}`, recovered: true, mode: i.mode } });
    if (i.mode === 'reassign') await emit(tx, run, 'TASK_ASSIGNED', { stepId: step.id, agentId, taskId: step.taskId, payload: { nodeId: step.nodeId, reason: `reassigned by ${i.by} (was ${step.agentId ?? 'unassigned'})`, recovered: true } });

    // steps skipped only because of the failure come back to pending
    const revived = await tx.update(schema.runSteps).set({ status: 'pending', output: null, finishedAt: null, updatedAt: new Date() })
      .where(and(eq(schema.runSteps.runId, run.id), eq(schema.runSteps.status, 'skipped'), sql`${schema.runSteps.output}->>'reason' = 'upstream_failed'`)).returning({ id: schema.runSteps.id });
    void revived;
    if (run.status === 'failed') {
      await setRunStatus(tx, run, 'running', { error: null, finishedAt: null, pauseReason: null });
      await emit(tx, run, 'RUN_RESUMED', { payload: { recovered: true, stepId: step.id, mode: i.mode, by: i.by } });
    }
    await enqueueStepJob(tx, u!);
    await enqueueAdvance(tx, run.id, `recover:${step.id}:${u!.checkpoint && cpOf(u!.checkpoint).resumes}`);
    return { step: u!, runStatus: run.status };
  });
}

/* ------------------------------------------------------------------ ad-hoc task runs */

export function adhocTaskGraph(task: Pick<Task, 'title' | 'objective' | 'routing' | 'assignedAgentId' | 'requiredCapabilities'>): WorkflowGraph {
  return WorkflowGraphSchema.parse({
    nodes: [
      { id: 'start', type: 'start', position: { x: 0, y: 0 }, label: 'Start', data: { inputVariables: [] } },
      { id: 'task', type: 'agent_task', position: { x: 280, y: 0 }, label: task.title.slice(0, 120), data: {
        routing: task.routing === 'auto' ? 'auto' : 'manual', agentId: task.routing === 'auto' ? null : task.assignedAgentId,
        requiredCapabilities: task.requiredCapabilities ?? [], title: task.title.slice(0, 160), instructions: '' } },
      { id: 'end', type: 'end', position: { x: 560, y: 0 }, label: 'End', data: { outputFrom: 'task' } },
    ],
    edges: [{ id: 'e1', source: 'start', target: 'task' }, { id: 'e2', source: 'task', target: 'end' }],
  });
}

export interface RunTaskInput { workspaceId: string; taskId: string; providerOverride?: StartRunInput['providerOverride']; budgetLimitMicro?: number; simulation?: SimulationOptions; openaiConfigured?: boolean }
export type RunTaskResult = { status: 'started'; run: WorkflowRun } | { status: 'waiting_dependency'; unmet: string[] };

/**
 * Execute an existing Task as a one-step run (manual agent or auto-routed). Tasks with unmet dependencies are parked in
 * waiting_dependency and start automatically when releaseDependents releases them.
 */
export async function runTask(db: Db, i: RunTaskInput): Promise<RunTaskResult> {
  const task = await taskOrThrow(db, i.workspaceId, i.taskId);
  if (['completed', 'running', 'awaiting_approval', 'budget_blocked', 'cancelled'].includes(task.status))
    throw new OrchestrationError('INVALID_STATE', `task is ${task.status}; it cannot be started`);
  if (task.routing === 'manual' && !task.assignedAgentId) throw new OrchestrationError('TASK_INVALID', 'a manually routed task needs an assigned agent');
  const unmet = await unmetDependencies(db, task.id);
  if (unmet.length) {
    if (task.status === 'draft' || task.status === 'queued') await moveTask(db, task.id, 'waiting_dependency');
    return { status: 'waiting_dependency', unmet };
  }
  const run = await startRun(db, {
    workspaceId: i.workspaceId, graph: adhocTaskGraph(task), name: `Task: ${task.title}`.slice(0, 120), inputs: {}, trigger: 'task', taskId: task.id,
    providerOverride: i.providerOverride, budgetLimitMicro: i.budgetLimitMicro, simulation: i.simulation, openaiConfigured: i.openaiConfigured,
  });
  return { status: 'started', run };
}

export { TOOL_REGISTRY as _TOOLS };
