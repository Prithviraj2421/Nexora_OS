'use client';
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { ArrowRight, FileText, Pause, Play } from 'lucide-react';
import type { ExecutionEvent, ReplayState } from '@nexora/contracts';
import { apiGet } from '@/lib/api';
import { Badge, DataTable, EmptyState, ErrorState, SkeletonRows, StatusPill, Tabs, TabsContent, TabsList, TabsTrigger, type Column } from '@/components/ui';
import { EventStream } from '@/components/replay/EventStream';
import { CATEGORIES, CATEGORY_META, metaFor, type EventCategory } from '@/components/replay/eventMeta';
import { formatDateTime, formatDuration, formatNumber, relativeTime, usd, humanize } from '@/lib/format';
import { cn } from '@/lib/cn';
import type { AgentDto, ArtifactDto, ArtifactSummaryDto, HandoffDto, RunDetailDto, RunStepDto, ToolCallDto } from '@/lib/api-types';
import { JsonBlock } from '../ops/JsonBlock';
import { Markdown } from '../ops/Markdown';
import { ModeBadge } from '../ops/badges';
import { useNow } from '../ops/hooks';

/* ------------------------------------------------------------------ timeline */
function Timeline({ events, agentNames, onPickStep, replay }: { events: ExecutionEvent[]; agentNames: Record<string, string>; onPickStep: (nodeId: string) => void; replay: ReplayState }) {
  const [cats, setCats] = useState<Set<EventCategory>>(new Set());
  const [holdSeq, setHoldSeq] = useState<number | null>(null);
  const follow = holdSeq === null;
  const [sel, setSel] = useState<ExecutionEvent | null>(null);
  const shown = useMemo(() => (cats.size ? events.filter((e) => cats.has(metaFor(e.type).category)) : events), [events, cats]);
  const frozen = useMemo(() => (holdSeq === null ? shown : shown.filter((e) => e.seq <= holdSeq)), [holdSeq, shown]);
  const present = useMemo(() => { const s = new Set<EventCategory>(); for (const e of events) s.add(metaFor(e.type).category); return CATEGORIES.filter((c) => s.has(c)); }, [events]);
  const toggle = (c: EventCategory) => setCats((p) => { const n = new Set(p); if (n.has(c)) n.delete(c); else n.add(c); return n; });
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter events by category">
        {present.map((c) => <button key={c} type="button" aria-pressed={cats.has(c)} onClick={() => toggle(c)} className={cn('inline-flex items-center gap-1.5 border px-2 py-1 font-mono text-[11px]', cats.has(c) ? 'border-accent/60 bg-accent/10 text-accent' : 'border-border text-muted hover:text-text')}><span aria-hidden className="size-1.5" style={{ background: CATEGORY_META[c].color }} />{CATEGORY_META[c].label}</button>)}
        {cats.size > 0 && <button type="button" onClick={() => setCats(new Set())} className="px-2 font-mono text-[11px] text-accent hover:underline">Clear filter</button>}
        <button type="button" onClick={() => setHoldSeq(holdSeq === null ? (events[events.length - 1]?.seq ?? 0) : null)} aria-pressed={follow} className="ml-auto inline-flex items-center gap-1.5 border border-border px-2 py-1 font-mono text-[11px] text-muted hover:text-text">{follow ? <Pause aria-hidden size={11} /> : <Play aria-hidden size={11} />}{follow ? 'Following live' : `Paused · ${events.length - frozen.length} new`}</button>
      </div>
      <div className="max-h-[26rem] overflow-y-auto border border-border bg-bg/40">
        <EventStream events={frozen} limit={500} agentNames={agentNames} showSimulatedTag selectedEventId={sel?.id} emptyLabel={events.length ? 'No events match this filter.' : 'No events recorded for this run yet.'}
          onSelectEvent={(e) => { setSel(e); const st = e.stepId ? replay.steps[e.stepId] : undefined; if (st) onPickStep(st.nodeId); }} />
      </div>
      {sel && (
        <div className="space-y-2 border border-border bg-surface/60 p-3">
          <p className="flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-[11px] text-muted"><span style={{ color: metaFor(sel.type).color }}>{sel.type}</span><span>seq {sel.seq}</span><span>global {sel.globalSeq}</span><time dateTime={sel.ts}>{formatDateTime(sel.ts)}</time>{sel.simulated && <span className="text-warn">SIMULATED</span>}</p>
          <JsonBlock value={sel.payload} className="max-h-48" />
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ steps */
function Steps({ detail, agents, selected, onSelect }: { detail: RunDetailDto; agents: AgentDto[]; selected: string | null; onSelect: (nodeId: string) => void }) {
  const byId = new Map(agents.map((a) => [a.id, a]));
  const now = useNow(5000);
  const cols: Column<RunStepDto>[] = [
    { key: 'label', header: 'Step', cell: (s) => <div className="min-w-0"><span className={cn('block max-w-[14rem] truncate font-medium', selected === s.nodeId && 'text-accent')}>{s.label}</span><span className="font-mono text-[11px] text-muted">{humanize(s.nodeType)}{s.attempt > 1 ? ` · attempt ${s.attempt}` : ''}</span></div> },
    { key: 'agent', header: 'Agent', hideBelow: 'md', cell: (s) => <span className="text-muted">{s.agentId ? byId.get(s.agentId)?.name ?? '—' : '—'}</span> },
    { key: 'status', header: 'Status', cell: (s) => <StatusPill domain="step" status={s.status} size="sm" /> },
    { key: 'tokens', header: 'Tokens', align: 'right', hideBelow: 'lg', cell: (s) => <span className="whitespace-nowrap font-mono text-xs">{s.inputTokens || s.outputTokens ? `${formatNumber(s.inputTokens)} / ${formatNumber(s.outputTokens)}` : '—'}</span> },
    { key: 'cost', header: 'Cost', align: 'right', cell: (s) => <span className="font-mono text-xs">{s.costMicro ? usd(s.costMicro) : '—'}</span> },
    { key: 'dur', header: 'Time', align: 'right', hideBelow: 'md', cell: (s) => <span className="font-mono text-xs text-muted">{s.startedAt ? formatDuration((s.finishedAt ? new Date(s.finishedAt).getTime() : now) - new Date(s.startedAt).getTime()) : '—'}</span> },
  ];
  const order = detail.graph.nodes.map((n) => n.id);
  const rows = [...detail.steps].sort((a, b) => order.indexOf(a.nodeId) - order.indexOf(b.nodeId) || a.iteration - b.iteration);
  return <DataTable columns={cols} rows={rows} getRowId={(s) => s.id} caption="Run steps" onRowClick={(s) => onSelect(s.nodeId)} />;
}

/* ------------------------------------------------------------------ tool calls */
function ToolCalls({ calls }: { calls: ToolCallDto[] }) {
  if (!calls.length) return <EmptyState compact title="No tool calls" description="Agents in this run have not called any tools yet." />;
  return (
    <ul className="divide-y divide-border/60 border border-border">
      {calls.map((c) => (
        <li key={c.id}>
          <details className="group">
            <summary className="flex cursor-pointer flex-wrap items-center gap-x-4 gap-y-1 px-3 py-2.5 text-xs hover:bg-white/[0.02]">
              <span className="font-mono text-[13px] text-text">{c.toolName}</span>
              <Badge size="sm" tone={c.status === 'completed' ? 'ok' : c.status === 'denied' || c.status === 'failed' || c.status === 'rejected' ? 'danger' : 'warn'}>{c.status.replace(/_/g, ' ')}</Badge>
              {c.decision && <span className="text-muted">policy: {c.decision}</span>}
              <span className="ml-auto font-mono text-muted">{c.costMicro ? usd(c.costMicro) : ''}{c.durationMs != null ? ` · ${formatDuration(c.durationMs)}` : ''}</span>
            </summary>
            <div className="space-y-3 border-t border-border/60 bg-bg/40 p-3">
              {c.decisionReasons.length > 0 && <ul className="list-disc pl-5 text-xs text-muted">{c.decisionReasons.map((r, i) => <li key={i}>{r}</li>)}</ul>}
              {c.approvalId && <Link href={`/approvals/${c.approvalId}`} className="text-xs text-accent hover:underline">Open the approval for this call</Link>}
              {c.error && <p role="alert" className="text-xs text-danger">{c.error}</p>}
              <div className="grid gap-3 md:grid-cols-2"><div><p className="mono-label mb-1.5">Input</p><JsonBlock value={c.input} /></div><div><p className="mono-label mb-1.5">Output</p><JsonBlock value={c.output ?? null} /></div></div>
              <p className="font-mono text-[10px] text-muted">action hash {c.actionHash}</p>
            </div>
          </details>
        </li>
      ))}
    </ul>
  );
}

/* ------------------------------------------------------------------ artifacts */
function ArtifactView({ a }: { a: ArtifactSummaryDto }) {
  const q = useQuery<ArtifactDto>({ queryKey: ['artifact', a.id], queryFn: ({ signal }) => apiGet(`/artifacts/${a.id}`, undefined, signal), staleTime: 5 * 60_000 });
  if (q.isPending) return <SkeletonRows rows={3} />;
  if (q.isError) return <ErrorState compact error={q.error} onRetry={() => void q.refetch()} title="Could not load the artifact" />;
  const c = q.data;
  const isJson = c.mimeType.includes('json');
  return (
    <div className="space-y-3">
      {Object.keys(c.metadata).length > 0 && <dl className="flex flex-wrap gap-x-6 gap-y-1 font-mono text-[11px] text-muted">{Object.entries(c.metadata).slice(0, 8).map(([k, v]) => <div key={k}><dt className="inline">{k}: </dt><dd className="inline text-text/80">{typeof v === 'string' ? v.slice(0, 80) : JSON.stringify(v).slice(0, 80)}</dd></div>)}</dl>}
      <div className="max-h-[28rem] overflow-y-auto border border-border bg-bg/50 p-4">{isJson ? <JsonBlock value={(() => { try { return JSON.parse(c.content); } catch { return c.content; } })()} className="max-h-none border-0 p-0" /> : <Markdown source={c.content} />}</div>
    </div>
  );
}
function Artifacts({ items }: { items: ArtifactSummaryDto[] }) {
  const [open, setOpen] = useState<string | null>(null);
  if (!items.length) return <EmptyState compact icon={<FileText size={18} />} title="No artifacts yet" description="Reports, drafts, outbox messages and exports produced by this run appear here as they are created." />;
  return (
    <ul className="divide-y divide-border/60 border border-border">
      {items.map((a) => (
        <li key={a.id}>
          <button type="button" aria-expanded={open === a.id} onClick={() => setOpen(open === a.id ? null : a.id)} className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2.5 text-left hover:bg-white/[0.02]">
            <FileText aria-hidden size={14} className="shrink-0 text-accent" />
            <span className="min-w-0 flex-1 truncate text-sm font-medium">{a.title}</span>
            <Badge size="sm" tone={a.kind.includes('published') ? 'ok' : 'info'}>{humanize(a.kind)}</Badge>
            <ModeBadge simulated={a.simulated} size="sm" />
            <span className="font-mono text-[11px] text-muted">{formatNumber(a.contentLength)} chars · {relativeTime(a.createdAt)}</span>
          </button>
          {open === a.id && <div className="border-t border-border/60 bg-surface/40 p-3"><ArtifactView a={a} /></div>}
        </li>
      ))}
    </ul>
  );
}

/* ------------------------------------------------------------------ handoffs */
function Handoffs({ handoffs, steps, agents }: { handoffs: HandoffDto[]; steps: RunStepDto[]; agents: AgentDto[] }) {
  const name = (id: string | null) => (id ? agents.find((a) => a.id === id)?.name ?? id.slice(0, 8) : 'core');
  const label = (sid: string) => steps.find((s) => s.id === sid)?.label ?? sid.slice(0, 8);
  if (!handoffs.length) return <EmptyState compact title="No handoffs" description="Work passes between agents as steps complete. Each handoff is listed here with the step it carried." />;
  return (
    <ol className="space-y-2">
      {handoffs.map((h) => (
        <li key={h.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 border border-border bg-surface/50 px-3 py-2 text-xs">
          <span className="font-medium">{name(h.fromAgentId)}</span><ArrowRight aria-hidden size={13} className="text-accent" /><span className="font-medium">{name(h.toAgentId)}</span>
          <span className="min-w-0 truncate text-muted">{label(h.fromStepId)} to {label(h.toStepId)}</span>
          <Badge size="sm" tone={h.status === 'accepted' ? 'ok' : 'muted'} className="ml-auto">{h.status}</Badge>
        </li>
      ))}
    </ol>
  );
}

export function RunTabs({ detail, events, replay, agents, selectedNode, onSelectNode }: { detail: RunDetailDto; events: ExecutionEvent[]; replay: ReplayState; agents: AgentDto[]; selectedNode: string | null; onSelectNode: (id: string | null) => void }) {
  const names = useMemo(() => Object.fromEntries(agents.map((a) => [a.id, a.name])), [agents]);
  const [tab, setTab] = useState('timeline');
  return (
    <Tabs value={tab} onValueChange={setTab}>
      <TabsList aria-label="Run detail sections">
        <TabsTrigger value="timeline">Timeline · {events.length}</TabsTrigger>
        <TabsTrigger value="steps">Steps · {detail.steps.length}</TabsTrigger>
        <TabsTrigger value="tools">Tool calls · {detail.toolCalls.length}</TabsTrigger>
        <TabsTrigger value="artifacts">Artifacts · {detail.artifacts.length}</TabsTrigger>
        <TabsTrigger value="handoffs">Handoffs · {detail.handoffs.length}</TabsTrigger>
      </TabsList>
      <TabsContent value="timeline"><Timeline events={events} agentNames={names} replay={replay} onPickStep={onSelectNode} /></TabsContent>
      <TabsContent value="steps"><Steps detail={detail} agents={agents} selected={selectedNode} onSelect={onSelectNode} /></TabsContent>
      <TabsContent value="tools"><ToolCalls calls={detail.toolCalls} /></TabsContent>
      <TabsContent value="artifacts"><Artifacts items={detail.artifacts} /></TabsContent>
      <TabsContent value="handoffs"><Handoffs handoffs={detail.handoffs} steps={detail.steps} agents={agents} /></TabsContent>
    </Tabs>
  );
}
