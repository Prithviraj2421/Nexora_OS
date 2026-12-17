'use client';
import Link from 'next/link';
import { ShieldCheck } from 'lucide-react';
import { useApiQuery } from '@/hooks/useApi';
import { Button, EmptyState, ErrorState, PanelFrame, SkeletonRows } from '@/components/ui';
import { qk } from '@/lib/query';
import type { ApprovalDto, Page } from '@/lib/api-types';
import { RiskIndicator, RISK_RANK, formatCountdown } from '../ops/badges';
import { useNow } from '../ops/hooks';

export function PendingApprovalsPanel() {
  const q = useApiQuery<Page<ApprovalDto>>(qk.approvals, '/approvals', { status: 'pending', limit: 20 }, { refetchInterval: 30_000 });
  const now = useNow(1000);
  const items = [...(q.data?.items ?? [])].sort((a, b) => (RISK_RANK[b.riskLevel] ?? 0) - (RISK_RANK[a.riskLevel] ?? 0) || a.createdAt.localeCompare(b.createdAt));
  const count = q.data?.total ?? items.length;
  return (
    <PanelFrame label="Pending approvals" meta={count > 0 ? <span className="font-mono text-warn">{count} waiting</span> : null} actions={<Link href="/approvals" className="text-accent hover:underline">Inbox</Link>}>
      {q.isPending ? <SkeletonRows rows={2} /> : q.isError ? <ErrorState compact error={q.error} onRetry={() => void q.refetch()} retrying={q.isFetching} title="Approvals unavailable" /> : items.length === 0 ? (
        <EmptyState compact icon={<ShieldCheck size={18} />} title="No decisions waiting" description="Runs that reach a sensitive action pause here until you decide." />
      ) : (
        <ul className="-my-1 divide-y divide-border/60">
          {items.slice(0, 3).map((a) => {
            const cd = formatCountdown(a.expiresAt, now);
            return (
              <li key={a.id} className="py-3">
                <Link href={`/approvals/${a.id}`} className="block hover:text-accent"><p className="text-sm font-medium leading-snug">{a.title}</p></Link>
                <div className="mt-1.5"><RiskIndicator level={a.riskLevel} category={a.riskCategory} /></div>
                <p className="mt-1.5 font-mono text-[11px] text-muted">{a.requestingAgentName ?? 'agent'} · {a.proposedTool} · <span className={cd.urgent ? 'text-warn' : undefined}>expires {cd.text}</span></p>
                <div className="mt-2 flex gap-2">
                  <Button asChild size="sm" variant="primary"><Link href={`/approvals/${a.id}#decision`}>Review &amp; approve</Link></Button>
                  <Button asChild size="sm" variant="danger"><Link href={`/approvals/${a.id}#decision`}>Reject</Link></Button>
                </div>
              </li>
            );
          })}
          {items.length > 3 && <li className="pt-3 text-xs text-muted"><Link href="/approvals" className="text-accent hover:underline">{items.length - 3} more in the inbox</Link></li>}
        </ul>
      )}
    </PanelFrame>
  );
}
