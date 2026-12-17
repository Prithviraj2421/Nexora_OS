import { describe, it, expect } from 'vitest';
import { WorkflowGraphSchema, type StepStatus, type WorkflowGraph } from '@nexora/contracts';
import { computeReadySteps, descendants, evaluateCondition, workAncestors, type StepStateMap } from './ready';

const pos = { x: 0, y: 0 };
const AG = '11111111-1111-4111-8111-111111111111';
const task = (id: string, agentId = AG) => ({ id, type: 'agent_task', position: pos, data: { routing: 'manual', agentId, title: id, instructions: '' } });
const E = (s: string, t: string, h?: 'true' | 'false') => ({ id: `${s}-${t}${h ?? ''}`, source: s, target: t, ...(h ? { sourceHandle: h } : {}) });
const graph = (nodes: unknown[], edges: unknown[]): WorkflowGraph => WorkflowGraphSchema.parse({ nodes, edges });
const st = (m: Record<string, StepStatus | [StepStatus, 'true' | 'false']>): StepStateMap =>
  Object.fromEntries(Object.entries(m).map(([k, v]) => [k, Array.isArray(v) ? { status: v[0], branch: v[1] } : { status: v }]));
const START = { id: 'start', type: 'start', position: pos, data: { inputVariables: [] } };
const END = { id: 'end', type: 'end', position: pos, data: {} };
const PAR = (max = 3) => ({ id: 'par', type: 'parallel', position: pos, data: { maxConcurrency: max } });
const COND = { id: 'cond', type: 'conditional', position: pos, data: { condition: { source: 'variable', ref: 'mode', op: 'eq', value: 'deep' } } };

