import type { AgentVisualState, ReplayHandoff, ReplayState, ReplayStep } from '@nexora/contracts';
import type { ConstellationAgent } from './types';

/** Visual state metadata: single source for the 3D scene, 2D fallback and DOM list so they can never disagree. */
export const STATE_META: Record<AgentVisualState, { label: string; color: string; description: string }> = {
  idle: { label: 'Idle', color: '#8E9CAE', description: 'No work in progress' },
  running: { label: 'Running', color: '#5EEAD4', description: 'Executing a step' },
  handoff: { label: 'Handoff', color: '#60A5FA', description: 'Passing work to another agent' },
  awaiting_approval: { label: 'Awaiting approval', color: '#FBBF24', description: 'Paused at a human approval checkpoint' },
  budget_blocked: { label: 'Budget blocked', color: '#F87171', description: 'Stopped by the budget firewall' },
  completed: { label: 'Completed', color: '#4ADE80', description: 'Step finished' },
  failed: { label: 'Failed', color: '#F87171', description: 'Step failed' },
};

/** A completed agent glows for this many events after its completion, then settles (seq comparison, no timers). */
export const COMPLETED_FADE_SEQ = 8;

export type BudgetTone = 'ok' | 'warn' | 'danger';
export function budgetRatio(used: number, limit: number): number {
  if (!(limit > 0)) return 0;
  return Math.max(0, Math.min(1, used / limit));
}
export function budgetTone(ratio: number): BudgetTone {
  return ratio >= 0.95 ? 'danger' : ratio >= 0.75 ? 'warn' : 'ok';
}
export const BUDGET_TONE_COLOR: Record<BudgetTone, string> = { ok: '#5EEAD4', warn: '#FBBF24', danger: '#F87171' };

export interface AgentVisual {
  id: string;
  state: AgentVisualState;
  label: string;
  color: string;
  /** 0..1 glow of the "completed" confirmation; computed by event-sequence distance */
  freshness: number;
  budgetRatio: number;
  budgetTone: BudgetTone;
  /** administratively disabled/archived agents are drawn dimmed */
  dimmed: boolean;
  stepId: string | null;
}

export function agentVisual(agent: ConstellationAgent, replay: ReplayState): AgentVisual {
  const ra = replay.agents[agent.id];
  // the reducer leaves the sender in 'handoff' after HANDOFF_ACCEPTED; it only counts as handing off while a handoff is really in flight
  const raw: AgentVisualState = ra?.state ?? 'idle';
  const state: AgentVisualState = raw === 'handoff' && !replay.activeHandoffs.some((h) => h.fromAgentId === agent.id) ? 'idle' : raw;
  const freshness = state === 'completed' && ra ? Math.max(0, 1 - (replay.lastSeq - ra.lastSeq) / COMPLETED_FADE_SEQ) : 0;
  const ratio = budgetRatio(agent.budgetUsedMicro, agent.budgetLimitMicro);
  const meta = STATE_META[state];
  return {
    id: agent.id, state, label: meta.label, color: meta.color, freshness, budgetRatio: ratio, budgetTone: budgetTone(ratio),
    dimmed: agent.status !== 'active', stepId: ra?.stepId ?? null,
  };
}

const ACTIVE_STEP: ReadonlySet<string> = new Set(['running', 'ready', 'awaiting_approval', 'budget_blocked']);

export interface StepEdge { source: string; target: string; sourceStepId: string | null; targetStepId: string | null }

/** Graph edges resolved to step ids. */
export function stepEdges(replay: ReplayState): StepEdge[] {
  return replay.graph.edges.map((e) => ({ source: e.source, target: e.target, sourceStepId: replay.nodeToStep[e.source] ?? null, targetStepId: replay.nodeToStep[e.target] ?? null }));
}

/**
 * Edges of the "currently active step chain": every edge whose target step is active (running/ready/awaiting/blocked),
 * extended backwards through completed predecessors, so the path that led to the live work is lit.
 */
