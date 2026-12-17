import * as React from 'react';
import type { WorkflowGraph } from '@nexora/contracts';
import { NODE_META } from '@/components/studio/nodeMeta';

/** Static schematic of a workflow graph (positions scaled to fit). Decorative: parent supplies the text description. */
export function GraphGlyph({ graph, className, height = 96, highlight }: { graph: WorkflowGraph; className?: string; height?: number; highlight?: string | null }) {
  const nodes = graph.nodes;
  if (nodes.length === 0) return null;
  const xs = nodes.map((n) => n.position.x), ys = nodes.map((n) => n.position.y);
  const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
  const W = 560, H = height, pad = 14;
  const sx = maxX > minX ? (W - pad * 2) / (maxX - minX) : 0, sy = maxY > minY ? (H - pad * 2) / (maxY - minY) : 0;
  const pos = new Map(nodes.map((n) => [n.id, { x: maxX > minX ? pad + (n.position.x - minX) * sx : W / 2, y: maxY > minY ? pad + (n.position.y - minY) * sy : H / 2 }]));
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className={className} preserveAspectRatio="xMidYMid meet" aria-hidden focusable="false">
      {graph.edges.map((e) => { const a = pos.get(e.source), b = pos.get(e.target); if (!a || !b) return null; const mx = (a.x + b.x) / 2; return <path key={e.id} d={`M${a.x},${a.y} C${mx},${a.y} ${mx},${b.y} ${b.x},${b.y}`} fill="none" stroke="#33455C" strokeWidth="1.3" />; })}
      {nodes.map((n) => { const p = pos.get(n.id)!; const c = NODE_META[n.type].color; const hl = highlight === n.id;
        return <g key={n.id} transform={`translate(${p.x} ${p.y})`}>
          {n.type === 'conditional' ? <rect x="-6" y="-6" width="12" height="12" transform="rotate(45)" fill="#090C12" stroke={c} strokeWidth="1.6" />
            : n.type === 'approval' ? <path d="M0 -8 L7 -4 V3 L0 8 L-7 3 V-4Z" fill="#090C12" stroke={c} strokeWidth="1.6" />
            : n.type === 'start' || n.type === 'end' ? <circle r="5" fill={c} fillOpacity={n.type === 'start' ? 1 : 0.35} stroke={c} strokeWidth="1.4" />
            : <rect x="-7" y="-5" width="14" height="10" rx="1" fill="#090C12" stroke={c} strokeWidth="1.6" />}
          {hl && <circle r="12" fill="none" stroke="#5EEAD4" strokeDasharray="2 2" />}
        </g>; })}
    </svg>
  );
}
