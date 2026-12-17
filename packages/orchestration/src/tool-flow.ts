import { and, eq, schema, type DbOrTx, type RunStep, type WorkflowRun } from '@nexora/database';
import { canonicalJson, type PolicyDecision, type ToolDefinition } from '@nexora/contracts';
import { TOOL_REGISTRY, executeTool } from '@nexora/agents';
import { release, reserve, settle } from '@nexora/budget-engine';
import { computeActionHash, consumeApproval, createApproval, evaluate } from '@nexora/policy-engine';
import { searchMemory, writeMemory, type MemoryCtx } from '@nexora/memory';
import { emit } from './events';
import { interpolate, interpolateValue } from './interpolate';
import { interpolationContext } from './advance';
import { prepareToolInput } from './tool-input';
import { workAncestors } from './ready';
import { moveTask } from './task-service';
import { pauseRun, reconcilePause } from './runs';
import { enqueueStepJob } from './step-jobs';
import {
  addStepUsage, blockStepTx, completeStepTx, failStepTx, lockRunAndStep, runCostMicro, writeCheckpoint, type FlowResult, type Session,
} from './step-common';
import { cpOf, nowOf, type PendingToolCall, type StepCheckpoint, type ToolResultEntry } from './types';
import { boundJson, clip, errMsg, isObj, preview } from './util';

export type ToolMode = 'agent' | 'node';
const ZERO_PRICE = { inputPerMTokMicro: 0, outputPerMTokMicro: 0 };

/** Insert (idempotently) the tool_calls row for a requested call and emit TOOL_CALL_REQUESTED. */
export async function ensureToolCall(tx: DbOrTx, run: WorkflowRun, step: RunStep, agentId: string, p: { tool: string; input: unknown; iteration: number }): Promise<{ id: string; created: boolean }> {
  const actionHash = computeActionHash({ kind: 'tool_call', runId: run.id, stepId: step.id, tool: p.tool, params: p.input });
  const gen = cpOf(step.checkpoint).generation ?? 0;
  const key = `step:${step.id}${gen ? `:g${gen}` : ''}:iter:${p.iteration}:tool:${p.tool}:${actionHash}`;
  const [ins] = await tx.insert(schema.toolCalls).values({
    runId: run.id, stepId: step.id, agentId, toolName: p.tool, input: boundJson(p.input, 20_000), status: 'requested', actionHash, idempotencyKey: key,
  }).onConflictDoNothing().returning({ id: schema.toolCalls.id });
  if (ins) {
    await emit(tx, run, 'TOOL_CALL_REQUESTED', { stepId: step.id, agentId, taskId: step.taskId, payload: { toolCallId: ins.id, tool: p.tool, inputPreview: preview(p.input) } });
    return { id: ins.id, created: true };
  }
  const [ex] = await tx.select({ id: schema.toolCalls.id }).from(schema.toolCalls).where(eq(schema.toolCalls.idempotencyKey, key));
  return { id: ex!.id, created: false };
}

function describeOutput(output: unknown): { summary: string; text: string } {
  const text = isObj(output) || Array.isArray(output) ? JSON.stringify(output, null, 2) : String(output ?? '');
  return { summary: clip(text.replace(/\s+/g, ' '), 300), text: clip(text, 8000) };
}

/** Result of a tool attempt as the agent sees it (an error is data fed back, never an exception). */
function asToolResult(tool: string, input: unknown, ok: boolean, output: unknown, error?: string): ToolResultEntry {
  return { tool, input: boundJson(input, 4000), output: ok ? boundJson(output, 12_000) : { error: clip(error ?? 'tool failed', 600) } };
}

