import * as React from 'react';

/** Identity glyph: accent colour + shape, matching the constellation vocabulary. Decorative; the name is always rendered alongside. */
export function AgentGlyph({ shape, accent, size = 28, filled = true, className }: { shape?: string; accent?: string; size?: number; filled?: boolean; className?: string }) {
  const c = accent ?? '#5EEAD4';
  const r = 10;
  const fill = filled ? `${c}33` : 'none';
  const p = { fill, stroke: c, strokeWidth: 1.5, strokeLinejoin: 'round' as const };
  const pts = (a: Array<[number, number]>) => a.map(([x, y]) => `${x * r},${y * r}`).join(' ');
  let body: React.ReactNode;
  switch (shape) {
    case 'octahedron': body = <polygon {...p} points={pts([[0, -1], [0.78, 0], [0, 1], [-0.78, 0]])} />; break;
    case 'dodecahedron': body = <polygon {...p} points={pts([[0, -1], [0.95, -0.31], [0.59, 0.81], [-0.59, 0.81], [-0.95, -0.31]])} />; break;
    case 'tetrahedron': body = <polygon {...p} points={pts([[0, -1], [0.9, 0.7], [-0.9, 0.7]])} />; break;
    case 'box': body = <rect {...p} x={-r * 0.72} y={-r * 0.72} width={r * 1.44} height={r * 1.44} transform="rotate(18)" />; break;
    case 'torus': body = <g><circle {...p} r={r * 0.95} /><circle r={r * 0.4} fill="#090C12" stroke={c} strokeWidth={1.3} /></g>; break;
    case 'torusknot': body = <g {...p}><ellipse rx={r} ry={r * 0.5} transform="rotate(-30)" /><ellipse rx={r} ry={r * 0.5} transform="rotate(30)" /><ellipse rx={r} ry={r * 0.5} transform="rotate(90)" /></g>; break;
    case 'conestack': body = <g {...p}><polygon points={pts([[0, -1], [0.38, -0.45], [-0.38, -0.45]])} /><polygon points={pts([[0, -0.5], [0.62, 0.2], [-0.62, 0.2]])} /><polygon points={pts([[0, 0], [0.9, 0.95], [-0.9, 0.95]])} /></g>; break;
    default: body = <polygon {...p} points={pts([[0, -1], [0.87, -0.5], [0.87, 0.5], [0, 1], [-0.87, 0.5], [-0.87, -0.5]])} />;
  }
  return <svg aria-hidden viewBox="-12 -12 24 24" width={size} height={size} className={className}>{body}</svg>;
}
