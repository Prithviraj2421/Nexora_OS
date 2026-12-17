import { describe, it, expect } from 'vitest';
import { scoreAgents, validateRecommendation, extractKeywords, type AgentRoutingProfile } from './routing';

const mk = (o: Partial<AgentRoutingProfile> & { id: string; name: string }): AgentRoutingProfile => ({
  role: 'Analyst', description: '', status: 'active', isManager: false, capabilityTags: [], allowedTools: [],
  activeLoad: 0, maxConcurrency: 2, budgetRemainingMicro: 1_000_000, ...o,
});
const atlas = mk({ id: 'a1', name: 'Atlas', role: 'Market Researcher', capabilityTags: ['market_research', 'document_retrieval', 'source_analysis'], allowedTools: ['search_company_data', 'read_document'] });
const vega = mk({ id: 'a2', name: 'Vega', role: 'Competitive Analyst', capabilityTags: ['competitive_analysis', 'pricing_analysis'], allowedTools: ['search_company_data', 'calculate'] });
const base = { objective: 'Research the market for pricing', requiredCapabilities: ['market_research', 'document_retrieval', 'source_analysis'] };

describe('extractKeywords', () => {
  it('drops stopwords, dedupes and stems plurals', () => {
    expect(extractKeywords('Research the sources and the source documents')).toEqual(['research', 'source', 'document']);
  });
});

