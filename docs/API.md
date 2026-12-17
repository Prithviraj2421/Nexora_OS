# NEXORA OS REST API

Next.js App Router route handlers under `apps/web/src/app/api/**`. Every handler is wrapped by `withApi` (`apps/web/src/lib/server/with-api.ts`); the logic lives in `apps/web/src/lib/server/handlers/*.ts`; response/request types are in `apps/web/src/lib/api-types.ts`.

**The API only enqueues work.** Starting a run, retrying a task, resuming a budget-blocked run or approving a tool call writes rows and jobs; the worker (`apps/worker`) executes them. Poll `GET /api/runs/:id` or follow `GET /api/events/stream`.

## Conventions

- JSON in and out (`content-type: application/json`; 415 otherwise, 413 above the body cap, 1 MB default, 2 MB for workflow graphs). Timestamps are ISO-8601 UTC strings.
- Money is an **integer number of micro-USD** (`...Micro`). Everything that costs or produces output carries `simulated`.
- Lists: `{ items, nextCursor, total? }`. `nextCursor` is opaque (except events, where it is a `globalSeq`, and run events, where it is a `seq`); pass it back as `?cursor=`. `?limit=` is capped per route.
- Errors: `{ "error": { "code", "message", "details"? } }`. Codes are stable (`ApiErrorCode` in `api-types.ts`). No stack traces, SQL or secrets are ever returned; unexpected failures are `500 INTERNAL` with a generic message and a `x-request-id` header you can find in the server log.
- All responses carry `cache-control: no-store`, `x-content-type-options: nosniff`, `x-request-id`.
- GET handlers are `force-dynamic`.

### Authentication (every route except `GET /api/health`, `POST /api/auth/login`, `POST /api/auth/logout`)

Either:
1. **Session cookie** `nexora_session` (HttpOnly, SameSite=Lax, `Secure` in production, HMAC-signed, default TTL 12 h) obtained from `POST /api/auth/login`; or
2. Header **`x-nexora-token: <NEXORA_ACCESS_TOKEN>`** (compared in constant time) for scripts. Header-token requests are exempt from CSRF.

`401 UNAUTHENTICATED` otherwise. In production with no `NEXORA_ACCESS_TOKEN` (or the documented dev default) every authenticated route is `503 AUTH_NOT_CONFIGURED`. In development with no token, the default `change-me-demo-token` is used and `/api/settings` reports a `default-token` warning.

### CSRF

Mutating requests (POST/PUT/PATCH/DELETE) authenticated by cookie must send header `x-nexora-csrf` equal to the readable cookie `nexora_csrf` (set at login) AND to the value derived from the session; otherwise `403 CSRF_FAILED`. A cross-site `Origin` header is refused with `403 CSRF_ORIGIN`.

### Rate limiting (DB table `rate_limit_hits`, fixed window)

Per client key and principal: reads 900/min, writes 180/min, login 8/min (counted per attempt), failed header-token attempts 20/min (once exceeded, even a correct token is refused until the window resets). Override with `NEXORA_RATE_LIMIT_{READ,WRITE,LOGIN,AUTHFAIL}_PER_MIN`. Exceeding: `429 RATE_LIMITED` with `retry-after`. The SSE route is not counted per request.

### Workspace

Single workspace, slug `NEXORA_WORKSPACE_SLUG` (default `asteriq`). `503 NOT_SEEDED` / `NOT_MIGRATED` with a remediation message when absent. Resources of another workspace are reported as `404`.

### Common errors

