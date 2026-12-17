'use client';
import * as React from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Kanban, ListChecks, Plus, Search, Table2 } from 'lucide-react';
import { Button, EmptyState, ErrorState, Input, SectionHeader, Select, Skeleton } from '@/components/ui';
import { useApiQuery } from '@/hooks/useApi';
import { qk } from '@/lib/query';
import { TASK_STATUSES } from '@nexora/contracts';
import { humanize } from '@/lib/format';
import type { AgentDto, TaskDto } from '@/lib/api-types';
import { Segmented, useDebounced, useMediaQuery } from '../kit';
import { TaskBoard } from './TaskBoard';
import { TaskTable, type TaskFilters } from './TaskTable';
import { TaskDetailDrawer } from './TaskDetail';
import { TaskFormDialog } from './TaskForm';
import { PRIORITIES } from './meta';

const ANY = '__any';

export function TasksView() {
  const router = useRouter();
  const sp = useSearchParams();
  const taskParam = sp.get('task');
  const newParam = sp.get('new');
  const wide = useMediaQuery('(min-width: 768px)');
  const [view, setView] = React.useState<'board' | 'table' | null>(null);
  const eff = view ?? (wide ? 'board' : 'table');
  const [search, setSearch] = React.useState('');
  const dq = useDebounced(search);
  const [status, setStatus] = React.useState('');
  const [priority, setPriority] = React.useState('');
  const [agent, setAgent] = React.useState('');
  const [creating, setCreating] = React.useState(false);
  const [preview, setPreview] = React.useState(false);
  const agents = useApiQuery<{ items: AgentDto[] }>(qk.agents, '/agents', { includeArchived: true });
  // command palette quick action links to /tasks?new=1: open the composer once, then drop the param
  React.useEffect(() => { if (newParam === '1') { setCreating(true); router.replace('/tasks', { scroll: false }); } }, [newParam, router]);

  const filters: TaskFilters = { q: dq.trim(), status, priority, agent };
  const board = useApiQuery<{ items: TaskDto[]; total?: number }>(qk.tasks, '/tasks', { q: filters.q, priority, agent, limit: 200 }, { enabled: eff === 'board' });
  const open = (id: string, p = false) => { setPreview(p); router.replace(`/tasks?task=${id}`, { scroll: false }); };
  const close = () => router.replace('/tasks', { scroll: false });
  const reset = () => { setSearch(''); setStatus(''); setPriority(''); setAgent(''); };
  const hasFilter = !!(search || priority || agent || (eff === 'table' && status));

  return (
    <div className="space-y-6">
      <SectionHeader kicker="Work queue" title="Tasks" lede="Units of work with an objective, an owner and a lifecycle. Move cards along legal transitions only; the server has the last word."
        actions={<Button variant="primary" onClick={() => setCreating(true)}><Plus aria-hidden size={15} />New task</Button>} />
      <div className="flex flex-wrap items-center gap-3">
        <Segmented<'board' | 'table'> label="View" value={eff} onChange={setView} options={[{ value: 'board', label: <><Kanban aria-hidden size={13} />Board</> }, { value: 'table', label: <><Table2 aria-hidden size={13} />Table</> }]} />
        <div className="relative min-w-48 flex-1 sm:max-w-xs"><Search aria-hidden size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted" /><Input aria-label="Search tasks" placeholder="Search title or objective" value={search} onChange={(e) => setSearch(e.target.value)} className="pl-9" /></div>
        {eff === 'table' && <div className="w-full sm:w-48"><Select aria-label="Filter by status" value={status || ANY} onValueChange={(v) => setStatus(v === ANY ? '' : v)} options={[{ value: ANY, label: 'Any status' }, ...TASK_STATUSES.map((s) => ({ value: s, label: humanize(s) }))]} /></div>}
        <div className="w-full sm:w-40"><Select aria-label="Filter by priority" value={priority || ANY} onValueChange={(v) => setPriority(v === ANY ? '' : v)} options={[{ value: ANY, label: 'Any priority' }, ...PRIORITIES.map((p) => ({ value: p, label: humanize(p) }))]} /></div>
        <div className="w-full sm:w-48"><Select aria-label="Filter by agent" value={agent || ANY} onValueChange={(v) => setAgent(v === ANY ? '' : v)} options={[{ value: ANY, label: 'Any agent' }, ...(agents.data?.items ?? []).filter((a) => a.status !== 'archived').map((a) => ({ value: a.id, label: a.name }))]} /></div>
        {hasFilter && <button type="button" onClick={reset} className="font-mono text-[11px] text-muted underline-offset-2 hover:text-text hover:underline">clear filters</button>}
      </div>

      {eff === 'board' ? (
        board.isPending ? <div className="flex gap-3 overflow-hidden">{Array.from({ length: 5 }, (_, i) => <Skeleton key={i} className="h-80 w-[17rem] shrink-0" />)}</div>
          : board.isError ? <ErrorState error={board.error} onRetry={() => void board.refetch()} retrying={board.isFetching} />
          : board.data.items.length === 0 && !hasFilter ? <EmptyState icon={<ListChecks size={18} />} title="The queue is empty" description="Create a task, or launch a workflow and its steps appear here as tasks." action={<Button variant="primary" size="sm" onClick={() => setCreating(true)}>New task</Button>} />
          : <TaskBoard tasks={board.data.items} total={board.data.total ?? board.data.items.length} onOpen={(id) => open(id)} />
      ) : <TaskTable filters={filters} onOpen={(id) => open(id)} onReset={reset} />}

      <TaskDetailDrawer taskId={taskParam} onClose={close} onOpenTask={(id) => open(id)} autoPreviewRouting={preview} />
      <TaskFormDialog open={creating} onOpenChange={setCreating} onCreated={(t, o) => open(t.id, o.previewRouting)} />
    </div>
  );
}
