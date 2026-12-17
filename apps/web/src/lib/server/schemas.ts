/**
 * Request schemas owned by the API layer. The shared ones live in @nexora/contracts (api.ts); the *Patch variants here exist because
 * `X.partial()` on a schema with `.default()` fields re-applies the defaults to omitted keys (zod 4), which would silently reset
 * fields on PATCH. These never apply defaults.
 */
import { z } from 'zod';
import { MemoryVisibility, MissedRunPolicy, Priority, TaskStatus, ProviderMode, TaskInputSchema } from '@nexora/contracts';

export const SubtaskSchema = z.object({
  title: z.string().min(1).max(160), objective: z.string().min(1).max(4000).optional(), priority: Priority.optional(),
  assignedAgentId: z.string().uuid().nullable().optional(), requiredCapabilities: z.array(z.string()).max(20).optional(),
});
export const TaskCreateSchema = TaskInputSchema.extend({ subtasks: z.array(SubtaskSchema).max(20).default([]) });
export type TaskCreate = z.infer<typeof TaskCreateSchema>;

export const TaskPatchBodySchema = z.object({
  title: z.string().min(1).max(160), objective: z.string().min(1).max(4000), priority: Priority,
  deadline: z.string().datetime().nullable(), assignedAgentId: z.string().uuid().nullable(),
  routing: z.enum(['manual', 'auto']), requiredCapabilities: z.array(z.string()).max(20),
  expectedDeliverables: z.array(z.string().max(200)).max(10), parentTaskId: z.string().uuid().nullable(),
  dependsOn: z.array(z.string().uuid()).max(20), status: TaskStatus,
}).partial().strict();
export type TaskPatchBody = z.infer<typeof TaskPatchBodySchema>;

export const SchedulePatchBodySchema = z.object({
  workflowId: z.string().uuid(), name: z.string().min(1).max(120), cron: z.string().min(5).max(100), timezone: z.string().min(1).max(64),
  enabled: z.boolean(), missedRunPolicy: MissedRunPolicy, inputs: z.record(z.string(), z.string()),
}).partial().strict();

export const MemoryCreateSchema = z.object({
  title: z.string().min(1).max(200), content: z.string().min(1).max(20000),
  tags: z.array(z.string().max(40)).max(20).default([]), visibility: MemoryVisibility.default('workspace'),
  allowedAgentIds: z.array(z.string().uuid()).max(50).default([]), source: z.string().max(300).optional(),
}).strict();

export const WorkflowCreateSchema = z.object({
  name: z.string().min(1).max(120), description: z.string().max(2000).default(''), graph: z.unknown(),
  budgetLimitMicro: z.number().int().min(0).nullable().optional(), note: z.string().max(300).optional(),
});
export const WorkflowUpdateSchema = z.object({
  name: z.string().min(1).max(120).optional(), description: z.string().max(2000).optional(), graph: z.unknown().optional(),
  budgetLimitMicro: z.number().int().min(0).nullable().optional(), note: z.string().max(300).optional(),
});

const SimulationOptions = z.object({ scenario: z.string().max(60).optional(), failTransientTimes: z.number().int().min(0).max(5).optional(), latencyMs: z.number().int().min(0).max(5000).optional() });
export const WorkflowRunBodySchema = z.object({
  versionId: z.string().uuid().optional(), inputs: z.record(z.string(), z.string()).default({}),
  budgetLimitMicro: z.number().int().min(0).optional(), simulation: SimulationOptions.optional(),
});
export const PreflightBodySchema = z.object({
  versionId: z.string().uuid().optional(), inputs: z.record(z.string(), z.string()).default({}), budgetLimitMicro: z.number().int().min(0).optional(),
});

export const SettingsPatchSchema = z.object({
  providerMode: ProviderMode.optional(),
  workspaceName: z.string().min(1).max(120).optional(),
  policy: z.object({
    requireApproval: z.record(z.string(), z.boolean()).optional(),
    approvalTtlMinutes: z.number().int().optional(),
  }).strict().optional(),
}).strict().refine((v) => Object.keys(v).length > 0, 'at least one setting is required');

export { SimulationOptions };
