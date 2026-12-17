import { describe, expect, it } from 'vitest';
import { AgentActionSchema, ProviderError, type ProviderRequest, type ToolSpec } from '@nexora/contracts';
import { SimulationProvider, classifyRole, createProvider, providerFromEnv, pricingSeedRows, SIM_PRICING, DEFAULT_LIVE_PRICING } from './index';

const spec = (name: string): ToolSpec => ({ name, description: name, inputJsonSchema: { type: 'object' } });
const ALL = ['search_company_data', 'read_document', 'write_memory', 'calculate', 'generate_report', 'publish_report', 'send_external_email', 'export_confidential_records'].map(spec);

function req(role: string, over: Partial<ProviderRequest> = {}, tools: ToolSpec[] = ALL): ProviderRequest {
  return {
    workspaceId: 'w', runId: 'r', stepId: 's', attempt: 1, iteration: 0,
    agent: { id: `a-${role}`, name: `${role} agent`, role, instructions: 'Be helpful', model: 'sim-1', maxOutputTokens: 2000 },
    objective: 'Analyse competitor pricing pressure on Asteriq enterprise plans', upstream: [], memory: [], toolResults: [], tools,
    maxOutputTokens: 2000, ...over,
  };
}
const p = new SimulationProvider();

describe('SimulationProvider determinism', () => {
  it('same request => identical response, twice (and for a structurally equal copy)', async () => {
    const r = req('researcher');
    const a = await p.generate(r); const b = await p.generate(r); const c = await p.generate(structuredClone(r));
    expect(b).toEqual(a); expect(c).toEqual(a);
    expect(a.usage.providerReported).toBe(false); expect(a.mode).toBe('simulation'); expect(a.model).toBe('sim-1');
  });
  it('different objectives give different outputs', async () => {
    const a = await p.generate(req('manager')); const b = await p.generate(req('manager', { objective: 'Something else entirely' }));
    expect(a.action).not.toEqual(b.action);
  });
  it('usage is derived from the prompt/output and estimateInputTokens is conservative', async () => {
    const r = req('manager', { upstream: [{ stepId: 'x', text: 'u'.repeat(4000) }] });
    const res = await p.generate(r);
    expect(res.usage.inputTokens).toBeGreaterThan(1000);
    expect(p.estimateInputTokens(r)).toBeGreaterThanOrEqual(res.usage.inputTokens);
    expect(res.usage.outputTokens).toBeGreaterThan(0);
  });
  it('pricing returns the simulated table', () => {
    expect(p.pricing('sim-1')).toEqual(SIM_PRICING['sim-1']);
    expect(pricingSeedRows().filter((r) => r.simulated).length).toBe(1);
    expect(pricingSeedRows().find((r) => r.provider === 'openai')!.notes).toMatch(/ILLUSTRATIVE/);
    expect(DEFAULT_LIVE_PRICING['gpt-4o-mini']!.inputPerMTokMicro).toBeGreaterThan(0);
  });
});

