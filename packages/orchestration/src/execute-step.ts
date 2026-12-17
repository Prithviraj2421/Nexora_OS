import { and, eq, inArray, schema, type Agent, type RunStep, type WorkflowRun } from '@nexora/database';
import {
  AgentActionSchema, ProviderError, WorkflowGraphSchema, type LLMProvider, type ProviderRequest, type ProviderResponse,
} from '@nexora/contracts';
import { listToolSpecs, persistRoutingDecision, routeTask } from '@nexora/agents';
import { getPriceTable, release, reserve, settle } from '@nexora/budget-engine';
import { searchMemory, toProviderMemory } from '@nexora/memory';
import { emit } from './events';
import { interpolate } from './interpolate';
import { interpolationContext } from './advance';
import { workAncestors } from './ready';
import { backoffMs } from './queue';
import { enqueueAdvance, enqueueStepJob } from './step-jobs';
import { moveTask, releaseDependents } from './task-service';
import { lockRun, runTask } from './runs';
import {
  addStepUsage, blockStepTx, completeStepTx, failStepTx, loadStep, lockRunAndStep, runCostMicro, writeCheckpoint, type FlowResult, type Session,
} from './step-common';
import { ensureToolCall, processApprovalOutcome, processPendingTool, runMemoryNode, startNodeToolCall } from './tool-flow';
import { cpOf, nowOf, resolveProviderFor, retryOf, type EngineContext, type StepCheckpoint } from './types';
import { boundJson, clip, errMsg, isObj, isRunActive, modelFor, stripNul } from './util';

/* ------------------------------------------------------------------ begin: lock, route, start the attempt */

async function loadAllowed(db: EngineContext['db'] | import('@nexora/database').DbOrTx, agentId: string): Promise<Set<string>> {
  const rows = await db.select({ t: schema.agentToolPermissions.toolName }).from(schema.agentToolPermissions).where(eq(schema.agentToolPermissions.agentId, agentId));
  return new Set(rows.map((r) => r.t));
}

