import { z } from 'zod';

export const EVENT_TYPES = [
  'RUN_CREATED', 'RUN_STARTED', 'TASK_ASSIGNED', 'ROUTING_DECIDED', 'AGENT_STARTED',
  'MODEL_CALL_STARTED', 'MODEL_CALL_COMPLETED', 'TOOL_CALL_REQUESTED', 'TOOL_CALL_COMPLETED', 'TOOL_CALL_DENIED',
  'HANDOFF_CREATED', 'HANDOFF_ACCEPTED', 'MEMORY_READ', 'MEMORY_WRITTEN',
  'BUDGET_RESERVED', 'BUDGET_SETTLED', 'BUDGET_RELEASED', 'BUDGET_WARNING', 'BUDGET_BLOCKED', 'COST_RECORDED',
  'APPROVAL_REQUESTED', 'APPROVAL_GRANTED', 'APPROVAL_REJECTED', 'APPROVAL_CHANGES_REQUESTED', 'APPROVAL_EXPIRED',
  'RETRY_SCHEDULED', 'STEP_SKIPPED', 'STEP_COMPLETED', 'STEP_FAILED', 'ARTIFACT_CREATED',
  'RUN_PAUSED', 'RUN_RESUMED', 'RUN_COMPLETED', 'RUN_FAILED', 'RUN_CANCELLED',
  'SCHEDULE_FIRED', 'SCHEDULE_MISSED',
] as const;
export const EventType = z.enum(EVENT_TYPES);
export type EventType = z.infer<typeof EventType>;

/** The persisted, ordered record that the UI, graph, 3D scene, replay and audit views all consume. */
export const ExecutionEventSchema = z.object({
  id: z.string().uuid(),
  globalSeq: z.number().int(),          // monotonically increasing across the workspace (SSE cursor)
  workspaceId: z.string().uuid(),
  runId: z.string().uuid().nullable(),
  seq: z.number().int(),                // per-run, gap-free, starts at 1
  type: EventType,
  agentId: z.string().uuid().nullable(),
  taskId: z.string().uuid().nullable(),
  stepId: z.string().uuid().nullable(),
  ts: z.string(),                       // ISO-8601 UTC
  simulated: z.boolean(),
  payload: z.record(z.string(), z.unknown()),
});
export type ExecutionEvent = z.infer<typeof ExecutionEventSchema>;

export type NewExecutionEvent = Omit<ExecutionEvent, 'id' | 'globalSeq' | 'seq' | 'ts' | 'workspaceId' | 'simulated'> & {
  workspaceId?: string;
};

const SECRET_KEY = /(api[-_]?key|secret|token|password|passwd|pwd|private[-_]?key|cookie|authorization|credential|bearer)/i;
/** token COUNTS (inputTokens, maxOutputTokens…) are metrics, not secrets */
const TOKEN_COUNT_KEY = /^(input|output|total|max|est|maxOutput|estInput|prompt|completion)?_?tokens?(_?count)?$/i;
const SECRET_VALUE = /(sk-[A-Za-z0-9_-]{16,}|Bearer\s+[A-Za-z0-9._-]{16,}|postgres(ql)?:\/\/[^\s"']+|eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}|AKIA[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9]{30,})/g;

/** Strip secrets from anything headed for the event log, SSE stream or logs. Pure, depth/size-bounded. */
export function sanitizePayload<T>(value: T, depth = 0): T {
  if (depth > 8) return '[truncated]' as unknown as T;
  if (typeof value === 'string') {
    const s = value.replace(SECRET_VALUE, '[REDACTED]');
    return (s.length > 8000 ? s.slice(0, 8000) + '…[truncated]' : s) as unknown as T;
  }
  if (Array.isArray(value)) return value.slice(0, 200).map((v) => sanitizePayload(v, depth + 1)) as unknown as T;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SECRET_KEY.test(k) && !(TOKEN_COUNT_KEY.test(k) && typeof v === 'number') ? '[REDACTED]' : sanitizePayload(v, depth + 1);
    }
    return out as T;
  }
  return value;
}

/** Visual state of an agent derived purely from events (used by 3D scene, graph, replay). */
export type AgentVisualState = 'idle' | 'running' | 'handoff' | 'awaiting_approval' | 'budget_blocked' | 'completed' | 'failed';
