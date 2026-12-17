'use client';
import * as React from 'react';
import Link from 'next/link';
import { useQueryClient } from '@tanstack/react-query';
import { ExternalLink, Info, Pencil, Trash2 } from 'lucide-react';
import { Badge, Button, ConfirmDialog, ErrorState, Select, Skeleton, Tabs, TabsContent, TabsList, TabsTrigger, useToast } from '@/components/ui';
import { api, isApiError } from '@/lib/api';
import { useApiQuery } from '@/hooks/useApi';
import { qk } from '@/lib/query';
import { formatDateTime, relativeTime, shortId } from '@/lib/format';
import type { AgentDto, MemoryEntryDto, MemoryRevisionDto } from '@/lib/api-types';
import { AgentGlyph, Drawer, runHref } from '../kit';
import { UNTRUSTED_NOTE, VisibilityBadge } from './meta';
import { diffLines } from './diff';
import { DiffView } from './DiffView';

export function EntryDrawer({ entryId, onClose, onEdit, agents }: { entryId: string | null; onClose: () => void; onEdit: (e: MemoryEntryDto) => void; agents: AgentDto[] }) {
  const q = useApiQuery<MemoryEntryDto>(qk.memory, `/memory/${entryId}`, undefined, { enabled: !!entryId });
  return (
    <Drawer open={!!entryId} onOpenChange={(o) => { if (!o) onClose(); }} width="xl" kicker={q.data ? `Memory · v${q.data.version}` : 'Memory'} title={q.data?.title ?? (q.isError ? 'Entry unavailable' : 'Loading entry…')} description="Content, provenance and revision history">
      {entryId && (q.isPending ? <div className="space-y-3 p-5"><Skeleton className="h-6 w-1/3" /><Skeleton className="h-40" /></div>
        : q.isError ? <div className="p-5"><ErrorState error={q.error} title={q.error.status === 404 ? 'This entry no longer exists' : 'Could not load this entry'} onRetry={() => void q.refetch()} retrying={q.isFetching} /></div>
        : <Body key={q.data.id} e={q.data} onEdit={onEdit} onClose={onClose} agents={agents} />)}
    </Drawer>
  );
}

