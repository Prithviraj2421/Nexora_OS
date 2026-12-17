'use client';
import * as React from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Bot, CircleCheck, CircleAlert, Network, ShieldCheck, Waypoints } from 'lucide-react';
import { emptyReplayState, formatUsd, type ExecutionEvent, type ReplayState } from '@nexora/contracts';
import { ConstellationPanel } from '@/components/constellation/ConstellationPanel';
import type { ConstellationAgent } from '@/components/constellation/types';
import { ReplayConsole } from '@/components/replay/ReplayConsole';
import { EventIcon } from '@/components/replay/EventIcon';
import { describeEvent, metaFor } from '@/components/replay/eventMeta';
import { WorkflowStudio } from '@/components/studio/WorkflowStudio';
import type { StudioAgent, StudioTool } from '@/components/studio/types';
import { Button, EmptyState, ErrorState, Skeleton, StatusPill } from '@/components/ui';
import { useApiQuery, itemsOf, type ListResponse } from '@/hooks/useApi';
import { apiGet } from '@/lib/api';
import { qk } from '@/lib/query';
import { cn } from '@/lib/cn';
import { formatDateTime, formatDuration } from '@/lib/format';
import type { AgentDto, EventsPage, RunDetailDto, ToolDto } from '@/lib/api-types';
import { ACTIVE_RUN, useRunEvents } from '../_shared/runEvents';
import { SimTag } from '../_shared/kit';

const FALLBACK = ['#5EEAD4', '#60A5FA', '#FBBF24', '#A78BFA', '#F472B6', '#4ADE80'];

