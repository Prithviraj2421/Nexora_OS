'use client';
import { useMemo } from 'react';
import { Radio } from 'lucide-react';
import { useLiveStore } from '@/stores/live';
import { EmptyState, PanelFrame } from '@/components/ui';
import { EventStream } from '@/components/replay/EventStream';
import { useAgents } from '../ops/hooks';

export function LiveEventPanel({ limit = 60, className }: { limit?: number; className?: string }) {
  const events = useLiveStore((s) => s.events);
  const conn = useLiveStore((s) => s.connection);
  const agents = useAgents();
  const names = useMemo(() => Object.fromEntries((agents.data?.items ?? []).map((a) => [a.id, a.name])), [agents.data]);
  return (
    <PanelFrame label="Live event stream" meta={<span className="font-mono text-[11px] tabular">{events.length} since page load</span>} className={className} bodyClassName="p-0">
      {events.length === 0 ? (
        <div className="p-4"><EmptyState compact icon={<Radio size={18} />} title={conn === 'open' ? 'Listening, no events yet' : 'Stream not connected'} description={conn === 'open' ? 'Connected. Events appear here the moment a run, approval or budget movement is recorded.' : 'Waiting for the event stream. It reconnects automatically with backoff.'} /></div>
      ) : <EventStream events={events} limit={limit} agentNames={names} showSimulatedTag className="max-h-[22rem] overflow-y-auto" />}
    </PanelFrame>
  );
}
