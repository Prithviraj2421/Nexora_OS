'use client';
import * as React from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Badge, Button, DataTable, EmptyState, ErrorState, SkeletonRows, StatusPill, type Column } from '@/components/ui';
import { useApiQuery } from '@/hooks/useApi';
import { qk } from '@/lib/query';
import { formatDateTime, relativeTime } from '@/lib/format';
import type { TaskDto } from '@/lib/api-types';
import { PRIORITY_RANK, PRIORITY_TONE } from './meta';

export interface TaskFilters { q: string; status: string; priority: string; agent: string }
const PAGE = 25;

/** Server-filtered (q/status/priority/agent), cursor-paginated table. Sorting applies to the loaded page. */
export function TaskTable({ filters, onOpen, onReset }: { filters: TaskFilters; onOpen: (id: string) => void; onReset: () => void }) {
  const [stack, setStack] = React.useState<string[]>([]);
  const cursor = stack.at(-1);
  const key = JSON.stringify(filters);
  React.useEffect(() => setStack([]), [key]);
  const q = useApiQuery<{ items: TaskDto[]; nextCursor: string | null; total?: number }>(qk.tasks, '/tasks', { q: filters.q, status: filters.status, priority: filters.priority, agent: filters.agent, limit: PAGE, cursor }, { placeholderData: (p) => p });

  const cols: Column<TaskDto>[] = [
    { key: 'title', header: 'Task', sortValue: (t) => t.title.toLowerCase(), cell: (t) => <button type="button" onClick={() => onOpen(t.id)} className="max-w-[28rem] truncate text-left font-medium text-text hover:text-accent">{t.title}</button> },
    { key: 'status', header: 'Status', sortValue: (t) => t.status, cell: (t) => <StatusPill domain="task" status={t.status} size="sm" /> },
    { key: 'priority', header: 'Priority', hideBelow: 'md', sortValue: (t) => PRIORITY_RANK[t.priority] ?? 0, cell: (t) => <Badge size="sm" tone={PRIORITY_TONE[t.priority] ?? 'muted'}>{t.priority}</Badge> },
    { key: 'agent', header: 'Assigned', hideBelow: 'lg', sortValue: (t) => (t.assignedAgentName ?? '~').toLowerCase(), cell: (t) => t.assignedAgentName ?? <span className="text-muted">Unassigned</span> },
    { key: 'deadline', header: 'Deadline', hideBelow: 'lg', sortValue: (t) => t.deadline ?? null, cell: (t) => <span className="font-mono text-xs text-muted">{formatDateTime(t.deadline)}</span> },
    { key: 'updated', header: 'Updated', hideBelow: 'md', align: 'right', sortValue: (t) => t.updatedAt, cell: (t) => <span className="font-mono text-xs text-muted">{relativeTime(t.updatedAt)}</span> },
  ];

  if (q.isPending) return <SkeletonRows rows={8} />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} retrying={q.isFetching} />;
  const d = q.data;
  const filtered = !!(filters.q || filters.status || filters.priority || filters.agent);
  if (d.items.length === 0) return <EmptyState title={filtered ? 'No tasks match these filters' : 'The queue is empty'} description={filtered ? 'Loosen the search, status, priority or agent filter.' : 'Create a task, or launch a workflow and its steps will show up here.'} action={filtered ? <Button size="sm" onClick={onReset}>Reset filters</Button> : undefined} />;
  const from = stack.length * PAGE + 1;
  return (
    <div className={q.isFetching ? 'opacity-80 transition-opacity' : ''}>
      <DataTable columns={cols} rows={d.items} getRowId={(t) => t.id} caption="Tasks" initialSort={{ key: 'updated', dir: 'desc' }} />
      <div className="mt-3 flex items-center justify-between gap-3 font-mono text-xs text-muted">
        <span>{from}–{from + d.items.length - 1}{d.total != null ? ` of ${d.total}` : ''}</span>
        <div className="flex gap-2">
          <Button size="sm" variant="secondary" disabled={stack.length === 0} onClick={() => setStack((s) => s.slice(0, -1))}><ChevronLeft aria-hidden size={13} />Previous</Button>
          <Button size="sm" variant="secondary" disabled={!d.nextCursor} onClick={() => d.nextCursor && setStack((s) => [...s, d.nextCursor!])}>Next<ChevronRight aria-hidden size={13} /></Button>
        </div>
      </div>
    </div>
  );
}
