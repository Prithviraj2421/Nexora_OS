'use client';
import { History } from 'lucide-react';
import { Badge, type Column } from '@/components/ui';
import { qk } from '@/lib/query';
import { formatDateTime, shortId } from '@/lib/format';
import { ResourceList, ScreenFrame } from './common/ResourceScreen';
import type { EventRow } from './common/types';

const cols: Column<EventRow>[] = [
  { key: 'seq', header: 'Seq', align: 'right', sortValue: (e) => e.globalSeq, cell: (e) => <span className="font-mono text-xs text-muted">{e.globalSeq}</span> },
  { key: 'type', header: 'Event', sortValue: (e) => e.type, cell: (e) => <span className="font-mono text-xs text-text">{e.type}</span> },
  { key: 'run', header: 'Run', hideBelow: 'md', cell: (e) => <span className="font-mono text-xs text-muted">{shortId(e.runId)}</span> },
  { key: 'mode', header: 'Mode', hideBelow: 'md', cell: (e) => (e.simulated ? <Badge size="sm" tone="warn">Sim</Badge> : <Badge size="sm" tone="accent">Live</Badge>) },
  { key: 'ts', header: 'Time', cell: (e) => <span className="font-mono text-xs text-muted">{formatDateTime(e.ts)}</span> },
];

export function AuditScreen() {
  return (
    <ScreenFrame head={{ kicker: '10 · Evidence', title: 'Audit & Replay', lede: 'The append-only event log is the single source of truth. Replay any run step by step from these records.' }}>
      <ResourceList<EventRow> queryKey={qk.events} path="/events" query={{ limit: 100 }} columns={cols} getRowId={(e) => e.id} caption="Execution events" initialSort={{ key: 'seq', dir: 'desc' }}
        empty={{ title: 'No events recorded', description: 'The log is empty. Every run, approval, budget movement and tool call will be recorded here.', icon: <History size={18} /> }} />
    </ScreenFrame>
  );
}
