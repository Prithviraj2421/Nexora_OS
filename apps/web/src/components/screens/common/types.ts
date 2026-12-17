/** Loose row shapes for list screens; the API wiring step may tighten these against server DTOs. */
export interface AgentRow { id: string; name: string; role: string; status: string; model?: string; provider?: string; budgetLimitMicro?: number; maxConcurrency?: number; isManager?: boolean; capabilityTags?: string[]; accent?: string }
export interface TaskRow { id: string; title: string; status: string; priority: string; deadline?: string | null; assignedAgentId?: string | null; assignedAgentName?: string | null; updatedAt?: string }
export interface WorkflowRow { id: string; name: string; description?: string; currentVersion?: number; updatedAt?: string; archived?: boolean }
export interface RunRow { id: string; name: string; status: string; trigger?: string; simulated?: boolean; costMicro?: number; createdAt?: string; startedAt?: string | null; endedAt?: string | null }
export interface BudgetRow { id: string; name: string; scope: string; scopeId?: string | null; limitMicro: number; reservedMicro: number; settledMicro: number; warnPercent?: number }
export interface MemoryRow { id: string; title: string; tags?: string[]; visibility: string; version?: number; authorLabel?: string; updatedAt?: string }
export interface ScheduleRow { id: string; name: string; cron: string; timezone: string; enabled: boolean; missedRunPolicy?: string; nextRunAt?: string | null; lastRunAt?: string | null; workflowId?: string }
export interface EventRow { id: string; globalSeq: number; type: string; runId: string | null; ts: string; simulated: boolean; payload?: Record<string, unknown> }
