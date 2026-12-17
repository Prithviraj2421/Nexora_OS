export interface ConnLike { source: string | null; target: string | null; sourceHandle?: string | null }
export interface NodeLike { id: string; type: string }
export interface EdgeLike { source: string; target: string; sourceHandle?: string | null }

/** True when adding source -> target would close a cycle (i.e. `source` is already reachable from `target`). */
export function wouldCreateCycle(edges: readonly EdgeLike[], source: string, target: string): boolean {
  if (source === target) return true;
  const out = new Map<string, string[]>();
  for (const e of edges) { const l = out.get(e.source); if (l) l.push(e.target); else out.set(e.source, [e.target]); }
  const seen = new Set<string>([target]); const stack = [target];
  while (stack.length) {
    const u = stack.pop()!;
    for (const v of out.get(u) ?? []) { if (v === source) return true; if (!seen.has(v)) { seen.add(v); stack.push(v); } }
  }
  return false;
}

export type ConnectionCheck = { ok: true } | { ok: false; reason: string };

/** Editor-side connection rules; the server re-validates with validateGraph (authoritative). */
export function checkConnection(conn: ConnLike, nodes: readonly NodeLike[], edges: readonly EdgeLike[]): ConnectionCheck {
  if (!conn.source || !conn.target) return { ok: false, reason: 'Incomplete connection' };
  const src = nodes.find((n) => n.id === conn.source); const dst = nodes.find((n) => n.id === conn.target);
  if (!src || !dst) return { ok: false, reason: 'Unknown node' };
  if (conn.source === conn.target) return { ok: false, reason: 'A node cannot connect to itself' };
  if (src.type === 'end') return { ok: false, reason: 'End nodes have no outputs' };
  if (dst.type === 'start') return { ok: false, reason: 'Start nodes have no inputs' };
  const h = conn.sourceHandle ?? null;
  if (src.type === 'conditional') { if (h !== 'true' && h !== 'false') return { ok: false, reason: 'Conditional outputs must be "true" or "false"' }; }
  else if (h !== null) return { ok: false, reason: 'Only conditional nodes have named outputs' };
  if (edges.some((e) => e.source === conn.source && e.target === conn.target && (e.sourceHandle ?? null) === h)) return { ok: false, reason: 'These nodes are already connected' };
  if (wouldCreateCycle(edges, conn.source, conn.target)) return { ok: false, reason: 'This connection would create a cycle' };
  return { ok: true };
}
