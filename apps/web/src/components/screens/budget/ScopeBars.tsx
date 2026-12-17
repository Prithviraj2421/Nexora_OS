'use client';
import { useState } from 'react';
import Link from 'next/link';
import { Badge, MeterBar, StatusPill, Tabs, TabsList, TabsTrigger } from '@/components/ui';
import { usd } from '@/lib/format';
import { cn } from '@/lib/cn';
import type { BudgetLine, BudgetsResponse } from '@/lib/api-types';
import { ModeBadge } from '../ops/badges';

type Scope = 'workspace' | 'agent' | 'run';

function Row({ b, extra }: { b: BudgetLine; extra?: React.ReactNode }) {
  const committed = b.settledMicro + b.reservedMicro;
  const state = committed >= b.limitMicro ? 'Exhausted' : b.percentUsed >= b.warnPercent ? 'Near limit' : null;
  return (
    <li className="grid items-center gap-x-6 gap-y-2 border-b border-border/60 px-4 py-3.5 last:border-0 md:grid-cols-[13rem_minmax(0,1fr)_9.5rem]">
      <div className="min-w-0"><p className="truncate text-sm font-medium" title={b.name}>{b.name.replace(/^(Agent|Run): /, '')}</p><div className="mt-1 flex flex-wrap items-center gap-2">{state && <Badge size="sm" tone={state === 'Exhausted' ? 'danger' : 'warn'}>{state}</Badge>}{extra}</div></div>
      <MeterBar showLegend={false} label={b.name} limitMicro={b.limitMicro} consumedMicro={b.settledMicro} reservedMicro={b.reservedMicro} warnPercent={b.warnPercent} />
      <div className="font-mono text-[11px] text-muted md:text-right"><p className="text-sm text-text tabular">{usd(committed)}</p><p>of {usd(b.limitMicro, 2)} · {b.percentUsed}%</p><p>{usd(b.remainingMicro)} left{b.reservedMicro > 0 ? ` · ${usd(b.reservedMicro)} reserved` : ''}</p></div>
    </li>
  );
}

/** Stacked consumed / reserved / available bars for every budget scope. */
export function ScopeBars({ data }: { data: BudgetsResponse }) {
  const [scope, setScope] = useState<Scope>('workspace');
  const rows = data.budgets.filter((b) => b.scope === scope).sort((a, b) => b.percentUsed - a.percentUsed || b.settledMicro - a.settledMicro);
  const runMeta = new Map(data.byRun.map((r) => [r.budgetId, r]));
  const counts: Record<Scope, number> = { workspace: 0, agent: 0, run: 0 };
  for (const b of data.budgets) if (b.scope in counts) counts[b.scope as Scope]++;
  return (
    <section aria-label="Budget by scope" className="border border-border bg-surface/80">
      <Tabs value={scope} onValueChange={(v) => setScope(v as Scope)}>
        <TabsList aria-label="Budget scope" className="px-2">
          {(['workspace', 'agent', 'run'] as const).map((s) => <TabsTrigger key={s} value={s}>{s}{s === 'workspace' ? '' : 's'} · {counts[s]}</TabsTrigger>)}
        </TabsList>
      </Tabs>
      <div className="flex flex-wrap gap-x-5 gap-y-1 border-b border-border px-4 py-2 font-mono text-[11px] text-muted" aria-hidden>
        <span className="inline-flex items-center gap-1.5"><span className="size-2 bg-accent" />consumed (settled)</span>
        <span className="inline-flex items-center gap-1.5"><span className="size-2 border border-accent" style={{ backgroundImage: 'repeating-linear-gradient(135deg, #5eead4 0 1px, transparent 1px 3px)' }} />reserved (in flight)</span>
        <span className="inline-flex items-center gap-1.5"><span className="size-2 border border-border-strong" />available</span>
      </div>
      {rows.length === 0 ? <p className="p-6 text-sm text-muted">No {scope} budgets exist yet.</p> : (
        <ul>{rows.map((b) => {
          const r = runMeta.get(b.id);
          return <Row key={b.id} b={b} extra={r ? <><StatusPill domain="run" status={r.runStatus} size="sm" /><ModeBadge simulated={r.simulated} size="sm" /><Link href={`/runs/${r.runId}`} className={cn('text-[11px] text-accent hover:underline')}>Open run</Link></> : undefined} />;
        })}</ul>
      )}
    </section>
  );
}
