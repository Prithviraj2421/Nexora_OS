import { COMPANY } from '../company-data';

export const DATASETS = ['competitors', 'feedback', 'financials', 'documents'] as const;
export type Dataset = (typeof DATASETS)[number];

export interface SearchResult { id: string; title: string; score: number; snippet: string; data: Record<string, unknown> }
interface Doc { id: string; title: string; tags: string; body: string; data: Record<string, unknown> }

const STOP = new Set(['the', 'a', 'an', 'and', 'or', 'of', 'to', 'in', 'on', 'for', 'is', 'are', 'was', 'were', 'be', 'by', 'with', 'at', 'as', 'it', 'its', 'this', 'that', 'we', 'our', 'us', 'what', 'which', 'how', 'do', 'does', 'about', 'from']);
const words = (s: string) => s.toLowerCase().replace(/_/g, ' ').split(/[^a-z0-9]+/).filter(Boolean);
/** very light stemmer: enough to match plural/-ing/-ed variants deterministically (not linguistic) */
const stem = (w: string) => (w.length > 5 && w.endsWith('ing') ? w.slice(0, -3) : w.length > 4 && w.endsWith('ies') ? w.slice(0, -3) + 'y' : w.length > 4 && w.endsWith('ed') ? w.slice(0, -2) : w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w);
const tokens = (s: string, dropStop = true) => words(s).filter((w) => !dropStop || !STOP.has(w)).map(stem);

function buildDocs(dataset: Dataset): Doc[] {
  switch (dataset) {
    case 'competitors': return COMPANY.competitors.map((c) => ({
      id: c.id, title: c.name, tags: `${c.segment}`,
      body: `${c.description} Strengths: ${c.strengths.join('; ')}. Weaknesses: ${c.weaknesses.join('; ')}. Pricing: ${c.pricing.map((p) => `${p.name} ${p.priceUsd} USD ${p.unit} (${p.notes})`).join('; ')}. Market share ${c.marketSharePct}%.`,
      data: c as unknown as Record<string, unknown>,
    }));
    case 'feedback': return COMPANY.feedback.map((f) => ({
      id: f.id, title: `${f.customer} - ${f.product} (${f.plan}, ${f.rating}/5)`, tags: `${f.topics.join(' ')} ${f.sentiment} ${f.plan}`, body: f.text,
      data: f as unknown as Record<string, unknown>,
    }));
    case 'financials': return COMPANY.financials.map((q) => ({
      id: q.quarter, title: `Quarterly metrics ${q.quarter}`, tags: 'financials revenue churn retention latency nps tickets customers',
      body: `Revenue ${q.revenueUsd} USD, gross margin ${q.grossMarginPct}%, operating income ${q.operatingIncomeUsd} USD, ${q.customersEnd} customers, churn ${q.churnPct}%, net revenue retention ${q.nrrPct}%, p95 report latency ${q.p95ReportLatencySec} seconds, support tickets ${q.supportTickets}, NPS ${q.nps}.`,
      data: q as unknown as Record<string, unknown>,
    }));
    case 'documents': return COMPANY.documents.map((d) => ({
      id: d.id, title: d.title, tags: d.category, body: d.content,
      data: { category: d.category, updated: d.updated, wordCount: d.content.split(/\s+/).filter(Boolean).length },
    }));
  }
}
const CACHE = new Map<Dataset, Array<Doc & { t: string[]; g: string[]; b: string[]; lower: string }>>();
function index(dataset: Dataset) {
  let v = CACHE.get(dataset);
  if (!v) { v = buildDocs(dataset).map((d) => ({ ...d, t: tokens(d.title, false), g: tokens(d.tags, false), b: tokens(d.body, false), lower: `${d.title} ${d.body}`.toLowerCase() })); CACHE.set(dataset, v); }
  return v;
}

/** tf of a query stem in a token list: exact = 1, prefix (query stem >= 4 chars) = 0.5 */
function tf(list: string[], q: string): number {
  let n = 0; for (const w of list) { if (w === q) n += 1; else if (q.length >= 4 && (w.startsWith(q) || (w.length >= 4 && q.startsWith(w)))) n += 0.5; }
  return n;
}

function snippetOf(body: string, qs: string[]): string {
  const sentences = body.split(/(?<=[.!?])\s+/);
  let best = sentences[0] ?? ''; let bestN = -1;
  for (const s of sentences) { const st = tokens(s, false); const n = qs.reduce((a, q) => a + (tf(st, q) > 0 ? 1 : 0), 0); if (n > bestN) { best = s; bestN = n; } }
  return best.length > 300 ? best.slice(0, 297) + '...' : best;
}

/**
 * Scored keyword search: tf-idf-like. score = sum over query stems of idf * (5*title + 3*tags + min(body,5)) plus a phrase bonus.
 * Deterministic (ties by id). Documents scoring 0 are not returned.
 */
export function searchCompanyData(dataset: Dataset, query: string, limit = 5): { total: number; results: SearchResult[] } {
  const docs = index(dataset);
  const qs = [...new Set(tokens(query))];
  if (qs.length === 0) return { total: 0, results: [] };
  const df = qs.map((q) => docs.reduce((a, d) => a + (tf(d.t, q) + tf(d.g, q) + tf(d.b, q) > 0 ? 1 : 0), 0));
  const phrase = query.trim().toLowerCase();
  const scored: SearchResult[] = [];
  for (const d of docs) {
    let score = 0;
    qs.forEach((q, i) => {
      const idf = Math.log(1 + docs.length / (1 + df[i]!));
      score += idf * (5 * Math.min(tf(d.t, q), 2) + 3 * Math.min(tf(d.g, q), 2) + Math.min(tf(d.b, q), 5));
    });
    if (score <= 0) continue;
    if (qs.length > 1 && d.lower.includes(phrase)) score += 5;
    scored.push({ id: d.id, title: d.title, score: Math.round(score * 1000) / 1000, snippet: snippetOf(d.body, qs), data: d.data });
  }
  scored.sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : 1));
  return { total: scored.length, results: scored.slice(0, limit) };
}
