import { describe, expect, it } from 'vitest';
import { reduceEvents } from '@nexora/contracts';
import { buildLabEvents } from '../../app/lab/synthetic';
import { edgeExecState } from './exec';

const events = buildLabEvents();
const at = (type: string, nth = 1) => { let c = 0; for (let i = 0; i < events.length; i++) if (events[i]!.type === type && ++c === nth) return i + 1; throw new Error('no ' + type); };

describe('edgeExecState (derived from ReplayState only)', () => {
  it('is idle without replay data', () => { expect(edgeExecState(null, 'n_start', 'n_plan')).toBe('idle'); });
  it('marks an edge active while a handoff is in flight and traversed afterwards', () => {
    const created = reduceEvents(events, at('HANDOFF_CREATED', 1));
    expect(edgeExecState(created, 'n_plan', 'n_research')).toBe('active');
    const done = reduceEvents(events);
    expect(edgeExecState(done, 'n_plan', 'n_research')).toBe('traversed');
  });
  it('shows the untaken conditional branch as skipped', () => {
    expect(edgeExecState(reduceEvents(events), 'n_check', 'n_reject')).toBe('skipped');
    expect(edgeExecState(reduceEvents(events), 'n_check', 'n_approve')).toBe('traversed');
  });
  it('shows waiting (approval) and blocked (budget) targets', () => {
    expect(edgeExecState(reduceEvents(events, at('APPROVAL_REQUESTED')), 'n_check', 'n_approve')).toBe('waiting');
    // write step is budget_blocked while its parents are completed
    const s = reduceEvents(events, at('BUDGET_BLOCKED'));
    expect(edgeExecState(s, 'n_analyze', 'n_write')).toBe('blocked');
  });
  it('never invents activity: before the run starts every edge is idle', () => {
    const s = reduceEvents(events, 1);
    for (const e of s.graph.edges) expect(edgeExecState(s, e.source, e.target)).toBe('idle');
  });
});
