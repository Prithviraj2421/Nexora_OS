'use client';
import * as React from 'react';
import Link from 'next/link';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Button, IconButton } from '@/components/ui';
import { cn } from '@/lib/cn';
import { humanize } from '@/lib/format';
import type { RunListItemDto, ScheduleDto } from '@/lib/api-types';
import { Segmented, runHref } from '../kit';
import { DAY, SCHEDULE_COLORS, addDays, dayLabel, hhmm, localTz, mondayOf, occurrencesBetween, sameDay, startOfDay } from './cal';

type Mode = 'week' | 'month';
interface Occ { schedule: ScheduleDto; idx: number; at: Date }
interface Past { run: RunListItemDto; schedule: ScheduleDto | null; idx: number; at: Date }

const STATUS_MARK: Record<string, string> = { completed: '✓', failed: '✕', cancelled: '–', running: '▶' };

/** Upcoming occurrences (computed from each cron + timezone) and past runs triggered by a schedule, on a swimlane week or a month grid. */
export function ScheduleCalendar({ schedules, runs, now }: { schedules: ScheduleDto[]; runs: RunListItemDto[]; now: Date }) {
  const [mode, setMode] = React.useState<Mode>('week');
  const nextAt = React.useMemo(() => schedules.filter((x) => x.enabled && x.nextRunAt).map((x) => new Date(x.nextRunAt!)).filter((d) => d > now).sort((a, b) => a.getTime() - b.getTime())[0] ?? null, [schedules, now]);
  const [anchor, setAnchor] = React.useState(() => {
    const wk = mondayOf(now);
    const soon = schedules.some((x) => x.enabled && occurrencesBetween(x.cron, x.timezone, now, addDays(wk, 7), 1).length > 0);
    return startOfDay(!soon && nextAt ? nextAt : now);
  });
  const range = React.useMemo(() => {
    if (mode === 'week') { const s = mondayOf(anchor); return { from: s, to: addDays(s, 7) }; }
    const first = new Date(anchor.getFullYear(), anchor.getMonth(), 1); const s = mondayOf(first);
    return { from: s, to: addDays(s, 42) };
  }, [mode, anchor]);

  const idxOf = React.useMemo(() => new Map(schedules.map((s, i) => [s.id, i])), [schedules]);
  const future = React.useMemo<Occ[]>(() => schedules.filter((s) => s.enabled).flatMap((s) => occurrencesBetween(s.cron, s.timezone, new Date(Math.max(range.from.getTime(), now.getTime())), range.to).map((at) => ({ schedule: s, idx: idxOf.get(s.id) ?? 0, at }))), [schedules, range, now, idxOf]);
  const past = React.useMemo<Past[]>(() => runs.filter((r) => { const t = new Date(r.createdAt); return t >= range.from && t < range.to; }).map((r) => {
    const s = schedules.find((x) => x.workflowId === r.workflowId) ?? null;
    return { run: r, schedule: s, idx: s ? idxOf.get(s.id) ?? 0 : 0, at: new Date(r.createdAt) };
  }), [runs, range, schedules, idxOf]);

  const shift = (n: number) => setAnchor((a) => (mode === 'week' ? addDays(a, 7 * n) : new Date(a.getFullYear(), a.getMonth() + n, 1)));
  const title = mode === 'week' ? `${dayLabel(range.from)} – ${dayLabel(addDays(range.to, -1))}` : anchor.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });
  const total = future.length + past.length;
  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3">
        <div className="flex flex-wrap items-center gap-1.5">
          <IconButton label={`Previous ${mode}`} size="sm" variant="secondary" icon={<ChevronLeft size={15} />} onClick={() => shift(-1)} />
          <IconButton label={`Next ${mode}`} size="sm" variant="secondary" icon={<ChevronRight size={15} />} onClick={() => shift(1)} />
          <Button size="sm" variant="secondary" onClick={() => setAnchor(startOfDay(now))}>Today</Button>
          {nextAt && <Button size="sm" variant="ghost" onClick={() => setAnchor(startOfDay(nextAt))}>Next run</Button>}
          <h3 className="ml-3 whitespace-nowrap font-display text-lg font-semibold tracking-tight" aria-live="polite">{title}</h3>
        </div>
        <Segmented<Mode> size="sm" label="Calendar range" value={mode} onChange={setMode} options={[{ value: 'week', label: 'Week' }, { value: 'month', label: 'Month' }]} />
      </div>
      {mode === 'week' ? <WeekLanes from={range.from} schedules={schedules} future={future} past={past} now={now} /> : <MonthGrid anchor={anchor} from={range.from} future={future} past={past} now={now} />}
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border px-4 py-2.5 font-mono text-[10px] uppercase tracking-wider text-muted">
        <span className="flex flex-wrap items-center gap-x-4 gap-y-1"><span className="flex items-center gap-1.5"><span aria-hidden className="size-2 rotate-45 border border-accent" />upcoming</span><span className="flex items-center gap-1.5"><span aria-hidden className="size-2 rotate-45 bg-accent" />past run (✓ done, ✕ failed)</span><span className="flex items-center gap-1.5"><span aria-hidden className="h-3 w-px bg-danger" />now</span></span>
        <span className="normal-case tracking-normal">{total} in view · times in your timezone ({localTz()})</span>
      </div>
    </div>
  );
}