/** Record the outcome in the checkpoint (agent mode: feed back + clear pending) or finish the step (node mode). Caller holds run+step locks. */
async function applyOutcome(tx: DbOrTx, s: Session, run: WorkflowRun, step: RunStep, mode: ToolMode, o: {
  ok: boolean; tool: string; input: unknown; output?: unknown; error?: string; nodeSummary?: string;
}): Promise<void> {
  const cp = cpOf(step.checkpoint);
  const next: StepCheckpoint = { ...cp, pending: null, pendingApproval: null };
  if (o.ok && isObj(o.output) && typeof o.output.artifactId === 'string') {
    next.artifacts = [...(cp.artifacts ?? []), { artifactId: o.output.artifactId, kind: String(o.output.kind ?? 'artifact'), title: String(o.output.title ?? '') }];
  }
  if (mode === 'agent') {
    next.toolResults = [...(cp.toolResults ?? []), asToolResult(o.tool, cp.pending ? (cp.pending.rawInput ?? cp.pending.input) : o.input, o.ok, o.output, o.error)];
    await writeCheckpoint(tx, step.id, next);
    return;
  }
  const updated = await writeCheckpoint(tx, step.id, next);
  if (o.ok) {
    const d = describeOutput(o.output);
    await completeStepTx(tx, run, updated, { summary: o.nodeSummary ?? `${o.tool} completed: ${d.summary}`, text: d.text, data: isObj(o.output) ? o.output : { value: o.output } });
  } else await failStepTx(tx, run, updated, o.error ?? 'tool failed');
}

async function denyCall(tx: DbOrTx, s: Session, run: WorkflowRun, step: RunStep, mode: ToolMode, tcId: string, p: PendingToolCall, reasons: string[], decision: 'deny' | null, status: 'denied' | 'failed'): Promise<FlowResult> {
  await tx.update(schema.toolCalls).set({ status, decision, decisionReasons: reasons, error: clip(reasons.join('; '), 1000), completedAt: new Date() }).where(eq(schema.toolCalls.id, tcId));
  await emit(tx, run, 'TOOL_CALL_DENIED', { stepId: step.id, agentId: step.agentId, taskId: step.taskId, payload: { toolCallId: tcId, tool: p.tool, reasons } });
  await applyOutcome(tx, s, run, step, mode, { ok: false, tool: p.tool, input: p.input, error: `denied: ${reasons.join('; ')}` });
  return mode === 'agent' ? 'continue' : 'stop';
}

async function approvalContext(tx: DbOrTx, s: Session, run: WorkflowRun, step: RunStep) {
  const steps = await tx.select().from(schema.runSteps).where(eq(schema.runSteps.runId, run.id));
  const ictx = interpolationContext(run, steps);
  let taskObjective = '';
  if (step.taskId) { const [t] = await tx.select({ o: schema.tasks.objective }).from(schema.tasks).where(eq(schema.tasks.id, step.taskId)); taskObjective = t?.o ?? ''; }
  const upstream = workAncestors(s.graph, step.nodeId).map((id) => ictx.steps[id]).filter(Boolean).map((v) => clip(String(v!.summary ?? v!.text ?? ''), 400));
  return { taskObjective, upstreamSummary: upstream.join(' | ') };
}

/** Does the step's current attempt number apply a "node" or "agent" tool flow. */
export const modeOf = (s: Session): ToolMode => (s.node.type === 'agent_task' ? 'agent' : 'node');

/**
 * Process ONE pending tool call (from the model or from a tool_action / approval node) in a single transaction:
 * authorise (allowlist + policy) -> [approval request | budget reserve -> validated execution -> settle] -> record.
 * The run row is locked and its status re-checked first, so a cancelled run never executes a tool or persists a result.
 */