describe('computeReadySteps', () => {
  const seq = graph([START, task('a'), task('b'), END], [E('start', 'a'), E('a', 'b'), E('b', 'end')]);

  it('the start node (no parents) is ready first; children wait', () => {
    expect(computeReadySteps(seq, st({ start: 'pending', a: 'pending', b: 'pending', end: 'pending' }))).toEqual({ ready: ['start'], skip: [] });
  });
  it('a node is ready only when its parent is completed', () => {
    expect(computeReadySteps(seq, st({ start: 'completed', a: 'running', b: 'pending', end: 'pending' })).ready).toEqual([]);
    expect(computeReadySteps(seq, st({ start: 'completed', a: 'completed', b: 'pending', end: 'pending' })).ready).toEqual(['b']);
  });
  it('a failed or cancelled parent BLOCKS the child (neither ready nor skipped)', () => {
    for (const s of ['failed', 'cancelled'] as const) expect(computeReadySteps(seq, st({ start: 'completed', a: s, b: 'pending', end: 'pending' }))).toEqual({ ready: [], skip: [] });
  });
  it('only pending nodes are considered', () => {
    expect(computeReadySteps(seq, st({ start: 'completed', a: 'ready', b: 'pending', end: 'pending' })).ready).toEqual([]);
  });

  const fan = graph([START, PAR(2), task('x'), task('y'), task('z'), task('m'), END],
    [E('start', 'par'), E('par', 'x'), E('par', 'y'), E('par', 'z'), E('x', 'm'), E('y', 'm'), E('z', 'm'), E('m', 'end')]);
  it('parallel fan-out readies children up to maxConcurrency, the rest wait', () => {
    const r = computeReadySteps(fan, st({ start: 'completed', par: 'completed', x: 'pending', y: 'pending', z: 'pending', m: 'pending', end: 'pending' }));
    expect(r.ready).toEqual(['x', 'y']);
  });
  it('a slot frees up when a branch completes', () => {
    const r = computeReadySteps(fan, st({ start: 'completed', par: 'completed', x: 'completed', y: 'running', z: 'pending', m: 'pending', end: 'pending' }));
    expect(r.ready).toEqual(['z']);
    const none = computeReadySteps(fan, st({ start: 'completed', par: 'completed', x: 'running', y: 'running', z: 'pending', m: 'pending', end: 'pending' }));
    expect(none.ready).toEqual([]);
  });
  it('merge waits for ALL parents (non-skipped) and fires once the last completes', () => {
    expect(computeReadySteps(fan, st({ start: 'completed', par: 'completed', x: 'completed', y: 'completed', z: 'running', m: 'pending', end: 'pending' })).ready).toEqual([]);
    expect(computeReadySteps(fan, st({ start: 'completed', par: 'completed', x: 'completed', y: 'completed', z: 'completed', m: 'pending', end: 'pending' })).ready).toEqual(['m']);
  });
  it('merge ignores SKIPPED parents but needs at least one completed', () => {
    expect(computeReadySteps(fan, st({ start: 'completed', par: 'completed', x: 'completed', y: 'skipped', z: 'skipped', m: 'pending', end: 'pending' })).ready).toEqual(['m']);
    const all = computeReadySteps(fan, st({ start: 'completed', par: 'completed', x: 'skipped', y: 'skipped', z: 'skipped', m: 'pending', end: 'pending' }));
    expect(all).toEqual({ ready: [], skip: ['m'] });
  });

  const branch = graph([START, COND, task('t'), task('f'), task('join'), END],
    [E('start', 'cond'), E('cond', 't', 'true'), E('cond', 'f', 'false'), E('t', 'join'), E('f', 'join'), E('join', 'end')]);
  it('conditional: only the branch taken is ready, the other is skipped', () => {
    const base = { start: 'completed' as const, t: 'pending' as const, f: 'pending' as const, join: 'pending' as const, end: 'pending' as const };
    expect(computeReadySteps(branch, st({ ...base, cond: ['completed', 'true'] }))).toEqual({ ready: ['t'], skip: ['f'] });
    expect(computeReadySteps(branch, st({ ...base, cond: ['completed', 'false'] }))).toEqual({ ready: ['f'], skip: ['t'] });
  });
  it('conditional join: runs when the taken branch completed even though the other was skipped; cascading skips are found over passes', () => {
    expect(computeReadySteps(branch, st({ start: 'completed', cond: ['completed', 'true'], t: 'completed', f: 'skipped', join: 'pending', end: 'pending' })).ready).toEqual(['join']);
    const g = graph([START, COND, task('t'), task('t2'), END], [E('start', 'cond'), E('cond', 't', 'true'), E('cond', 'end', 'false'), E('t', 't2'), E('t2', 'end')]);
    const p1 = computeReadySteps(g, st({ start: 'completed', cond: ['completed', 'false'], t: 'pending', t2: 'pending', end: 'pending' }));
    expect(p1).toEqual({ ready: [], skip: ['t'] }); // end still waits for t2 to resolve
    const p2 = computeReadySteps(g, st({ start: 'completed', cond: ['completed', 'false'], t: 'skipped', t2: 'pending', end: 'pending' }));
    expect(p2).toEqual({ ready: [], skip: ['t2'] });
    expect(computeReadySteps(g, st({ start: 'completed', cond: ['completed', 'false'], t: 'skipped', t2: 'skipped', end: 'pending' })).ready).toEqual(['end']);
  });
  it('per-agent maxConcurrency caps simultaneously ready steps of one agent', () => {
    const g = graph([START, PAR(8), task('a1', AG), task('a2', AG), task('a3', AG), END], [E('start', 'par'), E('par', 'a1'), E('par', 'a2'), E('par', 'a3'), E('a1', 'end'), E('a2', 'end'), E('a3', 'end')]);
    const s = st({ start: 'completed', par: 'completed', a1: 'pending', a2: 'pending', a3: 'pending', end: 'pending' });
    const agentOf = { a1: AG, a2: AG, a3: AG };
    expect(computeReadySteps(g, s, { agentOf, agentMaxConcurrency: { [AG]: 2 } }).ready).toEqual(['a1', 'a2']);
    expect(computeReadySteps(g, { ...s, a1: { status: 'running' } }, { agentOf, agentMaxConcurrency: { [AG]: 2 } }).ready).toEqual(['a2']);
    expect(computeReadySteps(g, { ...s, a1: { status: 'running' }, a2: { status: 'ready' } }, { agentOf, agentMaxConcurrency: { [AG]: 2 } }).ready).toEqual([]);
  });
});

