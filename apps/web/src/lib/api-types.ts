/**
 * NEXORA REST API — shared response/request types for the screens (documented route-by-route in docs/API.md).
 *
 * Conventions
 *  - JSON only. Timestamps are ISO-8601 UTC strings. Money is an INTEGER number of micro-USD (µUSD); never a float.
 *  - Lists return `Page<T>` = { items, nextCursor, total? }. `nextCursor` is opaque: pass it back as `?cursor=`.
 *  - Errors are `{ error: { code, message, details? } }` with the stable codes in `ApiErrorCode`.
 *  - Everything that costs money or produces output is labelled `simulated` (true unless a live provider produced it).
 *  - This file is TYPES ONLY (erased at build time) so it is safe to import from client components. The server builds
 *    every response through functions typed against these interfaces.
 */
import type {
  ApiError, ApprovalStatus, ExecutionEvent, GraphIssue, MemoryVisibility, MissedRunPolicy, Page, Priority, ProviderMode, ReplayState,
  RiskCategory, RiskLevel, RunStatus, StepStatus, TaskStatus, WorkflowGraph,
} from '@nexora/contracts';
import type { AgentWithMetrics, RoutingDecision, TemplateSummary } from '@nexora/agents';
import type { BudgetLine, AgentCostLine, EstimateVsActual } from '@nexora/budget-engine';
import type { PreflightReport } from '@nexora/orchestration';

export type { ApiError, Page, ExecutionEvent, ReplayState, WorkflowGraph, GraphIssue, PreflightReport, RoutingDecision, TemplateSummary };
export type { AgentWithMetrics as AgentDto };
export type { BudgetLine, AgentCostLine, EstimateVsActual };
export type { ApprovalStatus, MemoryVisibility, MissedRunPolicy, Priority, ProviderMode, RiskCategory, RiskLevel, RunStatus, StepStatus, TaskStatus };

/** Stable machine-readable error codes (HTTP status in parentheses is what the API uses). */
export type ApiErrorCode =
  | 'UNAUTHENTICATED' | 'AUTH_NOT_CONFIGURED' | 'CSRF_FAILED' | 'CSRF_ORIGIN' | 'RATE_LIMITED'           // 401 / 503 / 403 / 403 / 429
  | 'VALIDATION_ERROR' | 'INVALID_JSON' | 'INVALID_CURSOR' | 'INVALID_INPUT' | 'INVALID_SCHEDULE'          // 400
  | 'PAYLOAD_TOO_LARGE' | 'UNSUPPORTED_MEDIA_TYPE'                                                          // 413 / 415
  | 'NOT_FOUND' | 'FORBIDDEN'                                                                              // 404 / 403
  | 'CONFLICT' | 'REFERENCE_CONFLICT' | 'IMMUTABLE_RECORD' | 'VERSION_CONFLICT'                              // 409
  | 'ILLEGAL_TASK_TRANSITION' | 'DEPENDENCY_CYCLE' | 'TASK_RUN_ACTIVE' | 'WORKFLOW_ARCHIVED'               // 409
  | 'HASH_MISMATCH' | 'APPROVAL_NOT_PENDING' | 'APPROVAL_EXPIRED' | 'APPROVAL_NOT_APPLICABLE'               // 409
  | 'INVALID_STATE' | 'RECOVERY_REFUSED' | 'PROVIDER_UNAVAILABLE' | 'LIVE_NOT_CONFIGURED' | 'NOTHING_TO_RESUME' // 409
  | 'DUPLICATE_NAME' | 'INVALID_TRANSITION' | 'ARCHIVED' | 'BUDGET_BELOW_USAGE' | 'DEMO_RESET_FAILED' | 'DEMO_RESET_PRIVILEGE' // 409
  | 'PREFLIGHT_FAILED' | 'WORKFLOW_INVALID' | 'IMPORT_INVALID' | 'TASK_INVALID' | 'INVALID_INCREASE' | 'UNKNOWN_TOOL' | 'CONSTRAINT_VIOLATION' // 422
  | 'NOT_SEEDED' | 'NOT_MIGRATED' | 'DB_UNAVAILABLE' | 'DB_TIMEOUT'                                          // 503
  | 'INTERNAL';                                                                                            // 500

/* ------------------------------------------------------------------ auth / health */
export interface LoginRequest { token: string }
export interface LoginResponse { ok: true; csrfToken: string; expiresAt: string }
export interface MeResponse { authenticated: true; via: 'session' | 'token'; label: string; sessionExpiresAt: string | null; workspace: { id: string; slug: string; name: string } | null }

