'use client';
import { ListChecks, Plus } from 'lucide-react';
import { Badge, Button, StatusPill, type Column } from '@/components/ui';
import { qk } from '@/lib/query';
import { formatDateTime, humanize } from '@/lib/format';
import { ResourceList, ScreenFrame } from './common/ResourceScreen';
import type { TaskRow } from './common/types';

const PRIO: Record<string, 'muted' | 'info' | 'warn' | 'danger'> = { low: 'muted', medium: 'info', high: 'warn', critical: 'danger' };
const cols: Column<TaskRow>[] = [
  { key: 'title', header: 'Task', sortValue: (t) => t.title.toLowerCase(), cell: (t) => <span className="font-medium text-text">{t.title}</span> },
  { key: 'status', header: 'Status', sortValue: (t) => t.status, cell: (t) => <StatusPill domain="task" status={t.status} size="sm" /> },
  { key: 'priority', header: 'Priority', hideBelow: 'md', sortValue: (t) => ['low', 'medium', 'high', 'critical'].indexOf(t.priority), cell: (t) => <Badge size="sm" tone={PRIO[t.priority] ?? 'muted'}>{humanize(t.priority)}</Badge> },
  { key: 'agent', header: 'Assigned', hideBelow: 'lg', cell: (t) => t.assignedAgentName ?? <span className="text-muted">Unassigned</span> },
  { key: 'deadline', header: 'Deadline', hideBelow: 'lg', sortValue: (t) => t.deadline ?? null, cell: (t) => <span className="font-mono text-xs text-muted">{formatDateTime(t.deadline)}</span> },
];

export function TasksScreen() {
  return (
    <ScreenFrame head={{ kicker: '04 · Work queue', title: 'Tasks', lede: 'Units of work with an objective, an owner and a lifecycle. Routing can be manual or capability-scored.', actions: <Button variant="primary" disabled title="Task composer arrives with API wiring"><Plus aria-hidden size={15} />New task</Button> }}>
      <ResourceList<TaskRow> queryKey={qk.tasks} path="/tasks" columns={cols} getRowId={(t) => t.id} caption="Tasks"
        empty={{ title: 'The queue is empty', description: 'No tasks exist yet. Create one, or launch a workflow and its steps will appear here as tasks.', icon: <ListChecks size={18} /> }} />
    </ScreenFrame>
  );
}
