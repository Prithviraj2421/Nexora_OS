'use client';
import { ShieldCheck } from 'lucide-react';
import { SectionHeader } from '@/components/ui';
import { useMedia } from '../ops/hooks';
import { ApprovalDetail } from './ApprovalDetail';
import { ApprovalInbox } from './ApprovalInbox';

/** `/approvals` = inbox (+ prompt to pick), `/approvals/:id` = inbox + detail on desktop, detail only on mobile. */
export function ApprovalsScreen({ selectedId }: { selectedId?: string }) {
  const wide = useMedia('(min-width: 1024px)');
  const detailOnly = wide === false && !!selectedId;
  return (
    <div className="space-y-7">
      {!detailOnly && <SectionHeader kicker="Governance" title="Approval Center" lede="Sensitive actions wait here. Nothing executes without an approved decision that matches the exact action hash you reviewed." />}
      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,19rem)_minmax(0,1fr)] xl:grid-cols-[minmax(0,21rem)_minmax(0,1fr)]">
        {!detailOnly && <aside aria-label="Approval inbox" className="min-w-0 lg:sticky lg:top-20"><ApprovalInbox selectedId={selectedId} /></aside>}
        {(selectedId || wide) && (
          <div className="min-w-0">
            {selectedId ? <ApprovalDetail key={selectedId} id={selectedId} backHref="/approvals" /> : (
              <div className="flex min-h-[22rem] flex-col items-start justify-center gap-3 border border-dashed border-border-strong/70 p-10">
                <ShieldCheck aria-hidden size={22} className="text-accent" />
                <h2 className="font-display text-xl font-medium">Select a request to review it</h2>
                <p className="max-w-md text-sm leading-relaxed text-muted">The detail view shows exactly what would be published, sent or exported, the proposed parameters, the risk and its cost, before you approve or reject.</p>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
