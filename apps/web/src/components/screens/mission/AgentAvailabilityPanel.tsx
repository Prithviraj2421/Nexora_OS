'use client';
import Link from 'next/link';
import { Bot } from 'lucide-react';
import { useLiveStore } from '@/stores/live';
import { EmptyState, ErrorState, PanelFrame, SkeletonRows } from '@/components/ui';
import { usd } from '@/lib/format';
import { cn } from '@/lib/cn';
import { useOverview } from '../ops/hooks';

export function AgentAvailabilityPanel() {
  const q = useOverview();
  const select = useLiveStore((s) => s.selectAgent);
  const selected = useLiveStore((s) => s.selectedAgentId);
  const agents = q.data?.agents.items ?? [];
  return (
    <PanelFrame label="Agent availability" meta={q.data ? <span className="font-mono text-[11px]">{q.data.agents.busy} busy · {q.data.agents.idle} idle</span> : null} actions={<Link href="/agents" className="text-accent hover:underline">Roster</Link>}>
      {q.isPending ? <SkeletonRows rows={3} /> : q.isError ? <ErrorState compact error={q.error} onRetry={() => void q.refetch()} retrying={q.isFetching} title="Agents unavailable" /> : agents.length === 0 ? (
        <EmptyState compact icon={<Bot size={18} />} title="No agents yet" description="Create or install agents to make capacity available." />
      ) : (
        <ul className="-my-1 divide-y divide-border/60">
          {agents.map((a) => (
            <li key={a.id}>
              <button type="button" onClick={() => select(selected === a.id ? null : a.id)} aria-pressed={selected === a.id} className={cn('flex w-full items-center gap-3 py-2 text-left hover:text-accent', selected === a.id && 'text-accent')}>
                <span aria-hidden className="size-2 shrink-0 rotate-45" style={{ background: a.accent }} />
                <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium">{a.name}{a.isManager && <span className="ml-1.5 font-mono text-[10px] text-muted">MANAGER</span>}</span><span className="block truncate text-xs text-muted">{a.role}{a.budgetRemainingMicro != null && <> · {usd(a.budgetRemainingMicro, 2)} left</>}</span></span>
                <span className="text-right font-mono text-[11px]"><span className={cn('block uppercase tracking-wider', a.availability === 'busy' ? 'text-accent' : 'text-muted')}>{a.availability}</span><span className="block text-muted">{a.activeSteps} active · {a.queuedTasks} queued</span></span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </PanelFrame>
  );
}
