import { TASK_STATUSES, type TaskStatus } from '@nexora/contracts';
import type { Tone } from '@/lib/status';

export const COLUMN_ORDER: readonly TaskStatus[] = TASK_STATUSES;
export const PRIORITY_TONE: Record<string, Tone> = { low: 'muted', medium: 'info', high: 'warn', critical: 'danger' };
export const PRIORITY_RANK: Record<string, number> = { low: 0, medium: 1, high: 2, critical: 3 };
export const PRIORITIES = ['low', 'medium', 'high', 'critical'] as const;

/** Mirrors the routing engine weights (packages/agents routing.ts ROUTING_WEIGHTS), used only to label the explanation. */
export const ROUTING_WEIGHTS = { capability: 0.4, keyword: 0.2, workload: 0.15, budget: 0.1, permissions: 0.15 } as const;

/** Statuses where an active run may own the task: the server refuses direct moves (TASK_RUN_ACTIVE), so we never move optimistically. */
export const RUN_OWNED: ReadonlySet<TaskStatus> = new Set(['running', 'awaiting_approval', 'budget_blocked', 'queued', 'waiting_dependency']);
