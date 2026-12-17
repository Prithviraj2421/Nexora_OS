import { schema, eq, type DbOrTx } from '@nexora/database';
import { validateGraph, WorkflowGraphSchema, type GraphIssue, type WorkflowGraph } from '@nexora/contracts';
import { TOOL_REGISTRY } from '@nexora/agents';

/**
 * Natural language -> draft WorkflowGraph. DETERMINISTIC keyword/template based (no model call, no randomness, never creates
 * a run). Stages are recognised by keyword, ordered by where they first appear in the sentence (approval always last), and
 * each is bound to the best-matching ACTIVE agent of the workspace (capability tags / role / description / tool permissions).
 */

export type StageKind = 'research' | 'analysis' | 'writing' | 'review' | 'approval';

const STAGE_KEYWORDS: Record<StageKind, RegExp> = {
  research: /\b(research\w*|investigat\w*|gather\w*|find|look\s*up|discover\w*|competitor\w*|compet\w*|survey\w*|collect\w*|scout\w*|monitor\w*)\b/i,
  analysis: /\b(analy[sz]\w*|compar\w*|evaluat\w*|assess\w*|calculat\w*|comput\w*|benchmark\w*|pricing|statistic\w*|metric\w*|forecast\w*|quantif\w*)\b/i,
  writing: /\b(writ\w*|draft\w*|summar\w*|report\w*|compile\w*|document\w*|compose\w*|brief\w*|memo)\b/i,
  review: /\b(review\w*|check\w*|verif\w*|proofread\w*|audit\w*|validate\w*|quality|fact[- ]?check\w*|qa|critique\w*)\b/i,
  approval: /\b(approv\w*|sign[- ]?off|authori[sz]\w*|publi(?:sh|cation)\w*|release\w*|go[- ]live)\b/i,
};

/** vocabulary used to score agents for a stage (matched against capability tags, role, name and description) */
const STAGE_VOCAB: Record<StageKind, string[]> = {
  research: ['research', 'retriev', 'source', 'monitor', 'intelligence', 'scout', 'investigat', 'feedback'],
  analysis: ['analy', 'metric', 'statistic', 'pricing', 'financ', 'calculat', 'data', 'forecast'],
  writing: ['writ', 'draft', 'report', 'summar', 'edit', 'copy', 'content', 'document'],
  review: ['review', 'qualit', 'complian', 'fact', 'check', 'audit', 'risk', 'verif'],
  approval: ['publish', 'report', 'writ', 'edit', 'distribut'],
};

const STAGE_LABEL: Record<StageKind, string> = {
  research: 'Research', analysis: 'Analyze', writing: 'Write summary', review: 'Review', approval: 'Approval before publication',
};

export interface DraftAgent { id: string; name: string; role: string; description: string; tags: string[]; tools: string[] }

export interface WorkflowDraft {
  graph: WorkflowGraph;
  rationale: string[];
  issues: GraphIssue[];
  stages: Array<{ kind: StageKind; nodeId: string; agentId: string | null; agentName: string | null }>;
}

const nodeIdOf = (k: StageKind) => (k === 'writing' ? 'write' : k === 'analysis' ? 'analyze' : k);

/** Stage detection, ordered by first appearance in the text (approval is always placed last). Pure. */
export function detectStages(objective: string): StageKind[] {
  const hits: Array<{ kind: StageKind; at: number }> = [];
  for (const kind of ['research', 'analysis', 'writing', 'review', 'approval'] as StageKind[]) {
    const m = STAGE_KEYWORDS[kind].exec(objective);
    if (m) hits.push({ kind, at: m.index });
  }
  const approval = hits.some((h) => h.kind === 'approval');
  const body = hits.filter((h) => h.kind !== 'approval').sort((a, b) => a.at - b.at || a.kind.localeCompare(b.kind)).map((h) => h.kind);
  // "request approval before publication" implies something to publish: make sure a writing stage exists
  if (approval && !body.includes('writing')) body.push('writing');
  return approval ? [...body, 'approval'] : body;
}

