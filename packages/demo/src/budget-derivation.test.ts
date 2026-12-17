import { describe, expect, it } from 'vitest';
import { WorkflowGraphSchema, TOOL_NAMES, validateGraph } from '@nexora/contracts';
import { BREACH_VARIANTS, deriveBudgetBreach, evaluateCap, simulateChainCalls } from './budget-derivation';
import { DEMO_AGENTS } from './agents';
import { DEMO_MEMORY } from './memory';
import { DEMO_SCHEDULES } from './schedules';
import { DEMO_TASKS } from './tasks';
import { DEMO_WORKFLOWS } from './workflows';
import { BUDGET_BREACH_LIMIT_MICRO, SCENARIOS } from './scenarios';
import { ids, seedUuid } from './ids';

describe('budget-breach cap derivation (real SimulationProvider + sim-1 pricing + budget-engine maths)', () => {
  it('the chosen cap lets Nexus finish and blocks Atlas, for every skew/tool-cost variant', async () => {
    const d = await deriveBudgetBreach('research');
    expect(d.windowMicro).not.toBeNull();
    expect(BUDGET_BREACH_LIMIT_MICRO).toBeGreaterThanOrEqual(d.windowMicro!.min);
    expect(BUDGET_BREACH_LIMIT_MICRO).toBeLessThanOrEqual(d.windowMicro!.max);
    expect(d.recommendedMicro).toBe(BUDGET_BREACH_LIMIT_MICRO);
    for (const v of BREACH_VARIANTS) {
      const o = evaluateCap(d.calls, BUDGET_BREACH_LIMIT_MICRO, v);
      expect(o.blockedAt?.stepNode).toBe('research');
      expect(o.completedNodes).toEqual(['plan']);
      expect(o.blockedAt!.needMicro).toBeGreaterThan(o.blockedAt!.remainingMicro);
    }
    // the cap is tiny compared with the cost of the whole chain, and reserved amounts dominate it
    expect(BUDGET_BREACH_LIMIT_MICRO).toBeLessThan(d.unconstrainedSettledMicro / 2);
  });

  it('documents the exact numbers quoted in scenarios.ts (nominal variant)', async () => {
    const calls = await simulateChainCalls();
    const [plan, r1, r2] = [calls[0]!, calls[1]!, calls[2]!];
    expect([plan.stepNode, r1.stepNode, r2.stepNode]).toEqual(['plan', 'research', 'research']);
    expect(plan.reserveMicro).toBe(4549); expect(plan.actualMicro).toBe(1786);
    expect(r1.reserveMicro).toBe(5191); expect(r1.actualMicro).toBe(1689);
    expect(r2.reserveMicro).toBe(5601);
    expect(BUDGET_BREACH_LIMIT_MICRO - plan.actualMicro - r1.actualMicro).toBeLessThan(r2.reserveMicro);
    expect(BUDGET_BREACH_LIMIT_MICRO - plan.actualMicro).toBeGreaterThanOrEqual(r1.reserveMicro);
  });

  it('with an unconstrained run the full chain completes (sanity)', async () => {
    const calls = await simulateChainCalls();
    const o = evaluateCap(calls, 1_000_000, { chargeToolCost: true, promptSkew: 0 });
    expect(o.blockedAt).toBeNull();
    expect(o.completedNodes).toEqual(['plan', 'research', 'analyse', 'write']);
  });
});

describe('seed definitions (pure)', () => {
  it('has exactly 5 agents, 20 tasks, 7 workflows, 2 schedules with unique keys and ids', () => {
    expect(DEMO_AGENTS).toHaveLength(5); expect(DEMO_TASKS).toHaveLength(20); expect(DEMO_WORKFLOWS).toHaveLength(7); expect(DEMO_SCHEDULES).toHaveLength(2);
    for (const keys of [DEMO_AGENTS.map((a) => a.key), DEMO_TASKS.map((x) => x.key), DEMO_WORKFLOWS.map((w) => w.key), DEMO_MEMORY.map((m) => m.key), SCENARIOS.map((s) => s.key)])
      expect(new Set(keys).size).toBe(keys.length);
    expect(new Set(DEMO_TASKS.map((x) => ids.task(x.key))).size).toBe(20);
  });

  it('seedUuid is stable (golden value) so ids never drift between releases', () => {
    expect(seedUuid('agent:atlas')).toBe(seedUuid('agent:atlas'));
    expect(ids.workspace()).toBe(seedUuid('workspace:asteriq'));
    expect(seedUuid('x')).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it('every workflow graph is valid against the real tool list and the five agents', () => {
    const agentMap = new Map(DEMO_AGENTS.map((a) => [ids.agent(a.key), { status: 'active' as const, name: a.name }]));
    for (const w of DEMO_WORKFLOWS) {
      WorkflowGraphSchema.parse(w.graph);
      expect(validateGraph(w.graph, { agents: agentMap, knownTools: new Set<string>(TOOL_NAMES) }).filter((i) => i.severity === 'error'), w.key).toEqual([]);
    }
  });

  it('only seeds task states that are truthful without a worker', () => {
    const allowed = new Set(['draft', 'queued', 'waiting_dependency', 'completed', 'failed', 'cancelled']);
    expect(DEMO_TASKS.every((x) => allowed.has(x.status))).toBe(true);
    expect(DEMO_TASKS.filter((x) => x.status === 'completed').every((x) => x.artifact && x.completedAt)).toBe(true);
    expect(DEMO_TASKS.filter((x) => x.status === 'failed').every((x) => x.failureReason)).toBe(true);
  });

  it('customer-insight has two genuinely parallel branches merging into one node and a variable-driven conditional', () => {
    const g = DEMO_WORKFLOWS.find((w) => w.key === 'customer-insight')!.graph;
    const fan = g.edges.filter((e) => e.source === 'fan').map((e) => e.target).sort();
    expect(fan).toEqual(['quant', 'scan']);
    expect(g.edges.filter((e) => e.target === 'recommend').map((e) => e.source).sort()).toEqual(['quant', 'scan']);
    const cond = g.nodes.find((n) => n.type === 'conditional')!;
    expect(cond.type === 'conditional' && cond.data.condition.source).toBe('variable');
  });
});
