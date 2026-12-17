import { EVENT_TYPES, formatUsd, type EventType, type ExecutionEvent } from '@nexora/contracts';

export type EventCategory = 'run' | 'routing' | 'model' | 'tool' | 'handoff' | 'memory' | 'budget' | 'approval' | 'step' | 'schedule' | 'artifact';

export const CATEGORY_META: Record<EventCategory, { label: string; color: string }> = {
  run: { label: 'Run', color: '#60A5FA' },
  routing: { label: 'Routing', color: '#A78BFA' },
  model: { label: 'Model', color: '#94A3B8' },
  tool: { label: 'Tools', color: '#5EEAD4' },
  handoff: { label: 'Handoffs', color: '#38BDF8' },
  memory: { label: 'Memory', color: '#F0ABFC' },
  budget: { label: 'Budget', color: '#FB923C' },
  approval: { label: 'Approvals', color: '#FBBF24' },
  step: { label: 'Steps', color: '#4ADE80' },
  schedule: { label: 'Schedule', color: '#8E9CAE' },
  artifact: { label: 'Artifacts', color: '#E8EEF5' },
};
export const CATEGORIES = Object.keys(CATEGORY_META) as EventCategory[];

export interface EventMeta { label: string; category: EventCategory; color: string }

const C = CATEGORY_META;
const RED = '#F87171'; const GREEN = '#4ADE80'; const AMBER = '#FBBF24';
const m = (label: string, category: EventCategory, color?: string): EventMeta => ({ label, category, color: color ?? C[category].color });

export const EVENT_META: Record<EventType, EventMeta> = {
  RUN_CREATED: m('Run created', 'run'), RUN_STARTED: m('Run started', 'run'), RUN_PAUSED: m('Run paused', 'run', AMBER), RUN_RESUMED: m('Run resumed', 'run'),
  RUN_COMPLETED: m('Run completed', 'run', GREEN), RUN_FAILED: m('Run failed', 'run', RED), RUN_CANCELLED: m('Run cancelled', 'run', '#8E9CAE'),
  TASK_ASSIGNED: m('Task assigned', 'routing'), ROUTING_DECIDED: m('Routing decided', 'routing'),
  AGENT_STARTED: m('Agent started', 'step', '#5EEAD4'),
  MODEL_CALL_STARTED: m('Model call', 'model'), MODEL_CALL_COMPLETED: m('Model result', 'model'),
  TOOL_CALL_REQUESTED: m('Tool requested', 'tool'), TOOL_CALL_COMPLETED: m('Tool completed', 'tool', GREEN), TOOL_CALL_DENIED: m('Tool denied', 'tool', RED),
  HANDOFF_CREATED: m('Handoff', 'handoff'), HANDOFF_ACCEPTED: m('Handoff accepted', 'handoff'),
  MEMORY_READ: m('Memory read', 'memory'), MEMORY_WRITTEN: m('Memory written', 'memory'),
  BUDGET_RESERVED: m('Budget reserved', 'budget'), BUDGET_SETTLED: m('Budget settled', 'budget'), BUDGET_RELEASED: m('Budget released', 'budget'),
  BUDGET_WARNING: m('Budget warning', 'budget', AMBER), BUDGET_BLOCKED: m('Budget blocked', 'budget', RED), COST_RECORDED: m('Cost recorded', 'budget'),
  APPROVAL_REQUESTED: m('Approval requested', 'approval'), APPROVAL_GRANTED: m('Approval granted', 'approval', GREEN), APPROVAL_REJECTED: m('Approval rejected', 'approval', RED),
  APPROVAL_CHANGES_REQUESTED: m('Changes requested', 'approval', '#F59E0B'), APPROVAL_EXPIRED: m('Approval expired', 'approval', '#8E9CAE'),
  RETRY_SCHEDULED: m('Retry scheduled', 'step', AMBER), STEP_SKIPPED: m('Step skipped', 'step', '#8E9CAE'), STEP_COMPLETED: m('Step completed', 'step'), STEP_FAILED: m('Step failed', 'step', RED),
  ARTIFACT_CREATED: m('Artifact created', 'artifact'),
  SCHEDULE_FIRED: m('Schedule fired', 'schedule'), SCHEDULE_MISSED: m('Schedule missed', 'schedule', AMBER),
};

export type Lane = 'tool' | 'approval' | 'budget' | 'memory';
export function laneOf(type: EventType): Lane | null {
  switch (EVENT_META[type].category) {
    case 'tool': return 'tool'; case 'approval': return 'approval'; case 'budget': return 'budget'; case 'memory': return 'memory'; default: return null;
  }
}

