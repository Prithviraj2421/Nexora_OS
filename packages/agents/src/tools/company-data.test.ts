import { describe, expect, it } from 'vitest';
import { COMPANY } from '../company-data';
import { searchCompanyData } from './company-search';
import { executeTool } from './index';
import { csvCell } from './definitions';

const ctx = { workspaceId: 'w', runId: null, stepId: null, taskId: null, agentId: 'a', simulated: true };
const wc = (s: string) => s.split(/\s+/).filter(Boolean).length;

describe('COMPANY dataset integrity', () => {
  it('has the required shape and counts', () => {
    expect(COMPANY.fictional).toBe(true);
    expect(COMPANY.competitors).toHaveLength(6);
    expect(COMPANY.financials).toHaveLength(8);
    expect(COMPANY.documents).toHaveLength(10);
    expect(COMPANY.feedback.length).toBeGreaterThanOrEqual(38); expect(COMPANY.feedback.length).toBeLessThanOrEqual(45);
    expect(COMPANY.products.length).toBeGreaterThanOrEqual(1);
  });
  it('ids are unique within and across collections where referenced', () => {
    for (const col of [COMPANY.competitors, COMPANY.feedback, COMPANY.documents, COMPANY.customers, COMPANY.products]) {
      expect(new Set(col.map((x) => x.id)).size).toBe(col.length);
    }
    expect(new Set(COMPANY.financials.map((q) => q.quarter)).size).toBe(8);
  });
  it('documents are 120-300 words', () => {
    for (const d of COMPANY.documents) { const n = wc(d.content); expect(n, `${d.id} has ${n} words`).toBeGreaterThanOrEqual(120); expect(n, `${d.id} has ${n} words`).toBeLessThanOrEqual(300); }
  });
  it('market shares are consistent (sum to 100 with ours and the remainder)', () => {
    const total = COMPANY.competitors.reduce((a, c) => a + c.marketSharePct, 0) + COMPANY.ourMarketSharePct + COMPANY.otherMarketSharePct;
    expect(Math.round(total * 10) / 10).toBe(100);
  });
  it('competitor pricing tiers are well formed', () => {
    for (const c of COMPANY.competitors) {
      expect(c.pricing.length).toBeGreaterThanOrEqual(3); expect(c.strengths.length).toBeGreaterThan(0); expect(c.weaknesses.length).toBeGreaterThan(0);
      for (const p of c.pricing) { expect(Number.isFinite(p.priceUsd) && p.priceUsd >= 0).toBe(true); }
    }
  });
  it('feedback is consistent: ratings 1-5, sentiment matches rating, customers exist with matching plan, themes recur', () => {
    const byId = new Map(COMPANY.customers.map((c) => [c.id, c]));
    for (const f of COMPANY.feedback) {
      expect([1, 2, 3, 4, 5]).toContain(f.rating);
      expect(f.sentiment).toBe(f.rating >= 4 ? 'positive' : f.rating === 3 ? 'neutral' : 'negative');
      const c = byId.get(f.customerId); expect(c, f.id).toBeDefined();
      expect(c!.name).toBe(f.customer); expect(c!.plan).toBe(f.plan);
      expect(f.text.length).toBeGreaterThan(40); expect(f.topics.length).toBeGreaterThan(0);
    }
    const count = (t: string) => COMPANY.feedback.filter((f) => f.topics.includes(t)).length;
    for (const t of ['reporting_latency', 'onboarding', 'pricing', 'api_limits']) expect(count(t), t).toBeGreaterThanOrEqual(6);
    const sentiments = new Set(COMPANY.feedback.map((f) => f.sentiment)); expect(sentiments.size).toBe(3);
  });
  it('financial rows are arithmetically consistent and the latency story holds', () => {
    let prev: number | null = null;
    for (const q of COMPANY.financials) {
      expect(q.grossProfitUsd).toBe(q.revenueUsd - q.cogsUsd);
      expect(q.operatingIncomeUsd).toBe(q.grossProfitUsd - q.opexUsd);
      expect(q.arrUsd).toBe(q.revenueUsd * 4);
      expect(q.grossMarginPct).toBeCloseTo((q.grossProfitUsd / q.revenueUsd) * 100, 0);
      if (prev !== null) expect(q.customersEnd).toBe(prev + q.newCustomers - q.churnedCustomers);
      prev = q.customersEnd;
    }
    const q = Object.fromEntries(COMPANY.financials.map((r) => [r.quarter, r]));
    expect(q['2026-Q2']!.p95ReportLatencySec).toBeGreaterThan(q['2025-Q4']!.p95ReportLatencySec * 4);
    expect(q['2026-Q2']!.nps).toBeLessThan(q['2025-Q4']!.nps);
    expect(q['2026-Q3']!.p95ReportLatencySec).toBeLessThan(q['2026-Q2']!.p95ReportLatencySec);
  });
  it('is deeply frozen at the top level and deterministic', () => {
    expect(Object.isFrozen(COMPANY)).toBe(true);
    expect(JSON.stringify(COMPANY)).toBe(JSON.stringify(COMPANY));
  });
});

