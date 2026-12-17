'use client';
import { useEffect } from 'react';
import Link from 'next/link';
import { ArrowLeft, Clock } from 'lucide-react';
import { useApiQuery } from '@/hooks/useApi';
import { ErrorState, PanelFrame, Skeleton, StatusPill } from '@/components/ui';
import { qk } from '@/lib/query';
import { formatDuration, relativeTime, shortId, usd } from '@/lib/format';
import { cn } from '@/lib/cn';
import type { ApprovalDto } from '@/lib/api-types';
import { RISK_STRIPE, RiskIndicator, formatCountdown } from '../ops/badges';
import { useMedia, useNow } from '../ops/hooks';
import { JsonBlock } from '../ops/JsonBlock';
import { DecisionPanel } from './DecisionPanel';
import { DiffPanel, ParamsPanel, PreviewPanel } from './ApprovalPreviewView';

const ctxStr = (c: Record<string, unknown>, k: string) => (typeof c[k] === 'string' && c[k] ? (c[k] as string) : null);

export function ApprovalDetail({ id, backHref }: { id: string; backHref?: string }) {
  const q = useApiQuery<ApprovalDto>(qk.approvals, `/approvals/${id}`, undefined, { refetchInterval: 20_000 });
  const now = useNow(1000);
  const side = useMedia('(min-width: 1760px)');
  useEffect(() => { if (q.data && location.hash === '#decision') document.getElementById('decision')?.scrollIntoView({ block: 'center' }); }, [q.data?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const back = backHref ? <Link href={backHref} className="inline-flex items-center gap-1.5 text-sm text-muted hover:text-accent lg:hidden"><ArrowLeft aria-hidden size={14} />Inbox</Link> : null;
  if (q.isPending) return <div className="space-y-4">{back}<Skeleton className="h-20 w-full" /><Skeleton className="h-96 w-full" /></div>;
  if (q.isError) return <div className="space-y-4">{back}<ErrorState error={q.error} onRetry={() => void q.refetch()} retrying={q.isFetching} title={q.error.status === 404 ? 'This approval does not exist' : 'Could not load the approval'} /></div>;
  const a = q.data;
  const cd = formatCountdown(a.expiresAt, now);
  const pending = a.status === 'pending';
  const c = a.context;
  const reasons = Array.isArray(c.reasons) ? (c.reasons as unknown[]).filter((x): x is string => typeof x === 'string') : [];
  const upstream = ctxStr(c, 'upstreamSummary'), objective = ctxStr(c, 'taskObjective'), toolDesc = ctxStr(c, 'toolDescription'), desc = ctxStr(c, 'description');
  const waited = pending ? now - new Date(a.createdAt).getTime() : a.waitingMs;

  const rail = (
    <><DecisionPanel key={a.id} a={a} expired={pending && cd.expired} onReload={() => void q.refetch()} />
          <PanelFrame label="Impact">
            <dl className="space-y-3 text-sm">
              <div><dt className="mono-label">{a.kind === 'budget_increase' ? 'Extra spend this allows' : 'Estimated cost'}</dt><dd className="mt-1 font-mono text-lg">{usd(a.estimatedCostMicro)}<span className="ml-1.5 text-[11px] text-muted">{a.kind === 'budget_increase' ? 'ceiling, not a charge' : 'estimate'}</span></dd></div>
              <div><dt className="mono-label mb-1.5">Affected resources · {a.affectedResources.length}</dt><dd><ul className="flex flex-wrap gap-1.5">{a.affectedResources.length ? a.affectedResources.map((r) => <li key={r} className="max-w-full truncate border border-border-strong bg-bg px-2 py-0.5 font-mono text-[11px]" title={r}>{r.length > 34 ? `${r.slice(0, 22)}…${r.slice(-8)}` : r}</li>) : <li className="text-muted">none listed</li>}</ul></dd></div>
              <div><dt className="mono-label">Expires</dt><dd className="mt-1 font-mono text-xs text-muted">{a.expiresAt ? new Date(a.expiresAt).toLocaleString('en-GB') : 'no expiry'}</dd></div>
            </dl>
          </PanelFrame>
    </>
  );

  return (
    <div className="space-y-5">
      {back}
      <header className="relative border border-border bg-surface/70 pl-5">
        <span aria-hidden className={cn('absolute inset-y-0 left-0 w-1.5', RISK_STRIPE[a.riskLevel] ?? 'bg-border-strong')} />
        <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3 py-4 pr-5">
          <div className="min-w-0 max-w-2xl">
            <div className="mb-2 flex flex-wrap items-center gap-2"><StatusPill domain="approval" status={a.status} /><RiskIndicator level={a.riskLevel} category={a.riskCategory} size="md" /></div>
            <h1 className="font-display text-2xl font-semibold leading-tight tracking-tight md:text-[1.9rem]">{a.title}</h1>
            <p className="mt-1.5 font-mono text-xs text-muted">{a.kind === 'budget_increase' ? 'budget increase request' : `tool ${a.proposedTool}`} · requested {relativeTime(a.createdAt)} by {a.requestingAgentName ?? 'the system'}</p>
          </div>
          <div className={cn('flex items-center gap-3 border px-3 py-2', pending && cd.urgent ? 'border-warn/60 bg-warn/[0.06]' : 'border-border')}>
            <Clock aria-hidden size={16} className={pending && cd.urgent ? 'text-warn' : 'text-muted'} />
            <div><p className="mono-label">{pending ? (cd.expired ? 'Expired' : 'Expires in') : 'Decided after'}</p><p className="mt-1 font-mono text-base tabular" aria-live="off">{pending ? cd.text : formatDuration(waited)}</p></div>
          </div>
        </div>
      </header>

      <div className="grid grid-cols-1 items-start gap-5 min-[1760px]:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="min-w-0 space-y-5">
          <PreviewPanel a={a} />
          <DiffPanel diff={a.diff} />
          {!side && <div className="space-y-5">{rail}</div>}
          <PanelFrame label="Context">
            <dl className="grid grid-cols-[7.5rem_minmax(0,1fr)] gap-x-4 gap-y-3 text-sm">
              <dt className="mono-label pt-0.5">Requested by</dt><dd>{a.requestingAgentName ?? 'unknown'}{a.requestingAgentId && <Link href={`/agents?agent=${a.requestingAgentId}`} className="ml-2 text-xs text-accent hover:underline">Open agent</Link>}</dd>
              {a.runId && <><dt className="mono-label pt-0.5">Run</dt><dd><Link href={`/runs/${a.runId}`} className="text-accent hover:underline">{a.runName ?? shortId(a.runId)}</Link><span className="ml-2 font-mono text-[11px] text-muted">{shortId(a.runId)}</span></dd></>}
              {desc && <><dt className="mono-label pt-0.5">Why</dt><dd className="text-text/90">{desc}</dd></>}
              {objective && <><dt className="mono-label pt-0.5">Task</dt><dd className="text-text/90">{objective}</dd></>}
              {upstream && <><dt className="mono-label pt-0.5">Upstream result</dt><dd className="text-text/90">{upstream}</dd></>}
              {toolDesc && <><dt className="mono-label pt-0.5">Tool</dt><dd className="text-muted">{toolDesc}</dd></>}
              {reasons.length > 0 && <><dt className="mono-label pt-0.5">Policy</dt><dd><ul className="list-disc space-y-1 pl-4 text-text/90">{reasons.map((r, i) => <li key={i}>{r}</li>)}</ul></dd></>}
            </dl>
          </PanelFrame>
          <ParamsPanel a={a} />
          {a.status !== 'pending' && Object.keys(c).length > 0 && <details className="border border-border bg-surface/60 p-3 text-xs"><summary className="mono-label cursor-pointer">Raw context</summary><JsonBlock value={c} className="mt-2" /></details>}
        </div>
        {side && <div className="min-w-0 space-y-5 min-[1760px]:sticky min-[1760px]:top-20">{rail}</div>}
      </div>
    </div>
  );
}