function Body({ e, onEdit, onClose, agents }: { e: MemoryEntryDto; onEdit: (e: MemoryEntryDto) => void; onClose: () => void; agents: AgentDto[] }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const revs = useApiQuery<{ items: MemoryRevisionDto[] }>(qk.memory, `/memory/${e.id}/revisions`);
  const [confirm, setConfirm] = React.useState(false);
  const author = agents.find((a) => a.id === e.authorAgentId);
  const list = React.useMemo(() => [...(revs.data?.items ?? [])].sort((a, b) => b.version - a.version), [revs.data]);
  const [from, setFrom] = React.useState<string>('');
  const [to, setTo] = React.useState<string>('');
  React.useEffect(() => { if (list.length >= 2) { setTo(String(list[0]!.version)); setFrom(String(list[1]!.version)); } else if (list.length === 1) { setTo(String(list[0]!.version)); setFrom(String(list[0]!.version)); } }, [list]);
  const A = list.find((r) => String(r.version) === from), B = list.find((r) => String(r.version) === to);
  const del = async () => {
    try { await api(`/memory/${e.id}`, { method: 'DELETE' }); void qc.invalidateQueries({ queryKey: qk.memory }); toast({ tone: 'ok', title: 'Entry deleted', description: 'Revisions are kept for audit.' }); onClose(); }
    catch (err) { toast({ tone: 'danger', title: 'Could not delete', description: isApiError(err) ? err.message : 'Unexpected error' }); throw err; }
  };
  const opts = list.map((r) => ({ value: String(r.version), label: `v${r.version} · ${relativeTime(r.createdAt)}` }));
  return (
    <div className="space-y-6 p-5">
      <div className="flex flex-wrap items-center gap-2"><VisibilityBadge v={e.visibility} size="md" />{e.tags.map((t) => <Badge key={t} size="sm">{t}</Badge>)}</div>
      <div className="flex flex-wrap gap-2"><Button size="sm" variant="secondary" onClick={() => onEdit(e)}><Pencil aria-hidden size={13} />Edit</Button><Button size="sm" variant="danger" onClick={() => setConfirm(true)}><Trash2 aria-hidden size={13} />Delete</Button></div>
      <p className="flex items-start gap-2 border border-accent-2/30 bg-accent-2/[0.05] px-3 py-2 text-xs leading-relaxed text-muted"><Info aria-hidden size={14} className="mt-px shrink-0 text-accent-2" />{UNTRUSTED_NOTE}</p>

      <section aria-labelledby="mem-prov"><h3 id="mem-prov" className="mono-label mb-3">Provenance</h3>
        <dl className="grid gap-x-6 gap-y-4 border-y border-border py-4 sm:grid-cols-2">
          <div><dt className="mono-label mb-1">Author</dt><dd className="flex items-center gap-2 text-sm">{author ? <><AgentGlyph shape={author.shape} accent={author.accent} size={16} /><Link href={`/agents?agent=${author.id}`} className="hover:text-accent">{author.name}</Link></> : <span>{e.authorAgentId ? `agent ${shortId(e.authorAgentId)}` : e.authorLabel}</span>}</dd></div>
          <div><dt className="mono-label mb-1">Source</dt><dd className="break-words text-sm text-text/90">{e.source || '—'}</dd></div>
          <div><dt className="mono-label mb-1">Task</dt><dd className="text-sm">{e.taskId ? <Link href={`/tasks?task=${e.taskId}`} className="inline-flex items-center gap-1 text-accent-2 hover:underline">{shortId(e.taskId)}<ExternalLink aria-hidden size={11} /></Link> : <span className="text-muted">none</span>}</dd></div>
          <div><dt className="mono-label mb-1">Run</dt><dd className="text-sm">{e.runId ? <Link href={runHref(e.runId)} className="inline-flex items-center gap-1 text-accent-2 hover:underline">{shortId(e.runId)}<ExternalLink aria-hidden size={11} /></Link> : <span className="text-muted">none</span>}</dd></div>
          <div><dt className="mono-label mb-1">Created</dt><dd className="font-mono text-xs">{formatDateTime(e.createdAt)}</dd></div>
          <div><dt className="mono-label mb-1">Updated</dt><dd className="font-mono text-xs">{formatDateTime(e.updatedAt)} · v{e.version}</dd></div>
          <div className="sm:col-span-2"><dt className="mono-label mb-1">Content hash (sha-256)</dt><dd className="break-all font-mono text-[11px] text-muted">{e.contentHash}</dd></div>
          {e.visibility === 'restricted' && <div className="sm:col-span-2"><dt className="mono-label mb-1">Allowed agents</dt><dd className="flex flex-wrap gap-1.5">{e.allowedAgentIds.length ? e.allowedAgentIds.map((id) => <Badge key={id} size="sm">{agents.find((a) => a.id === id)?.name ?? shortId(id)}</Badge>) : <span className="text-sm text-muted">none</span>}</dd></div>}
        </dl>
      </section>

      <Tabs defaultValue="content">
        <TabsList aria-label="Entry sections"><TabsTrigger value="content">Content</TabsTrigger><TabsTrigger value="revisions">Revisions{revs.data ? <span className="ml-2 text-muted/70">{list.length}</span> : null}</TabsTrigger></TabsList>
        <TabsContent value="content"><div className="whitespace-pre-wrap break-words border border-border bg-bg/50 p-4 text-sm leading-relaxed text-text/90">{e.content}</div></TabsContent>
        <TabsContent value="revisions" className="space-y-4">
          {revs.isPending ? <Skeleton className="h-32" /> : revs.isError ? <ErrorState compact error={revs.error} onRetry={() => void revs.refetch()} /> : (
            <>
              <ol className="divide-y divide-border border border-border">{list.map((r) => (
                <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm"><span className="flex items-center gap-2"><span className="font-mono text-xs text-accent">v{r.version}</span><span className="text-text/90">{r.title}</span></span><span className="font-mono text-[11px] text-muted">{r.editedByLabel} · {relativeTime(r.createdAt)}</span></li>
              ))}</ol>
              {list.length < 2 ? <p className="text-sm text-muted">Only one version exists, so there is nothing to compare yet. Edit the entry to create a second revision.</p> : (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-end gap-3"><div className="w-48"><label className="mono-label mb-1.5 block" htmlFor="df-from">From</label><Select id="df-from" value={from} onValueChange={setFrom} options={opts} /></div><div className="w-48"><label className="mono-label mb-1.5 block" htmlFor="df-to">To</label><Select id="df-to" value={to} onValueChange={setTo} options={opts} /></div></div>
                  {A && B && (A.title !== B.title && <p className="font-mono text-xs text-muted">Title: “{A.title}” → “{B.title}”</p>)}
                  {A && B && <DiffView lines={diffLines(A.content, B.content)} />}
                </div>
              )}
            </>
          )}
        </TabsContent>
      </Tabs>
      <ConfirmDialog open={confirm} onOpenChange={setConfirm} destructive title="Delete this entry?" confirmLabel="Delete entry" description={<>“{e.title}” will no longer appear in search or the map. Its revisions are kept for audit. Agents that cite it are not notified.</>} onConfirm={del} />
    </div>
  );
}