describe('search_company_data ranking', () => {
  it('finds the right competitor first', () => {
    expect(searchCompanyData('competitors', 'enterprise BI partner network').results[0]!.id).toBe('cmp-quantara');
    expect(searchCompanyData('competitors', 'low-cost developer API').results[0]!.id).toBe('cmp-dataharbor');
    expect(searchCompanyData('competitors', 'Lumenly').results[0]!.id).toBe('cmp-lumenly');
  });
  it('ranks feedback about the topic above unrelated feedback; scores are sorted and positive', () => {
    const r = searchCompanyData('feedback', 'report latency slow', 10);
    expect(r.results.length).toBeGreaterThan(3);
    const scores = r.results.map((x) => x.score);
    expect([...scores].sort((a, b) => b - a)).toEqual(scores);
    expect(scores.every((s) => s > 0)).toBe(true);
    const top = r.results.slice(0, 5).map((x) => COMPANY.feedback.find((f) => f.id === x.id)!);
    expect(top.every((f) => f.topics.includes('reporting_latency'))).toBe(true);
  });
  it('matches plural/stem variants and topic tags', () => {
    expect(searchCompanyData('feedback', 'onboarding').total).toBeGreaterThanOrEqual(6);
    expect(searchCompanyData('feedback', 'API limit').results[0]!.data).toMatchObject({ product: 'Asteriq Atlas API' });
  });
  it('documents and financials', () => {
    expect(searchCompanyData('documents', 'publication approval external email').results[0]!.id).toBe('doc-005');
    expect(searchCompanyData('documents', 'rate limits fair use').results[0]!.id).toBe('doc-010');
    expect(searchCompanyData('financials', '2026-Q2 churn latency').results[0]!.id).toBe('2026-Q2');
  });
  it('is deterministic, honours limit, and returns nothing for stopword-only or unmatched queries', () => {
    expect(searchCompanyData('feedback', 'pricing', 3).results).toHaveLength(3);
    expect(JSON.stringify(searchCompanyData('feedback', 'pricing'))).toBe(JSON.stringify(searchCompanyData('feedback', 'pricing')));
    expect(searchCompanyData('feedback', 'the of and').total).toBe(0);
    expect(searchCompanyData('feedback', 'xyzzyplugh').total).toBe(0);
  });
  it('tool wrapper validates and returns the output schema', async () => {
    const ok = await executeTool(null as never, { tool: 'search_company_data', input: { query: 'pricing policy', dataset: 'documents', limit: 2 }, ctx });
    expect(ok.ok).toBe(true);
    if (ok.ok) { const o = ok.output as { results: Array<{ id: string }>; source: string }; expect(o.results).toHaveLength(2); expect(o.source).toContain('fictional'); }
    const bad = await executeTool(null as never, { tool: 'search_company_data', input: { query: 'x', dataset: 'nope' }, ctx });
    expect(bad.ok).toBe(false);
    const doc = await executeTool(null as never, { tool: 'read_document', input: { id: 'doc-003' }, ctx });
    expect(doc.ok && (doc.output as { title: string }).title).toBe('Pricing policy');
    const missing = await executeTool(null as never, { tool: 'read_document', input: { id: 'doc-999' }, ctx });
    expect(missing).toMatchObject({ ok: false, code: 'handler_error' });
    const unknown = await executeTool(null as never, { tool: 'rm_rf', input: {}, ctx });
    expect(unknown).toMatchObject({ ok: false, code: 'unknown_tool' });
  });
});

describe('csvCell', () => {
  it('quotes and defuses spreadsheet formulas', () => {
    expect(csvCell('=HYPERLINK("http://x")')).toBe('"\'=HYPERLINK(""http://x"")"');
    expect(csvCell('+1')).toBe("'+1"); expect(csvCell('@SUM(A1)')).toBe("'@SUM(A1)");
    expect(csvCell('a,b')).toBe('"a,b"'); expect(csvCell('plain')).toBe('plain'); expect(csvCell(null)).toBe('');
  });
});
