import { describe, it, expect } from 'vitest';
import { computeActionHash } from './hash';
import { normalizePolicy, defaultPolicy, evaluate } from './policy';
import type { ToolDefinition } from '@nexora/contracts';
import { z } from 'zod';

const base = { kind: 'tool_call', runId: 'r1', stepId: 's1', tool: 'publish_report', params: { a: 1, b: { x: [1, 2], y: 'z' } } };

describe('computeActionHash', () => {
  it('is a 64-char lowercase sha256 hex and deterministic', () => {
    const h = computeActionHash(base);
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(computeActionHash({ ...base })).toBe(h);
  });
  it('ignores object key order (canonical JSON), including nested', () => {
    expect(computeActionHash({ ...base, params: { b: { y: 'z', x: [1, 2] }, a: 1 } })).toBe(computeActionHash(base));
  });
  it('changes when ANY bound element changes', () => {
    const h = computeActionHash(base);
    for (const alt of [{ kind: 'budget_increase' }, { runId: 'r2' }, { stepId: 's2' }, { tool: 'send_external_email' }, { params: { a: 2, b: { x: [1, 2], y: 'z' } } }, { params: { a: 1, b: { x: [2, 1], y: 'z' } } }])
      expect(computeActionHash({ ...base, ...alt })).not.toBe(h);
  });
  it('treats undefined and null run/step identically', () => {
    expect(computeActionHash({ ...base, runId: undefined, stepId: undefined })).toBe(computeActionHash({ ...base, runId: null, stepId: null }));
  });
  it('matches a pinned vector (guards accidental format changes)', () => {
    expect(computeActionHash({ kind: 'tool_call', runId: null, stepId: null, tool: 't', params: {} })).toBe('b5ca69055c1b2f65e86c1ad49a24c80e077317fae791610b6ac114f8d05d0447');
  });
});

describe('policy normalisation + evaluate (pure paths)', () => {
  it('defaults require approval for every gated category', () => {
    const p = defaultPolicy();
    expect(Object.values(p.requireApproval).every(Boolean)).toBe(true);
    expect(Object.keys(p.requireApproval).sort()).toEqual(['budget_change', 'data_export', 'destructive_change', 'external_communication', 'publication', 'restricted_access']);
  });
  it('corrupt stored policy falls back to safe defaults field by field', () => {
    const p = normalizePolicy({ requireApproval: { publication: false, data_export: 'no' }, approvalTtlMinutes: -4 });
    expect(p.requireApproval.publication).toBe(false);
    expect(p.requireApproval.data_export).toBe(true);
    expect(p.approvalTtlMinutes).toBe(defaultPolicy().approvalTtlMinutes);
  });
  const tool = (o: Partial<ToolDefinition> = {}): ToolDefinition => ({ name: 'x', description: '', inputSchema: z.any(), outputSchema: z.any(), permission: 'tool:x', timeoutMs: 1, costMicro: 0,
    risk: 'low', riskCategory: 'none', sideEffect: 'none', requiresApprovalByDefault: false, handler: async () => ({}), ...o });
  it('denies a non-active agent and a non-allowlisted tool without touching the database', async () => {
    const db = null as never;
    expect((await evaluate(db, { workspaceId: 'w', agent: { id: 'a', status: 'disabled', allowedTools: new Set(['x']) }, tool: tool() })).decision).toBe('deny');
    expect((await evaluate(db, { workspaceId: 'w', agent: { id: 'a', status: 'active', allowedTools: new Set() }, tool: tool() })).decision).toBe('deny');
    const d = await evaluate(db, { workspaceId: 'w', agent: { id: 'a', status: 'active', allowedTools: new Set(['x']) }, tool: tool({ requiresApprovalByDefault: true }) });
    expect(d.decision).toBe('require_approval');
  });
});
