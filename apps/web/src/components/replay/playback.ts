import { applyEvent, emptyReplayState, type ExecutionEvent, type ReplayState } from '@nexora/contracts';
import { EVENT_META, type EventCategory } from './eventMeta';

export const SPEEDS = [0.5, 1, 2, 4, 8] as const;
export type Speed = (typeof SPEEDS)[number];
/** Base cadence at 1x: one stored event per this many ms (pure UI pacing; no relation to original timing). */
export const BASE_STEP_MS = 650;

const CHECKPOINT_EVERY = 100;

/**
 * Memoised time machine over a fixed event array. frame(i) === reduceEvents(events, i) (tested), but stepping forward is O(1)
 * and scrubbing backwards restarts from the nearest checkpoint instead of from zero. States are immutable so sharing is safe.
 */
export class FrameCache {
  private checkpoints = new Map<number, ReplayState>([[0, emptyReplayState()]]);
  private lastIndex = 0;
  private lastState: ReplayState = emptyReplayState();
  constructor(private events: readonly ExecutionEvent[]) {}

  frame(index: number): ReplayState {
    const target = Math.max(0, Math.min(this.events.length, Math.floor(index)));
    if (target === this.lastIndex) return this.lastState;
    let from = 0; let state: ReplayState;
    if (target > this.lastIndex) { from = this.lastIndex; state = this.lastState; }
    else {
      const cp = Math.floor(target / CHECKPOINT_EVERY) * CHECKPOINT_EVERY;
      let best = cp; while (best > 0 && !this.checkpoints.has(best)) best -= CHECKPOINT_EVERY;
      from = best; state = this.checkpoints.get(best)!;
    }
    for (let i = from; i < target; i++) {
      state = applyEvent(state, this.events[i]!);
      if ((i + 1) % CHECKPOINT_EVERY === 0) this.checkpoints.set(i + 1, state);
    }
    this.lastIndex = target; this.lastState = state;
    return state;
  }
}

export interface EventFilter { categories: ReadonlySet<EventCategory> | null; agentId: string | null }

/** visible[k] is true when event k passes the filters (null categories = all). */
export function visibilityMask(events: readonly ExecutionEvent[], f: EventFilter): boolean[] {
  return events.map((e) => (!f.categories || f.categories.has(EVENT_META[e.type]?.category ?? 'run')) && (!f.agentId || e.agentId === f.agentId));
}

/** Frame f shows events [0,f). Next/prev frames land on the next/previous *visible* event. */
export function stepFrame(visible: readonly boolean[], frame: number, dir: 1 | -1): number {
  const n = visible.length;
  if (dir === 1) { for (let k = frame; k < n; k++) if (visible[k]) return k + 1; return frame; }
  for (let k = frame - 2; k >= 0; k--) if (visible[k]) return k + 1;
  return 0;
}

export interface ToolSpan { toolCallId: string; tool: string; startIndex: number; endIndex: number | null; outcome: 'ok' | 'denied' | 'pending'; agentId: string | null }

/** Pairs TOOL_CALL_REQUESTED with its COMPLETED/DENIED by toolCallId. Indices are event positions (0-based). */
export function toolSpans(events: readonly ExecutionEvent[]): ToolSpan[] {
  const open = new Map<string, ToolSpan>(); const out: ToolSpan[] = [];
  events.forEach((e, i) => {
    const id = typeof e.payload.toolCallId === 'string' ? e.payload.toolCallId : `${e.stepId ?? ''}:${i}`;
    if (e.type === 'TOOL_CALL_REQUESTED') { const s: ToolSpan = { toolCallId: id, tool: String(e.payload.tool ?? '?'), startIndex: i, endIndex: null, outcome: 'pending', agentId: e.agentId }; open.set(id, s); out.push(s); }
    else if (e.type === 'TOOL_CALL_COMPLETED' || e.type === 'TOOL_CALL_DENIED') {
      const s = open.get(id);
      if (s) { s.endIndex = i; s.outcome = e.type === 'TOOL_CALL_DENIED' ? 'denied' : 'ok'; open.delete(id); }
      else out.push({ toolCallId: id, tool: String(e.payload.tool ?? '?'), startIndex: i, endIndex: i, outcome: e.type === 'TOOL_CALL_DENIED' ? 'denied' : 'ok', agentId: e.agentId });
    }
  });
  return out;
}

/** Cumulative run cost over event positions, taken from COST_RECORDED.runCostMicro when provided (real recorded values only). */
export function costSeries(events: readonly ExecutionEvent[]): Array<{ index: number; runCostMicro: number }> {
  const out: Array<{ index: number; runCostMicro: number }> = []; let acc = 0;
  events.forEach((e, i) => {
    if (e.type !== 'COST_RECORDED') return;
    const c = typeof e.payload.costMicro === 'number' ? e.payload.costMicro : 0;
    acc = typeof e.payload.runCostMicro === 'number' ? e.payload.runCostMicro : acc + c;
    out.push({ index: i, runCostMicro: acc });
  });
  return out;
}

export function windowRange(scrollTop: number, viewport: number, rowH: number, total: number, overscan = 6): { start: number; end: number } {
  const start = Math.max(0, Math.floor(scrollTop / rowH) - overscan);
  const end = Math.min(total, Math.ceil((scrollTop + viewport) / rowH) + overscan);
  return { start, end };
}