describe('role scripts', () => {
  it('classifies roles', () => {
    expect(classifyRole({ role: 'Market Researcher', name: 'x' })).toBe('researcher');
    expect(classifyRole({ role: 'Financial Analyst', name: 'x' })).toBe('analyst');
    expect(classifyRole({ role: 'Report Writer', name: 'x' })).toBe('writer');
    expect(classifyRole({ role: 'QA Reviewer', name: 'x' })).toBe('reviewer');
    expect(classifyRole({ role: 'Project Manager', name: 'x' })).toBe('manager');
    expect(classifyRole({ role: 'Concierge', name: 'x' })).toBe('generalist');
  });

  it('researcher: search -> read_document -> write_memory -> final grounded in results', async () => {
    const r1 = (await p.generate(req('researcher'))).action;
    expect(r1).toMatchObject({ kind: 'tool_call', tool: 'search_company_data', input: { dataset: 'competitors' } });
    expect((r1 as any).input.query).toContain('pricing');
    const tr1 = [{ tool: 'search_company_data', input: (r1 as any).input, output: { hits: [{ id: 'doc-7', name: 'Northwind', pricePerSeat: 42, positioning: 'low cost' }] } }];
    const r2 = (await p.generate(req('researcher', { toolResults: tr1, iteration: 1 }))).action;
    expect(r2).toMatchObject({ kind: 'tool_call', tool: 'read_document', input: { id: 'doc-7' } });
    const tr2 = [...tr1, { tool: 'read_document', input: { id: 'doc-7' }, output: { text: 'x' } }];
    const r3 = (await p.generate(req('researcher', { toolResults: tr2, iteration: 2 }))).action;
    expect(r3).toMatchObject({ kind: 'tool_call', tool: 'write_memory' });
    const tr3 = [...tr2, { tool: 'write_memory', input: (r3 as any).input, output: { id: 'm1' } }];
    const fin = (await p.generate(req('researcher', { toolResults: tr3, iteration: 3 }))).action;
    expect(fin.kind).toBe('final');
    if (fin.kind === 'final') { expect(fin.output.text).toContain('Northwind'); expect(fin.output.text).toContain('pricePerSeat: 42'); }
  });

  it('researcher without read_document/write_memory tools goes straight to final after search', async () => {
    const tools = [spec('search_company_data')];
    const tr = [{ tool: 'search_company_data', input: {}, output: { hits: [{ id: 'd', name: 'Acme' }] } }];
    const a = (await p.generate(req('researcher', { toolResults: tr }, tools))).action;
    expect(a.kind).toBe('final');
  });

  it('researcher does not invent findings when the search returns nothing', async () => {
    const a = (await p.generate(req('researcher', { toolResults: [{ tool: 'search_company_data', input: {}, output: { hits: [] } }] }, [spec('search_company_data')]))).action;
    expect(a.kind === 'final' && a.output.text).toMatch(/no records|No tool results/i);
  });

  it('analyst: calculate growth_pct, then mean, then evidence-based final', async () => {
    const upstream = [{ stepId: 'u', agentName: 'Researcher', text: 'ARR grew', data: { revenue: [100, 120, 150] } }];
    const a1 = (await p.generate(req('analyst', { upstream }))).action;
    expect(a1).toMatchObject({ kind: 'tool_call', tool: 'calculate', input: { operation: 'growth_pct', values: [100, 150] } });
    const tr1 = [{ tool: 'calculate', input: (a1 as any).input, output: { result: 50 } }];
    const a2 = (await p.generate(req('analyst', { upstream, toolResults: tr1 }))).action;
    expect(a2).toMatchObject({ tool: 'calculate', input: { operation: 'mean', values: [100, 120, 150] } });
    const tr2 = [...tr1, { tool: 'calculate', input: (a2 as any).input, output: { result: 123.33 } }];
    const f = (await p.generate(req('analyst', { upstream, toolResults: tr2 }))).action;
    expect(f.kind === 'final' && f.output.text).toContain('50%');
    expect(f.kind === 'final' && f.output.data).toMatchObject({ growthPct: 50, mean: 123.33 });
  });

  it('analyst with no numbers makes no calculation and no quantitative claim', async () => {
    const f = (await p.generate(req('analyst', { upstream: [{ stepId: 'u', text: 'only words here' }] }))).action;
    expect(f.kind).toBe('final');
    expect(f.kind === 'final' && f.output.text).toMatch(/Insufficient numeric evidence/);
  });

  it('writer: generate_report then final', async () => {
    const upstream = [{ stepId: 'u', agentName: 'Analyst', text: 'Insight: price down 8%' }];
    const a = (await p.generate(req('writer', { upstream }))).action;
    expect(a).toMatchObject({ kind: 'tool_call', tool: 'generate_report' });
    expect((a as any).input.content).toContain('price down 8%');
    const f = (await p.generate(req('writer', { upstream, toolResults: [{ tool: 'generate_report', input: {}, output: { artifactId: 'art-1' } }] }))).action;
    expect(f.kind === 'final' && f.output.text).toContain('art-1');
  });

  it('reviewer: final review with checklist and explicit findings (flags sensitive content)', async () => {
    const ok = (await p.generate(req('reviewer', { upstream: [{ stepId: 'u', text: 'Revenue grew 12% year over year driven by enterprise renewals and expansion.' }] }))).action;
    expect(ok.kind === 'final' && ok.output.data).toMatchObject({ verdict: 'approve' });
    const bad = (await p.generate(req('reviewer', { upstream: [{ stepId: 'u', text: 'Contact ceo@example.com. Internal only. Revenue 12% up, details attached below in full.' }] }))).action;
    expect(bad.kind === 'final' && bad.output.data).toMatchObject({ verdict: 'changes_requested' });
    expect(bad.kind === 'final' && bad.output.text).toMatch(/policy/);
    const empty = (await p.generate(req('reviewer'))).action;
    expect(empty.kind === 'final' && (empty.output.data as any).checklist.find((c: any) => c.item === 'completeness').pass).toBe(false);
  });

  it('manager: final plan', async () => {
    const a = (await p.generate(req('manager'))).action;
    expect(a.kind).toBe('final');
    expect(a.kind === 'final' && a.output.text).toMatch(/1\. Research/);
  });

  it('every action validates against AgentActionSchema and respects limits', async () => {
    for (const role of ['researcher', 'analyst', 'writer', 'reviewer', 'manager', 'x']) {
      const res = await p.generate(req(role, { objective: 'z'.repeat(30000) }));
      expect(AgentActionSchema.safeParse(res.action).success).toBe(true);
    }
  });
});

