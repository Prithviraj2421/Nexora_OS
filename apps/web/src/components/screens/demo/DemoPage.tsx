'use client';
import * as React from 'react';
import Link from 'next/link';
import { useQueryClient } from '@tanstack/react-query';
import { motion, useReducedMotion } from 'motion/react';
import { ArrowUpRight, Eye, Play, RotateCcw, Square, SquareCheckBig } from 'lucide-react';
import { Button, EmptyState, ErrorState, SectionHeader, Skeleton, StatusPill, useToast } from '@/components/ui';
import { useApiQuery, itemsOf, type ListResponse } from '@/hooks/useApi';
import { apiPost } from '@/lib/api';
import { qk } from '@/lib/query';
import { formatUsd } from '@nexora/contracts';
import { relativeTime } from '@/lib/format';
import { cn } from '@/lib/cn';
import type { DemoScenarioDto } from '@/lib/api-types';
import { SimTag, errMsg } from '../_shared/kit';

const KEY = ['demo-scenarios'] as const;

/** Operator guidance per scenario (what to look at). Static copy; every outcome/result shown on this page comes from the API. */
const WATCH: Record<string, { where: string; href: string; hint: string }> = {
  'market-intelligence': { where: 'Mission Control', href: '/', hint: 'Five agents light up one after another and four handoffs travel between them. No approval is requested.' },
  'customer-insight': { where: 'Workflow studio', href: '/workflows', hint: 'Two branches run at the same time and merge. Replay the run to see the AND-join wait for both.' },
  'content-publishing': { where: 'Approval Center', href: '/approvals', hint: 'The run pauses at the publication gate. Open Approvals, read the exact payload and approve it.' },
  'sensitive-outreach': { where: 'Approval Center', href: '/approvals', hint: 'Reject the external e-mail, then check the audit trail: the send tool is never executed.' },
  'confidential-export': { where: 'Approval Center', href: '/approvals', hint: 'Critical-risk export. Inspect the field list and row count before you approve; only the minimum fields are exported.' },
  'budget-breach': { where: 'Budget', href: '/budget', hint: 'The firewall blocks the research step before any model call. A budget incident appears and the run pauses.' },
  'budget-hog-overrun': { where: 'Budget', href: '/budget', hint: 'Usage reports 20x the estimate. Settlement is clamped to the headroom and the overrun is recorded in the ledger.' },
  'transient-failure-recovery': { where: 'Audit & Replay', href: '/audit', hint: 'Replay the run and filter on Steps: every step retries twice with backoff, then succeeds on attempt 3.' },
};

interface RunOfSheet { at: string; title: string; body: string; href: string; where: string; start?: string }
const SHEET: RunOfSheet[] = [
  { at: '0:00', title: 'Confirm the mode', body: 'Open Mission Control. The top bar must read SIMULATED: nothing in this demo calls a live model or spends money.', href: '/', where: 'Mission Control' },
  { at: '0:20', title: 'Launch a multi-agent run', body: 'Start the market intelligence scenario and watch five agents hand work to each other.', href: '/', where: 'Mission Control', start: 'market-intelligence' },
  { at: '1:00', title: 'Make a governance decision', body: 'Start the publication scenario. When it pauses, review the exact payload in the Approval Center and approve it.', href: '/approvals', where: 'Approval Center', start: 'content-publishing' },
  { at: '1:45', title: 'Trip the budget firewall', body: 'Start the tiny-cap scenario. The run pauses before the blocked step is paid for; check the incident.', href: '/budget', where: 'Budget', start: 'budget-breach' },
  { at: '2:20', title: 'Travel back in time', body: 'Open a finished run in Audit & Replay and scrub the timeline. Replay executes nothing and spends nothing.', href: '/audit', where: 'Audit & Replay' },
  { at: '2:45', title: 'Read the weekly report', body: 'Every figure in the report is computed from the stored records you just created.', href: '/reports', where: 'Reports' },
];

const ACTIVE = new Set(['created', 'running']);

function useChecked() {
  const [done, setDone] = React.useState<Record<string, boolean>>({});
  React.useEffect(() => { try { setDone(JSON.parse(localStorage.getItem('nexora.demo.sheet') ?? '{}') as Record<string, boolean>); } catch { /* ignore */ } }, []);
  const set = (k: string, v: boolean) => setDone((d) => { const n = { ...d, [k]: v }; try { localStorage.setItem('nexora.demo.sheet', JSON.stringify(n)); } catch { /* ignore */ } return n; });
  const reset = () => { setDone({}); try { localStorage.removeItem('nexora.demo.sheet'); } catch { /* ignore */ } };
  return { done, set, reset };
}

