'use client';
import * as React from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Bar, CartesianGrid, ComposedChart, Line, ResponsiveContainer, Tooltip as RTooltip, XAxis, YAxis } from 'recharts';
import { ChevronLeft, ChevronRight, Download, Printer } from 'lucide-react';
import { motion, useReducedMotion } from 'motion/react';
import { formatUsd } from '@nexora/contracts';
import { Button, EmptyState, ErrorState, IconButton, Input, SectionHeader, Skeleton, StatusPill } from '@/components/ui';
import { useApiQuery } from '@/hooks/useApi';
import { qk } from '@/lib/query';
import { formatDateTime, formatDuration, humanize } from '@/lib/format';
import { cn } from '@/lib/cn';
import type { WeeklyReport } from '@/lib/api-types';
import { Figure, SimTag } from '../_shared/kit';

const DAY = 86_400_000;
const iso = (d: Date) => d.toISOString().slice(0, 10);
const parse = (s: string) => new Date(`${s}T00:00:00Z`);
/** Snap any date to the Monday (UTC) of its week. */
function mondayOf(s: string): string { const d = parse(s); const dow = (d.getUTCDay() + 6) % 7; return iso(new Date(d.getTime() - dow * DAY)); }
const shift = (s: string, weeks: number) => iso(new Date(parse(s).getTime() + weeks * 7 * DAY));
const fmtDay = (s: string) => parse(s).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const fmtDow = (s: string) => parse(s).toLocaleDateString('en-GB', { weekday: 'short', timeZone: 'UTC' });

export function ReportsPage() {
  const sp = useSearchParams();
  const initial = sp.get('weekStart');
  const [week, setWeek] = React.useState<string | null>(initial && /^\d{4}-\d{2}-\d{2}$/.test(initial) ? mondayOf(initial) : null);
  const q = useApiQuery<WeeklyReport>(qk.reports, '/reports/weekly', week ? { weekStart: week } : undefined, { placeholderData: (p) => p });
  const r = q.data;
  const start = r?.weekStart ?? week;
  const thisMonday = mondayOf(iso(new Date()));
  const isCurrent = !!start && start >= thisMonday;
  const qs = start ? `?weekStart=${start}` : '';
  const mode = r?.mode;

  return (
    <div className="space-y-8">
      <SectionHeader kicker="Evidence" title="Weekly agent report"
        lede="Every figure is computed from stored runs, steps, approvals and ledger rows for the week. If nothing happened, it says so."
        actions={<>
          <Button asChild variant="secondary" size="sm"><a href={`/api/reports/weekly.csv${qs}`} download><Download aria-hidden size={14} />CSV</a></Button>
          <Button asChild variant="secondary" size="sm"><Link href={`/reports/print${qs}`}><Printer aria-hidden size={14} />Print view</Link></Button>
        </>} />

      {/* week selector */}
      <div className="flex flex-wrap items-center gap-3 border-y border-border py-3" role="group" aria-label="Week selector">
        <IconButton label="Previous week" icon={<ChevronLeft size={16} />} variant="secondary" disabled={!start} onClick={() => start && setWeek(shift(start, -1))} />
        <div className="min-w-[13rem]">
          <p className="font-display text-lg font-semibold leading-none tabular">{start ? `${fmtDay(start)} – ${fmtDay(r?.weekEnd ?? shift(start, 1))}` : 'Loading week…'}</p>
          <p className="mt-1 font-mono text-[11px] text-muted">{start ? `Mon ${start} 00:00 UTC to Sun, 7 days` : ''}{isCurrent ? ' · current week' : ''}</p>
        </div>
        <IconButton label="Next week" icon={<ChevronRight size={16} />} variant="secondary" disabled={!start || isCurrent} onClick={() => start && setWeek(shift(start, 1))} />
        <label className="ml-auto flex items-center gap-2 font-mono text-[11px] text-muted">Jump to
          <Input type="date" aria-label="Jump to the week containing this date" value={start ?? ''} max={iso(new Date())} onChange={(e) => e.target.value && setWeek(mondayOf(e.target.value))} className="h-8 w-40 font-mono text-xs" />
        </label>
        {!isCurrent && <Button size="sm" variant="ghost" onClick={() => setWeek(null)}>This week</Button>}
        {mode && mode !== 'none' && <span className="flex items-center gap-2"><span className="mono-label">Provenance</span>{mode === 'mixed' ? <><SimTag simulated /><SimTag simulated={false} /></> : <SimTag simulated={mode === 'simulated'} />}</span>}
      </div>

      {q.isPending && <div className="space-y-4"><Skeleton className="h-64" /><div className="grid gap-4 md:grid-cols-2"><Skeleton className="h-48" /><Skeleton className="h-48" /></div></div>}
      {q.isError && <ErrorState error={q.error} onRetry={() => void q.refetch()} retrying={q.isFetching} />}
      {r && <ReportBody r={r} fading={q.isPlaceholderData} />}
    </div>
  );
}

