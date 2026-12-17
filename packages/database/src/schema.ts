import { sql } from 'drizzle-orm';
import {
  pgTable, uuid, text, integer, bigint, boolean, timestamp, jsonb, index, uniqueIndex, primaryKey, check,
} from 'drizzle-orm/pg-core';

const id = () => uuid('id').primaryKey().default(sql`gen_random_uuid()`);
const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const created = () => ts('created_at').notNull().defaultNow();
const updated = () => ts('updated_at').notNull().defaultNow();
/** money / counters: integer µUSD or token counts. mode 'number' is safe < 2^53 (see contracts/money.ts). */
const int8 = (name: string) => bigint(name, { mode: 'number' });

export const workspaces = pgTable('workspaces', {
  id: id(), slug: text('slug').notNull().unique(), name: text('name').notNull(),
  providerMode: text('provider_mode').notNull().default('simulation'),
  settings: jsonb('settings').$type<Record<string, unknown>>().notNull().default({}),
  createdAt: created(),
});

export const operators = pgTable('operators', {
  id: id(), workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id), name: text('name').notNull(),
  email: text('email').notNull(), role: text('role').notNull().default('operator'), createdAt: created(),
}, (t) => [uniqueIndex('operators_ws_email').on(t.workspaceId, t.email)]);

export const agents = pgTable('agents', {
  id: id(), workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id),
  name: text('name').notNull(), role: text('role').notNull(), description: text('description').notNull().default(''),
  systemInstructions: text('system_instructions').notNull(),
  provider: text('provider').notNull().default('simulation'), model: text('model').notNull().default('sim-1'),
  permissionPolicies: jsonb('permission_policies').$type<Record<string, unknown>>().notNull().default({}),
  maxOutputTokens: integer('max_output_tokens').notNull().default(1024),
  maxIterations: integer('max_iterations').notNull().default(6),
  maxConcurrency: integer('max_concurrency').notNull().default(2),
  status: text('status').notNull().default('active'),
  isManager: boolean('is_manager').notNull().default(false),
  accent: text('accent').notNull().default('#5EEAD4'), shape: text('shape').notNull().default('octahedron'),
  createdAt: created(), updatedAt: updated(),
}, (t) => [
  uniqueIndex('agents_ws_name_active').on(t.workspaceId, t.name).where(sql`status <> 'archived'`),
  check('agents_status_chk', sql`${t.status} in ('active','disabled','archived')`),
  index('agents_ws_status').on(t.workspaceId, t.status),
]);

export const agentCapabilities = pgTable('agent_capabilities', {
  agentId: uuid('agent_id').notNull().references(() => agents.id, { onDelete: 'cascade' }), tag: text('tag').notNull(),
}, (t) => [primaryKey({ columns: [t.agentId, t.tag] }), index('agent_cap_tag').on(t.tag)]);

export const toolDefinitions = pgTable('tool_definitions', {
  name: text('name').primaryKey(), description: text('description').notNull(), permission: text('permission').notNull(),
  risk: text('risk').notNull(), riskCategory: text('risk_category').notNull(), sideEffect: text('side_effect').notNull(),
  timeoutMs: integer('timeout_ms').notNull(), costMicro: int8('cost_micro').notNull().default(0),
  requiresApprovalByDefault: boolean('requires_approval_by_default').notNull().default(false),
  inputJsonSchema: jsonb('input_json_schema').$type<Record<string, unknown>>().notNull().default({}),
});

export const agentToolPermissions = pgTable('agent_tool_permissions', {
  agentId: uuid('agent_id').notNull().references(() => agents.id, { onDelete: 'cascade' }),
  toolName: text('tool_name').notNull().references(() => toolDefinitions.name),
}, (t) => [primaryKey({ columns: [t.agentId, t.toolName] })]);

/* ---------- pricing ---------- */
export const modelPricing = pgTable('model_pricing', {
  id: id(), provider: text('provider').notNull(), model: text('model').notNull(), version: integer('version').notNull().default(1),
  inputPerMTokMicro: int8('input_per_mtok_micro').notNull(), outputPerMTokMicro: int8('output_per_mtok_micro').notNull(),
  effectiveFrom: ts('effective_from').notNull().defaultNow(), simulated: boolean('simulated').notNull().default(false),
  notes: text('notes').notNull().default(''),
}, (t) => [uniqueIndex('pricing_pmv').on(t.provider, t.model, t.version)]);

