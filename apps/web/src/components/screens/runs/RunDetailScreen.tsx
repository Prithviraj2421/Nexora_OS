'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { ArrowLeft, ShieldAlert, Wallet, TriangleAlert, RadioTower } from 'lucide-react';
import { useApiQuery } from '@/hooks/useApi';
import { useLiveStore } from '@/stores/live';
import { AnimatedNumber, Button, ErrorState, MeterBar, PanelFrame, Progress, Skeleton, StatusPill } from '@/components/ui';
import { qk } from '@/lib/query';
import { formatDateTime, formatDuration, relativeTime } from '@/lib/format';
import { cn } from '@/lib/cn';
import type { RunDetailDto } from '@/lib/api-types';
import { ModeBadge } from '../ops/badges';
import { humanizeReason, isActiveRunStatus, useAgents, useNow, useRunTimeline } from '../ops/hooks';
import { CancelRunButton, ResumeBudgetButton, BudgetLink, RecoverStep } from './RunActions';
import { RunGraph } from './RunGraph';
import { RunTabs } from './RunTabs';
import { StepContext } from './StepContext';

function Stat({ label, children, className }: { label: string; children: React.ReactNode; className?: string }) {
  return <div className={cn('border-l border-border pl-3', className)}><dt className="mono-label">{label}</dt><dd className="mt-1.5 font-mono text-sm text-text">{children}</dd></div>;
}

