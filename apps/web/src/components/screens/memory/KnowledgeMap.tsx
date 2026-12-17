'use client';
import * as React from 'react';
import '@xyflow/react/dist/style.css';
import './knowledge.css';
import { Background, BackgroundVariant, Controls, Handle, Position, ReactFlow, type Edge, type Node, type NodeProps } from '@xyflow/react';
import { Activity, FileText, ListChecks } from 'lucide-react';
import { cn } from '@/lib/cn';
import type { AgentDto, MemoryGraphDto } from '@/lib/api-types';
import { AgentGlyph } from '../kit';

export type GraphTarget = { kind: 'agent' | 'memory' | 'task' | 'run'; id: string };
type GNode = MemoryGraphDto['nodes'][number];
interface NData extends Record<string, unknown> { label: string; kind: GNode['kind']; meta?: GNode['meta']; accent?: string; shape?: string; dim: boolean; hot: boolean }

export const stripId = (id: string) => id.slice(id.indexOf(':') + 1);

const VIS_COLOR: Record<string, string> = { workspace: '#8E9CAE', agents: '#60A5FA', restricted: '#FBBF24', private: '#F87171' };

const Handles = () => (
  <>
    <Handle id="sl" type="source" position={Position.Left} isConnectable={false} /><Handle id="tl" type="target" position={Position.Left} isConnectable={false} />
    <Handle id="sr" type="source" position={Position.Right} isConnectable={false} /><Handle id="tr" type="target" position={Position.Right} isConnectable={false} />
  </>
);
const dimCls = (d: NData) => (d.dim ? 'opacity-25' : d.hot ? 'opacity-100' : '');