/* ---------- workflows ---------- */
export const workflows = pgTable('workflows', {
  id: id(), workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id),
  name: text('name').notNull(), description: text('description').notNull().default(''),
  currentVersion: integer('current_version').notNull().default(1), archived: boolean('archived').notNull().default(false),
  budgetLimitMicro: int8('budget_limit_micro'), scenarioKey: text('scenario_key'),
  createdAt: created(), updatedAt: updated(),
}, (t) => [index('workflows_ws').on(t.workspaceId)]);

export const workflowVersions = pgTable('workflow_versions', {
  id: id(), workflowId: uuid('workflow_id').notNull().references(() => workflows.id, { onDelete: 'cascade' }),
  version: integer('version').notNull(), graph: jsonb('graph').$type<unknown>().notNull(), note: text('note').notNull().default(''), createdAt: created(),
}, (t) => [uniqueIndex('wfv_unique').on(t.workflowId, t.version)]);

/* ---------- runs ---------- */
export const workflowRuns = pgTable('workflow_runs', {
  id: id(), workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id),
  workflowId: uuid('workflow_id').references(() => workflows.id), versionId: uuid('version_id').references(() => workflowVersions.id),
  name: text('name').notNull(), status: text('status').notNull().default('created'),
  inputs: jsonb('inputs').$type<Record<string, string>>().notNull().default({}),
  graphSnapshot: jsonb('graph_snapshot').$type<unknown>().notNull(),
  simulated: boolean('simulated').notNull().default(true), providerName: text('provider_name').notNull().default('simulation'),
  simulationOptions: jsonb('simulation_options').$type<Record<string, unknown>>().notNull().default({}),
  trigger: text('trigger').notNull().default('manual'), scheduleId: uuid('schedule_id'),
  /** per-run monotonically increasing event sequence; incremented inside the event-append transaction */
  eventSeq: integer('event_seq').notNull().default(0),
  pauseReason: text('pause_reason'), error: text('error'), output: jsonb('output').$type<unknown>(),
  startedAt: ts('started_at'), finishedAt: ts('finished_at'), createdAt: created(), updatedAt: updated(),
}, (t) => [
  index('runs_ws_created').on(t.workspaceId, t.createdAt), index('runs_status').on(t.status),
  check('runs_status_chk', sql`${t.status} in ('created','running','paused_approval','paused_budget','completed','failed','cancelled')`),
]);

export const tasks = pgTable('tasks', {
  id: id(), workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id),
  title: text('title').notNull(), objective: text('objective').notNull(), status: text('status').notNull().default('draft'),
  priority: text('priority').notNull().default('medium'), deadline: ts('deadline'),
  assignedAgentId: uuid('assigned_agent_id').references(() => agents.id), routing: text('routing').notNull().default('manual'),
  routingDecision: jsonb('routing_decision').$type<unknown>(),
  requiredCapabilities: jsonb('required_capabilities').$type<string[]>().notNull().default([]),
  expectedDeliverables: jsonb('expected_deliverables').$type<string[]>().notNull().default([]),
  parentTaskId: uuid('parent_task_id'), runId: uuid('run_id').references(() => workflowRuns.id), stepKey: text('step_key'),
  attempts: integer('attempts').notNull().default(0), failureReason: text('failure_reason'),
  seedKey: text('seed_key'),
  createdAt: created(), updatedAt: updated(), completedAt: ts('completed_at'),
}, (t) => [
  index('tasks_ws_status').on(t.workspaceId, t.status), index('tasks_agent').on(t.assignedAgentId), index('tasks_run').on(t.runId),
  check('tasks_status_chk', sql`${t.status} in ('draft','queued','running','waiting_dependency','awaiting_approval','budget_blocked','completed','failed','cancelled')`),
  check('tasks_priority_chk', sql`${t.priority} in ('low','medium','high','critical')`),
]);

