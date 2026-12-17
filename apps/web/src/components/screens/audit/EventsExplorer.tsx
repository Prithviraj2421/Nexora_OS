'use client';
import * as React from 'react';
import Link from 'next/link';
import { ChevronDown, ChevronLeft, ChevronRight, FilterX, History, PlayCircle, Search } from 'lucide-react';
import { Button, EmptyState, ErrorState, Field, Input, Select, SkeletonRows } from '@/components/ui';
import { useApiQuery, itemsOf, type ListResponse } from '@/hooks/useApi';
import { CATEGORIES, CATEGORY_META, EVENT_META, describeEvent, metaFor, type EventCategory } from '@/components/replay/eventMeta';
import { EventIcon } from '@/components/replay/EventIcon';
import { EVENT_TYPES } from '@nexora/contracts';
import { qk } from '@/lib/query';
import { cn } from '@/lib/cn';
import { formatDateTime, shortId } from '@/lib/format';
import type { AgentDto, EventsPage, RunListItemDto } from '@/lib/api-types';
import { JsonView, SimTag, useDebounced } from '../_shared/kit';

const PAGE = 50;
interface Filters { q: string; types: string[]; agent: string; run: string; task: string; since: string; until: string; sim: '' | 'true' | 'false' }
const EMPTY: Filters = { q: '', types: [], agent: '', run: '', task: '', since: '', until: '', sim: '' };
const toIso = (v: string) => { if (!v) return undefined; const d = new Date(v); return Number.isNaN(d.getTime()) ? undefined : d.toISOString(); };
const ALL = '__all';