export interface DescribeCtx {
  agentName?: (id: string | null) => string | undefined;
  stepLabel?: (stepId: string | null) => string | undefined;
}

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.length > 0 ? v : undefined);
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const trunc = (s: string, n = 90) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

/** Humanised one-line description built ONLY from the documented payload conventions (never evaluates payload content). */
export function describeEvent(ev: Pick<ExecutionEvent, 'type' | 'payload' | 'agentId' | 'stepId'>, ctx: DescribeCtx = {}): string {
  const p = ev.payload as Record<string, unknown>;
  const who = ev.agentId ? ctx.agentName?.(ev.agentId) ?? shortId(ev.agentId) : undefined;
  const step = ev.stepId ? ctx.stepLabel?.(ev.stepId) : undefined;
  const on = step ? ` on "${trunc(step, 48)}"` : '';
  const by = who ? `${who} ` : '';
  const usd = (v: unknown) => { const n = num(v); return n === undefined ? '' : formatUsd(n); };
  switch (ev.type) {
    case 'RUN_CREATED': return `Run created${str(p.name) ? `: ${trunc(str(p.name)!, 60)}` : ''}${Array.isArray(p.nodes) ? ` (${p.nodes.length} steps)` : ''}${p.simulated === false ? '' : ' · simulated'}`;
    case 'RUN_STARTED': return 'Run started';
    case 'RUN_PAUSED': return `Run paused: waiting for ${p.reason === 'budget' ? 'budget' : 'approval'}`;
    case 'RUN_RESUMED': return 'Run resumed';
    case 'RUN_COMPLETED': return `Run completed${usd(p.costMicro) ? ` · total ${usd(p.costMicro)}` : ''}`;
    case 'RUN_FAILED': return `Run failed${str(p.error) ? `: ${trunc(str(p.error)!)}` : ''}`;
    case 'RUN_CANCELLED': return `Run cancelled${str(p.reason) ? `: ${trunc(str(p.reason)!)}` : ''}`;
    case 'TASK_ASSIGNED': return `${who ?? 'Agent'} assigned${on}${str(p.reason) ? ` (${trunc(str(p.reason)!, 50)})` : ''}`;
    case 'ROUTING_DECIDED': { const n = Array.isArray(p.candidates) ? p.candidates.length : undefined; return `Routing chose ${ctx.agentName?.(str(p.chosenAgentId) ?? null) ?? who ?? 'an agent'}${n ? ` of ${n} candidates` : ''}${str(p.explanation) ? `: ${trunc(str(p.explanation)!, 70)}` : ''}`; }
    case 'AGENT_STARTED': return `${by}started${on}${num(p.attempt) && num(p.attempt)! > 1 ? ` (attempt ${p.attempt})` : ''}`;
    case 'MODEL_CALL_STARTED': return `${by}model call${num(p.iteration) ? ` #${p.iteration}` : ''} started`;
    case 'MODEL_CALL_COMPLETED': return `${by}model call${num(p.iteration) ? ` #${p.iteration}` : ''}: ${num(p.inputTokens) ?? 0} in / ${num(p.outputTokens) ?? 0} out tokens${usd(p.costMicro) ? ` · ${usd(p.costMicro)}` : ''}`;
    case 'TOOL_CALL_REQUESTED': return `${by}requested tool ${str(p.tool) ?? '?'}${str(p.inputPreview) ? ` ← ${trunc(str(p.inputPreview)!, 60)}` : ''}`;
    case 'TOOL_CALL_COMPLETED': return `Tool ${str(p.tool) ?? '?'} completed${num(p.durationMs) !== undefined ? ` in ${p.durationMs} ms` : ''}${str(p.outputPreview) ? ` → ${trunc(str(p.outputPreview)!, 60)}` : ''}`;
    case 'TOOL_CALL_DENIED': return `Tool ${str(p.tool) ?? '?'} denied${Array.isArray(p.reasons) && p.reasons.length ? `: ${trunc(String(p.reasons[0]), 70)}` : ''}`;
    case 'HANDOFF_CREATED': { const f = ctx.agentName?.(str(p.fromAgentId) ?? null) ?? 'core'; const t = ctx.agentName?.(str(p.toAgentId) ?? null) ?? 'core'; return `Handoff ${f} → ${t}${str(p.summary) ? `: ${trunc(str(p.summary)!, 60)}` : ''}`; }
    case 'HANDOFF_ACCEPTED': return `Handoff accepted by ${ctx.agentName?.(str(p.toAgentId) ?? null) ?? 'next agent'}`;
    case 'MEMORY_READ': return `${by}read memory${str(p.query) ? ` “${trunc(str(p.query)!, 50)}”` : ''}${num(p.hits) !== undefined ? ` · ${p.hits} hits` : ''}`;
    case 'MEMORY_WRITTEN': return `${by}wrote memory${str(p.title) ? ` “${trunc(str(p.title)!, 50)}”` : ''}${num(p.version) ? ` v${p.version}` : ''}`;
    case 'BUDGET_RESERVED': return `Reserved ${usd(p.amountMicro) || 'budget'}${on}`;
    case 'BUDGET_SETTLED': return `Settled ${usd(p.settledMicro) || '$0'}${num(p.releasedMicro) ? `, released ${usd(p.releasedMicro)}` : ''}`;
    case 'BUDGET_RELEASED': return `Released ${usd(p.releasedMicro) || 'reservation'}`;
    case 'BUDGET_WARNING': return `Budget warning: ${str(p.budgetName) ?? 'budget'}${num(p.percentUsed) !== undefined ? ` at ${p.percentUsed}%` : ''}`;
    case 'BUDGET_BLOCKED': return `Budget blocked: ${str(p.budgetName) ?? 'budget'} (needs ${usd(p.requestedMicro) || '?'}, ${usd(p.remainingMicro) || '$0'} left)`;
    case 'COST_RECORDED': return `Cost ${usd(p.costMicro) || '$0'}${usd(p.runCostMicro) ? ` · run total ${usd(p.runCostMicro)}` : ''}`;
    case 'APPROVAL_REQUESTED': return `Approval requested: ${trunc(str(p.title) ?? str(p.tool) ?? 'action', 60)}${str(p.riskLevel) ? ` · ${p.riskLevel} risk` : ''}`;
    case 'APPROVAL_GRANTED': return `Approval granted${str(p.decidedBy) ? ` by ${p.decidedBy}` : ''}${str(p.comment) ? ` — ${trunc(str(p.comment)!, 50)}` : ''}`;
    case 'APPROVAL_REJECTED': return `Approval rejected${str(p.decidedBy) ? ` by ${p.decidedBy}` : ''}${str(p.comment) ? ` — ${trunc(str(p.comment)!, 50)}` : ''}`;
    case 'APPROVAL_CHANGES_REQUESTED': return `Changes requested${str(p.decidedBy) ? ` by ${p.decidedBy}` : ''}${str(p.comment) ? ` — ${trunc(str(p.comment)!, 50)}` : ''}`;
    case 'APPROVAL_EXPIRED': return 'Approval expired without a decision';
    case 'RETRY_SCHEDULED': return `Retry scheduled${num(p.attempt) ? ` (attempt ${p.attempt})` : ''}${num(p.delayMs) !== undefined ? ` in ${Math.round((p.delayMs as number) / 100) / 10}s` : ''}${str(p.error) ? `: ${trunc(str(p.error)!, 60)}` : ''}`;
    case 'STEP_SKIPPED': return `Step skipped${on}`;
    case 'STEP_COMPLETED': return `${by}completed${on}${str(p.summary) ? `: ${trunc(str(p.summary)!, 70)}` : ''}`;
    case 'STEP_FAILED': return `${by}failed${on}${str(p.error) ? `: ${trunc(str(p.error)!, 70)}` : ''}`;
    case 'ARTIFACT_CREATED': return `Artifact created${str(p.title) ? `: ${trunc(str(p.title)!, 60)}` : ''}${str(p.kind) ? ` (${p.kind})` : ''}`;
    case 'SCHEDULE_FIRED': return 'Schedule fired';
    case 'SCHEDULE_MISSED': return `Schedule missed${num(p.missedCount) ? ` (${p.missedCount})` : ''}${str(p.policy) ? ` · policy ${p.policy}` : ''}`;
    default: return ev.type;
  }
}

function shortId(id: string) { return id.slice(0, 8); }

/** Every known event type has metadata (used by tests and as a runtime guard for forward-compatible event types). */
export function metaFor(type: string): EventMeta {
  return (EVENT_META as Record<string, EventMeta | undefined>)[type] ?? { label: type, category: 'run', color: '#8E9CAE' };
}
export const ALL_EVENT_TYPES = EVENT_TYPES;