describe('scoreAgents', () => {
  it('prefers the agent with the best capability match and explains it from verifiable factors', () => {
    const d = scoreAgents({ ...base, requiredTools: ['search_company_data'], agents: [vega, atlas] });
    expect(d.chosenAgentId).toBe('a1');
    expect(d.candidates[0]!.factors.capability).toBe(1);
    expect(d.candidates.find((c) => c.agentId === 'a2')!.factors.capability).toBe(0);
    expect(d.explanation).toContain('Assigned to Atlas because this task requires market research, document retrieval and source analysis.');
    expect(d.explanation).toContain('Atlas has the required permissions (search_company_data) and has sufficient remaining budget');
    expect(d.explanation).toContain('Runner-up');
  });

  it('is deterministic regardless of input order', () => {
    const a = scoreAgents({ ...base, agents: [atlas, vega] }); const b = scoreAgents({ ...base, agents: [vega, atlas] });
    expect(a).toEqual(b);
  });

  it('penalises workload: a busy agent loses to an idle one with equal capability', () => {
    const busy = { ...atlas, activeLoad: 2 }; const idle = mk({ ...atlas, id: 'a3', name: 'Zed' });
    const d = scoreAgents({ ...base, agents: [busy, idle] });
    expect(d.chosenAgentId).toBe('a3');
    expect(d.candidates.find((c) => c.agentId === 'a1')!.factors.workload).toBe(0);
    expect(d.candidates[0]!.score).toBeGreaterThan(d.candidates[1]!.score);
  });

  it('hard-filters on missing tools even when the capability match is perfect', () => {
    const d = scoreAgents({ ...base, requiredTools: ['send_external_email'], agents: [atlas] });
    expect(d.chosenAgentId).toBeNull();
    expect(d.candidates[0]!.disqualified).toMatch(/missing tool permissions: send_external_email/);
    expect(d.explanation).toMatch(/^No agent was assigned/);
  });

  it('hard-filters on budget below the estimate and keeps budget-ok agents', () => {
    const poor = { ...atlas, budgetRemainingMicro: 100 }; const rich = mk({ ...atlas, id: 'a3', name: 'Zed', budgetRemainingMicro: 500_000 });
    const d = scoreAgents({ ...base, estimatedCostMicro: 1000, agents: [poor, rich] });
    expect(d.chosenAgentId).toBe('a3');
    expect(d.candidates.find((c) => c.agentId === 'a1')!.disqualified).toMatch(/insufficient remaining budget/);
    expect(d.candidates[d.candidates.length - 1]!.agentId).toBe('a1'); // disqualified sort last
  });

  it('treats a missing agent budget row as unconstrained and says so', () => {
    const d = scoreAgents({ ...base, agents: [{ ...atlas, budgetRemainingMicro: null }] });
    expect(d.chosenAgentId).toBe('a1');
    expect(d.explanation).toContain('no agent budget cap configured');
  });

  it('breaks exact ties by workload asc then name', () => {
    // identical profile, different names; same score; workload 0 vs 0 -> name order
    const x = mk({ ...atlas, id: 'x', name: 'Bravo' }); const y = mk({ ...atlas, id: 'y', name: 'Alpha' });
    expect(scoreAgents({ ...base, agents: [x, y] }).chosenAgentId).toBe('y');
    // equal score but different raw load: maxConcurrency differs so workload factor equal (1/2 vs 2/4)
    const p = mk({ ...atlas, id: 'p', name: 'Alpha', activeLoad: 2, maxConcurrency: 4 }); const q = mk({ ...atlas, id: 'q', name: 'Zulu', activeLoad: 1, maxConcurrency: 2 });
    const d = scoreAgents({ ...base, agents: [p, q] });
    expect(d.candidates[0]!.score).toBe(d.candidates[1]!.score);
    expect(d.chosenAgentId).toBe('q');
  });

  it('skips excluded ids, inactive agents and managers', () => {
    const d = scoreAgents({ ...base, excludeAgentIds: ['a1'], agents: [atlas, mk({ ...atlas, id: 'm', name: 'Boss', isManager: true }), mk({ ...atlas, id: 'd', name: 'Off', status: 'disabled' })] });
    expect(d.candidates.map((c) => c.agentId).sort()).toEqual(['d', 'm']);
    expect(d.candidates.every((c) => c.agentId !== 'a1')).toBe(true);
    expect(d.chosenAgentId).toBeNull();
    expect(d.explanation).toContain('manager agents are not assigned work');
    expect(d.explanation).toContain('agent is disabled');
  });

  it('uses objective keywords against role/description when no capabilities are required', () => {
    const d = scoreAgents({ objective: 'Analyse competitive pricing', requiredCapabilities: [], agents: [atlas, vega] });
    expect(d.chosenAgentId).toBe('a2');
    expect(d.candidates[0]!.factors.keyword).toBeGreaterThan(0);
    expect(d.explanation).toContain("profile matches the objective keywords");
  });

  it('refuses to guess when nothing matches', () => {
    const d = scoreAgents({ objective: 'Bake sourdough bread', requiredCapabilities: ['baking'], agents: [atlas, vega] });
    expect(d.chosenAgentId).toBeNull();
    expect(d.candidates.every((c) => c.disqualified === 'no capability or keyword match')).toBe(true);
  });

  it('reports no candidates cleanly', () => {
    expect(scoreAgents({ ...base, agents: [] })).toMatchObject({ chosenAgentId: null, candidates: [] });
  });
});

describe('validateRecommendation', () => {
  const decision = scoreAgents({ ...base, requiredTools: ['calculate'], agents: [atlas, vega] }); // atlas disqualified (no calculate), vega ineligible too (no cap)
  const d2 = scoreAgents({ ...base, agents: [atlas, { ...vega, budgetRemainingMicro: 0 }] });
  it('accepts only eligible candidates, rejects unknown, disqualified and malformed ids', () => {
    const r = validateRecommendation(d2, ['a2', 'evil', 42, 'a1', 'a1']);
    expect(r.accepted).toEqual(['a1']);
    expect(r.agentId).toBe('a1');
    expect(r.rejected.map((x) => x.reason)).toEqual(expect.arrayContaining([expect.stringMatching(/disqualified/), 'not a candidate for this task', 'not a string id']));
  });
  it('returns null when nothing is eligible', () => {
    expect(validateRecommendation(decision, 'a1').agentId).toBeNull();
    expect(validateRecommendation(decision, undefined).rejected).toHaveLength(1);
  });
});