export function EventsExplorer() {
  const [f, setF] = React.useState<Filters>(EMPTY);
  const dq = useDebounced(f.q, 350); const dTask = useDebounced(f.task, 350);
  const [cursors, setCursors] = React.useState<Array<string | undefined>>([undefined]); // stack of cursors, one per visited page
  const [open, setOpen] = React.useState<string | null>(null);
  const [more, setMore] = React.useState(false);
  const extra = more ? '' : 'max-md:hidden';
  const page = cursors.length - 1;
  const set = <K extends keyof Filters>(k: K, v: Filters[K]) => { setF((s) => ({ ...s, [k]: v })); setCursors([undefined]); setOpen(null); };

  const agentsQ = useApiQuery<ListResponse<AgentDto>>(qk.agents, '/agents', { limit: 200 });
  const runsQ = useApiQuery<ListResponse<RunListItemDto>>(qk.runs, '/runs', { limit: 100 });
  const agents = itemsOf(agentsQ.data);
  const names = React.useMemo(() => new Map(agents.map((a) => [a.id, a.name])), [agents]);

  const q = useApiQuery<EventsPage & { total?: number }>(qk.events, '/events', {
    q: dq || undefined, type: f.types.length ? f.types.join(',') : undefined, agent: f.agent || undefined, run: f.run || undefined, task: dTask || undefined,
    since: toIso(f.since), until: toIso(f.until), simulated: f.sim || undefined, includeTotal: page === 0 ? true : undefined, limit: PAGE, cursor: cursors[page],
  }, { placeholderData: (p) => p });
  const [total, setTotal] = React.useState<number | null>(null);
  React.useEffect(() => { if (q.data && typeof q.data.total === 'number') setTotal(q.data.total); }, [q.data]);
  const items = q.data?.items ?? [];
  const next = q.data?.nextCursor ?? null;
  const active = f.q || f.types.length || f.agent || f.run || f.task || f.since || f.until || f.sim;
  const from = page * PAGE + 1;

  return (
    <div className="space-y-5">
      {/* filter bar */}
      <form role="search" aria-label="Filter audit events" onSubmit={(e) => e.preventDefault()} className="space-y-3 border border-border bg-surface/60 p-4">
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-[minmax(0,1.6fr)_repeat(3,minmax(0,1fr))]">
          <Field label="Search text" htmlFor="ev-q">
            <div className="relative"><Search aria-hidden size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted" /><Input id="ev-q" value={f.q} onChange={(e) => set('q', e.target.value)} placeholder="event type or payload text" className="pl-9" /></div>
          </Field>
          <Field label="Agent" htmlFor="ev-agent" className={extra}><Select id="ev-agent" aria-label="Agent" value={f.agent || ALL} onValueChange={(v) => set('agent', v === ALL ? '' : v)} options={[{ value: ALL, label: 'All agents' }, ...agents.map((a) => ({ value: a.id, label: a.name }))]} /></Field>
          <Field label="Run" htmlFor="ev-run" className={extra}><Select id="ev-run" aria-label="Run" value={f.run || ALL} onValueChange={(v) => set('run', v === ALL ? '' : v)} options={[{ value: ALL, label: 'All runs' }, ...itemsOf(runsQ.data).map((r) => ({ value: r.id, label: `${r.name} · ${shortId(r.id)}` }))]} /></Field>
          <Field label="Provenance" htmlFor="ev-sim" className={extra}><Select id="ev-sim" aria-label="Provenance" value={f.sim || ALL} onValueChange={(v) => set('sim', v === ALL ? '' : (v as 'true' | 'false'))} options={[{ value: ALL, label: 'Simulated and live' }, { value: 'true', label: 'Simulated only' }, { value: 'false', label: 'Live only' }]} /></Field>
        </div>
        <div className={cn('grid gap-3 md:grid-cols-2 xl:grid-cols-4', extra)}>
          <Field label="From" htmlFor="ev-since"><Input id="ev-since" type="datetime-local" value={f.since} onChange={(e) => set('since', e.target.value)} className="font-mono text-xs" /></Field>
          <Field label="Until" htmlFor="ev-until"><Input id="ev-until" type="datetime-local" value={f.until} onChange={(e) => set('until', e.target.value)} className="font-mono text-xs" /></Field>
          <Field label="Task id" htmlFor="ev-task"><Input id="ev-task" value={f.task} onChange={(e) => set('task', e.target.value.trim())} placeholder="uuid" className="font-mono text-xs" /></Field>
          <div className="flex items-end gap-2"><TypePicker value={f.types} onChange={(v) => set('types', v)} />{active ? <Button variant="ghost" size="md" onClick={() => { setF(EMPTY); setCursors([undefined]); }}><FilterX aria-hidden size={14} />Clear</Button> : null}</div>
        </div>
      <button type="button" aria-expanded={more} onClick={() => setMore((m) => !m)} className="font-mono text-xs text-accent md:hidden">{more ? 'Fewer filters' : 'More filters'}</button>
      </form>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="font-mono text-xs text-muted" role="status" aria-live="polite">
          {q.isPending ? 'Loading events…' : items.length === 0 ? 'No matching events' : <>Showing <span className="text-text tabular">{from}–{from + items.length - 1}</span>{total != null ? <> of <span className="text-text tabular">{total}</span></> : null} events, newest first{q.isFetching && !q.isPending ? ' · updating' : ''}</>}
        </p>
        <Pager page={page} hasNext={!!next} onPrev={() => { setOpen(null); setCursors((c) => c.slice(0, -1)); }} onNext={() => { setOpen(null); if (next) setCursors((c) => [...c, next]); }} busy={q.isFetching} />
      </div>

      {q.isPending && <SkeletonRows rows={8} />}
      {q.isError && <ErrorState error={q.error} onRetry={() => void q.refetch()} retrying={q.isFetching} />}
      {q.isSuccess && items.length === 0 && (
        <EmptyState icon={<History size={18} />} title={active ? 'No events match these filters' : 'No events recorded yet'} description={active ? 'Widen the date range or clear a filter. The log itself is append-only and has not lost anything.' : 'Every run, approval, budget movement and tool call is recorded here as it happens.'}
          action={active ? <Button size="sm" onClick={() => { setF(EMPTY); setCursors([undefined]); }}>Clear filters</Button> : undefined} />
      )}
      {items.length > 0 && (
        <ol className={cn('border-y border-border transition-opacity', q.isPlaceholderData && 'opacity-60')} aria-label="Audit events">
          {items.map((e) => {
            const m = metaFor(e.type); const isOpen = open === e.id;
            const text = describeEvent(e, { agentName: (id) => (id ? names.get(id) : undefined) });
            return (
              <li key={e.id} className="border-b border-border/60 last:border-0">
                <button type="button" aria-expanded={isOpen} aria-controls={`ev-${e.id}`} onClick={() => setOpen(isOpen ? null : e.id)}
                  className={cn('grid w-full grid-cols-[3.6rem_1fr_auto] items-center gap-x-3 px-2 py-2 text-left hover:bg-white/[0.025] md:grid-cols-[4rem_5.5rem_11rem_1fr_auto]', isOpen && 'bg-elevated/60')}>
                  <span className="text-right font-mono text-[11px] tabular text-muted">#{e.globalSeq}</span>
                  <span className="hidden font-mono text-[11px] tabular text-muted md:block">{new Date(e.ts).toLocaleTimeString('en-GB', { hour12: false })}</span>
                  <span className="flex min-w-0 items-center gap-2 max-md:col-start-2"><EventIcon category={m.category} color={m.color} /><span className="truncate font-mono text-[11px]" style={{ color: m.color }}>{e.type}</span></span>
                  <span className="col-span-2 min-w-0 truncate text-[13px] text-text/90 max-md:col-start-2 max-md:row-start-2 md:col-span-1" title={text}>{text}</span>
                  <span className="flex items-center gap-2 max-md:row-start-1 max-md:col-start-3"><SimTag liveLabel="Not simulated" simulated={e.simulated} className="max-md:hidden" /><ChevronDown aria-hidden size={14} className={cn('text-muted transition-transform', isOpen && 'rotate-180')} /></span>
                </button>
                {isOpen && (
                  <div id={`ev-${e.id}`} className="grid gap-4 border-t border-border/60 bg-bg/50 p-4 lg:grid-cols-[minmax(0,17rem)_minmax(0,1fr)]">
                    <dl className="space-y-1.5 font-mono text-[11px]">
                      <Row k="timestamp" v={formatDateTime(e.ts)} /><Row k="global seq" v={String(e.globalSeq)} /><Row k="run seq" v={String(e.seq)} />
                      <Row k="agent" v={e.agentId ? `${names.get(e.agentId) ?? 'unknown'} · ${shortId(e.agentId)}` : 'none'} />
                      <Row k="run" v={e.runId ?? 'none'} /><Row k="task" v={e.taskId ?? 'none'} /><Row k="step" v={e.stepId ?? 'none'} /><Row k="event id" v={e.id} />
                      <div className="flex items-center gap-2 pt-1"><SimTag liveLabel="Not simulated" simulated={e.simulated} /></div>
                      {e.runId && <Link href={`/audit/${e.runId}?at=${e.seq}`} className="mt-2 inline-flex items-center gap-1.5 text-accent hover:underline"><PlayCircle aria-hidden size={14} />Replay this run at event {e.seq}</Link>}
                    </dl>
                    <div><p className="mono-label mb-2">Payload · sanitised, secrets redacted</p><JsonView value={e.payload} label={`Payload of event ${e.globalSeq}`} /></div>
                  </div>
                )}
              </li>
            );
          })}
        </ol>
      )}
      {items.length > 0 && <div className="flex justify-end"><Pager page={page} hasNext={!!next} onPrev={() => { setOpen(null); setCursors((c) => c.slice(0, -1)); }} onNext={() => { setOpen(null); if (next) setCursors((c) => [...c, next]); }} busy={q.isFetching} /></div>}
    </div>
  );
}

