'use client';

import dynamic from 'next/dynamic';
import { Component, useCallback, useEffect, useMemo, useRef, useState, type ErrorInfo, type ReactNode } from 'react';
import { formatUsd } from '@nexora/contracts';
import type { ConstellationAgent, ConstellationProps, PerfSample } from './types';
import { BUDGET_TONE_COLOR, STATE_META, agentVisual, coreState } from './derive';
import Constellation2D from './Constellation2D';

const Constellation3D = dynamic(() => import('./Constellation3D'), {
  ssr: false,
  loading: () => <div className="grid h-full w-full place-items-center font-mono text-xs text-muted">Loading 3D scene…</div>,
});

const cx = (...a: Array<string | false | null | undefined>) => a.filter(Boolean).join(' ');

/* ---------------------------------------------------------------- environment helpers */
export function detectWebGL(): boolean {
  try {
    const c = document.createElement('canvas');
    const gl = c.getContext('webgl2') ?? c.getContext('webgl') ?? c.getContext('experimental-webgl');
    const ok = !!gl;
    (gl as WebGLRenderingContext | null)?.getExtension('WEBGL_lose_context')?.loseContext();
    return ok;
  } catch { return false; }
}

function useMedia(query: string): boolean | null {
  const [v, setV] = useState<boolean | null>(null);
  useEffect(() => {
    const m = window.matchMedia(query); const on = () => setV(m.matches); on();
    m.addEventListener('change', on); return () => m.removeEventListener('change', on);
  }, [query]);
  return v;
}

class SceneBoundary extends Component<{ onError: (e: Error) => void; children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  override componentDidCatch(error: Error, _info: ErrorInfo) { this.props.onError(error); }
  override render() { return this.state.failed ? null : this.props.children; }
}

/* ---------------------------------------------------------------- DOM pieces */
function BudgetMeter({ used, limit }: { used: number; limit: number }) {
  const ratio = limit > 0 ? Math.min(1, used / limit) : 0;
  const tone = ratio >= 0.95 ? 'danger' : ratio >= 0.75 ? 'warn' : 'ok';
  return (
    <div>
      <div className="mb-1 flex justify-between font-mono text-[11px] text-muted">
        <span>BUDGET</span><span>{formatUsd(used)} / {limit > 0 ? formatUsd(limit) : 'no limit set'}{limit > 0 && ` · ${Math.round(ratio * 100)}%`}</span>
      </div>
      <div role="meter" aria-label="Budget used" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(ratio * 100)} className="h-1.5 w-full overflow-hidden rounded-sm bg-border">
        <div className="h-full" style={{ width: `${ratio * 100}%`, background: BUDGET_TONE_COLOR[tone] }} />
      </div>
    </div>
  );
}

function Chip({ children, tone }: { children: ReactNode; tone?: string }) {
  return <span className="inline-flex items-center rounded-sm border border-border bg-bg/60 px-1.5 py-0.5 font-mono text-[10px] text-muted" style={tone ? { color: tone, borderColor: tone + '66' } : undefined}>{children}</span>;
}

/**
 * `overlay`: floats over the scene (only used when the panel is wide, where the scene is large enough that it does not hide the nodes).
 * Otherwise it is an ordinary block under the scene, so on narrow panels it never covers the agents you may want to click next.
 */
