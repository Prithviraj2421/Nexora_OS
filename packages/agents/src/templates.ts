import { and, eq, ne, sql, agents, workflows, workflowVersions } from '@nexora/database';
import type { DbOrTx } from '@nexora/database';
import { TOOL_NAMES, WorkflowGraphSchema, validateGraph, type ToolName, type WorkflowGraph, type WorkflowNode, type WorkflowEdge } from '@nexora/contracts';
import { createAgent, AgentServiceError } from './agent-service';

/**
 * Installable team templates. A template is pure data + a graph builder: workflow graphs reference agents by SYMBOLIC KEY
 * (e.g. "atlas") and `build(agentIds)` substitutes the real agent UUIDs at install time.
 *
 * Idempotency (per workspace + template key):
 *  - agents are recognised by `permissionPolicies._template = { key, agentKey }` (non-archived agents only);
 *  - workflows are recognised by `workflows.scenario_key = "template:<key>:<workflowKey>"`.
 * A second install returns the existing rows (created=false) and never duplicates. Installs are serialised with an advisory lock.
 *
 * The `proposedInput` of approval nodes uses `{{input.x}}` / `{{steps.<nodeId>.text}}` placeholders, resolved by the runner;
 * the exact tool input schemas are owned by the tools package.
 */

export interface TemplateAgent {
  key: string; name: string; role: string; description: string; instructions: string;
  capabilityTags: string[]; allowedTools: ToolName[];
  budgetLimitMicro: number; accent: string; shape: string; maxConcurrency?: number; maxIterations?: number;
}
export interface TemplateWorkflow {
  key: string; name: string; description: string; budgetLimitMicro: number;
  /** returns the graph with agent keys replaced by `agentIds[key]` */
  build: (agentIds: Record<string, string>) => WorkflowGraph;
}
export interface TeamTemplate { key: string; name: string; description: string; agents: TemplateAgent[]; workflows: TemplateWorkflow[] }

/* ---------- tiny graph DSL ---------- */
type Pt = [number, number];
const pos = ([c, r]: Pt) => ({ x: c * 280, y: r * 150 });
const start = (id: string, at: Pt, vars: Array<{ name: string; description?: string; required?: boolean; default?: string }>): WorkflowNode =>
  ({ id, type: 'start', position: pos(at), label: 'Start', data: { inputVariables: vars.map((v) => ({ required: true, ...v })) } });
const agentTask = (id: string, at: Pt, agentId: string, title: string, instructions: string, expectedDeliverable?: string): WorkflowNode =>
  ({ id, type: 'agent_task', position: pos(at), label: title, data: { routing: 'manual', agentId, requiredCapabilities: [], title, instructions, ...(expectedDeliverable ? { expectedDeliverable } : {}) } });
const parallel = (id: string, at: Pt, maxConcurrency = 2): WorkflowNode => ({ id, type: 'parallel', position: pos(at), label: 'Run in parallel', data: { maxConcurrency } });
const conditional = (id: string, at: Pt, label: string, condition: Extract<WorkflowNode, { type: 'conditional' }>['data']['condition']): WorkflowNode =>
  ({ id, type: 'conditional', position: pos(at), label, data: { condition } });
const approval = (id: string, at: Pt, agentId: string, o: { title: string; description: string; tool: string; input: Record<string, unknown>; riskLevel?: 'low' | 'medium' | 'high' | 'critical'; riskCategory?: 'publication' | 'external_communication' }): WorkflowNode =>
  ({ id, type: 'approval', position: pos(at), label: o.title, data: { title: o.title, description: o.description, riskLevel: o.riskLevel ?? 'high', riskCategory: o.riskCategory ?? 'publication', requestingAgentId: agentId, proposedTool: o.tool, proposedInput: o.input, expiresInMinutes: 60 * 24 } });
const memoryWrite = (id: string, at: Pt, agentId: string, title: string, content: string, tags: string[]): WorkflowNode =>
  ({ id, type: 'memory_action', position: pos(at), label: title, data: { agentId, operation: 'write', title, content, tags } });