export async function processPendingTool(s: Session, pending: PendingToolCall): Promise<FlowResult> {
  const { ctx } = s; const mode = modeOf(s); const force = s.node.type === 'approval';
  return ctx.db.transaction(async (tx): Promise<FlowResult> => {
    const L = await lockRunAndStep(tx, s.run.id, s.step.id);
    if (!L) return 'stop';
    const { run, step } = L;
    const cp = cpOf(step.checkpoint);
    if (cp.pendingApproval) return 'continue'; // handled by the approval-outcome path
    if (!cp.pending || cp.pending.toolCallId !== pending.toolCallId) return 'continue';
    const [tc] = await tx.select().from(schema.toolCalls).where(eq(schema.toolCalls.id, pending.toolCallId)).for('update');
    if (!tc) return 'stop';
    const agent = s.agent!;

    if (tc.status === 'completed') { // replay after a crash that lost the checkpoint write: reuse, never re-execute
      await applyOutcome(tx, s, run, step, mode, { ok: true, tool: tc.toolName, input: tc.input, output: tc.output });
      return mode === 'agent' ? 'continue' : 'stop';
    }
    const def: ToolDefinition | undefined = TOOL_REGISTRY.get(pending.tool);
    if (!def) return denyCall(tx, s, run, step, mode, tc.id, pending, [`unknown tool "${clip(pending.tool, 60)}"`], 'deny', 'denied');

    const prepared = await prepareToolInput(tx, def, pending.input, { runId: run.id, lenient: run.simulated || mode === 'node' });
    // authorisation FIRST for tools the agent may not use at all (model text can never widen permissions)
    let decision: PolicyDecision = await evaluate(tx, { workspaceId: run.workspaceId, agent: { id: agent.id, status: agent.status, allowedTools: s.allowedTools }, tool: def, input: pending.input, runId: run.id, stepId: step.id });
    if (decision.decision === 'deny') return denyCall(tx, s, run, step, mode, tc.id, pending, decision.reasons, 'deny', 'denied');
    if (!prepared.ok) return denyCall(tx, s, run, step, mode, tc.id, pending, [prepared.error], null, 'failed');
    const input = prepared.input;
    if (force && decision.decision === 'allow') decision = { decision: 'require_approval', reasons: ['workflow approval node: a human must approve this exact action'], riskLevel: s.node.type === 'approval' ? s.node.data.riskLevel : def.risk, riskCategory: s.node.type === 'approval' ? s.node.data.riskCategory : def.riskCategory };

    if (decision.decision === 'require_approval') {
      const actx = await approvalContext(tx, s, run, step);
      const node = s.node;
      const expiresAt = node.type === 'approval' && node.data.expiresInMinutes ? new Date(nowOf(ctx).getTime() + node.data.expiresInMinutes * 60_000) : undefined;
      const approval = await createApproval(tx, {
        workspaceId: run.workspaceId, runId: run.id, stepId: step.id, taskId: step.taskId, requestingAgentId: agent.id,
        title: node.type === 'approval' ? node.data.title : `${agent.name} requests ${def.name}`,
        tool: def.name, params: input, riskLevel: decision.riskLevel, riskCategory: decision.riskCategory,
        estimatedCostMicro: def.costMicro, affectedResources: [`tool:${def.name}`, `run:${run.id}`, `step:${step.nodeId}`], expiresAt, now: nowOf(ctx),
        context: {
          taskObjective: actx.taskObjective, upstreamSummary: actx.upstreamSummary, estimatedCostMicro: def.costMicro, agentName: agent.name,
          nodeId: step.nodeId, reasons: decision.reasons, toolDescription: def.description, runName: run.name,
          ...(node.type === 'approval' ? { description: node.data.description } : {}),
        },
      });
      await tx.update(schema.toolCalls).set({
        status: 'awaiting_approval', decision: 'require_approval', decisionReasons: decision.reasons, approvalId: approval.id, input: boundJson(input, 20_000), actionHash: approval.actionHash,
      }).where(eq(schema.toolCalls.id, tc.id));
      const next: StepCheckpoint = { ...cp, pending: { ...pending, input, rawInput: pending.rawInput ?? pending.input }, pendingApproval: { approvalId: approval.id, toolCallId: tc.id, tool: def.name, iteration: pending.iteration } };
      await writeCheckpoint(tx, step.id, next, { status: 'awaiting_approval' });
      await moveTask(tx, step.taskId, 'awaiting_approval');
      await pauseRun(tx, run, 'approval');
      return 'stop';
    }

    // ---- allowed: execute now ----
    await tx.update(schema.toolCalls).set({ decision: 'allow', decisionReasons: decision.reasons, input: boundJson(input, 20_000), actionHash: computeActionHash({ kind: 'tool_call', runId: run.id, stepId: step.id, tool: def.name, params: input }) }).where(eq(schema.toolCalls.id, tc.id));
    return executeAndRecord(tx, s, run, step, mode, tc.id, def, input, pending, null);
  });
}

