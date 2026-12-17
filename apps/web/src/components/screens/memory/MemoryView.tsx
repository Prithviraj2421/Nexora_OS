'use client';
import * as React from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { Brain, List, Network, Plus, Search } from 'lucide-react';
import { Badge, Button, EmptyState, ErrorState, Input, PanelFrame, SectionHeader, Select, Skeleton } from '@/components/ui';
import { apiGet } from '@/lib/api';
import { useApiQuery } from '@/hooks/useApi';
import { qk } from '@/lib/query';
import { relativeTime } from '@/lib/format';
import type { AgentDto, MemoryEntryDto, MemoryGraphDto, MemoryListItemDto, MemoryVisibility } from '@/lib/api-types';
import { useRouter } from 'next/navigation';
import { Chip, Segmented, useDebounced, useMediaQuery } from '../kit';
import { KnowledgeMap, MapLegend, type GraphTarget } from './KnowledgeMap';
import { MapList } from './MapList';
import { EntryDrawer } from './EntryDrawer';
import { EntryFormDialog } from './EntryForm';
import { VISIBILITY, VisibilityBadge } from './meta';
import { parseSnippet } from './diff';

const ANY = '__any';
type Page = { items: MemoryListItemDto[]; nextCursor: string | null; total?: number };

function Snippet({ m }: { m: MemoryListItemDto }) {
  const parts = m.snippet ? parseSnippet(m.snippet) : [{ text: m.excerpt, mark: false }];
  return <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-muted">{parts.map((p, i) => p.mark ? <mark key={i} className="bg-accent/20 px-0.5 text-accent">{p.text}</mark> : <React.Fragment key={i}>{p.text}</React.Fragment>)}</p>;
}