const end = (id: string, at: Pt, outputFrom?: string): WorkflowNode => ({ id, type: 'end', position: pos(at), label: 'End', data: outputFrom ? { outputFrom } : {} });
function graph(nodes: WorkflowNode[], edges: Array<[string, string, ('true' | 'false')?]>): WorkflowGraph {
  const es: WorkflowEdge[] = edges.map(([source, target, h], i) => ({ id: `e${i + 1}_${source}_${target}`, source, target, ...(h ? { sourceHandle: h } : {}) }));
  return WorkflowGraphSchema.parse({ nodes, edges: es }); // applies schema defaults, fails loudly on malformed templates
}

/* ---------- SALES INTELLIGENCE ---------- */
const salesAgents: TemplateAgent[] = [
  { key: 'atlas', name: 'Atlas', role: 'Market Researcher', accent: '#5EEAD4', shape: 'octahedron', budgetLimitMicro: 2_000_000,
    description: 'Researches markets, accounts and sources from the company data room.',
    instructions: 'You are Atlas, a market researcher. Use search_company_data and read_document to gather evidence. Cite the source document for every claim, separate facts from inferences, and write key findings to shared memory. Never invent figures: if the data is not in the data room, say so.',
    capabilityTags: ['market_research', 'document_retrieval', 'source_analysis'], allowedTools: ['search_company_data', 'read_document', 'write_memory'] },
  { key: 'vega', name: 'Vega', role: 'Competitive Analyst', accent: '#A78BFA', shape: 'icosahedron', budgetLimitMicro: 2_000_000,
    description: 'Compares competitor positioning and pricing with explicit calculations.',
    instructions: 'You are Vega, a competitive analyst. Compare competitors on pricing, positioning and customer feedback using company data. Use the calculate tool for every numeric comparison and show the inputs. Flag data gaps explicitly.',
    capabilityTags: ['competitive_analysis', 'pricing_analysis', 'financial_calculation'], allowedTools: ['search_company_data', 'read_document', 'calculate', 'write_memory'] },
  { key: 'orion', name: 'Orion', role: 'Account Strategist', accent: '#F59E0B', shape: 'dodecahedron', budgetLimitMicro: 1_500_000,
    description: 'Turns research into an account plan and recommended next actions.',
    instructions: 'You are Orion, an account strategist. Combine the research and competitive analysis handed to you into a prioritised account plan with risks, objections and next actions. Do not contact anyone; recommendations only.',
    capabilityTags: ['account_planning', 'sales_strategy', 'prioritization'], allowedTools: ['search_company_data', 'write_memory', 'generate_report'] },
  { key: 'lyra', name: 'Lyra', role: 'Outreach Drafter', accent: '#F472B6', shape: 'tetrahedron', budgetLimitMicro: 1_000_000,
    description: 'Drafts outreach messages as drafts only; sending always needs human approval.',
    instructions: 'You are Lyra, an outreach copywriter. Draft concise, accurate outreach grounded in the account plan. Save drafts with create_draft_notification. You must never send anything externally yourself: sending (send_external_email) is a separate step that always requires human approval.',
    capabilityTags: ['outreach_drafting', 'copywriting', 'personalization'], allowedTools: ['search_company_data', 'write_memory', 'create_draft_notification', 'send_external_email'] },
  { key: 'sage', name: 'Sage', role: 'Briefing Editor', accent: '#60A5FA', shape: 'torus', budgetLimitMicro: 1_500_000,
    description: 'Edits and packages the final intelligence brief; proposes publication for approval.',
    instructions: 'You are Sage, a briefing editor. Assemble the final competitive-intelligence brief from the upstream outputs, check it for unsupported claims, and generate the report. Publication requires human approval: request it, never assume it.',
    capabilityTags: ['report_writing', 'quality_review', 'executive_summary'], allowedTools: ['read_document', 'generate_report', 'request_approval', 'publish_report'] },
];

