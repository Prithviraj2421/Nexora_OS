'use client';
import * as React from 'react';
import { Search } from 'lucide-react';
import { Input, StatusPill } from '@/components/ui';
import { useApiQuery } from '@/hooks/useApi';
import { qk } from '@/lib/query';
import type { TaskDto } from '@/lib/api-types';

/** Multi-select list of existing tasks. The server owns cycle detection; `error` renders its DEPENDENCY_CYCLE message. */
export function DependencyPicker({ value, onChange, excludeId, error, id }: { value: string[]; onChange: (v: string[]) => void; excludeId?: string; error?: string | null; id: string }) {
  const q = useApiQuery<{ items: TaskDto[] }>(qk.tasks, '/tasks', { limit: 200 });
  const [s, setS] = React.useState('');
  const items = (q.data?.items ?? []).filter((t) => t.id !== excludeId);
  const shown = items.filter((t) => !s.trim() || t.title.toLowerCase().includes(s.trim().toLowerCase()));
  const toggle = (tid: string) => onChange(value.includes(tid) ? value.filter((x) => x !== tid) : [...value, tid]);
  return (
    <div>
      <div className="relative mb-2"><Search aria-hidden size={13} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted" /><Input id={id} aria-label="Filter tasks to depend on" placeholder="Filter tasks" value={s} onChange={(e) => setS(e.target.value)} className="h-8 pl-8 text-xs" /></div>
      <div className="max-h-44 overflow-y-auto border border-border" role="group" aria-label="Tasks this task depends on">
        {q.isPending ? <p className="p-3 text-xs text-muted">Loading tasks…</p> : q.isError ? <p role="alert" className="p-3 text-xs text-danger">{q.error.message}</p>
          : shown.length === 0 ? <p className="p-3 text-xs text-muted">{items.length ? 'No tasks match the filter.' : 'No other tasks exist yet.'}</p>
          : <ul className="divide-y divide-border/70">{shown.map((t) => (
            <li key={t.id}><label className="flex cursor-pointer items-center gap-2.5 px-2.5 py-1.5 hover:bg-white/[0.03]"><input type="checkbox" checked={value.includes(t.id)} onChange={() => toggle(t.id)} className="size-3.5 accent-[#5eead4]" /><span className="min-w-0 flex-1 truncate text-xs text-text">{t.title}</span><StatusPill domain="task" status={t.status} size="sm" /></label></li>
          ))}</ul>}
      </div>
      <p className="mt-1.5 text-[11px] text-muted">{value.length} selected{items.length >= 200 ? ' · showing the 200 most recently updated tasks' : ''}</p>
      {error && <p role="alert" className="mt-1.5 border border-danger/40 bg-danger/[0.06] px-2.5 py-1.5 text-xs text-danger">{error}</p>}
    </div>
  );
}
