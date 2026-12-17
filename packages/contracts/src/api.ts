import { z } from 'zod';
import { AgentStatus, Priority, TaskStatus, MemoryVisibility, MissedRunPolicy } from './enums';

/* ---------- request schemas (server validates every one of these) ---------- */
export const AgentInputSchema = z.object({
  name: z.string().min(1).max(60),
  role: z.string().min(1).max(60),
  description: z.string().max(600).default(''),
  systemInstructions: z.string().min(1).max(6000),
  provider: z.enum(['simulation', 'openai']).default('simulation'),
  model: z.string().min(1).max(80).default('sim-1'),
  capabilityTags: z.array(z.string().min(1).max(40)).max(20).default([]),
  allowedTools: z.array(z.string()).max(30).default([]),
  permissionPolicies: z.record(z.string(), z.unknown()).default({}),
  budgetLimitMicro: z.number().int().min(0).default(5_000_000),
  maxOutputTokens: z.number().int().min(16).max(32000).default(1024),
  maxIterations: z.number().int().min(1).max(12).default(6),
  maxConcurrency: z.number().int().min(1).max(8).default(2),
  status: AgentStatus.default('active'),
});
export type AgentInput = z.infer<typeof AgentInputSchema>;
export const AgentPatchSchema = AgentInputSchema.partial();

export const TaskInputSchema = z.object({
  title: z.string().min(1).max(160),
  objective: z.string().min(1).max(4000),
  priority: Priority.default('medium'),
  deadline: z.string().datetime().nullable().optional(),
  assignedAgentId: z.string().uuid().nullable().optional(),
  routing: z.enum(['manual', 'auto']).default('manual'),
  requiredCapabilities: z.array(z.string()).default([]),
  expectedDeliverables: z.array(z.string().max(200)).max(10).default([]),
  parentTaskId: z.string().uuid().nullable().optional(),
  dependsOn: z.array(z.string().uuid()).max(20).default([]),
});
export type TaskInput = z.infer<typeof TaskInputSchema>;
export const TaskPatchSchema = TaskInputSchema.partial().extend({ status: TaskStatus.optional() });

export const RunStartSchema = z.object({
  workflowId: z.string().uuid(), versionId: z.string().uuid().optional(),
  inputs: z.record(z.string(), z.string()).default({}),
  budgetLimitMicro: z.number().int().min(0).optional(),
  simulation: z.object({ scenario: z.string().optional(), failTransientTimes: z.number().int().min(0).max(5).optional(), latencyMs: z.number().int().min(0).max(5000).optional() }).optional(),
});
export type RunStart = z.infer<typeof RunStartSchema>;

export const ApprovalDecisionSchema = z.object({
  decision: z.enum(['approve', 'reject', 'request_changes', 'cancel_run']),
  /** echoed back by the client; server rejects if it doesn't match the stored hash (prevents parameter swaps) */
  actionHash: z.string().length(64),
  comment: z.string().max(1000).optional(),
});
export type ApprovalDecision = z.infer<typeof ApprovalDecisionSchema>;

export const MemoryInputSchema = z.object({
  title: z.string().min(1).max(200), content: z.string().min(1).max(20000),
  tags: z.array(z.string().max(40)).max(20).default([]),
  visibility: MemoryVisibility.default('workspace'),
  source: z.string().max(300).default('operator'),
});
export type MemoryInput = z.infer<typeof MemoryInputSchema>;

export const ScheduleInputSchema = z.object({
  workflowId: z.string().uuid(), name: z.string().min(1).max(120),
  cron: z.string().min(5).max(100), timezone: z.string().default('UTC'),
  enabled: z.boolean().default(true), missedRunPolicy: MissedRunPolicy.default('skip'),
  inputs: z.record(z.string(), z.string()).default({}),
});
export type ScheduleInput = z.infer<typeof ScheduleInputSchema>;

export const BudgetIncreaseRequestSchema = z.object({
  budgetId: z.string().uuid(), newLimitMicro: z.number().int().min(1), reason: z.string().min(3).max(500),
});

/* ---------- standard envelopes ---------- */
export interface ApiError { error: { code: string; message: string; details?: unknown } }
export interface Page<T> { items: T[]; nextCursor: string | null; total?: number }

/** SSE channel: GET /api/events/stream?runId=&after=<globalSeq> emits `event: nexora` frames with ExecutionEvent JSON. */
export const SSE_EVENT_NAME = 'nexora';

/**
 * REST surface (see docs/API.md). All routes under /api, JSON, require `x-nexora-token` or the session cookie.
 * Mutating routes require header `x-nexora-csrf` equal to the cookie `nexora_csrf` (double submit).
 */
export const ROUTES = {
  overview: 'GET /api/overview',
  agents: 'GET|POST /api/agents', agent: 'GET|PATCH /api/agents/:id', agentAction: 'POST /api/agents/:id/(clone|activate|disable|archive)',
  tasks: 'GET|POST /api/tasks', task: 'GET|PATCH /api/tasks/:id', taskAction: 'POST /api/tasks/:id/(run|cancel|retry|route)',
  workflows: 'GET|POST /api/workflows', workflow: 'GET|PUT|DELETE /api/workflows/:id', workflowAction: 'POST /api/workflows/:id/(duplicate|preflight|run|versions)',
  workflowGenerate: 'POST /api/workflows/generate', workflowImport: 'POST /api/workflows/import', workflowExport: 'GET /api/workflows/:id/export',
  runs: 'GET /api/runs', run: 'GET /api/runs/:id', runEvents: 'GET /api/runs/:id/events', runAction: 'POST /api/runs/:id/(cancel|resume)',
  approvals: 'GET /api/approvals', approvalDecide: 'POST /api/approvals/:id/decision',
  budgets: 'GET /api/budgets', budgetIncrease: 'POST /api/budgets/increase-requests', ledger: 'GET /api/budgets/ledger',
  memory: 'GET|POST /api/memory', memoryEntry: 'GET|PATCH|DELETE /api/memory/:id', memoryGraph: 'GET /api/memory/graph',
  schedules: 'GET|POST /api/schedules', schedule: 'PATCH|DELETE /api/schedules/:id',
  events: 'GET /api/events', stream: 'GET /api/events/stream',
  reports: 'GET /api/reports/weekly(.csv)', settings: 'GET|PATCH /api/settings',
  demo: 'GET /api/demo/scenarios, POST /api/demo/scenarios/:key/start, POST /api/demo/reset',
  templates: 'GET /api/templates, POST /api/templates/:key/install',
  health: 'GET /api/health',
} as const;
