/**
 * Left-to-right layered auto-layout (Sugiyama-style, simplified):
 *  1. cycles are broken deterministically (DFS back edges are ignored for layering only);
 *  2. longest-path layering (each node sits one layer right of its deepest predecessor);
 *  3. barycenter ordering inside layers with alternating down/up sweeps, keeping the ordering with the fewest crossings;
 *  4. coordinates: one column per layer, nodes stacked and vertically centred per layer.
 * Pure + deterministic: same input order => same output.
 */
export interface LayoutEdge { source: string; target: string }
export interface LayoutOptions {
  nodeWidth?: number;
  nodeHeight?: number | ((id: string) => number);
  /** horizontal gap between columns */
  layerGap?: number;
  /** vertical gap between rows */
  rowGap?: number;
  sweeps?: number;
}

export interface LayeredGraph { layers: string[][]; layerOf: Map<string, number>; ignoredEdges: LayoutEdge[] }

/** Assigns layers + intra-layer order (without coordinates). Exported for tests. */
export function layerGraph(ids: readonly string[], edgesIn: readonly LayoutEdge[], sweeps = 6): LayeredGraph {
  const idSet = new Set(ids);
  const seen = new Set<string>(); const edges: LayoutEdge[] = [];
  for (const e of edgesIn) {
    if (!idSet.has(e.source) || !idSet.has(e.target) || e.source === e.target) continue;
    const k = `${e.source}\u0000${e.target}`; if (seen.has(k)) continue; seen.add(k); edges.push(e);
  }
  const outAll = new Map<string, string[]>(ids.map((i) => [i, []]));
  for (const e of edges) outAll.get(e.source)!.push(e.target);

  // 1. break cycles: iterative DFS, edges into a node on the current stack are "back" edges
  const state = new Map<string, 0 | 1 | 2>(); const back = new Set<string>();
  const dfsOrder = [...ids];
  for (const root of dfsOrder) {
    if (state.get(root)) continue;
    const stack: Array<{ id: string; i: number }> = [{ id: root, i: 0 }]; state.set(root, 1);
    while (stack.length) {
      const top = stack[stack.length - 1]!; const outs = outAll.get(top.id)!;
      if (top.i >= outs.length) { state.set(top.id, 2); stack.pop(); continue; }
      const t = outs[top.i++]!;
      const st = state.get(t);
      if (st === 1) back.add(`${top.id}\u0000${t}`);
      else if (!st) { state.set(t, 1); stack.push({ id: t, i: 0 }); }
    }
  }
  const dag = edges.filter((e) => !back.has(`${e.source}\u0000${e.target}`));
  const ignoredEdges = edges.filter((e) => back.has(`${e.source}\u0000${e.target}`));

  // 2. longest path layering via Kahn
  const preds = new Map<string, string[]>(ids.map((i) => [i, []])); const succs = new Map<string, string[]>(ids.map((i) => [i, []]));
  const indeg = new Map<string, number>(ids.map((i) => [i, 0]));
  for (const e of dag) { preds.get(e.target)!.push(e.source); succs.get(e.source)!.push(e.target); indeg.set(e.target, indeg.get(e.target)! + 1); }
  const layerOf = new Map<string, number>(ids.map((i) => [i, 0]));
  const queue = ids.filter((i) => indeg.get(i) === 0);
  for (let qi = 0; qi < queue.length; qi++) {
    const u = queue[qi]!;
    for (const v of succs.get(u)!) {
      layerOf.set(v, Math.max(layerOf.get(v)!, layerOf.get(u)! + 1));
      indeg.set(v, indeg.get(v)! - 1); if (indeg.get(v) === 0) queue.push(v);
    }
  }
  const maxLayer = ids.length ? Math.max(...layerOf.values()) : 0;
  const layers: string[][] = Array.from({ length: maxLayer + 1 }, () => []);
  for (const id of ids) layers[layerOf.get(id)!]!.push(id);

  // 3. barycenter ordering
  const pos = new Map<string, number>();
  const reindex = () => layers.forEach((l) => l.forEach((id, i) => pos.set(id, i)));
  reindex();
  const crossings = () => {
    let c = 0;
    for (let l = 0; l < layers.length - 1; l++) {
      const es: Array<[number, number]> = [];
      for (const u of layers[l]!) for (const v of succs.get(u)!) if (layerOf.get(v) === l + 1) es.push([pos.get(u)!, pos.get(v)!]);
      for (let i = 0; i < es.length; i++) for (let j = i + 1; j < es.length; j++) {
        const a = es[i]!; const b = es[j]!; if ((a[0] - b[0]) * (a[1] - b[1]) < 0) c++;
      }
    }
    return c;
  };
  const sortLayer = (l: number, neighbours: Map<string, string[]>, adjacent: number) => {
    const bary = new Map<string, number>();
    for (const id of layers[l]!) {
      const ns = neighbours.get(id)!.filter((n) => layerOf.get(n) === adjacent);
      bary.set(id, ns.length ? ns.reduce((s, n) => s + pos.get(n)!, 0) / ns.length : pos.get(id)!);
    }
    layers[l]!.sort((a, b) => (bary.get(a)! - bary.get(b)!) || (pos.get(a)! - pos.get(b)!));
    layers[l]!.forEach((id, i) => pos.set(id, i));
  };
  let best = layers.map((l) => [...l]); let bestC = crossings();
  for (let s = 0; s < sweeps && bestC > 0; s++) {
    if (s % 2 === 0) for (let l = 1; l < layers.length; l++) sortLayer(l, preds, l - 1);
    else for (let l = layers.length - 2; l >= 0; l--) sortLayer(l, succs, l + 1);
    const c = crossings();
    if (c < bestC) { bestC = c; best = layers.map((x) => [...x]); }
  }
  best.forEach((l, i) => { layers[i] = l; }); reindex();
  return { layers, layerOf, ignoredEdges };
}

export function autoLayout(nodes: ReadonlyArray<{ id: string }>, edges: readonly LayoutEdge[], opts: LayoutOptions = {}): Map<string, { x: number; y: number }> {
  const w = opts.nodeWidth ?? 230; const layerGap = opts.layerGap ?? 90; const rowGap = opts.rowGap ?? 36;
  const hOf = (id: string) => (typeof opts.nodeHeight === 'function' ? opts.nodeHeight(id) : opts.nodeHeight ?? 96);
  const { layers } = layerGraph(nodes.map((n) => n.id), edges, opts.sweeps ?? 6);
  const out = new Map<string, { x: number; y: number }>();
  let minY = Infinity;
  const raw: Array<{ id: string; x: number; y: number }> = [];
  layers.forEach((layer, li) => {
    const total = layer.reduce((s, id) => s + hOf(id), 0) + Math.max(0, layer.length - 1) * rowGap;
    let y = -total / 2;
    for (const id of layer) { raw.push({ id, x: li * (w + layerGap), y }); minY = Math.min(minY, y); y += hOf(id) + rowGap; }
  });
  const shift = Number.isFinite(minY) ? -minY : 0;
  for (const r of raw) out.set(r.id, { x: r.x, y: Math.round(r.y + shift) });
  return out;
}
