'use client';

import { useMemo } from 'react';
import type { ExecutionEvent } from '@nexora/contracts';
import { EventIcon } from './EventIcon';
import { describeEvent, metaFor, type DescribeCtx } from './eventMeta';

export interface EventStreamProps {
  events: ExecutionEvent[];
  /** maximum rows rendered (most recent) */
  limit?: number;
  agentNames?: Record<string, string>;
  /** newest first (default, feed-style) */
  newestFirst?: boolean;
  onSelectEvent?: (ev: ExecutionEvent) => void;
  selectedEventId?: string | null;
  emptyLabel?: string;
  className?: string;
  /** show the simulated marker on events produced by the simulation provider */
  showSimulatedTag?: boolean;
}

export function formatClock(ts: string): string {
  const d = new Date(ts); if (Number.isNaN(d.getTime())) return '--:--:--';
  return d.toISOString().slice(11, 19);
}

/** Compact live event list. Pure presentation of stored events; new rows are announced politely to assistive tech. */
export function EventStream({ events, limit = 50, agentNames, newestFirst = true, onSelectEvent, selectedEventId, emptyLabel = 'No events yet.', className, showSimulatedTag = false }: EventStreamProps) {
  const ctx = useMemo<DescribeCtx>(() => ({ agentName: (id) => (id ? agentNames?.[id] : undefined) }), [agentNames]);
  const rows = useMemo(() => {
    const tail = events.slice(Math.max(0, events.length - limit));
    return newestFirst ? [...tail].reverse() : tail;
  }, [events, limit, newestFirst]);
  return (
    <ol role="log" aria-live="polite" aria-relevant="additions" aria-label="Execution events" className={['flex flex-col font-mono text-[11px]', className].filter(Boolean).join(' ')}>
      {rows.length === 0 && <li className="px-2 py-3 text-muted">{emptyLabel}</li>}
      {rows.map((ev) => {
        const meta = metaFor(ev.type); const sel = ev.id === selectedEventId;
        const content = (
          <>
            <span className="mt-0.5 shrink-0"><EventIcon category={meta.category} color={meta.color} /></span>
            <span className="shrink-0 text-muted tabular-nums">{formatClock(ev.ts)}</span>
            <span className="min-w-0 flex-1 truncate text-text" title={describeEvent(ev, ctx)}><span style={{ color: meta.color }}>{meta.label}</span><span className="text-muted"> · </span>{describeEvent(ev, ctx)}</span>
            {showSimulatedTag && ev.simulated && <span className="shrink-0 rounded-sm border border-border px-1 text-[9px] text-muted">SIM</span>}
          </>
        );
        const cls = ['flex items-start gap-2 border-b border-border/60 px-2 py-1 text-left', sel ? 'bg-accent/10' : 'hover:bg-elevated/60'].join(' ');
        return (
          <li key={ev.id}>
            {onSelectEvent
              ? <button type="button" className={cls + ' w-full focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent'} onClick={() => onSelectEvent(ev)}>{content}</button>
              : <div className={cls}>{content}</div>}
          </li>
        );
      })}
    </ol>
  );
}

export default EventStream;