/** Returns a Session when the step should run now; null when there is nothing to do (cancelled, paused, already handled, failed early). */
async function beginStep(ctx: EngineContext, stepId: string): Promise<Session | null> {
  const probe = await loadStep(ctx.db, stepId);
  if (!probe) return null;
  return ctx.db.transaction(async (tx): Promise<Session | null> => {
    const run = await lockRun(tx, probe.runId);
    if (!run || !isRunActive(run.status)) return null;
    const [step] = await tx.select().from(schema.runSteps).where(eq(schema.runSteps.id, stepId)).for('update');
    if (!step || (step.status !== 'ready' && step.status !== 'running')) return null;
    if (step.status === 'ready' && run.status === 'paused_budget') return null; // frozen: resumeBudgetBlocked re-readies and re-enqueues
    const graph = WorkflowGraphSchema.parse(run.graphSnapshot);
    const node = graph.nodes.find((n) => n.id === step.nodeId);
    if (!node || node.type === 'start' || node.type === 'end' || node.type === 'parallel' || node.type === 'conditional') return null;

    // ---- agent resolution (step override > node binding > auto routing at execution time)
    let agentId: string | null = step.agentId ?? null;
    if (!agentId && node.type === 'agent_task' && node.data.routing === 'manual') agentId = node.data.agentId;
    let cur: RunStep = step;
    if (!agentId && node.type === 'agent_task') {
      const ictx = interpolationContext(run, await tx.select().from(schema.runSteps).where(eq(schema.runSteps.runId, run.id)));
      let taskObj = ''; if (step.taskId) { const [t] = await tx.select({ o: schema.tasks.objective }).from(schema.tasks).where(eq(schema.tasks.id, step.taskId)); taskObj = t?.o ?? ''; }
      const objective = `${node.data.title} ${interpolate(node.data.instructions, ictx).text} ${taskObj}`.trim();
      const decision = await routeTask(tx, { workspaceId: run.workspaceId, objective, requiredCapabilities: node.data.requiredCapabilities });
      await persistRoutingDecision(tx, { workspaceId: run.workspaceId, decision, taskId: step.taskId, stepId: step.id, runId: run.id, assign: true });
      if (!decision.chosenAgentId) { await failStepTx(tx, run, step, `no eligible agent: ${decision.explanation}`); return null; }
      agentId = decision.chosenAgentId;
      const [u] = await tx.update(schema.runSteps).set({ agentId, updatedAt: new Date() }).where(eq(schema.runSteps.id, step.id)).returning();
      cur = u!;
      await emit(tx, run, 'TASK_ASSIGNED', { stepId: step.id, agentId, taskId: step.taskId, payload: { nodeId: step.nodeId, reason: decision.explanation, routing: 'auto' } });
    }
    let agent: Agent | null = null;
    if (agentId) { const [a] = await tx.select().from(schema.agents).where(eq(schema.agents.id, agentId)); agent = a ?? null; }
    if (!agent) { await failStepTx(tx, run, cur, 'the assigned agent does not exist'); return null; }
    if (agent.status !== 'active') { await failStepTx(tx, run, cur, `agent ${agent.name} is ${agent.status}, not active`); return null; }

    // ---- start (or continue) the attempt
    if (cur.status === 'ready') {
      const cp = cpOf(cur.checkpoint);
      const fresh = !cp.attemptOpen;
      const attempt = fresh ? cur.attempt + 1 : cur.attempt;
      const next: StepCheckpoint = { ...cp, attemptOpen: true };
      const [u] = await tx.update(schema.runSteps).set({
        status: 'running', attempt, checkpoint: next, startedAt: cur.startedAt ?? new Date(), nextAttemptAt: null, updatedAt: new Date(),
      }).where(eq(schema.runSteps.id, cur.id)).returning();
      cur = u!;
      await moveTask(tx, cur.taskId, 'running');
      await emit(tx, run, 'AGENT_STARTED', { stepId: cur.id, agentId: agent.id, taskId: cur.taskId, payload: { nodeId: cur.nodeId, attempt, ...(fresh ? {} : { resumed: true }) } });
      if (fresh && attempt === 1) {
        const accepted = await tx.update(schema.handoffs).set({ status: 'accepted', acceptedAt: new Date() })
          .where(and(eq(schema.handoffs.toStepId, cur.id), eq(schema.handoffs.status, 'created'))).returning();
        for (const h of accepted) await emit(tx, run, 'HANDOFF_ACCEPTED', { stepId: cur.id, agentId: agent.id, taskId: cur.taskId, payload: { handoffId: h.id, fromStepId: h.fromStepId, toStepId: h.toStepId, fromAgentId: h.fromAgentId, toAgentId: h.toAgentId, summary: clip(String((h.payload as { summary?: string }).summary ?? ''), 400) } });
      }
    }
    return { ctx, run, step: cur, node, graph, agent, allowedTools: await loadAllowed(tx, agent.id) };
  });
}

/* ------------------------------------------------------------------ execute_step */

/**
 * execute_step job: begin (lock/route/start attempt) then dispatch on node type. Idempotent and restart-safe: the step row is the
 * source of truth (status + checkpoint); re-running continues the open attempt instead of redoing completed iterations.
 */
export async function executeStep(ctx: EngineContext, stepId: string): Promise<void> {
  const s = await beginStep(ctx, stepId);
  if (!s) return;
  try {
    if (s.node.type === 'agent_task') await agentLoop(s);
    else if (s.node.type === 'tool_action' || s.node.type === 'approval') await startNodeToolCall(s);
    else if (s.node.type === 'memory_action') await runMemoryNode(s);
  } finally {
    await afterStep(ctx, stepId);
  }
}

/** Post-commit hook: completed task -> release dependent board tasks (auto-start). Best effort; the tick sweeps anything missed. */
async function afterStep(ctx: EngineContext, stepId: string): Promise<void> {
  try {
    const st = await loadStep(ctx.db, stepId);
    if (st?.status === 'completed' && st.taskId) {
      await releaseDependents(ctx.db, st.taskId, { start: async (workspaceId, taskId) => {
        const r = await runTask(ctx.db, { workspaceId, taskId });
        return r.status === 'started' ? { runId: r.run.id } : null;
      } });
    }
  } catch (e) { ctx.logger.warn('releaseDependents failed', { stepId, err: e instanceof Error ? e : new Error(String(e)) }); }
}