export const taskDependencies = pgTable('task_dependencies', {
  taskId: uuid('task_id').notNull().references(() => tasks.id, { onDelete: 'cascade' }),
  dependsOnTaskId: uuid('depends_on_task_id').notNull().references(() => tasks.id, { onDelete: 'cascade' }),
}, (t) => [primaryKey({ columns: [t.taskId, t.dependsOnTaskId] }), check('task_dep_no_self', sql`${t.taskId} <> ${t.dependsOnTaskId}`)]);

export const runSteps = pgTable('run_steps', {
  id: id(), runId: uuid('run_id').notNull().references(() => workflowRuns.id, { onDelete: 'cascade' }),
  nodeId: text('node_id').notNull(), nodeType: text('node_type').notNull(), label: text('label').notNull().default(''),
  agentId: uuid('agent_id').references(() => agents.id), taskId: uuid('task_id').references(() => tasks.id),
  status: text('status').notNull().default('pending'),
  attempt: integer('attempt').notNull().default(0), iteration: integer('iteration').notNull().default(0),
  /** checkpoint: conversation + tool results so a restarted worker resumes instead of redoing paid calls */
  checkpoint: jsonb('checkpoint').$type<Record<string, unknown>>().notNull().default({}),
  input: jsonb('input').$type<unknown>(), output: jsonb('output').$type<unknown>(), error: text('error'),
  routingDecision: jsonb('routing_decision').$type<unknown>(),
  inputTokens: int8('input_tokens').notNull().default(0), outputTokens: int8('output_tokens').notNull().default(0), costMicro: int8('cost_micro').notNull().default(0),
  nextAttemptAt: ts('next_attempt_at'), startedAt: ts('started_at'), finishedAt: ts('finished_at'),
  createdAt: created(), updatedAt: updated(),
}, (t) => [
  uniqueIndex('steps_run_node').on(t.runId, t.nodeId), index('steps_status').on(t.status), index('steps_agent').on(t.agentId),
  check('steps_status_chk', sql`${t.status} in ('pending','ready','running','awaiting_approval','budget_blocked','completed','failed','skipped','cancelled')`),
]);

export const handoffs = pgTable('handoffs', {
  id: id(), runId: uuid('run_id').notNull().references(() => workflowRuns.id, { onDelete: 'cascade' }),
  fromStepId: uuid('from_step_id').notNull().references(() => runSteps.id), toStepId: uuid('to_step_id').notNull().references(() => runSteps.id),
  fromAgentId: uuid('from_agent_id').references(() => agents.id), toAgentId: uuid('to_agent_id').references(() => agents.id),
  payload: jsonb('payload').$type<unknown>().notNull(), status: text('status').notNull().default('created'),
  createdAt: created(), acceptedAt: ts('accepted_at'),
}, (t) => [uniqueIndex('handoff_pair').on(t.fromStepId, t.toStepId), index('handoff_run').on(t.runId)]);

/* ---------- append-only event log (source of truth) ---------- */
export const executionEvents = pgTable('execution_events', {
  id: id(),
  globalSeq: bigint('global_seq', { mode: 'number' }).notNull().generatedAlwaysAsIdentity(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id),
  runId: uuid('run_id').references(() => workflowRuns.id, { onDelete: 'cascade' }), seq: integer('seq').notNull(),
  type: text('type').notNull(), agentId: uuid('agent_id'), taskId: uuid('task_id'), stepId: uuid('step_id'),
  simulated: boolean('simulated').notNull().default(true),
  ts: ts('ts').notNull().defaultNow(), payload: jsonb('payload').$type<Record<string, unknown>>().notNull().default({}),
}, (t) => [
  uniqueIndex('events_global_seq').on(t.globalSeq),
  uniqueIndex('events_run_seq').on(t.runId, t.seq).where(sql`run_id is not null`),
  index('events_ws_ts').on(t.workspaceId, t.ts), index('events_type').on(t.type), index('events_agent').on(t.agentId),
]);