function ReportBody({ r, fading }: { r: WeeklyReport; fading: boolean }) {
  const nothing = r.runs.created === 0 && r.runs.completed === 0 && r.cost.totalMicro === 0;
  return (
    <div className={cn('space-y-12 transition-opacity', fading && 'opacity-60')} aria-busy={fading}>
      {/* focal: the week at a glance */}
      <section aria-labelledby="week-h" className="grid gap-8 lg:grid-cols-[minmax(0,19rem)_minmax(0,1fr)] lg:gap-12">
        <div>
          <h2 id="week-h" className="sr-only">The week at a glance</h2>
          <dl className="space-y-7">
            <Figure big label="Runs completed" value={r.runs.completed} tone={r.runs.completed > 0 ? 'accent' : undefined}
              sub={r.runs.completed === 0 ? 'No completed runs this week.' : `of ${r.runs.created} started this week`} />
            <RunTally r={r} />
            <div className="grid grid-cols-2 gap-6 border-t border-border pt-5">
              <Figure label="Total cost" value={formatUsd(r.cost.totalMicro, 4)} sub={r.cost.liveMicro > 0 ? `${formatUsd(r.cost.liveMicro, 4)} live` : 'all simulated, never billed'} />
              <Figure label="Cost per completed task" value={r.cost.perCompletedTaskMicro == null ? '—' : formatUsd(r.cost.perCompletedTaskMicro, 4)} sub={r.tasks.completed ? `${r.tasks.completedWithRecordedCost} of ${r.tasks.completed} tasks have recorded cost` : 'No tasks completed'} />
            </div>
          </dl>
        </div>
        <DailyChart r={r} nothing={nothing} />
      </section>

      <div className="grid gap-12 lg:grid-cols-2 lg:gap-14">
        <AgentCost r={r} />
        <AgentDuration r={r} />
      </div>

      <div className="grid gap-12 lg:grid-cols-2 lg:gap-14">
        <ApprovalWait r={r} />
        <BudgetSection r={r} />
      </div>

      <FailedTasks r={r} />
      <p className="max-w-3xl border-t border-border pt-4 text-xs leading-relaxed text-muted">{r.cost.label} Generated {formatDateTime(r.generatedAt)} (your local time); the week window itself is UTC.</p>
    </div>
  );
}

function H({ id, children, meta }: { id: string; children: React.ReactNode; meta?: React.ReactNode }) {
  return <div className="mb-4 flex items-baseline justify-between gap-4 border-t border-border-strong pt-3"><h2 id={id} className="font-display text-lg font-semibold tracking-tight">{children}</h2>{meta && <span className="font-mono text-[11px] text-muted">{meta}</span>}</div>;
}