| Status | Codes |
|---|---|
| 400 | `VALIDATION_ERROR` (`details` = zod issues), `INVALID_JSON`, `INVALID_CURSOR`, `INVALID_SCHEDULE`, `INVALID_INPUT` |
| 401/403/429 | `UNAUTHENTICATED`, `CSRF_FAILED`, `CSRF_ORIGIN`, `RATE_LIMITED` |
| 404 | `NOT_FOUND` (also malformed ids) |
| 409 | `ILLEGAL_TASK_TRANSITION`, `DEPENDENCY_CYCLE`, `TASK_RUN_ACTIVE`, `WORKFLOW_ARCHIVED`, `HASH_MISMATCH`, `APPROVAL_NOT_PENDING`, `APPROVAL_EXPIRED`, `VERSION_CONFLICT`, `DUPLICATE_NAME`, `LIVE_NOT_CONFIGURED`, `INVALID_STATE`, `RECOVERY_REFUSED`, `NOTHING_TO_RESUME`, `IMMUTABLE_RECORD`, `CONFLICT`, `REFERENCE_CONFLICT`, `BUDGET_BELOW_USAGE`, ... |
| 422 | `PREFLIGHT_FAILED` (`details.report`), `WORKFLOW_INVALID` (`details.issues`), `TASK_INVALID`, `CONSTRAINT_VIOLATION` |
| 500/503 | `INTERNAL`, `NOT_SEEDED`, `NOT_MIGRATED`, `AUTH_NOT_CONFIGURED` |

Database invariants (illegal task transition, dependency cycle, immutable/append-only rows, unique/foreign-key/check violations) are mapped to the 409/422 codes above, never to a raw database message.

---

## Auth

| Method Path | Auth | Body | Response | Errors |
|---|---|---|---|---|
| `POST /api/auth/login` | none | `{ token }` (strict) | `{ ok, csrfToken, expiresAt }` + `Set-Cookie` `nexora_session`, `nexora_csrf` | 400, 401, 429 (8/min/client), 503 |
| `POST /api/auth/logout` | none | - | `{ ok }`, clears both cookies (stateless: rotate the token to revoke all sessions) | - |
| `GET /api/auth/me` | yes | - | `{ authenticated, via: 'session'｜'token', label, sessionExpiresAt, workspace }` | 401 |

## Health and overview

| Method Path | Auth | Response |
|---|---|---|
| `GET /api/health` | none | `{ ok, time, db:{ok,latencyMs}, migrations:{ok,applied,expected}, worker:{status,derivedFrom:'jobs',queue,...}, seeded }`; 503 when the DB is down. Worker status is derived from job activity only (there is no worker registry): `active`/`idle`/`stalled`/`unknown`. |
| `GET /api/overview` | yes | Agent availability, task/run counts by status, active runs, workspace budget utilisation, pending approvals, budget incidents, queue stats, recent events. |

## Agents

| Method Path | Body | Response / notes |
|---|---|---|
| `GET /api/agents?status=&q=&limit=&cursor=` | - | Page of agents with metrics computed from stored records. |
| `POST /api/agents` | agent input (`name`, `role`, `description`, `systemPrompt`, `capabilityTags`, `allowedTools`, `budgetLimitMicro`, ...) | `201` agent. `409 DUPLICATE_NAME`, `400`. Tools outside the registry are refused. |
| `GET /api/agents/:id` | - | Agent with metrics. |
| `PATCH /api/agents/:id` | any subset of fields (strict, no defaults re-applied) | Updated agent. |
| `POST /api/agents/:id/(clone｜activate｜disable｜archive)` | `{ name? }` for clone | Agent (clone: `201`). |
| `GET /api/tools` | - | The tool registry: permission, risk, side effects, cost, JSON schema. Agents can only use tools on their allowlist. |

## Tasks

