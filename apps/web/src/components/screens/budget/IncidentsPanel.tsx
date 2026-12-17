'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { BellRing, CircleCheck, OctagonAlert, TriangleAlert } from 'lucide-react';
import { apiPost } from '@/lib/api';
import { useApiQuery } from '@/hooks/useApi';
import { Badge, Button, EmptyState, ErrorState, PanelFrame, SkeletonRows, Tabs, TabsList, TabsTrigger, useToast } from '@/components/ui';
import { qk } from '@/lib/query';
import { relativeTime, shortId } from '@/lib/format';
import type { IncidentDto, Page } from '@/lib/api-types';
import { errMessage } from '../ops/hooks';

export function IncidentsPanel() {
  const [tab, setTab] = useState<'open' | 'all'>('open');
  const qc = useQueryClient();
  const { toast } = useToast();
  const q = useApiQuery<Page<IncidentDto>>(qk.budgets, '/budgets/incidents', { acknowledged: tab === 'open' ? false : undefined, limit: 50 }, { placeholderData: (p) => p });
  const ack = useMutation<{ incident: IncidentDto }, unknown, string>({
    mutationFn: (id) => apiPost(`/budgets/incidents/${id}/acknowledge`),
    onSuccess: () => { toast({ tone: 'ok', title: 'Incident acknowledged' }); void qc.invalidateQueries({ queryKey: qk.budgets }); void qc.invalidateQueries({ queryKey: qk.overview }); },
    onError: (e) => toast({ tone: 'danger', title: 'Could not acknowledge', description: errMessage(e) }),
  });
  const items = q.data?.items ?? [];
  return (
    <PanelFrame label="Incidents" id="incidents" bodyClassName="p-0">
      <Tabs value={tab} onValueChange={(v) => setTab(v as 'open' | 'all')}><TabsList aria-label="Incident filter" className="px-2"><TabsTrigger value="open">Open</TabsTrigger><TabsTrigger value="all">All</TabsTrigger></TabsList></Tabs>
      <div className="p-4">
        {q.isPending ? <SkeletonRows rows={3} /> : q.isError ? <ErrorState compact error={q.error} onRetry={() => void q.refetch()} retrying={q.isFetching} /> : items.length === 0 ? (
          <EmptyState compact icon={<BellRing size={18} />} title={tab === 'open' ? 'No open incidents' : 'No incidents recorded'} description="Warnings fire when a budget crosses its threshold; breaches fire when a reservation would exceed the limit and the step is blocked." />
        ) : (
          <ul className="space-y-3">
            {items.map((i) => {
              const breach = i.kind === 'breach';
              const Icon = breach ? OctagonAlert : TriangleAlert;
              return (
                <li key={i.id} className={`border p-3 ${breach ? 'border-danger/40 bg-danger/[0.04]' : 'border-warn/40 bg-warn/[0.04]'}`}>
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge size="sm" tone={breach ? 'danger' : 'warn'} icon={<Icon size={11} />}>{breach ? 'Breach' : 'Warning'}</Badge>
                    {i.acknowledged && <Badge size="sm" tone="ok" icon={<CircleCheck size={11} />}>Acknowledged</Badge>}
                    <span className="ml-auto font-mono text-[11px] text-muted">{relativeTime(i.createdAt)}</span>
                  </div>
                  <p className="mt-2 text-sm leading-relaxed text-text/90">{i.message}</p>
                  {breach && i.requestedMicro != null && <p className="mt-1.5 font-mono text-[11px] text-muted">The step was blocked and its run paused until the budget is raised or the step is resumed.</p>}
                  <div className="mt-2.5 flex flex-wrap items-center gap-3">
                    {i.runId && <Link href={`/runs/${i.runId}`} className="text-xs text-accent hover:underline">Open run {shortId(i.runId)}</Link>}
                    {!i.acknowledged && <Button size="sm" variant="secondary" className="ml-auto" loading={ack.isPending && ack.variables === i.id} onClick={() => ack.mutate(i.id)}>Acknowledge</Button>}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </PanelFrame>
  );
}