export interface HealthResponse {
  ok: boolean;
  time: string;
  db: { ok: boolean; latencyMs: number | null };
  migrations: { ok: boolean; applied: number | null; expected: number | null };
  /** Derived from job-queue activity only (there is no worker process registry). status: active = jobs running / finished < 60s ago; idle = queue empty; stalled = jobs are due but none is being claimed; unknown = no job has ever existed */
  worker: { status: 'active' | 'idle' | 'stalled' | 'unknown'; derivedFrom: 'jobs'; queue: { queued: number; active: number; done: number; failed: number; dueNow: number }; oldestDueAgeSec: number | null; lastJobFinishedAt: string | null };
  workspace: { seeded: boolean };
}

/* ------------------------------------------------------------------ overview */
export interface OverviewAgent { id: string; name: string; role: string; status: 'active' | 'disabled' | 'archived'; isManager: boolean; accent: string; shape: string; availability: 'busy' | 'idle' | 'disabled' | 'archived'; activeSteps: number; queuedTasks: number; budgetRemainingMicro: number | null }
export interface OverviewResponse {
  workspace: { id: string; slug: string; name: string; providerMode: ProviderMode };
  agents: { total: number; active: number; busy: number; idle: number; disabled: number; items: OverviewAgent[] };
  tasks: { total: number; byStatus: Record<TaskStatus, number> };
  runs: { total: number; byStatus: Record<RunStatus, number>; last24h: number };
  activeRuns: Array<{ id: string; name: string; status: RunStatus; simulated: boolean; createdAt: string; costMicro: number; stepCount: number; completedSteps: number }>;
  budget: {
    workspace: BudgetLine | null; utilisationPercent: number | null; reservedMicro: number; settledMicro: number; limitMicro: number;
    spend: { simulatedMicro: number; liveMicro: number }; openIncidents: number;
  };
  pendingApprovals: number;
  recentIncidents: IncidentDto[];
  queue: { queued: number; active: number; done: number; failed: number; dueNow: number };
  recentEvents: ExecutionEvent[];
  generatedAt: string;
}

/* ------------------------------------------------------------------ tasks */
export interface TaskDto {
  id: string; title: string; objective: string; status: TaskStatus; priority: Priority; deadline: string | null;
  assignedAgentId: string | null; assignedAgentName: string | null; routing: 'manual' | 'auto'; routingDecision: RoutingDecision | null;
  requiredCapabilities: string[]; expectedDeliverables: string[]; parentTaskId: string | null; runId: string | null;
  attempts: number; failureReason: string | null; dependsOn: string[]; subtaskCount: number;
  createdAt: string; updatedAt: string; completedAt: string | null;
}
export interface TaskHistoryItem { eventId: string; globalSeq: number; type: string; ts: string; runId: string | null; stepId: string | null; agentId: string | null; simulated: boolean; payload: Record<string, unknown> }
export interface TaskDetailDto extends TaskDto {
  dependencies: Array<{ id: string; title: string; status: TaskStatus }>;
  subtasks: Array<{ id: string; title: string; status: TaskStatus; priority: Priority }>;
  run: { id: string; name: string; status: RunStatus; simulated: boolean } | null;
  history: TaskHistoryItem[];
  allowedTransitions: TaskStatus[];
}
export type TaskRunResponse = { status: 'started'; runId: string; run: RunListItemDto } | { status: 'waiting_dependency'; unmetDependencies: string[] };
export interface TaskRouteResponse { decision: RoutingDecision; applied: false; note: string }

/* ------------------------------------------------------------------ workflows */
export interface WorkflowDto {
  id: string; name: string; description: string; currentVersion: number; archived: boolean; budgetLimitMicro: number | null; scenarioKey: string | null;
  nodeCount: number; versionCount: number; lastRun: { id: string; status: RunStatus; createdAt: string } | null; createdAt: string; updatedAt: string;
}
export interface WorkflowVersionDto { id: string; version: number; note: string; createdAt: string; nodeCount: number }
export interface WorkflowDetailDto {
  workflow: Omit<WorkflowDto, 'nodeCount' | 'versionCount' | 'lastRun'>; graph: WorkflowGraph; versions: WorkflowVersionDto[];
}
export interface WorkflowSaveResponse { workflow: Omit<WorkflowDto, 'nodeCount' | 'versionCount' | 'lastRun'>; version: WorkflowVersionDto; graph: WorkflowGraph; issues: GraphIssue[] }
export interface WorkflowDraftResponse { graph: WorkflowGraph; rationale: string[]; issues: GraphIssue[]; stages: Array<{ kind: string; nodeId: string; agentId: string | null; agentName: string | null }>; saved: false }

