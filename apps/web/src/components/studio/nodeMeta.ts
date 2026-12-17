import type { NodeType, StepStatus, WorkflowNode } from '@nexora/contracts';
import type { StudioAgent, StudioTool } from './types';

export interface NodeTypeMeta { type: NodeType; mono: string; title: string; description: string; color: string; glyph: string }

/** 24x24 stroke glyphs, drawn for NEXORA (not a stock icon set). */
export const NODE_META: Record<NodeType, NodeTypeMeta> = {
  start: { type: 'start', mono: 'START', title: 'Start', description: 'Entry point and run input variables', color: '#4ADE80', glyph: 'M8 5.5v13l10-6.5z' },
  agent_task: { type: 'agent_task', mono: 'AGENT_TASK', title: 'Agent task', description: 'An agent works on an objective', color: '#5EEAD4', glyph: 'M12 3l7.8 4.5v9L12 21l-7.8-4.5v-9zM12 9.2a2.8 2.8 0 100 5.6 2.8 2.8 0 000-5.6z' },
  parallel: { type: 'parallel', mono: 'PARALLEL', title: 'Parallel', description: 'Fan out to concurrent branches', color: '#60A5FA', glyph: 'M4 12h5m0 0c3 0 3-6 7-6h4M9 12c3 0 3 6 7 6h4M17.5 3.5L20 6l-2.5 2.5M17.5 15.5L20 18l-2.5 2.5' },
  conditional: { type: 'conditional', mono: 'CONDITIONAL', title: 'Condition', description: 'Branch on a value (true / false)', color: '#FBBF24', glyph: 'M12 3l9 9-9 9-9-9zM12 8v5M12 15.5v.5' },
  tool_action: { type: 'tool_action', mono: 'TOOL_ACTION', title: 'Tool action', description: 'Call a permitted tool directly', color: '#A78BFA', glyph: 'M14.5 5a4.5 4.5 0 00-4.2 6.1L4 17.4 6.6 20l6.3-6.3A4.5 4.5 0 0019 9.5l-2.8 2.8-2.4-2.4L16.6 7A4.5 4.5 0 0014.5 5z' },
  memory_action: { type: 'memory_action', mono: 'MEMORY_ACTION', title: 'Memory', description: 'Read or write shared knowledge', color: '#F0ABFC', glyph: 'M5 6c0-1.7 3.1-3 7-3s7 1.3 7 3-3.1 3-7 3-7-1.3-7-3zm0 0v12c0 1.7 3.1 3 7 3s7-1.3 7-3V6M5 12c0 1.7 3.1 3 7 3s7-1.3 7-3' },
  approval: { type: 'approval', mono: 'APPROVAL', title: 'Approval gate', description: 'A human must approve before the tool runs', color: '#FB923C', glyph: 'M12 3l7.5 3v5.5c0 4.5-3.2 7.8-7.5 9.5-4.3-1.7-7.5-5-7.5-9.5V6zM8.7 12.2l2.4 2.4 4.3-4.8' },
  end: { type: 'end', mono: 'END', title: 'End', description: 'Terminates the workflow', color: '#8E9CAE', glyph: 'M6.5 6.5h11v11h-11z' },
};
export const NODE_ORDER: NodeType[] = ['start', 'agent_task', 'parallel', 'conditional', 'tool_action', 'memory_action', 'approval', 'end'];

export const STEP_STATUS_COLOR: Record<StepStatus, string> = {
  pending: '#566376', ready: '#60A5FA', running: '#5EEAD4', awaiting_approval: '#FBBF24', budget_blocked: '#F87171',
  completed: '#4ADE80', failed: '#F87171', skipped: '#6B7788', cancelled: '#8E9CAE',
};
export const STEP_STATUS_LABEL: Record<StepStatus, string> = {
  pending: 'Pending', ready: 'Ready', running: 'Running', awaiting_approval: 'Awaiting approval', budget_blocked: 'Budget blocked',
  completed: 'Completed', failed: 'Failed', skipped: 'Skipped', cancelled: 'Cancelled',
};

export function nextNodeId(type: NodeType, existing: Iterable<string>): string {
  const used = new Set(existing); let n = 1;
  while (used.has(`${type}_${n}`)) n++;
  return `${type}_${n}`;
}

export interface DefaultsContext { agents: readonly StudioAgent[]; tools: readonly StudioTool[] }

/** A new node of `type` with schema-shaped default data. Agent/tool references are prefilled when possible, else left empty so validation flags them. */
export function defaultNode(type: NodeType, id: string, position: { x: number; y: number }, ctx: DefaultsContext): WorkflowNode {
  const agent = ctx.agents.find((a) => a.status === 'active') ?? null;
  const gated = ctx.tools.find((t) => t.requiresApproval) ?? ctx.tools[0];
  const free = ctx.tools.find((t) => !t.requiresApproval) ?? ctx.tools[0];
  const base = { id, position };
  switch (type) {
    case 'start': return { ...base, type, label: 'Start', data: { inputVariables: [] } };
    case 'agent_task': return { ...base, type, label: 'Agent task', data: { routing: 'manual', agentId: agent?.id ?? null, requiredCapabilities: [], title: 'New task', instructions: '' } };
    case 'parallel': return { ...base, type, label: 'Parallel', data: { maxConcurrency: 3 } };
    case 'conditional': return { ...base, type, label: 'Condition', data: { condition: { source: 'variable', ref: 'input', op: 'exists' } } };
    case 'tool_action': return { ...base, type, label: 'Tool action', data: { agentId: agent?.id ?? '', toolName: free?.name ?? '', input: {} } };
    case 'memory_action': return { ...base, type, label: 'Memory', data: { agentId: agent?.id ?? '', operation: 'read', tags: [] } };
    case 'approval': return { ...base, type, label: 'Approval gate', data: { title: 'Approval required', description: '', riskLevel: 'medium', riskCategory: 'publication', requestingAgentId: agent?.id ?? null, proposedTool: gated?.name ?? '', proposedInput: {} } };
    case 'end': return { ...base, type, label: 'End', data: {} };
  }
}

/** Text shown in node headers / issue lists. */
export function nodeDisplayName(n: { id: string; type: NodeType; label?: string; data?: { title?: unknown } }): string {
  const title = (n.data as { title?: unknown } | undefined)?.title;
  return (typeof title === 'string' && title) || n.label || NODE_META[n.type].title || n.id;
}
