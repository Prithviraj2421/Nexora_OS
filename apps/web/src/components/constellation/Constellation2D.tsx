'use client';

import { useMemo } from 'react';
import type { ConstellationAgent } from './types';
import type { ReplayState } from '@nexora/contracts';
import { BUDGET_TONE_COLOR, activePathAgents, agentLinks, agentVisual, coreState, linkKey, visibleHandoffs } from './derive';
import { computeLayout, projectTopDown } from './layout';

const W = 880; const H = 560; const CX = W / 2; const CY = H / 2 + 6; const RX = 340; const RY = 190;

function Glyph({ shape, r, fill, stroke }: { shape: string; r: number; fill: string; stroke: string }) {
  const p = { fill, stroke, strokeWidth: 1.6, strokeLinejoin: 'round' as const };
  const pts = (a: Array<[number, number]>) => a.map(([x, y]) => `${x * r},${y * r}`).join(' ');
  switch (shape) {
    case 'octahedron': return <polygon {...p} points={pts([[0, -1], [0.78, 0], [0, 1], [-0.78, 0]])} />;
    case 'dodecahedron': return <polygon {...p} points={pts([[0, -1], [0.95, -0.31], [0.59, 0.81], [-0.59, 0.81], [-0.95, -0.31]])} />;
    case 'tetrahedron': return <polygon {...p} points={pts([[0, -1], [0.9, 0.7], [-0.9, 0.7]])} />;
    case 'box': return <rect {...p} x={-r * 0.72} y={-r * 0.72} width={r * 1.44} height={r * 1.44} transform="rotate(18)" />;
    case 'torus': return <g><circle {...p} r={r * 0.95} /><circle r={r * 0.4} fill="#090C12" stroke={stroke} strokeWidth={1.4} /></g>;
    case 'torusknot': return <g {...p}><ellipse rx={r} ry={r * 0.5} transform="rotate(-30)" /><ellipse rx={r} ry={r * 0.5} transform="rotate(30)" /><ellipse rx={r} ry={r * 0.5} transform="rotate(90)" /></g>;
    case 'conestack': return <g {...p}><polygon points={pts([[0, -1], [0.38, -0.45], [-0.38, -0.45]])} /><polygon points={pts([[0, -0.5], [0.62, 0.2], [-0.62, 0.2]])} /><polygon points={pts([[0, 0], [0.9, 0.95], [-0.9, 0.95]])} /></g>;
    default: return <polygon {...p} points={pts([[0, -1], [0.87, -0.5], [0.87, 0.5], [0, 1], [-0.87, 0.5], [-0.87, -0.5]])} />;
  }
}

