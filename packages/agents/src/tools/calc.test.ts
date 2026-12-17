import { describe, expect, it } from 'vitest';
import { CalculateInputSchema, calculate } from './calc';
import { TOOL_REGISTRY, executeTool, listToolSpecs, toJsonSchema, getTool } from './index';
import { TOOL_NAMES } from '@nexora/contracts';

const run = (i: unknown) => calculate(CalculateInputSchema.parse(i));

describe('calculate', () => {
  it('sum / mean / median', () => {
    expect(run({ op: 'sum', values: [1, 2, 3, 4] }).result).toBe(10);
    expect(run({ op: 'sum', values: [0.1, 0.2, 0.3] }).result).toBe(0.6);
    expect(run({ op: 'mean', values: [2, 4, 9] }).result).toBe(5);
    expect(run({ op: 'median', values: [9, 1, 5] }).result).toBe(5);
    expect(run({ op: 'median', values: [1, 2, 3, 4] }).result).toBe(2.5);
    expect(run({ op: 'mean', values: [7] })).toMatchObject({ result: 7, n: 1 });
  });
  it('percentile uses linear interpolation (R-7)', () => {
    const v = [15, 20, 35, 40, 50];
    expect(run({ op: 'percentile', values: v, p: 0 }).result).toBe(15);
    expect(run({ op: 'percentile', values: v, p: 100 }).result).toBe(50);
    expect(run({ op: 'percentile', values: v, p: 40 }).result).toBe(29);
    expect(run({ op: 'percentile', values: [1, 2, 3, 4], p: 95 }).result).toBe(3.85);
    expect(run({ op: 'percentile', values: v, p: 50 }).result).toBe(run({ op: 'median', values: v }).result);
  });
  it('growth_pct and ratio', () => {
    expect(run({ op: 'growth_pct', from: 2_410_000, to: 3_480_000 }).result).toBe(44.398340249);
    expect(run({ op: 'growth_pct', from: 200, to: 150 }).result).toBe(-25);
    expect(run({ op: 'growth_pct', from: -100, to: -50 }).result).toBe(50);
    expect(run({ op: 'ratio', numerator: 1, denominator: 8 }).result).toBe(0.125);
  });
  it('is deterministic and order independent', () => {
    const a = run({ op: 'sum', values: [1e10, 1, -1e10, 0.5] }).result;
    const b = run({ op: 'sum', values: [0.5, -1e10, 1, 1e10] }).result;
    expect(a).toBe(1.5); expect(b).toBe(1.5);
  });
  it('rejects zero divisors and non-finite numbers', () => {
    expect(CalculateInputSchema.safeParse({ op: 'ratio', numerator: 1, denominator: 0 }).success).toBe(false);
    expect(CalculateInputSchema.safeParse({ op: 'growth_pct', from: 0, to: 5 }).success).toBe(false);
    expect(CalculateInputSchema.safeParse({ op: 'sum', values: [1, Infinity] }).success).toBe(false);
    expect(CalculateInputSchema.safeParse({ op: 'sum', values: [1, NaN] }).success).toBe(false);
    expect(CalculateInputSchema.safeParse({ op: 'sum', values: [] }).success).toBe(false);
    expect(CalculateInputSchema.safeParse({ op: 'percentile', values: [1], p: 101 }).success).toBe(false);
  });
  it('rejects malicious "expressions" and unknown shapes at the schema', () => {
    const bad: unknown[] = [
      { op: 'eval', expression: 'process.exit(1)' },
      { op: 'sum', values: ['1+1', 'process.exit()'] },
      { op: 'sum', values: [1, 2], expression: 'require("fs").readFileSync("/etc/passwd")' },
      { op: 'sum', values: '1+2+3' },
      { op: 'mean', values: [{ valueOf: 'x' }] },
      { expression: '2**10' },
      { op: 'constructor', values: [1] },
      { op: '__proto__', values: [1] },
      'sum(1,2)', null, 42,
    ];
    for (const b of bad) expect(CalculateInputSchema.safeParse(b).success, JSON.stringify(b)).toBe(false);
  });
  it('executeTool surfaces rejection as ok:false without throwing', async () => {
    const r = await executeTool(null as never, { tool: 'calculate', input: { op: 'sum', values: ['process.exit()'] }, ctx: { workspaceId: 'w', runId: null, stepId: null, taskId: null, agentId: 'a', simulated: true } });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe('invalid_input');
  });
});

describe('registry & specs', () => {
  it('registers exactly the contract tool names with consistent metadata', () => {
    expect([...TOOL_REGISTRY.keys()].sort()).toEqual([...TOOL_NAMES].sort());
    for (const t of TOOL_REGISTRY.values()) {
      expect(t.permission).toBe(`tool:${t.name}`);
      expect(t.timeoutMs).toBeGreaterThan(0);
      expect(Number.isInteger(t.costMicro) && t.costMicro >= 0).toBe(true);
    }
  });
  it('sensitive tools require approval; others do not', () => {
    const sensitive = ['publish_report', 'send_external_email', 'export_confidential_records', 'delete_memory'];
    for (const t of TOOL_REGISTRY.values()) expect(t.requiresApprovalByDefault, t.name).toBe(sensitive.includes(t.name));
    expect(getTool('publish_report')).toMatchObject({ riskCategory: 'publication' });
    expect(getTool('send_external_email')).toMatchObject({ risk: 'critical', riskCategory: 'external_communication' });
    expect(getTool('export_confidential_records')).toMatchObject({ riskCategory: 'data_export' });
    expect(getTool('delete_memory')).toMatchObject({ riskCategory: 'destructive_change' });
    expect(getTool('request_approval')!.sideEffect).toBe('none');
  });
  it('listToolSpecs only returns allowed tools (names or permission strings) with JSON schemas', () => {
    const specs = listToolSpecs(['calculate', 'tool:search_company_data', 'does_not_exist']);
    expect(specs.map((s) => s.name).sort()).toEqual(['calculate', 'search_company_data']);
    for (const s of specs) expect(s.inputJsonSchema).toMatchObject({ type: 'object' });
    expect(listToolSpecs([])).toEqual([]);
    expect(listToolSpecs(['send_external_email'])[0]!.description).toContain('human approval');
  });
  it('toJsonSchema marks defaulted fields optional and drops $schema', () => {
    const js = toJsonSchema(getTool('search_company_data')!.inputSchema) as { required: string[]; properties: Record<string, unknown>; $schema?: string };
    expect(js.$schema).toBeUndefined();
    expect(js.required.sort()).toEqual(['dataset', 'query']);
    expect(Object.keys(js.properties).sort()).toEqual(['dataset', 'limit', 'query']);
  });
  it('input schemas validate representative bad input', () => {
    const bad: Array<[string, unknown]> = [
      ['search_company_data', { query: '', dataset: 'competitors' }], ['search_company_data', { query: 'x', dataset: 'secrets' }],
      ['read_document', {}], ['write_memory', { title: 'a' }], ['generate_report', { title: 'x', markdown: '' }],
      ['send_external_email', { to: 'not-an-email', subject: 's', body: 'b' }], ['publish_report', { reportArtifactId: 'nope' }],
      ['delete_memory', { memoryId: '123' }], ['export_confidential_records', { reason: 'ok reason', fields: ['password'] }],
      ['create_draft_notification', { recipient: 'x' }], ['request_approval', { title: 'x' }],
    ];
    for (const [name, input] of bad) expect(getTool(name)!.inputSchema.safeParse(input).success, name).toBe(false);
  });
});
