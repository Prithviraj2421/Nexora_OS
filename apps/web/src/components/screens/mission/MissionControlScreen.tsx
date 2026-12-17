'use client';
import { SectionHeader } from '@/components/ui';
import { AnimatedNumber } from '@/components/ui';
import { ConstellationSlot } from './ConstellationSlot';
import { LiveEventPanel } from './LiveEventPanel';
import { PendingApprovalsPanel } from './PendingApprovalsPanel';
import { BudgetMeterPanel } from './BudgetMeterPanel';
import { AgentAvailabilityPanel } from './AgentAvailabilityPanel';
import { QuickLaunchPanel } from './QuickLaunchPanel';
import { ExecutionPanel } from './ExecutionPanel';
import { useFocusRun } from './useFocusRun';

function Gauge({ label, value, warn }: { label: string; value: number | null; warn?: boolean }) {
  return (
    <div className="min-w-[5.5rem] border-l border-border pl-3">
      <dt className="mono-label">{label}</dt>
      <dd className={`mt-1.5 font-display text-2xl font-semibold leading-none ${warn ? 'text-warn' : 'text-text'}`}>{value == null ? <span className="text-muted">·</span> : <AnimatedNumber value={value} />}</dd>
    </div>
  );
}

/**
 * xl composition:  [ constellation: dominant, ~2/3 width, full height ] [ execution / approvals / budget ]
 *                  [ live events                                      ] [ agents / quick launch         ]
 */
export function MissionControlScreen() {
  const ctx = useFocusRun();
  const o = ctx.overview.data;
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-x-10 gap-y-4">
        <SectionHeader kicker="Operations" title="Mission Control" lede="What is running, what waits on you, and what it costs." as="h1" className="[&_h1]:md:text-[2.2rem]" />
        <dl aria-label="Workspace status" className="flex flex-wrap gap-x-6 gap-y-3">
          <Gauge label="Runs in flight" value={o ? ctx.active.length : null} />
          <Gauge label="Awaiting you" value={o ? o.pendingApprovals : null} warn={!!o && o.pendingApprovals > 0} />
          <Gauge label="Agents busy" value={o ? o.agents.busy : null} />
          <Gauge label="Queued jobs" value={o ? o.queue.queued : null} />
        </dl>
      </div>
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1fr)_24rem]">
        <div className="flex min-w-0 flex-col gap-4 max-xl:contents">
          <div className="relative overflow-hidden border border-border bg-bg/60 max-xl:-order-1">
            <span aria-hidden className="pointer-events-none absolute left-0 top-0 z-10 size-3 border-l border-t border-accent" />
            <span aria-hidden className="pointer-events-none absolute bottom-0 right-0 z-10 size-3 border-b border-r border-accent" />
            <ConstellationSlot focusRunId={ctx.focus?.id ?? null} />
          </div>
          <LiveEventPanel className="max-xl:order-1" />
        </div>
        <div className="flex min-w-0 flex-col gap-4 max-xl:contents">
          <ExecutionPanel ctx={ctx} />
          <PendingApprovalsPanel />
          <BudgetMeterPanel />
          <AgentAvailabilityPanel />
          <QuickLaunchPanel />
        </div>
      </div>
    </div>
  );
}