function Marker({ left, color, past, label, status, href }: { left: number; color: string; past?: boolean; label: string; status?: string; href?: string }) {
  const body = <span role="img" aria-label={label} title={label} className="relative block size-3 rotate-45 border" style={{ borderColor: color, background: past ? color : 'transparent' }}>
    {status && <span aria-hidden className="absolute inset-0 -rotate-45 text-center text-[8px] font-bold leading-[10px] text-bg">{STATUS_MARK[status] ?? ''}</span>}</span>;
  return <div className="absolute top-1/2 -translate-x-1/2 -translate-y-1/2" style={{ left: `${left}%` }}>{href ? <Link href={href} className="block">{body}</Link> : body}</div>;
}

function WeekLanes({ from, schedules, future, past, now }: { from: Date; schedules: ScheduleDto[]; future: Occ[]; past: Past[]; now: Date }) {
  const span = 7 * DAY;
  const pos = (d: Date) => ((d.getTime() - from.getTime()) / span) * 100;
  const nowPct = pos(now);
  const days = Array.from({ length: 7 }, (_, i) => addDays(from, i));
  if (schedules.length === 0) return <p className="p-8 text-sm text-muted">No schedules yet. Add one and its occurrences are drawn here.</p>;
  return (
    <div className="overflow-x-auto">
      <div className="min-w-[44rem]">
        <div className="grid grid-cols-[13rem_minmax(0,1fr)] border-b border-border">
          <div className="mono-label px-4 py-2">Schedule</div>
          <div className="relative grid grid-cols-7">{days.map((d) => <div key={d.toISOString()} className={cn('border-l border-border px-2 py-2 font-mono text-[10px] uppercase tracking-wider', sameDay(d, now) ? 'text-accent' : 'text-muted')}>{dayLabel(d)}</div>)}</div>
        </div>
        {schedules.map((s, i) => {
          const color = SCHEDULE_COLORS[i % SCHEDULE_COLORS.length]!;
          const f = future.filter((o) => o.schedule.id === s.id);
          const p = past.filter((o) => o.schedule?.id === s.id);
          const dense = f.length + p.length > 60;
          const buckets = new Map<number, number>();
          if (dense) for (const o of [...f.map((x) => x.at), ...p.map((x) => x.at)]) { const k = Math.floor(o.getTime() / 3_600_000); buckets.set(k, (buckets.get(k) ?? 0) + 1); }
          const maxB = Math.max(1, ...buckets.values());
          return (
            <div key={s.id} className="grid grid-cols-[13rem_minmax(0,1fr)] border-b border-border/60 last:border-0">
              <div className="min-w-0 px-4 py-3"><p className="flex items-start gap-2 text-[13px] font-medium leading-snug text-text"><span aria-hidden className="mt-1 size-2 shrink-0" style={{ background: color }} />{s.name}</p><p className={cn('mt-0.5 truncate font-mono text-[10px]', s.enabled ? 'text-muted' : 'text-warn')}>{s.enabled ? s.description : 'Paused: nothing scheduled'}</p></div>
              <div className="relative h-14" role="group" aria-label={`${s.name} timeline`}>
                <div className="absolute inset-0 grid grid-cols-7" aria-hidden>{days.map((d) => <div key={d.toISOString()} className={cn('border-l border-border/70', sameDay(d, now) && 'bg-accent/[0.04]')} />)}</div>
                {nowPct >= 0 && nowPct <= 100 && <div aria-hidden className="absolute inset-y-0 w-px bg-danger" style={{ left: `${nowPct}%` }} />}
                {dense ? [...buckets.entries()].map(([k, n]) => <div key={k} title={`${n} runs in this hour`} className="absolute bottom-1 w-[3px] -translate-x-1/2" style={{ left: `${pos(new Date(k * 3_600_000))}%`, height: `${12 + (n / maxB) * 30}px`, background: color, opacity: k * 3_600_000 < now.getTime() ? 1 : 0.5 }} />)
                  : <>
                    {f.map((o) => <Marker key={o.at.toISOString()} left={pos(o.at)} color={color} label={`${s.name}, scheduled ${dayLabel(o.at)} ${hhmm(o.at)}`} />)}
                    {p.map((o) => <Marker key={o.run.id} left={pos(o.at)} color={color} past status={o.run.status} href={runHref(o.run.id)} label={`${s.name}, ran ${dayLabel(o.at)} ${hhmm(o.at)}, ${humanize(o.run.status)}`} />)}
                  </>}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function MonthGrid({ anchor, from, future, past, now }: { anchor: Date; from: Date; future: Occ[]; past: Past[]; now: Date }) {
  const cells = Array.from({ length: 42 }, (_, i) => addDays(from, i));
  return (
    <div className="overflow-x-auto">
      <div className="min-w-[40rem]">
        <div className="grid grid-cols-7 border-b border-border">{['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => <div key={d} className="mono-label px-2 py-2">{d}</div>)}</div>
        <div className="grid grid-cols-7">
          {cells.map((d) => {
            const inMonth = d.getMonth() === anchor.getMonth();
            const f = future.filter((o) => sameDay(o.at, d)).sort((a, b) => a.at.getTime() - b.at.getTime());
            const p = past.filter((o) => sameDay(o.at, d));
            const items = [...p.map((o) => ({ key: o.run.id, idx: o.idx, text: `${hhmm(o.at)} ${o.schedule?.name ?? 'Scheduled run'}`, mark: STATUS_MARK[o.run.status] ?? '', past: true, href: runHref(o.run.id) })), ...[...new Set(f.map((o) => o.schedule.id))].flatMap((sid) => { const g = f.filter((o) => o.schedule.id === sid); return g.length <= 2 ? g.map((o) => ({ key: sid + o.at.toISOString(), idx: o.idx, text: `${hhmm(o.at)} ${o.schedule.name}`, mark: '', past: false, href: undefined as string | undefined })) : [{ key: sid + 'grp', idx: g[0]!.idx, text: `${g[0]!.schedule.name} ×${g.length} (${hhmm(g[0]!.at)}–${hhmm(g.at(-1)!.at)})`, mark: '', past: false, href: undefined as string | undefined }]; })];
            return (
              <div key={d.toISOString()} className={cn('min-h-[5.5rem] border-b border-l border-border/70 p-1.5 first:border-l-0 [&:nth-child(7n+1)]:border-l-0', !inMonth && 'bg-bg/50', sameDay(d, now) && 'bg-accent/[0.05]')}>
                <p className={cn('mb-1 font-mono text-[11px]', sameDay(d, now) ? 'font-semibold text-accent' : inMonth ? 'text-text/80' : 'text-muted/50')}>{d.getDate()}{sameDay(d, now) ? ' · today' : ''}</p>
                <ul className="space-y-0.5">
                  {items.slice(0, 3).map((it) => {
                    const c = SCHEDULE_COLORS[it.idx % SCHEDULE_COLORS.length]!;
                    const inner = <><span aria-hidden className="size-1.5 shrink-0 rotate-45 border" style={{ borderColor: c, background: it.past ? c : 'transparent' }} /><span className="truncate">{it.text}</span>{it.mark && <span aria-hidden className="ml-auto">{it.mark}</span>}</>;
                    return <li key={it.key}>{it.href ? <Link href={it.href} className="flex items-center gap-1.5 text-[10px] leading-tight text-text/90 hover:text-accent" aria-label={`${it.text}, past run`}>{inner}</Link> : <span className="flex items-center gap-1.5 text-[10px] leading-tight text-muted" aria-label={`${it.text}, scheduled`}>{inner}</span>}</li>;
                  })}
                  {items.length > 3 && <li className="font-mono text-[10px] text-muted">+{items.length - 3} more</li>}
                </ul>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