/**
 * Charge the fixed tool cost (reserve), execute the VALIDATED input, settle/release, record tool_calls + events + checkpoint.
 * `approval` (when given) is consumed atomically right before execution (after the reservation succeeded).
 */
async function executeAndRecord(
  tx: DbOrTx, s: Session, run: WorkflowRun, step: RunStep, mode: ToolMode, tcId: string, def: ToolDefinition, input: Record<string, unknown>,
  pending: PendingToolCall, approval: { id: string; actionHash: string; decidedBy: string | null } | null,
): Promise<FlowResult> {
  const agent = s.agent!;
  let reservationId: string | null = null;
  if (def.costMicro > 0) {
    const [tc0] = await tx.select({ key: schema.toolCalls.idempotencyKey }).from(schema.toolCalls).where(eq(schema.toolCalls.id, tcId));
    const res = await reserve(tx, {
      workspaceId: run.workspaceId, runId: run.id, stepId: step.id, agentId: agent.id, workflowId: run.workflowId, taskId: step.taskId,
      purpose: `tool:${def.name}`, estInputTokens: 0, maxOutputTokens: 0, price: ZERO_PRICE, extraMicro: def.costMicro, idempotencyKey: `${tc0!.key}:cost`, simulated: run.simulated,
    });
    if (!res.ok) { await blockStepTx(tx, run, step, { budgetName: res.blocked.name, requestedMicro: res.requestedMicro, remainingMicro: res.blocked.remainingMicro }); return 'stop'; }
    reservationId = res.reservationId;
  }
  if (approval) {
    const ok = await consumeApproval(tx, approval.id, approval.actionHash);
    if (!ok) { // already consumed elsewhere: never execute twice
      if (reservationId) await release(tx, reservationId, 'approval already consumed');
      await tx.update(schema.toolCalls).set({ status: 'failed', error: 'approval already consumed', completedAt: new Date() }).where(eq(schema.toolCalls.id, tcId));
      await applyOutcome(tx, s, run, step, mode, { ok: false, tool: def.name, input, error: 'approval was already consumed' });
      return mode === 'agent' ? 'continue' : 'stop';
    }
  }
  const result = await executeTool(tx, { tool: def.name, input, ctx: { workspaceId: run.workspaceId, runId: run.id, stepId: step.id, taskId: step.taskId, agentId: agent.id, simulated: run.simulated } });
  let cost = 0;
  if (reservationId) {
    if (result.ok) cost = (await settle(tx, reservationId, { inputTokens: 0, outputTokens: 0, providerReported: false, price: ZERO_PRICE, extraMicro: def.costMicro })).settledMicro;
    else await release(tx, reservationId, `tool ${def.name} failed`);
  }
  if (cost > 0) {
    await addStepUsage(tx, step.id, { inputTokens: 0, outputTokens: 0, costMicro: cost });
    await emit(tx, run, 'COST_RECORDED', { stepId: step.id, agentId: agent.id, taskId: step.taskId, payload: { costMicro: cost, inputTokens: 0, outputTokens: 0, runCostMicro: await runCostMicro(tx, run.id), purpose: `tool:${def.name}` } });
  }
  await tx.update(schema.toolCalls).set(result.ok
    ? { status: 'completed', output: boundJson(result.output, 30_000), durationMs: result.durationMs, costMicro: cost, completedAt: new Date(), error: null }
    : { status: 'failed', error: clip(result.error, 1000), durationMs: result.durationMs, completedAt: new Date() }).where(eq(schema.toolCalls.id, tcId));
  await emit(tx, run, 'TOOL_CALL_COMPLETED', { stepId: step.id, agentId: agent.id, taskId: step.taskId, payload: {
    toolCallId: tcId, tool: def.name, outputPreview: result.ok ? preview(result.output) : `ERROR: ${clip(result.error, 300)}`, durationMs: result.durationMs, ok: result.ok, ...(cost ? { costMicro: cost } : {}),
  } });
  const [fresh] = await tx.select().from(schema.runSteps).where(eq(schema.runSteps.id, step.id));
  await applyOutcome(tx, s, run, fresh!, mode, result.ok
    ? { ok: true, tool: def.name, input, output: result.output, nodeSummary: approval ? `Approved by ${approval.decidedBy ?? 'a reviewer'}; executed ${def.name}` : undefined }
    : { ok: false, tool: def.name, input, error: result.error });
  return mode === 'agent' ? 'continue' : 'stop';
}