const salesWorkflows: TemplateWorkflow[] = [
  { key: 'competitor-brief', name: 'Competitor intelligence brief', budgetLimitMicro: 3_000_000,
    description: 'Parallel market research and pricing analysis, account strategy, briefing, then human-approved publication.',
    build: (a) => graph([
      start('start', [0, 1], [{ name: 'competitor', description: 'Competitor to analyse' }, { name: 'focus', description: 'Focus area', required: false, default: 'pricing and positioning' }]),
      parallel('fanout', [1, 1]),
      agentTask('research', [2, 0], a.atlas!, 'Market research', 'Research {{input.competitor}} with emphasis on {{input.focus}}. List evidence with source documents.', 'Evidence-backed research notes'),
      agentTask('pricing', [2, 2], a.vega!, 'Pricing and positioning analysis', 'Compare {{input.competitor}} pricing and positioning to ours. Use calculate for every comparison.', 'Pricing comparison table'),
      agentTask('strategy', [3, 1], a.orion!, 'Account strategy', 'Using {{steps.research.text}} and {{steps.pricing.text}}, recommend a response strategy with risks and next actions.', 'Prioritised strategy'),
      agentTask('brief', [4, 1], a.sage!, 'Compile brief', 'Compile an executive brief from {{steps.strategy.text}}. Remove any unsupported claim.', 'Executive brief (markdown)'),
      approval('approve_publish', [5, 1], a.sage!, { title: 'Publish competitor brief', description: 'Publishes the brief to the shared report area.', tool: 'publish_report', input: { title: 'Competitor brief: {{input.competitor}}', content: '{{steps.brief.text}}' } }),
      end('end', [6, 1], 'brief'),
    ], [['start', 'fanout'], ['fanout', 'research'], ['fanout', 'pricing'], ['research', 'strategy'], ['pricing', 'strategy'], ['strategy', 'brief'], ['brief', 'approve_publish'], ['approve_publish', 'end']]) },
  { key: 'account-outreach', name: 'Account research and outreach draft', budgetLimitMicro: 2_000_000,
    description: 'Researches an account, drafts outreach, and requires approval before any external email.',
    build: (a) => graph([
      start('start', [0, 0], [{ name: 'account', description: 'Target account' }, { name: 'recipient', description: 'Recipient email address' }]),
      agentTask('research', [1, 0], a.atlas!, 'Account research', 'Research {{input.account}}: business, recent signals, relevant pain points. Cite sources.', 'Account research notes'),
      agentTask('plan', [2, 0], a.orion!, 'Outreach angle', 'From {{steps.research.text}}, pick the strongest outreach angle and key proof points.', 'Outreach angle'),
      agentTask('draft', [3, 0], a.lyra!, 'Draft outreach', 'Write a short outreach email using {{steps.plan.text}} and save it as a draft notification.', 'Email draft'),
      approval('approve_send', [4, 0], a.lyra!, { title: 'Send outreach email', description: 'Sends the drafted email to an external recipient.', tool: 'send_external_email', riskCategory: 'external_communication',
        input: { to: '{{input.recipient}}', subject: 'Following up: {{input.account}}', body: '{{steps.draft.text}}' } }),
      end('end', [5, 0], 'draft'),
    ], [['start', 'research'], ['research', 'plan'], ['plan', 'draft'], ['draft', 'approve_send'], ['approve_send', 'end']]) },
];