/** Proportional tally of how the week's runs ended: shape-coded segments, each with a text count. */
function RunTally({ r }: { r: WeeklyReport }) {
  const parts = [
    { k: 'Completed', n: r.runs.completed, c: '#4ADE80', pat: false },
    { k: 'Failed', n: r.runs.failed, c: '#F87171', pat: true },
    { k: 'Cancelled', n: r.runs.cancelled, c: '#8E9CAE', pat: false },
  ];
  const other = Math.max(0, r.runs.created - r.runs.completed - r.runs.failed - r.runs.cancelled);
  const total = Math.max(1, r.runs.created);
  return (
    <div>
      <p className="mono-label mb-2">How {r.runs.created} run{r.runs.created === 1 ? '' : 's'} ended</p>
      <div role="img" aria-label={`${r.runs.completed} completed, ${r.runs.failed} failed, ${r.runs.cancelled} cancelled, ${other} still open, of ${r.runs.created} runs`} className="flex h-3 w-full overflow-hidden border border-border-strong bg-bg">
        {parts.map((p) => p.n > 0 && <div key={p.k} style={{ width: `${(p.n / total) * 100}%`, background: p.pat ? `repeating-linear-gradient(135deg, ${p.c} 0 2px, transparent 2px 5px)` : p.c, opacity: 0.85 }} />)}
        {other > 0 && <div style={{ width: `${(other / total) * 100}%`, background: 'repeating-linear-gradient(90deg, #33455C 0 2px, transparent 2px 4px)' }} />}
      </div>
      <ul className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 font-mono text-[11px] text-muted">
        {parts.map((p) => <li key={p.k} className="flex items-center gap-1.5"><span aria-hidden className="size-2" style={{ background: p.c }} />{p.k}<span className="ml-auto tabular text-text">{p.n}</span></li>)}
        <li className="flex items-center gap-1.5"><span aria-hidden className="size-2 border border-border-strong" />Still open<span className="ml-auto tabular text-text">{other}</span></li>
        <li className="col-span-2 flex items-center gap-1.5 border-t border-border/60 pt-1">Simulated / live<span className="ml-auto tabular text-text">{r.runs.simulated} / {r.runs.live}</span></li>
      </ul>
    </div>
  );
}

function DailyChart({ r, nothing }: { r: WeeklyReport; nothing: boolean }) {
  const reduce = useReducedMotion();
  const data = r.daily.map((d) => ({ ...d, label: fmtDow(d.date), costUsd: d.costMicro / 1_000_000 }));
  const summary = data.map((d) => `${fmtDow(d.date)}: ${d.runsCompleted} completed, ${d.runsFailed} failed, ${formatUsd(d.costMicro, 4)}`).join('; ');
  return (
    <div className="min-w-0">
      <H id="daily-h" meta="UTC days">Runs and cost by day</H>
      {nothing ? (
        <EmptyState title="No completed runs this week" description="No runs were created and no cost was recorded in this window. Start a scenario from the Demo playground, or pick another week." action={<Button asChild size="sm" variant="outline"><Link href="/demo">Open the demo playground</Link></Button>} />
      ) : (
        <motion.div initial={reduce ? false : { clipPath: 'inset(0 100% 0 0)' }} animate={{ clipPath: 'inset(0 0% 0 0)' }} transition={{ duration: 0.7, ease: [0.22, 1, 0.36, 1] }}>
          <div role="img" aria-label={`Chart of runs and cost by day. ${summary}`} className="h-[17rem] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }} barGap={2}>
                <defs>
                  <pattern id="hatch-fail" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="5" height="5" fill="#F8717133" /><line x1="0" y1="0" x2="0" y2="5" stroke="#F87171" strokeWidth="2" /></pattern>
                </defs>
                <CartesianGrid vertical={false} stroke="#233041" strokeDasharray="1 5" />
                <XAxis dataKey="label" tickLine={false} axisLine={{ stroke: '#33455C' }} tick={{ fill: '#8E9CAE', fontSize: 11, fontFamily: 'IBM Plex Mono' }} />
                <YAxis yAxisId="runs" allowDecimals={false} width={28} tickLine={false} axisLine={false} tick={{ fill: '#8E9CAE', fontSize: 11, fontFamily: 'IBM Plex Mono' }} />
                <YAxis yAxisId="cost" orientation="right" width={58} tickLine={false} axisLine={false} tick={{ fill: '#60A5FA', fontSize: 10, fontFamily: 'IBM Plex Mono' }} tickFormatter={(v: number) => `$${v.toFixed(4)}`} />
                <RTooltip cursor={{ fill: 'rgba(94,234,212,0.06)' }} content={<ChartTip />} />
                <Bar yAxisId="runs" dataKey="runsCompleted" name="Completed runs" fill="#5EEAD4" maxBarSize={22} isAnimationActive={false} />
                <Bar yAxisId="runs" dataKey="runsFailed" name="Failed runs" fill="url(#hatch-fail)" stroke="#F87171" maxBarSize={22} isAnimationActive={false} />
                <Line yAxisId="cost" type="linear" dataKey="costUsd" name="Cost (simulated)" stroke="#60A5FA" strokeWidth={1.75} dot={{ r: 3, fill: '#090C12', stroke: '#60A5FA', strokeWidth: 1.5 }} isAnimationActive={false} />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
          <ul className="mt-2 flex flex-wrap gap-x-5 gap-y-1 font-mono text-[11px] text-muted" aria-hidden>
            <li className="flex items-center gap-1.5"><span className="size-2.5 bg-accent" />Completed runs</li>
            <li className="flex items-center gap-1.5"><span className="size-2.5 border border-danger" style={{ backgroundImage: 'repeating-linear-gradient(135deg,#F87171 0 1px,transparent 1px 3px)' }} />Failed runs</li>
            <li className="flex items-center gap-1.5"><span className="h-px w-4 bg-accent-2" />Cost per day {r.mode === 'live' ? '' : '(simulated)'}</li>
          </ul>
        </motion.div>
      )}
    </div>
  );
}

