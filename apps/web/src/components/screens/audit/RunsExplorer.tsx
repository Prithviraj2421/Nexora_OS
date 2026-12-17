'use client';
import * as React from 'react';
import Link from 'next/link';
import { useInfiniteQuery } from '@tanstack/react-query';
import { ArrowUpRight, Search, TimerReset } from 'lucide-react';
import { formatUsd } from '@nexora/contracts';
import { Button, EmptyState, ErrorState, Field, Input, Select, SkeletonRows, StatusPill } from '@/components/ui';
import { apiGet, type ApiError } from '@/lib/api';
import { qk } from '@/lib/query';
import { formatDateTime, relativeTime } from '@/lib/format';
import type { RunListItemDto } from '@/lib/api-types';
import { SimTag, useDebounced } from '../_shared/kit';

const ALL = '__all';
const STATUSES = ['running', 'paused_approval', 'paused_budget', 'completed', 'failed', 'cancelled'];

/** Runs list: every row leads to the time-machine replay at /audit/[runId]. */
export function RunsExplorer() {
  const [status, setStatus] = React.useState(ALL);
  const [text, setText] = React.useState('');
  const [sim, setSim] = React.useState(ALL);
  const dq = useDebounced(text, 350);
  const q = useInfiniteQuery<{ items: RunListItemDto[]; nextCursor: string | null; total?: number }, ApiError>({
    queryKey: [...qk.runs, 'audit', status, dq, sim],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) => apiGet(`/runs`, { status: status === ALL ? undefined : status, q: dq || undefined, simulated: sim === ALL ? undefined : sim, limit: 25, cursor: pageParam as string | undefined }, signal),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const rows = q.data?.pages.flatMap((p) => p.items) ?? [];
  const total = q.data?.pages[0]?.total;
  return (
    <div className="space-y-5">
      <form role="search" aria-label="Filter runs" onSubmit={(e) => e.preventDefault()} className="grid gap-3 border border-border bg-surface/60 p-4 md:grid-cols-[minmax(0,1.5fr)_1fr_1fr]">
        <Field label="Search runs" htmlFor="rn-q"><div className="relative"><Search aria-hidden size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted" /><Input id="rn-q" value={text} onChange={(e) => setText(e.target.value)} placeholder="run name" className="pl-9" /></div></Field>
        <Field label="Status" htmlFor="rn-status"><Select id="rn-status" aria-label="Status" value={status} onValueChange={setStatus} options={[{ value: ALL, label: 'Any status' }, ...STATUSES.map((s) => ({ value: s, label: s.replace(/_/g, ' ') }))]} /></Field>
        <Field label="Provenance" htmlFor="rn-sim"><Select id="rn-sim" aria-label="Provenance" value={sim} onValueChange={setSim} options={[{ value: ALL, label: 'Simulated and live' }, { value: 'true', label: 'Simulated only' }, { value: 'false', label: 'Live only' }]} /></Field>
      </form>
      {q.isPending && <SkeletonRows rows={7} />}
      {q.isError && <ErrorState error={q.error} onRetry={() => void q.refetch()} retrying={q.isFetching} />}
      {q.isSuccess && rows.length === 0 && <EmptyState icon={<TimerReset size={18} />} title="No runs to replay" description="Nothing matches these filters. Start a scenario from the Demo playground or run a workflow, then come back to travel through its history." action={<Button asChild size="sm" variant="outline"><Link href="/demo">Open the demo playground</Link></Button>} />}
      {rows.length > 0 && (
        <>
          <p className="font-mono text-xs text-muted" role="status">{rows.length}{total != null ? ` of ${total}` : ''} runs, newest first</p>
          <ul className="border-y border-border" aria-label="Runs">
            {rows.map((r) => (
              <li key={r.id} className="grid gap-x-5 gap-y-2 border-b border-border/60 px-1 py-3.5 last:border-0 md:grid-cols-[minmax(0,1fr)_9rem_8rem_auto] md:items-center">
                <div className="min-w-0">
                  <Link href={`/audit/${r.id}`} className="font-display text-base font-semibold tracking-tight text-text hover:text-accent">{r.name}</Link>
                  <p className="mt-0.5 font-mono text-[11px] text-muted" title={formatDateTime(r.createdAt)}>{r.trigger} · {relativeTime(r.createdAt)} · {r.id.slice(0, 8)}</p>
                </div>
                <div className="flex flex-wrap items-center gap-2"><StatusPill domain="run" status={r.status} size="sm" /></div>
                <div className="font-mono text-[11px] text-muted"><span className="text-text tabular">{r.completedSteps}/{r.stepCount}</span> steps<br /><span className="tabular">{formatUsd(r.costMicro, 4)}</span> <SimTag simulated={r.simulated} className="ml-1" /></div>
                <Button asChild size="sm" variant="outline" className="justify-self-start md:justify-self-end"><Link href={`/audit/${r.id}`}>Replay<ArrowUpRight aria-hidden size={13} /></Link></Button>
              </li>
            ))}
          </ul>
          {q.hasNextPage && <div className="flex justify-center"><Button variant="secondary" loading={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>Load older runs</Button></div>}
        </>
      )}
    </div>
  );
}
