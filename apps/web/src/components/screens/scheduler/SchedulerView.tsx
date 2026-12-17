'use client';
import * as React from 'react';
import Link from 'next/link';
import { useQueryClient } from '@tanstack/react-query';
import { CalendarClock, Pencil, Play, Plus, Trash2 } from 'lucide-react';
import { Badge, Button, ConfirmDialog, EmptyState, ErrorState, IconButton, PanelFrame, SectionHeader, Skeleton, StatusPill, Switch, useToast } from '@/components/ui';
import { api, isApiError } from '@/lib/api';
import { useApiQuery } from '@/hooks/useApi';
import { qk } from '@/lib/query';
import { formatDateTime, humanize, relativeTime } from '@/lib/format';
import type { RunListItemDto, ScheduleDto } from '@/lib/api-types';
import { runHref } from '../kit';
import { ScheduleCalendar } from './Calendar';
import { ScheduleFormDialog } from './ScheduleForm';
import { SCHEDULE_COLORS } from './cal';

const POLICY_LABEL: Record<string, string> = { skip: 'Skip missed', run_once: 'Run once on recovery', catch_up: 'Catch up all' };

export function SchedulerView() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const sch = useApiQuery<{ items: ScheduleDto[] }>(qk.schedules, '/schedules');
  const runs = useApiQuery<{ items: RunListItemDto[] }>(qk.runs, '/runs', { trigger: 'schedule', limit: 100 });
  const [form, setForm] = React.useState<{ open: boolean; schedule: ScheduleDto | null }>({ open: false, schedule: null });
  const [del, setDel] = React.useState<ScheduleDto | null>(null);
  const [busy, setBusy] = React.useState<string | null>(null);
  const [now, setNow] = React.useState(() => new Date());
  React.useEffect(() => { const t = setInterval(() => setNow(new Date()), 60_000); return () => clearInterval(t); }, []);
  const items = React.useMemo(() => [...(sch.data?.items ?? [])].sort((a, b) => (a.nextRunAt ?? '9') .localeCompare(b.nextRunAt ?? '9')), [sch.data]);
  const refresh = () => { void qc.invalidateQueries({ queryKey: qk.schedules }); void qc.invalidateQueries({ queryKey: qk.runs }); };

  const toggle = async (s: ScheduleDto, enabled: boolean) => {
    setBusy(s.id);
    qc.setQueriesData<{ items: ScheduleDto[] }>({ queryKey: qk.schedules }, (d) => (d ? { ...d, items: d.items.map((x) => (x.id === s.id ? { ...x, enabled } : x)) } : d));
    try { await api(`/schedules/${s.id}`, { method: 'PATCH', body: { enabled } }); toast({ tone: 'ok', title: enabled ? `${s.name} enabled` : `${s.name} paused` }); }
    catch (e) { toast({ tone: 'danger', title: 'Could not change the schedule', description: isApiError(e) ? e.message : 'Unexpected error' }); }
    finally { setBusy(null); refresh(); }
  };
  const runNow = async (s: ScheduleDto) => {
    setBusy(`run:${s.id}`);
    try { const r = await api<{ run: { id: string } }>(`/schedules/${s.id}/run-now`, { method: 'POST', body: {} }); toast({ tone: 'ok', title: 'Run queued', description: `${s.name}: the worker will pick it up. Next scheduled time is unchanged.` }); void r; refresh(); }
    catch (e) { toast({ tone: 'danger', title: 'Could not start the run', description: isApiError(e) ? e.message : 'Unexpected error' }); }
    finally { setBusy(null); }
  };
  const remove = async (s: ScheduleDto) => {
    try { await api(`/schedules/${s.id}`, { method: 'DELETE' }); toast({ tone: 'ok', title: 'Schedule deleted', description: s.name }); refresh(); }
    catch (e) { toast({ tone: 'danger', title: 'Could not delete', description: isApiError(e) ? e.message : 'Unexpected error' }); throw e; }
  };

  return (
    <div className="space-y-7">
      <SectionHeader kicker="Time" title="Scheduler" lede="Recurring workflow launches with an explicit timezone and a missed-run policy. The calendar draws what will fire next and what already did."
        actions={<Button variant="primary" onClick={() => setForm({ open: true, schedule: null })}><Plus aria-hidden size={15} />New schedule</Button>} />

      {sch.isPending ? <Skeleton className="h-96" /> : sch.isError ? <ErrorState error={sch.error} onRetry={() => void sch.refetch()} retrying={sch.isFetching} />
        : items.length === 0 ? <EmptyState icon={<CalendarClock size={18} />} title="Nothing is scheduled" description="Attach a cron timer to a workflow and its upcoming runs will be laid out here. Pick a workflow, a cron expression and a timezone." action={<Button variant="primary" size="sm" onClick={() => setForm({ open: true, schedule: null })}>Create the first schedule</Button>} />
        : (
          <>
            <PanelFrame label="Occurrence calendar" bodyClassName="p-0" meta={<span className="font-mono">{items.filter((s) => s.enabled).length} active · {items.filter((s) => !s.enabled).length} paused</span>}>
              <ScheduleCalendar schedules={items} runs={runs.data?.items ?? []} now={now} />
              {runs.isError && <p role="alert" className="border-t border-border px-4 py-2 text-xs text-warn">Past runs could not be loaded ({runs.error.message}); only upcoming occurrences are shown.</p>}
            </PanelFrame>

            <section aria-labelledby="sch-list-h" className="space-y-3">
              <h2 id="sch-list-h" className="font-display text-xl font-semibold tracking-tight">Schedules</h2>
              <ul className="divide-y divide-border border border-border bg-surface/70">
                {items.map((s, i) => {
                  const color = SCHEDULE_COLORS[(sch.data?.items.findIndex((x) => x.id === s.id) ?? i) % SCHEDULE_COLORS.length]!;
                  return (
                    <li key={s.id} className="grid gap-x-6 gap-y-3 px-4 py-4 md:grid-cols-3 xl:grid-cols-[minmax(0,1.4fr)_minmax(0,1.1fr)_minmax(0,1fr)_auto]">
                      <div className="min-w-0">
                        <p className="flex items-center gap-2 font-display text-[15px] font-medium text-text"><span aria-hidden className="size-2 shrink-0" style={{ background: color }} /><span className="truncate">{s.name}</span></p>
                        <p className="mt-1 truncate text-xs text-muted">{s.workflowName ?? 'Workflow'} · {POLICY_LABEL[s.missedRunPolicy] ?? humanize(s.missedRunPolicy)}</p>
                        <p className="mt-2 font-mono text-xs text-text"><span className="rounded-[2px] border border-border-strong bg-elevated px-1.5 py-0.5">{s.cron}</span> <span className="text-muted">{s.timezone}</span></p>
                        <p className="mt-1 text-xs text-muted">{s.description}</p>
                      </div>
                      <div>
                        <p className="mono-label mb-1">Next run</p>
                        {s.enabled && s.nextRunAt ? <><p className="font-mono text-sm text-text">{formatDateTime(s.nextRunAt)}</p><p className="text-xs text-muted">{relativeTime(s.nextRunAt)}</p></> : <p className="text-sm text-muted">{s.enabled ? 'Not scheduled' : 'Paused'}</p>}
                        {s.upcoming.length > 1 && s.enabled && <p className="mt-1.5 line-clamp-1 font-mono text-[10px] text-muted">then {s.upcoming.slice(1, 3).map((u) => new Date(u).toLocaleDateString('en-GB', { day: '2-digit', month: 'short' })).join(', ')}…</p>}
                      </div>
                      <div>
                        <p className="mono-label mb-1">Last outcome</p>
                        {s.lastRun ? <div className="space-y-1"><StatusPill domain="run" status={s.lastRun.status} size="sm" /><p className="text-xs text-muted"><Link href={runHref(s.lastRun.id)} className="text-accent-2 hover:underline">run {s.lastRun.id.slice(0, 8)}</Link> · {relativeTime(s.lastRunAt)}</p></div>
                          : s.lastOutcome ? <Badge size="sm" tone={s.lastOutcome === 'failed' ? 'danger' : 'muted'}>{humanize(s.lastOutcome)}</Badge> : <p className="text-sm text-muted">Never run</p>}
                      </div>
                      <div className="flex flex-wrap items-center gap-2 md:col-span-3 xl:col-span-1 xl:justify-end">
                        <label className="flex items-center gap-2 text-xs text-muted"><Switch checked={s.enabled} disabled={busy === s.id} onCheckedChange={(v) => void toggle(s, v)} aria-label={`${s.name} enabled`} />{s.enabled ? 'On' : 'Off'}</label>
                        <Button size="sm" variant="secondary" loading={busy === `run:${s.id}`} onClick={() => void runNow(s)}><Play aria-hidden size={13} />Run now</Button>
                        <IconButton label={`Edit ${s.name}`} size="sm" icon={<Pencil size={14} />} onClick={() => setForm({ open: true, schedule: s })} />
                        <IconButton label={`Delete ${s.name}`} size="sm" icon={<Trash2 size={14} />} onClick={() => setDel(s)} />
                      </div>
                    </li>
                  );
                })}
              </ul>
            </section>
          </>
        )}

      <ScheduleFormDialog open={form.open} onOpenChange={(o) => setForm((f) => ({ ...f, open: o }))} schedule={form.schedule} />
      <ConfirmDialog open={!!del} onOpenChange={(o) => !o && setDel(null)} destructive title={`Delete ${del?.name ?? 'schedule'}?`} confirmLabel="Delete schedule" description="It stops firing immediately. Runs it already started are kept." onConfirm={() => remove(del!)} />
    </div>
  );
}
