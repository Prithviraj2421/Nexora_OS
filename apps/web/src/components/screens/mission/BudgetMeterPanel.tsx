'use client';
import Link from 'next/link';
import { Wallet } from 'lucide-react';
import { AnimatedNumber, EmptyState, ErrorState, MeterBar, PanelFrame, SkeletonRows } from '@/components/ui';
import { usd } from '@/lib/format';
import { useOverview } from '../ops/hooks';

export function BudgetMeterPanel() {
  const q = useOverview();
  const b = q.data?.budget;
  const w = b?.workspace;
  return (
    <PanelFrame label="Budget utilisation" actions={<Link href="/budget" className="text-accent hover:underline">Budget</Link>}>
      {q.isPending ? <SkeletonRows rows={2} /> : q.isError ? <ErrorState compact error={q.error} onRetry={() => void q.refetch()} retrying={q.isFetching} title="Budget unavailable" /> : !w ? (
        <EmptyState compact icon={<Wallet size={18} />} title="No workspace budget" description="Without a budget no spend can be reserved. Nothing will run." />
      ) : (
        <div className="space-y-4">
          <p className="font-display text-3xl font-semibold leading-none"><AnimatedNumber value={w.settledMicro + w.reservedMicro} kind="usd" digits={4} /><span className="ml-2 text-sm font-normal text-muted">of {usd(w.limitMicro, 2)} committed</span></p>
          <MeterBar label="Workspace budget" limitMicro={w.limitMicro} consumedMicro={w.settledMicro} reservedMicro={w.reservedMicro} warnPercent={w.warnPercent} />
          <p className="border-t border-border pt-3 font-mono text-[11px] text-muted">Simulated spend {usd(b!.spend.simulatedMicro)} · Live spend {usd(b!.spend.liveMicro)}{b!.openIncidents > 0 && <> · <Link href="/budget" className="text-danger hover:underline">{b!.openIncidents} open incident{b!.openIncidents === 1 ? '' : 's'}</Link></>}</p>
        </div>
      )}
    </PanelFrame>
  );
}