export function activeChainEdges(replay: ReplayState): StepEdge[] {
  const edges = stepEdges(replay);
  const status = (stepId: string | null): ReplayStep['status'] | null => (stepId ? replay.steps[stepId]?.status ?? null : null);
  const active = new Set<string>();
  for (const s of Object.values(replay.steps)) if (ACTIVE_STEP.has(s.status)) active.add(s.stepId);
  if (active.size === 0) return [];
  const chain: StepEdge[] = []; const seen = new Set<string>(); const stack = [...active];
  while (stack.length) {
    const tid = stack.pop()!;
    if (seen.has(tid)) continue; seen.add(tid);
    for (const e of edges) {
      if (e.targetStepId !== tid || !e.sourceStepId) continue;
      const ss = status(e.sourceStepId);
      if (ss === 'completed' || (ss !== null && ACTIVE_STEP.has(ss))) { chain.push(e); stack.push(e.sourceStepId); }
    }
  }
  return chain;
}

/** Directed agent->agent pairs (by agent id) derived from graph edges whose both ends have distinct agents. */
export function agentLinks(replay: ReplayState): Array<{ from: string; to: string }> {
  const out: Array<{ from: string; to: string }> = []; const seen = new Set<string>();
  for (const e of replay.graph.edges) {
    const a = replay.steps[replay.nodeToStep[e.source] ?? '']?.agentId; const b = replay.steps[replay.nodeToStep[e.target] ?? '']?.agentId;
    if (!a || !b || a === b) continue; const k = `${a}>${b}`;
    if (!seen.has(k)) { seen.add(k); out.push({ from: a, to: b }); }
  }
  return out;
}

export function linkKey(from: string, to: string) { return `${from}>${to}`; }

/** Agent ids on the active chain + the agent pairs whose connection should be highlighted. */
export function activePathAgents(replay: ReplayState): { pairs: Set<string>; agents: Set<string> } {
  const pairs = new Set<string>(); const agents = new Set<string>();
  for (const e of activeChainEdges(replay)) {
    const a = replay.steps[e.sourceStepId ?? '']?.agentId; const b = replay.steps[e.targetStepId ?? '']?.agentId;
    if (a) agents.add(a); if (b) agents.add(b);
    if (a && b && a !== b) pairs.add(linkKey(a, b));
  }
  for (const h of replay.activeHandoffs) if (h.fromAgentId && h.toAgentId) { pairs.add(linkKey(h.fromAgentId, h.toAgentId)); agents.add(h.fromAgentId); agents.add(h.toAgentId); }
  return { pairs, agents };
}

/** Handoffs in flight whose endpoints can be resolved in the scene (null endpoint = orchestration core). */
export function visibleHandoffs(replay: ReplayState, known: ReadonlySet<string>): ReplayHandoff[] {
  return replay.activeHandoffs.filter((h) => (h.fromAgentId === null || known.has(h.fromAgentId)) && (h.toAgentId === null || known.has(h.toAgentId)) && h.fromAgentId !== h.toAgentId);
}

/** Aggregate state of the orchestration core derived from the run status. */
export function coreState(replay: ReplayState): { label: string; color: string; pulsing: boolean } {
  switch (replay.status) {
    case 'running': return { label: 'Run in progress', color: '#5EEAD4', pulsing: true };
    case 'paused_approval': return { label: 'Paused: approval', color: '#FBBF24', pulsing: false };
    case 'paused_budget': return { label: 'Paused: budget', color: '#F87171', pulsing: false };
    case 'failed': return { label: 'Run failed', color: '#F87171', pulsing: false };
    case 'completed': return { label: 'Run completed', color: '#4ADE80', pulsing: false };
    case 'cancelled': return { label: 'Run cancelled', color: '#8E9CAE', pulsing: false };
    case 'created': return { label: 'Run created', color: '#60A5FA', pulsing: false };
    default: return { label: 'No active run', color: '#8E9CAE', pulsing: false };
  }
}