/** Accessible SVG rendering carrying the same information as the WebGL scene (state, handoffs, budget arc, selection). */
export default function Constellation2D({ agents, replay, selectedAgentId, onSelectAgent, reducedMotion = false, mode, followPath }: {
  agents: ConstellationAgent[]; replay: ReplayState; selectedAgentId: string | null; onSelectAgent: (id: string | null) => void; reducedMotion?: boolean; mode: 'live' | 'replay'; followPath: boolean;
}) {
  const layout = useMemo(() => computeLayout(agents), [agents]);
  const proj = useMemo(() => projectTopDown(layout), [layout]);
  const at = (id: string) => { const p = proj.get(id); return p ? { x: CX + p.x * RX, y: CY + p.y * RY } : null; };
  const known = useMemo(() => new Set(agents.map((a) => a.id)), [agents]);
  const core = coreState(replay);
  const path = useMemo(() => activePathAgents(replay), [replay]);
  const handoffs = visibleHandoffs(replay, known);
  const links = useMemo(() => agentLinks(replay), [replay]);
  const R = 24;

  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="h-full w-full select-none" role="group" aria-label={`Agent constellation, ${agents.length} agents, ${core.label}${mode === 'replay' ? ', replay mode' : ''}`} onClick={() => onSelectAgent(null)}>
      <defs>
        <pattern id="c2d-grid" width="40" height="40" patternUnits="userSpaceOnUse"><path d="M40 0H0V40" fill="none" stroke="#233041" strokeWidth="0.6" opacity="0.55" /></pattern>
        <radialGradient id="c2d-fade" cx="50%" cy="50%" r="60%"><stop offset="40%" stopColor="#090C12" stopOpacity="0" /><stop offset="100%" stopColor="#090C12" stopOpacity="1" /></radialGradient>
      </defs>
      <rect width={W} height={H} fill="#090C12" />
      <rect width={W} height={H} fill="url(#c2d-grid)" />
      <rect width={W} height={H} fill="url(#c2d-fade)" />
      {[0.55, 1, 1.32].map((k) => <ellipse key={k} cx={CX} cy={CY} rx={RX * k * 0.95} ry={RY * k * 0.95} fill="none" stroke="#26405a" strokeDasharray="6 8" strokeWidth="1" opacity="0.7" />)}

      {/* core links */}
      {agents.map((a) => { const p = at(a.id); if (!p) return null; const v = agentVisual(a, replay); const lit = followPath && path.agents.has(a.id);
        return <line key={`cl-${a.id}`} x1={CX} y1={CY} x2={p.x} y2={p.y} stroke={lit ? '#5EEAD4' : v.state === 'idle' ? '#2a3d54' : v.color} strokeWidth={lit ? 2 : 1.2} opacity={v.dimmed ? 0.4 : 0.9} />; })}
      {/* agent->agent links from the workflow graph */}
      {links.map((l) => { const A = at(l.from); const B = at(l.to); if (!A || !B) return null;
        const lit = path.pairs.has(linkKey(l.from, l.to)) && (followPath || replay.activeHandoffs.some((h) => h.fromAgentId === l.from && h.toAgentId === l.to));
        return <line key={`al-${l.from}-${l.to}`} x1={A.x} y1={A.y} x2={B.x} y2={B.y} stroke={lit ? '#5EEAD4' : '#25456b'} strokeWidth={lit ? 2.2 : 1.1} strokeDasharray={lit ? '8 6' : undefined}>
          {lit && !reducedMotion && <animate attributeName="stroke-dashoffset" from="28" to="0" dur="1.1s" repeatCount="indefinite" />}
        </line>; })}
      {/* handoff particles along the real from->to link */}
      {handoffs.map((h) => { const A = h.fromAgentId ? at(h.fromAgentId) : { x: CX, y: CY }; const B = h.toAgentId ? at(h.toAgentId) : { x: CX, y: CY }; if (!A || !B) return null;
        return [0, 1, 2, 3].map((i) => reducedMotion
          ? <circle key={`${h.handoffId}-${i}`} cx={A.x + (B.x - A.x) * ((i + 0.5) / 4)} cy={A.y + (B.y - A.y) * ((i + 0.5) / 4)} r={3.2} fill="#9CC8FF" />
          : <circle key={`${h.handoffId}-${i}`} r={3.4} fill="#9CC8FF"><animateMotion dur="1.8s" begin={`${-i * 0.45}s`} repeatCount="indefinite" path={`M${A.x},${A.y} L${B.x},${B.y}`} /></circle>); })}

      {/* core */}
      <g aria-hidden="true">
        <polygon points={`${CX},${CY - 46} ${CX + 40},${CY - 23} ${CX + 40},${CY + 23} ${CX},${CY + 46} ${CX - 40},${CY + 23} ${CX - 40},${CY - 23}`} fill="none" stroke={core.color} strokeWidth="1.4" opacity="0.7" />
        <polygon points={`${CX},${CY - 24} ${CX + 21},${CY - 12} ${CX + 21},${CY + 12} ${CX},${CY + 24} ${CX - 21},${CY + 12} ${CX - 21},${CY - 12}`} fill="#0d1a26" stroke={core.color} strokeWidth="1.6">
          {core.pulsing && !reducedMotion && <animate attributeName="opacity" values="1;0.55;1" dur="2.4s" repeatCount="indefinite" />}
        </polygon>
        <text x={CX} y={CY + 66} textAnchor="middle" className="fill-muted font-mono" fontSize="11" letterSpacing="1.2">ORCHESTRATION CORE · {core.label.toUpperCase()}</text>
      </g>

      {agents.map((a) => {
        const p = at(a.id); if (!p) return null; const v = agentVisual(a, replay); const sel = a.id === selectedAgentId;
        const circ = 2 * Math.PI * (R + 11); const arc = Math.max(0.002, v.budgetRatio) * circ;
        const followDim = followPath && path.agents.size > 0 && !path.agents.has(a.id); const op = v.dimmed || followDim ? 0.5 : 1;
        const stroke = v.state === 'idle' ? a.accent : v.color;
        return (
          <g key={a.id} transform={`translate(${p.x},${p.y})`} opacity={op} role="button" tabIndex={0} aria-pressed={sel}
            aria-label={`${a.name}, ${a.role}. ${v.label}. Budget ${Math.round(v.budgetRatio * 100)} percent used.${a.currentTaskTitle ? ` Task: ${a.currentTaskTitle}.` : ''}`}
            onClick={(e) => { e.stopPropagation(); onSelectAgent(a.id); }}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelectAgent(a.id); } }} style={{ cursor: 'pointer', outline: 'none' }}>
            <circle r={R + 20} fill="transparent" />
            {sel && <circle r={R + 18} fill="none" stroke="#E8EEF5" strokeWidth="1" strokeDasharray="3 5" />}
            {/* budget arc: used vs limit */}
            <circle r={R + 11} fill="none" stroke="#233041" strokeWidth="3" />
            <circle r={R + 11} fill="none" stroke={BUDGET_TONE_COLOR[v.budgetTone]} strokeWidth="3" strokeDasharray={`${arc} ${circ}`} transform="rotate(-90)" strokeLinecap="butt" />
            {v.state === 'running' && <circle r={R + 4} fill="none" stroke="#5EEAD4" strokeWidth="1.6" strokeDasharray="10 8">{!reducedMotion && <animateTransform attributeName="transform" type="rotate" from="0" to="360" dur="4s" repeatCount="indefinite" />}</circle>}
            {v.state === 'handoff' && <circle r={R + 4} fill="none" stroke="#60A5FA" strokeWidth="1.8" strokeDasharray="3 5" />}
            {v.state === 'budget_blocked' && <circle r={R + 5} fill="none" stroke="#F87171" strokeWidth="2.4" />}
            {v.state === 'completed' && v.freshness > 0 && <circle r={R + 6 + (1 - v.freshness) * 8} fill="none" stroke="#4ADE80" strokeWidth="2" opacity={0.2 + v.freshness * 0.8} />}
            <Glyph shape={a.shape} r={R * 0.78} fill={`${a.accent}33`} stroke={stroke} />
            {v.state === 'awaiting_approval' && <g transform={`translate(0,${-(R + 26)})`}><polygon points="0,-9 8,0 0,9 -8,0" fill="#FBBF24" /><rect x="-2.5" y="-4" width="1.8" height="8" fill="#090C12" /><rect x="0.7" y="-4" width="1.8" height="8" fill="#090C12" /></g>}
            {v.state === 'failed' && <g transform={`translate(0,${-(R + 24)})`} stroke="#F87171" strokeWidth="3" strokeLinecap="round"><path d="M-7,-7 L7,7 M7,-7 L-7,7" /></g>}
            <text y={R + 30} textAnchor="middle" className="fill-text font-mono" fontSize="11.5">{a.name}</text>
            <text y={R + 44} textAnchor="middle" fontSize="10" className="font-mono" fill={v.color}>{v.label.toUpperCase()}</text>
          </g>
        );
      })}
      {agents.length === 0 && <text x={CX} y={CY + 90} textAnchor="middle" className="fill-muted" fontSize="13">No agents yet. Create one to populate the constellation.</text>}
    </svg>
  );
}

export { Constellation2D };
