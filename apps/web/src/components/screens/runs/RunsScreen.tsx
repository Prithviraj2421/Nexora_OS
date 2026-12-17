'use client';
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { Activity, Search } from 'lucide-react';
import { useApiQuery } from '@/hooks/useApi';
import { Button, EmptyState, ErrorState, Input, Progress, SectionHeader, SkeletonRows, StatusPill } from '@/components/ui';
import { qk } from '@/lib/query';
import { relativeTime, usd, formatDuration } from '@/lib/format';
import { cn } from '@/lib/cn';
import type { OverviewResponse, Page, RunListItemDto } from '@/lib/api-types';
import { ModeBadge } from '../ops/badges';
import { isActiveRunStatus, useNow, useOverview } from '../ops/hooks';
import { RunDetailScreen } from './RunDetailScreen';

const FILTERS: Array<{ key: string; label: string; status?: string; counts?: (o: OverviewResponse) => number }> = [
  { key: 'all', label: 'All', counts: (o) => o.runs.total },
  { key: 'active', label: 'In flight', status: 'running,created,paused_approval,paused_budget', counts: (o) => o.runs.byStatus.running + o.runs.byStatus.created + o.runs.byStatus.paused_approval + o.runs.byStatus.paused_budget },
  { key: 'approval', label: 'Needs approval', status: 'paused_approval', counts: (o) => o.runs.byStatus.paused_approval },
  { key: 'budget', label: 'Budget blocked', status: 'paused_budget', counts: (o) => o.runs.byStatus.paused_budget },
  { key: 'completed', label: 'Completed', status: 'completed', counts: (o) => o.runs.byStatus.completed },
  { key: 'failed', label: 'Failed', status: 'failed', counts: (o) => o.runs.byStatus.failed },
  { key: 'cancelled', label: 'Cancelled', status: 'cancelled', counts: (o) => o.runs.byStatus.cancelled },
];

function RunRow({ r, now }: { r: RunListItemDto; now: number }) {
  const active = isActiveRunStatus(r.status);
  const pct = r.stepCount ? (r.completedSteps / r.stepCount) * 100 : 0;
  const start = r.startedAt ? new Date(r.startedAt).getTime() : null;
  const dur = start ? (r.finishedAt ? new Date(r.finishedAt).getTime() : now) - start : null;
  const tone = r.status === 'paused_budget' || r.status === 'failed' ? 'danger' : r.status === 'paused_approval' ? 'warn' : 'accent';
  return (
    <li>
      <Link href={`/runs/${r.id}`} className="group grid items-center gap-x-6 gap-y-2 px-4 py-3.5 hover:bg-white/[0.025] md:grid-cols-[minmax(0,1.6fr)_13rem_minmax(7rem,9rem)_12rem]">
        <div className="min-w-0">
          <p className="truncate font-display text-[15px] font-medium text-text group-hover:text-accent">{r.name}</p>
          <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] text-muted"><span>{r.id.slice(0, 8)}</span><span>{r.trigger}</span>{r.pendingApprovals > 0 && <span className="text-warn">{r.pendingApprovals} approval{r.pendingApprovals === 1 ? '' : 's'} waiting</span>}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2"><StatusPill domain="run" status={r.status} size="sm" /><ModeBadge simulated={r.simulated} size="sm" /></div>
        <div>
          <div className="mb-1 flex justify-between font-mono text-[11px] text-muted"><span>{r.completedSteps}/{r.stepCount} steps</span></div>
          <Progress value={pct} label={`${r.name} progress`} tone={tone} className={cn(!active && 'opacity-60')} />
        </div>
        <div className="font-mono text-[11px] text-muted md:text-right"><p className="text-text">{usd(r.costMicro)}{r.simulated ? ' sim' : ''}</p><p>{dur != null ? `${formatDuration(dur)} · ` : ''}{relativeTime(r.startedAt ?? r.createdAt)}</p></div>
      </Link>
    </li>
  );
}

