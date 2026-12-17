import { describe, expect, it } from 'vitest';
import { reduceEvents } from '@nexora/contracts';
import { LAB_AGENT_DEFS, buildLabEvents, labConstellationAgents, LAB } from '../../app/lab/synthetic';
import { activeChainEdges, activePathAgents, agentVisual, budgetRatio, budgetTone, COMPLETED_FADE_SEQ, visibleHandoffs } from './derive';
import { computeLayout } from './layout';

const events = buildLabEvents();
const idxOf = (type: string, nth = 1) => { let c = 0; for (let i = 0; i < events.length; i++) if (events[i]!.type === type && ++c === nth) return i + 1; throw new Error(type); };
const visual = (id: string, upTo: number) => { const r = reduceEvents(events, upTo); return agentVisual(labConstellationAgents(r).find((a) => a.id === id)!, r); };

describe('layout', () => {
  const agents = labConstellationAgents(reduceEvents(events, 0));
  it('is deterministic and places the manager at a core-adjacent hub', () => {
    const a = computeLayout(agents); const b = computeLayout(agents);
    expect([...a.positions]).toEqual([...b.positions]);
    expect(a.hubId).toBe(LAB.agent.atlas);
    const hub = a.positions.get(LAB.agent.atlas)!; expect(Math.hypot(hub.x, hub.z)).toBeLessThan(4);
  });
  it('keeps every agent clearly separated (no overlapping bodies) for 1..14 agents', () => {
    for (let n = 1; n <= 14; n++) {
      const list = Array.from({ length: n }, (_, i) => ({ ...agents[i % agents.length]!, id: `id${i}`, role: i === 0 ? 'Manager' : 'Worker' }));
      const pts = [...computeLayout(list).positions.values()];
      for (let i = 0; i < pts.length; i++) for (let j = i + 1; j < pts.length; j++) expect(Math.hypot(pts[i]!.x - pts[j]!.x, pts[i]!.y - pts[j]!.y, pts[i]!.z - pts[j]!.z)).toBeGreaterThan(2.4);
    }
  });
});

describe('visual state is derived only from the replay state', () => {
  it('is calm/idle before anything runs', () => {
    for (const d of LAB_AGENT_DEFS) expect(visual(d.id, 0).state).toBe('idle');
    expect(visibleHandoffs(reduceEvents(events, 0), new Set()).length).toBe(0);
  });
  it('maps running / awaiting_approval / budget_blocked / failed from events', () => {
    expect(visual(LAB.agent.atlas, idxOf('AGENT_STARTED', 1)).state).toBe('running');
    expect(visual(LAB.agent.quill, idxOf('BUDGET_BLOCKED')).state).toBe('budget_blocked');
    expect(visual(LAB.agent.prism, idxOf('STEP_FAILED')).state).toBe('failed');
    expect(visual(LAB.agent.quill, idxOf('APPROVAL_REQUESTED')).state).toBe('awaiting_approval');
  });
  it('handoff particles exist only while the handoff is in flight', () => {
    const live = reduceEvents(events, idxOf('HANDOFF_CREATED', 1));
    const known = new Set(Object.values(LAB.agent));
    expect(visibleHandoffs(live, known)).toHaveLength(1);
    expect(agentVisual(labConstellationAgents(live)[0]!, live).state).toBe('handoff');
    const accepted = reduceEvents(events, idxOf('HANDOFF_ACCEPTED', 2));
    expect(visibleHandoffs(accepted, known)).toHaveLength(0);
    // after acceptance the sender is no longer drawn as "handing off"
    expect(agentVisual(labConstellationAgents(accepted)[0]!, accepted).state).not.toBe('handoff');
  });
  it('completed confirmation fades by event-sequence distance, not by timers', () => {
    const k = idxOf('STEP_COMPLETED', 2); // Atlas plan step
    const fresh = visual(LAB.agent.atlas, k); expect(fresh.state).toBe('completed'); expect(fresh.freshness).toBeGreaterThan(0.8);
    const r = reduceEvents(events, k + 3); const v = agentVisual(labConstellationAgents(r)[0]!, r);
    if (v.state === 'completed') expect(v.freshness).toBeLessThan(fresh.freshness);
    expect(COMPLETED_FADE_SEQ).toBeGreaterThan(0);
  });
  it('budget ratio and tone', () => {
    expect(budgetRatio(5, 0)).toBe(0); expect(budgetRatio(150, 100)).toBe(1); expect(budgetRatio(-1, 100)).toBe(0);
    expect([budgetTone(0.1), budgetTone(0.8), budgetTone(0.99)]).toEqual(['ok', 'warn', 'danger']);
  });
});

describe('follow-execution-path', () => {
  it('highlights edges into the running step and the completed chain that led there', () => {
    const r = reduceEvents(events, idxOf('AGENT_STARTED', 3)); // scout running
    const chain = activeChainEdges(r).map((e) => `${e.source}>${e.target}`);
    expect(chain).toContain('n_par>n_research'); expect(chain).toContain('n_plan>n_par'); expect(chain).toContain('n_start>n_plan');
    expect(chain).not.toContain('n_write>n_check');
    const p = activePathAgents(r); expect(p.agents.has(LAB.agent.scout)).toBe(true);
  });
  it('is empty when nothing is active', () => { expect(activeChainEdges(reduceEvents(events))).toEqual([]); expect(activeChainEdges(reduceEvents(events, 0))).toEqual([]); });
});
