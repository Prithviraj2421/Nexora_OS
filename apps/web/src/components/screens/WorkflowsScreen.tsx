'use client';
import Link from 'next/link';
import { Waypoints } from 'lucide-react';
import { Button, type Column } from '@/components/ui';
import { qk } from '@/lib/query';
import { relativeTime } from '@/lib/format';
import { ResourceList, ScreenFrame } from './common/ResourceScreen';
import type { WorkflowRow } from './common/types';

const cols: Column<WorkflowRow>[] = [
  { key: 'name', header: 'Workflow', sortValue: (w) => w.name.toLowerCase(), cell: (w) => <div><div className="font-medium text-text">{w.name}</div>{w.description && <div className="max-w-md truncate text-xs text-muted">{w.description}</div>}</div> },
  { key: 'version', header: 'Version', align: 'right', hideBelow: 'md', cell: (w) => <span className="font-mono text-xs">v{w.currentVersion ?? 1}</span> },
  { key: 'updated', header: 'Updated', hideBelow: 'md', sortValue: (w) => w.updatedAt ?? null, cell: (w) => <span className="text-muted">{relativeTime(w.updatedAt)}</span> },
  { key: 'open', header: '', align: 'right', cell: (w) => <Button asChild size="sm" variant="ghost"><Link href={`/workflows/${w.id}`}>Open studio</Link></Button> },
];

export function WorkflowsScreen() {
  return (
    <ScreenFrame head={{ kicker: '03 · Orchestration', title: 'Workflows', lede: 'Directed graphs of agent steps, approval gates and handoffs. Versioned, validated, preflighted against budget.' }}>
      <ResourceList<WorkflowRow> queryKey={qk.workflows} path="/workflows" columns={cols} getRowId={(w) => w.id} caption="Workflows"
        empty={{ title: 'No workflows defined', description: 'Design a graph in the Workflow Studio, generate one from a prompt, or install a template.', icon: <Waypoints size={18} /> }} />
    </ScreenFrame>
  );
}
