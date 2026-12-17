import type { AgentVisualState, ExecutionEvent } from './events';
import type { RunStatus, StepStatus } from './enums';

/**
 * EVENT PAYLOAD CONVENTIONS (emitters MUST follow; reducer + UI rely on them). All fields optional unless noted.
 *  RUN_CREATED        { name, workflowId?, simulated, nodes:[{nodeId, stepId, type, label, agentId?}], edges:[{source,target,sourceHandle?}] }  (graph for replay)
 *  RUN_STARTED        {}                                RUN_PAUSED { reason:'approval'|'budget' }     RUN_RESUMED {}
 *  RUN_COMPLETED      { costMicro }                      RUN_FAILED { error }                          RUN_CANCELLED { reason }
 *  TASK_ASSIGNED      { nodeId, reason? }  (stepId+agentId set on envelope)       ROUTING_DECIDED { chosenAgentId, explanation, candidates:[{agentId,name,score,factors}] }
 *  AGENT_STARTED      { nodeId, attempt }               STEP_COMPLETED { nodeId, summary }            STEP_FAILED { nodeId, error }   STEP_SKIPPED { nodeId }
 *  MODEL_CALL_STARTED { iteration }                     MODEL_CALL_COMPLETED { iteration, inputTokens, outputTokens, costMicro, providerReported }
 *  TOOL_CALL_REQUESTED{ toolCallId, tool, inputPreview } TOOL_CALL_COMPLETED { toolCallId, tool, outputPreview, durationMs }   TOOL_CALL_DENIED { toolCallId, tool, reasons }
 *  HANDOFF_CREATED / HANDOFF_ACCEPTED { handoffId, fromStepId, toStepId, fromAgentId, toAgentId, summary }
 *  MEMORY_READ        { memoryId?, query?, hits? }      MEMORY_WRITTEN { memoryId, title, version }
 *  BUDGET_RESERVED    { reservationId, amountMicro }    BUDGET_SETTLED { reservationId, settledMicro, releasedMicro }  BUDGET_RELEASED { reservationId, releasedMicro }
 *  BUDGET_WARNING     { budgetName, scope, percentUsed } BUDGET_BLOCKED { budgetName, scope, requestedMicro, remainingMicro, reason }
 *  COST_RECORDED      { costMicro, inputTokens, outputTokens, runCostMicro }
 *  APPROVAL_REQUESTED { approvalId, tool, title, riskLevel, riskCategory, actionHash }    APPROVAL_GRANTED|REJECTED|CHANGES_REQUESTED|EXPIRED { approvalId, decidedBy?, comment? }
 *  RETRY_SCHEDULED    { attempt, delayMs, error }       ARTIFACT_CREATED { artifactId, kind, title }
 *  SCHEDULE_FIRED     { scheduleId, runId }             SCHEDULE_MISSED { scheduleId, missedCount, policy }
 */

export interface ReplayStep { stepId: string; nodeId: string; type: string; label: string; agentId: string | null; status: StepStatus; costMicro: number; attempt: number; lastSeq: number }
export interface ReplayAgent { agentId: string; state: AgentVisualState; stepId: string | null; lastSeq: number; costMicro: number }
export interface ReplayHandoff { handoffId: string; fromStepId: string; toStepId: string; fromAgentId: string | null; toAgentId: string | null; seq: number; accepted: boolean }
export interface ReplayApproval { approvalId: string; status: 'pending' | 'approved' | 'rejected' | 'changes_requested' | 'expired'; tool: string; title: string; riskLevel: string; stepId: string | null }

export interface ReplayState {
  runId: string | null; name: string; status: RunStatus | 'unknown'; simulated: boolean;
  graph: { nodes: Array<{ nodeId: string; stepId: string; type: string; label: string; agentId?: string }>; edges: Array<{ source: string; target: string; sourceHandle?: string | null }> };
  steps: Record<string, ReplayStep>; nodeToStep: Record<string, string>;
  agents: Record<string, ReplayAgent>;
  handoffs: ReplayHandoff[]; activeHandoffs: ReplayHandoff[];
  approvals: Record<string, ReplayApproval>;
  runCostMicro: number; reservedMicro: number; inputTokens: number; outputTokens: number;
  blocked: { budgetName: string; requestedMicro: number; remainingMicro: number; reason: string } | null;
  eventCount: number; lastSeq: number; lastTs: string | null; pauseReason: string | null; error: string | null;
}

