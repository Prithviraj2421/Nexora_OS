'use client';
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { Search, ShieldCheck } from 'lucide-react';
import { useApiQuery } from '@/hooks/useApi';
import { EmptyState, ErrorState, Input, Select, SkeletonRows, StatusPill, Tabs, TabsList, TabsTrigger } from '@/components/ui';
import { qk } from '@/lib/query';
import { relativeTime } from '@/lib/format';
import { cn } from '@/lib/cn';
import type { ApprovalDto, Page } from '@/lib/api-types';
import { RISK_RANK, RISK_STRIPE, RiskIndicator, formatCountdown } from '../ops/badges';
import { useNow } from '../ops/hooks';

export function ApprovalInbox({ selectedId }: { selectedId?: string }) {
  const [tab, setTab] = useState<'pending' | 'history'>('pending');
  const [risk, setRisk] = useState('all');
  const [kind, setKind] = useState('all');
  const [search, setSearch] = useState('');
  const now = useNow(1000);
  const q = useApiQuery<Page<ApprovalDto>>(qk.approvals, '/approvals', { status: tab, riskLevel: risk === 'all' ? undefined : risk, kind: kind === 'all' ? undefined : kind, q: search.trim() || undefined, limit: 100 }, { placeholderData: (p) => p, refetchInterval: 20_000 });
  const pendingCount = useApiQuery<Page<ApprovalDto>>(qk.approvals, '/approvals', { status: 'pending', limit: 1 });
  const items = useMemo(() => {
    const l = (q.data?.items ?? []).filter((a) => (tab === 'pending' ? a.status === 'pending' : a.status !== 'pending'));
    return tab === 'pending' ? l.sort((a, b) => (RISK_RANK[b.riskLevel] ?? 0) - (RISK_RANK[a.riskLevel] ?? 0) || a.createdAt.localeCompare(b.createdAt)) : l.sort((a, b) => (b.decidedAt ?? b.createdAt).localeCompare(a.decidedAt ?? a.createdAt));
  }, [q.data, tab]);
  return (
    <div className="space-y-3">
      <Tabs value={tab} onValueChange={(v) => setTab(v as 'pending' | 'history')}>
        <TabsList aria-label="Approval inbox"><TabsTrigger value="pending">Pending{pendingCount.data ? ` · ${pendingCount.data.total ?? pendingCount.data.items.length}` : ''}</TabsTrigger><TabsTrigger value="history">Decision history</TabsTrigger></TabsList>
      </Tabs>
      <div className="grid grid-cols-2 gap-2">
        <Select aria-label="Filter by risk" value={risk} onValueChange={setRisk} options={[{ value: 'all', label: 'Any risk' }, { value: 'critical', label: 'Critical' }, { value: 'high', label: 'High' }, { value: 'medium', label: 'Medium' }, { value: 'low', label: 'Low' }]} />
        <Select aria-label="Filter by kind" value={kind} onValueChange={setKind} options={[{ value: 'all', label: 'Any kind' }, { value: 'tool_call', label: 'Tool call' }, { value: 'budget_increase', label: 'Budget increase' }]} />
        <label className="relative col-span-2 block"><span className="sr-only">Search approvals</span><Search aria-hidden size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted" /><Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search title or tool" className="pl-8" /></label>
      </div>
      {q.isPending ? <SkeletonRows rows={4} /> : q.isError ? <ErrorState compact error={q.error} onRetry={() => void q.refetch()} retrying={q.isFetching} /> : items.length === 0 ? (
        <EmptyState compact icon={<ShieldCheck size={18} />} title={tab === 'pending' ? 'Nothing is waiting on you' : 'No decisions yet'} description={tab === 'pending' ? 'When an agent proposes a sensitive action its run pauses and the request lands here. Try the content-publishing scenario in the Demo Playground.' : 'Approved, rejected and expired requests are kept here as an audit trail.'} />
      ) : (
        <ul aria-label={tab === 'pending' ? 'Pending approvals' : 'Decided approvals'} className="border border-border bg-surface/70">
          {items.map((a) => {
            const cd = formatCountdown(a.expiresAt, now);
            const sel = a.id === selectedId;
            return (
              <li key={a.id} className="border-b border-border/60 last:border-0">
                <Link href={`/approvals/${a.id}`} aria-current={sel ? 'page' : undefined} className={cn('relative block py-3 pl-5 pr-3 hover:bg-white/[0.03]', sel && 'bg-accent/[0.07]')}>
                  <span aria-hidden className={cn('absolute inset-y-0 left-0 w-1', RISK_STRIPE[a.riskLevel] ?? 'bg-border-strong')} />
                  <p className={cn('line-clamp-2 text-sm font-medium leading-snug', sel && 'text-accent')}>{a.title}</p>
                  <div className="mt-1.5"><RiskIndicator level={a.riskLevel} category={a.riskCategory} /></div>
                  <p className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[11px] text-muted">
                    <span>{a.requestingAgentName ?? 'system'}</span><span aria-hidden>·</span>
                    {tab === 'pending' ? <span className={cd.urgent ? 'text-warn' : undefined}>{cd.expired ? 'expired' : `expires ${cd.text}`}</span> : <><StatusPill domain="approval" status={a.status} size="sm" /><span>{relativeTime(a.decidedAt ?? a.createdAt)}</span></>}
                  </p>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