describe('tool-list respect', () => {
  it('never emits a tool that is not in request.tools', async () => {
    for (const role of ['researcher', 'analyst', 'writer', 'reviewer', 'manager']) {
      for (const scenario of [undefined, 'sensitive_publish', 'sensitive_email', 'sensitive_export']) {
        const res = await p.generate(req(role, { simulation: { scenario }, upstream: [{ stepId: 'u', text: 'a 10 b 20' }] }, []));
        expect(res.action.kind).toBe('final');
      }
    }
    const only = await p.generate(req('writer', {}, [spec('calculate')]));
    expect(only.action.kind).toBe('final');
  });
  it('sensitive scenarios request the sensitive tool only when listed, and once', async () => {
    const cases: Array<[string, string]> = [['sensitive_publish', 'publish_report'], ['sensitive_email', 'send_external_email'], ['sensitive_export', 'export_confidential_records']];
    for (const [scenario, tool] of cases) {
      const tr = [{ tool: 'generate_report', input: {}, output: {} }];
      const a = (await p.generate(req('writer', { simulation: { scenario }, toolResults: tr }))).action;
      expect(a).toMatchObject({ kind: 'tool_call', tool });
      const after = (await p.generate(req('writer', { simulation: { scenario }, toolResults: [...tr, { tool, input: {}, output: { error: 'denied' } }] }))).action;
      expect(after.kind).toBe('final');
    }
  });
});

describe('failure injection', () => {
  it('fails transiently while attempt <= failTransientTimes then succeeds', async () => {
    const sim = { failTransientTimes: 2 };
    for (const attempt of [1, 2]) {
      const e = await p.generate(req('manager', { attempt, simulation: sim })).catch((x) => x);
      expect(e).toBeInstanceOf(ProviderError); expect(e.code).toBe('transient'); expect(e.retryable).toBe(true);
    }
    expect((await p.generate(req('manager', { attempt: 3, simulation: sim }))).action.kind).toBe('final');
  });
  it('malformed => ProviderError malformed_output carrying usage', async () => {
    const e = await p.generate(req('manager', { simulation: { malformed: true } })).catch((x) => x);
    expect(e).toBeInstanceOf(ProviderError); expect(e.code).toBe('malformed_output'); expect(e.usage.inputTokens).toBeGreaterThan(0);
  });
  it('budget_hog inflates usage 20x deterministically', async () => {
    const base = await p.generate(req('manager')); const hog = await p.generate(req('manager', { simulation: { scenario: 'budget_hog' } }));
    expect(hog.usage.inputTokens).toBe(base.usage.inputTokens * 20);
    expect(hog.usage.outputTokens).toBe(base.usage.outputTokens * 20);
  });
  it('latency is awaited and abortable', async () => {
    const t0 = performance.now();
    await p.generate(req('manager', { simulation: { latencyMs: 40 } }));
    expect(performance.now() - t0).toBeGreaterThanOrEqual(35);
    const ctl = new AbortController(); const pr = p.generate(req('manager', { simulation: { latencyMs: 5000 }, signal: ctl.signal }));
    setTimeout(() => ctl.abort(), 10);
    const e = await pr.catch((x) => x); expect(e).toBeInstanceOf(ProviderError); expect(e.retryable).toBe(false);
    const pre = new AbortController(); pre.abort();
    await expect(p.generate(req('manager', { signal: pre.signal }))).rejects.toBeInstanceOf(ProviderError);
  });
});

describe('factory', () => {
  it('createProvider / providerFromEnv', () => {
    expect(createProvider('simulation').mode).toBe('simulation');
    expect(() => createProvider('openai')).toThrow(/apiKey/);
    expect(providerFromEnv({}).name).toBe('simulation');
    expect(() => providerFromEnv({ NEXORA_PROVIDER: 'openai' })).toThrow(/OPENAI_API_KEY/);
    const live = providerFromEnv({ NEXORA_PROVIDER: 'openai', OPENAI_API_KEY: 'sk-test-abcdefghijklmnopqrstuvwxyz', OPENAI_BASE_URL: 'http://127.0.0.1:1/v1' });
    expect(live.mode).toBe('live');
    expect(JSON.stringify(live)).not.toContain('sk-test');
    expect(() => providerFromEnv({ NEXORA_PROVIDER: 'zzz' })).toThrow();
  });
});
