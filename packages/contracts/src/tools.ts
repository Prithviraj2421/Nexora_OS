import type { z } from 'zod';
import type { RiskCategory, RiskLevel } from './enums';

export const TOOL_NAMES = [
  'search_company_data', 'read_document', 'write_memory', 'calculate',
  'generate_report', 'create_draft_notification', 'request_approval',
  'publish_report', 'send_external_email', 'export_confidential_records', 'delete_memory',
] as const;
export type ToolName = (typeof TOOL_NAMES)[number];

export type SideEffect = 'none' | 'internal_write' | 'external';

export interface ToolContext {
  workspaceId: string; runId: string | null; stepId: string | null; taskId: string | null; agentId: string;
  /** database handle (typed in the tools package); tools never receive raw credentials */
  db: unknown;
  simulated: boolean;
  signal?: AbortSignal;
}

export interface ToolDefinition<I = unknown, O = unknown> {
  name: ToolName | (string & {});
  description: string;
  inputSchema: z.ZodType<I>;
  outputSchema: z.ZodType<O>;
  /** permission string an agent must hold, e.g. "tool:search_company_data" */
  permission: string;
  timeoutMs: number;
  /** fixed cost metadata in µUSD charged to the run budget per invocation (0 for free tools) */
  costMicro: number;
  risk: RiskLevel;
  riskCategory: RiskCategory;
  sideEffect: SideEffect;
  /** If true the policy engine ALWAYS requires human approval before execution (unless policy overrides). */
  requiresApprovalByDefault: boolean;
  handler: (input: I, ctx: ToolContext) => Promise<O>;
}

export type PolicyDecision =
  | { decision: 'allow'; reasons: string[] }
  | { decision: 'deny'; reasons: string[] }
  | { decision: 'require_approval'; reasons: string[]; riskLevel: RiskLevel; riskCategory: RiskCategory };