/* ------------------------------------------------------------------ agent loop */

const STOPWORDS = new Set(['this', 'that', 'with', 'from', 'about', 'have', 'will', 'your', 'their', 'using', 'into', 'than', 'then', 'what', 'which', 'when', 'where', 'each', 'also', 'please', 'should', 'would', 'could']);
export function memoryQuery(text: string): string {
  const words: string[] = [];
  for (const w of text.toLowerCase().match(/[a-z0-9][a-z0-9-]{3,}/g) ?? []) if (!STOPWORDS.has(w) && !words.includes(w)) words.push(w);
  return words.slice(0, 8).join(' or ');
}

async function composeObjective(s: Session, steps: RunStep[]): Promise<string> {
  const node = s.node; if (node.type !== 'agent_task') return '';
  const ictx = interpolationContext(s.run, steps);
  const instr = interpolate(node.data.instructions, ictx).text.trim();
  let taskObj = '';
  if (s.step.taskId) { const [t] = await s.ctx.db.select({ o: schema.tasks.objective }).from(schema.tasks).where(eq(schema.tasks.id, s.step.taskId)); taskObj = (t?.o ?? '').trim(); }
  const parts = [instr || node.data.title];
  if (taskObj && taskObj !== instr && taskObj !== node.data.title) parts.push(`Task objective: ${taskObj}`);
  if (node.data.expectedDeliverable) parts.push(`Expected deliverable: ${node.data.expectedDeliverable}`);
  return parts.join('\n\n');
}

async function agentLoop(s: Session): Promise<void> {
  const { ctx, node, agent } = s;
  if (node.type !== 'agent_task' || !agent) return;
  const maxIter = Math.min(agent.maxIterations, node.data.maxIterations ?? agent.maxIterations);
  for (;;) {
    const st = await loadStep(ctx.db, s.step.id);
    if (!st || st.status !== 'running') return;
    const cp = cpOf(st.checkpoint);
    const cur: Session = { ...s, step: st };
    if (cp.pendingApproval) { if ((await processApprovalOutcome(cur)) === 'stop') return; continue; }
    if (cp.pending) { if ((await processPendingTool(cur, cp.pending)) === 'stop') return; continue; }
    if ((cp.iteration ?? 0) >= maxIter) {
      await ctx.db.transaction(async (tx) => {
        const L = await lockRunAndStep(tx, s.run.id, st.id); if (!L) return;
        await failStepTx(tx, L.run, L.step, `exceeded maxIterations (${maxIter}) without a final answer`);
      });
      return;
    }
    if ((await modelIteration(cur, cp)) === 'stop') return;
  }
}

function simOptions(run: WorkflowRun): ProviderRequest['simulation'] {
  if (!run.simulated) return undefined;
  const o = run.simulationOptions ?? {};
  return {
    ...(typeof o.scenario === 'string' ? { scenario: o.scenario } : {}), ...(typeof o.failTransientTimes === 'number' ? { failTransientTimes: o.failTransientTimes } : {}),
    ...(o.malformed === true ? { malformed: true } : {}), ...(typeof o.latencyMs === 'number' ? { latencyMs: o.latencyMs } : {}),
  };
}

type IterationOutcome = 'continue' | 'stop';