describe('graph helpers', () => {
  const g = graph([START, PAR(), task('x'), task('y'), task('m'), END], [E('start', 'par'), E('par', 'x'), E('par', 'y'), E('x', 'm'), E('y', 'm'), E('m', 'end')]);
  it('workAncestors looks through control nodes', () => {
    expect(workAncestors(g, 'm')).toEqual(['x', 'y']);
    expect(workAncestors(g, 'x')).toEqual([]);
    expect(workAncestors(g, 'end')).toEqual(['m']);
  });
  it('descendants is transitive and excludes the node itself', () => {
    expect([...descendants(g, 'par')].sort()).toEqual(['end', 'm', 'x', 'y']);
  });
});

describe('evaluateCondition', () => {
  const ctx = { inputs: { mode: 'Deep ', n: '7' }, outputs: { r: { text: 't', data: { score: 8, verdict: 'Approve', tags: ['a', 'B'], nested: { v: 'x' } } } } as Record<string, unknown> };
  const c = (o: Record<string, unknown>) => ({ source: 'step_output', ref: 'r', op: 'eq', ...o }) as never;
  it('compares strings case-insensitively and trimmed', () => {
    expect(evaluateCondition({ source: 'variable', ref: 'mode', op: 'eq', value: 'deep' }, ctx)).toBe(true);
    expect(evaluateCondition({ source: 'variable', ref: 'mode', op: 'neq', value: 'deep' }, ctx)).toBe(false);
  });
  it('reads step output paths directly or under data', () => {
    expect(evaluateCondition(c({ path: 'data.verdict', value: 'approve' }), ctx)).toBe(true);
    expect(evaluateCondition(c({ path: 'verdict', value: 'approve' }), ctx)).toBe(true);
    expect(evaluateCondition(c({ path: 'nested.v', value: 'x' }), ctx)).toBe(true);
  });
  it('numeric comparisons need numeric operands', () => {
    expect(evaluateCondition(c({ path: 'score', op: 'gt', value: 5 }), ctx)).toBe(true);
    expect(evaluateCondition(c({ path: 'score', op: 'lt', value: 5 }), ctx)).toBe(false);
    expect(evaluateCondition({ source: 'variable', ref: 'n', op: 'gt', value: 6 }, ctx)).toBe(true);
    expect(evaluateCondition(c({ path: 'verdict', op: 'gt', value: 1 }), ctx)).toBe(false);
  });
  it('contains works on strings and arrays; exists on presence', () => {
    expect(evaluateCondition(c({ path: 'verdict', op: 'contains', value: 'PPRO' }), ctx)).toBe(true);
    expect(evaluateCondition(c({ path: 'tags', op: 'contains', value: 'b' }), ctx)).toBe(true);
    expect(evaluateCondition(c({ path: 'score', op: 'exists' }), ctx)).toBe(true);
    expect(evaluateCondition(c({ path: 'nope', op: 'exists' }), ctx)).toBe(false);
  });
  it('missing sources evaluate false (eq) / true (neq) instead of throwing', () => {
    expect(evaluateCondition({ source: 'variable', ref: 'absent', op: 'eq', value: 'x' }, ctx)).toBe(false);
    expect(evaluateCondition({ source: 'variable', ref: 'absent', op: 'neq', value: 'x' }, ctx)).toBe(true);
    expect(evaluateCondition({ source: 'step_output', ref: 'ghost', op: 'exists' }, ctx)).toBe(false);
  });
});