function Inspector({ agent, replay, onOpen, onClose, overlay }: { agent: ConstellationAgent; replay: ConstellationProps['replay']; onOpen?: (id: string) => void; onClose: () => void; overlay: boolean }) {
  const v = agentVisual(agent, replay);
  const step = v.stepId ? replay.steps[v.stepId] : undefined;
  const task = agent.currentTaskTitle ?? step?.label;
  return (
    <aside aria-label={`Agent inspector: ${agent.name}`} className={overlay
      ? 'pointer-events-auto absolute bottom-3 left-3 z-20 hidden w-[min(340px,calc(100%-24px))] rounded-md border border-border bg-surface/95 p-3 shadow-xl backdrop-blur @3xl:block'
      : 'rounded-md border border-border bg-surface/95 p-3 @3xl:hidden'}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-2"><span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: agent.accent }} /><h3 className="truncate font-display text-sm font-semibold text-text">{agent.name}</h3></div>
          <p className="mt-0.5 truncate font-mono text-[11px] text-muted">{agent.role} · {agent.status}</p>
        </div>
        <button type="button" onClick={onClose} aria-label="Close inspector" className="rounded-sm px-1.5 py-0.5 font-mono text-xs text-muted hover:text-text focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">✕</button>
      </div>
      <div className="mt-2 flex items-center gap-2 font-mono text-[11px]"><span className="inline-block h-2 w-2 rounded-full" style={{ background: v.color }} /><span style={{ color: v.color }}>{v.label.toUpperCase()}</span><span className="text-muted">· {STATE_META[v.state].description}</span></div>
      <p className="mt-2 text-xs text-text"><span className="font-mono text-[11px] text-muted">TASK </span>{task ?? <span className="text-muted">No task in progress</span>}</p>
      <div className="mt-2"><BudgetMeter used={agent.budgetUsedMicro} limit={agent.budgetLimitMicro} /></div>
      <p className="mt-1 font-mono text-[11px] text-muted">Cost attributed: {formatUsd(agent.costMicro)}{replay.simulated ? ' (simulated)' : ''}</p>
      {(agent.allowedTools.length > 0 || agent.capabilityTags.length > 0) && (
        <div className="mt-2 flex flex-wrap gap-1" aria-label="Permissions and capabilities">
          {agent.allowedTools.map((t) => <Chip key={`t-${t}`} tone="#60A5FA">tool:{t}</Chip>)}
          {agent.capabilityTags.map((t) => <Chip key={`c-${t}`}>{t}</Chip>)}
        </div>
      )}
      {onOpen && <button type="button" onClick={() => onOpen(agent.id)} className="mt-3 w-full rounded-sm border border-accent/50 bg-accent/10 px-3 py-1.5 font-mono text-xs text-accent hover:bg-accent/20 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">Open agent →</button>}
    </aside>
  );
}

function AgentList({ agents, replay, selectedAgentId, onSelect }: { agents: ConstellationAgent[]; replay: ConstellationProps['replay']; selectedAgentId: string | null; onSelect: (id: string | null) => void }) {
  return (
    <ul aria-label="Agents" className="grid grid-cols-1 gap-1 @lg:grid-cols-2 @3xl:flex @3xl:flex-col">
      {agents.map((a) => {
        const v = agentVisual(a, replay); const sel = a.id === selectedAgentId;
        return (
          <li key={a.id}>
            <button type="button" aria-pressed={sel} onClick={() => onSelect(sel ? null : a.id)}
              className={cx('flex w-full items-center gap-2 rounded-sm border px-2 py-1.5 text-left transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent', sel ? 'border-accent/60 bg-accent/10' : 'border-border bg-surface/60 hover:bg-elevated', v.dimmed && 'opacity-60')}>
              <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: a.accent }} />
              <span className="min-w-0 flex-1"><span className="block truncate text-xs text-text">{a.name}</span><span className="block truncate font-mono text-[10px] text-muted">{a.role}</span></span>
              <span className="text-right font-mono text-[10px]"><span className="block" style={{ color: v.color }}>{v.label}</span><span className="block text-muted">{Math.round(v.budgetRatio * 100)}% budget</span></span>
            </button>
          </li>
        );
      })}
      {agents.length === 0 && <li className="rounded-sm border border-dashed border-border p-3 text-xs text-muted">No agents yet.</li>}
    </ul>
  );
}

function ToolbarButton({ pressed, onClick, children, disabled, title }: { pressed?: boolean; onClick: () => void; children: ReactNode; disabled?: boolean; title?: string }) {
  return (
    <button type="button" onClick={onClick} disabled={disabled} aria-pressed={pressed} title={title}
      className={cx('rounded-sm border px-2 py-1 font-mono text-[11px] transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-40',
        pressed ? 'border-accent/60 bg-accent/15 text-accent' : 'border-border bg-surface text-muted hover:text-text')}>{children}</button>
  );
}