export function emptyReplayState(): ReplayState {
  return { runId: null, name: '', status: 'unknown', simulated: true, graph: { nodes: [], edges: [] }, steps: {}, nodeToStep: {}, agents: {}, handoffs: [], activeHandoffs: [],
    approvals: {}, runCostMicro: 0, reservedMicro: 0, inputTokens: 0, outputTokens: 0, blocked: null, eventCount: 0, lastSeq: 0, lastTs: null, pauseReason: null, error: null };
}

const n = (v: unknown, d = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const s = (v: unknown, d = '') => (typeof v === 'string' ? v : d);

/** Pure fold of ONE event into state (immutable). Used by live UI (SSE), replay scrubber and tests. */
export function applyEvent(prev: ReplayState, ev: ExecutionEvent): ReplayState {
  const st: ReplayState = { ...prev, steps: { ...prev.steps }, agents: { ...prev.agents }, approvals: { ...prev.approvals }, handoffs: prev.handoffs, activeHandoffs: prev.activeHandoffs };
  const p = ev.payload as Record<string, unknown>;
  st.eventCount++; st.lastSeq = ev.seq; st.lastTs = ev.ts;
  const setAgent = (agentId: string | null, state: AgentVisualState, stepId: string | null = null, costDelta = 0) => {
    if (!agentId) return; const a = st.agents[agentId];
    st.agents[agentId] = { agentId, state, stepId: stepId ?? a?.stepId ?? null, lastSeq: ev.seq, costMicro: (a?.costMicro ?? 0) + costDelta };
  };
  const setStep = (stepId: string | null, patch: Partial<ReplayStep>) => {
    if (!stepId) return; const x = st.steps[stepId]; if (!x) return; st.steps[stepId] = { ...x, ...patch, lastSeq: ev.seq };
  };
  switch (ev.type) {
    case 'RUN_CREATED': {
      st.runId = ev.runId; st.name = s(p.name); st.simulated = p.simulated !== false; st.status = 'created';
      const nodes = (Array.isArray(p.nodes) ? p.nodes : []) as ReplayState['graph']['nodes'];
      const edges = (Array.isArray(p.edges) ? p.edges : []) as ReplayState['graph']['edges'];
      st.graph = { nodes, edges }; st.steps = {}; st.nodeToStep = {};
      for (const nd of nodes) {
        st.steps[nd.stepId] = { stepId: nd.stepId, nodeId: nd.nodeId, type: nd.type, label: nd.label, agentId: nd.agentId ?? null, status: 'pending', costMicro: 0, attempt: 0, lastSeq: 0 };
        st.nodeToStep[nd.nodeId] = nd.stepId;
        if (nd.agentId && !st.agents[nd.agentId]) st.agents[nd.agentId] = { agentId: nd.agentId, state: 'idle', stepId: null, lastSeq: 0, costMicro: 0 };
      }
      break;
    }
    case 'RUN_STARTED': st.status = 'running'; break;
    case 'RUN_RESUMED': st.status = 'running'; st.pauseReason = null; st.blocked = null; break;
    case 'RUN_PAUSED': st.status = p.reason === 'budget' ? 'paused_budget' : 'paused_approval'; st.pauseReason = s(p.reason); break;
    case 'RUN_COMPLETED': st.status = 'completed'; for (const a of Object.values(st.agents)) if (a.state === 'running' || a.state === 'handoff') st.agents[a.agentId] = { ...a, state: 'idle' }; break;
    case 'RUN_FAILED': st.status = 'failed'; st.error = s(p.error); break;
    case 'RUN_CANCELLED': st.status = 'cancelled'; break;
    case 'TASK_ASSIGNED': { setStep(ev.stepId, { agentId: ev.agentId, status: 'ready' }); if (ev.agentId && !st.agents[ev.agentId]) setAgent(ev.agentId, 'idle'); break; }
    case 'AGENT_STARTED': setStep(ev.stepId, { status: 'running', attempt: n(p.attempt, 1) }); setAgent(ev.agentId, 'running', ev.stepId); break;
    case 'MODEL_CALL_COMPLETED': st.inputTokens += n(p.inputTokens); st.outputTokens += n(p.outputTokens); break;
    case 'COST_RECORDED': {
      st.runCostMicro = n(p.runCostMicro, st.runCostMicro + n(p.costMicro)); const x = ev.stepId ? st.steps[ev.stepId] : undefined;
      if (x) setStep(ev.stepId, { costMicro: x.costMicro + n(p.costMicro) }); setAgent(ev.agentId, st.agents[ev.agentId ?? '']?.state ?? 'running', undefined, n(p.costMicro)); break;
    }
    case 'BUDGET_RESERVED': st.reservedMicro += n(p.amountMicro); break;
    case 'BUDGET_SETTLED': st.reservedMicro = Math.max(0, st.reservedMicro - n(p.settledMicro) - n(p.releasedMicro)); break;
    case 'BUDGET_RELEASED': st.reservedMicro = Math.max(0, st.reservedMicro - n(p.releasedMicro)); break;
    case 'BUDGET_BLOCKED':
      st.blocked = { budgetName: s(p.budgetName), requestedMicro: n(p.requestedMicro), remainingMicro: n(p.remainingMicro), reason: s(p.reason) };
      setStep(ev.stepId, { status: 'budget_blocked' }); setAgent(ev.agentId, 'budget_blocked', ev.stepId); break;
    case 'APPROVAL_REQUESTED':
      st.approvals[s(p.approvalId)] = { approvalId: s(p.approvalId), status: 'pending', tool: s(p.tool), title: s(p.title), riskLevel: s(p.riskLevel), stepId: ev.stepId };
      setStep(ev.stepId, { status: 'awaiting_approval' }); setAgent(ev.agentId, 'awaiting_approval', ev.stepId); break;
    case 'APPROVAL_GRANTED': case 'APPROVAL_REJECTED': case 'APPROVAL_CHANGES_REQUESTED': case 'APPROVAL_EXPIRED': {
      const a = st.approvals[s(p.approvalId)]; const status = ev.type === 'APPROVAL_GRANTED' ? 'approved' : ev.type === 'APPROVAL_REJECTED' ? 'rejected' : ev.type === 'APPROVAL_EXPIRED' ? 'expired' : 'changes_requested';
      if (a) st.approvals[a.approvalId] = { ...a, status };
      if (ev.type === 'APPROVAL_GRANTED') { setStep(ev.stepId, { status: 'running' }); setAgent(ev.agentId, 'running', ev.stepId); }
      else setAgent(ev.agentId, 'idle', ev.stepId);
      break;
    }
    case 'HANDOFF_CREATED': {
      const h: ReplayHandoff = { handoffId: s(p.handoffId), fromStepId: s(p.fromStepId), toStepId: s(p.toStepId), fromAgentId: (p.fromAgentId as string) ?? null, toAgentId: (p.toAgentId as string) ?? null, seq: ev.seq, accepted: false };
      st.handoffs = [...prev.handoffs, h]; st.activeHandoffs = [...prev.activeHandoffs, h]; setAgent(h.fromAgentId, 'handoff', h.fromStepId); break;
    }
    case 'HANDOFF_ACCEPTED': {
      const id = s(p.handoffId); st.activeHandoffs = prev.activeHandoffs.filter((h) => h.handoffId !== id);
      st.handoffs = prev.handoffs.map((h) => (h.handoffId === id ? { ...h, accepted: true } : h)); break;
    }
    case 'RETRY_SCHEDULED': setStep(ev.stepId, { status: 'ready' }); break;
    case 'STEP_SKIPPED': setStep(ev.stepId, { status: 'skipped' }); break;
    case 'STEP_COMPLETED': setStep(ev.stepId, { status: 'completed' }); setAgent(ev.agentId, 'completed', ev.stepId); break;
    case 'STEP_FAILED': setStep(ev.stepId, { status: 'failed' }); setAgent(ev.agentId, 'failed', ev.stepId); break;
    default: break;
  }
  return st;
}

export function reduceEvents(events: ExecutionEvent[], upTo = events.length): ReplayState {
  let st = emptyReplayState();
  for (let i = 0; i < Math.min(upTo, events.length); i++) st = applyEvent(st, events[i]!);
  return st;
}
export const frameAt = reduceEvents;