function ChartTip({ active, payload, label }: { active?: boolean; payload?: Array<{ name: string; value: number; dataKey: string }>; label?: string }) {
  if (!active || !payload?.length) return null;
  return (
    <div className="border border-border-strong bg-elevated px-3 py-2 font-mono text-[11px] shadow-xl">
      <p className="mb-1 text-text">{label}</p>
      {payload.map((p) => <p key={p.dataKey} className="flex justify-between gap-5 text-muted"><span>{p.name}</span><span className="tabular text-text">{p.dataKey === 'costUsd' ? formatUsd(Math.round(p.value * 1_000_000), 4) : p.value}</span></p>)}
    </div>
  );
}

/** Horizontal ledger bars: honest scale (0 .. max), value printed, hatch = simulated. */
function AgentCost({ r }: { r: WeeklyReport }) {
  const rows = [...r.cost.perAgent].sort((a, b) => b.costMicro - a.costMicro);
  const max = Math.max(1, ...rows.map((x) => x.costMicro));
  return (
    <section aria-labelledby="agent-cost-h">
      <H id="agent-cost-h" meta={`${rows.length} agent${rows.length === 1 ? '' : 's'}`}>Cost per agent</H>
      {rows.length === 0 ? <p className="text-sm text-muted">No cost was recorded for any agent this week.</p> : (
        <ul className="space-y-3">
          {rows.map((a) => (
            <li key={a.agentId ?? 'none'}>
              <div className="flex items-baseline justify-between gap-3"><span className="text-sm font-medium text-text">{a.agentName ?? 'Unattributed'}</span><span className="font-mono text-xs tabular text-text">{formatUsd(a.costMicro, 4)}</span></div>
              <div className="mt-1 flex h-2.5 w-full bg-bg" role="img" aria-label={`${a.agentName ?? 'Unattributed'}: ${formatUsd(a.costMicro, 4)} over ${a.calls} calls, ${formatUsd(a.simulatedMicro, 4)} simulated and ${formatUsd(a.liveMicro, 4)} live`}>
                <div className="h-full bg-accent-2/80" style={{ width: `${(a.liveMicro / max) * 100}%` }} />
                <div className="h-full" style={{ width: `${(a.simulatedMicro / max) * 100}%`, backgroundImage: 'repeating-linear-gradient(135deg, #FBBF24 0 2px, transparent 2px 5px)', backgroundColor: '#FBBF2422' }} />
              </div>
              <p className="mt-1 font-mono text-[10px] text-muted">{a.calls} call{a.calls === 1 ? '' : 's'} · {a.liveMicro > 0 ? `${formatUsd(a.liveMicro, 4)} live · ` : ''}{formatUsd(a.simulatedMicro, 4)} simulated</p>
            </li>
          ))}
        </ul>
      )}
      <p className="mt-4 flex items-center gap-2 font-mono text-[10px] text-muted"><span className="size-2.5 border border-warn/60" style={{ backgroundImage: 'repeating-linear-gradient(135deg,#FBBF24 0 1px,transparent 1px 3px)' }} />hatched = simulated cost, never billed<span className="ml-2 size-2.5 bg-accent-2/80" />solid = live</p>
    </section>
  );
}

