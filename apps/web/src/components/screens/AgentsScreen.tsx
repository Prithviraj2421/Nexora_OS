'use client';
import { Bot, Plus } from 'lucide-react';
import { Button, StatusPill, type Column } from '@/components/ui';
import { qk } from '@/lib/query';
import { usd } from '@/lib/format';
import { ResourceList, ScreenFrame } from './common/ResourceScreen';
import type { AgentRow } from './common/types';

const cols: Column<AgentRow>[] = [
  { key: 'name', header: 'Agent', sortValue: (a) => a.name.toLowerCase(), cell: (a) => <div className="flex items-center gap-2.5"><span aria-hidden className="size-2 shrink-0 rotate-45" style={{ background: a.accent ?? '#5EEAD4' }} /><div><div className="font-medium text-text">{a.name}{a.isManager && <span className="ml-2 mono-label text-accent-2">Manager</span>}</div><div className="text-xs text-muted">{a.role}</div></div></div> },
  { key: 'status', header: 'Status', sortValue: (a) => a.status, cell: (a) => <StatusPill domain="agent" status={a.status} size="sm" /> },
  { key: 'model', header: 'Model', hideBelow: 'md', cell: (a) => <span className="font-mono text-xs text-muted">{a.provider ?? '—'} / {a.model ?? '—'}</span> },
  { key: 'conc', header: 'Concurrency', hideBelow: 'lg', align: 'right', sortValue: (a) => a.maxConcurrency ?? 0, cell: (a) => a.maxConcurrency ?? '—' },
  { key: 'budget', header: 'Budget limit', align: 'right', hideBelow: 'md', sortValue: (a) => a.budgetLimitMicro ?? 0, cell: (a) => <span className="font-mono text-xs">{usd(a.budgetLimitMicro)}</span> },
];

export function AgentsScreen() {
  return (
    <ScreenFrame head={{ kicker: '02 · Roster', title: 'Agents', lede: 'The workforce under governance: roles, capabilities, tool allowlists and budget ceilings.', actions: <Button variant="primary" disabled title="Agent editor arrives with API wiring"><Plus aria-hidden size={15} />New agent</Button> }}>
      <ResourceList<AgentRow> queryKey={qk.agents} path="/agents" columns={cols} getRowId={(a) => a.id} caption="Agents"
        empty={{ title: 'No agents in this workspace', description: 'Install a template or create an agent to start assigning work. Seed data has not been loaded, or the API has not returned any agents.', icon: <Bot size={18} /> }} />
    </ScreenFrame>
  );
}