export const toolCalls = pgTable('tool_calls', {
  id: id(), runId: uuid('run_id').references(() => workflowRuns.id, { onDelete: 'cascade' }), stepId: uuid('step_id').references(() => runSteps.id),
  agentId: uuid('agent_id').notNull().references(() => agents.id), toolName: text('tool_name').notNull(),
  input: jsonb('input').$type<unknown>().notNull(), output: jsonb('output').$type<unknown>(), status: text('status').notNull().default('requested'),
  decision: text('decision'), decisionReasons: jsonb('decision_reasons').$type<string[]>().notNull().default([]),
  approvalId: uuid('approval_id'), actionHash: text('action_hash').notNull(),
  /** unique per (step, iteration, tool, actionHash): makes tool execution idempotent across retries/restarts */
  idempotencyKey: text('idempotency_key').notNull().unique(),
  costMicro: int8('cost_micro').notNull().default(0), durationMs: integer('duration_ms'), error: text('error'),
  createdAt: created(), completedAt: ts('completed_at'),
}, (t) => [index('toolcalls_run').on(t.runId), index('toolcalls_agent').on(t.agentId)]);

/* ---------- budgets (money = integer µUSD) ---------- */
export const budgets = pgTable('budgets', {
  id: id(), workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id),
  scope: text('scope').notNull(), scopeId: uuid('scope_id'), name: text('name').notNull(),
  limitMicro: int8('limit_micro').notNull(), reservedMicro: int8('reserved_micro').notNull().default(0), settledMicro: int8('settled_micro').notNull().default(0),
  warnPercent: integer('warn_percent').notNull().default(80), warned: boolean('warned').notNull().default(false),
  version: integer('version').notNull().default(1), createdAt: created(), updatedAt: updated(),
}, (t) => [
  uniqueIndex('budgets_scope').on(t.workspaceId, t.scope, t.scopeId),
  // THE invariant: reserved + settled may never exceed the cap — enforced by the database itself.
  check('budgets_nonneg', sql`${t.reservedMicro} >= 0 and ${t.settledMicro} >= 0 and ${t.limitMicro} >= 0`),
  check('budgets_cap', sql`${t.reservedMicro} + ${t.settledMicro} <= ${t.limitMicro}`),
  check('budgets_scope_chk', sql`${t.scope} in ('workspace','agent','workflow','run')`),
]);

export const budgetReservations = pgTable('budget_reservations', {
  id: id(), runId: uuid('run_id').references(() => workflowRuns.id, { onDelete: 'cascade' }), stepId: uuid('step_id'), agentId: uuid('agent_id'),
  purpose: text('purpose').notNull(), amountMicro: int8('amount_micro').notNull(), settledMicro: int8('settled_micro'),
  status: text('status').notNull().default('active'),
  /** the budgets this reservation was applied to (agent/run/workflow/workspace) */
  budgetIds: jsonb('budget_ids').$type<string[]>().notNull(),
  idempotencyKey: text('idempotency_key').notNull().unique(),
  estInputTokens: int8('est_input_tokens').notNull().default(0), maxOutputTokens: int8('max_output_tokens').notNull().default(0),
  createdAt: created(), closedAt: ts('closed_at'),
}, (t) => [
  check('reservation_status_chk', sql`${t.status} in ('active','settled','released')`),
  check('reservation_amt', sql`${t.amountMicro} >= 0`),
  index('reservation_run').on(t.runId), index('reservation_status').on(t.status),
]);

export const budgetLedgerEntries = pgTable('budget_ledger_entries', {
  id: id(), workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id),
  budgetId: uuid('budget_id').notNull().references(() => budgets.id), reservationId: uuid('reservation_id').references(() => budgetReservations.id),
  runId: uuid('run_id'), stepId: uuid('step_id'), agentId: uuid('agent_id'),
  kind: text('kind').notNull(), // reserve | settle | release | limit_change | adjustment
  deltaReservedMicro: int8('delta_reserved_micro').notNull().default(0), deltaSettledMicro: int8('delta_settled_micro').notNull().default(0), deltaLimitMicro: int8('delta_limit_micro').notNull().default(0),
  inputTokens: int8('input_tokens').notNull().default(0), outputTokens: int8('output_tokens').notNull().default(0),
  estimatedMicro: int8('estimated_micro'), simulated: boolean('simulated').notNull().default(true), providerReported: boolean('provider_reported').notNull().default(false),
  memo: text('memo').notNull().default(''), createdAt: created(),
}, (t) => [index('ledger_budget').on(t.budgetId, t.createdAt), index('ledger_run').on(t.runId), index('ledger_agent').on(t.agentId)]);