/* ------------------------------------------------------------------ runs */
export interface RunListItemDto {
  id: string; name: string; status: RunStatus; workflowId: string | null; workflowName: string | null; simulated: boolean; providerName: string; trigger: string;
  createdAt: string; startedAt: string | null; finishedAt: string | null; costMicro: number; stepCount: number; completedSteps: number; pendingApprovals: number;
}
export interface RunDto {
  id: string; workflowId: string | null; versionId: string | null; name: string; status: RunStatus; inputs: Record<string, string>; simulated: boolean; providerName: string;
  simulationOptions: Record<string, unknown>; trigger: string; scheduleId: string | null; pauseReason: string | null; error: string | null; output: unknown;
  startedAt: string | null; finishedAt: string | null; createdAt: string; updatedAt: string;
}
export interface RunStepDto {
  id: string; nodeId: string; nodeType: string; label: string; agentId: string | null; taskId: string | null; status: StepStatus; attempt: number; iteration: number;
  inputTokens: number; outputTokens: number; costMicro: number; error: string | null; input: unknown; output: unknown; routingDecision: unknown;
  nextAttemptAt: string | null; startedAt: string | null; finishedAt: string | null;
}
export interface ToolCallDto {
  id: string; stepId: string | null; agentId: string; toolName: string; input: unknown; output: unknown; status: string; decision: string | null; decisionReasons: string[];
  approvalId: string | null; actionHash: string; costMicro: number; durationMs: number | null; error: string | null; createdAt: string; completedAt: string | null;
}
export interface HandoffDto { id: string; fromStepId: string; toStepId: string; fromAgentId: string | null; toAgentId: string | null; status: string; payload: unknown; createdAt: string; acceptedAt: string | null }
export interface ArtifactSummaryDto {
  id: string; runId: string | null; stepId: string | null; taskId: string | null; agentId: string | null; kind: string; title: string; mimeType: string;
  simulated: boolean; metadata: Record<string, unknown>; contentPreview: string; contentLength: number; createdAt: string;
}
export interface ArtifactDto extends Omit<ArtifactSummaryDto, 'contentPreview'> { content: string }
export interface RunDetailDto {
  run: RunDto; graph: WorkflowGraph; steps: RunStepDto[]; handoffs: HandoffDto[]; toolCalls: ToolCallDto[]; approvals: ApprovalDto[]; artifacts: ArtifactSummaryDto[];
  budget: { limitMicro: number; reservedMicro: number; settledMicro: number; remainingMicro: number } | null;
  costMicro: number; ledgerSettledMicro: number; simulated: boolean; eventCount: number;
}
export type RunEventsPage = Page<ExecutionEvent> & { hasMore: boolean };
export interface RunCancelResponse { run: { id: string; status: RunStatus } }
export type RunResumeResponse =
  | { action: 'budget_resumed'; resumed: number; note: string }
  | { action: 'step_recovered'; stepId: string; mode: 'retry' | 'reassign'; runStatus: string };

/* ------------------------------------------------------------------ approvals */
export interface ApprovalDiffEntry { field: string; before: unknown; after: unknown; note?: string }
export interface ApprovalPreview {
  kind: 'document' | 'email' | 'export' | 'budget_increase' | 'memory_delete' | 'generic';
  title: string; summary: string;
  /** the document / message body that WOULD be produced (publish_report: the report text; send_external_email: the message) */
  body: string | null;
  fields: Array<{ label: string; value: string }>;
  /** export_confidential_records: number of rows the export would contain (computed from the stored params) */
  recordCount: number | null;
  /** columns the export would contain */
  exportFields: string[] | null;
  /** outcome is local/demonstration only (nothing leaves this machine) */
  localOnly: boolean;
  warnings: string[];
}
export interface ApprovalDto {
  id: string; kind: 'tool_call' | 'budget_increase'; status: ApprovalStatus; title: string;
  proposedTool: string; proposedParams: Record<string, unknown>; actionHash: string; context: Record<string, unknown>;
  riskLevel: RiskLevel; riskCategory: RiskCategory; estimatedCostMicro: number; affectedResources: string[];
  runId: string | null; runName: string | null; stepId: string | null; taskId: string | null; requestingAgentId: string | null; requestingAgentName: string | null;
  decidedBy: string | null; decisionComment: string | null; decidedAt: string | null; consumedAt: string | null; expiresAt: string | null; createdAt: string;
  /** pending: now - createdAt; decided: decidedAt - createdAt (ms) */
  waitingMs: number;
  preview: ApprovalPreview; diff: ApprovalDiffEntry[];
}
export interface ApprovalDecisionRequest { decision: 'approve' | 'reject' | 'request_changes' | 'cancel_run'; actionHash: string; comment?: string }
export interface ApprovalDecisionResponse {
  approval: ApprovalDto; outcome: 'approved' | 'rejected' | 'changes_requested' | 'cancelled';
  action: 'resume_enqueued' | 'run_cancelled' | 'budget_increase_applied' | 'noop';
  budget?: { id: string; name: string; limitMicro: number };
  resumedRuns?: Array<{ runId: string; resumed: number }>;
  /** budget_increase only: the decision was recorded but applying it failed (e.g. the limit changed meanwhile) */
  applyError?: { code: string; message: string };
}