const Row = ({ k, v }: { k: string; v: string }) => <div className="flex gap-3"><dt className="w-20 shrink-0 text-muted">{k}</dt><dd className="min-w-0 break-all text-text">{v}</dd></div>;

function Pager({ page, hasNext, onPrev, onNext, busy }: { page: number; hasNext: boolean; onPrev: () => void; onNext: () => void; busy: boolean }) {
  return (
    <nav aria-label="Pagination" className="flex items-center gap-2">
      <Button size="sm" variant="secondary" disabled={page === 0 || busy} onClick={onPrev}><ChevronLeft aria-hidden size={14} />Newer</Button>
      <span className="font-mono text-[11px] tabular text-muted">page {page + 1}</span>
      <Button size="sm" variant="secondary" disabled={!hasNext || busy} onClick={onNext}>Older<ChevronRight aria-hidden size={14} /></Button>
    </nav>
  );
}

/** Type filter: grouped checkboxes inside a disclosure (keyboard + screen reader friendly). */
function TypePicker({ value, onChange }: { value: string[]; onChange: (v: string[]) => void }) {
  const [open, setOpen] = React.useState(false);
  const ref = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', away); document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('keydown', esc); };
  }, [open]);
  const by = React.useMemo(() => { const m = new Map<EventCategory, string[]>(); for (const t of EVENT_TYPES) { const c = EVENT_META[t].category; m.set(c, [...(m.get(c) ?? []), t]); } return m; }, []);
  const toggle = (t: string) => onChange(value.includes(t) ? value.filter((x) => x !== t) : [...value, t]);
  return (
    <div ref={ref} className="relative min-w-0 flex-1">
      <span className="mono-label mb-1.5 block">Event types</span>
      <button type="button" aria-expanded={open} aria-haspopup="true" onClick={() => setOpen((o) => !o)} className="flex h-9 w-full items-center justify-between gap-2 rounded-[3px] border border-border-strong bg-bg/70 px-3 text-sm hover:border-muted/50">
        <span className="truncate">{value.length === 0 ? 'All types' : `${value.length} selected`}</span><ChevronDown aria-hidden size={14} className="text-muted" />
      </button>
      {open && (
        <div role="group" aria-label="Event types" className="absolute right-0 top-full z-40 mt-1 max-h-80 w-[min(88vw,22rem)] overflow-y-auto border border-border-strong bg-elevated p-3 shadow-xl">
          <div className="mb-2 flex justify-between"><button type="button" className="font-mono text-[11px] text-accent hover:underline" onClick={() => onChange([])}>Clear selection</button><button type="button" className="font-mono text-[11px] text-muted hover:text-text" onClick={() => setOpen(false)}>Done</button></div>
          {CATEGORIES.filter((c) => by.has(c)).map((c) => (
            <fieldset key={c} className="mb-2"><legend className="mono-label mb-1 flex items-center gap-1.5"><span aria-hidden className="size-1.5 rounded-full" style={{ background: CATEGORY_META[c].color }} />{CATEGORY_META[c].label}</legend>
              <div className="grid grid-cols-1 gap-0.5">{by.get(c)!.map((t) => <label key={t} className="flex cursor-pointer items-center gap-2 px-1 py-0.5 font-mono text-[11px] hover:bg-white/5"><input type="checkbox" checked={value.includes(t)} onChange={() => toggle(t)} className="accent-[#5EEAD4]" />{t}</label>)}</div>
            </fieldset>
          ))}
        </div>
      )}
    </div>
  );
}
