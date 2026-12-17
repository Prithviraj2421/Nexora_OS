'use client';
import { Download, FileBarChart } from 'lucide-react';
import { useApiQuery } from '@/hooks/useApi';
import { Button, EmptyState, ErrorState, PanelFrame, SkeletonRows } from '@/components/ui';
import { qk } from '@/lib/query';
import { formatNumber, humanize, usd } from '@/lib/format';
import { ScreenFrame } from './common/ResourceScreen';

/** Renders whatever scalar fields the weekly report returns; every figure comes from the API, nothing is invented. */
function scalarEntries(data: Record<string, unknown>): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  for (const [k, v] of Object.entries(data)) {
    if (typeof v === 'number') out.push([humanize(k.replace(/Micro$/, '')), /micro$/i.test(k) ? usd(v) : formatNumber(v)]);
    else if (typeof v === 'string' && v.length < 60) out.push([humanize(k), v]);
  }
  return out;
}

function ReportBody() {
  const q = useApiQuery<Record<string, unknown>>(qk.reports, '/reports/weekly');
  if (q.isPending) return <SkeletonRows rows={4} />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} retrying={q.isFetching} />;
  const entries = scalarEntries(q.data ?? {});
  if (!entries.length) return <EmptyState title="No report data for this period" description="Nothing has run this week, so there is nothing to summarise." icon={<FileBarChart size={18} />} />;
  return (
    <PanelFrame label="Weekly summary">
      <dl className="grid gap-x-8 gap-y-6 sm:grid-cols-2 lg:grid-cols-4">
        {entries.map(([k, v]) => <div key={k}><dt className="mono-label mb-2">{k}</dt><dd className="font-display text-2xl tabular">{v}</dd></div>)}
      </dl>
    </PanelFrame>
  );
}

export function ReportsScreen() {
  return (
    <ScreenFrame head={{ kicker: '11 · Reporting', title: 'Reports', lede: 'Weekly operations report computed from stored runs, events and ledger entries.', actions: <Button asChild variant="secondary"><a href="/api/reports/weekly.csv" download><Download aria-hidden size={15} />Export CSV</a></Button> }}>
      <ReportBody />
    </ScreenFrame>
  );
}