async function modelIteration(s: Session, cp0: StepCheckpoint): Promise<IterationOutcome> {
  const { ctx, run, node, agent } = s; const step = s.step;
  if (node.type !== 'agent_task' || !agent) return 'stop';
  let cp = cp0;
  const iteration = (cp.iteration ?? 0) + 1;

  const fail = async (msg: string): Promise<'stop'> => {
    await ctx.db.transaction(async (tx) => { const L = await lockRunAndStep(tx, run.id, step.id); if (L) await failStepTx(tx, L.run, L.step, msg); });
    return 'stop';
  };

  // ---- provider + pricing (a missing live provider / price is a typed, non-retryable failure; never a silent fallback)
  let provider: LLMProvider;
  try { provider = resolveProviderFor(ctx, run); } catch (e) { return fail(`provider unavailable: ${errMsg(e)}`); }
  const model = modelFor(run.providerName, agent);
  let price: Awaited<ReturnType<typeof getPriceTable>>;
  try { price = await getPriceTable(ctx.db, run.providerName, model); } catch (e) { return fail(`model pricing unavailable: ${errMsg(e)}`); }

  // ---- context: upstream outputs, memory (untrusted data), tools
  const steps = await ctx.db.select().from(schema.runSteps).where(eq(schema.runSteps.runId, run.id));
  const objective = await composeObjective(s, steps);
  const agentRows = await ctx.db.select({ id: schema.agents.id, name: schema.agents.name }).from(schema.agents).where(eq(schema.agents.workspaceId, run.workspaceId));
  const agentName = new Map(agentRows.map((a) => [a.id, a.name] as const));
  const byNode = new Map(steps.map((x) => [x.nodeId, x] as const));
  const upstream = workAncestors(s.graph, step.nodeId).map((id) => byNode.get(id)!).filter((x) => x && x.status === 'completed' && isObj(x.output))
    .map((x) => { const o = x.output as Record<string, unknown>; return { stepId: x.id, agentName: x.agentId ? agentName.get(x.agentId) : undefined, text: clip(String(o.text ?? o.summary ?? ''), 12_000), ...(isObj(o.data) ? { data: o.data } : {}) }; });

  if (!cp.memoryLoaded) {
    const q = memoryQuery(objective);
    const page = q ? await searchMemory(ctx.db, { workspaceId: run.workspaceId, agentId: agent.id, runId: run.id, stepId: step.id, taskId: step.taskId, actorLabel: `agent:${agent.name}`, simulated: run.simulated }, { query: q, limit: 5 }) : { items: [] };
    cp = { ...cp, memoryLoaded: true, memory: page.items.map((m) => ({ id: m.id, title: m.title, content: clip(m.content, 1500), author: m.authorLabel })) };
    await ctx.db.update(schema.runSteps).set({ checkpoint: cp, updatedAt: new Date() }).where(eq(schema.runSteps.id, step.id));
  }
  const req: ProviderRequest = {
    workspaceId: run.workspaceId, runId: run.id, stepId: step.id, attempt: step.attempt, iteration,
    agent: { id: agent.id, name: agent.name, role: agent.role, instructions: agent.systemInstructions, model, maxOutputTokens: agent.maxOutputTokens },
    objective, upstream,
    memory: toProviderMemory((cp.memory ?? []).map((m) => ({ id: m.id, title: m.title, content: m.content, authorLabel: m.author ?? null }))),
    toolResults: (cp.toolResults ?? []).map((t) => ({ tool: t.tool, input: t.input, output: t.output })),
    tools: listToolSpecs([...s.allowedTools]), maxOutputTokens: agent.maxOutputTokens, simulation: simOptions(run),
  };
  const estIn = provider.estimateInputTokens(req);
  const resKey = `step:${step.id}:attempt:${step.attempt}:iter:${iteration}:model`;

  // ---- BUDGET: reserve before any spend, re-checking run status in the same transaction
  type Reserved = { kind: 'reserved'; reservationId: string } | { kind: 'blocked' } | { kind: 'aborted' };
  const reserved = await ctx.db.transaction(async (tx): Promise<Reserved> => {
    const L = await lockRunAndStep(tx, run.id, step.id);
    if (!L) return { kind: 'aborted' };
    const r = await reserve(tx, {
      workspaceId: run.workspaceId, runId: run.id, stepId: step.id, agentId: agent.id, workflowId: run.workflowId, taskId: step.taskId,
      purpose: `model:${model}`, estInputTokens: estIn, maxOutputTokens: agent.maxOutputTokens, price, idempotencyKey: resKey, simulated: run.simulated,
    });
    if (!r.ok) { await blockStepTx(tx, L.run, L.step, { budgetName: r.blocked.name, requestedMicro: r.requestedMicro, remainingMicro: r.blocked.remainingMicro }); return { kind: 'blocked' }; }
    await emit(tx, L.run, 'MODEL_CALL_STARTED', { stepId: step.id, agentId: agent.id, taskId: step.taskId, payload: { iteration, model } });
    return { kind: 'reserved', reservationId: r.reservationId };
  });
  if (reserved.kind !== 'reserved') return 'stop'; // blocked => the provider is NEVER called; aborted => run cancelled/paused

  // ---- provider call (timeout enforced even when the provider ignores the abort signal)
  const ac = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutMs = ctx.modelTimeoutMs ?? 60_000;
  const timeout = new Promise<never>((_, rej) => { timer = setTimeout(() => { ac.abort(); rej(new ProviderError('timeout', `model call timed out after ${timeoutMs}ms`, true)); }, timeoutMs); timer.unref?.(); });
  timeout.catch(() => undefined);
  let resp: ProviderResponse | null = null; let perr: ProviderError | null = null;
  try {
    resp = await Promise.race([provider.generate({ ...req, signal: ac.signal }), timeout]);
  } catch (e) {
    perr = e instanceof ProviderError ? e : new ProviderError('fatal', `provider failure: ${errMsg(e)}`, false);
  } finally { if (timer) clearTimeout(timer); }

  if (resp) { const r = await finishModelCall(s, cp, reserved.reservationId, price, iteration, resp); return r; }
  return handleProviderError(s, reserved.reservationId, price, iteration, perr!);
}

