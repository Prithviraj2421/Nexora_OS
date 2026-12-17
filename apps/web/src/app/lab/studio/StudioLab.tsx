'use client';

import { useCallback, useMemo, useState } from 'react';
import { WorkflowGraphSchema, reduceEvents, type WorkflowGraph } from '@nexora/contracts';
import { WorkflowStudio } from '@/components/studio/WorkflowStudio';
import { LAB_GRAPH, LAB_STUDIO_AGENTS, LAB_TOOLS, buildLabEvents } from '../synthetic';

const btn = 'rounded-sm border border-border bg-surface px-2 py-1 font-mono text-[11px] text-text hover:bg-elevated';
const START_ONLY: WorkflowGraph = { nodes: [{ id: 'start_1', type: 'start', position: { x: 0, y: 0 }, label: 'Start', data: { inputVariables: [] } }], edges: [] };

export function StudioLab() {
  const events = useMemo(() => buildLabEvents(), []);
  const [graph, setGraph] = useState<WorkflowGraph>(LAB_GRAPH);
  const [index, setIndex] = useState(0);
  const [overlay, setOverlay] = useState(false);
  const [log, setLog] = useState<string[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const push = useCallback((m: string) => setLog((l) => [`${new Date().toISOString().slice(11, 19)} ${m}`, ...l].slice(0, 8)), []);
  const replay = useMemo(() => (overlay ? reduceEvents(events, index) : null), [overlay, events, index]);
  const fake = (name: 'save' | 'preflight' | 'run', g: WorkflowGraph) => { setBusy(name); push(`${name}(${g.nodes.length} nodes, ${g.edges.length} edges) — lab stub, nothing executed`); setTimeout(() => { setBusy(null); if (name === 'save') setDirty(false); }, 900); };
  return (
    <div className="flex flex-col gap-3">
      <h1 className="font-display text-lg">Workflow studio <span className="font-mono text-xs text-muted">(lab)</span></h1>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={btn} onClick={() => setOverlay((o) => !o)} aria-pressed={overlay}>{overlay ? 'Exit execution overlay' : 'Show execution overlay (read-only)'}</button>
        {overlay && <label className="flex items-center gap-2 font-mono text-[11px] text-muted">frame <input type="range" min={0} max={events.length} value={index} onChange={(e) => setIndex(Number(e.target.value))} aria-label="Overlay frame" /><span className="tabular-nums text-text">{index}/{events.length}</span></label>}
        <button type="button" className={btn} onClick={() => { setGraph(START_ONLY); setDirty(true); }}>New (Start only)</button>
        <button type="button" className={btn} onClick={() => { setGraph(LAB_GRAPH); setDirty(false); }}>Reset to sample</button>
      </div>
      <WorkflowStudio className="h-[760px]" graph={graph} agents={LAB_STUDIO_AGENTS} tools={LAB_TOOLS} replay={replay} readOnly={overlay}
        dirty={dirty} busy={{ save: busy === 'save', preflight: busy === 'preflight', run: busy === 'run' }}
        onChange={(g) => { setGraph(g); setDirty(true); }}
        onSave={(g) => fake('save', g)} onPreflight={(g) => fake('preflight', g)} onRun={(g) => fake('run', g)}
        onDuplicate={(g) => push(`duplicate(${g.nodes.length} nodes) — lab stub`)}
        onExport={(g) => { const blob = new Blob([JSON.stringify(g, null, 2)], { type: 'application/json' }); const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'workflow.json'; a.click(); URL.revokeObjectURL(a.href); push('exported workflow.json'); }}
        onImport={(text) => { const r = WorkflowGraphSchema.safeParse(JSON.parse(text)); if (r.success) { setGraph(r.data); push('imported graph'); } else push(`import rejected: ${r.error.issues[0]?.message}`); }} />
      <pre className="min-h-[60px] rounded-sm border border-border bg-surface p-2 font-mono text-[11px] text-muted" aria-label="Callback log">{log.length ? log.join('\n') : 'Callback log (host wiring stubs) appears here.'}</pre>
    </div>
  );
}
