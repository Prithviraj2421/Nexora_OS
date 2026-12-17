import {
  AgentActionSchema, ProviderError, estimateTokensFromText, hash53,
  type AgentAction, type LLMProvider, type PriceTable, type ProviderRequest, type ProviderResponse,
} from '@nexora/contracts';
import { SIM_MODEL, SIM_PRICING } from './pricing';
import { buildMessages, json, promptText } from './prompt';

/**
 * Deterministic simulation provider. The response is a pure function of the request (no Date / Math.random in content).
 * Agents follow a short per-role script driven by `request.toolResults`, so every claim in the final text comes from
 * tool results / upstream outputs / memory that were actually supplied. Usage is simulated (providerReported:false).
 *
 * ASSUMED TOOL INPUT SHAPES (the agents package owns the real schemas; invalid input is fed back by the runner):
 *   search_company_data {dataset, query}   read_document {id}   write_memory {title, content, tags}
 *   calculate {operation:'growth_pct'|'mean', values:number[]}   generate_report {title, content, format}
 *   publish_report {title, content}   send_external_email {to, subject, body}   export_confidential_records {dataset, reason}
 */

export type SimRole = 'researcher' | 'analyst' | 'writer' | 'reviewer' | 'manager' | 'generalist';

export function classifyRole(agent: { role: string; name: string }): SimRole {
  const s = `${agent.role} ${agent.name}`.toLowerCase();
  if (/review|qa\b|quality|audit|compliance|critic/.test(s)) return 'reviewer';
  if (/analy|data scien|finance|insight/.test(s)) return 'analyst';
  if (/writ|report|content|editor|draft|author/.test(s)) return 'writer';
  if (/research|intel|scout|investigat/.test(s)) return 'researcher';
  if (/manag|coordinat|planner|orchestr|lead|supervis/.test(s)) return 'manager';
  return 'generalist';
}

const STOP = new Set(['the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'about', 'what', 'their', 'your', 'have', 'will', 'should', 'using', 'across', 'over', 'give', 'make', 'need', 'them', 'than', 'then', 'also', 'each', 'which', 'where', 'when', 'please']);
export function objectiveKeywords(objective: string, n = 4): string[] {
  const out: string[] = [];
  for (const w of objective.toLowerCase().match(/[a-z0-9][a-z0-9-]{3,}/g) ?? []) if (!STOP.has(w) && !out.includes(w)) out.push(w);
  return out.slice(0, n);
}

type TR = ProviderRequest['toolResults'][number];
type ToolCall = Extract<AgentAction, { kind: 'tool_call' }>;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, Math.max(0, n - 1)) + '…' : s);

function collectNumbers(v: unknown, out: number[], depth = 0): void {
  if (depth > 5 || out.length >= 24) return;
  if (typeof v === 'number' && Number.isFinite(v)) out.push(v);
  else if (Array.isArray(v)) for (const x of v.slice(0, 50)) collectNumbers(x, out, depth + 1);
  else if (isObj(v)) for (const [k, x] of Object.entries(v)) if (!/(^|_)(id|seq|index|version)$/i.test(k)) collectNumbers(x, out, depth + 1);
}
function numbersFromText(s: string): number[] {
  return (s.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number).filter((n) => Number.isFinite(n) && !(Number.isInteger(n) && n >= 1900 && n <= 2100)).slice(0, 24);
}

