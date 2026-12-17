'use client';

import { useMemo, useState } from 'react';
import { emptyReplayState, type ReplayState } from '@nexora/contracts';
import { ConstellationPanel } from '@/components/constellation/ConstellationPanel';
import { ReplayConsole } from '@/components/replay/ReplayConsole';
import { EventStream } from '@/components/replay/EventStream';
import { WorkflowStudio } from '@/components/studio/WorkflowStudio';
import { LAB_AGENT_META, LAB_AGENT_NAMES, LAB_GRAPH, LAB_STUDIO_AGENTS, LAB_TOOLS, buildLabEvents, labConstellationAgents } from '../synthetic';

export function ReplayLab() {
  const events = useMemo(() => buildLabEvents(), []);
  const [frame, setFrame] = useState<{ state: ReplayState; index: number }>({ state: emptyReplayState(), index: 0 });
  const [sel, setSel] = useState<string | null>(null);
  const agents = useMemo(() => labConstellationAgents(frame.state), [frame.state]);
  const [view, setView] = useState<'constellation' | 'graph'>('constellation');
  return (
    <div className="flex flex-col gap-3">
      <h1 className="font-display text-lg">Replay console <span className="font-mono text-xs text-muted">(lab)</span></h1>
      <ReplayConsole events={events} agents={LAB_AGENT_META} onFrame={(state, index) => setFrame({ state, index })} />
      <div className="flex gap-2" role="tablist" aria-label="Synchronised view">
        {(['constellation', 'graph'] as const).map((v) => <button key={v} role="tab" type="button" aria-selected={view === v} onClick={() => setView(v)} className={`rounded-sm border px-2 py-1 font-mono text-[11px] ${view === v ? 'border-accent/60 bg-accent/15 text-accent' : 'border-border text-muted'}`}>{v}</button>)}
        <span className="font-mono text-[11px] text-muted">driven by onFrame(state, index) of the console above</span>
      </div>
      {view === 'constellation'
        ? <ConstellationPanel className="h-[600px]" agents={agents} replay={frame.state} selectedAgentId={sel} onSelectAgent={setSel} mode="replay" />
        : <WorkflowStudio className="h-[640px]" graph={LAB_GRAPH} agents={LAB_STUDIO_AGENTS} tools={LAB_TOOLS} replay={frame.state} readOnly />}
      <section aria-label="Event stream example" className="rounded-md border border-border bg-surface/50">
        <h2 className="border-b border-border px-3 py-2 font-mono text-[10px] uppercase tracking-wider text-muted">EventStream (Mission Control widget) · last 12 events up to the current frame</h2>
        <EventStream events={events.slice(0, frame.index)} limit={12} agentNames={LAB_AGENT_NAMES} emptyLabel="Scrub the replay to populate the stream." showSimulatedTag />
      </section>
    </div>
  );
}
