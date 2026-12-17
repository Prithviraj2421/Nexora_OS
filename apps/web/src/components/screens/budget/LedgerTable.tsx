'use client';
import { useState } from 'react';
import Link from 'next/link';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useApiQuery } from '@/hooks/useApi';
import { Badge, Button, DataTable, EmptyState, ErrorState, PanelFrame, Select, SkeletonRows, type Column } from '@/components/ui';
import { qk } from '@/lib/query';
import { formatClock, formatNumber, shortId, usd } from '@/lib/format';
import type { AgentDto, BudgetsResponse, LedgerEntryDto, Page } from '@/lib/api-types';

const signed = (n: number) => (n === 0 ? '—' : `${n > 0 ? '+' : '−'}${usd(Math.abs(n), 6)}`);
const PAGE = 25;

export function LedgerTable({ data, agents }: { data: BudgetsResponse; agents: AgentDto[] }) {
  const [kind, setKind] = useState('all');
  const [mode, setMode] = useState('all');
  const [agent, setAgent] = useState('all');
  const [run, setRun] = useState('all');
  const [cursors, setCursors] = useState<Array<string | undefined>>([undefined]);
  const page = cursors.length - 1;
  const reset = (fn: (v: string) => void) => (v: string) => { fn(v); setCursors([undefined]); };
  const q = useApiQuery<Page<LedgerEntryDto>>(qk.budgets, '/budgets/ledger', {
    kind: kind === 'all' ? undefined : kind, simulated: mode === 'all' ? undefined : mode === 'sim', agentId: agent === 'all' ? undefined : agent, runId: run === 'all' ? undefined : run, limit: PAGE, cursor: cursors[page],
  }, { placeholderData: (p) => p });
  const names = new Map(agents.map((a) => [a.id, a.name]));
  const cols: Column<LedgerEntryDto>[] = [
    { key: 'when', header: 'Time', cell: (e) => <time dateTime={e.createdAt} className="whitespace-nowrap font-mono text-xs text-muted" title={new Date(e.createdAt).toLocaleString('en-GB')}>{formatClock(e.createdAt)}</time> },
    { key: 'kind', header: 'Kind', cell: (e) => <Badge size="sm" tone={e.kind === 'settle' ? 'ok' : e.kind === 'reserve' ? 'info' : e.kind === 'limit_change' ? 'warn' : 'muted'}>{e.kind.replace('_', ' ')}</Badge> },
    { key: 'agent', header: 'Agent', hideBelow: 'md', cell: (e) => <span className="text-muted">{e.agentId ? names.get(e.agentId) ?? shortId(e.agentId) : '—'}</span> },
    { key: 'res', header: 'Reserved Δ', align: 'right', cell: (e) => <span className="whitespace-nowrap font-mono text-xs">{signed(e.deltaReservedMicro)}</span> },
    { key: 'set', header: 'Settled Δ', align: 'right', cell: (e) => <span className="whitespace-nowrap font-mono text-xs">{signed(e.deltaSettledMicro)}</span> },
    { key: 'lim', header: 'Limit Δ', align: 'right', hideBelow: 'lg', cell: (e) => <span className="whitespace-nowrap font-mono text-xs">{signed(e.deltaLimitMicro)}</span> },
    { key: 'tok', header: 'Tokens', align: 'right', hideBelow: 'lg', cell: (e) => <span className="whitespace-nowrap font-mono text-xs text-muted">{e.inputTokens || e.outputTokens ? `${formatNumber(e.inputTokens)} / ${formatNumber(e.outputTokens)}` : '—'}</span> },
    { key: 'mode', header: 'Mode', cell: (e) => (e.simulated ? <Badge size="sm" tone="warn">Simulated</Badge> : <Badge size="sm" tone="accent">{e.providerReported ? 'Live · provider' : 'Live · est.'}</Badge>) },
    { key: 'run', header: 'Run', hideBelow: 'lg', cell: (e) => (e.runId ? <Link href={`/runs/${e.runId}`} className="font-mono text-xs text-accent hover:underline">{shortId(e.runId)}</Link> : <span className="text-muted">—</span>) },
    { key: 'memo', header: 'Memo', hideBelow: 'lg', cell: (e) => <span className="block max-w-[20rem] truncate text-xs text-muted" title={e.memo}>{e.memo}</span> },
  ];
  const items = q.data?.items ?? [];
  return (
    <PanelFrame label="Ledger" id="ledger" meta={<span className="font-mono text-[11px]">append-only · integer µUSD</span>} bodyClassName="space-y-4">
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
        <Select aria-label="Filter ledger by kind" value={kind} onValueChange={reset(setKind)} options={[{ value: 'all', label: 'Any kind' }, ...['reserve', 'settle', 'release', 'limit_change', 'adjustment'].map((k) => ({ value: k, label: k.replace('_', ' ') }))]} />
        <Select aria-label="Filter ledger by mode" value={mode} onValueChange={reset(setMode)} options={[{ value: 'all', label: 'Simulated and live' }, { value: 'sim', label: 'Simulated only' }, { value: 'live', label: 'Live only' }]} />
        <Select aria-label="Filter ledger by agent" value={agent} onValueChange={reset(setAgent)} options={[{ value: 'all', label: 'Any agent' }, ...agents.map((a) => ({ value: a.id, label: a.name }))]} />
        <Select aria-label="Filter ledger by run" value={run} onValueChange={reset(setRun)} options={[{ value: 'all', label: 'Any run' }, ...data.byRun.map((r) => ({ value: r.runId, label: r.runName }))]} />
      </div>
      {q.isPending ? <SkeletonRows rows={6} /> : q.isError ? <ErrorState compact error={q.error} onRetry={() => void q.refetch()} retrying={q.isFetching} /> : items.length === 0 ? (
        <EmptyState compact title="No ledger entries match" description="Clear a filter to see more. Every reservation, settlement and release is recorded here." />
      ) : (
        <>
          <DataTable columns={cols} rows={items} getRowId={(e) => e.id} caption="Budget ledger entries, newest first" />
          <div className="flex items-center justify-between font-mono text-[11px] text-muted">
            <span>Page {page + 1} · {items.length} entries{q.isFetching ? ' · updating' : ''}</span>
            <div className="flex gap-2">
              <Button size="sm" variant="secondary" disabled={page === 0} onClick={() => setCursors((c) => c.slice(0, -1))}><ChevronLeft aria-hidden size={14} />Newer</Button>
              <Button size="sm" variant="secondary" disabled={!q.data?.nextCursor} onClick={() => setCursors((c) => [...c, q.data!.nextCursor!])}>Older<ChevronRight aria-hidden size={14} /></Button>
            </div>
          </div>
        </>
      )}
    </PanelFrame>
  );
}