export function MemoryView() {
  const router = useRouter();
  const wide = useMediaQuery('(min-width: 768px)');
  const [mapView, setMapView] = React.useState<'map' | 'list' | null>(null);
  const eff = mapView ?? (wide ? 'map' : 'list');
  const [search, setSearch] = React.useState('');
  const dq = useDebounced(search);
  const [tags, setTags] = React.useState<string[]>([]);
  const [vis, setVis] = React.useState('');
  const [author, setAuthor] = React.useState('');
  const [openId, setOpenId] = React.useState<string | null>(null);
  const [form, setForm] = React.useState<{ open: boolean; entry: MemoryEntryDto | null }>({ open: false, entry: null });

  const agents = useApiQuery<{ items: AgentDto[] }>(qk.agents, '/agents', { includeArchived: true });
  const graph = useApiQuery<MemoryGraphDto>(qk.memory, '/memory/graph');
  const filtersKey = [dq.trim(), tags.join(','), vis, author];
  const list = useInfiniteQuery<Page>({
    queryKey: [...qk.memory, 'list', ...filtersKey],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) => apiGet<Page>('/memory', { q: dq.trim(), tags: tags.join(','), visibility: vis, authorAgentId: author, limit: 12, cursor: pageParam as string | undefined }, signal),
    getNextPageParam: (l) => l.nextCursor ?? undefined,
  });
  const rows = list.data?.pages.flatMap((p) => p.items) ?? [];
  const total = list.data?.pages[0]?.total;

  const allTags = React.useMemo(() => { const c = new Map<string, number>(); (graph.data?.nodes ?? []).filter((n) => n.kind === 'memory').forEach((n) => new Set((n.meta?.tags as string[] | undefined) ?? []).forEach((t) => c.set(t, (c.get(t) ?? 0) + 1))); return [...c.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 16); }, [graph.data]);
  const authors = (agents.data?.items ?? []).filter((a) => a.status !== 'archived');
  const filtered = !!(dq.trim() || tags.length || vis || author);
  const reset = () => { setSearch(''); setTags([]); setVis(''); setAuthor(''); };

  const onGraphOpen = (t: GraphTarget) => {
    if (t.kind === 'memory') setOpenId(t.id);
    else if (t.kind === 'agent') router.push(`/agents?agent=${t.id}`);
    else if (t.kind === 'task') router.push(`/tasks?task=${t.id}`);
    else router.push(`/runs?run=${t.id}`);
  };
  const counts = graph.data ? { agents: graph.data.nodes.filter((n) => n.kind === 'agent').length, docs: graph.data.nodes.filter((n) => n.kind === 'memory').length, links: graph.data.edges.length } : null;

  return (
    <div className="space-y-7">
      <SectionHeader kicker="Knowledge" title="Memory" lede="Shared, versioned knowledge with visibility rules. The map shows who wrote what, who read it, and which work it came from."
        actions={<Button variant="primary" onClick={() => setForm({ open: true, entry: null })}><Plus aria-hidden size={15} />New entry</Button>} />

      <PanelFrame label="Knowledge map" bodyClassName="p-0" meta={counts ? <span className="hidden font-mono sm:inline">{counts.docs} documents · {counts.agents} agents · {counts.links} links</span> : null}
        actions={<Segmented<'map' | 'list'> size="sm" label="Map presentation" value={eff} onChange={setMapView} options={[{ value: 'map', label: <><Network aria-hidden size={12} />Map</> }, { value: 'list', label: <><List aria-hidden size={12} />List</> }]} />}>
        {graph.isPending ? <Skeleton className="m-4 h-[26rem]" /> : graph.isError ? <div className="p-4"><ErrorState error={graph.error} onRetry={() => void graph.refetch()} retrying={graph.isFetching} /></div>
          : graph.data.nodes.filter((n) => n.kind === 'memory').length === 0 ? <div className="p-6"><EmptyState icon={<Brain size={18} />} title="Nothing to map yet" description="Once entries are written, they appear here connected to their authors, readers, tasks and runs." action={<Button size="sm" variant="primary" onClick={() => setForm({ open: true, entry: null })}>Write the first entry</Button>} /></div>
          : eff === 'map' ? (
            <>
              <KnowledgeMap graph={graph.data} agents={agents.data?.items ?? []} onOpen={onGraphOpen} height={wide ? 540 : 420} />
              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border px-4 py-2.5"><MapLegend /><p className="font-mono text-[10px] text-muted">Hover to trace links. Click a node to open it. Drag to pan, buttons to zoom.</p></div>
            </>
          ) : <div className="max-h-[34rem] overflow-y-auto"><MapList graph={graph.data} agents={agents.data?.items ?? []} onOpen={onGraphOpen} /></div>}
      </PanelFrame>

      <section aria-labelledby="mem-search-h" className="space-y-4">
        <div className="flex flex-wrap items-end justify-between gap-3"><h2 id="mem-search-h" className="font-display text-xl font-semibold tracking-tight">Entries</h2><span className="font-mono text-xs text-muted" aria-live="polite">{list.isSuccess ? `${total ?? rows.length} ${filtered ? 'matching' : 'total'}` : ''}</span></div>
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative min-w-56 flex-1 sm:max-w-md"><Search aria-hidden size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted" /><Input aria-label="Full-text search" placeholder="Search content and titles" value={search} onChange={(e) => setSearch(e.target.value)} className="pl-9" /></div>
          <div className="w-full sm:w-44"><Select aria-label="Filter by visibility" value={vis || ANY} onValueChange={(v) => setVis(v === ANY ? '' : v)} options={[{ value: ANY, label: 'Any visibility' }, ...(Object.keys(VISIBILITY) as MemoryVisibility[]).map((k) => ({ value: k, label: VISIBILITY[k].label }))]} /></div>
          <div className="w-full sm:w-44"><Select aria-label="Filter by author" value={author || ANY} onValueChange={(v) => setAuthor(v === ANY ? '' : v)} options={[{ value: ANY, label: 'Any author' }, ...authors.map((a) => ({ value: a.id, label: a.name }))]} /></div>
          {filtered && <button type="button" onClick={reset} className="font-mono text-[11px] text-muted underline-offset-2 hover:text-text hover:underline">clear filters</button>}
        </div>
        {allTags.length > 0 && <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter by tag"><span className="mono-label mr-1">Tags</span>{allTags.map(([t, n]) => <Chip key={t} on={tags.includes(t)} onClick={() => setTags((x) => (x.includes(t) ? x.filter((y) => y !== t) : [...x, t]))}>{t}<span className="text-muted/70">{n}</span></Chip>)}</div>}

        {list.isPending ? <div className="space-y-2">{Array.from({ length: 5 }, (_, i) => <Skeleton key={i} className="h-16" />)}</div>
          : list.isError ? <ErrorState error={list.error} onRetry={() => void list.refetch()} retrying={list.isFetching} />
          : rows.length === 0 ? <EmptyState icon={<Brain size={18} />} title={filtered ? 'No entries match' : 'Memory is empty'} description={filtered ? 'Try fewer tags, another visibility, or different words. Search is full-text and matches stems.' : 'Agents and operators have not written anything yet.'} action={filtered ? <Button size="sm" onClick={reset}>Reset filters</Button> : <Button size="sm" variant="primary" onClick={() => setForm({ open: true, entry: null })}>New entry</Button>} />
          : (
            <>
              <ul className="divide-y divide-border border border-border bg-surface/70">
                {rows.map((m) => (
                  <li key={m.id}>
                    <button type="button" onClick={() => setOpenId(m.id)} className="grid w-full gap-x-4 px-4 py-3 text-left transition-colors hover:bg-white/[0.03] md:grid-cols-[minmax(0,1fr)_14rem]">
                      <span className="min-w-0"><span className="block truncate text-[14px] font-medium text-text">{m.title}</span><Snippet m={m} /></span>
                      <span className="mt-2 flex flex-wrap items-start gap-1.5 md:mt-0 md:justify-end"><VisibilityBadge v={m.visibility} /><Badge size="sm">v{m.version}</Badge><span className="w-full font-mono text-[11px] text-muted md:text-right">{m.authorAgentId ? (authors.find((a) => a.id === m.authorAgentId)?.name ?? 'agent') : m.authorLabel} · {relativeTime(m.updatedAt)}</span></span>
                    </button>
                  </li>
                ))}
              </ul>
              {list.hasNextPage && <div className="flex justify-center"><Button variant="secondary" loading={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>Load more</Button></div>}
            </>
          )}
      </section>

      <EntryDrawer entryId={openId} onClose={() => setOpenId(null)} onEdit={(e) => setForm({ open: true, entry: e })} agents={agents.data?.items ?? []} />
      <EntryFormDialog open={form.open} onOpenChange={(o) => setForm((f) => ({ ...f, open: o }))} entry={form.entry} onSaved={(e) => setOpenId(e.id)} />
    </div>
  );
}
