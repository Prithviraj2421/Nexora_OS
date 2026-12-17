import { describe, expect, it } from 'vitest';
import { checkConnection, wouldCreateCycle } from './connect';
import { createHistory, commit, undo, redo, canUndo, canRedo } from './history';

const nodes = [{ id: 's', type: 'start' }, { id: 'a', type: 'agent_task' }, { id: 'c', type: 'conditional' }, { id: 'b', type: 'agent_task' }, { id: 'e', type: 'end' }];
const edges = [{ source: 's', target: 'a' }, { source: 'a', target: 'c' }, { source: 'c', target: 'b', sourceHandle: 'true' }];

describe('connection validation', () => {
  it('rejects self loops, edges into start, edges out of end, and unknown nodes', () => {
    expect(checkConnection({ source: 'a', target: 'a' }, nodes, edges).ok).toBe(false);
    expect(checkConnection({ source: 'b', target: 's' }, nodes, edges)).toMatchObject({ ok: false, reason: expect.stringContaining('Start') });
    expect(checkConnection({ source: 'e', target: 'a' }, nodes, edges).ok).toBe(false);
    expect(checkConnection({ source: 'zz', target: 'a' }, nodes, edges).ok).toBe(false);
  });
  it('requires true/false handles on conditionals and forbids handles elsewhere', () => {
    expect(checkConnection({ source: 'c', target: 'e' }, nodes, edges).ok).toBe(false);
    expect(checkConnection({ source: 'c', target: 'e', sourceHandle: 'maybe' }, nodes, edges).ok).toBe(false);
    expect(checkConnection({ source: 'c', target: 'e', sourceHandle: 'false' }, nodes, edges).ok).toBe(true);
    expect(checkConnection({ source: 'a', target: 'e', sourceHandle: 'true' }, nodes, edges).ok).toBe(false);
  });
  it('rejects duplicates and cycles but allows a valid forward edge', () => {
    expect(checkConnection({ source: 's', target: 'a' }, nodes, edges)).toMatchObject({ ok: false, reason: expect.stringContaining('already') });
    expect(checkConnection({ source: 'b', target: 'a' }, nodes, edges)).toMatchObject({ ok: false, reason: expect.stringContaining('cycle') });
    expect(checkConnection({ source: 'b', target: 'e' }, nodes, edges).ok).toBe(true);
  });
  it('wouldCreateCycle follows transitive paths', () => {
    expect(wouldCreateCycle(edges, 'b', 's')).toBe(true);
    expect(wouldCreateCycle(edges, 'a', 'e')).toBe(false);
  });
});

describe('history', () => {
  it('commits, undoes, redoes and drops redo on new commit', () => {
    let h = createHistory(0);
    h = commit(h, 1, { now: 0 }); h = commit(h, 2, { now: 10_000 });
    expect(h.present).toBe(2); expect(canUndo(h)).toBe(true);
    h = undo(h); expect(h.present).toBe(1); expect(canRedo(h)).toBe(true);
    h = redo(h); expect(h.present).toBe(2);
    h = undo(undo(h)); expect(h.present).toBe(0);
    h = commit(h, 9, { now: 20_000 }); expect(canRedo(h)).toBe(false); expect(h.past).toEqual([0]);
  });
  it('coalesces rapid edits with the same key into one undo step', () => {
    let h = createHistory('a');
    h = commit(h, 'ab', { key: 'edit:n1', now: 1000 }); h = commit(h, 'abc', { key: 'edit:n1', now: 1200 }); h = commit(h, 'abcd', { key: 'edit:n1', now: 1400 });
    expect(h.past).toEqual(['a']); expect(undo(h).present).toBe('a');
    h = commit(h, 'x', { key: 'edit:n1', now: 9000 }); // outside the window => new step
    expect(h.past).toHaveLength(2);
  });
  it('ignores identical commits and caps the stack', () => {
    let h = createHistory(0); expect(commit(h, 0)).toBe(h);
    for (let i = 1; i <= 10; i++) h = commit(h, i, { limit: 3, now: i * 10_000 });
    expect(h.past).toHaveLength(3);
  });
});
