# NEXORA OS — Architecture

> Orchestrate intelligence. Govern autonomy.

NEXORA OS is a control plane for a team of AI agents. The orchestration, persistence, budgets, approval gates, scheduling
and audit trail are real software backed by PostgreSQL; the LLM is a pluggable provider (deterministic **simulation** by default,
optional **OpenAI-compatible** live provider).

```
 Browser (Next.js UI: Mission Control · Studio · Replay …)            apps/web
   │  REST  /api/*  + SSE /api/events/stream                           │
   ▼                                                                   ▼
 Next.js route handlers ──► @nexora/orchestration ◄── apps/worker (queue consumer + scheduler)
        │                     │  runner · queue · preflight · replay
        │                     ├─► @nexora/budget-engine   (reserve/settle/release, ledger, incidents)
        │                     ├─► @nexora/policy-engine   (decisions, approvals, action hashes)
        │                     ├─► @nexora/agents          (tool registry, routing, metrics, templates, company data)
        │                     ├─► @nexora/memory          (shared knowledge, permissions, revisions)
        │                     ├─► @nexora/providers       (simulation | openai-compatible)
        │                     └─► @nexora/scheduling      (cron maths, atomic claims)
        ▼
 PostgreSQL  (single source of truth: tables + append-only execution_events + jobs queue)
```

## Why a database-backed worker
Runs outlive HTTP requests, may pause for days on a human approval, and must survive restarts without losing paid work.
All progress is a row: `workflow_runs` / `run_steps` (with `checkpoint`) / `jobs`. A worker claims a job with
`FOR UPDATE SKIP LOCKED` + a lease; if it dies, the lease expires and another worker resumes from the step checkpoint.
Duplicate prevention: `jobs.dedupe_key` partial-unique index, `tool_calls.idempotency_key`, `budget_reservations.idempotency_key`.

## Execution model
1. `startRun(workflowVersion, inputs)` snapshots the graph into `workflow_runs.graph_snapshot`, creates one `run_steps` row per node,
   creates a run budget, emits `RUN_CREATED`, enqueues `advance_run`.
2. `advance_run(runId)` (transaction, run row locked): computes ready nodes (all non-skipped parents completed; conditional nodes skip the
   non-taken branch; all-parents-skipped ⇒ skipped), marks them `ready`, honours concurrency limits (`parallel.maxConcurrency`, per-agent `maxConcurrency`),
   and enqueues one `execute_step` job each. When every step is terminal it completes the run.
3. `execute_step(stepId)`: agent steps run the **agent loop** (≤ `maxIterations`): build request → **budget reserve** → provider.generate →
   settle/release → validate structured action → (tool call) **policy decision** → allow ⇒ execute tool (validated, authorised, timeout) /
   require_approval ⇒ create approval, step `awaiting_approval`, run `paused_approval`, job completes (nothing is waiting in memory) / deny ⇒ feed back error.
   After each iteration the checkpoint is persisted. Finished step ⇒ handoffs to children, `advance_run` enqueued.
4. Human decision → `approval_requests` row updated by guarded transaction → on approve the exact proposed tool executes once (consumed_at set), step resumes;
   on reject the tool never runs and the step fails/continues per policy; run is cancelled on `cancel_run`.
5. Budget exhaustion ⇒ step `budget_blocked`, run `paused_budget`, `BUDGET_BLOCKED` event + `budget_incidents` row; provider is **not** called.
6. Failures: `ProviderError.retryable` ⇒ `RETRY_SCHEDULED` with exponential backoff (bounded attempts); else `STEP_FAILED`.

## Events → every visual
`execution_events` is append-only (UPDATE blocked by trigger). `@nexora/orchestration` exports `reduceEvents(events)` — a pure reducer producing
`ReplayState` (run status, per-step status, per-agent visual state, budget numbers, handoffs in flight, approvals). The live UI folds SSE events
through the same reducer the Replay screen uses, so 3D constellation, workflow graph, timeline and replay can never disagree. Replay never calls
tools/providers: it only re-folds stored events.

