'use client';

import { useMemo, useState } from 'react';
import { reduceEvents } from '@nexora/contracts';
import { ConstellationPanel } from '@/components/constellation/ConstellationPanel';
import { LAB, buildLabEvents, labConstellationAgents } from '../synthetic';

const btn = 'rounded-sm border border-border bg-surface px-2 py-1 font-mono text-[11px] text-text hover:bg-elevated';

export function ConstellationLab() {
  const events = useMemo(() => buildLabEvents(), []);
  const [index, setIndex] = useState(0);
  const [sel, setSel] = useState<string | null>(null);
  const [mode, setMode] = useState<'live' | 'replay'>('live');
  const [reduced, setReduced] = useState<boolean | undefined>(undefined);
  const replay = useMemo(() => reduceEvents(events, index), [events, index]);
  const agents = useMemo(() => labConstellationAgents(replay), [replay]);
  const at = (type: string, nth = 1) => { let c = 0; for (let i = 0; i < events.length; i++) if (events[i]!.type === type && ++c === nth) return i + 1; return 0; };
  const jumps: Array<[string, number]> = [
    ['Calm (nothing running)', 0], ['Running', at('AGENT_STARTED', 1) + 4], ['Handoff in flight', at('HANDOFF_CREATED', 1)], ['Two handoffs', at('HANDOFF_CREATED', 2)], ['Failed step', at('STEP_FAILED')],
    ['Budget blocked', at('BUDGET_BLOCKED')], ['Awaiting approval', at('APPROVAL_REQUESTED')], ['Completed', events.length],
  ];
  return (
    <div className="flex flex-col gap-3">
      <h1 className="font-display text-lg">Agent constellation <span className="font-mono text-xs text-muted">(lab)</span></h1>
      <div className="flex flex-wrap items-center gap-2" aria-label="Lab frame controls">
        {jumps.map(([l, i]) => <button key={l} type="button" className={btn} onClick={() => setIndex(i)} aria-pressed={index === i}>{l}</button>)}
        <label className="flex items-center gap-2 font-mono text-[11px] text-muted">frame <input type="range" min={0} max={events.length} value={index} onChange={(e) => setIndex(Number(e.target.value))} aria-label="Lab frame" /> <span className="tabular-nums text-text">{index}/{events.length}</span></label>
        <button type="button" className={btn} onClick={() => setMode((m) => (m === 'live' ? 'replay' : 'live'))}>mode: {mode}</button>
        <button type="button" className={btn} onClick={() => setReduced((r) => (r === undefined ? true : r ? false : undefined))}>reduced motion: {reduced === undefined ? 'OS default' : reduced ? 'forced on' : 'forced off'}</button>
      </div>
      <ConstellationPanel className="h-[640px]" agents={agents} replay={replay} selectedAgentId={sel} onSelectAgent={setSel} onOpenAgent={(id) => alert(`Open agent ${id === LAB.agent.atlas ? 'Atlas' : id} (lab stub)`)} mode={mode} reducedMotion={reduced} />
    </div>
  );
}
