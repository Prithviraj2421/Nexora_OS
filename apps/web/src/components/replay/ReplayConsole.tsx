'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { formatUsd, type ExecutionEvent, type ReplayState } from '@nexora/contracts';
import { EventIcon } from './EventIcon';
import { CATEGORIES, CATEGORY_META, describeEvent, laneOf, metaFor, type DescribeCtx, type EventCategory } from './eventMeta';
import { BASE_STEP_MS, FrameCache, SPEEDS, costSeries, stepFrame, toolSpans, visibilityMask, windowRange, type Speed } from './playback';
import { formatClock } from './EventStream';

export interface ReplayFrame { state: ReplayState; index: number; event: ExecutionEvent | null }

export interface ReplayConsoleProps {
  /** Full stored history of one run, ordered by seq. Replay only re-folds these; nothing is executed. */
  events: ExecutionEvent[];
  agents?: Record<string, { name: string; accent?: string }>;
  /** optional controlled position (number of events applied, 0..events.length) */
  index?: number;
  initialIndex?: number;
  onIndexChange?: (index: number) => void;
  /** called whenever the derived frame changes so the host can drive graph + constellation synchronously */
  onFrame?: (state: ReplayState, index: number) => void;
  /** render-prop alternative to onFrame */
  children?: (frame: ReplayFrame) => ReactNode;
  autoPlay?: boolean;
  className?: string;
}

const ROW_H = 28; const LIST_H = 288;
const cx = (...a: Array<string | false | null | undefined>) => a.filter(Boolean).join(' ');

export const REPLAY_BANNER_TEXT = 'REPLAY — read-only, no tools executed, no spend';

export function ReplayBanner({ simulated, runName }: { simulated?: boolean; runName?: string }) {
  return (
    <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-warn/60 px-3 py-2"
      style={{ backgroundImage: 'repeating-linear-gradient(135deg, rgba(251,191,36,0.16) 0 10px, rgba(251,191,36,0.05) 10px 20px)' }}>
      <span className="inline-flex items-center gap-2 font-mono text-xs font-medium tracking-wider text-warn"><span aria-hidden="true">◷</span>{REPLAY_BANNER_TEXT}</span>
      {runName && <span className="truncate font-mono text-[11px] text-text">{runName}</span>}
      {simulated !== undefined && <span className="ml-auto rounded-sm border border-border bg-bg/60 px-1.5 py-0.5 font-mono text-[10px] text-muted">{simulated ? 'SIMULATED RUN' : 'LIVE-PROVIDER RUN'}</span>}
    </div>
  );
}

const btn = 'rounded-sm border border-border bg-surface px-2 py-1 font-mono text-xs text-text transition-colors hover:bg-elevated focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-40';

