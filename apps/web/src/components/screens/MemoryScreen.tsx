'use client';
import { Brain } from 'lucide-react';
import { Badge, type Column } from '@/components/ui';
import { qk } from '@/lib/query';
import { relativeTime, humanize } from '@/lib/format';
import { ResourceList, ScreenFrame } from './common/ResourceScreen';
import type { MemoryRow } from './common/types';

const cols: Column<MemoryRow>[] = [
  { key: 'title', header: 'Entry', sortValue: (m) => m.title.toLowerCase(), cell: (m) => <span className="font-medium text-text">{m.title}</span> },
  { key: 'tags', header: 'Tags', hideBelow: 'md', cell: (m) => <div className="flex flex-wrap gap-1">{(m.tags ?? []).slice(0, 4).map((t) => <Badge key={t} size="sm">{t}</Badge>)}</div> },
  { key: 'vis', header: 'Visibility', hideBelow: 'lg', cell: (m) => <span className="text-muted">{humanize(m.visibility)}</span> },
  { key: 'author', header: 'Author', hideBelow: 'lg', cell: (m) => <span className="text-muted">{m.authorLabel ?? '—'}</span> },
  { key: 'ver', header: 'Ver.', align: 'right', hideBelow: 'md', cell: (m) => <span className="font-mono text-xs">v{m.version ?? 1}</span> },
  { key: 'upd', header: 'Updated', sortValue: (m) => m.updatedAt ?? null, cell: (m) => <span className="text-muted">{relativeTime(m.updatedAt)}</span> },
];

export function MemoryScreen() {
  return (
    <ScreenFrame head={{ kicker: '08 · Knowledge', title: 'Memory', lede: 'Shared, versioned knowledge with visibility rules. Memory content is treated as untrusted data by every agent.' }}>
      <ResourceList<MemoryRow> queryKey={qk.memory} path="/memory" columns={cols} getRowId={(m) => m.id} caption="Memory entries"
        empty={{ title: 'Memory is empty', description: 'Agents and operators have not written any entries yet. Entries appear here with their provenance and revision history.', icon: <Brain size={18} /> }} />
    </ScreenFrame>
  );
}