/**
 * The step is RUNNING again after a human decision (resume job). Applies the decision exactly once:
 *  approved  -> reserve tool cost, consume approval (atomic), execute EXACTLY the stored proposed tool + params, complete the call
 *  otherwise -> the tool never executes; tool_call 'rejected'; agent steps get the rejection as a tool result, nodes fail the step.
 */
export async function processApprovalOutcome(s: Session): Promise<FlowResult> {
  const mode = modeOf(s);
  return s.ctx.db.transaction(async (tx): Promise<FlowResult> => {
    const L = await lockRunAndStep(tx, s.run.id, s.step.id);
    if (!L) return 'stop';
    const { run, step } = L; const cp = cpOf(step.checkpoint);
    const pa = cp.pendingApproval; if (!pa) return 'continue';
    const [a] = await tx.select().from(schema.approvalRequests).where(eq(schema.approvalRequests.id, pa.approvalId));
    const [tc] = await tx.select().from(schema.toolCalls).where(eq(schema.toolCalls.id, pa.toolCallId)).for('update');
    if (!a || !tc) { await failStepTx(tx, run, step, 'approval record missing'); return 'stop'; }
    if (a.status === 'pending') { // not decided yet: go back to waiting (nothing runs)
      await writeCheckpoint(tx, step.id, cp, { status: 'awaiting_approval' }); await pauseRun(tx, run, 'approval'); return 'stop';
    }
    const input = (isObj(a.proposedParams) ? a.proposedParams : {}) as Record<string, unknown>;
    const pend: PendingToolCall = cp.pending ?? { iteration: pa.iteration, toolCallId: tc.id, tool: a.proposedTool, input };

    if (a.status !== 'approved') {
      const why = a.status === 'rejected' ? 'rejected' : a.status === 'changes_requested' ? 'changes_requested' : a.status === 'expired' ? 'expired' : a.status;
      const comment = a.decisionComment ? ` (${clip(a.decisionComment, 300)})` : '';
      await tx.update(schema.toolCalls).set({ status: 'rejected', error: `approval ${why}${comment}`, completedAt: new Date() }).where(eq(schema.toolCalls.id, tc.id));
      await emit(tx, run, 'TOOL_CALL_DENIED', { stepId: step.id, agentId: step.agentId, taskId: step.taskId, payload: { toolCallId: tc.id, tool: a.proposedTool, reasons: [`approval ${why}${comment}`], approvalId: a.id } });
      if (mode === 'agent') {
        await applyOutcome(tx, s, run, step, mode, { ok: false, tool: a.proposedTool, input, error: `a human reviewer ${why === 'changes_requested' ? 'requested changes instead of approving' : why === 'expired' ? 'did not respond in time (approval expired)' : 'REJECTED this action'}${comment}. The action was NOT performed; finish without it.` });
        return 'continue';
      }
      await applyOutcome(tx, s, run, step, mode, { ok: false, tool: a.proposedTool, input, error: `approval_${why === 'expired' ? 'expired' : why === 'changes_requested' ? 'changes_requested' : 'rejected'}` });
      return 'stop';
    }

    // approved: integrity (the stored operation must still hash to what was approved)
    const expected = computeActionHash({ kind: a.kind, runId: a.runId, stepId: a.stepId, tool: a.proposedTool, params: a.proposedParams });
    const def = TOOL_REGISTRY.get(a.proposedTool);
    if (expected !== a.actionHash || tc.actionHash !== a.actionHash || !def || canonicalJson(tc.input) !== canonicalJson(a.proposedParams)) {
      await tx.update(schema.toolCalls).set({ status: 'failed', error: 'approved operation failed integrity verification', completedAt: new Date() }).where(eq(schema.toolCalls.id, tc.id));
      await applyOutcome(tx, s, run, step, mode, { ok: false, tool: a.proposedTool, input, error: 'approved operation failed integrity verification; nothing was executed' });
      return mode === 'agent' ? 'continue' : 'stop';
    }
    if (tc.status === 'completed') { await applyOutcome(tx, s, run, step, mode, { ok: true, tool: tc.toolName, input, output: tc.output }); return mode === 'agent' ? 'continue' : 'stop'; }
    return executeAndRecord(tx, s, run, step, mode, tc.id, def, input, pend, { id: a.id, actionHash: a.actionHash, decidedBy: a.decidedBy });
  });
}

