import { describe, expect, it } from 'vitest';
import { EVENT_TYPES, reduceEvents } from '@nexora/contracts';
import { buildLabEvents } from '../../app/lab/synthetic';
import { CATEGORY_META, EVENT_META, describeEvent, laneOf } from './eventMeta';
import { FrameCache, costSeries, stepFrame, toolSpans, visibilityMask, windowRange } from './playback';

const events = buildLabEvents();

describe('eventMeta', () => {
  it('has metadata for every event type and a known category', () => {
    for (const t of EVENT_TYPES) { expect(EVENT_META[t]).toBeDefined(); expect(CATEGORY_META[EVENT_META[t].category]).toBeDefined(); }
  });
  it('describes every event of the lab run without leaking raw JSON or throwing', () => {
    const names = (id: string | null) => (id ? 'Agent-' + id.slice(-1) : undefined);
    for (const e of events) { const d = describeEvent(e, { agentName: names }); expect(d.length).toBeGreaterThan(3); expect(d).not.toContain('{'); }
  });
  it('formats money from integer micro-USD and degrades gracefully on odd payloads', () => {
    expect(describeEvent({ type: 'COST_RECORDED', agentId: null, stepId: null, payload: { costMicro: 2450, runCostMicro: 12000 } })).toContain('$0.0024');
    expect(describeEvent({ type: 'BUDGET_BLOCKED', agentId: null, stepId: null, payload: { budgetName: 'X' } })).toContain('Budget blocked: X');
    expect(describeEvent({ type: 'TOOL_CALL_DENIED', agentId: null, stepId: null, payload: { reasons: 42 } })).toContain('denied');
  });
  it('routes events into the four lanes', () => {
    expect(laneOf('TOOL_CALL_REQUESTED')).toBe('tool'); expect(laneOf('APPROVAL_GRANTED')).toBe('approval');
    expect(laneOf('BUDGET_BLOCKED')).toBe('budget'); expect(laneOf('MEMORY_WRITTEN')).toBe('memory'); expect(laneOf('STEP_COMPLETED')).toBeNull();
  });
});

describe('FrameCache (time machine)', () => {
  it('equals reduceEvents at every index, scrubbing forwards, backwards and randomly', () => {
    const cache = new FrameCache(events);
    const order = [...events.keys(), events.length].map((i) => i);
    const idx = [...order, ...[...order].reverse(), 7, 3, 41, 0, events.length, 12];
    for (const i of idx) expect(cache.frame(i)).toEqual(reduceEvents(events, i));
  });
  it('clamps out-of-range indexes', () => {
    const c = new FrameCache(events);
    expect(c.frame(-5).eventCount).toBe(0); expect(c.frame(10_000).eventCount).toBe(events.length);
  });
  it('is pure: replaying never mutates the stored events', () => {
    const snap = JSON.stringify(events); new FrameCache(events).frame(events.length); expect(JSON.stringify(events)).toBe(snap);
  });
  it('spans checkpoint boundaries for long logs', () => {
    const long = Array.from({ length: 5 }, () => events.slice(3, 60)).flat().map((e, i) => ({ ...e, id: String(i), seq: i + 1 }));
    const c = new FrameCache(long);
    for (const i of [250, 99, 100, 101, 199, 200, 5, 280]) expect(c.frame(i)).toEqual(reduceEvents(long, i));
  });
});

describe('filters + stepping', () => {
  it('masks by category and agent', () => {
    const tools = visibilityMask(events, { categories: new Set(['tool']), agentId: null });
    expect(tools.filter(Boolean).length).toBe(events.filter((e) => e.type.startsWith('TOOL_CALL')).length);
    const scout = events.find((e) => e.agentId)!.agentId!; const m = visibilityMask(events, { categories: null, agentId: scout });
    expect(m.every((v, i) => v === (events[i]!.agentId === scout))).toBe(true);
  });
  it('steps to the next/previous visible event only', () => {
    const vis = [false, true, false, false, true, false];
    expect(stepFrame(vis, 0, 1)).toBe(2); expect(stepFrame(vis, 2, 1)).toBe(5); expect(stepFrame(vis, 5, 1)).toBe(5);
    expect(stepFrame(vis, 5, -1)).toBe(2); expect(stepFrame(vis, 2, -1)).toBe(0); expect(stepFrame(vis, 0, -1)).toBe(0);
  });
});

describe('lanes data', () => {
  it('pairs tool calls by id with outcome', () => {
    const s = toolSpans(events);
    expect(s.length).toBeGreaterThanOrEqual(3);
    expect(s.every((x) => x.endIndex !== null && x.endIndex > x.startIndex && x.outcome === 'ok')).toBe(true);
    const denied = toolSpans([{ ...events[0]!, type: 'TOOL_CALL_REQUESTED', payload: { toolCallId: 'x', tool: 't' } }, { ...events[1]!, type: 'TOOL_CALL_DENIED', payload: { toolCallId: 'x', tool: 't' } }]);
    expect(denied[0]!.outcome).toBe('denied');
    expect(toolSpans([{ ...events[0]!, type: 'TOOL_CALL_REQUESTED', payload: { toolCallId: 'y', tool: 't' } }])[0]!.outcome).toBe('pending');
  });
  it('cost series is monotonic and ends at the run total recorded by the final COST_RECORDED', () => {
    const c = costSeries(events); expect(c.length).toBeGreaterThan(3);
    for (let i = 1; i < c.length; i++) expect(c[i]!.runCostMicro).toBeGreaterThanOrEqual(c[i - 1]!.runCostMicro);
    expect(c[c.length - 1]!.runCostMicro).toBe(reduceEvents(events).runCostMicro);
  });
  it('windowRange renders only a slice of a large list', () => {
    expect(windowRange(0, 288, 28, 100_000)).toEqual({ start: 0, end: 17 });
    const w = windowRange(28 * 5000, 288, 28, 100_000); expect(w.end - w.start).toBeLessThan(30); expect(w.start).toBeLessThanOrEqual(5000);
    expect(windowRange(0, 288, 28, 3).end).toBe(3);
  });
});
