'use client';
import Link from 'next/link';
import { ArrowUpRight, Moon } from 'lucide-react';
import { EmptyState, ErrorState, PanelFrame, Progress, SkeletonRows, StatusPill, AnimatedNumber } from '@/components/ui';
import { formatTokens, relativeTime } from '@/lib/format';
import { cn } from '@/lib/cn';
import { useRunTimeline } from '../ops/hooks';
import { ModeBadge } from '../ops/badges';
import type { FocusRunCtx } from './useFocusRun';

export function ExecutionPanel({ ctx }: { ctx: FocusRunCtx }) {
  const { overview, active, focus, setPicked } = ctx;
  const { replay, loading } = useRunTimeline(focus?.id);
  const steps = replay.graph.nodes.map((n) => ({ node: n, step: replay.steps[n.stepId] })).filter((x) => x.node.type !== 'start' && x.node.type !== 'end');
  const pct = focus && focus.stepCount ? (focus.completedSteps / focus.stepCount) * 100 : 0;
  return (
    <PanelFrame label="Current execution" meta={active.length > 1 ? <span className="font-mono text-[11px]">{active.length} in flight</span> : null}
      actions={focus ? <Link href={`/runs/${focus.id}`} className="inline-flex items-center gap-1 text-accent hover:underline">Open run<ArrowUpRight aria-hidden size={12} /></Link> : <Link href="/runs" className="text-accent hover:underline">Live Runs</Link>}>
      {overview.isPending ? <SkeletonRows rows={3} /> : overview.isError ? <ErrorState compact error={overview.error} onRetry={() => void overview.refetch()} retrying={overview.isFetching} title="Execution status unavailable" /> : !focus ? (
        <EmptyState compact icon={<Moon size={18} />} title="Nothing is running" description="The constellation stays calm until a run starts. Launch a mission below, or open Live Runs for history." />
      ) : (
        <div className="space-y-3">
          {active.length > 1 && (
            <div role="group" aria-label="Choose a run to follow" className="flex flex-wrap gap-1">
              {active.map((r) => <button key={r.id} type="button" aria-pressed={r.id === focus.id} onClick={() => setPicked(r.id)} className={cn('max-w-full truncate border px-2 py-1 text-[11px]', r.id === focus.id ? 'border-accent/60 bg-accent/10 text-accent' : 'border-border text-muted hover:text-text')}>{r.name}</button>)}
            </div>
          )}
          <div>
            <h3 className="font-display text-base font-semibold leading-snug">{focus.name}</h3>
            <div className="mt-2 flex flex-wrap items-center gap-2"><StatusPill domain="run" status={focus.status} size="sm" /><ModeBadge simulated={focus.simulated} size="sm" /><span className="font-mono text-[11px] text-muted">started {relativeTime(focus.createdAt)}</span></div>
          </div>
          <div>
            <div className="mb-1 flex items-baseline justify-between font-mono text-[11px] text-muted"><span>{focus.completedSteps} of {focus.stepCount} steps</span><span className="text-text"><AnimatedNumber value={replay.runCostMicro || focus.costMicro} kind="usd" digits={4} />{focus.simulated ? ' sim' : ''}</span></div>
            <Progress value={pct} label={`${focus.name} progress`} tone={focus.status === 'paused_budget' ? 'danger' : focus.status === 'paused_approval' ? 'warn' : 'accent'} />
          </div>
          {loading ? <SkeletonRows rows={3} /> : (
            <ol aria-label="Steps" className="max-h-48 divide-y divide-border/50 overflow-y-auto border-y border-border/60">
              {steps.map(({ node, step }) => (
                <li key={node.stepId} className="flex items-center justify-between gap-2 py-1.5 text-xs">
                  <span className="min-w-0 truncate text-text/90">{node.label}</span>
                  <StatusPill domain="step" status={step?.status ?? 'pending'} size="sm" />
                </li>
              ))}
            </ol>
          )}
          {(replay.inputTokens > 0 || replay.outputTokens > 0) && <p className="font-mono text-[11px] text-muted">{formatTokens(replay.inputTokens)} in · {formatTokens(replay.outputTokens)} out</p>}
          {replay.blocked && <p role="status" className="border border-danger/40 bg-danger/5 p-2 text-xs text-danger">Budget blocked on {replay.blocked.budgetName}. {replay.blocked.reason}</p>}
        </div>
      )}
    </PanelFrame>
  );
}
