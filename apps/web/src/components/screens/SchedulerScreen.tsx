'use client';
import { CalendarClock } from 'lucide-react';
import { Badge, type Column } from '@/components/ui';
import { qk } from '@/lib/query';
import { formatDateTime, humanize } from '@/lib/format';
import { ResourceList, ScreenFrame } from './common/ResourceScreen';
import type { ScheduleRow } from './common/types';

const cols: Column<ScheduleRow>[] = [
  { key: 'name', header: 'Schedule', sortValue: (s) => s.name.toLowerCase(), cell: (s) => <span className="font-medium text-text">{s.name}</span> },
  { key: 'cron', header: 'Cron', cell: (s) => <span className="font-mono text-xs">{s.cron} <span className="text-muted">{s.timezone}</span></span> },
  { key: 'enabled', header: 'State', cell: (s) => <Badge size="sm" tone={s.enabled ? 'ok' : 'muted'}>{s.enabled ? 'Enabled' : 'Paused'}</Badge> },
  { key: 'missed', header: 'If missed', hideBelow: 'lg', cell: (s) => <span className="text-muted">{humanize(s.missedRunPolicy ?? 'skip')}</span> },
  { key: 'next', header: 'Next run', hideBelow: 'md', sortValue: (s) => s.nextRunAt ?? null, cell: (s) => <span className="font-mono text-xs text-muted">{formatDateTime(s.nextRunAt)}</span> },
];

export function SchedulerScreen() {
  return (
    <ScreenFrame head={{ kicker: '09 · Time', title: 'Scheduler', lede: 'Recurring workflow launches with explicit timezone and missed-run policy.' }}>
      <ResourceList<ScheduleRow> queryKey={qk.schedules} path="/schedules" columns={cols} getRowId={(s) => s.id} caption="Schedules"
        empty={{ title: 'No schedules', description: 'Nothing is set to run on a timer. Attach a cron schedule to a workflow to automate it.', icon: <CalendarClock size={18} /> }} />
    </ScreenFrame>
  );
}