/* ------------------------------------------------------------------ node flows */

/** tool_action / approval node: build the (interpolated) call once, persist it as the pending call, then process it. */
export async function startNodeToolCall(s: Session): Promise<FlowResult> {
  const { ctx, node } = s;
  if (node.type !== 'tool_action' && node.type !== 'approval') return 'stop';
  const created = await ctx.db.transaction(async (tx): Promise<'ready' | 'stop'> => {
    const L = await lockRunAndStep(tx, s.run.id, s.step.id);
    if (!L) return 'stop';
    const { run, step } = L; const cp = cpOf(step.checkpoint);
    if (cp.pending || cp.pendingApproval) return 'ready';
    const agent = s.agent;
    if (!agent) { await failStepTx(tx, run, step, node.type === 'approval' ? 'approval node has no requesting agent' : 'node has no agent'); return 'stop'; }
    const steps = await tx.select().from(schema.runSteps).where(eq(schema.runSteps.runId, run.id));
    const ictx = interpolationContext(run, steps);
    const tool = node.type === 'tool_action' ? node.data.toolName : node.data.proposedTool;
    const raw = node.type === 'tool_action' ? node.data.input : node.data.proposedInput;
    const { value, unresolved } = interpolateValue(raw, ictx);
    if (unresolved.some((u) => u.startsWith('steps.'))) { /* left visible by design; validation below decides */ }
    const tcRef = await ensureToolCall(tx, run, step, agent.id, { tool, input: value, iteration: 0 });
    await writeCheckpoint(tx, step.id, { ...cp, iteration: 0, pending: { iteration: 0, toolCallId: tcRef.id, tool, input: value } });
    return 'ready';
  });
  if (created === 'stop') return 'stop';
  const st = await ctx.db.select().from(schema.runSteps).where(eq(schema.runSteps.id, s.step.id));
  const cp = cpOf(st[0]?.checkpoint);
  if (cp.pendingApproval) return processApprovalOutcome(s);
  if (!cp.pending) return 'stop';
  return processPendingTool(s, cp.pending);
}