export const budgetIncidents = pgTable('budget_incidents', {
  id: id(), workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id),
  budgetId: uuid('budget_id').references(() => budgets.id), runId: uuid('run_id'), stepId: uuid('step_id'), agentId: uuid('agent_id'),
  kind: text('kind').notNull(), // warning | breach
  requestedMicro: int8('requested_micro'), remainingMicro: int8('remaining_micro'), message: text('message').notNull(),
  acknowledged: boolean('acknowledged').notNull().default(false), createdAt: created(),
}, (t) => [index('incidents_ws').on(t.workspaceId, t.createdAt)]);

/* ---------- approvals ---------- */
export const approvalRequests = pgTable('approval_requests', {
  id: id(), workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id),
  kind: text('kind').notNull().default('tool_call'), // tool_call | budget_increase
  runId: uuid('run_id').references(() => workflowRuns.id, { onDelete: 'cascade' }), stepId: uuid('step_id'), taskId: uuid('task_id'),
  requestingAgentId: uuid('requesting_agent_id').references(() => agents.id),
  title: text('title').notNull(), proposedTool: text('proposed_tool').notNull(), proposedParams: jsonb('proposed_params').$type<Record<string, unknown>>().notNull(),
  /** sha256 over canonicalJson({kind, runId, stepId, tool, params}); the ONLY operation this approval can authorise */
  actionHash: text('action_hash').notNull(),
  context: jsonb('context').$type<Record<string, unknown>>().notNull().default({}),
  riskLevel: text('risk_level').notNull(), riskCategory: text('risk_category').notNull(),
  estimatedCostMicro: int8('estimated_cost_micro').notNull().default(0), affectedResources: jsonb('affected_resources').$type<string[]>().notNull().default([]),
  status: text('status').notNull().default('pending'),
  decidedBy: text('decided_by'), decisionComment: text('decision_comment'), decidedAt: ts('decided_at'),
  /** set to now() once the approved action has executed; a second execution is impossible (replay protection) */
  consumedAt: ts('consumed_at'),
  expiresAt: ts('expires_at'), createdAt: created(),
}, (t) => [
  index('approvals_ws_status').on(t.workspaceId, t.status), index('approvals_run').on(t.runId),
  uniqueIndex('approvals_one_pending_per_action').on(t.runId, t.stepId, t.actionHash).where(sql`status = 'pending'`),
  check('approvals_status_chk', sql`${t.status} in ('pending','approved','rejected','changes_requested','cancelled','expired')`),
  check('approvals_decided_chk', sql`(${t.status} = 'pending') = (${t.decidedAt} is null)`),
]);

/* ---------- memory ---------- */
export const memoryEntries = pgTable('memory_entries', {
  id: id(), workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id),
  title: text('title').notNull(), content: text('content').notNull(), authorAgentId: uuid('author_agent_id').references(() => agents.id),
  authorLabel: text('author_label').notNull().default('operator'), source: text('source').notNull().default(''),
  taskId: uuid('task_id'), runId: uuid('run_id'), tags: jsonb('tags').$type<string[]>().notNull().default([]),
  visibility: text('visibility').notNull().default('workspace'),
  /** agent ids allowed when visibility = 'restricted' */
  allowedAgentIds: jsonb('allowed_agent_ids').$type<string[]>().notNull().default([]),
  contentHash: text('content_hash').notNull(), version: integer('version').notNull().default(1),
  deleted: boolean('deleted').notNull().default(false),
  // `search_tsv` (generated tsvector + GIN index) is added by the hand-written migration 0001_invariants.sql
  createdAt: created(), updatedAt: updated(),
}, (t) => [
  index('memory_ws').on(t.workspaceId), index('memory_hash').on(t.workspaceId, t.contentHash),
  check('memory_vis_chk', sql`${t.visibility} in ('workspace','agents','private','restricted')`),
]);

export const memoryRevisions = pgTable('memory_revisions', {
  id: id(), memoryId: uuid('memory_id').notNull().references(() => memoryEntries.id, { onDelete: 'cascade' }),
  version: integer('version').notNull(), title: text('title').notNull(), content: text('content').notNull(),
  editedByAgentId: uuid('edited_by_agent_id'), editedByLabel: text('edited_by_label').notNull(), runId: uuid('run_id'), createdAt: created(),
}, (t) => [uniqueIndex('memrev_unique').on(t.memoryId, t.version)]);

