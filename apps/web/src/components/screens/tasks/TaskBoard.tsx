'use client';
import * as React from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { motion, LayoutGroup } from 'motion/react';
import { GitBranch, GripVertical, Layers2, Loader } from 'lucide-react';
import { canTransitionTask, type TaskStatus } from '@nexora/contracts';
import { Badge, StatusPill, useToast } from '@/components/ui';
import { api, isApiError } from '@/lib/api';
import { qk } from '@/lib/query';
import { cn } from '@/lib/cn';
import { formatDateTime, humanize } from '@/lib/format';
import { statusMeta, TONE_TEXT } from '@/lib/status';
import type { TaskDto } from '@/lib/api-types';
import { COLUMN_ORDER, PRIORITY_TONE, RUN_OWNED } from './meta';

interface Pending { to: TaskStatus; from: TaskStatus; optimistic: boolean }

function Card({ t, pending, dragging, onOpen, onDragStart, onDragEnd, onMove }: {
  t: TaskDto; pending?: Pending; dragging: boolean; onOpen: () => void; onDragStart: (e: React.DragEvent) => void; onDragEnd: () => void; onMove: (to: TaskStatus) => void;
}) {
  const legal = COLUMN_ORDER.filter((s) => canTransitionTask(t.status, s));
  const overdue = t.deadline && new Date(t.deadline).getTime() < Date.now() && !['completed', 'cancelled'].includes(t.status);
  return (
    <motion.li layout="position" transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }} draggable onDragStart={onDragStart as never} onDragEnd={onDragEnd as never}
      className={cn('group relative border bg-elevated/70 transition-colors', dragging ? 'border-accent/60 opacity-40' : 'border-border hover:border-border-strong', pending && !pending.optimistic && 'border-accent/50')}>
      <span aria-hidden className={cn('absolute inset-y-0 left-0 w-0.5', t.priority === 'critical' ? 'bg-danger' : t.priority === 'high' ? 'bg-warn' : t.priority === 'medium' ? 'bg-accent-2/70' : 'bg-border-strong')} />
      <div className="flex items-start gap-1 p-2.5 pl-3.5">
        <GripVertical aria-hidden size={14} className="mt-0.5 shrink-0 cursor-grab text-muted/50 group-hover:text-muted" />
        <div className="min-w-0 flex-1">
          <button type="button" onClick={onOpen} className="block w-full text-left text-[13px] font-medium leading-snug text-text hover:text-accent">{t.title}</button>
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            <Badge size="sm" tone={PRIORITY_TONE[t.priority] ?? 'muted'}>{t.priority}</Badge>
            {t.routing === 'auto' && <Badge size="sm" tone="info">auto</Badge>}
            {t.dependsOn.length > 0 && <span title={`${t.dependsOn.length} dependencies`} className="inline-flex items-center gap-1 font-mono text-[10px] text-muted"><GitBranch aria-hidden size={10} />{t.dependsOn.length}</span>}
            {t.subtaskCount > 0 && <span title={`${t.subtaskCount} subtasks`} className="inline-flex items-center gap-1 font-mono text-[10px] text-muted"><Layers2 aria-hidden size={10} />{t.subtaskCount}</span>}
          </div>
          <div className="mt-2 flex items-center justify-between gap-2 text-[11px] text-muted">
            <span className="truncate">{t.assignedAgentName ?? 'Unassigned'}</span>
            {t.deadline && <span className={cn('shrink-0 font-mono', overdue && 'text-danger')}>{overdue ? 'overdue · ' : ''}{formatDateTime(t.deadline)}</span>}
          </div>
          {t.failureReason && <p className="mt-1.5 line-clamp-2 text-[11px] text-danger/90">{t.failureReason}</p>}
          {pending && !pending.optimistic && <p role="status" className="mt-1.5 flex items-center gap-1.5 font-mono text-[10px] text-accent"><Loader aria-hidden size={10} className="animate-spin-slow" />Moving to {humanize(pending.to)}…</p>}
        </div>
      </div>
      {legal.length > 0 && (
        <div className="border-t border-border/70 px-2.5 py-1.5">
          <label className="sr-only" htmlFor={`mv-${t.id}`}>Move {t.title} to</label>
          <select id={`mv-${t.id}`} value="" onChange={(e) => { if (e.target.value) onMove(e.target.value as TaskStatus); }}
            className="w-full cursor-pointer bg-transparent font-mono text-[10px] uppercase tracking-wider text-muted outline-none hover:text-text focus-visible:text-accent">
            <option value="">Move to…</option>
            {legal.map((s) => <option key={s} value={s} className="bg-surface normal-case">{statusMeta('task', s).label}</option>)}
          </select>
        </div>
      )}
    </motion.li>
  );
}