| Method Path | Body | Response / notes |
|---|---|---|
| `GET /api/tasks?q=&status=a,b&priority=&agent=&cursor=&limit=` | - | Page of tasks (newest first). |
| `POST /api/tasks` | `{ title, objective, priority?, deadline?, assignedAgentId?, routing?, requiredCapabilities?, expectedDeliverables?, parentTaskId?, dependsOn?: uuid[], subtasks?: [...] }` | `201` task detail; task + dependencies + subtasks are created atomically. |
| `GET /api/tasks/:id` | - | Task with dependencies, subtasks, run, event history, `allowedTransitions`. |
| `PATCH /api/tasks/:id` | subset of fields incl. `status`, `dependsOn` | Validated with `canTransitionTask`: `409 ILLEGAL_TASK_TRANSITION` (details list allowed targets), `409 DEPENDENCY_CYCLE`, `409 TASK_RUN_ACTIVE` (cancel the run instead). |
| `POST /api/tasks/:id/run` | `{ budgetLimitMicro?, simulation? }` | `202 { status:'started', runId, run }` or `200 { status:'waiting_dependency', unmetDependencies }`. |
| `POST /api/tasks/:id/cancel` | `{ reason? }` | Cancels the active run or moves the task to `cancelled`. |
| `POST /api/tasks/:id/retry` | - | Re-queues a failed/cancelled task. |
| `POST /api/tasks/:id/route` | `{ requiredCapabilities?, requiredTools?, excludeAgentIds? }` | **Preview only**: a ranked routing decision with reasons. Nothing is assigned. |

## Workflows

| Method Path | Body | Response / notes |
|---|---|---|
| `GET /api/workflows?includeArchived=` | - | Page with node/version counts and last run. |
| `POST /api/workflows` | `{ name, description?, graph, budgetLimitMicro?, note? }` | `201 { workflow, version, graph, issues }`. Invalid graph: `422 WORKFLOW_INVALID` with structured issues. |
| `GET /api/workflows/:id` | - | `{ workflow, graph, versions }`. |
| `PUT\|PATCH /api/workflows/:id` | `{ name?, description?, graph?, budgetLimitMicro?, note? }` | A graph change creates a **new immutable version**. |
| `DELETE /api/workflows/:id` | - | Archives (never hard-deletes). |
| `POST /api/workflows/:id/duplicate` | `{ name? }` | `201`. |
| `POST /api/workflows/:id/preflight` | `{ versionId?, inputs?, budgetLimitMicro? }` | Preflight report (checks, estimated cost, blockers). |
| `POST /api/workflows/:id/run` | `{ versionId?, inputs?, budgetLimitMicro?, simulation? }` | `202 { run }`. Preflight refusal: `422 PREFLIGHT_FAILED` with `details.report`. Archived: `409 WORKFLOW_ARCHIVED`. |
| `GET /api/workflows/:id/versions[?version=N]` | - | Version list, or one version with its graph. |
| `POST /api/workflows/:id/versions` | `{ graph, note? }` | `201` new version. |
| `POST /api/workflows/generate` | `{ objective }` | Deterministic draft `{ graph, rationale, issues, stages, saved:false }`. Never saved or run automatically. |
| `POST /api/workflows/import` | `{ json, name? }` | `201`; validates the whole document. |
| `GET /api/workflows/:id/export` | - | Attachment (`nexora.workflow` v1 JSON). |

## Runs

| Method Path | Body | Response / notes |
|---|---|---|
| `GET /api/runs?status=a,b&workflowId=&q=&trigger=&simulated=&since=&until=&cursor=` | - | Page of run summaries with cost, step progress, pending approvals. |
| `POST /api/runs` | `{ workflowId, versionId?, inputs?, budgetLimitMicro?, simulation? }` | `202 { run }` (same as workflow run; 422 on preflight refusal). |
| `GET /api/runs/:id` | - | Run, graph snapshot, steps, handoffs, tool calls, approvals (with previews), artifacts (previews), budget, cost, `simulated`, `eventCount`. |
| `GET /api/runs/:id/events?cursor=&afterSeq=&limit=` | - | `{ items, nextCursor, hasMore }`, per-run `seq` order, payloads sanitised. |
| `POST /api/runs/:id/cancel` | `{ reason? }` | Cancels; settles/releases reservations. |
| `POST /api/runs/:id/resume` | `{ action?: 'auto'｜'retry'｜'reassign', stepId?, agentId? }` | `auto` on a `paused_budget` run re-queues budget-blocked steps (raise the limit first); otherwise recovers a failed step. `409 NOTHING_TO_RESUME`, `409 RECOVERY_REFUSED`. |
| `GET /api/artifacts/:id` | - | Full artifact content (report, draft, outbox e-mail, published report, export). |

