import type { Priority, TaskStatus } from '@nexora/contracts';
import { COMPANY } from '@nexora/agents';
import type { DemoAgentKey } from './agents';

/**
 * EXACTLY 20 seeded tasks. Only states that are truthful without a live worker are seeded:
 * draft, queued, waiting_dependency, completed (with a clearly marked seeded artifact), failed (with a reason), cancelled.
 * 'running', 'awaiting_approval' and 'budget_blocked' are NEVER seeded: they arise from real runs of the scenarios.
 */
export type SeedableTaskStatus = Extract<TaskStatus, 'draft' | 'queued' | 'waiting_dependency' | 'completed' | 'failed' | 'cancelled'>;

export interface DemoArtifactSpec { key: string; title: string; content: string }
export interface DemoTaskSpec {
  key: string; title: string; objective: string; status: SeedableTaskStatus; priority: Priority;
  deadline: string | null; assignedAgent: DemoAgentKey | null; routing: 'manual' | 'auto';
  requiredCapabilities: string[]; expectedDeliverables: string[];
  parent: string | null; dependsOn: string[]; attempts: number; failureReason: string | null;
  createdAt: string; completedAt: string | null; artifact: DemoArtifactSpec | null;
}

/* ---- artifact bodies are computed from the fictional dataset: nothing is typed in by hand that the data cannot back up ---- */
const F = COMPANY.financials;
const q = (name: string) => F.find((x) => x.quarter === name)!;
const usd = (n: number) => n.toLocaleString('en-US');
const pct = (a: number, b: number) => (Math.round(((b - a) / a) * 1000) / 10).toFixed(1);
const BANNER = '> **Seeded demonstration artifact.** Produced by the Asteriq demo seed from the fictional Asteriq dataset, not by a live agent run. Figures are computed from the demonstration dataset.\n\n';

const q3 = q('2026-Q3'), q2 = q('2026-Q2'), q4p = q('2025-Q4'), q1 = q('2026-Q1');
const financialSummary = `${BANNER}# Quarterly financial summary: 2026-Q3\n\nRevenue was ${usd(q3.revenueUsd)} dollars in 2026-Q3, up ${pct(q2.revenueUsd, q3.revenueUsd)} percent on 2026-Q2 (${usd(q2.revenueUsd)} dollars). Gross margin was ${q3.grossMarginPct.toFixed(1)} percent (${q2.grossMarginPct.toFixed(1)} percent in Q2) and operating income ${usd(q3.operatingIncomeUsd)} dollars.\n\n| Metric | 2025-Q4 | 2026-Q2 | 2026-Q3 |\n|---|---|---|---|\n| Revenue (USD) | ${usd(q4p.revenueUsd)} | ${usd(q2.revenueUsd)} | ${usd(q3.revenueUsd)} |\n| Gross margin % | ${q4p.grossMarginPct.toFixed(1)} | ${q2.grossMarginPct.toFixed(1)} | ${q3.grossMarginPct.toFixed(1)} |\n| Churn % | ${q4p.churnPct.toFixed(1)} | ${q2.churnPct.toFixed(1)} | ${q3.churnPct.toFixed(1)} |\n| Net revenue retention % | ${q4p.nrrPct.toFixed(1)} | ${q2.nrrPct.toFixed(1)} | ${q3.nrrPct.toFixed(1)} |\n| NPS | ${q4p.nps} | ${q2.nps} | ${q3.nps} |\n\n## Sources\n- financials dataset (quarters 2025-Q4, 2026-Q2, 2026-Q3)\n`;

const latencyLessons = `${BANNER}# Lessons from the report-latency regression\n\nThe 95th percentile report latency rose from ${q4p.p95ReportLatencySec} seconds (2025-Q4) to ${q1.p95ReportLatencySec} seconds in 2026-Q1 and ${q2.p95ReportLatencySec} seconds in 2026-Q2, then recovered to ${q3.p95ReportLatencySec} seconds in 2026-Q3. Support tickets went from ${usd(q4p.supportTickets)} to ${usd(q2.supportTickets)} per quarter at the peak; net revenue retention fell from ${q4p.nrrPct.toFixed(1)} to ${q2.nrrPct.toFixed(1)} percent.\n\n## Lessons\n1. Add production-scale load tests (the regression escaped because tests used small synthetic workspaces).\n2. Publish a status page and answer latency tickets within one business day.\n3. Contact affected Enterprise accounts proactively.\n\n## Sources\n- doc-008 Incident review: report latency regression\n- financials dataset\n`;