/* ------------------------------------------------------------------ budgets */
export interface IncidentDto { id: string; kind: string; budgetId: string | null; runId: string | null; stepId: string | null; agentId: string | null; requestedMicro: number | null; remainingMicro: number | null; message: string; acknowledged: boolean; createdAt: string }
export interface RunBudgetLine { runId: string; runName: string; runStatus: RunStatus; simulated: boolean; budgetId: string; limitMicro: number; reservedMicro: number; settledMicro: number; remainingMicro: number; percentUsed: number }
export interface BudgetsResponse {
  budgets: BudgetLine[]; byAgent: AgentCostLine[]; byRun: RunBudgetLine[]; estimateVsActual: EstimateVsActual;
  spend: { simulatedMicro: number; liveMicro: number }; incidents: IncidentDto[];
  pendingIncreaseRequests: ApprovalDto[];
  /** price tables are ESTIMATES; simulated cost is labelled and never billed */
  label: string;
}
export interface LedgerEntryDto {
  id: string; budgetId: string; reservationId: string | null; runId: string | null; stepId: string | null; agentId: string | null; kind: string;
  deltaReservedMicro: number; deltaSettledMicro: number; deltaLimitMicro: number; inputTokens: number; outputTokens: number; estimatedMicro: number | null;
  simulated: boolean; providerReported: boolean; memo: string; createdAt: string;
}
export interface IncreaseRequest { budgetId: string; newLimitMicro: number; reason: string }

/* ------------------------------------------------------------------ memory */
export interface MemoryListItemDto {
  id: string; title: string; excerpt: string; snippet: string | null; rank: number | null; tags: string[]; visibility: MemoryVisibility; allowedAgentIds: string[];
  authorAgentId: string | null; authorLabel: string; source: string; taskId: string | null; runId: string | null; version: number; createdAt: string; updatedAt: string;
}
export interface MemoryEntryDto extends Omit<MemoryListItemDto, 'excerpt' | 'snippet' | 'rank'> { content: string; contentHash: string }
export interface MemoryRevisionDto { id: string; version: number; title: string; content: string; editedByAgentId: string | null; editedByLabel: string; runId: string | null; createdAt: string }
export interface MemoryGraphDto { nodes: Array<{ id: string; kind: 'agent' | 'memory' | 'task' | 'run'; label: string; meta?: Record<string, unknown> }>; edges: Array<{ id: string; kind: string; source: string; target: string; weight?: number; lastTs?: string }> }
export interface MemoryWriteResponse { entry: MemoryEntryDto; created: boolean; duplicateOf: string | null }

/* ------------------------------------------------------------------ schedules */
export interface ScheduleDto {
  id: string; workflowId: string; workflowName: string | null; name: string; cron: string; description: string; timezone: string; enabled: boolean;
  missedRunPolicy: MissedRunPolicy; inputs: Record<string, string>; nextRunAt: string | null; lastRunAt: string | null; lastOutcome: string | null;
  lastRun: { id: string; status: RunStatus; finishedAt: string | null } | null; upcoming: string[]; createdAt: string; updatedAt: string;
}

/* ------------------------------------------------------------------ audit events */
export type EventsPage = Page<ExecutionEvent>;

