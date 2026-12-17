'use client';
import { useState } from 'react';
import Link from 'next/link';
import { OctagonAlert } from 'lucide-react';
import { useApiQuery } from '@/hooks/useApi';
import { AnimatedNumber, Button, ErrorState, MeterBar, SectionHeader, Skeleton } from '@/components/ui';
import { qk } from '@/lib/query';
import { formatNumber, usd } from '@/lib/format';
import type { BudgetLine, BudgetsResponse } from '@/lib/api-types';
import { useAgents } from '../ops/hooks';
import { ResumeBudgetButton } from '../runs/RunActions';
import { CostByAgent, EstimateVsActual } from './CostCharts';
import { IncidentsPanel } from './IncidentsPanel';
import { IncreaseRequestForm } from './IncreaseRequestForm';
import { LedgerTable } from './LedgerTable';
import { ScopeBars } from './ScopeBars';

function Figure({ label, micro, tone, hatch }: { label: string; micro: number; tone?: string; hatch?: boolean }) {
  return (
    <div className="border-l border-border pl-4">
      <dt className="mono-label flex items-center gap-1.5"><span aria-hidden className={`size-2 border ${hatch ? 'border-accent' : tone === 'avail' ? 'border-border-strong' : 'border-accent bg-accent'}`} style={hatch ? { backgroundImage: 'repeating-linear-gradient(135deg, #5eead4 0 1px, transparent 1px 3px)' } : undefined} />{label}</dt>
      <dd className="mt-2 font-display text-xl font-semibold leading-none sm:text-2xl"><AnimatedNumber value={micro} kind="usd" digits={4} /></dd>
    </div>
  );
}

/** The focal instrument: one long consumed / reserved / available bar for the workspace budget, with ruler ticks. */
function Hero({ w, spend, label }: { w: BudgetLine; spend: BudgetsResponse['spend']; label: string }) {
  const committed = w.settledMicro + w.reservedMicro;
  const total = spend.simulatedMicro + spend.liveMicro;
  const simPct = total > 0 ? (spend.simulatedMicro / total) * 100 : 0;
  return (
    <section aria-label="Workspace budget" className="relative border border-border-strong bg-surface/80 p-5 md:p-7">
      <span aria-hidden className="absolute -left-px -top-px size-3 border-l border-t border-accent" /><span aria-hidden className="absolute -bottom-px -right-px size-3 border-b border-r border-accent" />
      <div className="grid gap-x-10 gap-y-6 lg:grid-cols-[minmax(0,1fr)_17rem]">
        <div className="min-w-0 space-y-5">
          <div>
            <p className="mono-label">{w.name}</p>
            <p className="mt-2 font-display text-4xl font-semibold leading-none tracking-tight md:text-5xl"><AnimatedNumber value={committed} kind="usd" digits={4} /><span className="ml-3 text-base font-normal text-muted md:text-lg">committed of {usd(w.limitMicro, 2)}</span></p>
          </div>
          <div>
            <MeterBar showLegend={false} label="Workspace budget" limitMicro={w.limitMicro} consumedMicro={w.settledMicro} reservedMicro={w.reservedMicro} warnPercent={w.warnPercent} className="[&>div]:!h-7" />
            <div aria-hidden className="mt-1 flex justify-between font-mono text-[10px] text-muted"><span>$0</span><span>25%</span><span>50%</span><span>75%</span><span>{usd(w.limitMicro, 2)}</span></div>
          </div>
          <dl className="grid grid-cols-3 gap-4"><Figure label="Consumed" micro={w.settledMicro} /><Figure label="Reserved" micro={w.reservedMicro} hatch /><Figure label="Available" micro={w.remainingMicro} tone="avail" /></dl>
          <p className="font-mono text-[11px] text-muted">{w.percentUsed}% committed · warns at {w.warnPercent}% · integer µUSD, {formatNumber(w.settledMicro)} µUSD settled</p>
        </div>
        <div className="space-y-3 border-t border-border pt-5 lg:border-l lg:border-t-0 lg:pl-8 lg:pt-0">
          <p className="mono-label">Settled spend by provider</p>
          <div role="img" aria-label={`Simulated ${usd(spend.simulatedMicro)}, live ${usd(spend.liveMicro)}`} className="flex h-4 overflow-hidden border border-border-strong">
            <div className="h-full" style={{ width: `${simPct}%`, backgroundImage: 'repeating-linear-gradient(135deg, #FBBF24 0 2px, transparent 2px 5px)' }} />
            <div className="h-full flex-1 bg-accent/80" style={{ display: total > 0 && simPct >= 100 ? 'none' : undefined }} />
          </div>
          <dl className="space-y-2 text-sm">
            <div className="flex items-baseline justify-between gap-3"><dt className="flex items-center gap-2 text-warn"><span aria-hidden className="size-2 border border-warn" style={{ backgroundImage: 'repeating-linear-gradient(135deg, #FBBF24 0 1px, transparent 1px 3px)' }} />Simulated</dt><dd className="font-mono tabular">{usd(spend.simulatedMicro)}</dd></div>
            <div className="flex items-baseline justify-between gap-3"><dt className="flex items-center gap-2 text-accent"><span aria-hidden className="size-2 bg-accent" />Live</dt><dd className="font-mono tabular">{usd(spend.liveMicro)}</dd></div>
          </dl>
          <p className="text-xs leading-relaxed text-muted">{label}</p>
        </div>
      </div>
    </section>
  );
}

