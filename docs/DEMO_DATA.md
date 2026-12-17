# Demo data: Asteriq Technologies

Code: `packages/demo` (`@nexora/demo`) and `scripts/seed.ts`. Asteriq Technologies is a fictional business-intelligence and research company. All data is demonstration data; simulated cost is always labelled simulated.

## Commands

```
npm run db:dev                  # embedded PostgreSQL on :54320
npm run db:migrate
npm run db:seed                 # seeds if workspace 'asteriq' does not exist, otherwise reports and exits
npm run db:seed -- --force      # runs the seed anyway: inserts only what is MISSING, never overwrites edits
npm run db:seed -- --reset      # resetDemo: removes demo runs/spend, restores seeded rows to pristine
```

## What `seedDemo(db, opts?)` creates (one transaction, idempotent)

| Item | Count | Notes |
|---|---|---|
| workspace | 1 | slug `asteriq`; settings hold the demo registry (all seeded ids), policy defaults (`defaultPolicy`/`updatePolicy`), provider mode `simulation` |
| operator | 1 | "Demo Operator" |
| tool definitions | 11 | `syncToolDefinitions` |
| model pricing | 2 | `pricingSeedRows()` of the providers package |
| budgets | 6 | workspace $25.00 (25,000,000 µUSD) + 5 agent budgets |
| agents | 5 | see below |
| memory entries | 11 | 10 company documents + 1 private working note |
| tasks | 20 | see below; 4 `task_dependencies` rows |
| workflows / versions | 7 / 7 | v1, `scenario_key` set, all graphs pass `validateGraph` |
| schedules | 2 | `next_run_at` computed with the scheduling library |
| output artifacts | 5 | one per seeded completed task, metadata `{seeded:true}` |

Ids are deterministic: `seedUuid(key)` (UUIDv5-style from a stable namespace and key), `ids.agent('atlas')`, etc. Two independent databases get identical ids.

### Agents (exactly five)

| Agent | Role | Accent / shape | Budget | allowedTools (least privilege) |
|---|---|---|---|---|
| Nexus | Manager (`isManager`) | #5EEAD4 octahedron | $2.00 | request_approval, read_document |
| Atlas | Researcher | #60A5FA dodecahedron | $4.00 | search_company_data, read_document, write_memory |
| Vector | Data Analyst | #A78BFA torusknot | $4.00 | calculate, search_company_data, read_document, export_confidential_records |
| Scribe | Writer | #F472B6 icosahedron | $4.00 | generate_report, create_draft_notification, publish_report, send_external_email, write_memory |
| Sentinel | Reviewer | #FBBF24 box | $3.00 | read_document, search_company_data, calculate |

Gated tools (publish_report, send_external_email, export_confidential_records) sit only in the allowlists of the agents who legitimately need them, so approval gating is demonstrable and nobody else can even request them.

### Shared memory

The ten company documents (authors Atlas or the operator) with tags and sources, plus a private note. Visibility mix: `workspace` (most), `agents` (doc-008), `restricted` (doc-006, only Sentinel and Nexus) and `private` (Atlas working notes, `allowedAgents: []`), so permission filtering is visible in retrieval.

### The 20 seeded tasks

Only states that are truthful without a live worker are seeded: `draft` 4, `queued` 4, `waiting_dependency` 3, `completed` 5, `failed` 2, `cancelled` 2. Priorities: low 4, medium 8, high 6, critical 2. Mixed manual and auto routing, deadlines on some, expected deliverables, a dependency chain of three (queued -> waiting -> waiting), and a subtask via `parentTaskId`. Completed tasks carry a plausible output artifact (content computed from the fictional dataset) with `completed_at` and metadata `{seeded:true}`; failed tasks have a `failureReason`.

**`running`, `awaiting_approval` and `budget_blocked` are deliberately NOT seeded.** Faking them would claim work that no worker is doing. Those states arise from real runs of the scenarios below.

## Workflows and scenarios