/** Settle + persist the iteration atomically: usage, cost, events, then the validated action (final | tool_call). */
async function finishModelCall(s: Session, cp: StepCheckpoint, reservationId: string, price: { inputPerMTokMicro: number; outputPerMTokMicro: number }, iteration: number, resp: ProviderResponse): Promise<IterationOutcome> {
  const { ctx, run, agent } = s; const step = s.step;
  const outcome = await ctx.db.transaction(async (tx): Promise<IterationOutcome | { retry: ProviderError }> => {
    const L = await lockRunAndStep(tx, run.id, step.id);
    if (!L) { // cancelled / paused concurrently: record the spend if still possible, persist nothing else
      try { await settle(tx, reservationId, { inputTokens: resp.usage.inputTokens, outputTokens: resp.usage.outputTokens, providerReported: resp.usage.providerReported, price }); } catch { /* reservation already released by cancelRun */ }
      return 'stop';
    }
    const settled = await settle(tx, reservationId, { inputTokens: resp.usage.inputTokens, outputTokens: resp.usage.outputTokens, providerReported: resp.usage.providerReported, price });
    // fencing: a zombie worker whose lease expired may deliver a result for an iteration another worker already recorded
    // (settle is idempotent, so the money is not double counted); it must not write usage, events or the checkpoint again
    if ((cpOf(L.step.checkpoint).iteration ?? 0) >= iteration) return 'stop';
    const cost = settled.settledMicro;
    await addStepUsage(tx, step.id, { inputTokens: resp.usage.inputTokens, outputTokens: resp.usage.outputTokens, costMicro: cost });
    await emit(tx, L.run, 'MODEL_CALL_COMPLETED', { stepId: step.id, agentId: agent!.id, taskId: step.taskId, payload: { iteration, inputTokens: resp.usage.inputTokens, outputTokens: resp.usage.outputTokens, costMicro: cost, providerReported: resp.usage.providerReported, model: resp.model } });
    await emit(tx, L.run, 'COST_RECORDED', { stepId: step.id, agentId: agent!.id, taskId: step.taskId, payload: { costMicro: cost, inputTokens: resp.usage.inputTokens, outputTokens: resp.usage.outputTokens, runCostMicro: await runCostMicro(tx, run.id), simulatedCost: run.simulated } });

    const parsed = AgentActionSchema.safeParse(stripNul(resp.action));
    const baseCp: StepCheckpoint = { ...cpOf(L.step.checkpoint), iteration, attemptOpen: true };
    if (!parsed.success) {
      const msg = `model returned an invalid action: ${parsed.error.issues.slice(0, 3).map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ')}`;
      await scheduleRetryOrFail(tx, ctx, L.run, await writeCheckpoint(tx, step.id, baseCp), new ProviderError('malformed_output', msg, true));
      return 'stop';
    }
    // the model chooses this string: bound it before it is stored/evented (an over-long name can never match a registry tool anyway)
    const action = parsed.data.kind === 'tool_call' ? { ...parsed.data, tool: clip(parsed.data.tool, 120) } : parsed.data;
    if (action.kind === 'final') {
      const updated = await writeCheckpoint(tx, step.id, baseCp);
      await completeStepTx(tx, L.run, updated, { summary: action.output.summary, text: action.output.text, ...(action.output.data ? { data: boundJson(action.output.data, 20_000) } : {}) });
      return 'stop';
    }
    const tcRef = await ensureToolCall(tx, L.run, L.step, agent!.id, { tool: action.tool, input: action.input, iteration });
    await writeCheckpoint(tx, step.id, { ...baseCp, pending: { iteration, toolCallId: tcRef.id, tool: action.tool, input: action.input } });
    return 'continue';
  });
  if (typeof outcome === 'object') return 'stop';
  return outcome;
}