/* ------------------------------------------------------------------ reports */
export interface WeeklyReport {
  weekStart: string; weekEnd: string; generatedAt: string; timezone: 'UTC';
  /** every number below is computed from stored rows inside [weekStart, weekEnd) — nothing is estimated or fabricated; null/0 means "no data" */
  mode: 'simulated' | 'live' | 'mixed' | 'none';
  runs: { created: number; completed: number; failed: number; cancelled: number; simulated: number; live: number };
  failedTasks: Array<{ id: string; title: string; failureReason: string | null; failedAt: string; assignedAgentName: string | null }>;
  tasks: { completed: number; completedWithRecordedCost: number; failed: number };
  cost: {
    totalMicro: number; simulatedMicro: number; liveMicro: number;
    perAgent: Array<{ agentId: string | null; agentName: string | null; costMicro: number; simulatedMicro: number; liveMicro: number; calls: number }>;
    /** floor(cost of steps belonging to tasks completed this week / number of those tasks); null when there are none */
    perCompletedTaskMicro: number | null;
    label: string;
  };
  steps: { averageDurationMs: number | null; measured: number; perAgent: Array<{ agentId: string | null; agentName: string | null; averageDurationMs: number; steps: number }>; scope: string };
  approvals: {
    decided: number; approved: number; rejected: number; other: number; expired: number; pendingNow: number;
    averageWaitMs: number | null; medianWaitMs: number | null; maxWaitMs: number | null; waitDefinition: string;
  };
  budget: { breaches: number; warnings: number; incidents: IncidentDto[] };
  daily: Array<{ date: string; runsCompleted: number; runsFailed: number; costMicro: number }>;
}
export interface PrintableReport {
  title: string; subtitle: string; generatedAt: string; labels: string[];
  sections: Array<{ id: string; heading: string; columns: string[]; rows: string[][]; note?: string }>; footer: string;
}

/* ------------------------------------------------------------------ settings */
export interface PricingRowDto { provider: string; model: string; version: number; inputPerMTokMicro: number; outputPerMTokMicro: number; simulated: boolean; effectiveFrom: string; notes: string }
export interface SecurityWarning { id: string; severity: 'info' | 'warning' | 'critical'; message: string }
export interface SettingsResponse {
  workspace: { id: string; slug: string; name: string };
  providerMode: ProviderMode;
  /** an API key is present in the server environment (the key is NEVER returned) */
  liveConfigured: boolean;
  /** true only when a stored ledger row proves a real (non-simulated, provider-reported) call succeeded; the platform never claims it otherwise */
  liveVerified: boolean; liveVerifiedAt: string | null;
  live: { model: string | null; baseUrlHost: string | null };
  policy: { requireApproval: Record<string, boolean>; approvalTtlMinutes: number };
  pricing: PricingRowDto[];
  auth: { mode: 'shared-token'; defaultTokenInUse: boolean; sessionTtlMinutes: number; cookieSecure: boolean };
  securityWarnings: SecurityWarning[];
  /** whether the in-process env can start live runs at all (workers read their own environment) */
  notes: string[];
}
export interface SettingsPatch { providerMode?: ProviderMode; workspaceName?: string; policy?: { requireApproval?: Record<string, boolean>; approvalTtlMinutes?: number } }

/* ------------------------------------------------------------------ demo / templates / notifications / tools */
export interface DemoScenarioDto {
  key: string; title: string; description: string; workflowKey: string; workflowId: string | null; seeded: boolean; tags: string[];
  inputs: Record<string, string>; budgetLimitMicro: number | null; simulation: { scenario?: string; failTransientTimes?: number; latencyMs?: number } | null; expectedOutcome: string[];
  latestRun: { id: string; status: RunStatus; createdAt: string; costMicro: number } | null;
}
export interface DemoResetResponse { ok: true; cancelledRuns: number; summary: { runsDeleted: number; runGeneratedTasksDeleted: number; runMemoryEntriesDeleted: number; ledgerRowsDeleted: number; jobsDeleted: number; restored: Record<string, number> }; label: string }
export interface TemplateDto extends TemplateSummary { installed: boolean }
export interface TemplateInstallResponse { templateKey: string; created: boolean; agents: Array<{ key: string; id: string; name: string; created: boolean }>; workflows: Array<{ key: string; id: string; versionId: string; name: string; created: boolean }> }
export interface NotificationDto { id: string; level: string; title: string; body: string; link: string | null; read: boolean; createdAt: string }
export interface NotificationsResponse extends Page<NotificationDto> { unread: number }
export interface ToolDto { name: string; description: string; permission: string; risk: RiskLevel; riskCategory: RiskCategory; sideEffect: string; costMicro: number; timeoutMs: number; requiresApprovalByDefault: boolean; inputJsonSchema: unknown }
