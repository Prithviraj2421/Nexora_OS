# Contracts (`@nexora/contracts`)

The contracts package is the single, **pure** (no I/O) vocabulary shared by the database, engines, API, worker and UI: zod schemas, enums and state machines, the event vocabulary, the workflow graph and its validator, provider and tool interfaces, money arithmetic and the replay reducer. Changing it means updating every consumer; `npm run typecheck` is the guard.

Source: `packages/contracts/src/` (`enums.ts`, `money.ts`, `hash.ts`, `events.ts`, `workflow.ts`, `provider.ts`, `tools.ts`, `api.ts`, `replay.ts`). Exports are re-exported from `index.ts`.

## State machines (`enums.ts`)

Transitions are enforced in three places: the contract (`*_TRANSITIONS` maps), the service layer, and, for tasks, a database trigger.

**Task:** `draft, queued, running, waiting_dependency, awaiting_approval, budget_blocked, completed, failed, cancelled`

| from | allowed to |
|---|---|
| draft | queued, waiting_dependency, cancelled |
| queued | running, waiting_dependency, budget_blocked, cancelled, draft |
| running | completed, failed, awaiting_approval, budget_blocked, cancelled, queued |
| waiting_dependency | queued, cancelled, failed |
| awaiting_approval | running, queued, failed, cancelled |
| budget_blocked | queued, cancelled, failed |
| failed | queued, draft (retry / re-open) |
| cancelled | draft |
| completed | (terminal) |

**Run:** `created, running, paused_approval, paused_budget, completed, failed, cancelled`. Terminal: `completed`, `failed`, `cancelled`. `failed → running` exists only for controlled operator recovery of a failed step (emits `RUN_RESUMED` with `recovered: true`).

**Step:** `pending, ready, running, awaiting_approval, budget_blocked, completed, failed, skipped, cancelled`. `failed → ready` is the retry path.

Other enums: agent status (`active, disabled, archived`), priority (`low…critical`), approval status (`pending, approved, rejected, changes_requested, cancelled, expired`), risk level and categories, provider mode (`simulation, live`), budget scope (`workspace, agent, workflow, run`), memory visibility (`workspace, agents, private, restricted`), job kinds (`advance_run, execute_step, resume_after_approval, scheduler_fire`), missed-run policy (`skip, run_once, catch_up`).

## Money (`money.ts`)

All money is an **integer number of micro-USD** (1 USD = 1,000,000 µUSD). Never floats.

- Token prices are µUSD per 1,000,000 tokens. `tokenCostMicro(tokens, price)` = `ceil(tokens × price / 1e6)` computed with `BigInt`.
- `usageCostMicro(in, out, table)` sums both directions; `maxCostMicro(estIn, maxOut, table)` is the worst case used for **reservation**.
- `tokenCostMicro`, `usageCostMicro` and `maxCostMicro` throw `RangeError` unless their inputs are non-negative safe integers.
- `formatUsd` (negative-safe) and `usdToMicro` are unvalidated edge converters for display and parsing; do not feed them untrusted input without checking it first.

## Events (`events.ts`)

`execution_events` is append-only; each row has a gap-free per-run `seq`. The vocabulary (`EVENT_TYPES`):

`RUN_CREATED, RUN_STARTED, TASK_ASSIGNED, ROUTING_DECIDED, AGENT_STARTED, MODEL_CALL_STARTED, MODEL_CALL_COMPLETED, TOOL_CALL_REQUESTED, TOOL_CALL_COMPLETED, TOOL_CALL_DENIED, HANDOFF_CREATED, HANDOFF_ACCEPTED, MEMORY_READ, MEMORY_WRITTEN, BUDGET_RESERVED, BUDGET_SETTLED, BUDGET_RELEASED, BUDGET_WARNING, BUDGET_BLOCKED, COST_RECORDED, APPROVAL_REQUESTED, APPROVAL_GRANTED, APPROVAL_REJECTED, APPROVAL_CHANGES_REQUESTED, APPROVAL_EXPIRED, RETRY_SCHEDULED, STEP_SKIPPED, STEP_COMPLETED, STEP_FAILED, ARTIFACT_CREATED, RUN_PAUSED, RUN_RESUMED, RUN_COMPLETED, RUN_FAILED, RUN_CANCELLED, SCHEDULE_FIRED, SCHEDULE_MISSED`

`sanitizePayload(payload)` removes secrets before anything is stored or streamed: keys that look like secrets (token, secret, password, api key, authorization, cookie, private key …) and value shapes such as JWTs and cloud/GitHub tokens. Numeric token **counts** (`inputTokens`, `total_tokens` …) are deliberately kept. Known gap: there are no event types for budget-limit changes, approval cancellation, or task/agent/workflow CRUD.

## Workflow graph (`workflow.ts`)

Node types: `start`, `agent_task`, `parallel`, `conditional`, `tool_action`, `memory_action`, `approval`, `end`. `WorkflowGraphSchema` validates shape; `validateGraph(graph, ctx?)` returns `GraphIssue[]` (`severity` error or warning, a stable `code`, optional node/edge id). Structural codes include `DUPLICATE_NODE_ID`, `START_COUNT` (exactly one start), `NO_END`, `DANGLING_EDGE`, `SELF_LOOP`, `DUPLICATE_EDGE` (warning), `CYCLE` (Kahn's algorithm) and `UNREACHABLE`; the function continues with per-node-type checks (see the source for the full list). `topoOrder(graph)` gives a deterministic order. The Studio, the generator, preflight and the engine all call the same validator.

Conditionals branch on a **variable or stored output** (`condition: { source, ref, op, value }`), never on free-form model text.

## Provider and tools (`provider.ts`, `tools.ts`)

`ModelProvider.generate(request)` returns structured output (`ProviderResponse` with usage) or throws `ProviderError` with `retryable`. Implementations: simulation (deterministic) and OpenAI-compatible. Tool definitions carry input/output zod schemas, a risk level and category, a cost, a timeout and a `sensitive` flag; the engine validates every call against the calling agent's allowlist before any decision.

## API schemas (`api.ts`)

Request bodies and the `ROUTES` table. **Known issue:** `AgentPatchSchema` and `TaskPatchSchema` are built with `.partial()` over schemas that have defaults; in Zod 4 that re-applies defaults, which is unsafe for PATCH. The web API therefore does not use the contract PATCH schemas: task and schedule PATCH use strict schemas in `apps/web/src/lib/server/schemas.ts`, while agent PATCH accepts a non-empty partial record in `handlers/agents.ts` and delegates field validation to `updateAgent`. The contract versions should not be used for PATCH.

## Replay reducer (`replay.ts`)

`reduceEvents(events)` / `applyEvent(state, event)` fold events into `ReplayState` (run and step status, per-agent visual state, budget numbers, handoffs in flight, approvals). It is used by the live SSE client, by the replay screen and by tests, so every visual shares one definition of "what happened". Payload conventions are documented in the header comment of the file. It is pure: replay can never trigger a tool or model call.

## Hashing (`hash.ts`)

`canonicalJson` (stable key order) and `hash53` for small deterministic ids. Approval `action_hash` is `sha256(canonicalJson({kind, runId, stepId, tool, params}))` computed in the policy engine.