export function ReplayConsole({ events, agents, index: controlled, initialIndex = 0, onIndexChange, onFrame, children, autoPlay = false, className }: ReplayConsoleProps) {
  const N = events.length;
  const [inner, setInner] = useState(() => Math.max(0, Math.min(N, initialIndex)));
  const index = Math.max(0, Math.min(N, controlled ?? inner));
  const indexRef = useRef(index); indexRef.current = index;
  const setIndex = useCallback((v: number) => {
    const c = Math.max(0, Math.min(N, Math.round(v)));
    if (c === indexRef.current) return;
    indexRef.current = c; setInner(c); onIndexChange?.(c);
  }, [N, onIndexChange]);

  const [playing, setPlaying] = useState(autoPlay);
  const [speed, setSpeed] = useState<Speed>(1);
  const [cats, setCats] = useState<ReadonlySet<EventCategory> | null>(null);
  const [agentFilter, setAgentFilter] = useState<string | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);

  // ----- derived frame (memoised, incremental)
  const cache = useMemo(() => new FrameCache(events), [events]);
  const state = useMemo(() => cache.frame(index), [cache, index]);
  const event = index > 0 ? events[index - 1] ?? null : null;
  const onFrameRef = useRef(onFrame); onFrameRef.current = onFrame;
  useEffect(() => { onFrameRef.current?.(state, index); }, [state, index]);

  // ----- labels
  const stepLabels = useMemo(() => {
    const m = new Map<string, string>();
    const rc = events.find((e) => e.type === 'RUN_CREATED');
    const nodes = rc && Array.isArray(rc.payload.nodes) ? (rc.payload.nodes as Array<{ stepId?: string; label?: string }>) : [];
    for (const n of nodes) if (n.stepId && n.label) m.set(n.stepId, n.label);
    return m;
  }, [events]);
  const ctx = useMemo<DescribeCtx>(() => ({ agentName: (id) => (id ? agents?.[id]?.name : undefined), stepLabel: (id) => (id ? stepLabels.get(id) : undefined) }), [agents, stepLabels]);

  // ----- filters
  const present = useMemo(() => {
    const c = new Map<EventCategory, number>(); const a = new Set<string>();
    for (const e of events) { const k = metaFor(e.type).category; c.set(k, (c.get(k) ?? 0) + 1); if (e.agentId) a.add(e.agentId); }
    return { cats: CATEGORIES.filter((k) => c.has(k)).map((k) => ({ k, n: c.get(k)! })), agents: [...a] };
  }, [events]);
  const mask = useMemo(() => visibilityMask(events, { categories: cats, agentId: agentFilter }), [events, cats, agentFilter]);
  const rows = useMemo(() => { const r: number[] = []; mask.forEach((v, k) => { if (v) r.push(k); }); return r; }, [mask]);
  const toggleCat = (k: EventCategory) => setCats((prev) => { const s = new Set(prev ?? present.cats.map((c) => c.k)); if (s.has(k)) s.delete(k); else s.add(k); return s.size === present.cats.length ? null : s; });

  // ----- playback: rAF only advances an index over stored events
  useEffect(() => {
    if (!playing) return;
    if (indexRef.current >= N) { setPlaying(false); return; }
    let raf = 0; let last = performance.now(); let acc = 0;
    const tick = (now: number) => {
      acc += now - last; last = now; const per = BASE_STEP_MS / speed;
      if (acc >= per) {
        const steps = Math.floor(acc / per); acc -= steps * per;
        const next = Math.min(N, indexRef.current + steps); setIndex(next);
        if (next >= N) { setPlaying(false); return; }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, speed, N, setIndex]);

  const stepBy = (dir: 1 | -1) => { setPlaying(false); setIndex(stepFrame(mask, indexRef.current, dir)); };
  const togglePlay = () => { if (!playing && indexRef.current >= N) setIndex(0); setPlaying((p) => !p); };

  // keep current row visible
  useEffect(() => {
    const el = listRef.current; if (!el || index === 0) return;
    const pos = rows.indexOf(index - 1); if (pos < 0) return;
    const top = pos * ROW_H; if (top < el.scrollTop || top > el.scrollTop + LIST_H - ROW_H) el.scrollTop = Math.max(0, top - LIST_H / 2);
  }, [index, rows]);

  const onKey = (e: React.KeyboardEvent) => {
    const t = e.target as HTMLElement; if (['INPUT', 'SELECT', 'TEXTAREA', 'BUTTON'].includes(t.tagName)) return;
    if (e.key === 'ArrowRight') { e.preventDefault(); stepBy(1); } else if (e.key === 'ArrowLeft') { e.preventDefault(); stepBy(-1); }
    else if (e.key === ' ') { e.preventDefault(); togglePlay(); } else if (e.key === 'Home') { e.preventDefault(); setIndex(0); } else if (e.key === 'End') { e.preventDefault(); setIndex(N); }
  };

  // ----- lanes
  const spans = useMemo(() => toolSpans(events), [events]);
  const costs = useMemo(() => costSeries(events), [events]);
  const laneMarks = useMemo(() => {
    const a: number[] = []; const b: number[] = []; const m: number[] = [];
    events.forEach((e, i) => { const l = laneOf(e.type); if (l === 'approval') a.push(i); else if (l === 'budget' && e.type !== 'COST_RECORDED') b.push(i); else if (l === 'memory') m.push(i); });
    return { approval: a, budget: b, memory: m };
  }, [events]);
  const pct = (i: number) => (N <= 1 ? 0 : ((i + 0.5) / N) * 100);
  const seekFromTrack = (e: React.MouseEvent<HTMLDivElement>) => { const r = e.currentTarget.getBoundingClientRect(); if (r.width > 0) setIndex(Math.round(((e.clientX - r.left) / r.width) * N)); };
  const maxCost = costs.length ? costs[costs.length - 1]!.runCostMicro : 0;
  const costPath = useMemo(() => {
    if (!costs.length || maxCost <= 0) return '';
    return costs.map((c, k) => `${k === 0 ? 'M' : 'L'}${(((c.index + 0.5) / Math.max(1, N)) * 100).toFixed(2)},${(100 - (c.runCostMicro / maxCost) * 88 - 6).toFixed(2)}`).join(' ');
  }, [costs, maxCost, N]);

  const { start, end } = windowRange(scrollTop, LIST_H, ROW_H, rows.length);
  const summary = useMemo(() => {
    const steps = Object.values(state.steps); const done = steps.filter((s) => s.status === 'completed').length;
    return { done, total: steps.length, pending: Object.values(state.approvals).filter((a) => a.status === 'pending').length };
  }, [state]);

  const frame: ReplayFrame = { state, index, event };
  const laneLabel = 'w-[76px] shrink-0 pr-2 text-right font-mono text-[10px] uppercase tracking-wider text-muted';

  return (
    <section aria-label="Replay console" tabIndex={-1} onKeyDown={onKey}
      className={cx('overflow-hidden rounded-md border-2 border-warn/70 bg-surface/50 outline-none', className)}>
      <ReplayBanner simulated={state.runId ? state.simulated : undefined} runName={state.name || undefined} />

      {/* transport */}
      <div className="flex flex-wrap items-center gap-2 px-3 py-2">
        <div className="flex items-center gap-1" role="group" aria-label="Playback controls">
          <button type="button" className={btn} onClick={() => { setPlaying(false); setIndex(0); }} disabled={index === 0} aria-label="Jump to start">⏮</button>
          <button type="button" className={btn} onClick={() => stepBy(-1)} disabled={index === 0} aria-label="Previous event">◀</button>
          <button type="button" className={cx(btn, 'min-w-[72px] border-warn/60 text-warn')} onClick={togglePlay} disabled={N === 0} aria-label={playing ? 'Pause replay' : 'Play replay'}>{playing ? '❚❚ Pause' : '▶ Play'}</button>
          <button type="button" className={btn} onClick={() => stepBy(1)} disabled={index >= N} aria-label="Next event">▶</button>
          <button type="button" className={btn} onClick={() => { setPlaying(false); setIndex(N); }} disabled={index >= N} aria-label="Jump to end">⏭</button>
        </div>
        <div className="flex items-center gap-1" role="group" aria-label="Playback speed">
          {SPEEDS.map((s) => <button key={s} type="button" aria-pressed={speed === s} onClick={() => setSpeed(s)} className={cx(btn, 'px-1.5', speed === s && 'border-accent/60 bg-accent/15 text-accent')}>{s}×</button>)}
        </div>
        <span className="ml-auto font-mono text-[11px] tabular-nums text-muted" aria-live="off">event <span className="text-text">{index}</span> / {N}{event ? ` · seq ${event.seq}` : ''}</span>
      </div>

      <div className="px-3 pb-2">
        <input type="range" min={0} max={N} step={1} value={index} disabled={N === 0} onChange={(e) => { setPlaying(false); setIndex(Number(e.target.value)); }}
          aria-label="Replay position" aria-valuetext={event ? `Event ${index} of ${N}: ${describeEvent(event, ctx)}` : `Before first event (0 of ${N})`}
          className="h-2 w-full cursor-pointer accent-[#FBBF24] focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent" />
      </div>

      {/* lanes */}
      <div className="border-y border-border bg-bg/50 px-3 py-2" aria-label="Timeline lanes">
        <Lane label="Tool calls" labelClass={laneLabel} onSeek={seekFromTrack} playhead={N ? (index / N) * 100 : 0} desc={`${spans.length} tool calls`}>
          {spans.map((s) => {
            const left = pct(s.startIndex); const w = Math.max(0.8, s.endIndex === null ? (N ? ((N - s.startIndex) / N) * 100 : 1) : ((s.endIndex - s.startIndex + 1) / Math.max(1, N)) * 100);
            const color = s.outcome === 'denied' ? '#F87171' : s.outcome === 'pending' ? '#8E9CAE' : '#5EEAD4';
            return <button key={`${s.toolCallId}-${s.startIndex}`} type="button" tabIndex={-1} title={`${s.tool} · ${s.outcome}`} onClick={(e) => { e.stopPropagation(); setPlaying(false); setIndex((s.endIndex ?? s.startIndex) + 1); }}
              className="absolute top-1/2 h-3 -translate-y-1/2 rounded-[2px] border" style={{ left: `${left - 0.35}%`, width: `${w}%`, minWidth: 6, background: color + '55', borderColor: color }} />;
          })}
        </Lane>
        <Lane label="Approvals" labelClass={laneLabel} onSeek={seekFromTrack} playhead={N ? (index / N) * 100 : 0} desc={`${laneMarks.approval.length} approval events`}>
          {laneMarks.approval.map((i) => <Marker key={i} i={i} left={pct(i)} e={events[i]!} ctx={ctx} onJump={(k) => { setPlaying(false); setIndex(k + 1); }} shape="diamond" />)}
        </Lane>
        <Lane label="Budget" labelClass={laneLabel} onSeek={seekFromTrack} playhead={N ? (index / N) * 100 : 0} desc={`${laneMarks.budget.length} budget events`}>
          {costPath && <svg className="pointer-events-none absolute inset-0 h-full w-full" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><path d={costPath} fill="none" stroke="#FB923C" strokeOpacity="0.55" strokeWidth="1.4" vectorEffect="non-scaling-stroke" /></svg>}
          {laneMarks.budget.map((i) => <Marker key={i} i={i} left={pct(i)} e={events[i]!} ctx={ctx} onJump={(k) => { setPlaying(false); setIndex(k + 1); }} shape={events[i]!.type === 'BUDGET_BLOCKED' || events[i]!.type === 'BUDGET_WARNING' ? 'diamond' : 'dot'} />)}
        </Lane>
        <Lane label="Memory" labelClass={laneLabel} onSeek={seekFromTrack} playhead={N ? (index / N) * 100 : 0} desc={`${laneMarks.memory.length} memory events`}>
          {laneMarks.memory.map((i) => <Marker key={i} i={i} left={pct(i)} e={events[i]!} ctx={ctx} onJump={(k) => { setPlaying(false); setIndex(k + 1); }} shape="dot" />)}
        </Lane>
        <p className="mt-1 pl-[76px] font-mono text-[10px] text-muted">Lanes are laid out by event order, not wall-clock time. Budget lane line = cumulative recorded run cost.</p>
      </div>

      {/* filters */}
      <div className="flex flex-wrap items-center gap-1.5 px-3 py-2" role="group" aria-label="Event filters">
        <button type="button" aria-pressed={cats === null} onClick={() => setCats(null)} className={cx('rounded-sm border px-2 py-0.5 font-mono text-[10px]', cats === null ? 'border-accent/60 bg-accent/15 text-accent' : 'border-border text-muted hover:text-text')}>All types</button>
        {present.cats.map(({ k, n }) => {
          const on = cats === null || cats.has(k);
          return (
            <button key={k} type="button" aria-pressed={cats !== null && cats.has(k)} onClick={() => toggleCat(k)}
              className={cx('inline-flex items-center gap-1 rounded-sm border px-2 py-0.5 font-mono text-[10px] transition-opacity', on ? 'text-text' : 'text-muted opacity-60')}
              style={{ borderColor: on ? CATEGORY_META[k].color + '88' : undefined }}>
              <span className="h-1.5 w-1.5 rounded-full" style={{ background: CATEGORY_META[k].color }} />{CATEGORY_META[k].label}<span className="text-muted">{n}</span>
            </button>
          );
        })}
        <label className="ml-auto flex items-center gap-1.5 font-mono text-[10px] text-muted">Agent
          <select value={agentFilter ?? ''} onChange={(e) => setAgentFilter(e.target.value || null)} className="rounded-sm border border-border bg-surface px-1.5 py-0.5 font-mono text-[11px] text-text focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">
            <option value="">All agents</option>
            {present.agents.map((id) => <option key={id} value={id}>{agents?.[id]?.name ?? id.slice(0, 8)}</option>)}
          </select>
        </label>
        <span className="font-mono text-[10px] text-muted">{rows.length}/{N} shown</span>
      </div>

      {/* list + detail */}
      <div className="grid gap-px border-t border-border bg-border lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
        <div ref={listRef} onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)} className="relative overflow-y-auto bg-surface" style={{ height: LIST_H }} role="list" aria-label={`Event log, ${rows.length} events`}>
          <div style={{ height: rows.length * ROW_H, position: 'relative' }}>
            {rows.length === 0 && <p className="p-3 font-mono text-xs text-muted">{N === 0 ? 'No events recorded for this run.' : 'No events match the current filters.'}</p>}
            {rows.slice(start, end).map((k, o) => {
              const e = events[k]!; const meta = metaFor(e.type); const cur = k === index - 1; const future = k >= index;
              return (
                <div role="listitem" key={e.id} style={{ position: 'absolute', top: (start + o) * ROW_H, height: ROW_H, left: 0, right: 0 }}>
                  <button type="button" aria-current={cur ? 'step' : undefined} onClick={() => { setPlaying(false); setIndex(k + 1); }}
                    className={cx('flex h-full w-full items-center gap-2 border-b border-border/50 px-2 text-left font-mono text-[11px] focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent', cur ? 'bg-warn/15' : 'hover:bg-elevated', future && 'opacity-45')}>
                    <span className="w-9 shrink-0 text-right tabular-nums text-muted">{e.seq}</span>
                    <EventIcon category={meta.category} color={meta.color} />
                    <span className="w-[52px] shrink-0 tabular-nums text-muted">{formatClock(e.ts)}</span>
                    <span className="min-w-0 flex-1 truncate text-text" title={describeEvent(e, ctx)}><span style={{ color: meta.color }}>{meta.label}</span> <span className="text-muted">·</span> {describeEvent(e, ctx)}</span>
                  </button>
                </div>
              );
            })}
          </div>
        </div>
        <div className="max-h-[288px] min-h-[200px] overflow-y-auto bg-surface p-3 font-mono text-[11px]" aria-label="Frame detail">
          <h3 className="mb-2 text-[10px] uppercase tracking-wider text-muted">Frame state</h3>
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
            <dt className="text-muted">run</dt><dd className="text-text">{state.status}{state.pauseReason ? ` (${state.pauseReason})` : ''}</dd>
            <dt className="text-muted">steps</dt><dd className="text-text">{summary.done}/{summary.total} completed</dd>
            <dt className="text-muted">cost</dt><dd className="text-text">{formatUsd(state.runCostMicro)}{state.simulated ? ' (simulated)' : ''}</dd>
            <dt className="text-muted">tokens</dt><dd className="text-text">{state.inputTokens} in / {state.outputTokens} out</dd>
            <dt className="text-muted">handoffs</dt><dd className="text-text">{state.activeHandoffs.length} in flight</dd>
            <dt className="text-muted">approvals</dt><dd className="text-text">{summary.pending} pending</dd>
            {state.blocked && <><dt className="text-danger">blocked</dt><dd className="text-danger">{state.blocked.budgetName}</dd></>}
          </dl>
          <h3 className="mb-1 mt-3 text-[10px] uppercase tracking-wider text-muted">Selected event</h3>
          {event ? (
            <>
              <p className="text-text"><span style={{ color: metaFor(event.type).color }}>{event.type}</span> · seq {event.seq} · {event.ts}</p>
              <p className="text-muted">{event.agentId ? `agent ${agents?.[event.agentId]?.name ?? event.agentId.slice(0, 8)}` : 'no agent'}{event.stepId && stepLabels.get(event.stepId) ? ` · step “${stepLabels.get(event.stepId)}”` : ''}{event.simulated ? ' · simulated' : ''}</p>
              <pre className="mt-1 max-h-32 overflow-auto whitespace-pre-wrap break-words rounded-sm border border-border bg-bg/70 p-2 text-[10px] text-muted">{safeJson(event.payload)}</pre>
            </>
          ) : <p className="text-muted">Scrub or step to inspect an event.</p>}
        </div>
      </div>
      {children?.(frame)}
    </section>
  );
}