function AgentNode({ data }: NodeProps<Node<NData>>) {
  return (
    <div className={cn('flex w-[168px] items-center gap-2.5 border bg-surface px-2.5 py-2 transition-opacity', data.hot ? 'border-text' : 'border-border-strong', dimCls(data))} style={{ boxShadow: `inset 3px 0 0 ${data.accent ?? '#60A5FA'}` }}>
      <AgentGlyph shape={data.shape} accent={data.accent} size={26} />
      <div className="min-w-0"><p className="truncate font-display text-[13px] font-semibold leading-tight text-text">{data.label}</p><p className="truncate font-mono text-[10px] text-muted">{String(data.meta?.role ?? 'agent')}</p></div>
      <Handles />
    </div>
  );
}
function MemoryNode({ data }: NodeProps<Node<NData>>) {
  const vis = String(data.meta?.visibility ?? 'workspace');
  const tags = (data.meta?.tags as string[] | undefined) ?? [];
  return (
    <div className={cn('relative w-[228px] border bg-elevated px-3 py-2 transition-opacity', data.hot ? 'border-text' : 'border-border-strong', dimCls(data))} style={{ borderTopColor: VIS_COLOR[vis], borderTopWidth: 2 }}>
      <span aria-hidden className="absolute right-0 top-0 size-0 border-b-[10px] border-l-[10px] border-b-transparent border-l-bg" />
      <div className="flex items-start gap-2"><FileText aria-hidden size={13} className="mt-0.5 shrink-0 text-muted" /><p className="line-clamp-2 text-[12px] font-medium leading-snug text-text">{data.label}</p></div>
      <p className="mt-1 flex items-center gap-2 font-mono text-[9px] uppercase tracking-wider text-muted"><span style={{ color: VIS_COLOR[vis] }}>{vis}</span><span>v{String(data.meta?.version ?? 1)}</span>{tags[0] && <span className="truncate normal-case">#{tags[0]}</span>}</p>
      <Handles />
    </div>
  );
}
function TaskNode({ data }: NodeProps<Node<NData>>) {
  return (
    <div className={cn('flex w-[168px] items-center gap-2 border border-accent-2/50 bg-surface px-2.5 py-1.5 transition-opacity', data.hot && 'border-text', dimCls(data))}>
      <ListChecks aria-hidden size={14} className="shrink-0 text-accent-2" /><p className="truncate text-[12px] text-text">{data.label}</p><Handles />
    </div>
  );
}
function RunNode({ data }: NodeProps<Node<NData>>) {
  return (
    <div className={cn('flex w-[168px] items-center gap-2 border border-dashed border-border-strong bg-surface px-2.5 py-1.5 transition-opacity', data.hot && 'border-text', dimCls(data))}>
      <Activity aria-hidden size={14} className="shrink-0 text-accent" /><p className="truncate font-mono text-[11px] text-text">{data.label}</p><Handles />
    </div>
  );
}
function LaneNode({ data }: NodeProps<Node<NData>>) {
  return <div className="w-[228px] border-b border-border-strong pb-1.5 font-mono text-[10px] uppercase tracking-[0.14em] text-muted">{data.label}</div>;
}
const nodeTypes = { agent: AgentNode, memory: MemoryNode, task: TaskNode, run: RunNode, lane: LaneNode };

/** Deterministic lane layout: agents | documents | tasks and runs. Documents wrap into columns of at most 8. */
export function layoutGraph(g: MemoryGraphDto, agents: Map<string, AgentDto>, focus: string | null): { nodes: Node<NData>[]; edges: Edge[] } {
  const by = (k: GNode['kind']) => g.nodes.filter((n) => n.kind === k);
  const A = by('agent'), M = by('memory'), T = [...by('task'), ...by('run')];
  const ROWS = 8, memGap = 76, memCols = Math.max(1, Math.ceil(M.length / ROWS));
  const memRows = Math.min(ROWS, M.length) || 1;
  const H = Math.max(memRows * memGap, A.length * 70, T.length * 56, 200);
  const colX = (c: number) => 270 + c * 262;
  const tx = colX(memCols) + 30;
  const connected = new Set<string>();
  if (focus) { connected.add(focus); for (const e of g.edges) { if (e.source === focus) connected.add(e.target); if (e.target === focus) connected.add(e.source); } }
  const mk = (n: GNode, x: number, y: number): Node<NData> => {
    const ag = n.kind === 'agent' ? agents.get(stripId(n.id)) : undefined;
    return { id: n.id, type: n.kind, position: { x, y }, draggable: false, selectable: false, connectable: false,
      ariaLabel: `${n.kind}: ${n.label}`, data: { label: n.label, kind: n.kind, meta: n.meta, accent: ag?.accent, shape: ag?.shape, dim: !!focus && !connected.has(n.id), hot: !!focus && connected.has(n.id) } };
  };
  const spread = (list: GNode[], gap: number, x: number) => { const top = (H - (list.length - 1) * gap) / 2 - 22; return list.map((n, i) => mk(n, x, top + i * gap)); };
  const nodes: Node<NData>[] = [
    { id: 'lane-a', type: 'lane', position: { x: 0, y: -52 }, data: { label: `Agents · ${A.length}`, kind: 'agent', dim: false, hot: false }, draggable: false, selectable: false, focusable: false },
    { id: 'lane-m', type: 'lane', position: { x: colX(0), y: -52 }, data: { label: `Documents · ${M.length}`, kind: 'memory', dim: false, hot: false }, draggable: false, selectable: false, focusable: false },
    { id: 'lane-t', type: 'lane', position: { x: tx, y: -52 }, data: { label: `Tasks and runs · ${T.length}`, kind: 'task', dim: false, hot: false }, draggable: false, selectable: false, focusable: false },
    ...spread(A, A.length > 1 ? Math.min(90, (H - 40) / (A.length - 1)) : 0, 0),
    ...M.flatMap((n, i) => { const c = Math.floor(i / ROWS), r = i % ROWS; const inCol = Math.min(ROWS, M.length - c * ROWS); const top = (H - (inCol - 1) * memGap) / 2 - 26; return [mk(n, colX(c), top + r * memGap)]; }),
    ...spread(T, T.length > 1 ? Math.min(66, (H - 40) / (T.length - 1)) : 0, tx),
  ];
  const kinds = new Map(g.nodes.map((n) => [n.id, n.kind]));
  const edges: Edge[] = g.edges.filter((e) => kinds.has(e.source) && kinds.has(e.target)).map((e) => {
    const toAgent = kinds.get(e.target) === 'agent';
    const on = !!focus && (e.source === focus || e.target === focus);
    const style = e.kind === 'authored_by' ? { stroke: '#5EEAD4', strokeWidth: on ? 2.2 : 1.5, strokeOpacity: focus && !on ? 0.12 : 0.85 }
      : e.kind === 'read_by' ? { stroke: '#60A5FA', strokeWidth: on ? 1.8 : 1, strokeDasharray: '5 4', strokeOpacity: focus ? (on ? 0.95 : 0.06) : 0.28 }
      : { stroke: '#8E9CAE', strokeWidth: on ? 1.8 : 1.2, strokeDasharray: '1.5 4', strokeOpacity: focus && !on ? 0.1 : 0.7 };
    return { id: e.id, source: e.source, target: e.target, sourceHandle: toAgent ? 'sl' : 'sr', targetHandle: toAgent ? 'tr' : 'tl', style, focusable: false, selectable: false };
  });
  return { nodes, edges };
}

export function KnowledgeMap({ graph, agents, onOpen, height = 520 }: { graph: MemoryGraphDto; agents: AgentDto[]; onOpen: (t: GraphTarget) => void; height?: number }) {
  const [focus, setFocus] = React.useState<string | null>(null);
  const agentMap = React.useMemo(() => new Map(agents.map((a) => [a.id, a])), [agents]);
  const { nodes, edges } = React.useMemo(() => layoutGraph(graph, agentMap, focus), [graph, agentMap, focus]);
  return (
    <div className="nx-kmap relative" style={{ height }}>
      <ReactFlow nodes={nodes} edges={edges} nodeTypes={nodeTypes} fitView fitViewOptions={{ padding: 0.12, maxZoom: 1.1 }} minZoom={0.3} maxZoom={1.6}
        nodesDraggable={false} nodesConnectable={false} elementsSelectable={false} zoomOnScroll={false} preventScrolling={false} panOnScroll={false} proOptions={{ hideAttribution: false }}
        onNodeClick={(_, n) => { if (n.type !== 'lane') onOpen({ kind: n.type as GraphTarget['kind'], id: stripId(n.id) }); }}
        onNodeMouseEnter={(_, n) => { if (n.type !== 'lane') setFocus(n.id); }} onNodeMouseLeave={() => setFocus(null)}
        aria-label="Knowledge map. A text list with the same information follows in the list view.">
        <Background variant={BackgroundVariant.Dots} gap={24} size={1} color="#1b2636" />
        <Controls showInteractive={false} position="bottom-right" />
      </ReactFlow>
    </div>
  );
}

export function MapLegend() {
  const li = 'flex items-center gap-2';
  return (
    <ul className="flex flex-wrap items-center gap-x-5 gap-y-1.5 font-mono text-[10px] uppercase tracking-wider text-muted" aria-label="Legend">
      <li className={li}><svg aria-hidden width="26" height="6"><line x1="0" y1="3" x2="26" y2="3" stroke="#5EEAD4" strokeWidth="2" /></svg>authored by</li>
      <li className={li}><svg aria-hidden width="26" height="6"><line x1="0" y1="3" x2="26" y2="3" stroke="#60A5FA" strokeWidth="1.5" strokeDasharray="5 4" /></svg>read by</li>
      <li className={li}><svg aria-hidden width="26" height="6"><line x1="0" y1="3" x2="26" y2="3" stroke="#8E9CAE" strokeWidth="1.5" strokeDasharray="1.5 4" /></svg>derived in task or run</li>
      {Object.entries(VIS_COLOR).map(([k, c]) => <li key={k} className={li}><span aria-hidden className="h-0.5 w-4" style={{ background: c }} />{k}</li>)}
    </ul>
  );
}