`SCENARIOS` (typed `DemoScenario`: key, title, description, workflowKey, expectedOutcome (checkable statements), simulation, inputs, budgetLimitMicro, tags) and `scenarioStartArgs(db, workspaceId, key)` returning `{workflowId, inputs, simulation, budgetLimitMicro}` (workflow looked up by `workflows.scenario_key`). The orchestration package is not imported; the API wires `startRun` later.

| Scenario | Workflow | Demonstrates |
|---|---|---|
| market-intelligence | Start, Nexus plan, Atlas research, Vector analyse, Scribe write, Sentinel review, End | happy path, handoffs |
| customer-insight | Nexus, Atlas, Parallel(Vector quant, Sentinel scan), AND-join, Scribe, conditional (`detail`) | parallel + join + deterministic variable condition |
| content-publishing | ... Sentinel review, Approval(publish_report), End | pause until approval; local publication |
| sensitive-outreach | Scribe drafts, Approval(send_external_email, critical) | reject: never runs (local outbox only) |
| confidential-export | Vector, Approval(export_confidential_records, critical) | minimum-field local CSV |
| budget-breach | 4-step chain, cap 8,000 µUSD | budget firewall, `paused_budget` |
| budget-hog-overrun | same workflow, simulation scenario `budget_hog` | overrun clamp recorded, invariant holds |
| transient-failure-recovery | 3-step chain, `failTransientTimes: 2` | retries then success |

The conditional in customer-insight branches on a run input (not on model output), so the path is deterministic.

### Derivation of the budget-breach cap (8,000 µUSD)

`budget-derivation.ts` re-creates the documented execution model with the real SimulationProvider, pricing (sim-1: 1.00 / 3.00 USD per 1M input/output tokens) and budget-engine cost maths. Reservation per call is `ceil(estIn*in/1e6) + ceil(maxOut*out/1e6)`; a call is blocked before the provider when the remaining headroom is below the reservation.

- Nexus plan: reserves 4,549, settles 1,786 µUSD, leaving 6,214.
- Atlas first call: reserves 5,191 (fits), settles 1,689 with the tool search; 4,525 remain.
- Atlas second call: needs 5,601 > 4,525, so it is blocked before any provider call.

The chosen cap is the middle of the window [5,000 .. 11,200] µUSD in which the blocked step stays `research` under +/-25 percent prompt-size skew and with or without per-tool costs charged to the run. `budget-derivation.test.ts` re-derives it, so a change to pricing, prompts or agent limits fails the test rather than silently invalidating the demo. Caveat: the real engine's memory retrieval size is not known to the derivation, which is why a window and skew are used; the expected outcome states the blocked step as research or at the latest analyse.

## Schedules

| Schedule | Cron / tz | Enabled | missedRunPolicy |
|---|---|---|---|
| Weekly market intelligence | `0 9 * * 1` Europe/London | yes | run_once |
| Daily customer insight digest | `30 8 * * *` UTC | no (next_run_at null while disabled) | skip |

Team templates are not installed by the seed.

## `resetDemo(db, workspaceId)`

Affects demo data only. In one transaction it deletes runs of seeded scenario workflows (and runs started from the demo) with their steps, events, tool calls, approvals, reservations, ledger rows, artifacts and jobs, plus run-created tasks and run memory entries; then restores seeded agents, budgets (spend zeroed), memory, workflows, tasks and schedules to the pristine seeded state. Rows without seed markers (user-created agents, tasks, workflows, memory, schedules) are never touched. A second reset is a no-op.

Append-only handling: `budget_ledger_entries` has a DELETE-blocking trigger and no run FK cascade, and `tasks_transition_guard` forbids e.g. completed -> queued. The reset therefore runs its deletes inside a sub-transaction with `SET LOCAL session_replication_role = replica`, switched back to `origin` afterwards. This needs a PostgreSQL superuser (true for the embedded dev database and the docker-compose user); otherwise `DemoResetError('PRIVILEGE_REQUIRED')` is thrown and everything rolls back. No migration was added.