/* ---------- schedules / artifacts / jobs ---------- */
export const schedules = pgTable('schedules', {
  id: id(), workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id), workflowId: uuid('workflow_id').notNull().references(() => workflows.id),
  name: text('name').notNull(), cron: text('cron').notNull(), timezone: text('timezone').notNull().default('UTC'),
  enabled: boolean('enabled').notNull().default(true), missedRunPolicy: text('missed_run_policy').notNull().default('skip'),
  inputs: jsonb('inputs').$type<Record<string, string>>().notNull().default({}),
  nextRunAt: ts('next_run_at'), lastRunAt: ts('last_run_at'), lastRunId: uuid('last_run_id'), lastOutcome: text('last_outcome'),
  /** atomic claiming: a tick takes the row via UPDATE ... WHERE next_run_at = <seen value> */
  claimedUntil: ts('claimed_until'), createdAt: created(), updatedAt: updated(),
}, (t) => [index('schedules_due').on(t.enabled, t.nextRunAt)]);

export const outputArtifacts = pgTable('output_artifacts', {
  id: id(), workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id),
  runId: uuid('run_id').references(() => workflowRuns.id, { onDelete: 'cascade' }), stepId: uuid('step_id'), taskId: uuid('task_id'), agentId: uuid('agent_id'),
  kind: text('kind').notNull(), // report | draft_notification | outbox_email | published_report | export
  title: text('title').notNull(), mimeType: text('mime_type').notNull().default('text/markdown'), content: text('content').notNull(),
  metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}), simulated: boolean('simulated').notNull().default(true),
  createdAt: created(),
}, (t) => [index('artifacts_run').on(t.runId)]);

/** Durable PostgreSQL-backed queue. Claim with FOR UPDATE SKIP LOCKED; lease expiry recovers crashed workers. */
export const jobs = pgTable('jobs', {
  id: id(), kind: text('kind').notNull(), payload: jsonb('payload').$type<Record<string, unknown>>().notNull().default({}),
  runId: uuid('run_id'), dedupeKey: text('dedupe_key'),
  status: text('status').notNull().default('queued'), // queued | active | done | failed
  attempts: integer('attempts').notNull().default(0), maxAttempts: integer('max_attempts').notNull().default(5),
  runAt: ts('run_at').notNull().defaultNow(), lockedBy: text('locked_by'), lockedUntil: ts('locked_until'), lastError: text('last_error'),
  createdAt: created(), finishedAt: ts('finished_at'),
}, (t) => [
  uniqueIndex('jobs_dedupe').on(t.dedupeKey).where(sql`dedupe_key is not null and status in ('queued','active')`),
  index('jobs_claim').on(t.status, t.runAt),
  check('jobs_status_chk', sql`${t.status} in ('queued','active','done','failed')`),
]);

export const notifications = pgTable('notifications', {
  id: id(), workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id), level: text('level').notNull(),
  title: text('title').notNull(), body: text('body').notNull().default(''), link: text('link'), read: boolean('read').notNull().default(false), createdAt: created(),
});

export const rateLimitHits = pgTable('rate_limit_hits', {
  key: text('key').notNull(), windowStart: ts('window_start').notNull(), count: integer('count').notNull().default(0),
}, (t) => [primaryKey({ columns: [t.key, t.windowStart] })]);

export type Agent = typeof agents.$inferSelect; export type Task = typeof tasks.$inferSelect;
export type WorkflowRun = typeof workflowRuns.$inferSelect; export type RunStep = typeof runSteps.$inferSelect;
export type Budget = typeof budgets.$inferSelect; export type ApprovalRequest = typeof approvalRequests.$inferSelect;
export type MemoryEntry = typeof memoryEntries.$inferSelect; export type Schedule = typeof schedules.$inferSelect;
export type Workflow = typeof workflows.$inferSelect; export type Job = typeof jobs.$inferSelect;
export type DbExecutionEvent = typeof executionEvents.$inferSelect;