/** deterministic score of an agent for a stage (higher is better); null when the agent cannot do it at all */
export function scoreAgentForStage(a: DraftAgent, kind: StageKind): number {
  const hay = [...a.tags, a.role, a.name, a.description].join(' ').toLowerCase().replace(/[_-]+/g, ' ');
  let s = 0;
  for (const v of STAGE_VOCAB[kind]) if (hay.includes(v)) s += 2;
  if (kind === 'approval') s = a.tools.includes('publish_report') ? s + 10 : -1;
  if (kind === 'writing' && a.tools.includes('generate_report')) s += 3;
  if (kind === 'research' && a.tools.includes('search_company_data')) s += 1;
  if (kind === 'analysis' && a.tools.includes('calculate')) s += 2;
  return s;
}

export function pickAgent(agents: DraftAgent[], kind: StageKind, taken: Set<string>): DraftAgent | null {
  const ranked = agents.map((a) => ({ a, s: scoreAgentForStage(a, kind) + (taken.has(a.id) ? -0.5 : 0) }))
    .filter((x) => x.s > 0).sort((x, y) => y.s - x.s || x.a.name.localeCompare(y.a.name) || x.a.id.localeCompare(y.a.id));
  return ranked[0]?.a ?? null;
}

/** objective text goes into prompts: neutralise template braces so it can never be interpreted as a {{reference}} */
const safe = (s: string) => s.replace(/\{\{/g, '{ {').replace(/\}\}/g, '} }').trim();

async function loadDraftAgents(db: DbOrTx, workspaceId: string): Promise<DraftAgent[]> {
  const rows = await db.select().from(schema.agents).where(eq(schema.agents.workspaceId, workspaceId));
  const active = rows.filter((r) => r.status === 'active' && !r.isManager);
  const out: DraftAgent[] = [];
  for (const a of active) {
    const caps = await db.select({ t: schema.agentCapabilities.tag }).from(schema.agentCapabilities).where(eq(schema.agentCapabilities.agentId, a.id));
    const tools = await db.select({ t: schema.agentToolPermissions.toolName }).from(schema.agentToolPermissions).where(eq(schema.agentToolPermissions.agentId, a.id));
    out.push({ id: a.id, name: a.name, role: a.role, description: a.description, tags: caps.map((c) => c.t), tools: tools.map((t) => t.t) });
  }
  return out.sort((x, y) => x.name.localeCompare(y.name));
}

const INSTRUCTIONS: Record<Exclude<StageKind, 'approval'>, (obj: string, prev?: string) => string> = {
  research: (obj) => `Gather the relevant facts for this objective using your tools: ${obj}`,
  analysis: (obj, prev) => `Analyse the evidence and compute any figures needed for: ${obj}${prev ? `\n\nFindings so far:\n{{steps.${prev}.text}}` : ''}`,
  writing: (obj, prev) => `Write a clear, well-structured summary for: ${obj}${prev ? `\n\nSource material:\n{{steps.${prev}.text}}` : ''}`,
  review: (obj, prev) => `Review the draft for completeness, evidence and policy compliance. Objective: ${obj}${prev ? `\n\nDraft to review:\n{{steps.${prev}.text}}` : ''}`,
};