function safeJson(v: unknown): string { try { const s = JSON.stringify(v, null, 2); return s.length > 2400 ? s.slice(0, 2400) + '\n…[truncated]' : s; } catch { return '[unserializable]'; } }

function Lane({ label, labelClass, children, onSeek, playhead, desc }: { label: string; labelClass: string; children: ReactNode; onSeek: (e: React.MouseEvent<HTMLDivElement>) => void; playhead: number; desc: string }) {
  return (
    <div className="mb-1 flex items-center">
      <span className={labelClass}>{label}</span>
      <div role="img" aria-label={`${label} lane: ${desc}`} onClick={onSeek} className="relative h-6 flex-1 cursor-col-resize overflow-hidden rounded-[2px] border border-border/70 bg-surface/70">
        {children}
        <div className="pointer-events-none absolute inset-y-0 w-px bg-warn" style={{ left: `${playhead}%` }} />
      </div>
    </div>
  );
}

function Marker({ i, left, e, ctx, onJump, shape }: { i: number; left: number; e: ExecutionEvent; ctx: DescribeCtx; onJump: (i: number) => void; shape: 'dot' | 'diamond' }) {
  const meta = metaFor(e.type);
  return (
    <button type="button" tabIndex={-1} title={`${meta.label}: ${describeEvent(e, ctx)}`} onClick={(ev) => { ev.stopPropagation(); onJump(i); }}
      className={cx('absolute top-1/2 -translate-x-1/2 -translate-y-1/2', shape === 'diamond' ? 'h-2.5 w-2.5 rotate-45' : 'h-1.5 w-1.5 rounded-full')} style={{ left: `${left}%`, background: meta.color }} />
  );
}

export default ReplayConsole;