function AgentDuration({ r }: { r: WeeklyReport }) {
  const rows = [...r.steps.perAgent].sort((a, b) => b.averageDurationMs - a.averageDurationMs);
  const max = Math.max(1, ...rows.map((x) => x.averageDurationMs));
  return (
    <section aria-labelledby="dur-h">
      <H id="dur-h" meta={r.steps.measured ? `${r.steps.measured} steps measured` : undefined}>Average step duration</H>
      <p className="font-display text-4xl font-semibold tabular tracking-tight">{formatDuration(r.steps.averageDurationMs)}</p>
      <p className="mt-1 text-xs text-muted">{r.steps.scope}</p>
      <ul className="mt-5 space-y-2.5">
        {rows.map((a) => (
          <li key={a.agentId ?? 'none'} className="grid grid-cols-[6.5rem_minmax(0,1fr)_4.5rem] items-center gap-3">
            <span className="truncate text-[13px] text-text">{a.agentName ?? 'Unattributed'}</span>
            <div className="h-1.5 bg-bg" role="img" aria-label={`${a.agentName ?? 'Unattributed'}: ${formatDuration(a.averageDurationMs)} over ${a.steps} steps`}><div className="h-full bg-accent" style={{ width: `${(a.averageDurationMs / max) * 100}%` }} /></div>
            <span className="text-right font-mono text-[11px] tabular text-muted">{formatDuration(a.averageDurationMs)}</span>
          </li>
        ))}
        {rows.length === 0 && <li className="text-sm text-muted">No completed agent, tool or memory steps in this window.</li>}
      </ul>
    </section>
  );
}

/** Approval wait drawn as a range: median and average marked on a 0..max axis. */
function ApprovalWait({ r }: { r: WeeklyReport }) {
  const a = r.approvals; const max = a.maxWaitMs ?? 0;
  const pos = (v: number | null) => (v == null || max <= 0 ? 0 : Math.min(100, (v / max) * 100));
  return (
    <section aria-labelledby="appr-h">
      <H id="appr-h" meta={`${a.pendingNow} waiting now`}>Approval waiting time</H>
      {a.decided === 0 ? <p className="text-sm text-muted">No human approval decisions were made this week{a.pendingNow ? `, and ${a.pendingNow} ${a.pendingNow === 1 ? 'is' : 'are'} still pending` : ''}.</p> : (
        <>
          <dl className="grid grid-cols-3 gap-4">
            <Figure label="Average" value={formatDuration(a.averageWaitMs)} />
            <Figure label="Median" value={formatDuration(a.medianWaitMs)} />
            <Figure label="Longest" value={formatDuration(a.maxWaitMs)} />
          </dl>
          <div className="relative mb-1 mt-7 h-8" role="img" aria-label={`Approval wait: median ${formatDuration(a.medianWaitMs)}, average ${formatDuration(a.averageWaitMs)}, longest ${formatDuration(a.maxWaitMs)}`}>
            <div className="absolute inset-x-0 top-1/2 h-px bg-border-strong" />
            <div className="absolute left-0 top-1/2 h-3 w-px -translate-y-1/2 bg-border-strong" /><div className="absolute right-0 top-1/2 h-3 w-px -translate-y-1/2 bg-border-strong" />
            <div className="absolute top-1/2 h-1 -translate-y-1/2 bg-accent/50" style={{ left: 0, width: `${pos(a.medianWaitMs)}%` }} />
            <Mark left={pos(a.medianWaitMs)} label="median" shape="sq" /><Mark left={pos(a.averageWaitMs)} label="avg" shape="dia" />
          </div>
          <p className="mt-6 font-mono text-[11px] text-muted">{a.decided} decided: {a.approved} approved, {a.rejected} rejected{a.other ? `, ${a.other} other` : ''}{a.expired ? ` · ${a.expired} expired` : ''}</p>
          <p className="mt-1 text-xs text-muted">{a.waitDefinition}</p>
        </>
      )}
    </section>
  );
}
function Mark({ left, label, shape }: { left: number; label: string; shape: 'sq' | 'dia' }) {
  return <div className="absolute top-1/2 -translate-x-1/2 -translate-y-1/2" style={{ left: `${left}%` }}><div className={cn('size-2.5 border-2 border-accent bg-bg', shape === 'dia' && 'rotate-45')} /><span className="absolute left-1/2 top-4 -translate-x-1/2 font-mono text-[9px] uppercase text-muted">{label}</span></div>;
}