export async function generateWorkflowDraft(db: DbOrTx, input: { workspaceId: string; objective: string }): Promise<WorkflowDraft> {
  const objective = input.objective.trim();
  const rationale: string[] = [];
  const extraIssues: GraphIssue[] = [];
  if (!objective) {
    const graph = WorkflowGraphSchema.parse({
      nodes: [{ id: 'start', type: 'start', position: { x: 0, y: 0 }, label: 'Start', data: { inputVariables: [] } }, { id: 'end', type: 'end', position: { x: 300, y: 0 }, label: 'End', data: {} }],
      edges: [{ id: 'e_start_end', source: 'start', target: 'end' }],
    });
    return { graph, rationale: ['The objective is empty.'], issues: [{ severity: 'error', code: 'EMPTY_OBJECTIVE', message: 'Describe what the workflow should achieve.' }], stages: [] };
  }
  const agents = await loadDraftAgents(db, input.workspaceId);
  let kinds = detectStages(objective);
  const nodes: unknown[] = []; const edges: unknown[] = []; const stages: WorkflowDraft['stages'] = [];
  let x = 0; const STEP = 300;
  const pos = () => ({ x: (x += STEP) - STEP, y: 0 });
  nodes.push({ id: 'start', type: 'start', position: pos(), label: 'Start', data: { inputVariables: [] } });
  let prev = 'start'; let prevWork: string | undefined;
  const link = (to: string) => { edges.push({ id: `e_${prev}_${to}`, source: prev, target: to }); prev = to; };

  if (!kinds.length) {
    rationale.push('No recognisable stage keywords (research / analyze / write / review / approval) were found, so a single auto-routed task was created; the router will pick an agent at run time.');
    kinds = [];
    nodes.push({ id: 'task', type: 'agent_task', position: pos(), label: 'Do the work', data: { routing: 'auto', agentId: null, requiredCapabilities: [], title: 'Complete the objective'.slice(0, 160), instructions: safe(objective).slice(0, 4000) } });
    link('task'); prevWork = 'task';
  }
  const taken = new Set<string>();
  for (const kind of kinds) {
    const id = nodeIdOf(kind);
    const agent = pickAgent(agents, kind, taken);
    if (kind === 'approval') {
      nodes.push({ id, type: 'approval', position: pos(), label: STAGE_LABEL.approval, data: {
        title: 'Approve publication of the report', description: `A human must approve before this is published. Objective: ${safe(objective).slice(0, 600)}`,
        riskLevel: TOOL_REGISTRY.get('publish_report')?.risk ?? 'high', riskCategory: 'publication', requestingAgentId: agent?.id ?? null,
        proposedTool: 'publish_report', proposedInput: {},
      } });
      stages.push({ kind, nodeId: id, agentId: agent?.id ?? null, agentName: agent?.name ?? null });
      if (!agent) {
        extraIssues.push({ severity: 'warning', code: 'NO_PUBLISHER', message: 'No active agent holds the publish_report tool; assign a requesting agent on the approval node before running.', nodeId: id });
        rationale.push('Approval gate added before publication, but no active agent can publish reports: the requesting agent is left blank.');
      } else rationale.push(`Approval gate before publication: ${agent.name} proposes publish_report and a human must approve the exact action.`);
      link(id);
      continue;
    }
    if (agent) taken.add(agent.id);
    nodes.push({ id, type: 'agent_task', position: pos(), label: STAGE_LABEL[kind], data: agent
      ? { routing: 'manual', agentId: agent.id, requiredCapabilities: [], title: STAGE_LABEL[kind], instructions: INSTRUCTIONS[kind](safe(objective), prevWork).slice(0, 4000) }
      : { routing: 'auto', agentId: null, requiredCapabilities: [], title: STAGE_LABEL[kind], instructions: INSTRUCTIONS[kind](safe(objective), prevWork).slice(0, 4000) } });
    stages.push({ kind, nodeId: id, agentId: agent?.id ?? null, agentName: agent?.name ?? null });
    rationale.push(agent ? `${STAGE_LABEL[kind]}: assigned to ${agent.name} (${agent.role}) because its capabilities match this stage.`
      : `${STAGE_LABEL[kind]}: no active agent matched, so the task is auto-routed at run time.`);
    if (!agent) extraIssues.push({ severity: 'warning', code: 'AUTO_ROUTED', message: `No agent matched the "${STAGE_LABEL[kind]}" stage; it will be routed automatically.`, nodeId: id });
    link(id); prevWork = id;
  }
  nodes.push({ id: 'end', type: 'end', position: pos(), label: 'End', data: { outputFrom: prevWork } });
  link('end');

  const graph = WorkflowGraphSchema.parse({ nodes, edges });
  const agentMap = new Map(agents.map((a) => [a.id, { status: 'active' as const, name: a.name }] as const));
  const issues = [...validateGraph(graph, { agents: agentMap, knownTools: new Set(TOOL_REGISTRY.keys()) }), ...extraIssues];
  rationale.unshift(`Detected stages: ${kinds.length ? kinds.join(' -> ') : 'single task'}. This is a DRAFT: review it in the Studio before saving; nothing has been run.`);
  return { graph, rationale, issues, stages };
}