const quantara = COMPANY.competitors.find((c) => c.id === 'cmp-quantara')!;
const quantaraBrief = `${BANNER}# Competitor brief: ${quantara.name}\n\n${quantara.description} Internal estimate of market share: ${quantara.marketSharePct.toFixed(1)} percent.\n\n## Strengths\n${quantara.strengths.map((s) => `- ${s}`).join('\n')}\n\n## Weaknesses\n${quantara.weaknesses.map((s) => `- ${s}`).join('\n')}\n\n## List prices\n${quantara.pricing.map((p) => `- ${p.name}: ${usd(p.priceUsd)} dollars ${p.unit.replace(/_/g, ' ')} (${p.notes})`).join('\n')}\n\n## Sources\n- cmp-quantara, doc-001 (market share figures are internal estimates)\n`;

const themeCounts = new Map<string, { n: number; sum: number }>();
for (const f of COMPANY.feedback) for (const t of f.topics) { const c = themeCounts.get(t) ?? { n: 0, sum: 0 }; c.n++; c.sum += f.rating; themeCounts.set(t, c); }
const themeRows = [...themeCounts.entries()].sort((a, b) => b[1].n - a[1].n || a[0].localeCompare(b[0])).slice(0, 6)
  .map(([t, c]) => `| ${t} | ${c.n} | ${(Math.round((c.sum / c.n) * 10) / 10).toFixed(1)} |`).join('\n');
const avgRating = (Math.round((COMPANY.feedback.reduce((s, f) => s + f.rating, 0) / COMPANY.feedback.length) * 10) / 10).toFixed(1);
const feedbackDigest = `${BANNER}# Customer feedback theme digest\n\nBased on ${COMPANY.feedback.length} feedback records (average rating ${avgRating} of 5). Small sample: compare by plan before generalising.\n\n| Theme | Mentions | Average rating |\n|---|---|---|\n${themeRows}\n\n## Sources\n- feedback dataset (${COMPANY.feedback.length} records)\n`;

const execSummary = `${BANNER}# Executive summary (edited)\n\nAsteriq grew revenue ${pct(q2.revenueUsd, q3.revenueUsd)} percent quarter on quarter to ${usd(q3.revenueUsd)} dollars in 2026-Q3. Report latency recovered to ${q3.p95ReportLatencySec} seconds at the 95th percentile but is still above the ${q4p.p95ReportLatencySec}-second level of 2025-Q4. Priority: finish the latency fix and stabilise retention.\n`;

const D = (day: string) => `${day}T17:00:00.000Z`;
const T = (day: string, hh = '09:00') => `${day}T${hh}:00.000Z`;

type Partial2 = Partial<DemoTaskSpec> & Pick<DemoTaskSpec, 'key' | 'title' | 'objective' | 'status' | 'priority' | 'createdAt'>;
const t = (p: Partial2): DemoTaskSpec => ({
  deadline: null, assignedAgent: null, routing: 'manual', requiredCapabilities: [], expectedDeliverables: [],
  parent: null, dependsOn: [], attempts: 0, failureReason: null, completedAt: null, artifact: null, ...p,
});