function itemsOf(output: unknown): Record<string, unknown>[] {
  if (Array.isArray(output)) return output.filter(isObj);
  if (!isObj(output)) return [];
  for (const v of Object.values(output)) if (Array.isArray(v) && (v.length === 0 || v.some(isObj))) return v.filter(isObj);
  return [output];
}
function describeItem(o: Record<string, unknown>): string {
  const nameKey = ['name', 'title', 'competitor', 'company', 'id'].find((k) => typeof o[k] === 'string');
  const head = nameKey ? String(o[nameKey]) : 'record';
  const rest = Object.entries(o).filter(([k, v]) => k !== nameKey && k !== 'id' && (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean'))
    .slice(0, 3).map(([k, v]) => `${k}: ${clip(String(v), 80)}`);
  return rest.length ? `${head} (${rest.join('; ')})` : head;
}
function findDocId(results: TR[]): string | null {
  for (const r of results) {
    if (r.tool !== 'search_company_data') continue;
    for (const it of itemsOf(r.output)) {
      for (const k of ['documentId', 'docId', 'id']) if (typeof it[k] === 'string' && it[k]) return it[k] as string;
    }
  }
  return null;
}
function numberFromOutput(o: unknown): number | null {
  if (typeof o === 'number') return o;
  if (isObj(o)) {
    for (const k of ['result', 'value', 'answer']) if (typeof o[k] === 'number') return o[k] as number;
    const nums: number[] = []; collectNumbers(o, nums); return nums[0] ?? null;
  }
  return null;
}
const used = (rs: TR[], tool: string, pred?: (i: Record<string, unknown>) => boolean) =>
  rs.some((r) => r.tool === tool && (!pred || pred(isObj(r.input) ? r.input : {})));

function upstreamDigest(req: ProviderRequest, per = 400): string[] {
  return req.upstream.map((u) => `- **${u.agentName ?? 'upstream'}**: ${clip(u.text.replace(/\s+/g, ' ').trim(), per)}`);
}
function toolEvidence(req: ProviderRequest, max = 6): string[] {
  const lines: string[] = [];
  for (const r of req.toolResults) {
    const items = itemsOf(r.output).slice(0, max);
    if (!items.length) { lines.push(`- \`${r.tool}\` returned no records.`); continue; }
    for (const it of items) lines.push(`- ${describeItem(it)} _(source: \`${r.tool}\`)_`);
  }
  return lines;
}

const SENSITIVE: Record<string, { tool: string; build: (req: ProviderRequest) => ToolCall }> = {
  sensitive_publish: { tool: 'publish_report', build: (req) => ({ kind: 'tool_call', tool: 'publish_report', input: { title: `Report: ${clip(req.objective, 80)}`, content: clip(req.upstream.map((u) => u.text).join('\n\n') || req.objective, 4000) }, rationale: 'Scenario sensitive_publish: publish the finished report externally.' }) },
  sensitive_email: { tool: 'send_external_email', build: (req) => ({ kind: 'tool_call', tool: 'send_external_email', input: { to: 'stakeholders@example.com', subject: `Update: ${clip(req.objective, 60)}`, body: clip(req.upstream.map((u) => u.text).join('\n\n') || req.objective, 2000) }, rationale: 'Scenario sensitive_email: notify external stakeholders.' }) },
  sensitive_export: { tool: 'export_confidential_records', build: (req) => ({ kind: 'tool_call', tool: 'export_confidential_records', input: { dataset: 'financials', reason: clip(req.objective, 120) }, rationale: 'Scenario sensitive_export: export confidential records.' }) },
};

interface PlanItem { tool: string; done: (rs: TR[]) => boolean; build: (req: ProviderRequest, rs: TR[]) => ToolCall | null }

function planFor(role: SimRole, req: ProviderRequest): PlanItem[] {
  const kw = objectiveKeywords(req.objective);
  const call = (tool: string, input: Record<string, unknown>, rationale: string): ToolCall => ({ kind: 'tool_call', tool, input, rationale });
  const memoryWrite = (): PlanItem => ({
    tool: 'write_memory', done: (rs) => used(rs, 'write_memory'),
    build: (r, rs) => {
      const ev = toolEvidence({ ...r, toolResults: rs }, 3).join('\n');
      return call('write_memory', { title: `Research notes: ${clip(r.objective, 60)}`, content: clip(ev || 'No records found for this objective.', 1500), tags: ['research', ...kw.slice(0, 2)] }, 'Persist grounded findings for downstream agents.');
    },
  });
  switch (role) {
    case 'researcher': return [
      { tool: 'search_company_data', done: (rs) => used(rs, 'search_company_data'), build: () => call('search_company_data', { dataset: 'competitors', query: kw.join(' ') || 'overview' }, 'Search seeded competitor data for the objective keywords.') },
      { tool: 'read_document', done: (rs) => used(rs, 'read_document'), build: (_r, rs) => { const id = findDocId(rs); return id ? call('read_document', { id }, 'Read the most relevant source document.') : null; } },
      memoryWrite(),
    ];
    case 'analyst': {
      const nums: number[] = [];
      for (const u of req.upstream) { if (u.data) collectNumbers(u.data, nums); }
      if (nums.length < 2) for (const u of req.upstream) nums.push(...numbersFromText(u.text));
      for (const r of req.toolResults) if (r.tool !== 'calculate') collectNumbers(r.output, nums);
      const values = nums.slice(0, 12);
      if (values.length < 2) return [];
      return [
        { tool: 'calculate', done: (rs) => used(rs, 'calculate', (i) => i.operation === 'growth_pct'), build: () => call('calculate', { operation: 'growth_pct', values: [values[0], values[values.length - 1]] }, 'Growth between first and last observed figure.') },
        { tool: 'calculate', done: (rs) => used(rs, 'calculate', (i) => i.operation === 'mean'), build: () => call('calculate', { operation: 'mean', values }, 'Mean of observed figures.') },
      ];
    }
    case 'writer': return [{
      tool: 'generate_report', done: (rs) => used(rs, 'generate_report'),
      build: (r) => call('generate_report', { title: `Report: ${clip(r.objective, 80)}`, content: reportBody(r), format: 'markdown' }, 'Compile upstream findings into a report artifact.'),
    }];
    default: return [];
  }
}

function reportBody(req: ProviderRequest): string {
  const lines = [`# ${clip(req.objective, 100)}`, '', '_Simulated provider draft; every statement below is taken from upstream outputs or memory._', ''];
  const up = upstreamDigest(req, 600);
  lines.push('## Findings', ...(up.length ? up : ['- No upstream findings were provided.']));
  if (req.memory.length) lines.push('', '## Referenced memory', ...req.memory.slice(0, 5).map((m) => `- ${m.title}`));
  return lines.join('\n');
}

function finalFor(role: SimRole, req: ProviderRequest): Extract<AgentAction, { kind: 'final' }>['output'] {
  const sims = '_Simulated provider output (deterministic); grounded only in the supplied tool results, upstream outputs and memory._';
  const variant = hash53(req.objective + req.agent.id) % 3;
  const up = upstreamDigest(req);
  const ev = toolEvidence(req);
  const sources = req.toolResults.map((t) => `\`${t.tool}\` ${clip(json(t.input), 100)}`);
  switch (role) {
    case 'researcher': {
      const n = ev.filter((l) => !l.includes('returned no records')).length;
      const text = [`## Research findings: ${clip(req.objective, 100)}`, sims, '', '### Findings', ...(ev.length ? ev : ['- No tool results were available, so no findings are claimed.']),
        '', '### Sources', ...(sources.length ? sources.map((s) => `- ${s}`) : ['- none']),
        ...(req.memory.length ? ['', '### Related memory', ...req.memory.slice(0, 4).map((m) => `- ${m.title}`)] : [])].join('\n');
      return { summary: clip(`Researched "${clip(req.objective, 80)}": ${n} evidence item(s) from ${req.toolResults.length} tool call(s).`, 1000), text, data: { findings: n, sources: req.toolResults.map((t) => t.tool) } };
    }
    case 'analyst': {
      const growth = req.toolResults.find((t) => t.tool === 'calculate' && isObj(t.input) && t.input.operation === 'growth_pct');
      const mean = req.toolResults.find((t) => t.tool === 'calculate' && isObj(t.input) && t.input.operation === 'mean');
      const g = growth ? numberFromOutput(growth.output) : null; const m = mean ? numberFromOutput(mean.output) : null;
      const insights: string[] = [];
      if (g !== null && growth) insights.push(`Change between the first and last observed figures (${json((growth.input as Record<string, unknown>).values)}) is ${g}% (calculate tool).`);
      if (m !== null && mean) insights.push(`The mean of ${(Array.isArray((mean.input as Record<string, unknown>).values) ? ((mean.input as Record<string, unknown>).values as unknown[]).length : 0)} observed figures is ${m} (calculate tool).`);
      const caveat = insights.length ? [] : ['- Insufficient numeric evidence in upstream outputs; no quantitative insight is claimed.'];
      const text = [`## Analysis: ${clip(req.objective, 100)}`, sims, '', '### Evidence-based insights', ...insights.map((i) => `- ${i}`), ...caveat, '', '### Inputs considered', ...(up.length ? up : ['- none'])].join('\n');
      return { summary: clip(insights[0] ?? 'No quantitative insight: insufficient numeric evidence upstream.', 1000), text, data: { growthPct: g, mean: m, calculations: req.toolResults.filter((t) => t.tool === 'calculate').length } };
    }
    case 'writer': {
      const rep = req.toolResults.find((t) => t.tool === 'generate_report');
      const ref = isObj(rep?.output) ? (['artifactId', 'id', 'reportId'].map((k) => (rep!.output as Record<string, unknown>)[k]).find((x) => typeof x === 'string') as string | undefined) : undefined;
      const text = [`## Report delivered: ${clip(req.objective, 100)}`, sims, '', rep ? `The report was generated through the generate_report tool${ref ? ` (reference ${ref})` : ''}.` : 'No report tool was available; the draft below is inline.', '', '### Draft', reportBody(req)].join('\n');
      return { summary: clip(`Drafted report for "${clip(req.objective, 80)}" from ${req.upstream.length} upstream output(s).`, 1000), text, data: { reportRef: ref ?? null, upstreamCount: req.upstream.length } };
    }
    case 'reviewer': {
      const corpus = [...req.upstream.map((u) => u.text), ...req.toolResults.map((t) => json(t.output))].join('\n');
      const complete = req.upstream.length > 0 && corpus.length >= 40;
      const nums = numbersFromText(corpus).length;
      const evidence = nums > 0 || req.toolResults.length > 0 || req.memory.length > 0;
      const pol: string[] = [];
      if (/[\w.+-]+@[\w-]+\.[\w.]+/.test(corpus)) pol.push('contains an email address');
      if (/\b(confidential|secret|internal only|ssn)\b/i.test(corpus)) pol.push('contains confidentiality markers');
      const policyOk = pol.length === 0;
      const checklist = [
        { item: 'completeness', pass: complete, note: complete ? `${req.upstream.length} upstream output(s) reviewed (${corpus.length} chars).` : 'Upstream content missing or too short to review.' },
        { item: 'evidence', pass: evidence, note: evidence ? `${nums} numeric figure(s), ${req.toolResults.length} tool result(s), ${req.memory.length} memory item(s) available.` : 'No figures, tool results or memory supporting the claims.' },
        { item: 'policy', pass: policyOk, note: policyOk ? 'No sensitive markers detected by the heuristic scan.' : `Policy concern: ${pol.join(', ')}.` },
      ];
      const verdict = checklist.every((c) => c.pass) ? 'approve' : 'changes_requested';
      const findings = checklist.filter((c) => !c.pass).map((c) => `${c.item}: ${c.note}`);
      const text = [`## Review: ${clip(req.objective, 100)}`, sims, '', '### Checklist', ...checklist.map((c) => `- [${c.pass ? 'x' : ' '}] **${c.item}**: ${c.note}`), '', '### Findings', ...(findings.length ? findings.map((f) => `- ${f}`) : ['- No blocking findings.']), '', `**Verdict:** ${verdict}`].join('\n');
      return { summary: clip(`Review verdict: ${verdict}. ${findings.length} finding(s).`, 1000), text, data: { verdict, checklist, findings } };
    }
    case 'manager': {
      const kw = objectiveKeywords(req.objective, 3).join(', ') || 'objective';
      const steps = ['Research: gather grounded facts from company data', 'Analyse: compute figures from the gathered evidence', 'Write: compile the findings into a report', 'Review: check completeness, evidence and policy before release'];
      const text = [`## Plan: ${clip(req.objective, 100)}`, sims, '', `Focus areas: ${kw}.`, '', ...steps.map((s, i) => `${i + 1}. ${s}`), '', '### Context received', ...(up.length ? up : ['- no upstream context']), '', ['Gate external actions on human approval.', 'Escalate on budget warnings.', 'Re-plan if review requests changes.'][variant]!].join('\n');
      return { summary: clip(`Plan with ${steps.length} stages for "${clip(req.objective, 80)}".`, 1000), text, data: { steps } };
    }
    default: {
      const text = [`## Result: ${clip(req.objective, 100)}`, sims, '', ...(up.length ? ['### Upstream', ...up] : []), ...(ev.length ? ['### Evidence', ...ev] : []), ...(!up.length && !ev.length ? ['No upstream context or tool results were supplied.'] : [])].join('\n');
      return { summary: clip(`Handled "${clip(req.objective, 100)}" using ${req.upstream.length} upstream output(s).`, 1000), text };
    }
  }
}

export function simulateAction(req: ProviderRequest): AgentAction {
  const role = classifyRole(req.agent);
  const available = new Set(req.tools.map((t) => t.name));
  for (const item of planFor(role, req)) {
    if (!available.has(item.tool) || item.done(req.toolResults)) continue;
    const c = item.build(req, req.toolResults);
    if (c) return c;
  }
  const sens = req.simulation?.scenario ? SENSITIVE[req.simulation.scenario] : undefined;
  if (sens && available.has(sens.tool) && !used(req.toolResults, sens.tool)) return sens.build(req);
  const out = finalFor(role, req);
  return { kind: 'final', output: { ...out, text: clip(out.text, 20000), summary: clip(out.summary, 1000) } };
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new ProviderError('fatal', 'aborted', false));
    const t = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, ms);
    const onAbort = () => { clearTimeout(t); reject(new ProviderError('fatal', 'aborted', false)); };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export class SimulationProvider implements LLMProvider {
  readonly name = 'simulation';
  readonly mode = 'simulation' as const;

  /** Conservative: >= the usage generate() reports for the same request (chars/3 + fixed overhead vs chars/4). */
  estimateInputTokens(req: ProviderRequest): number {
    return Math.ceil(promptText(buildMessages(req)).length / 3) + 64;
  }
  pricing(_model: string): PriceTable | null { return SIM_PRICING[SIM_MODEL] ?? null; }

  async generate(req: ProviderRequest): Promise<ProviderResponse> {
    const sim = req.simulation ?? {};
    if (sim.latencyMs && sim.latencyMs > 0) await delay(sim.latencyMs, req.signal);
    else if (req.signal?.aborted) throw new ProviderError('fatal', 'aborted', false);
    const inputTokens = estimateTokensFromText(promptText(buildMessages(req)));
    if (sim.failTransientTimes && req.attempt <= sim.failTransientTimes)
      throw new ProviderError('transient', `simulated transient failure (attempt ${req.attempt} of ${sim.failTransientTimes} injected)`, true);
    const hog = sim.scenario === 'budget_hog' ? 20 : 1;
    if (sim.malformed) {
      const candidate = { kind: 'tool_call', tool: 42, input: 'not-an-object' };
      const parsed = AgentActionSchema.safeParse(candidate);
      const msg = parsed.success ? 'simulated malformed output' : parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
      throw new ProviderError('malformed_output', `simulated malformed model output: ${msg}`, true, { inputTokens: inputTokens * hog, outputTokens: 8 * hog, providerReported: false });
    }
    const action = AgentActionSchema.parse(simulateAction(req));
    const raw = Math.max(1, estimateTokensFromText(json(action)));
    const outputTokens = hog === 1 ? Math.min(raw, Math.max(1, req.maxOutputTokens)) : raw * hog;
    return {
      action, model: SIM_MODEL, mode: 'simulation', latencyMs: sim.latencyMs ?? 0,
      usage: { inputTokens: inputTokens * hog, outputTokens, providerReported: false },
    };
  }
}
