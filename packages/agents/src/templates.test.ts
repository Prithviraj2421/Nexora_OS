import { describe, it, expect } from 'vitest';
import { TOOL_NAMES } from '@nexora/contracts';
import { TEAM_TEMPLATES, listTemplates, validateTemplate } from './templates';

describe('TEAM_TEMPLATES (pure)', () => {
  it('defines the three required templates', () => {
    expect(Object.keys(TEAM_TEMPLATES).sort()).toEqual(['content-production', 'customer-support', 'sales-intelligence']);
    expect(listTemplates()).toHaveLength(3);
  });
  for (const t of Object.values(TEAM_TEMPLATES)) {
    describe(t.key, () => {
      it('has 4-5 agents with unique names/keys, real tool names and positive budgets', () => {
        expect(t.agents.length).toBeGreaterThanOrEqual(4); expect(t.agents.length).toBeLessThanOrEqual(5);
        expect(new Set(t.agents.map((a) => a.name)).size).toBe(t.agents.length);
        expect(new Set(t.agents.map((a) => a.key)).size).toBe(t.agents.length);
        for (const a of t.agents) {
          expect(a.capabilityTags.length).toBeGreaterThan(0);
          expect(Number.isInteger(a.budgetLimitMicro) && a.budgetLimitMicro > 0).toBe(true);
          for (const tool of a.allowedTools) expect(TOOL_NAMES).toContain(tool);
        }
      });
      it('has 1-2 workflows and every graph validates (no errors) with all agent keys resolved', () => {
        expect(t.workflows.length).toBeGreaterThanOrEqual(1); expect(t.workflows.length).toBeLessThanOrEqual(2);
        expect(validateTemplate(t)).toEqual([]);
      });
      it('only references tools the acting agent is allowed to use for approval/tool nodes', () => {
        const ids = Object.fromEntries(t.agents.map((a, i) => [a.key, `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`]));
        for (const w of t.workflows) for (const n of w.build(ids).nodes) {
          if (n.type !== 'approval') continue;
          const who = t.agents.find((a) => ids[a.key] === n.data.requestingAgentId)!;
          expect(who.allowedTools, `${w.key}/${n.id}`).toContain(n.data.proposedTool);
        }
      });
    });
  }
});