## Budget firewall
Scopes: workspace, agent, workflow, run (all integer µUSD). `reserve()` locks the applicable budget rows (ordered by id to avoid deadlocks),
checks `limit - reserved - settled >= amount` for **every** scope, increments `reserved`, inserts a reservation + ledger rows + `BUDGET_RESERVED`
in one transaction. DB CHECK `reserved + settled <= limit` is the backstop. `settle()` moves reserved→settled using provider-reported (or simulated) usage,
`release()` returns the unused part. Pricing: `model_pricing` (versioned). Live-mode estimates are heuristic and documented as such.

## Governance
`policy-engine.evaluate()` decides allow / deny / require_approval from: agent tool allowlist, tool risk metadata, workspace policy settings.
Approvals bind to `action_hash = sha256(canonicalJson({kind,runId,stepId,tool,params}))`. DB triggers make the proposed operation immutable and
decisions one-way; `consumed_at` prevents replay. A trigger refuses to mark a gated tool call completed without a matching approved approval.

## Security model (local/demo)
Single workspace, operator access by shared token (`NEXORA_ACCESS_TOKEN`) → HttpOnly session cookie + CSRF double-submit on mutations. Not multi-tenant.
See docs/SECURITY.md for limitations.

## Module interfaces (authoritative signatures)
All functions take a `DbOrTx` first (`@nexora/database`) unless noted and are `async`. Money in µUSD ints.