/* ---------- CUSTOMER SUPPORT ---------- */
const supportAgents: TemplateAgent[] = [
  { key: 'sentinel', name: 'Sentinel', role: 'Triage Specialist', accent: '#34D399', shape: 'octahedron', budgetLimitMicro: 1_000_000,
    description: 'Classifies incoming tickets by topic, urgency and sentiment.',
    instructions: 'You are Sentinel, a support triage specialist. Classify the ticket: topic, urgency, and sentiment (positive|neutral|negative). Respond with a short structured summary that includes a "sentiment" field. Look up relevant policy via search_company_data when needed.',
    capabilityTags: ['ticket_triage', 'sentiment_analysis', 'classification'], allowedTools: ['search_company_data', 'read_document', 'write_memory'] },
  { key: 'harbor', name: 'Harbor', role: 'Support Responder', accent: '#38BDF8', shape: 'icosahedron', budgetLimitMicro: 1_500_000,
    description: 'Drafts helpful, accurate customer replies from the knowledge base.',
    instructions: 'You are Harbor, a customer support responder. Answer using only documented facts from company data. Keep the tone warm and concise. Save your reply as a draft notification; never send it yourself.',
    capabilityTags: ['customer_support', 'response_drafting', 'knowledge_retrieval'], allowedTools: ['search_company_data', 'read_document', 'create_draft_notification'] },
  { key: 'ember', name: 'Ember', role: 'Escalation Handler', accent: '#FB7185', shape: 'dodecahedron', budgetLimitMicro: 1_500_000,
    description: 'Handles unhappy or high-risk customers and proposes retention actions.',
    instructions: 'You are Ember, an escalation handler. For negative-sentiment tickets, assess churn and reputational risk, propose a remediation, and draft a personal reply. Any commitment (refund, credit) must be raised through request_approval, never promised.',
    capabilityTags: ['escalation_handling', 'customer_retention', 'risk_assessment'], allowedTools: ['search_company_data', 'write_memory', 'create_draft_notification', 'request_approval'] },
  { key: 'quill', name: 'Quill', role: 'Knowledge Curator', accent: '#FBBF24', shape: 'tetrahedron', budgetLimitMicro: 1_000_000,
    description: 'Curates resolved issues into reusable shared knowledge.',
    instructions: 'You are Quill, a knowledge curator. Turn resolved tickets into concise knowledge entries with a clear title and tags. Avoid duplicates: search memory/company data first.',
    capabilityTags: ['knowledge_management', 'documentation', 'summarization'], allowedTools: ['read_document', 'search_company_data', 'write_memory'] },
  { key: 'meridian', name: 'Meridian', role: 'Support Analyst', accent: '#C084FC', shape: 'torus', budgetLimitMicro: 1_500_000,
    description: 'Analyses customer feedback trends with explicit calculations.',
    instructions: 'You are Meridian, a support analyst. Analyse customer feedback from company data; compute every count and percentage with the calculate tool; list the top themes with example quotes and flag small sample sizes.',
    capabilityTags: ['feedback_analysis', 'trend_reporting', 'financial_calculation'], allowedTools: ['search_company_data', 'calculate', 'generate_report'] },
];

const supportWorkflows: TemplateWorkflow[] = [
  { key: 'ticket-triage', name: 'Ticket triage and response', budgetLimitMicro: 2_000_000,
    description: 'Triage a ticket; negative sentiment goes to escalation, everything else to a standard drafted reply.',
    build: (a) => graph([
      start('start', [0, 1], [{ name: 'ticket', description: 'Customer ticket text' }]),
      agentTask('triage', [1, 1], a.sentinel!, 'Triage ticket', 'Classify this ticket and report sentiment: {{input.ticket}}', 'Structured classification with sentiment'),
      conditional('is_negative', [2, 1], 'Negative sentiment?', { source: 'step_output', ref: 'triage', path: 'sentiment', op: 'eq', value: 'negative' }),
      agentTask('escalate', [3, 0], a.ember!, 'Escalation handling', 'Handle this escalated ticket using {{steps.triage.text}}. Propose remediation and draft a personal reply.', 'Remediation plan and draft reply'),
      agentTask('respond', [3, 2], a.harbor!, 'Draft standard response', 'Draft a reply using {{steps.triage.text}} and documented policy.', 'Draft reply'),
      end('end', [4, 1]),
    ], [['start', 'triage'], ['triage', 'is_negative'], ['is_negative', 'escalate', 'true'], ['is_negative', 'respond', 'false'], ['escalate', 'end'], ['respond', 'end']]) },
  { key: 'feedback-digest', name: 'Weekly feedback digest', budgetLimitMicro: 2_000_000,
    description: 'Analyses feedback themes, writes the digest into shared memory and produces a report.',
    build: (a) => graph([
      start('start', [0, 0], [{ name: 'period', description: 'Period covered', required: false, default: 'last 7 days' }]),
      agentTask('analyze', [1, 0], a.meridian!, 'Analyse feedback', 'Analyse customer feedback for {{input.period}}: top themes, sentiment split, notable quotes. Compute numbers with calculate.', 'Feedback themes'),
      agentTask('curate', [2, 0], a.quill!, 'Curate knowledge', 'Turn {{steps.analyze.text}} into reusable knowledge points for the support team.', 'Knowledge points'),
      memoryWrite('remember', [3, 0], a.quill!, 'Weekly feedback digest', '{{steps.curate.text}}', ['feedback', 'digest']),
      end('end', [4, 0], 'curate'),
    ], [['start', 'analyze'], ['analyze', 'curate'], ['curate', 'remember'], ['remember', 'end']]) },
];