export const DEMO_TASKS: readonly DemoTaskSpec[] = [
  // --- dependency chain of three (queued -> waiting -> waiting) ---
  t({ key: 'pricing-collect', title: 'Collect competitor price points for the Q1 pricing review', status: 'queued', priority: 'high', createdAt: T('2026-12-08'),
    objective: 'Collect current list prices for the six tracked competitors from the competitor dataset and briefs. Record plan names, units and minimums with source ids.',
    assignedAgent: 'atlas', routing: 'manual', deadline: D('2026-12-18'), expectedDeliverables: ['Price table with source ids'] }),
  t({ key: 'pricing-model', title: 'Model pricing scenarios for Insight Professional', status: 'waiting_dependency', priority: 'high', createdAt: T('2026-12-08'),
    objective: 'Using the collected competitor price points, model three price scenarios for Asteriq Insight Professional and compute the gap to each competitor with the calculate tool.',
    assignedAgent: 'vector', dependsOn: ['pricing-collect'], deadline: D('2026-12-22'), expectedDeliverables: ['Scenario table with computed gaps'] }),
  t({ key: 'pricing-memo', title: 'Draft the pricing recommendation memo', status: 'waiting_dependency', priority: 'high', createdAt: T('2026-12-08'),
    objective: 'Write a one-page recommendation memo from the pricing scenarios. Follow the pricing policy: analysis and drafting only, no quotes.',
    assignedAgent: 'scribe', dependsOn: ['pricing-model'], deadline: D('2026-12-23'), expectedDeliverables: ['Recommendation memo (markdown)'] }),
  // --- parent task with subtasks (parentTaskId) ---
  t({ key: 'retention-plan', title: 'Q1 retention recovery plan', status: 'draft', priority: 'critical', createdAt: T('2026-12-05'),
    objective: 'Produce a retention recovery plan after the 2026 report-latency regression: quantify churn by segment, summarise lessons learned, and recommend three actions.',
    routing: 'auto', requiredCapabilities: ['planning', 'coordination'], deadline: D('2027-01-15'), expectedDeliverables: ['Plan with three prioritised actions'] }),
  t({ key: 'churn-segments', title: 'Quantify churn and retention by segment', status: 'queued', priority: 'high', createdAt: T('2026-12-05'),
    objective: 'Compute churn percentage, net revenue retention and customer counts per quarter from the financials dataset and compare 2025-Q4 with 2026-Q2 and 2026-Q3.',
    parent: 'retention-plan', routing: 'auto', requiredCapabilities: ['data_analysis', 'statistics'], deadline: D('2026-12-30'), expectedDeliverables: ['Quarterly churn and NRR table'] }),
  t({ key: 'latency-lessons', title: 'Summarise lessons from the report-latency incident', status: 'completed', priority: 'medium', createdAt: T('2026-12-05'),
    objective: 'Read the incident review and summarise the cause, response and lessons in one page with the key latency and ticket figures.',
    parent: 'retention-plan', assignedAgent: 'atlas', attempts: 1, completedAt: T('2026-12-06', '15:20'), expectedDeliverables: ['One-page lessons summary'],
    artifact: { key: 'latency-lessons', title: 'Lessons from the report-latency regression (seeded)', content: latencyLessons } }),
  // --- board pack depends on the memo chain AND a completed task ---
  t({ key: 'board-pack', title: 'Assemble the board pack: pricing and retention', status: 'waiting_dependency', priority: 'medium', createdAt: T('2026-12-09'),
    objective: 'Assemble the pricing memo and the latency lessons into a single board pack with an executive summary.',
    assignedAgent: 'scribe', dependsOn: ['pricing-memo', 'latency-lessons'], deadline: D('2027-01-08'), expectedDeliverables: ['Board pack (markdown)'] }),
  // --- stand-alone queued / draft tasks ---
  t({ key: 'onboarding-gaps', title: 'Find onboarding gaps behind Starter-plan feedback', status: 'queued', priority: 'medium', createdAt: T('2026-12-10'),
    objective: 'Search the feedback and the onboarding playbook for onboarding problems on the Starter plan and list the top three with record ids.',
    routing: 'auto', requiredCapabilities: ['market_research', 'document_retrieval'], expectedDeliverables: ['Top three onboarding gaps with record ids'] }),
  t({ key: 'api-limits-brief', title: 'Brief the team on API rate-limit complaints', status: 'queued', priority: 'medium', createdAt: T('2026-12-10'),
    objective: 'Gather Atlas API feedback and the fair-use policy and explain why customers hit limits without warning and how DataHarbor is mentioned as an alternative.',
    assignedAgent: 'atlas', routing: 'manual', deadline: D('2026-12-28'), expectedDeliverables: ['Short brief with sources'] }),
  t({ key: 'brand-voice-check', title: 'Check the quarterly newsletter against the brand voice guide', status: 'draft', priority: 'low', createdAt: T('2026-12-11'),
    objective: 'Review the draft quarterly newsletter against the brand voice and style guide and list required edits.',
    assignedAgent: 'sentinel', expectedDeliverables: ['List of required edits'] }),
  t({ key: 'hiring-scan', title: 'Scan competitor hiring signals', status: 'draft', priority: 'low', createdAt: T('2026-12-11'),
    objective: 'Look for evidence in the competitor data of hiring or product-change signals worth tracking. If the dataset has none, say so.',
    routing: 'auto', requiredCapabilities: ['market_research', 'competitor_monitoring'], expectedDeliverables: ['Signals list or a statement that none exist'] }),
  t({ key: 'apac-research', title: 'Research APAC expansion opportunities', status: 'draft', priority: 'medium', createdAt: T('2026-12-12'),
    objective: 'Summarise what the customer and competitor data say about the APAC region: customers by plan, notable feedback and competitor presence.',
    routing: 'auto', requiredCapabilities: ['market_research', 'source_analysis'], deadline: D('2027-01-20'), expectedDeliverables: ['APAC evidence summary'] }),
  // --- completed (with seeded artifacts) ---
  t({ key: 'q3-financials', title: 'Summarise the 2026-Q3 financial results', status: 'completed', priority: 'medium', createdAt: T('2026-11-02'),
    objective: 'Summarise 2026-Q3 revenue, margin, churn, NRR and NPS against 2026-Q2 and 2025-Q4 using the calculate tool for every comparison.',
    assignedAgent: 'vector', attempts: 1, completedAt: T('2026-11-03', '11:45'), expectedDeliverables: ['Quarterly summary table'],
    artifact: { key: 'q3-financials', title: 'Quarterly financial summary 2026-Q3 (seeded)', content: financialSummary } }),
  t({ key: 'quantara-brief', title: 'Competitor brief: Quantara Analytics', status: 'completed', priority: 'high', createdAt: T('2026-11-04'),
    objective: 'Write a competitor brief on Quantara Analytics covering strengths, weaknesses and list prices with source ids.',
    assignedAgent: 'atlas', attempts: 1, completedAt: T('2026-11-05', '10:10'), expectedDeliverables: ['Competitor brief'],
    artifact: { key: 'quantara-brief', title: 'Competitor brief: Quantara Analytics (seeded)', content: quantaraBrief } }),
  t({ key: 'feedback-digest', title: 'Customer feedback theme digest', status: 'completed', priority: 'medium', createdAt: T('2026-11-09'),
    objective: 'Group customer feedback into themes with mention counts and average ratings.',
    assignedAgent: 'scribe', attempts: 2, completedAt: T('2026-11-10', '16:30'), expectedDeliverables: ['Theme digest table'],
    artifact: { key: 'feedback-digest', title: 'Customer feedback theme digest (seeded)', content: feedbackDigest } }),
  t({ key: 'exec-summary-edit', title: 'Polish the executive summary wording', status: 'completed', priority: 'low', createdAt: T('2026-11-12'),
    objective: 'Edit the Q3 executive summary for clarity and brand voice. No new claims.',
    assignedAgent: 'scribe', attempts: 1, completedAt: T('2026-11-12', '14:05'), expectedDeliverables: ['Edited summary'],
    artifact: { key: 'exec-summary-edit', title: 'Executive summary (edited, seeded)', content: execSummary } }),
  // --- failed ---
  t({ key: 'export-enterprise', title: 'Export Enterprise customer list for the renewal review', status: 'failed', priority: 'high', createdAt: T('2026-11-16'),
    objective: 'Export the Enterprise customer records (minimum necessary fields) for the renewal risk review.',
    assignedAgent: 'vector', attempts: 1, failureReason: 'Approval expired after 24 hours without a human decision, so export_confidential_records never ran (data-export policy).',
    expectedDeliverables: ['CSV export of Enterprise customers'] }),
  t({ key: 'press-release', title: 'Publish the partnership press release', status: 'failed', priority: 'critical', createdAt: T('2026-11-18'),
    objective: 'Draft and publish a press release about the new partner programme.',
    assignedAgent: 'scribe', attempts: 2, failureReason: 'Review failed: the draft named a competitor without legal review and contained a customer contact address (publication policy). Revise and resubmit.',
    expectedDeliverables: ['Reviewed press release'] }),
  // --- cancelled ---
  t({ key: 'weekly-digest-send', title: 'Send the weekly customer digest email', status: 'cancelled', priority: 'low', createdAt: T('2026-11-20'),
    objective: 'Send the weekly customer digest to the external mailing list.', assignedAgent: 'scribe', expectedDeliverables: ['Sent digest'] }),
  t({ key: 'renewal-pricing-dup', title: 'Renewal pricing analysis (duplicate)', status: 'cancelled', priority: 'medium', createdAt: T('2026-11-21'),
    objective: 'Analyse renewal pricing for Enterprise accounts.', assignedAgent: 'vector', expectedDeliverables: ['Renewal price analysis'] }),
];

export const DEMO_TASK_COUNT = 20;