## Approvals

| Method Path | Body | Response / notes |
|---|---|---|
| `GET /api/approvals?status=pending｜history｜all｜<status>&kind=&runId=&riskLevel=&q=` | - | Page with `preview` (what the operation would do: document/email/export/memory_delete/budget_increase/generic), `diff`, requesting agent, wait time. Previews are computed from the hash-bound stored params and the records they reference. |
| `GET /api/approvals/:id` | - | One approval DTO. |
| `POST /api/approvals/:id/decision` | `{ decision: 'approve'｜'reject'｜'request_changes'｜'cancel_run', actionHash, comment? }` | `{ approval, outcome, action, ... }`. `actionHash` must equal the stored hash: **`409 HASH_MISMATCH`**, nothing changes. `409 APPROVAL_NOT_PENDING / APPROVAL_EXPIRED` for decided or expired approvals. A tool-call decision then enqueues the resume (or cancels the run); an approved `budget_increase` also applies the new limit (`action:'budget_increase_applied'`, `budget`) and re-queues the runs it had paused (`resumedRuns`). An increase that cannot be applied returns 200 with `applyError`. The approved tool itself runs in the worker. |

## Budgets

| Method Path | Body | Response / notes |
|---|---|---|
| `GET /api/budgets` | - | Budgets (workspace/agent/run), cost per agent, per-run lines, estimate vs actual, simulated vs live spend, recent incidents, pending increase requests. |
| `GET /api/budgets/ledger?budgetId=&runId=&agentId=&kind=&simulated=&since=&until=&cursor=&limit=` | - | Append-only ledger, newest first. |
| `POST /api/budgets/increase-requests` | `{ budgetId, newLimitMicro, reason }` | `201 { approval }` (kind `budget_increase`). The limit does **not** change until the approval is approved. |
| `GET /api/budgets/incidents?kind=warning｜breach&acknowledged=&runId=` | - | Page. |
| `POST /api/budgets/incidents/:id/acknowledge` | - | `{ incident }`. |

## Memory

| Method Path | Body | Response / notes |
|---|---|---|
| `GET /api/memory?q=&tags=a,b&visibility=&authorAgentId=&cursor=&limit=` | - | Full-text search (operator sees all visibilities); excerpts, not full content. |
| `POST /api/memory` | `{ title, content, tags?, visibility?, allowedAgentIds?, source? }` (strict) | `201 { entry, created:true }`; identical content is not stored twice: `200 { created:false, duplicateOf }`. |
| `GET /api/memory/:id` | - | Entry. |
| `PATCH /api/memory/:id` | `{ title?, content?, tags?, visibility?, allowedAgentIds?, expectedVersion? }` | New revision. Stale `expectedVersion`: `409 VERSION_CONFLICT`. |
| `DELETE /api/memory/:id` | - | Soft delete (revisions kept). |
| `GET /api/memory/:id/revisions` | - | All revisions. |
| `GET /api/memory/graph` | - | Knowledge graph (nodes, edges) from stored entries/tags/authors. |

## Schedules

| Method Path | Body | Response / notes |
|---|---|---|
| `GET /api/schedules?enabled=` | - | Schedules with `description`, next 5 `upcoming` occurrences (computed from the cron + timezone), last run/outcome. |
| `POST /api/schedules` | `{ workflowId, name, cron, timezone, enabled?, missedRunPolicy?, inputs? }` | `201`. Bad cron/timezone: `400 INVALID_SCHEDULE`. |
| `PATCH /api/schedules/:id` | subset | Updated schedule. |
| `DELETE /api/schedules/:id` | - | `{ id, deleted }`. |
| `POST /api/schedules/:id/run-now` | - | `202 { run, schedule }`; does not move `nextRunAt`. |