/** Kanban by lifecycle state. Drops are accepted only for transitions canTransitionTask allows; the server stays authoritative. */
export function TaskBoard({ tasks, total, onOpen }: { tasks: TaskDto[]; total: number; onOpen: (id: string) => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [drag, setDrag] = React.useState<{ id: string; from: TaskStatus } | null>(null);
  const [over, setOver] = React.useState<TaskStatus | null>(null);
  const [pending, setPending] = React.useState<Record<string, Pending>>({});
  const [announce, setAnnounce] = React.useState('');
  const scroller = React.useRef<HTMLDivElement>(null);
  const [more, setMore] = React.useState(false);
  const measure = React.useCallback(() => { const el = scroller.current; if (el) setMore(el.scrollLeft + el.clientWidth < el.scrollWidth - 4); }, []);
  React.useEffect(() => { measure(); window.addEventListener('resize', measure); return () => window.removeEventListener('resize', measure); }, [measure, tasks]);

  const effective = (t: TaskDto): TaskStatus => (pending[t.id]?.optimistic ? pending[t.id]!.to : t.status);
  const byStatus = React.useMemo(() => {
    const m = Object.fromEntries(COLUMN_ORDER.map((s) => [s, [] as TaskDto[]])) as Record<TaskStatus, TaskDto[]>;
    for (const t of tasks) (m[effective(t)] ?? m.draft).push(t);
    return m;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tasks, pending]);

  const move = async (t: TaskDto, to: TaskStatus) => {
    if (t.status === to) return;
    if (!canTransitionTask(t.status, to)) { toast({ tone: 'danger', title: 'Not a legal move', description: `${humanize(t.status)} cannot go directly to ${humanize(to)}.` }); return; }
    // Optimistic only when nothing else (a run, the worker) can be acting on the task.
    const optimistic = !t.runId && !RUN_OWNED.has(t.status);
    setPending((p) => ({ ...p, [t.id]: { to, from: t.status, optimistic } }));
    try {
      await api(`/tasks/${t.id}`, { method: 'PATCH', body: { status: to } });
      setAnnounce(`${t.title} moved to ${humanize(to)}`);
      await qc.invalidateQueries({ queryKey: qk.tasks }); void qc.invalidateQueries({ queryKey: qk.overview });
    } catch (e) {
      const allowed = isApiError(e) && Array.isArray((e.details as { allowed?: string[] } | undefined)?.allowed) ? ` Allowed: ${(e.details as { allowed: string[] }).allowed.map(humanize).join(', ')}.` : '';
      toast({ tone: 'danger', title: `Task stays in ${humanize(t.status)}`, description: `${isApiError(e) ? e.message : 'Unexpected error'}${e instanceof Error && 'code' in e && (e as { code: string }).code === 'TASK_RUN_ACTIVE' ? ' Cancel its run instead.' : ''}${allowed}` });
      setAnnounce(`Move rejected: ${t.title} stays in ${humanize(t.status)}`);
    } finally {
      setPending((p) => { const { [t.id]: _x, ...r } = p; return r; });
    }
  };

  const byId = React.useMemo(() => new Map(tasks.map((t) => [t.id, t])), [tasks]);
  return (
    <div>
      <p className="sr-only" role="status" aria-live="polite">{announce}</p>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
        <p>{drag ? 'Drop on a highlighted column. Only legal transitions are accepted.' : 'Drag a card to change its state, or use “Move to…” on the card. Illegal moves are refused.'}</p>
        {total > tasks.length && <p className="font-mono text-warn">Showing the {tasks.length} most recently updated of {total}. Use the table for the rest.</p>}
      </div>
      <LayoutGroup>
        <div className="relative">
        <div ref={scroller} onScroll={measure} tabIndex={0} className="-mx-4 flex snap-x gap-3 overflow-x-auto px-4 pb-4 md:mx-0 md:px-0" role="list" aria-label="Task lifecycle board">
          {COLUMN_ORDER.map((s) => {
            const items = byStatus[s];
            const meta = statusMeta('task', s);
            const Icon = meta.icon;
            const legal = drag ? canTransitionTask(drag.from, s) : false;
            const illegal = drag && !legal && drag.from !== s;
            const empty = items.length === 0;
            return (
              <section key={s} role="listitem" aria-label={`${meta.label}, ${items.length} tasks`}
                onDragOver={(e) => { if (drag && legal) { e.preventDefault(); setOver(s); } }} onDragLeave={() => setOver((o) => (o === s ? null : o))}
                onDrop={(e) => { e.preventDefault(); setOver(null); const t = drag && byId.get(drag.id); setDrag(null); if (t) void move(t, s); }}
                className={cn('flex shrink-0 snap-start flex-col border transition-[width,background-color,border-color,opacity] duration-200', empty && !drag ? 'w-52' : 'w-[17rem]',
                  legal ? (over === s ? 'border-accent bg-accent/[0.08]' : 'border-dashed border-accent/60 bg-accent/[0.03]') : 'border-border bg-surface/60', illegal && 'opacity-40')}>
                <header className="flex items-center justify-between gap-2 border-b border-border px-3 py-2.5">
                  <span className={cn('flex min-w-0 items-center gap-1.5 whitespace-nowrap font-mono text-[11px] uppercase tracking-wider', TONE_TEXT[meta.tone])}><Icon aria-hidden size={12} className={cn(meta.spin && 'animate-spin-slow')} />{meta.label}</span>
                  <span className="tabular shrink-0 font-mono text-xs text-text">{items.length}</span>
                </header>
                {illegal && <p className="px-3 pt-2 font-mono text-[10px] uppercase tracking-wider text-muted">Not allowed</p>}
                <ul className="flex max-h-[calc(100dvh-15rem)] min-h-24 flex-1 flex-col gap-2 overflow-y-auto p-2">
                  {items.map((t) => (
                    <Card key={t.id} t={t} pending={pending[t.id]} dragging={drag?.id === t.id} onOpen={() => onOpen(t.id)}
                      onDragStart={(e) => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', t.id); setDrag({ id: t.id, from: t.status }); }}
                      onDragEnd={() => { setDrag(null); setOver(null); }} onMove={(to) => void move(t, to)} />
                  ))}
                  {empty && <li className="grid flex-1 place-items-center px-2 py-6 text-center font-mono text-[10px] uppercase tracking-wider text-muted/60">{legal ? 'Drop here' : 'Empty'}</li>}
                </ul>
              </section>
            );
          })}
        </div>
        {more && <div aria-hidden className="pointer-events-none absolute inset-y-0 right-0 hidden w-10 bg-gradient-to-l from-bg to-transparent md:block" />}
        </div>
      </LayoutGroup>
    </div>
  );
}