export function DemoPage() {
  const q = useApiQuery<ListResponse<DemoScenarioDto>>(KEY, '/demo/scenarios', undefined, {
    refetchInterval: (query) => ((query.state.data?.items ?? []).some((s) => s.latestRun && ACTIVE.has(s.latestRun.status)) ? 2500 : false),
  });
  const qc = useQueryClient();
  const { toast } = useToast();
  const [starting, setStarting] = React.useState<string | null>(null);
  const checked = useChecked();
  const reduce = useReducedMotion();
  const scenarios = itemsOf(q.data);
  const byKey = React.useMemo(() => new Map(scenarios.map((s) => [s.key, s])), [scenarios]);

  const start = async (key: string, tickStep?: string) => {
    setStarting(key);
    try {
      const r = await apiPost<{ scenarioKey: string; run: { id: string } }>(`/demo/scenarios/${key}/start`);
      toast({ tone: 'ok', title: 'Scenario started', description: `${byKey.get(key)?.title ?? key} is queued as a simulation run (${r.run.id.slice(0, 8)}).` });
      if (tickStep) checked.set(tickStep, true);
      await qc.invalidateQueries({ queryKey: KEY }); void qc.invalidateQueries({ queryKey: qk.runs }); void qc.invalidateQueries({ queryKey: qk.overview });
    } catch (e) { toast({ tone: 'danger', title: 'Could not start the scenario', description: errMsg(e) }); } finally { setStarting(null); }
  };

  return (
    <div className="space-y-10">
      <SectionHeader kicker="Demonstration" title="Demo playground"
        lede="Eight scripted scenarios, each with a precise expected outcome. Every launch is a simulation: no live model is called and no money is spent."
        actions={<span className="inline-flex items-center gap-2 border border-warn/50 px-2.5 py-1.5 font-mono text-[11px] uppercase tracking-wider text-warn" style={{ backgroundImage: 'repeating-linear-gradient(135deg, rgba(251,191,36,0.12) 0 4px, transparent 4px 9px)' }}>Always simulated</span>} />

      <div className="grid gap-10 xl:grid-cols-[minmax(0,26rem)_minmax(0,1fr)] xl:gap-14">
        {/* ------------------------------------------------ run of show */}
        <aside aria-labelledby="runsheet-h" className="xl:sticky xl:top-20 xl:self-start">
          <div className="relative border border-accent/40 bg-surface/80">
            <span aria-hidden className="absolute -left-px -top-px size-3 border-l-2 border-t-2 border-accent" />
            <div className="flex items-end justify-between gap-3 border-b border-border px-5 py-4">
              <div>
                <p className="mono-label text-accent">Run of show</p>
                <h2 id="runsheet-h" className="mt-2 font-display text-3xl font-semibold tracking-tight">Three minutes</h2>
              </div>
              <Button size="sm" variant="ghost" onClick={checked.reset} aria-label="Reset the checklist"><RotateCcw aria-hidden size={13} />Reset</Button>
            </div>
            <ol className="relative px-5 py-4">
              <span aria-hidden className="absolute bottom-8 left-[5.1rem] top-8 w-px bg-border-strong" />
              {SHEET.map((s, i) => {
                const id = `s${i}`; const on = !!checked.done[id];
                return (
                  <motion.li key={id} initial={{ opacity: 0, x: -6 }} animate={{ opacity: 1, x: 0 }} transition={reduce ? { duration: 0 } : { delay: i * 0.05, duration: 0.25, ease: [0.22, 1, 0.36, 1] }} className="relative flex gap-4 py-3">
                    <span className="w-9 shrink-0 pt-0.5 text-right font-mono text-xs tabular text-muted">{s.at}</span>
                    <button type="button" role="checkbox" aria-checked={on} aria-label={`Mark step done: ${s.title}`} onClick={() => checked.set(id, !on)}
                      className={cn('relative z-10 mt-0.5 grid size-[18px] shrink-0 place-items-center border bg-surface', on ? 'border-accent text-accent' : 'border-border-strong text-transparent hover:border-accent/60')}>
                      {on ? <SquareCheckBig aria-hidden size={14} /> : <Square aria-hidden size={14} className="opacity-0" />}
                    </button>
                    <div className="min-w-0 flex-1">
                      <p className={cn('text-sm font-medium', on ? 'text-muted line-through decoration-border-strong' : 'text-text')}>{s.title}</p>
                      <p className="mt-1 text-xs leading-relaxed text-muted">{s.body}</p>
                      <div className="mt-2 flex flex-wrap items-center gap-2">
                        {s.start && <Button size="sm" variant="outline" aria-label={`Start scenario: ${byKey.get(s.start)?.title ?? s.start}`} loading={starting === s.start} onClick={() => void start(s.start!, id)}><Play aria-hidden size={12} />Start scenario</Button>}
                        <Link href={s.href} className="inline-flex items-center gap-1 font-mono text-[11px] text-accent-2 hover:text-text">{s.where}<ArrowUpRight aria-hidden size={12} /></Link>
                      </div>
                    </div>
                  </motion.li>
                );
              })}
            </ol>
            <p className="border-t border-border px-5 py-3 text-xs text-muted">Progress is kept in this browser only. Ticking a step does not change any data.</p>
          </div>
        </aside>

        {/* ------------------------------------------------ scenarios */}
        <section aria-labelledby="scenarios-h" className="min-w-0">
          <h2 id="scenarios-h" className="mono-label mb-4 flex items-center gap-2 text-text/80"><span aria-hidden className="size-1 bg-accent" />Scenarios<span className="text-muted">{scenarios.length || ''}</span></h2>
          {q.isPending && <div className="space-y-3">{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-44" />)}</div>}
          {q.isError && <ErrorState error={q.error} onRetry={() => void q.refetch()} retrying={q.isFetching} />}
          {q.isSuccess && scenarios.length === 0 && <EmptyState title="No scenarios available" description="The scenario catalogue is empty. Seed the workspace with npm run db:seed." />}
          <div className="divide-y divide-border border-y border-border">
            {scenarios.map((s) => <Scenario key={s.key} s={s} starting={starting === s.key} onStart={() => void start(s.key)} />)}
          </div>
        </section>
      </div>
    </div>
  );
}

function Scenario({ s, starting, onStart }: { s: DemoScenarioDto; starting: boolean; onStart: () => void }) {
  const w = WATCH[s.key];
  const r = s.latestRun;
  return (
    <article aria-labelledby={`sc-${s.key}`} className="grid gap-x-8 gap-y-4 py-7 lg:grid-cols-[minmax(0,1fr)_minmax(0,17rem)]">
      <div className="min-w-0">
        <p className="font-mono text-[11px] text-muted">{s.key}</p>
        <h3 id={`sc-${s.key}`} className="mt-1 font-display text-xl font-semibold tracking-tight text-text">{s.title}</h3>
        <p className="mt-2 max-w-2xl text-sm leading-relaxed text-muted">{s.description}</p>
        <div className="mt-3 flex flex-wrap gap-1.5">
          {s.tags.map((t) => <span key={t} className="border border-border px-1.5 py-px font-mono text-[10px] text-muted">{t}</span>)}
          {s.budgetLimitMicro != null && <span className="border border-warn/40 px-1.5 py-px font-mono text-[10px] text-warn">run cap {formatUsd(s.budgetLimitMicro, 6)}</span>}
          {s.simulation && <span className="border border-accent-2/40 px-1.5 py-px font-mono text-[10px] text-accent-2">sim {Object.entries(s.simulation).map(([k, v]) => `${k}=${String(v)}`).join(' ')}</span>}
        </div>
        <details open className="group mt-5">
          <summary className="mono-label cursor-pointer select-none py-1 hover:text-text">Expected outcome · {s.expectedOutcome.length} checks</summary>
          <ul className="mt-2 space-y-2">
            {s.expectedOutcome.map((o, i) => (
              <li key={i} className="flex gap-2.5 text-[13px] leading-snug text-text/90"><span aria-hidden className="mt-[5px] size-2 shrink-0 border border-accent/70" />{o}</li>
            ))}
          </ul>
        </details>
      </div>

      <div className="min-w-0 space-y-4 lg:border-l lg:border-border lg:pl-6">
        <Button variant="primary" className="w-full" aria-label={`Start scenario: ${s.title}`} loading={starting} disabled={!s.seeded} onClick={onStart}><Play aria-hidden size={14} />Start scenario</Button>
        {!s.seeded && <p className="text-xs text-warn">The workflow for this scenario is not seeded.</p>}
        <div>
          <p className="mono-label mb-2">Latest run</p>
          {r ? (
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center gap-2"><StatusPill domain="run" status={r.status} /><SimTag simulated /></div>
              <p className="font-mono text-[11px] text-muted">{relativeTime(r.createdAt)} · {formatUsd(r.costMicro, 6)} (simulated)</p>
              <div className="flex flex-wrap gap-x-4 gap-y-1">
                <Link href={`/audit/${r.id}`} className="inline-flex items-center gap-1 text-xs text-accent hover:underline">Replay this run<ArrowUpRight aria-hidden size={12} /></Link>
              </div>
            </div>
          ) : <p className="text-xs text-muted">Not run yet.</p>}
        </div>
        {w && (
          <div className="border-l-2 border-accent/60 bg-accent/[0.04] py-2 pl-3">
            <p className="mono-label flex items-center gap-1.5 text-accent"><Eye aria-hidden size={12} />What to watch</p>
            <p className="mt-1.5 text-xs leading-relaxed text-text/85">{w.hint}</p>
            <Link href={w.href} className="mt-1.5 inline-flex items-center gap-1 font-mono text-[11px] text-accent-2 hover:text-text">{w.where}<ArrowUpRight aria-hidden size={11} /></Link>
          </div>
        )}
      </div>
    </article>
  );
}