export function RunDetailScreen({ runId }: { runId: string }) {
  const q = useApiQuery<RunDetailDto>(qk.runs, `/runs/${runId}`, undefined, { refetchInterval: (s) => (s.state.data && isActiveRunStatus(s.state.data.run.status) ? 8000 : false) });
  const agents = useAgents();
  const { events, replay } = useRunTimeline(runId);
  const conn = useLiveStore((s) => s.connection);
  const [node, setNode] = useState<string | null>(null);
  const now = useNow(1000);
  useEffect(() => { setNode(null); }, [runId]);

  if (q.isPending) return <div className="space-y-4"><Skeleton className="h-24 w-full" /><Skeleton className="h-[640px] w-full" /></div>;
  if (q.isError) return (
    <div className="space-y-4">
      <Link href="/runs" className="inline-flex items-center gap-1.5 text-sm text-accent hover:underline"><ArrowLeft aria-hidden size={14} />All runs</Link>
      <ErrorState error={q.error} onRetry={() => void q.refetch()} retrying={q.isFetching} title={q.error.status === 404 ? 'This run does not exist' : 'Could not load the run'} />
    </div>
  );
  const d = q.data, r = d.run;
  const active = isActiveRunStatus(r.status);
  const end = r.finishedAt ? new Date(r.finishedAt).getTime() : now;
  const elapsed = r.startedAt ? end - new Date(r.startedAt).getTime() : null;
  const agentList = agents.data?.items ?? [];
  const work = d.steps.filter((s) => s.nodeType !== 'start' && s.nodeType !== 'end');
  const done = work.filter((s) => s.status === 'completed' || s.status === 'skipped').length;
  const failed = d.steps.filter((s) => s.status === 'failed');
  const pending = d.approvals.filter((a) => a.status === 'pending');
  const blocked = replay.blocked;

  return (
    <div className="space-y-6">
      <Link href="/runs" className="inline-flex items-center gap-1.5 text-sm text-muted hover:text-accent"><ArrowLeft aria-hidden size={14} />All runs</Link>

      <header className="space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-x-8 gap-y-4">
          <div className="min-w-0 max-w-3xl">
            <div className="mb-3 flex flex-wrap items-center gap-2">
              <ModeBadge simulated={d.simulated} />
              <StatusPill domain="run" status={r.status} />
              {active && <span className="inline-flex items-center gap-1.5 font-mono text-[11px] text-muted"><RadioTower aria-hidden size={12} className={conn === 'open' ? 'text-accent' : 'text-warn'} />{conn === 'open' ? 'Streaming live' : 'Stream reconnecting'}</span>}
            </div>
            <h1 className="font-display text-3xl font-semibold leading-[1.1] tracking-tight md:text-[2.4rem]">{r.name}</h1>
            <p className="mt-2 font-mono text-xs text-muted">run {r.id.slice(0, 8)} · {r.trigger} · provider {r.providerName}{r.workflowId && <> · <Link href="/workflows" className="text-accent hover:underline">workflow</Link></>}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            
            {active && <CancelRunButton runId={r.id} runName={r.name} />}
          </div>
        </div>
        <dl className="grid grid-cols-2 gap-y-4 sm:grid-cols-3 lg:grid-cols-5">
          <Stat label="Cost"><AnimatedNumber value={d.costMicro} kind="usd" digits={4} />{d.simulated ? <span className="ml-1.5 text-[11px] text-warn">sim</span> : null}</Stat>
          <Stat label="Steps">{done} of {work.length} work steps</Stat>
          <Stat label={r.finishedAt ? 'Duration' : 'Elapsed'}>{formatDuration(elapsed)}</Stat>
          <Stat label="Started">{r.startedAt ? <span title={formatDateTime(r.startedAt)}>{relativeTime(r.startedAt)}</span> : 'not yet'}</Stat>
          <Stat label="Events">{d.eventCount}</Stat>
        </dl>
        <Progress value={work.length ? (done / work.length) * 100 : 0} label="Run progress" tone={r.status === 'paused_budget' || r.status === 'failed' ? 'danger' : r.status === 'paused_approval' ? 'warn' : 'accent'} />
      </header>

      {pending.length > 0 && (
        <div role="status" className="flex flex-wrap items-start gap-x-4 gap-y-2 border border-warn/50 bg-warn/[0.06] p-4">
          <ShieldAlert aria-hidden size={18} className="mt-0.5 shrink-0 text-warn" />
          <div className="min-w-[14rem] flex-1"><p className="font-medium text-text">Paused: waiting for your approval</p><p className="mt-0.5 text-sm text-muted">{pending.map((a) => a.title).join('; ')}. The sensitive action will not run without a matching approved decision.</p></div>
          <Button asChild variant="primary" size="sm"><Link href={`/approvals/${pending[0]!.id}`}>Review {pending.length === 1 ? 'approval' : `${pending.length} approvals`}</Link></Button>
        </div>
      )}
      {r.status === 'paused_budget' && (
        <div role="status" className="flex flex-col items-start gap-x-4 gap-y-3 border border-danger/50 bg-danger/[0.05] p-4 sm:flex-row">
          <Wallet aria-hidden size={18} className="mt-0.5 shrink-0 text-danger" />
          <div className="min-w-0 flex-1">
            <p className="font-medium text-text">Paused: budget exhausted</p>
            <p className="mt-0.5 text-sm text-muted">{blocked ? <>Blocked on <strong className="font-medium text-text">{blocked.budgetName}</strong>. {blocked.reason}</> : r.pauseReason ?? 'A step could not reserve its worst-case cost.'} Raising a limit needs an explicit approval; then resume the blocked steps.</p>
            {d.budget && <MeterBar className="mt-3 max-w-md" label="Run budget" limitMicro={d.budget.limitMicro} consumedMicro={d.budget.settledMicro} reservedMicro={d.budget.reservedMicro} />}
          </div>
          <div className="flex flex-wrap items-center gap-3 sm:flex-col sm:items-end sm:gap-2"><ResumeBudgetButton runId={r.id} /><BudgetLink /></div>
        </div>
      )}
      {(r.status === 'failed' || failed.length > 0) && r.status !== 'cancelled' && (
        <div role="alert" className="flex flex-wrap items-start gap-x-4 gap-y-3 border border-danger/50 bg-danger/[0.05] p-4">
          <TriangleAlert aria-hidden size={18} className="mt-0.5 shrink-0 text-danger" />
          <div className="min-w-0 flex-1 space-y-3">
            <p className="font-medium text-text">{r.status === 'failed' ? 'Run failed' : 'A step failed'}{r.error ? `: ${humanizeReason(r.error)}` : ''}</p>
            {failed.map((s) => <div key={s.id} className="space-y-2"><p className="text-sm text-muted">{s.label}{s.error ? `: ${humanizeReason(s.error)}` : ''}</p><RecoverStep runId={r.id} step={s} agents={agentList} /></div>)}
          </div>
        </div>
      )}

      <section aria-label="Workflow graph" className="space-y-2">
        <RunGraph graph={d.graph} replay={replay} selectedNodeId={node} onSelectNode={setNode} />
      </section>

      <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1fr)_24rem]">
        <PanelFrame label="Execution record" bodyClassName="p-4"><RunTabs detail={d} events={events} replay={replay} agents={agentList} selectedNode={node} onSelectNode={setNode} /></PanelFrame>
        <StepContext detail={d} nodeId={node} agents={agentList} onClear={() => setNode(null)} />
      </div>
    </div>
  );
}