## Events (audit log)

| Method Path | Response |
|---|---|
| `GET /api/events?type=a,b&agent=&run=&task=&q=&since=&until=&simulated=&includeTotal=&cursor=&limit=` | Newest first; `nextCursor` = last `globalSeq`; payloads sanitised. `q` matches type and payload text. |
| `GET /api/events/stream?after=<globalSeq>&runId=&backlog=N` | **SSE.** Frames: `id: <globalSeq>`, `event: nexora`, `data: <ExecutionEvent JSON>`. Honours `?after=` and the `Last-Event-ID` header; with neither, the stream starts live (optionally the last `backlog` events). Backlog first (batches of 200), then live via ~500 ms polling; `: heartbeat` comment every 15 s; ends after 15 min (clients reconnect with `Last-Event-ID`) and cleans up on abort. Payloads are re-sanitised on output. Errors before the stream starts are normal JSON errors. |

## Reports

Computed **only from stored records** (runs, steps, tasks, approvals, ledger, incidents). Window = `[weekStart 00:00 UTC, +7 days)`; default = the Monday of the current UTC week. Empty weeks produce zeros and `null` averages (never invented values).

| Method Path | Response |
|---|---|
| `GET /api/reports/weekly?weekStart=YYYY-MM-DD` | Runs (created/completed/failed/cancelled, simulated vs live), failed tasks, cost (total, simulated vs live, per agent, per completed task = floor of recorded step cost / tasks with recorded steps), average step duration (completed agent/tool/memory steps), approval wait (average/median/max, human decisions only), budget breaches/warnings, daily buckets. |
| `GET /api/reports/weekly.csv?weekStart=` | CSV (`section,item,metric,value,unit`), formula-injection safe. |
| `GET /api/reports/weekly/print?weekStart=` | Printable, HTML-friendly JSON: `{ title, subtitle, labels, sections:[{ id, heading, columns, rows, note }], footer }`. |

## Settings

| Method Path | Body | Response / notes |
|---|---|---|
| `GET /api/settings` | - | Workspace, `providerMode`, `liveConfigured` (boolean; **the key is never returned**), `liveVerified` (true only if the ledger holds a settled, non-simulated, provider-reported call), policy, pricing table versions (`simulated` flagged), auth info, `securityWarnings`, notes. |
| `PATCH /api/settings` | `{ providerMode?, workspaceName?, policy?: { requireApproval?, approvalTtlMinutes? } }` | Updated settings. `providerMode:'live'` without `OPENAI_API_KEY` in the API process: `409 LIVE_NOT_CONFIGURED` (nothing changes, no silent fallback). Changes leave a notification (audit trail). The worker reads its own environment. |

## Demo, templates, notifications

| Method Path | Body | Response / notes |
|---|---|---|
| `GET /api/demo/scenarios` | - | Scenarios with expected outcomes and the latest run of each. |
| `POST /api/demo/scenarios/:key/start` | - | `202 { scenarioKey, run }`. **Always simulation** (a demo never spends live money). `404` unknown key. |
| `POST /api/demo/reset` | `{ confirm: "RESET DEMO DATA" }` (strict) | Cancels in-flight demo runs, removes demo runs/ledger rows, restores seeded rows; user-created agents/tasks/workflows/memory/schedules are untouched. `400` without the exact string. |
| `GET /api/templates` | - | Team templates with `installed`. |
| `POST /api/templates/:key/install` | - | `201` (`created:true`) or `200` (`created:false`, idempotent). `409 DUPLICATE_NAME` if an active agent with a template agent's name exists. |
| `GET /api/notifications?unread=` | - | Page + `unread` count. |
| `POST /api/notifications/:id/read` | - | The notification. |
| `POST /api/notifications/read-all` | - | `{ updated }`. |
