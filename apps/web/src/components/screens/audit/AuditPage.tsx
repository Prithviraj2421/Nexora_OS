'use client';
import * as React from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { SectionHeader, Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui';
import { useApiQuery } from '@/hooks/useApi';
import { qk } from '@/lib/query';
import type { EventsPage } from '@/lib/api-types';
import { EventsExplorer } from './EventsExplorer';
import { RunsExplorer } from './RunsExplorer';

export function AuditPage() {
  const sp = useSearchParams(); const router = useRouter();
  const tab = sp.get('tab') === 'runs' ? 'runs' : 'events';
  const head = useApiQuery<EventsPage & { total?: number }>(qk.events, '/events', { limit: 1, includeTotal: true });
  return (
    <div className="space-y-6">
      <SectionHeader kicker="Evidence" title="Audit & replay"
        lede="The append-only event log is the single source of truth. Search it here, or open any run and travel back through it step by step. Replay re-reads stored events; it never executes a tool or spends a cent."
        actions={typeof head.data?.total === 'number' ? <div className="text-right"><p className="mono-label">Events on record</p><p className="mt-1 font-display text-3xl font-semibold tabular leading-none">{head.data.total.toLocaleString('en-US')}</p></div> : undefined} />
      <Tabs value={tab} onValueChange={(v) => router.replace(v === 'runs' ? '/audit?tab=runs' : '/audit', { scroll: false })}>
        <TabsList aria-label="Audit views">
          <TabsTrigger value="events">Event ledger</TabsTrigger>
          <TabsTrigger value="runs">Time machine · runs</TabsTrigger>
        </TabsList>
        <TabsContent value="events"><EventsExplorer /></TabsContent>
        <TabsContent value="runs"><RunsExplorer /></TabsContent>
      </Tabs>
    </div>
  );
}