export function BudgetScreen() {
  const q = useApiQuery<BudgetsResponse>(qk.budgets, '/budgets', undefined, { refetchInterval: 15_000 });
  const agents = useAgents();
  const [preset, setPreset] = useState<string | undefined>();
  const body = (() => {
    if (q.isPending) return <div className="space-y-4"><Skeleton className="h-56 w-full" /><Skeleton className="h-72 w-full" /></div>;
    if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} retrying={q.isFetching} />;
    const d = q.data;
    const w = d.budgets.find((b) => b.scope === 'workspace');
    const breach = d.incidents.find((i) => i.kind === 'breach' && !i.acknowledged);
    const blockedRun = breach?.runId ? d.byRun.find((r) => r.runId === breach.runId) : d.byRun.find((r) => r.runStatus === 'paused_budget');
    const agentList = agents.data?.items ?? [];
    return (
      <div className="space-y-6">
        {w ? <Hero w={w} spend={d.spend} label={d.label} /> : <ErrorState compact title="No workspace budget is configured" error={{ message: 'Without a workspace budget no spend can be reserved, so nothing will run.' }} />}
        {(breach || blockedRun?.runStatus === 'paused_budget') && (
          <div role="status" className="flex flex-wrap items-start gap-x-4 gap-y-3 border border-danger/50 bg-danger/[0.05] p-4">
            <OctagonAlert aria-hidden size={18} className="mt-0.5 shrink-0 text-danger" />
            <div className="min-w-0 flex-1">
              <p className="font-medium text-text">Budget breach{blockedRun ? `: ${blockedRun.runName} is paused` : ''}</p>
              <p className="mt-1 text-sm leading-relaxed text-muted">{breach?.message ?? 'A step could not reserve its worst-case cost.'} The blocked step did not run and nothing was spent beyond the limit.</p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {breach?.budgetId && <Button size="sm" variant="secondary" onClick={() => { setPreset(breach.budgetId!); requestAnimationFrame(() => document.getElementById('increase')?.scrollIntoView({ behavior: 'smooth', block: 'center' })); }}>Request a higher limit</Button>}
              {blockedRun && blockedRun.runStatus === 'paused_budget' && <><ResumeBudgetButton runId={blockedRun.runId} /><Button asChild size="sm" variant="ghost"><Link href={`/runs/${blockedRun.runId}`}>Open run</Link></Button></>}
            </div>
          </div>
        )}
        <div className="grid grid-cols-1 items-start gap-6 xl:grid-cols-[minmax(0,1fr)_25rem]">
          <div className="min-w-0 space-y-6">
            <ScopeBars data={d} />
            <div className="grid grid-cols-1 gap-6 2xl:grid-cols-2"><CostByAgent data={d} /><EstimateVsActual data={d} agents={agentList} /></div>
          </div>
          <div className="min-w-0 space-y-6">
            <IncidentsPanel />
            <IncreaseRequestForm key={preset ?? 'none'} data={d} presetBudgetId={preset} />
          </div>
        </div>
        <LedgerTable data={d} agents={agentList} />
      </div>
    );
  })();
  return (
    <div className="space-y-7">
      <SectionHeader kicker="Spend control" title="Budget Intelligence" lede="Every call reserves its worst case before it spends, then settles the real cost. Raising a limit always needs an explicit approval. Simulated spend is never billed." />
      {body}
    </div>
  );
}
