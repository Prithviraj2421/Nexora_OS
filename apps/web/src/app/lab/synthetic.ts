/**
 * DEV LAB ONLY. Deterministic SYNTHETIC execution script, built with the contracts types, used to visually verify the
 * Constellation / Studio / Replay components before they are wired to real data. None of these numbers are metrics.
 */
import type { ExecutionEvent, EventType, ReplayState, WorkflowGraph } from '@nexora/contracts';
import type { ConstellationAgent } from '@/components/constellation/types';
import type { StudioAgent, StudioTool } from '@/components/studio/types';

const uuid = (ns: number, n: number) => `${ns.toString(16).padStart(8, '0')}-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;

export const LAB = {
  workspaceId: uuid(0xb, 1), runId: uuid(0xc, 1),
  agent: { atlas: uuid(0xa, 1), scout: uuid(0xa, 2), prism: uuid(0xa, 3), quill: uuid(0xa, 4), courier: uuid(0xa, 5), sentinel: uuid(0xa, 6) },
} as const;
const A = LAB.agent;

export const LAB_AGENT_DEFS = [
  { id: A.atlas, name: 'Atlas', role: 'Manager', accent: '#5EEAD4', shape: 'icosahedron', capabilityTags: ['planning', 'routing'], allowedTools: ['search_company_data', 'read_document'], limit: 60_000, base: 9_000 },
  { id: A.scout, name: 'Scout', role: 'Researcher', accent: '#60A5FA', shape: 'octahedron', capabilityTags: ['research', 'web-intel'], allowedTools: ['search_company_data', 'read_document', 'write_memory'], limit: 80_000, base: 22_000 },
  { id: A.prism, name: 'Prism', role: 'Analyst', accent: '#A78BFA', shape: 'dodecahedron', capabilityTags: ['analysis', 'pricing'], allowedTools: ['calculate', 'search_company_data'], limit: 80_000, base: 41_000 },
  { id: A.quill, name: 'Quill', role: 'Writer', accent: '#F0ABFC', shape: 'torusknot', capabilityTags: ['writing', 'summaries'], allowedTools: ['generate_report', 'create_draft_notification'], limit: 30_000, base: 29_800 },
  { id: A.courier, name: 'Courier', role: 'Publisher', accent: '#FBBF24', shape: 'box', capabilityTags: ['publishing'], allowedTools: ['publish_report', 'send_external_email'], limit: 40_000, base: 3_000 },
  { id: A.sentinel, name: 'Sentinel', role: 'Compliance reviewer', accent: '#4ADE80', shape: 'conestack', capabilityTags: ['compliance', 'review'], allowedTools: ['read_document'], limit: 25_000, base: 1_200 },
] as const;

export const LAB_TOOLS: StudioTool[] = [
  { name: 'search_company_data', description: 'Search the Asteriq dataset', risk: 'low' },
  { name: 'read_document', description: 'Read a document', risk: 'low' },
  { name: 'write_memory', description: 'Write shared memory', risk: 'low' },
  { name: 'calculate', description: 'Deterministic maths', risk: 'low' },
  { name: 'generate_report', description: 'Compose a report', risk: 'low' },
  { name: 'publish_report', description: 'Publish externally', risk: 'high', requiresApproval: true },
  { name: 'send_external_email', description: 'Send an email', risk: 'high', requiresApproval: true },
];

export const LAB_STUDIO_AGENTS: StudioAgent[] = [
  ...LAB_AGENT_DEFS.map((d) => ({ id: d.id, name: d.name, role: d.role, accent: d.accent, status: 'active', capabilityTags: [...d.capabilityTags], allowedTools: [...d.allowedTools] })),
  { id: uuid(0xa, 7), name: 'Archivist', role: 'Retired', accent: '#8E9CAE', status: 'archived', capabilityTags: ['records'], allowedTools: [] },
];

/* ------------------------------------------------------------------ graph */
const N = { start: 'n_start', plan: 'n_plan', par: 'n_par', research: 'n_research', analyze: 'n_analyze', mem: 'n_mem', write: 'n_write', check: 'n_check', approve: 'n_approve', publish: 'n_publish', end: 'n_end', reject: 'n_reject' } as const;
const step = (nodeId: string) => uuid(0xd, [...Object.values(N)].indexOf(nodeId as never) + 1);

export const LAB_GRAPH: WorkflowGraph = {
  nodes: [
    { id: N.start, type: 'start', position: { x: 0, y: 200 }, label: 'Start', data: { inputVariables: [{ name: 'competitor', required: true, description: 'Company to analyse' }, { name: 'audience', required: false, default: 'executives' }] } },
    { id: N.plan, type: 'agent_task', position: { x: 280, y: 200 }, label: 'Plan research', data: { routing: 'manual', agentId: A.atlas, requiredCapabilities: [], title: 'Plan research', instructions: 'Break down the brief on {{input.competitor}} for {{input.audience}}.' } },
    { id: N.par, type: 'parallel', position: { x: 560, y: 200 }, label: 'Fan out', data: { maxConcurrency: 2 } },
    { id: N.research, type: 'agent_task', position: { x: 840, y: 80 }, label: 'Collect data', data: { routing: 'manual', agentId: A.scout, requiredCapabilities: ['research'], title: 'Collect competitor data', instructions: 'Gather facts about {{input.competitor}}.' } },
    { id: N.analyze, type: 'agent_task', position: { x: 840, y: 320 }, label: 'Analyse pricing', data: { routing: 'auto', agentId: null, requiredCapabilities: ['analysis', 'pricing'], title: 'Analyse pricing', instructions: 'Compare pricing tiers using {{steps.n_plan.text}}.' } },
    { id: N.mem, type: 'memory_action', position: { x: 1120, y: 80 }, label: 'Save findings', data: { agentId: A.scout, operation: 'write', title: 'Competitor findings', content: '{{steps.n_research.text}}', tags: ['competitor'] } },
    { id: N.write, type: 'agent_task', position: { x: 1400, y: 200 }, label: 'Draft report', data: { routing: 'manual', agentId: A.quill, requiredCapabilities: [], title: 'Draft report', instructions: 'Write the brief.', expectedDeliverable: 'Markdown brief' } },
    { id: N.check, type: 'conditional', position: { x: 1680, y: 200 }, label: 'Quality gate', data: { condition: { source: 'step_output', ref: N.write, path: 'quality', op: 'gt', value: 0.7 } } },
    { id: N.approve, type: 'approval', position: { x: 1960, y: 120 }, label: 'Approve publication', data: { title: 'Approve publication', description: 'Publishing is external and irreversible.', riskLevel: 'high', riskCategory: 'publication', requestingAgentId: A.quill, proposedTool: 'publish_report', proposedInput: {} } },
    { id: N.reject, type: 'end', position: { x: 1960, y: 340 }, label: 'Rejected', data: {} },
    { id: N.publish, type: 'tool_action', position: { x: 2240, y: 120 }, label: 'Publish', data: { agentId: A.courier, toolName: 'publish_report', input: {} } },
    { id: N.end, type: 'end', position: { x: 2520, y: 120 }, label: 'Done', data: {} },
  ],
  edges: [
    { id: 'e1', source: N.start, target: N.plan }, { id: 'e2', source: N.plan, target: N.par },
    { id: 'e3', source: N.par, target: N.research }, { id: 'e4', source: N.par, target: N.analyze },
    { id: 'e5', source: N.research, target: N.mem }, { id: 'e6', source: N.mem, target: N.write }, { id: 'e7', source: N.analyze, target: N.write },
    { id: 'e8', source: N.write, target: N.check },
    { id: 'e9', source: N.check, target: N.approve, sourceHandle: 'true' }, { id: 'e10', source: N.check, target: N.reject, sourceHandle: 'false' },
    { id: 'e11', source: N.approve, target: N.publish }, { id: 'e12', source: N.publish, target: N.end },
  ],
};

/* ------------------------------------------------------------------ events */
export function buildLabEvents(): ExecutionEvent[] {
  const out: ExecutionEvent[] = []; let seq = 0; let cost = 0; let id = 0;
  const base = Date.UTC(2026, 0, 15, 9, 0, 0);
  const emit = (type: EventType, o: { agent?: string; node?: string; payload?: Record<string, unknown>; gap?: number } = {}) => {
    seq++; id++;
    out.push({ id: uuid(0xe, id), globalSeq: 1000 + seq, workspaceId: LAB.workspaceId, runId: LAB.runId, seq, type, agentId: o.agent ?? null, taskId: null,
      stepId: o.node ? step(o.node) : null, ts: new Date(base + seq * 1400 + (o.gap ?? 0)).toISOString(), simulated: true, payload: o.payload ?? {} });
  };
  const model = (agent: string, node: string, it: number, inTok: number, outTok: number, c: number) => {
    emit('BUDGET_RESERVED', { agent, node, payload: { reservationId: uuid(0xf, seq + 1), amountMicro: c * 2 } });
    emit('MODEL_CALL_STARTED', { agent, node, payload: { iteration: it } });
    emit('MODEL_CALL_COMPLETED', { agent, node, payload: { iteration: it, inputTokens: inTok, outputTokens: outTok, costMicro: c, providerReported: false } });
    emit('BUDGET_SETTLED', { agent, node, payload: { reservationId: uuid(0xf, seq - 1), settledMicro: c, releasedMicro: c } });
    cost += c; emit('COST_RECORDED', { agent, node, payload: { costMicro: c, inputTokens: inTok, outputTokens: outTok, runCostMicro: cost } });
  };
  const tool = (agent: string, node: string, name: string, tcid: number, inPrev: string, outPrev: string, ms: number) => {
    emit('TOOL_CALL_REQUESTED', { agent, node, payload: { toolCallId: uuid(0x7, tcid), tool: name, inputPreview: inPrev } });
    emit('TOOL_CALL_COMPLETED', { agent, node, payload: { toolCallId: uuid(0x7, tcid), tool: name, outputPreview: outPrev, durationMs: ms } });
  };
  const handoff = (hid: number, from: string, fromNode: string, to: string, toNode: string, summary: string) =>
    emit('HANDOFF_CREATED', { agent: from, node: fromNode, payload: { handoffId: uuid(0x8, hid), fromStepId: step(fromNode), toStepId: step(toNode), fromAgentId: from, toAgentId: to, summary } });
  const accept = (hid: number, from: string, fromNode: string, to: string, toNode: string) =>
    emit('HANDOFF_ACCEPTED', { agent: to, node: toNode, payload: { handoffId: uuid(0x8, hid), fromStepId: step(fromNode), toStepId: step(toNode), fromAgentId: from, toAgentId: to, summary: '' } });
  const assign = (agent: string, node: string, reason: string) => emit('TASK_ASSIGNED', { agent, node, payload: { nodeId: node, reason } });

  emit('RUN_CREATED', { payload: {
    name: 'DEV LAB · Competitor brief (synthetic)', simulated: true,
    nodes: LAB_GRAPH.nodes.map((n) => ({ nodeId: n.id, stepId: step(n.id), type: n.type, label: n.label ?? n.id,
      ...(n.type === 'agent_task' && n.data.agentId ? { agentId: n.data.agentId } : n.type === 'memory_action' || n.type === 'tool_action' ? { agentId: n.data.agentId } : n.type === 'approval' && n.data.requestingAgentId ? { agentId: n.data.requestingAgentId } : {}) })),
    edges: LAB_GRAPH.edges.map((e) => ({ source: e.source, target: e.target, ...(e.sourceHandle ? { sourceHandle: e.sourceHandle } : {}) })),
  } });
  emit('RUN_STARTED');
  emit('STEP_COMPLETED', { node: N.start, payload: { nodeId: N.start, summary: 'inputs accepted' } });

  assign(A.atlas, N.plan, 'manual');
  emit('AGENT_STARTED', { agent: A.atlas, node: N.plan, payload: { nodeId: N.plan, attempt: 1 } });
  model(A.atlas, N.plan, 1, 640, 210, 2_450);
  emit('STEP_COMPLETED', { agent: A.atlas, node: N.plan, payload: { nodeId: N.plan, summary: 'Split into data collection and pricing analysis' } });
  emit('STEP_COMPLETED', { node: N.par, payload: { nodeId: N.par, summary: 'fan-out 2' } });

  handoff(1, A.atlas, N.plan, A.scout, N.research, 'Collect competitor facts');
  handoff(2, A.atlas, N.plan, A.prism, N.analyze, 'Analyse pricing tiers');
  assign(A.scout, N.research, 'manual'); assign(A.prism, N.analyze, 'auto-routed: capability match analysis, pricing');
  emit('AGENT_STARTED', { agent: A.scout, node: N.research, payload: { nodeId: N.research, attempt: 1 } }); accept(1, A.atlas, N.plan, A.scout, N.research);
  emit('AGENT_STARTED', { agent: A.prism, node: N.analyze, payload: { nodeId: N.analyze, attempt: 1 } }); accept(2, A.atlas, N.plan, A.prism, N.analyze);

  model(A.scout, N.research, 1, 880, 320, 3_900);
  tool(A.scout, N.research, 'search_company_data', 1, 'competitor pricing', '12 records', 41);
  emit('MEMORY_READ', { agent: A.scout, node: N.research, payload: { query: 'previous competitor notes', hits: 3 } });
  model(A.prism, N.analyze, 1, 1_020, 410, 5_100);
  emit('STEP_FAILED', { agent: A.prism, node: N.analyze, payload: { nodeId: N.analyze, error: 'Provider timeout (simulated)' } });
  emit('RETRY_SCHEDULED', { agent: A.prism, node: N.analyze, payload: { attempt: 2, delayMs: 1500, error: 'Provider timeout (simulated)' } });
  model(A.scout, N.research, 2, 1_150, 560, 6_200);
  emit('STEP_COMPLETED', { agent: A.scout, node: N.research, payload: { nodeId: N.research, summary: '12 competitor facts collected' } });
  emit('AGENT_STARTED', { agent: A.prism, node: N.analyze, payload: { nodeId: N.analyze, attempt: 2 } });
  tool(A.prism, N.analyze, 'calculate', 2, 'tier delta', '+18.4%', 3);
  model(A.prism, N.analyze, 2, 1_300, 520, 6_900);

  assign(A.scout, N.mem, 'manual');
  emit('AGENT_STARTED', { agent: A.scout, node: N.mem, payload: { nodeId: N.mem, attempt: 1 } });
  emit('MEMORY_WRITTEN', { agent: A.scout, node: N.mem, payload: { memoryId: uuid(0x6, 1), title: 'Competitor findings', version: 1 } });
  emit('STEP_COMPLETED', { agent: A.scout, node: N.mem, payload: { nodeId: N.mem, summary: 'memory v1 written' } });
  emit('STEP_COMPLETED', { agent: A.prism, node: N.analyze, payload: { nodeId: N.analyze, summary: 'Pricing deltas computed' } });

  handoff(4, A.scout, N.mem, A.quill, N.write, 'Findings available in memory');
  handoff(5, A.prism, N.analyze, A.quill, N.write, 'Pricing analysis');
  assign(A.quill, N.write, 'manual');
  emit('AGENT_STARTED', { agent: A.quill, node: N.write, payload: { nodeId: N.write, attempt: 1 } }); accept(4, A.scout, N.mem, A.quill, N.write); accept(5, A.prism, N.analyze, A.quill, N.write);
  emit('BUDGET_WARNING', { agent: A.quill, node: N.write, payload: { budgetName: 'Agent: Quill', scope: 'agent', percentUsed: 99 } });
  emit('BUDGET_BLOCKED', { agent: A.quill, node: N.write, payload: { budgetName: 'Agent: Quill', scope: 'agent', requestedMicro: 9_000, remainingMicro: 200, reason: 'insufficient_budget' } });
  emit('RUN_PAUSED', { payload: { reason: 'budget' } });
  emit('RUN_RESUMED', { payload: {}, gap: 600 });
  emit('AGENT_STARTED', { agent: A.quill, node: N.write, payload: { nodeId: N.write, attempt: 2 } });
  model(A.quill, N.write, 1, 2_300, 900, 8_400);
  emit('ARTIFACT_CREATED', { agent: A.quill, node: N.write, payload: { artifactId: uuid(0x5, 1), kind: 'markdown', title: 'Competitor brief draft' } });
  emit('STEP_COMPLETED', { agent: A.quill, node: N.write, payload: { nodeId: N.write, summary: 'Draft brief written (quality 0.82)' } });
  emit('STEP_COMPLETED', { node: N.check, payload: { nodeId: N.check, summary: 'true' } });
  emit('STEP_SKIPPED', { node: N.reject, payload: { nodeId: N.reject } });

  emit('APPROVAL_REQUESTED', { agent: A.quill, node: N.approve, payload: { approvalId: uuid(0x4, 1), tool: 'publish_report', title: 'Publish competitor brief', riskLevel: 'high', riskCategory: 'publication', actionHash: 'a1b2c3d4' } });
  emit('RUN_PAUSED', { payload: { reason: 'approval' } });
  emit('APPROVAL_GRANTED', { agent: A.quill, node: N.approve, payload: { approvalId: uuid(0x4, 1), decidedBy: 'operator', comment: 'Looks accurate' }, gap: 900 });
  emit('RUN_RESUMED', { payload: {} });
  emit('STEP_COMPLETED', { agent: A.quill, node: N.approve, payload: { nodeId: N.approve, summary: 'approved' } });

  handoff(6, A.quill, N.approve, A.courier, N.publish, 'Approved brief ready to publish');
  assign(A.courier, N.publish, 'manual');
  emit('AGENT_STARTED', { agent: A.courier, node: N.publish, payload: { nodeId: N.publish, attempt: 1 } }); accept(6, A.quill, N.approve, A.courier, N.publish);
  tool(A.courier, N.publish, 'publish_report', 3, 'brief #1', 'published (simulated)', 58);
  emit('STEP_COMPLETED', { agent: A.courier, node: N.publish, payload: { nodeId: N.publish, summary: 'Published' } });
  emit('STEP_COMPLETED', { node: N.end, payload: { nodeId: N.end, summary: 'done' } });
  emit('RUN_COMPLETED', { payload: { costMicro: cost } });
  return out;
}

/** Constellation props from a frame of the synthetic run (budget numbers here are lab data, not metrics). */
export function labConstellationAgents(replay: ReplayState): ConstellationAgent[] {
  return LAB_AGENT_DEFS.map((d) => {
    const ra = replay.agents[d.id]; const cost = ra?.costMicro ?? 0;
    const stepLabel = ra?.stepId ? replay.steps[ra.stepId]?.label : undefined;
    return {
      id: d.id, name: d.name, role: d.role, status: 'active', accent: d.accent, shape: d.shape, costMicro: cost,
      budgetLimitMicro: d.limit, budgetUsedMicro: Math.min(d.limit, d.base + cost),
      ...(ra && (ra.state === 'running' || ra.state === 'awaiting_approval' || ra.state === 'budget_blocked') && stepLabel ? { currentTaskTitle: stepLabel } : {}),
      capabilityTags: [...d.capabilityTags], allowedTools: [...d.allowedTools],
    };
  });
}

export const LAB_AGENT_NAMES: Record<string, string> = Object.fromEntries(LAB_AGENT_DEFS.map((d) => [d.id, d.name]));
export const LAB_AGENT_META: Record<string, { name: string; accent: string }> = Object.fromEntries(LAB_AGENT_DEFS.map((d) => [d.id, { name: d.name, accent: d.accent }]));
