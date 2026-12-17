import type { Node, Edge } from '@xyflow/react';
import type { GraphIssue, NodeType, ReplayState, WorkflowGraph, WorkflowNode } from '@nexora/contracts';

export interface StudioAgent {
  id: string;
  name: string;
  role?: string;
  /** CSS colour used for the agent identity chip */
  accent: string;
  /** administrative status; only 'active' agents are selectable for new assignments */
  status: string;
  capabilityTags: string[];
  allowedTools?: string[];
}

export interface StudioTool {
  name: string;
  description?: string;
  risk?: string;
  requiresApproval?: boolean;
}

/** `Extract<WorkflowNode,{type:T}>['data']`: the contract data schema of a node type. */
export type NodeDataOf<T extends NodeType> = Extract<WorkflowNode, { type: T }>['data'];

export type StudioNodeData = { label?: string; config: WorkflowNode['data'] } & Record<string, unknown>;
export type StudioNode = Node<StudioNodeData, NodeType>;
export type StudioEdge = Edge;

export type ToolbarAction = 'save' | 'validate' | 'preflight' | 'run' | 'duplicate' | 'import' | 'export';

export interface WorkflowStudioProps {
  graph: WorkflowGraph;
  agents: StudioAgent[];
  tools: StudioTool[];
  /** when given, nodes/edges show execution state + step cost (real values only) */
  replay?: ReplayState | null;
  readOnly?: boolean;
  onChange?: (graph: WorkflowGraph) => void;
  onSave?: (graph: WorkflowGraph) => void;
  onRun?: (graph: WorkflowGraph) => void;
  onPreflight?: (graph: WorkflowGraph) => void;
  onValidate?: (graph: WorkflowGraph, issues: GraphIssue[]) => void;
  onDuplicate?: (graph: WorkflowGraph) => void;
  /** receives the raw JSON text chosen by the user (already confirmed to be parseable JSON); the host validates the contract */
  onImport?: (json: string) => void;
  onExport?: (graph: WorkflowGraph) => void;
  busy?: Partial<Record<ToolbarAction, boolean>>;
  dirty?: boolean;
  selectedNodeId?: string | null;
  onSelectNode?: (id: string | null) => void;
  /** additional (e.g. server side / preflight) issues merged with the live local validation */
  issues?: GraphIssue[];
  reducedMotion?: boolean;
  className?: string;
}
