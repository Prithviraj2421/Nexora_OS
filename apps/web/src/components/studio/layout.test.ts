import { describe, expect, it } from 'vitest';
import { autoLayout, layerGraph } from './layout';

const E = (s: string, t: string) => ({ source: s, target: t });

describe('layerGraph', () => {
  it('uses longest-path layering (skip edges do not pull a node left)', () => {
    // a -> b -> c -> d  and a shortcut a -> d ; d must still be in layer 3
    const g = layerGraph(['a', 'b', 'c', 'd'], [E('a', 'b'), E('b', 'c'), E('c', 'd'), E('a', 'd')]);
    expect([...['a', 'b', 'c', 'd'].map((i) => g.layerOf.get(i))]).toEqual([0, 1, 2, 3]);
  });

  it('puts every child strictly right of all of its parents in a diamond', () => {
    const g = layerGraph(['s', 'x', 'y', 'e'], [E('s', 'x'), E('s', 'y'), E('x', 'e'), E('y', 'e')]);
    expect(g.layerOf.get('s')).toBe(0);
    expect(g.layerOf.get('x')).toBe(1); expect(g.layerOf.get('y')).toBe(1);
    expect(g.layerOf.get('e')).toBe(2);
    expect(g.layers[1]!.sort()).toEqual(['x', 'y']);
  });

  it('places disconnected nodes in layer 0 and ignores dangling / self edges', () => {
    const g = layerGraph(['a', 'b', 'z'], [E('a', 'b'), E('a', 'missing'), E('b', 'b')]);
    expect(g.layerOf.get('z')).toBe(0);
    expect(g.layerOf.get('b')).toBe(1);
  });

  it('tolerates cycles by ignoring DFS back edges (editing state may be invalid)', () => {
    const g = layerGraph(['a', 'b', 'c'], [E('a', 'b'), E('b', 'c'), E('c', 'a')]);
    expect(g.ignoredEdges).toHaveLength(1);
    expect(g.layerOf.get('a')).toBe(0); expect(g.layerOf.get('b')).toBe(1); expect(g.layerOf.get('c')).toBe(2);
  });

  it('reduces crossings with barycenter ordering', () => {
    // initial order p,q / r,s would cross (p->s, q->r); barycenter must swap to zero crossings
    const ids = ['p', 'q', 'r', 's'];
    const g = layerGraph(ids, [E('p', 's'), E('q', 'r')]);
    const l0 = g.layers[0]!; const l1 = g.layers[1]!;
    const crossing = (l0.indexOf('p') - l0.indexOf('q')) * (l1.indexOf('s') - l1.indexOf('r')) < 0;
    expect(crossing).toBe(false);
  });

  it('is deterministic', () => {
    const ids = ['a', 'b', 'c', 'd', 'e']; const es = [E('a', 'c'), E('b', 'c'), E('c', 'd'), E('c', 'e')];
    expect(layerGraph(ids, es).layers).toEqual(layerGraph(ids, es).layers);
  });
});

describe('autoLayout', () => {
  const nodes = ['start', 'par', 'r', 'w', 'cond', 'ok', 'bad', 'end'].map((id) => ({ id }));
  const edges = [E('start', 'par'), E('par', 'r'), E('par', 'w'), E('r', 'cond'), E('w', 'cond'), E('cond', 'ok'), E('cond', 'bad'), E('ok', 'end'), E('bad', 'end')];

  it('returns a position for every node, with x increasing along edges', () => {
    const pos = autoLayout(nodes, edges, { nodeWidth: 200, layerGap: 80 });
    expect(pos.size).toBe(nodes.length);
    for (const e of edges) expect(pos.get(e.target)!.x).toBeGreaterThan(pos.get(e.source)!.x);
    expect(pos.get('par')!.x - pos.get('start')!.x).toBe(280);
  });

  it('never overlaps two nodes of the same layer and keeps coordinates non-negative', () => {
    const h = 100; const gap = 30;
    const pos = autoLayout(nodes, edges, { nodeHeight: h, rowGap: gap });
    const byX = new Map<number, number[]>();
    for (const p of pos.values()) { expect(p.y).toBeGreaterThanOrEqual(0); byX.set(p.x, [...(byX.get(p.x) ?? []), p.y].sort((a, b) => a - b)); }
    for (const ys of byX.values()) for (let i = 1; i < ys.length; i++) expect(ys[i]! - ys[i - 1]!).toBeGreaterThanOrEqual(h + gap);
  });

  it('handles empty input', () => { expect(autoLayout([], []).size).toBe(0); });
});
