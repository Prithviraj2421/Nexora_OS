import type { ConstellationAgent } from './types';

export interface Vec3 { x: number; y: number; z: number }
export interface Layout { positions: Map<string, Vec3>; hubId: string | null; radius: number }

export const isManager = (a: Pick<ConstellationAgent, 'role' | 'name'>) => /manager|orchestrat|lead|coordinator/i.test(a.role);

/**
 * Deterministic spatial layout by index (no randomness, stable for a given ordered agent list):
 *  - the first manager sits at a core-adjacent hub (in front of the core, slightly raised);
 *  - every other agent sits on a gently undulating ring (helix-like 3-step height pattern) around the core.
 */
export function computeLayout(agents: readonly ConstellationAgent[]): Layout {
  const positions = new Map<string, Vec3>();
  const hub = agents.find(isManager) ?? null;
  const rest = agents.filter((a) => a !== hub);
  const n = rest.length;
  const radius = Math.max(5.2, 3.2 + n * 0.62);
  if (hub) positions.set(hub.id, { x: 0, y: 0.9, z: 3.1 });
  rest.forEach((a, i) => {
    // start at the back-left so the hub (front) never overlaps; offset keeps ring symmetric for any n
    const ang = Math.PI * 0.75 + (i / Math.max(1, n)) * Math.PI * 2;
    const y = ((i % 3) - 1) * 0.85;
    positions.set(a.id, { x: Math.cos(ang) * radius, y, z: Math.sin(ang) * radius * 0.82 });
  });
  return { positions, hubId: hub?.id ?? null, radius };
}

/** Top-down projection for the 2D fallback: normalised to [-1,1] on both axes (aspect corrected by caller). */
export function projectTopDown(layout: Layout): Map<string, { x: number; y: number }> {
  const out = new Map<string, { x: number; y: number }>();
  const r = layout.radius;
  for (const [id, p] of layout.positions) out.set(id, { x: p.x / r, y: (p.z - 0.5) / (r * 0.82) });
  return out;
}