function RunList() {
  const ov = useOverview();
  const [filter, setFilter] = useState('all');
  const [mode, setMode] = useState<'all' | 'live' | 'sim'>('all');
  const [search, setSearch] = useState('');
  const [limit, setLimit] = useState(50);
  const now = useNow(5000);
  const f = FILTERS.find((x) => x.key === filter)!;
  const q = useApiQuery<Page<RunListItemDto>>(qk.runs, '/runs', { status: f.status, simulated: mode === 'all' ? undefined : mode === 'sim', q: search.trim() || undefined, limit }, { placeholderData: (p) => p, refetchInterval: 10_000 });
  const items = q.data?.items ?? [];
  const inflight = useMemo(() => items.filter((r) => isActiveRunStatus(r.status)), [items]);
  const history = useMemo(() => items.filter((r) => !isActiveRunStatus(r.status)), [items]);
  const grouped = filter === 'all';
  return (
    <div className="space-y-8">
      <SectionHeader kicker="Execution" title="Live Runs" lede="Every workflow execution, newest first. Open a run to follow its graph, event stream, cost and approvals as they happen."
        />
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
        <div role="group" aria-label="Filter runs by status" className="flex flex-wrap gap-1.5">
          {FILTERS.map((x) => {
            const n = ov.data ? x.counts?.(ov.data) : undefined;
            return <button key={x.key} type="button" aria-pressed={filter === x.key} onClick={() => setFilter(x.key)} className={cn('inline-flex h-8 items-center gap-2 border px-3 text-xs', filter === x.key ? 'border-accent/60 bg-accent/10 text-accent' : 'border-border-strong text-muted hover:text-text')}>{x.label}{n != null && <span className="font-mono tabular text-[11px] opacity-80">{n}</span>}</button>;
          })}
        </div>
        <div role="group" aria-label="Filter by mode" className="flex gap-1.5">
          {([['all', 'Any mode'], ['live', 'Live'], ['sim', 'Simulated']] as const).map(([k, l]) => <button key={k} type="button" aria-pressed={mode === k} onClick={() => setMode(k)} className={cn('h-8 border px-3 text-xs', mode === k ? 'border-accent-2/60 bg-accent-2/10 text-accent-2' : 'border-border text-muted hover:text-text')}>{l}</button>)}
        </div>
        <label className="relative ml-auto block w-full sm:w-64"><span className="sr-only">Search runs by name</span><Search aria-hidden size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted" /><Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search runs" className="pl-8" /></label>
      </div>

      {q.isPending ? <SkeletonRows rows={6} /> : q.isError ? <ErrorState error={q.error} onRetry={() => void q.refetch()} retrying={q.isFetching} /> : items.length === 0 ? (
        <EmptyState icon={<Activity size={18} />} title={filter === 'all' && !search ? 'No runs yet' : 'No runs match these filters'} description={filter === 'all' && !search ? 'Nothing has executed. Launch a mission from Mission Control or start a Demo Playground scenario; progress streams in here live.' : 'Widen the filters or clear the search to see more runs.'}
          action={<Button asChild size="sm" variant="secondary"><Link href="/">Open Mission Control</Link></Button>} />
      ) : (
        <div className="space-y-8">
          {grouped && inflight.length > 0 && (
            <section aria-label="Runs in flight"><h2 className="mono-label mb-3 flex items-center gap-2 text-accent"><span aria-hidden className="size-1.5 animate-blink bg-accent" />In flight · {inflight.length}</h2><ul className="divide-y divide-border/60 border border-accent/30 bg-surface/70">{inflight.map((r) => <RunRow key={r.id} r={r} now={now} />)}</ul></section>
          )}
          <section aria-label="Run history">
            {grouped && inflight.length > 0 && <h2 className="mono-label mb-3">History · {history.length}</h2>}
            <ul className="divide-y divide-border/60 border border-border bg-surface/70">{(grouped ? history : items).map((r) => <RunRow key={r.id} r={r} now={now} />)}</ul>
          </section>
          {q.data?.nextCursor && <div className="flex justify-center"><Button variant="secondary" loading={q.isFetching} onClick={() => setLimit((l) => l + 50)}>Load more runs</Button></div>}
        </div>
      )}
    </div>
  );
}

/** `/runs` = list, `/runs/:id` = detail (optional catch-all route). */
export function RunsScreen({ runId }: { runId?: string }) {
  return runId ? <RunDetailScreen runId={runId} /> : <RunList />;
}