### @nexora/budget-engine
```ts
getPriceTable(db, provider, model): Promise<PriceTable & { version: number; simulated: boolean }>
ensureBudget(db, { workspaceId, scope, scopeId, name, limitMicro, warnPercent? }): Promise<Budget>      // idempotent upsert on (ws,scope,scopeId)
reserve(db, input: ReserveInput): Promise<ReserveResult>
  // ReserveInput = { workspaceId, runId, stepId, agentId, workflowId?, purpose, estInputTokens, maxOutputTokens, price: PriceTable, extraMicro?, idempotencyKey, simulated, taskId? }
  // ReserveResult = { ok: true, reservationId, amountMicro, budgetIds } | { ok: false, reason: 'insufficient_budget', blocked: { budgetId, scope, name, remainingMicro }, requestedMicro, incidentId }
settle(db, reservationId, { inputTokens, outputTokens, providerReported, price, extraMicro? }): Promise<{ settledMicro, releasedMicro }>  // idempotent
release(db, reservationId, memo?): Promise<void>                                                       // idempotent
summarize(db, workspaceId): Promise<BudgetSummary>              // per budget: limit/reserved/settled/remaining; per agent; incidents; est-vs-actual
requestIncrease(db, { workspaceId, budgetId, newLimitMicro, reason, requestedBy }): Promise<ApprovalRequest>   // creates kind='budget_increase' approval
applyApprovedIncrease(db, approvalId): Promise<Budget>          // only after approval approved; consumes it
listLedger(db, workspaceId, filters & cursor): Promise<Page<LedgerEntry>>
```
### @nexora/policy-engine
```ts
computeActionHash({ kind, runId, stepId, tool, params }): string                         // sha256 hex of canonicalJson
evaluate(db, { workspaceId, agent: {id,status,allowedTools:Set<string>}, tool: ToolDefinition, input, runId?, stepId? }): Promise<PolicyDecision>
createApproval(db, input): Promise<ApprovalRequest>      // appends APPROVAL_REQUESTED; unique-pending per (run,step,hash)
decideApproval(db, { approvalId, decision, actionHash, decidedBy, comment? }): Promise<{ approval, outcome }>  // guarded: hash must match, must be pending & unexpired; appends APPROVAL_*
consumeApproval(db, approvalId, expectedHash): Promise<boolean>                          // sets consumed_at once; false if already consumed / wrong state
expirePending(db, now): Promise<number>
getPolicy(db, workspaceId): Promise<WorkspacePolicy>; updatePolicy(...)
```
### @nexora/agents
```ts
TOOL_REGISTRY: Map<string, ToolDefinition>;  getTool(name); listToolSpecs(allowed: string[]): ToolSpec[]
executeTool(db, { tool, input, ctx: ToolContext }): Promise<{ ok: true, output } | { ok: false, error }>   // validates input+output schemas, timeout, never throws
syncToolDefinitions(db): Promise<void>                       // upsert tool_definitions rows
routeTask(db, { workspaceId, objective, requiredCapabilities, requiredTools?, excludeAgentIds? }): Promise<RoutingDecision>   // deterministic scoring, explainable
agentService: createAgent/updateAgent/cloneAgent/setStatus/getAgentWithMetrics/listAgentsWithMetrics   // metrics derived from run_steps/tool_calls/ledger only
COMPANY (Asteriq fictional dataset: competitors, pricing, customer feedback, financials, documents)
TEAM_TEMPLATES (sales intelligence, customer support, content production) + installTemplate(db, ws, key)
```
### @nexora/memory
```ts
writeMemory(db, ctx, input): Promise<{ entry, duplicateOf?: string }>; updateMemory; deleteMemory(soft)
searchMemory(db, ctx, { query?, tags?, visibility?, authorAgentId?, limit, cursor? }): Promise<Page<MemoryHit>>   // honours visibility for ctx.agentId
getMemory(db, ctx, id); listRevisions(db, id); knowledgeGraph(db, workspaceId): Promise<{ nodes, edges }>
// ctx = { workspaceId, agentId?: string, runId?, stepId?, taskId?, actorLabel } ; agent reads/writes append MEMORY_READ / MEMORY_WRITTEN events.
```
### @nexora/providers
```ts
createProvider(kind: 'simulation' | 'openai', cfg?): LLMProvider;   SimulationProvider; OpenAICompatibleProvider;  SIM_PRICING / DEFAULT_PRICING seeds
```
### @nexora/scheduling
```ts
nextOccurrence(cron, tz, after: Date): Date;  validateCron(cron, tz); describeCron(cron)
planFires(schedule, now): { fires: Date[]; missed: Date[]; nextRunAt: Date }              // applies missedRunPolicy
claimDueSchedules(db, now, limit): Promise<ClaimedSchedule[]>                             // atomic: UPDATE … WHERE next_run_at = seen
```
### @nexora/orchestration
```ts
// queue
enqueue(db, { kind, payload, runId?, dedupeKey?, runAt? }): Promise<Job | null>  // null when deduped
claimJobs(db, { workerId, limit, leaseMs }): Promise<Job[]>; completeJob; failJob(retry/backoff); recoverExpiredLeases
// engine
createWorkflow/updateWorkflow(versioned)/duplicateWorkflow/importWorkflow/exportWorkflow/listWorkflows
preflight(db, { workspaceId, workflowId|graph, inputs }): Promise<PreflightReport>
startRun(db, { workspaceId, workflowId, versionId?, inputs, trigger, scheduleId?, simulation?, budgetLimitMicro? }): Promise<WorkflowRun>   // refuses if preflight has blocking errors
cancelRun(db, runId, reason); handleApprovalDecision(db, approvalId)  // enqueues resume
processJob(ctx: EngineContext, job): Promise<void>     // dispatches advance_run / execute_step / resume_after_approval / scheduler_fire
runWorkerLoop({ db, provider, workerId, concurrency, pollMs, signal })
// replay
reduceEvents(events): ReplayState;  frameAt(events, index): ReplayState
// generator
generateWorkflowDraft(db, { workspaceId, objective }): { graph, rationale }   // deterministic templates; validated; never auto-runs
```

## Data model
See `packages/database/src/schema.ts` (source of truth) and migrations. Invariants enforced in SQL: budget cap CHECK, append-only ledger/events,
immutable approvals + one-way decisions + replay guard, gated-tool-call guard, dependency-cycle trigger, task state machine trigger.

## Decisions & deviations (honest)
- **Queue**: custom PostgreSQL queue (`jobs`, SKIP LOCKED, leases) instead of pg-boss — fewer moving parts, fully testable, same guarantees needed here.
- **ORM**: Drizzle (schema + generated migrations) plus one hand-written invariants migration.
- **Local Postgres**: Docker is not required. `npm run db:dev` boots a real PostgreSQL via the `embedded-postgres` binaries; `docker-compose.yml` provides the conventional path.
- **Auth**: single-workspace demo access model (see SECURITY.md); not multi-tenant.