/** memory_action node: read via searchMemory / write via writeMemory with the agent as actor (visibility rules + events from the memory service). */
export async function runMemoryNode(s: Session): Promise<FlowResult> {
  const { ctx, node } = s;
  if (node.type !== 'memory_action') return 'stop';
  await ctx.db.transaction(async (tx) => {
    const L = await lockRunAndStep(tx, s.run.id, s.step.id);
    if (!L) return;
    const { run, step } = L; const agent = s.agent;
    if (!agent) { await failStepTx(tx, run, step, 'memory node has no agent'); return; }
    const steps = await tx.select().from(schema.runSteps).where(eq(schema.runSteps.runId, run.id));
    const ictx = interpolationContext(run, steps);
    const mctx: MemoryCtx = { workspaceId: run.workspaceId, agentId: agent.id, runId: run.id, stepId: step.id, taskId: step.taskId, actorLabel: `agent:${agent.name}`, simulated: run.simulated };
    try {
      if (node.data.operation === 'read') {
        const q = interpolate(node.data.query ?? '', ictx).text.trim();
        const page = await searchMemory(tx, mctx, { query: q || undefined, tags: node.data.tags.length ? node.data.tags : undefined, limit: 10 });
        const text = page.items.length ? page.items.map((m) => `- ${m.title}: ${clip(m.content.replace(/\s+/g, ' '), 300)}`).join('\n') : 'No matching memory entries visible to this agent.';
        await completeStepTx(tx, run, step, { summary: `Read ${page.items.length} memory entr${page.items.length === 1 ? 'y' : 'ies'}${q ? ` for "${clip(q, 60)}"` : ''}`, text, data: { hits: page.items.length, memoryIds: page.items.map((m) => m.id), query: q || null } });
      } else {
        const title = interpolate(node.data.title ?? node.label ?? 'Workflow note', ictx).text.slice(0, 200) || 'Workflow note';
        const content = interpolate(node.data.content ?? '', ictx).text.slice(0, 20_000);
        if (!content.trim()) { await failStepTx(tx, run, step, 'memory write has no content'); return; }
        const r = await writeMemory(tx, mctx, { title, content, tags: node.data.tags, visibility: 'workspace', source: `workflow:${run.id}` });
        await completeStepTx(tx, run, step, { summary: r.duplicateOf ? `Memory already existed (${r.duplicateOf})` : `Wrote memory "${title}"`, text: content, data: { memoryId: r.entry.id, version: r.entry.version, duplicateOf: r.duplicateOf ?? null } });
      }
    } catch (e) {
      await failStepTx(tx, run, step, `memory action failed: ${errMsg(e)}`);
    }
  });
  return 'stop';
}

/**
 * resume_after_approval job: the approval is decided. The awaiting step goes back to running (RUN_RESUMED / AGENT_STARTED
 * resumed) and an execute_step job continues it; the decision itself is applied exactly once by processApprovalOutcome.
 * Duplicate / replayed / stale jobs are no-ops.
 */
export async function resumeAfterApproval(ctx: Session['ctx'], approvalId: string): Promise<'resumed' | 'noop'> {
  return ctx.db.transaction(async (tx): Promise<'resumed' | 'noop'> => {
    const [a] = await tx.select().from(schema.approvalRequests).where(eq(schema.approvalRequests.id, approvalId));
    if (!a || a.kind !== 'tool_call' || !a.runId || !a.stepId || a.status === 'pending') return 'noop';
    const L = await lockRunAndStep(tx, a.runId, a.stepId, ['awaiting_approval']);
    if (!L) return 'noop';
    const { run, step } = L; const cp = cpOf(step.checkpoint);
    if (cp.pendingApproval?.approvalId !== a.id) return 'noop';
    const next: StepCheckpoint = { ...cp, resumes: (cp.resumes ?? 0) + 1 };
    const u = await writeCheckpoint(tx, step.id, next, { status: 'running' });
    await moveTask(tx, step.taskId, 'running');
    await reconcilePause(tx, run);
    await emit(tx, run, 'AGENT_STARTED', { stepId: step.id, agentId: step.agentId, taskId: step.taskId, payload: { nodeId: step.nodeId, attempt: step.attempt, resumed: true, afterApproval: a.status } });
    await enqueueStepJob(tx, { ...u, checkpoint: { ...next, attemptOpen: true } });
    return 'resumed';
  });
}
export { and };
