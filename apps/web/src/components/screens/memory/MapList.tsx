'use client';
import * as React from 'react';
import { Button } from '@/components/ui';
import type { AgentDto, MemoryGraphDto } from '@/lib/api-types';
import { AgentGlyph } from '../kit';
import { VisibilityBadge } from './meta';
import { stripId, type GraphTarget } from './KnowledgeMap';

/** Accessible text alternative to the map: one row per document with every relationship spelled out. */
export function MapList({ graph, agents, onOpen }: { graph: MemoryGraphDto; agents: AgentDto[]; onOpen: (t: GraphTarget) => void }) {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const agentById = new Map(agents.map((a) => [a.id, a]));
  const docs = graph.nodes.filter((n) => n.kind === 'memory');
  if (docs.length === 0) return <p className="p-6 text-sm text-muted">No documents to relate yet.</p>;
  const rel = (docId: string, kind: string, dir: 'out' | 'in') => graph.edges.filter((e) => e.kind === kind && (dir === 'out' ? e.source === docId : e.target === docId)).map((e) => byId.get(dir === 'out' ? e.target : e.source)).filter(Boolean) as MemoryGraphDto['nodes'];
  const link = (n: MemoryGraphDto['nodes'][number]) => {
    const ag = n.kind === 'agent' ? agentById.get(stripId(n.id)) : undefined;
    return <li key={n.id}><button type="button" onClick={() => onOpen({ kind: n.kind, id: stripId(n.id) })} className="inline-flex items-center gap-1.5 text-left text-xs text-accent-2 hover:underline">{ag && <AgentGlyph shape={ag.shape} accent={ag.accent} size={14} />}{n.label}</button></li>;
  };
  const group = (label: string, list: MemoryGraphDto['nodes']) => (
    <div><div className="mono-label mb-1">{label}</div><div>{list.length ? <ul className="flex flex-wrap gap-x-3 gap-y-1">{list.map(link)}</ul> : <span className="text-xs text-muted">none</span>}</div></div>
  );
  return (
    <ul className="divide-y divide-border" aria-label="Documents and their relationships">
      {docs.map((d) => (
        <li key={d.id} className="grid gap-3 px-4 py-3 md:grid-cols-[minmax(0,1.2fr)_repeat(3,minmax(0,1fr))]">
          <div className="min-w-0"><Button variant="ghost" size="sm" className="h-auto max-w-full justify-start whitespace-normal px-0 text-left text-[13px] font-medium text-text hover:bg-transparent hover:text-accent" onClick={() => onOpen({ kind: 'memory', id: stripId(d.id) })}>{d.label}</Button>
            <div className="mt-1"><VisibilityBadge v={(d.meta?.visibility as 'workspace') ?? 'workspace'} /></div></div>
          {group('Authored by', rel(d.id, 'authored_by', 'out'))}
          {group('Read by', rel(d.id, 'read_by', 'out'))}
          {group('Derived in', [...rel(d.id, 'derived_in_task', 'out'), ...rel(d.id, 'derived_in_run', 'out')])}
        </li>
      ))}
    </ul>
  );
}
