import { z } from 'zod';

/** Lifecycle of a Task. Legal transitions are enforced server-side by `canTransitionTask`. */
export const TASK_STATUSES = [
  'draft', 'queued', 'running', 'waiting_dependency', 'awaiting_approval',
  'budget_blocked', 'completed', 'failed', 'cancelled',
] as const;
export const TaskStatus = z.enum(TASK_STATUSES);
export type TaskStatus = z.infer<typeof TaskStatus>;

export const TASK_TRANSITIONS: Record<TaskStatus, readonly TaskStatus[]> = {
  draft: ['queued', 'waiting_dependency', 'cancelled'],
  queued: ['running', 'waiting_dependency', 'budget_blocked', 'cancelled', 'draft'],
  running: ['completed', 'failed', 'awaiting_approval', 'budget_blocked', 'cancelled', 'queued'],
  waiting_dependency: ['queued', 'cancelled', 'failed'],
  awaiting_approval: ['running', 'queued', 'failed', 'cancelled'],
  budget_blocked: ['queued', 'cancelled', 'failed'],
  completed: [],
  failed: ['queued', 'draft'], // retry / re-open
  cancelled: ['draft'],
};
export function canTransitionTask(from: TaskStatus, to: TaskStatus): boolean {
  return TASK_TRANSITIONS[from].includes(to);
}

export const RUN_STATUSES = [
  'created', 'running', 'paused_approval', 'paused_budget', 'completed', 'failed', 'cancelled',
] as const;
export const RunStatus = z.enum(RUN_STATUSES);
export type RunStatus = z.infer<typeof RunStatus>;
export const RUN_TERMINAL: readonly RunStatus[] = ['completed', 'failed', 'cancelled'];
export const RUN_TRANSITIONS: Record<RunStatus, readonly RunStatus[]> = {
  created: ['running', 'cancelled', 'failed'],
  running: ['paused_approval', 'paused_budget', 'completed', 'failed', 'cancelled'],
  paused_approval: ['running', 'cancelled', 'failed'],
  paused_budget: ['running', 'cancelled', 'failed'],
  completed: [], failed: ['running'], // controlled recovery of a failed run (RUN_RESUMED {recovered:true})
  cancelled: [],
};
export const canTransitionRun = (f: RunStatus, t: RunStatus) => RUN_TRANSITIONS[f].includes(t);

export const STEP_STATUSES = [
  'pending', 'ready', 'running', 'awaiting_approval', 'budget_blocked',
  'completed', 'failed', 'skipped', 'cancelled',
] as const;
export const StepStatus = z.enum(STEP_STATUSES);
export type StepStatus = z.infer<typeof StepStatus>;
export const STEP_TRANSITIONS: Record<StepStatus, readonly StepStatus[]> = {
  pending: ['ready', 'skipped', 'cancelled'],
  ready: ['running', 'cancelled', 'skipped'],
  running: ['completed', 'failed', 'awaiting_approval', 'budget_blocked', 'ready', 'cancelled'],
  awaiting_approval: ['running', 'ready', 'failed', 'cancelled'],
  budget_blocked: ['ready', 'failed', 'cancelled'],
  completed: [], failed: ['ready'], skipped: [], cancelled: [],
};
export const canTransitionStep = (f: StepStatus, t: StepStatus) => STEP_TRANSITIONS[f].includes(t);

export const AGENT_STATUSES = ['active', 'disabled', 'archived'] as const;
export const AgentStatus = z.enum(AGENT_STATUSES);
export type AgentStatus = z.infer<typeof AgentStatus>;

export const PRIORITIES = ['low', 'medium', 'high', 'critical'] as const;
export const Priority = z.enum(PRIORITIES);
export type Priority = z.infer<typeof Priority>;

export const APPROVAL_STATUSES = ['pending', 'approved', 'rejected', 'changes_requested', 'cancelled', 'expired'] as const;
export const ApprovalStatus = z.enum(APPROVAL_STATUSES);
export type ApprovalStatus = z.infer<typeof ApprovalStatus>;

export const RISK_LEVELS = ['low', 'medium', 'high', 'critical'] as const;
export const RiskLevel = z.enum(RISK_LEVELS);
export type RiskLevel = z.infer<typeof RiskLevel>;

export const RISK_CATEGORIES = [
  'external_communication', 'publication', 'destructive_change', 'data_export',
  'budget_change', 'restricted_access', 'none',
] as const;
export const RiskCategory = z.enum(RISK_CATEGORIES);
export type RiskCategory = z.infer<typeof RiskCategory>;

export const PROVIDER_MODES = ['simulation', 'live'] as const;
export const ProviderMode = z.enum(PROVIDER_MODES);
export type ProviderMode = z.infer<typeof ProviderMode>;

export const BUDGET_SCOPES = ['workspace', 'agent', 'workflow', 'run'] as const;
export const BudgetScope = z.enum(BUDGET_SCOPES);
export type BudgetScope = z.infer<typeof BudgetScope>;

export const MEMORY_VISIBILITIES = ['workspace', 'agents', 'private', 'restricted'] as const;
export const MemoryVisibility = z.enum(MEMORY_VISIBILITIES);
export type MemoryVisibility = z.infer<typeof MemoryVisibility>;

export const JOB_KINDS = ['advance_run', 'execute_step', 'resume_after_approval', 'scheduler_fire'] as const;
export type JobKind = (typeof JOB_KINDS)[number];

export const MISSED_RUN_POLICIES = ['skip', 'run_once', 'catch_up'] as const;
export const MissedRunPolicy = z.enum(MISSED_RUN_POLICIES);
export type MissedRunPolicy = z.infer<typeof MissedRunPolicy>;