/* ---------- CONTENT PRODUCTION ---------- */
const contentAgents: TemplateAgent[] = [
  { key: 'muse', name: 'Muse', role: 'Content Strategist', accent: '#F472B6', shape: 'octahedron', budgetLimitMicro: 1_500_000,
    description: 'Defines angle, audience and outline for each piece.',
    instructions: 'You are Muse, a content strategist. Given a topic, define audience, angle, key messages and a section outline grounded in company data. Do not draft the article.',
    capabilityTags: ['content_strategy', 'topic_research', 'audience_analysis'], allowedTools: ['search_company_data', 'read_document', 'write_memory'] },
  { key: 'scribe', name: 'Scribe', role: 'Writer', accent: '#60A5FA', shape: 'icosahedron', budgetLimitMicro: 2_500_000,
    description: 'Writes long-form drafts following the outline.',
    instructions: 'You are Scribe, a writer. Write the draft strictly following the outline and key messages. Mark any claim that needs verification with [verify]. Never fabricate statistics or quotes.',
    capabilityTags: ['long_form_writing', 'copywriting', 'drafting'], allowedTools: ['search_company_data', 'read_document', 'generate_report'] },
  { key: 'lens', name: 'Lens', role: 'Fact Checker', accent: '#34D399', shape: 'dodecahedron', budgetLimitMicro: 1_500_000,
    description: 'Verifies claims against company sources and flags unsupported statements.',
    instructions: 'You are Lens, a fact checker. For each [verify] marker and every numeric claim, find a supporting source in company data (cite it) or mark the claim as unsupported. Use calculate to re-check numbers.',
    capabilityTags: ['fact_checking', 'source_verification', 'financial_calculation'], allowedTools: ['search_company_data', 'read_document', 'calculate'] },
  { key: 'polish', name: 'Polish', role: 'Editor', accent: '#FBBF24', shape: 'tetrahedron', budgetLimitMicro: 1_500_000,
    description: 'Edits for clarity, tone and style consistency.',
    instructions: 'You are Polish, an editor. Improve clarity, tone and consistency without changing meaning; list every substantive change. Keep unverified claims marked.',
    capabilityTags: ['editing', 'style_review', 'quality_review'], allowedTools: ['read_document', 'write_memory', 'generate_report'] },
  { key: 'herald', name: 'Herald', role: 'Publishing Coordinator', accent: '#A78BFA', shape: 'torus', budgetLimitMicro: 1_000_000,
    description: 'Prepares publication and requests approval; never publishes on its own.',
    instructions: 'You are Herald, a publishing coordinator. Prepare the final package and the publication request. Publishing is irreversible and always needs human approval via request_approval.',
    capabilityTags: ['publishing', 'distribution', 'scheduling'], allowedTools: ['create_draft_notification', 'request_approval', 'publish_report'] },
];