export function ReplayPage({ runId }: { runId: string }) {
  const sp = useSearchParams();
  const at = Number(sp.get('at'));
  const runQ = useApiQuery<RunDetailDto>(qk.runs, `/runs/${runId}`, undefined, { refetchInterval: (q) => (q.state.data && ACTIVE_RUN.has(q.state.data.run.status) ? 3000 : false) });
  const live = !!runQ.data && ACTIVE_RUN.has(runQ.data.run.status);
  const evQ = useRunEvents(runId, live);
  const agentsQ = useApiQuery<ListResponse<AgentDto>>(qk.agents, '/agents', { limit: 200 });
  const toolsQ = useApiQuery<ListResponse<ToolDto>>(['tools'], '/tools');

  const events = evQ.data ?? EMPTY_EVENTS;
  const agents = itemsOf(agentsQ.data);
  const [index, setIndex] = React.useState<number | null>(Number.isInteger(at) && at > 0 ? at : null);
  const [frame, setFrame] = React.useState<ReplayState>(() => emptyReplayState());
  const [sel, setSel] = React.useState<string | null>(null);
  const [view, setView] = React.useState<'graph' | 'constellation'>('graph');
  const [lgScreen, setLg] = React.useState(false);
  React.useEffect(() => { const m = window.matchMedia('(min-width: 1280px)'); const f = () => setLg(m.matches); f(); if (window.innerWidth < 768) setView('constellation'); m.addEventListener('change', f); return () => m.removeEventListener('change', f); }, []);

  const meta = React.useMemo(() => Object.fromEntries(agents.map((a, i) => [a.id, { name: a.name, accent: a.accent ?? FALLBACK[i % FALLBACK.length]! }])), [agents]);
  const studioAgents = React.useMemo<StudioAgent[]>(() => agents.map((a, i) => ({ id: a.id, name: a.name, role: a.role, accent: a.accent ?? FALLBACK[i % FALLBACK.length]!, status: a.status, capabilityTags: a.capabilityTags ?? [], allowedTools: a.allowedTools })), [agents]);
  const tools = React.useMemo<StudioTool[]>(() => itemsOf(toolsQ.data).map((t) => ({ name: t.name, description: t.description, risk: t.risk, requiresApproval: t.requiresApprovalByDefault })), [toolsQ.data]);
  const involved = React.useMemo(() => { const s = new Set<string>(); for (const e of events) if (e.agentId) s.add(e.agentId); for (const n of runQ.data?.graph.nodes ?? []) { const d = n.data as { agentId?: string | null }; if (d.agentId) s.add(d.agentId); } return s; }, [events, runQ.data]);
  const cAgents = React.useMemo<ConstellationAgent[]>(() => agents.filter((a) => involved.size === 0 || involved.has(a.id)).map((a, i) => ({
    id: a.id, name: a.name, role: a.role, status: a.status, accent: a.accent ?? FALLBACK[i % FALLBACK.length]!, shape: a.shape ?? 'octahedron',
    costMicro: frame.agents[a.id]?.costMicro ?? 0, budgetLimitMicro: a.budgetLimitMicro ?? 0, budgetUsedMicro: frame.agents[a.id]?.costMicro ?? 0,
    capabilityTags: a.capabilityTags ?? [], allowedTools: a.allowedTools ?? [],
  })), [agents, involved, frame.agents]);

  if (runQ.isPending || evQ.isPending) return <div className="space-y-4"><Skeleton className="h-16" /><Skeleton className="h-96" /><Skeleton className="h-[30rem]" /></div>;
  if (runQ.isError) return (
    <div className="space-y-4"><BackLink />
      <ErrorState error={runQ.error} title={runQ.error.status === 404 ? 'This run does not exist' : 'Could not load this run'} onRetry={() => void runQ.refetch()} retrying={runQ.isFetching} /></div>
  );
  if (evQ.isError) return <div className="space-y-4"><BackLink /><ErrorState error={evQ.error} title="Could not load the run's events" onRetry={() => void evQ.refetch()} retrying={evQ.isFetching} /></div>;
  const d = runQ.data!;
  const run = d.run;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
        <div className="min-w-0">
          <BackLink />
          <h1 className="mt-3 font-display text-3xl font-semibold leading-tight tracking-tight md:text-4xl">{run.name}</h1>
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5">
            <StatusPill domain="run" status={run.status} /><SimTag simulated={d.simulated} />
            <span className="font-mono text-[11px] text-muted">{run.id}</span>
            <span className="font-mono text-[11px] text-muted">{run.trigger} · {formatDateTime(run.createdAt)}{run.startedAt && run.finishedAt ? ` · ${formatDuration(new Date(run.finishedAt).getTime() - new Date(run.startedAt).getTime())}` : ''}</span>
          </div>
        </div>
        <dl className="flex gap-7">
          <Fig k="Recorded cost" v={formatUsd(d.costMicro, 4)} s={d.simulated ? 'simulated' : 'live'} />
          <Fig k="Steps" v={`${d.steps.filter((s) => s.status === 'completed').length}/${d.steps.length}`} s="completed" />
          <Fig k="Tool calls" v={String(d.toolCalls.length)} s={`${d.approvals.length} approvals`} />
        </dl>
      </div>

      <Integrity runId={runId} loaded={events.length} live={live} />

      {run.error && <p role="alert" className="border border-danger/40 bg-danger/[0.05] p-3 text-sm text-danger">Run error: {run.error}</p>}

      <ReplayConsole events={events} agents={meta} index={index ?? undefined} onIndexChange={setIndex} onFrame={(s) => setFrame(s)} initialIndex={Number.isInteger(at) && at > 0 ? Math.min(at, events.length) : 0} />

      {/* synchronised views */}
      <div className="space-y-4">
        {!lgScreen && (
          <div role="tablist" aria-label="Synchronised view" className="flex gap-2 xl:hidden">
            {([['graph', 'Workflow graph', Waypoints], ['constellation', 'Agent view', Network]] as const).map(([v, l, Ic]) => (
              <button key={v} role="tab" type="button" aria-selected={view === v} onClick={() => setView(v)} className={cn('inline-flex items-center gap-2 border px-3 py-1.5 font-mono text-xs', view === v ? 'border-accent/60 bg-accent/10 text-accent' : 'border-border text-muted hover:text-text')}><Ic aria-hidden size={14} />{l}</button>
            ))}
          </div>
        )}
        {(lgScreen || view === 'graph') && (
          <section aria-label="Workflow graph at the replay position" className="min-w-0">
            <p className="mono-label mb-2">Workflow graph · read-only · position {frame.eventCount}</p>
            <WorkflowStudio className="h-[30rem]" graph={d.graph} agents={studioAgents} tools={tools} replay={frame} readOnly />
          </section>
        )}
        {(lgScreen || view === 'constellation') && (
          <section aria-label="Agent constellation at the replay position" className="min-w-0">
            <p className="mono-label mb-2">Agents · replay mode</p>
            {cAgents.length === 0 ? <EmptyState compact title="No agents took part" description="No agent is attributed to this run's events." icon={<Bot size={18} />} /> :
              <ConstellationPanel className="h-[58rem] md:h-[36rem]" agents={cAgents} replay={frame} selectedAgentId={sel} onSelectAgent={setSel} mode="replay" />}
          </section>
        )}
      </div>

      <AgentHistory events={events} index={frame.eventCount} agents={meta} sel={sel} setSel={setSel} involved={[...involved]} onJump={(i) => setIndex(i)} />
    </div>
  );
}
const EMPTY_EVENTS: ExecutionEvent[] = [];

function BackLink() { return <Button asChild variant="ghost" size="sm" className="-ml-3"><Link href="/audit?tab=runs"><ArrowLeft aria-hidden size={14} />All runs</Link></Button>; }
function Fig({ k, v, s }: { k: string; v: string; s: string }) { return <div><dt className="mono-label">{k}</dt><dd className="mt-1.5 font-display text-2xl font-semibold tabular leading-none">{v}</dd><p className="mt-1 font-mono text-[10px] text-muted">{s}</p></div>; }