/** A provider failure: settle carried usage (spend that really happened) or release; then bounded retry with backoff, or fail. */
async function handleProviderError(s: Session, reservationId: string, price: { inputPerMTokMicro: number; outputPerMTokMicro: number }, iteration: number, e: ProviderError): Promise<IterationOutcome> {
  const { ctx, run, agent } = s; const step = s.step;
  await ctx.db.transaction(async (tx) => {
    const L = await lockRunAndStep(tx, run.id, step.id);
    const closeReservation = async () => {
      try {
        if (e.usage) {
          const r = await settle(tx, reservationId, { inputTokens: e.usage.inputTokens, outputTokens: e.usage.outputTokens, providerReported: e.usage.providerReported, price });
          if (L && r.settledMicro > 0) {
            await addStepUsage(tx, step.id, { inputTokens: e.usage.inputTokens, outputTokens: e.usage.outputTokens, costMicro: r.settledMicro });
            await emit(tx, L.run, 'COST_RECORDED', { stepId: step.id, agentId: agent!.id, taskId: step.taskId, payload: { costMicro: r.settledMicro, inputTokens: e.usage.inputTokens, outputTokens: e.usage.outputTokens, runCostMicro: await runCostMicro(tx, run.id), failedCall: e.code } });
          }
        } else await release(tx, reservationId, `provider error: ${e.code}`);
      } catch { /* already closed by cancelRun */ }
    };
    await closeReservation();
    if (!L) return;
    const [fresh] = await tx.select().from(schema.runSteps).where(eq(schema.runSteps.id, step.id));
    await scheduleRetryOrFail(tx, ctx, L.run, fresh!, e);
  });
  void iteration;
  return 'stop';
}

/** Retryable error and attempts left => RETRY_SCHEDULED + delayed job (attempt closed); otherwise STEP_FAILED. */
async function scheduleRetryOrFail(tx: import('@nexora/database').DbOrTx, ctx: EngineContext, run: WorkflowRun, step: RunStep, e: ProviderError): Promise<void> {
  const { baseMs, maxAttempts } = retryOf(ctx);
  const msg = `${e.code}: ${e.message}`;
  if (e.retryable && step.attempt < maxAttempts) {
    const delayMs = backoffMs(step.attempt, baseMs);
    const runAt = new Date(nowOf(ctx).getTime() + delayMs);
    const cp = cpOf(step.checkpoint);
    const u = await writeCheckpoint(tx, step.id, { ...cp, attemptOpen: false, lastError: clip(msg, 500) }, { status: 'ready', nextAttemptAt: runAt, error: clip(msg, 500) });
    await moveTask(tx, step.taskId, 'queued');
    await emit(tx, run, 'RETRY_SCHEDULED', { stepId: step.id, agentId: step.agentId, taskId: step.taskId, payload: { attempt: step.attempt, nextAttempt: step.attempt + 1, delayMs, error: clip(msg, 300), code: e.code } });
    await enqueueStepJob(tx, u, runAt);
    return;
  }
  await failStepTx(tx, run, step, `${msg}${e.retryable ? ` (gave up after ${step.attempt} attempt${step.attempt === 1 ? '' : 's'})` : ''}`);
}

export { enqueueAdvance, inArray };
export type { FlowResult };