const contentWorkflows: TemplateWorkflow[] = [
  { key: 'article-pipeline', name: 'Article production pipeline', budgetLimitMicro: 3_500_000,
    description: 'Strategy, draft, parallel fact-check and edit, then approval-gated publication.',
    build: (a) => graph([
      start('start', [0, 1], [{ name: 'topic', description: 'Article topic' }, { name: 'audience', description: 'Target audience', required: false, default: 'general business readers' }]),
      agentTask('strategy', [1, 1], a.muse!, 'Content strategy', 'Define angle, key messages and outline for "{{input.topic}}" aimed at {{input.audience}}.', 'Outline and key messages'),
      agentTask('draft', [2, 1], a.scribe!, 'Write draft', 'Write the article from {{steps.strategy.text}}.', 'Article draft'),
      parallel('review_fanout', [3, 1]),
      agentTask('factcheck', [4, 0], a.lens!, 'Fact check', 'Verify every claim in {{steps.draft.text}} against company sources.', 'Verification report'),
      agentTask('edit', [4, 2], a.polish!, 'Edit', 'Edit {{steps.draft.text}} for clarity and tone.', 'Edited draft'),
      agentTask('package', [5, 1], a.herald!, 'Prepare publication', 'Combine {{steps.edit.text}} with {{steps.factcheck.text}}; remove or flag unsupported claims and prepare the publication package.', 'Final package'),
      approval('approve_publish', [6, 1], a.herald!, { title: 'Publish article', description: 'Publishes the article to the shared report area.', tool: 'publish_report', input: { title: '{{input.topic}}', content: '{{steps.package.text}}' } }),
      end('end', [7, 1], 'package'),
    ], [['start', 'strategy'], ['strategy', 'draft'], ['draft', 'review_fanout'], ['review_fanout', 'factcheck'], ['review_fanout', 'edit'], ['factcheck', 'package'], ['edit', 'package'], ['package', 'approve_publish'], ['approve_publish', 'end']]) },
  { key: 'content-calendar', name: 'Content calendar planning', budgetLimitMicro: 1_500_000,
    description: 'Plans a month of topics and records the plan in shared memory.',
    build: (a) => graph([
      start('start', [0, 0], [{ name: 'month', description: 'Month to plan' }]),
      agentTask('plan', [1, 0], a.muse!, 'Plan calendar', 'Propose 4 article topics for {{input.month}} with audience, angle and rationale grounded in company data.', 'Calendar proposal'),
      memoryWrite('remember', [2, 0], a.muse!, 'Content calendar', '{{steps.plan.text}}', ['content', 'calendar']),
      agentTask('notify', [3, 0], a.herald!, 'Draft team notification', 'Draft a short notification announcing {{steps.plan.text}} to the content team (draft only).', 'Draft notification'),
      end('end', [4, 0], 'plan'),
    ], [['start', 'plan'], ['plan', 'remember'], ['remember', 'notify'], ['notify', 'end']]) },
];

export const TEAM_TEMPLATES: Record<string, TeamTemplate> = {
  'sales-intelligence': { key: 'sales-intelligence', name: 'Sales Intelligence', description: 'Research accounts and competitors, build strategy, draft outreach and publish briefs with human approval.', agents: salesAgents, workflows: salesWorkflows },
  'customer-support': { key: 'customer-support', name: 'Customer Support', description: 'Triage tickets, draft responses, escalate unhappy customers and learn from feedback.', agents: supportAgents, workflows: supportWorkflows },
  'content-production': { key: 'content-production', name: 'Content Production', description: 'Plan, write, fact-check, edit and publish content with an approval gate.', agents: contentAgents, workflows: contentWorkflows },
};

export interface TemplateSummary { key: string; name: string; description: string; agents: Array<{ key: string; name: string; role: string; capabilityTags: string[]; allowedTools: string[]; budgetLimitMicro: number }>; workflows: Array<{ key: string; name: string; description: string }> }
export function listTemplates(): TemplateSummary[] {
  return Object.values(TEAM_TEMPLATES).map((t) => ({
    key: t.key, name: t.name, description: t.description,
    agents: t.agents.map((a) => ({ key: a.key, name: a.name, role: a.role, capabilityTags: [...a.capabilityTags], allowedTools: [...a.allowedTools], budgetLimitMicro: a.budgetLimitMicro })),
    workflows: t.workflows.map((w) => ({ key: w.key, name: w.name, description: w.description })),
  }));
}

/** Builds + validates every workflow of a template with placeholder agent ids; returns error issues (empty when valid). Pure. */
export function validateTemplate(t: TeamTemplate): string[] {
  const ids = Object.fromEntries(t.agents.map((a, i) => [a.key, `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`]));
  const problems: string[] = [];
  const known = new Set<string>(TOOL_NAMES);
  for (const a of t.agents) for (const tool of a.allowedTools) if (!known.has(tool)) problems.push(`agent ${a.key}: unknown tool ${tool}`);
  for (const w of t.workflows) {
    try {
      const g = w.build(ids);
      const agentsMap = new Map(Object.values(ids).map((id) => [id, { status: 'active' as const, name: id }]));
      for (const i of validateGraph(g, { agents: agentsMap, knownTools: known })) if (i.severity === 'error') problems.push(`workflow ${w.key}: ${i.code} ${i.message}`);
    } catch (e) { problems.push(`workflow ${w.key}: ${(e as Error).message}`); }
  }
  return problems;
}

