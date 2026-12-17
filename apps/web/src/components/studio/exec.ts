import type { ReplayState, ReplayStep } from '@nexora/contracts';

export type EdgeExecState = 'idle' | 'active' | 'waiting' | 'blocked' | 'traversed' | 'skipped';

/**
 * Execution state of a graph edge derived ONLY from ReplayState (never from timers):
 *  - active:    a handoff is in flight on this edge, or its target step is running/ready while the source is done
 *  - waiting:   target awaits a human approval;  blocked: target is stopped by the budget firewall
 *  - traversed: both ends completed;  skipped: target skipped (untaken branch)
 */
export function edgeExecState(replay: ReplayState | null | undefined, sourceNodeId: string, targetNodeId: string): EdgeExecState {
  if (!replay) return 'idle';
  const sId = replay.nodeToStep[sourceNodeId]; const tId = replay.nodeToStep[targetNodeId];
  if (!sId || !tId) return 'idle';
  if (replay.activeHandoffs.some((h) => h.fromStepId === sId && h.toStepId === tId)) return 'active';
  const s: ReplayStep | undefined = replay.steps[sId]; const t: ReplayStep | undefined = replay.steps[tId];
  if (!s || !t) return 'idle';
  if (t.status === 'skipped') return 'skipped';
  const sourceDone = s.status === 'completed';
  if (sourceDone && (t.status === 'running' || t.status === 'ready')) return 'active';
  if (sourceDone && t.status === 'awaiting_approval') return 'waiting';
  if (sourceDone && t.status === 'budget_blocked') return 'blocked';
  if (sourceDone && t.status === 'completed') return 'traversed';
  if (sourceDone && t.status === 'failed') return 'blocked';
  return 'idle';
}

export const EDGE_EXEC_COLOR: Record<EdgeExecState, string> = {
  idle: '#3b4a5f', active: '#5EEAD4', waiting: '#FBBF24', blocked: '#F87171', traversed: '#2f8f7f', skipped: '#2a3544',
};
