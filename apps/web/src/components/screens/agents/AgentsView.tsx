'use client';
import * as React from 'react';
import { Bot, Plus, Search } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { Button, EmptyState, ErrorState, Input, SectionHeader, Skeleton, StatusPill, Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui';
import { useApiQuery } from '@/hooks/useApi';
import { qk } from '@/lib/query';
import { cn } from '@/lib/cn';
import { relativeTime, usd } from '@/lib/format';
import type { AgentDto } from '@/lib/api-types';
import { AgentGlyph, Chip, Drawer, Segmented, useMediaQuery } from '../kit';
import { AgentFormDialog } from './AgentForm';
import { AgentInspector } from './AgentInspector';
import { TemplatesPanel } from './TemplatesPanel';

type StatusFilter = 'all' | 'active' | 'disabled' | 'archived';

function RosterRow({ a, selected, onSelect }: { a: AgentDto; selected: boolean; onSelect: () => void }) {
  const m = a.metrics;
  const b = a.budget;
  const pct = b && b.limitMicro > 0 ? Math.min(100, ((b.settledMicro + b.reservedMicro) / b.limitMicro) * 100) : null;
  const load = m.workload.total;
  return (
    <li>
      <button type="button" onClick={onSelect} aria-pressed={selected} aria-label={`Inspect ${a.name}, ${a.role}`}
        className={cn('group grid w-full grid-cols-[2.5rem_minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2 border-l-2 px-4 py-3 text-left transition-colors md:grid-cols-[2.5rem_minmax(0,1.3fr)_5.5rem_5rem_7rem]',
          selected ? 'border-l-accent bg-accent/[0.06]' : 'border-l-transparent hover:bg-white/[0.03]', a.status !== 'active' && 'opacity-75')}>
        <span className="grid size-10 place-items-center border border-border bg-bg/50"><AgentGlyph shape={a.shape} accent={a.accent} size={26} /></span>
        <span className="min-w-0">
          <span className="flex items-center gap-2"><span className="truncate font-display text-[15px] font-medium text-text">{a.name}</span>{a.isManager && <span className="mono-label text-accent-2">Mgr</span>}</span>
          <span className="block truncate text-xs text-muted">{a.role}</span>
        </span>
        <span className="justify-self-end md:justify-self-start"><StatusPill domain="agent" status={a.status} size="sm" /></span>
        <span className="hidden text-right md:block" title="Success rate from completed vs failed steps">
          <span className="mono-label block">Success</span>
          <span className="tabular font-mono text-sm text-text">{m.successRate == null ? <span className="text-muted">no data</span> : `${Math.round(m.successRate * 100)}%`}</span>
        </span>
        <span className="hidden md:block">
          <span className="mono-label mb-1 flex justify-between"><span>Budget</span><span className="tabular normal-case tracking-normal text-text/80">{pct == null ? '—' : `${Math.round(pct)}%`}</span></span>
          <span role="img" aria-label={pct == null ? 'No budget row' : `${Math.round(pct)}% of ${usd(b!.limitMicro, 2)} committed`} className="block h-1.5 w-full bg-border"><span className={cn('block h-full', pct != null && pct >= 90 ? 'bg-danger' : pct != null && pct >= 70 ? 'bg-warn' : 'bg-accent')} style={{ width: `${pct ?? 0}%` }} /></span>
        </span>
        <span className="col-span-3 -mt-1 flex items-center gap-3 pl-14 font-mono text-[11px] text-muted md:hidden">
          <span>{m.successRate == null ? 'no data' : `${Math.round(m.successRate * 100)}% success`}</span><span>·</span><span>load {load}/{a.maxConcurrency}</span>{pct != null && <><span>·</span><span>budget {Math.round(pct)}%</span></>}
        </span>
      </button>
    </li>
  );
}

export function AgentsView() {
  const q = useApiQuery<{ items: AgentDto[] }>(qk.agents, '/agents', { includeArchived: true });
  const [tab, setTab] = React.useState('roster');
  const [status, setStatus] = React.useState<StatusFilter>('all');
  const [search, setSearch] = React.useState('');
  const [tags, setTags] = React.useState<string[]>([]);
  const [selectedId, setSelectedId] = React.useState<string | null>(null);
  const [drawer, setDrawer] = React.useState(false);
  const [form, setForm] = React.useState<{ open: boolean; agent: AgentDto | null }>({ open: false, agent: null });
  const wide = useMediaQuery('(min-width: 1280px)');
  const sp = useSearchParams();
  const agentParam = sp.get('agent');
  const newParam = sp.get('new');
  // command palette quick action links to /agents?new=1: open the composer once, then drop the param so a reload does not reopen it
  React.useEffect(() => { if (newParam === '1') { setForm({ open: true, agent: null }); window.history.replaceState(null, '', '/agents'); } }, [newParam]);
  React.useEffect(() => { if (agentParam) { setSelectedId(agentParam); setStatus('all'); if (!window.matchMedia('(min-width: 1280px)').matches) setDrawer(true); } }, [agentParam]);

  const all = q.data?.items ?? [];
  const counts = React.useMemo(() => ({ all: all.filter((a) => a.status !== 'archived').length, active: all.filter((a) => a.status === 'active').length, disabled: all.filter((a) => a.status === 'disabled').length, archived: all.filter((a) => a.status === 'archived').length }), [all]);
  const allTags = React.useMemo(() => { const c = new Map<string, number>(); all.forEach((a) => a.capabilityTags.forEach((t) => c.set(t, (c.get(t) ?? 0) + 1))); return [...c.entries()].sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0])); }, [all]);
  const rows = React.useMemo(() => {
    const s = search.trim().toLowerCase();
    return all.filter((a) => (status === 'all' ? a.status !== 'archived' : a.status === status)
      && (!tags.length || tags.every((t) => a.capabilityTags.includes(t)))
      && (!s || [a.name, a.role, a.description, ...a.capabilityTags, ...a.allowedTools].join(' ').toLowerCase().includes(s)));
  }, [all, status, search, tags]);
  const selected = all.find((a) => a.id === (selectedId ?? agentParam)) ?? (wide ? rows[0] : undefined) ?? null;

  const openAgent = (a: AgentDto) => { setSelectedId(a.id); if (!wide) setDrawer(true); };
  const edit = () => selected && setForm({ open: true, agent: selected });

  return (
    <div className="space-y-6">
      <SectionHeader kicker="Roster" title="Agents" lede="The workforce under governance. Every figure is computed from stored steps, budgets and events; where nothing has run, it says so."
        actions={<Button variant="primary" onClick={() => setForm({ open: true, agent: null })}><Plus aria-hidden size={15} />New agent</Button>} />
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList aria-label="Agents sections"><TabsTrigger value="roster">Roster{q.data ? <span className="ml-2 text-muted/70">{counts.all}</span> : null}</TabsTrigger><TabsTrigger value="templates">Team templates</TabsTrigger></TabsList>
        <TabsContent value="roster" className="pt-5">
          <div className="mb-4 flex flex-wrap items-center gap-3">
            <Segmented<StatusFilter> label="Filter by status" value={status} onChange={setStatus} options={[{ value: 'all', label: 'Live', count: counts.all }, { value: 'active', label: 'Active', count: counts.active }, { value: 'disabled', label: 'Disabled', count: counts.disabled }, { value: 'archived', label: 'Archived', count: counts.archived }]} />
            <div className="relative min-w-52 flex-1 sm:max-w-sm"><Search aria-hidden size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted" /><Input aria-label="Search agents" placeholder="Search name, role, tag, tool" value={search} onChange={(e) => setSearch(e.target.value)} className="pl-9" /></div>
          </div>
          {allTags.length > 0 && (
            <div className="mb-5 flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter by capability">
              <span className="mono-label mr-1">Capability</span>
              {allTags.slice(0, 14).map(([t, n]) => <Chip key={t} on={tags.includes(t)} onClick={() => setTags((x) => (x.includes(t) ? x.filter((y) => y !== t) : [...x, t]))}>{t}<span className="text-muted/70">{n}</span></Chip>)}
              {tags.length > 0 && <button type="button" onClick={() => setTags([])} className="ml-1 font-mono text-[11px] text-muted underline-offset-2 hover:text-text hover:underline">clear</button>}
            </div>
          )}
          {q.isPending ? <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_28rem]"><div className="space-y-2">{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-16" />)}</div><Skeleton className="hidden h-[34rem] xl:block" /></div>
            : q.isError ? <ErrorState error={q.error} onRetry={() => void q.refetch()} retrying={q.isFetching} />
            : all.length === 0 ? <EmptyState icon={<Bot size={18} />} title="No agents yet" description="Create an agent, or install a ready-made team from the Team templates tab." action={<div className="flex gap-2"><Button variant="primary" size="sm" onClick={() => setForm({ open: true, agent: null })}>New agent</Button><Button size="sm" onClick={() => setTab('templates')}>Browse templates</Button></div>} />
            : (
            <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_29rem] 2xl:grid-cols-[minmax(0,1fr)_32rem]">
              <div className="min-w-0 border border-border bg-surface/70">
                <div className="hidden grid-cols-[2.5rem_minmax(0,1.3fr)_5.5rem_5rem_7rem] gap-x-4 border-b border-border bg-bg/50 px-4 py-2 md:grid"><span /><span className="mono-label">Agent</span><span className="mono-label">Status</span><span className="mono-label text-right">Outcome</span><span className="mono-label">Spend</span></div>
                {rows.length === 0 ? <div className="p-6"><EmptyState compact title="No agents match" description="Loosen the search, status or capability filters." action={<Button size="sm" onClick={() => { setSearch(''); setTags([]); setStatus('all'); }}>Reset filters</Button>} /></div>
                  : <ul className="divide-y divide-border/70">{rows.map((a) => <RosterRow key={a.id} a={a} selected={selected?.id === a.id} onSelect={() => openAgent(a)} />)}</ul>}
                <p className="border-t border-border px-4 py-2 font-mono text-[11px] text-muted">{rows.length} of {all.length} agents{all[0] ? ` · last activity ${relativeTime(all.map((a) => a.metrics.lastActivityAt).filter(Boolean).sort().at(-1) ?? null)}` : ''}</p>
              </div>
              {wide && (
                <aside aria-label="Agent inspector" className="sticky top-4 max-h-[calc(100dvh-2rem)] overflow-y-auto border border-border-strong bg-surface">
                  {selected ? <AgentInspector key={selected.id} agent={selected} onEdit={edit} onChanged={(a) => setSelectedId(a.id)} onCloned={(a) => setSelectedId(a.id)} /> : <div className="p-6"><EmptyState compact title="Select an agent" description="Pick a row to inspect identity, permissions and recent activity." /></div>}
                </aside>
              )}
            </div>
          )}
        </TabsContent>
        <TabsContent value="templates" className="pt-5"><TemplatesPanel /></TabsContent>
      </Tabs>

      {!wide && selected && (
        <Drawer open={drawer} onOpenChange={setDrawer} kicker="Agent inspector" title={selected.name} description={selected.role}>
          <AgentInspector key={selected.id} agent={selected} onEdit={() => { setDrawer(false); edit(); }} onChanged={(a) => setSelectedId(a.id)} onCloned={(a) => setSelectedId(a.id)} />
        </Drawer>
      )}
      <AgentFormDialog open={form.open} onOpenChange={(o) => setForm((f) => ({ ...f, open: o }))} agent={form.agent} onSaved={(a) => { setSelectedId(a.id); }} />
    </div>
  );
}