export interface InstalledTemplate {
  templateKey: string; created: boolean;
  agents: Array<{ key: string; id: string; name: string; created: boolean }>;
  workflows: Array<{ key: string; id: string; versionId: string; name: string; created: boolean }>;
}

export const templateScenarioKey = (templateKey: string, workflowKey: string) => `template:${templateKey}:${workflowKey}`;

export async function installTemplate(db: DbOrTx, workspaceId: string, key: string): Promise<InstalledTemplate> {
  const tpl = TEAM_TEMPLATES[key];
  if (!tpl) throw new AgentServiceError('NOT_FOUND', `Unknown template "${key}". Available: ${Object.keys(TEAM_TEMPLATES).join(', ')}`);
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`template:${workspaceId}:${key}`}))`);

    const existingAgents = await tx.select({ id: agents.id, name: agents.name, policies: agents.permissionPolicies }).from(agents)
      .where(and(eq(agents.workspaceId, workspaceId), ne(agents.status, 'archived'), sql`${agents.permissionPolicies} -> '_template' ->> 'key' = ${key}`));
    const agentIds: Record<string, string> = {}; const agentOut: InstalledTemplate['agents'] = [];
    for (const def of tpl.agents) {
      const found = existingAgents.find((e) => ((e.policies as { _template?: { agentKey?: string } })._template?.agentKey) === def.key);
      if (found) { agentIds[def.key] = found.id; agentOut.push({ key: def.key, id: found.id, name: found.name, created: false }); continue; }
      const created = await createAgent(tx, workspaceId, {
        name: def.name, role: def.role, description: def.description, systemInstructions: def.instructions,
        capabilityTags: def.capabilityTags, allowedTools: def.allowedTools, budgetLimitMicro: def.budgetLimitMicro,
        permissionPolicies: { _template: { key, agentKey: def.key } },
        ...(def.maxConcurrency ? { maxConcurrency: def.maxConcurrency } : {}), ...(def.maxIterations ? { maxIterations: def.maxIterations } : {}),
      }, { accent: def.accent, shape: def.shape });
      agentIds[def.key] = created.id; agentOut.push({ key: def.key, id: created.id, name: created.name, created: true });
    }

    const wfOut: InstalledTemplate['workflows'] = [];
    for (const w of tpl.workflows) {
      const scenarioKey = templateScenarioKey(key, w.key);
      const [existing] = await tx.select({ id: workflows.id, name: workflows.name }).from(workflows).where(and(eq(workflows.workspaceId, workspaceId), eq(workflows.scenarioKey, scenarioKey)));
      if (existing) {
        const [v] = await tx.select({ id: workflowVersions.id }).from(workflowVersions).where(and(eq(workflowVersions.workflowId, existing.id), eq(workflowVersions.version, 1)));
        wfOut.push({ key: w.key, id: existing.id, versionId: v?.id ?? '', name: existing.name, created: false });
        continue;
      }
      const g = w.build(agentIds);
      const known = new Set<string>(TOOL_NAMES);
      const issues = validateGraph(g, { agents: new Map(Object.values(agentIds).map((id) => [id, { status: 'active' as const, name: id }])), knownTools: known }).filter((i) => i.severity === 'error');
      if (issues.length) throw new Error(`Template ${key}/${w.key} produced an invalid workflow: ${issues.map((i) => `${i.code}: ${i.message}`).join('; ')}`);
      const [wf] = await tx.insert(workflows).values({ workspaceId, name: w.name, description: w.description, currentVersion: 1, budgetLimitMicro: w.budgetLimitMicro, scenarioKey }).returning();
      const [ver] = await tx.insert(workflowVersions).values({ workflowId: wf!.id, version: 1, graph: g, note: `Installed from template ${key}` }).returning();
      wfOut.push({ key: w.key, id: wf!.id, versionId: ver!.id, name: wf!.name, created: true });
    }
    return { templateKey: key, created: agentOut.some((a) => a.created) || wfOut.some((w) => w.created), agents: agentOut, workflows: wfOut };
  });
}