function BudgetSection({ r }: { r: WeeklyReport }) {
  const b = r.budget;
  return (
    <section aria-labelledby="bud-h">
      <H id="bud-h">Budget violations</H>
      <dl className="grid grid-cols-2 gap-4"><Figure label="Breaches" value={b.breaches} tone={b.breaches > 0 ? 'danger' : 'ok'} sub={b.breaches ? 'Blocked by the budget firewall' : 'None this week'} /><Figure label="Warnings" value={b.warnings} tone={b.warnings > 0 ? 'warn' : undefined} /></dl>
      {b.incidents.length > 0 && (
        <ul className="mt-5 border-y border-border">
          {b.incidents.slice(0, 6).map((i) => (
            <li key={i.id} className="flex gap-3 border-b border-border/60 py-2 last:border-0">
              <span className={cn('mt-0.5 h-fit border px-1 font-mono text-[10px] uppercase', i.kind === 'breach' ? 'border-danger/60 text-danger' : 'border-warn/60 text-warn')}>{i.kind}</span>
              <div className="min-w-0"><p className="text-[13px] text-text">{i.message}</p><p className="font-mono text-[10px] text-muted">{formatDateTime(i.createdAt)}{i.runId ? <> · <Link href={`/audit/${i.runId}`} className="text-accent-2 hover:underline">replay run</Link></> : null}</p></div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function FailedTasks({ r }: { r: WeeklyReport }) {
  return (
    <section aria-labelledby="fail-h">
      <H id="fail-h" meta={`${r.tasks.failed} failed`}>Failed tasks</H>
      {r.failedTasks.length === 0 ? <p className="text-sm text-muted">No tasks failed this week.</p> : (
        <div className="overflow-x-auto border border-border">
          <table className="w-full border-collapse text-left text-[13px]"><caption className="sr-only">Failed tasks this week</caption>
            <thead><tr className="border-b border-border bg-bg/60">{['Task', 'Agent', 'Reason', 'Failed'].map((h) => <th key={h} scope="col" className="h-9 px-3 font-normal"><span className="mono-label">{h}</span></th>)}</tr></thead>
            <tbody>{r.failedTasks.map((t) => (
              <tr key={t.id} className="border-b border-border/60 last:border-0"><td className="px-3 py-2 text-text"><span className="mr-2 inline-block align-middle"><StatusPill domain="task" status="failed" size="sm" /></span>{t.title}</td><td className="px-3 py-2 text-muted">{t.assignedAgentName ?? '—'}</td><td className="max-w-md px-3 py-2 text-muted">{t.failureReason ? humanize(t.failureReason) : '—'}</td><td className="px-3 py-2 font-mono text-xs text-muted">{formatDateTime(t.failedAt)}</td></tr>
            ))}</tbody>
          </table>
        </div>
      )}
    </section>
  );
}