/** Evidence that replay is read-only: the stored count is re-read from the API on demand and compared with what was loaded. */
function Integrity({ runId, loaded, live }: { runId: string; loaded: number; live: boolean }) {
  const qc = useQueryClient();
  const initial = React.useRef(loaded);
  const [res, setRes] = React.useState<{ runCount: number; ledgerCount: number | null; at: string } | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState<string | null>(null);
  const verify = async () => {
    setBusy(true); setErr(null);
    try {
      const run = await apiGet<RunDetailDto>(`/runs/${runId}`);
      const page = await apiGet<EventsPage & { total?: number }>('/events', { run: runId, includeTotal: true, limit: 1 });
      setRes({ runCount: run.eventCount, ledgerCount: typeof page.total === 'number' ? page.total : null, at: new Date().toLocaleTimeString('en-GB') });
      void qc.invalidateQueries({ queryKey: ['run-events', runId] });
    } catch (e) { setErr(e instanceof Error ? e.message : 'Check failed'); } finally { setBusy(false); }
  };
  const same = res && res.runCount === initial.current && (res.ledgerCount == null || res.ledgerCount === initial.current);
  return (
    <section aria-label="Replay integrity" className="flex flex-wrap items-center gap-x-6 gap-y-3 border border-border bg-surface/60 px-4 py-3">
      <ShieldCheck aria-hidden size={18} className="text-accent" />
      <div className="min-w-0 flex-1 basis-72">
        <p className="text-sm text-text">Replay is read-only. This page only issues GET requests: no tool runs, no model is called, nothing is spent, no event is written.</p>
        <p className="mt-1 font-mono text-[11px] text-muted">{initial.current} stored events loaded{live ? ' · this run is still active, so its count can grow from the live run, not from replay' : ''}</p>
      </div>
      <Button size="sm" variant="secondary" loading={busy} onClick={() => void verify()}>Re-count stored events</Button>
      {res && (
        <p role="status" className={cn('flex items-center gap-2 font-mono text-[11px]', same ? 'text-ok' : 'text-warn')}>
          {same ? <CircleCheck aria-hidden size={14} /> : <CircleAlert aria-hidden size={14} />}
          {same ? `Unchanged: ${res.runCount} in the run, ${res.ledgerCount ?? res.runCount} in the ledger (${res.at}), same as at load.` : `Count is now ${res.runCount} (loaded ${initial.current}).${live ? ' The run is live.' : ''}`}
        </p>
      )}
      {err && <p role="alert" className="font-mono text-[11px] text-danger">{err}</p>}
    </section>
  );
}

function AgentHistory({ events, index, agents, sel, setSel, involved, onJump }: { events: ExecutionEvent[]; index: number; agents: Record<string, { name: string; accent?: string }>; sel: string | null; setSel: (id: string | null) => void; involved: string[]; onJump: (i: number) => void }) {
  const rows = React.useMemo(() => (sel ? events.map((e, i) => ({ e, i })).filter((x) => x.e.agentId === sel) : []), [events, sel]);
  const cost = rows.reduce((s, x) => s + (x.e.type === 'COST_RECORDED' && typeof x.e.payload.costMicro === 'number' ? x.e.payload.costMicro : 0), 0);
  return (
    <section aria-labelledby="ah-h" className="border border-border bg-surface/40">
      <div className="flex flex-wrap items-center gap-3 border-b border-border px-4 py-2.5">
        <h2 id="ah-h" className="mono-label flex items-center gap-2 text-text/80"><span aria-hidden className="size-1 bg-accent" />Selected agent history</h2>
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Choose an agent">
          {involved.map((id) => (
            <button key={id} type="button" aria-pressed={sel === id} onClick={() => setSel(sel === id ? null : id)} className={cn('inline-flex items-center gap-1.5 border px-2 py-0.5 font-mono text-[11px]', sel === id ? 'border-accent/70 bg-accent/10 text-accent' : 'border-border text-muted hover:text-text')}>
              <span aria-hidden className="size-2 rounded-full" style={{ background: agents[id]?.accent ?? '#8E9CAE' }} />{agents[id]?.name ?? id.slice(0, 8)}
            </button>
          ))}
        </div>
        {sel && <span className="ml-auto font-mono text-[11px] text-muted">{rows.length} events · {formatUsd(cost, 4)} recorded</span>}
      </div>
      {!sel ? <p className="p-4 text-sm text-muted">Select an agent in the constellation, or choose one above, to list everything it did in this run. Click an event to jump the replay there.</p> : (
        <ol className="max-h-72 overflow-y-auto" aria-label={`Events of ${agents[sel]?.name ?? 'agent'}`}>
          {rows.map(({ e, i }) => { const m = metaFor(e.type); const future = i >= index; return (
            <li key={e.id}><button type="button" onClick={() => onJump(i + 1)} className={cn('flex w-full items-center gap-3 border-b border-border/50 px-4 py-1.5 text-left font-mono text-[11px] hover:bg-white/[0.03]', future && 'opacity-45', i === index - 1 && 'bg-warn/10')}>
              <span className="w-8 text-right tabular text-muted">{e.seq}</span><EventIcon category={m.category} color={m.color} /><span className="w-36 shrink-0 truncate" style={{ color: m.color }}>{m.label}</span><span className="min-w-0 flex-1 truncate text-text/85">{describeEvent(e, { agentName: (id) => (id ? agents[id]?.name : undefined) })}</span>{future && <span className="shrink-0 text-muted">not yet</span>}
            </button></li>); })}
        </ol>
      )}
    </section>
  );
}