/* ---------------------------------------------------------------- panel */
export function ConstellationPanel({ agents, replay, selectedAgentId, onSelectAgent, onOpenAgent, mode, reducedMotion, className }: ConstellationProps) {
  const osReduced = useMedia('(prefers-reduced-motion: reduce)');
  const isMobile = useMedia('(max-width: 767px)');
  const reduced = reducedMotion ?? osReduced ?? false;
  const [mounted, setMounted] = useState(false);
  const [webgl, setWebgl] = useState<boolean | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [userView, setUserView] = useState<'3d' | '2d' | null>(null);
  const [paused, setPaused] = useState(false);
  const [followPath, setFollowPath] = useState(false);
  const [resetNonce, setResetNonce] = useState(0);
  const [visible, setVisible] = useState(true);
  const [perf, setPerf] = useState(false);
  const [sample, setSample] = useState<PerfSample | null>(null);
  const host = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setMounted(true); setWebgl(detectWebGL());
    setPerf(process.env.NODE_ENV !== 'production' && new URLSearchParams(window.location.search).get('perf') === '1');
  }, []);
  useEffect(() => {
    const el = host.current; if (!el) return;
    let inView = true; let tabVisible = document.visibilityState !== 'hidden';
    const upd = () => setVisible(inView && tabVisible);
    const io = new IntersectionObserver((e) => { inView = e[0]?.isIntersecting ?? true; upd(); }, { threshold: 0.01 });
    const vc = () => { tabVisible = document.visibilityState !== 'hidden'; upd(); };
    io.observe(el); document.addEventListener('visibilitychange', vc);
    return () => { io.disconnect(); document.removeEventListener('visibilitychange', vc); };
  }, []);

  const view: '3d' | '2d' = failed || webgl === false ? '2d' : userView ?? (isMobile ? '2d' : '3d');
  const can3d = webgl === true && !failed;
  const selected = useMemo(() => agents.find((a) => a.id === selectedAgentId) ?? null, [agents, selectedAgentId]);
  const core = coreState(replay);
  const onContextLost = useCallback(() => setFailed('WebGL context was lost'), []);
  const onBoundary = useCallback((e: Error) => setFailed(e.message || 'WebGL scene failed'), []);
  const onPerf = useCallback((s: PerfSample) => { setSample(s); (window as unknown as { __nexoraPerf?: PerfSample }).__nexoraPerf = s; }, []);

  const counts = useMemo(() => {
    const c: Record<string, number> = {}; for (const a of agents) { const s = agentVisual(a, replay).state; c[s] = (c[s] ?? 0) + 1; } return c;
  }, [agents, replay]);
  const summary = agents.length === 0 ? 'No agents.' : `${agents.length} agents. ` + Object.entries(counts).map(([s, n]) => `${n} ${STATE_META[s as keyof typeof STATE_META].label.toLowerCase()}`).join(', ') + `. ${core.label}.`;
  const isReplay = mode === 'replay';

  return (
    <section aria-label="Agent constellation" className={cx('@container relative flex min-h-[460px] flex-col rounded-md border bg-surface/40', isReplay ? 'border-warn/70' : 'border-border', className)}
      style={isReplay ? { backgroundImage: 'repeating-linear-gradient(135deg, rgba(251,191,36,0.07) 0 8px, transparent 8px 16px)' } : undefined}>
      <header className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2">
        <h2 className="font-display text-xs font-semibold uppercase tracking-[0.18em] text-text">Agent constellation</h2>
        <span className={cx('rounded-sm border px-1.5 py-0.5 font-mono text-[10px]', isReplay ? 'border-warn/70 bg-warn/15 text-warn' : 'border-ok/40 bg-ok/10 text-ok')}>{isReplay ? 'REPLAY · read-only' : 'LIVE'}</span>
        <span className="font-mono text-[10px] text-muted" style={{ color: core.color }}>{core.label}</span>
        <div className="ml-auto flex flex-wrap items-center gap-1.5" role="toolbar" aria-label="Constellation controls">
          <ToolbarButton pressed={view === '2d'} onClick={() => setUserView(view === '2d' ? '3d' : '2d')} disabled={view === '2d' && !can3d} title={can3d ? 'Switch between 3D and accessible 2D view' : 'WebGL is unavailable; showing 2D'}>{view === '3d' ? '2D view' : '3D view'}</ToolbarButton>
          <ToolbarButton pressed={paused} onClick={() => setPaused((p) => !p)} title="Pause non-essential animation">{paused ? 'Resume motion' : 'Pause motion'}</ToolbarButton>
          <ToolbarButton pressed={followPath} onClick={() => setFollowPath((p) => !p)} title="Highlight the chain of steps currently executing">Follow path</ToolbarButton>
          <ToolbarButton onClick={() => setResetNonce((n) => n + 1)} disabled={view !== '3d'} title="Reset camera">Reset camera</ToolbarButton>
        </div>
      </header>
      <p className="sr-only" aria-live="polite">{summary}</p>

      <div className="grid min-h-0 flex-1 grid-cols-1 @3xl:grid-cols-[minmax(0,1fr)_260px]">
        <div ref={host} className="relative min-h-[340px] flex-1 overflow-hidden">
          {mounted && view === '3d' && can3d && (
            <SceneBoundary onError={onBoundary}>
              <div className="absolute inset-0" role="img" aria-label={`3D agent constellation. ${summary} Use the agent list for keyboard access.`}>
                <Constellation3D agents={agents} replay={replay} selectedAgentId={selectedAgentId} onSelectAgent={onSelectAgent} mode={mode} reducedMotion={reduced}
                  paused={paused} followPath={followPath} resetNonce={resetNonce} visible={visible} perf={perf} onContextLost={onContextLost} onPerf={onPerf} />
              </div>
            </SceneBoundary>
          )}
          {mounted && view === '2d' && (
            <div className="absolute inset-0"><Constellation2D agents={agents} replay={replay} selectedAgentId={selectedAgentId} onSelectAgent={onSelectAgent} reducedMotion={reduced || paused} mode={mode} followPath={followPath} /></div>
          )}
          {failed && <p role="status" className="absolute left-3 top-3 z-10 rounded-sm border border-warn/50 bg-bg/90 px-2 py-1 font-mono text-[11px] text-warn">3D unavailable ({failed}). Showing the 2D view with identical information.</p>}
          {webgl === false && !failed && <p role="status" className="absolute left-3 top-3 z-10 rounded-sm border border-warn/50 bg-bg/90 px-2 py-1 font-mono text-[11px] text-warn">WebGL is not available in this browser. Showing the 2D view.</p>}
          {isReplay && <div className="pointer-events-none absolute right-3 top-3 z-10 rounded-sm border border-warn/70 bg-bg/90 px-2 py-1 font-mono text-[10px] tracking-wider text-warn">REPLAY — no tools executed, no spend</div>}
          {perf && view === '3d' && (
            <div className="absolute right-3 top-12 z-20 rounded-sm border border-border bg-bg/90 px-2 py-1 font-mono text-[10px] leading-4 text-muted" data-testid="perf-readout">
              {sample ? <>FPS {sample.fps} · draw calls {sample.calls} · tris {sample.triangles}<br />geoms {sample.geometries} · tex {sample.textures} · dpr {sample.dpr.toFixed(2)} · {sample.frameloop}<br /><span className="max-w-[260px] truncate">{sample.renderer}</span></> : 'measuring…'}
              <br />{paused || reduced ? 'frameloop demand (paused / reduced motion)' : ''}
            </div>
          )}
          {selected && <Inspector overlay agent={selected} replay={replay} onOpen={onOpenAgent} onClose={() => onSelectAgent(null)} />}
        </div>
        <div className="flex flex-col gap-3 border-t border-border p-3 @3xl:border-l @3xl:border-t-0">
          {selected && <Inspector overlay={false} agent={selected} replay={replay} onOpen={onOpenAgent} onClose={() => onSelectAgent(null)} />}
          <h3 className="font-mono text-[10px] uppercase tracking-wider text-muted">Agents · {agents.length}</h3>
          <div className="max-h-[300px] overflow-y-auto @3xl:max-h-none @3xl:flex-1"><AgentList agents={agents} replay={replay} selectedAgentId={selectedAgentId} onSelect={onSelectAgent} /></div>
          <dl className="grid grid-cols-2 gap-x-2 gap-y-1 border-t border-border pt-2 font-mono text-[10px] text-muted" aria-label="Legend">
            {(Object.keys(STATE_META) as Array<keyof typeof STATE_META>).map((k) => (
              <div key={k} className="flex items-center gap-1.5"><dt className="h-1.5 w-1.5 rounded-full" style={{ background: STATE_META[k].color }} /><dd>{STATE_META[k].label}</dd></div>
            ))}
          </dl>
        </div>
      </div>
    </section>
  );
}

export default ConstellationPanel;
