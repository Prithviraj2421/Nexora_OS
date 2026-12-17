# Demo guide

Two parts: a 3-minute live demo script, then the technical explanation for an interview. The same run sheet is built into the app (**Demo Playground**, with checkable steps and one-click scenario launch).

## Before you start

```powershell
npm run build
$env:NEXORA_ACCESS_TOKEN = "choose-a-long-random-string"; $env:NEXORA_COOKIE_SECURE = "0"
npm start          # or `npm run dev` for a slower, hot-reloading dev server
npm run db:seed -- --reset   # (separate shell, optional) restore pristine demo data before presenting
```

Open <http://localhost:3000>, sign in. Production mode is much snappier than dev mode (dev compiles each page on first visit). Use a 1440×900 or larger window.

## 3-minute demo script

| Time | Do | Say |
|---|---|---|
| **0:00** | Open **Mission Control**. Point at the top bar: **SIMULATED**. | "Everything you are about to see runs on a deterministic simulation provider. It is labelled everywhere, and nothing calls a live model or spends money. The orchestration, the budgets, the approvals and the audit trail are real, on a real PostgreSQL." Point at Asteriq's five agents in the constellation. |
| **0:20** | Open **Demo Playground** (`/demo`) and click **Start scenario** on *Market intelligence report* (or launch that workflow from Mission Control's *Quick mission launch → Launch mission*). Return to Mission Control and watch the constellation and the live events. | "Nexus, the manager, plans; Atlas researches, Vector analyses, Scribe writes, Sentinel reviews. The 3D scene is not an animation: every pulse is a stored event (handoff, model call, memory write) folded through the same reducer the replay uses." Toggle **2D view** to show the accessible fallback. |
| **1:00** | In the Demo Playground start *Publication needs human approval*. When it pauses, open the **Approval Center**, open the approval. | "The run paused and nothing is waiting in memory: the pause is a database row. This approval is bound to a hash of the exact action. If the parameters changed, the hash would not match." Tick the review box, **Approve**. The run completes and the report is published (locally). |
| **1:45** | In the Demo Playground start *Budget firewall: tiny run cap*. Open **Budget**. | "Every model call reserves worst-case cost *before* it runs, atomically, across run, workflow, agent and workspace budgets. This run has a tiny cap, so the step was blocked before the provider was called, and no money was spent on it." Show the incident, the ledger and the increase request. |
| **2:20** | Open a finished run in **Audit & Replay**, scrub the timeline, press play. | "Replay is a pure fold over the append-only event log. It only issues GET requests: no tool runs, no model call, no spend. The banner says so." |
| **2:45** | Open **Reports**. | "Every figure is computed from stored runs, steps and ledger rows; if nothing happened, it says so. CSV export and a print view are one click." |

Optional extras if there is time: **Sensitive outreach** → **Reject** (the email is never sent; the run ends with `approval_rejected`); **Transient failure recovery** (retries with backoff, then succeeds); **Workflow Studio** (validate, preflight, import/export JSON); **Tasks** (routing explanation for an auto-routed task); **Ctrl+K** command palette.

### If something goes wrong on stage

- Blank or very slow first page load: you are on the dev server. Reload once, or use production mode.
- A scenario shows no progress: check the worker is running (the health endpoint `/api/health` reports queue state). Without a worker, runs stay queued.
- Reset to a clean state: `npm run db:seed -- --reset`.

## Technical interview explanation

**One-sentence pitch.** A control plane that lets you run AI agents *with a budget and a conscience*: it plans, routes, executes, pauses, resumes and replays multi-agent work, and it can prove what happened.

**Why Postgres as the engine, not an in-memory graph runner?** Agent runs outlive HTTP requests and can wait days for a human. So progress is rows: `workflow_runs`, `run_steps` (with a checkpoint) and a `jobs` queue claimed with `FOR UPDATE SKIP LOCKED` and a lease. If a worker dies, the lease expires and another resumes from the checkpoint. Duplicate work is prevented by dedupe keys on jobs and idempotency keys on tool calls and reservations. I wrote a small queue instead of using pg-boss to keep the transaction boundary (state change + event + job in one commit) under my control.

**The budget firewall.** Money is integer micro-USD. `reserve()` runs in one transaction: it takes an advisory lock on the idempotency key, locks the run row, then locks every applicable budget row (run, workflow, agent, workspace) `FOR UPDATE` in id order to avoid deadlocks, checks headroom on every scope, and only then increments `reserved` and writes the reservation and ledger rows. A DB `CHECK (reserved + settled <= limit)` is the last line of defence. Reserve happens before any provider or tool spend. Settle uses actual usage; release returns the rest. Overruns are clamped and recorded rather than hidden. Tests (`tests/integration/security/budget.test.ts`) race 40 parallel `reserve()` calls against a budget that holds exactly 7, and 10 concurrent runs competing for one small agent budget, on real PostgreSQL.

**Approvals you can't replay or swap.** An approval stores `action_hash = sha256(canonicalJson({kind, runId, stepId, tool, params}))`. Triggers make the proposed operation immutable and decisions one-way; `consumed_at` is a compare-and-swap so an approval authorises exactly one execution; a trigger refuses to complete a gated tool call without a matching approved approval. Reject means the tool never runs. Known gap: the trigger does not itself check `consumed_at`; the application does (documented in SECURITY.md).

**Untrusted model output.** Anything a model, memory entry or tool returns is data. A model can *request* a tool; the server checks the agent's allowlist, validates the input schema, evaluates policy, and only then runs it. There is no shell, filesystem or SQL tool. NUL bytes and oversized names were found and fixed during adversarial review.

**One event log, many views.** The 3D scene, graph, timeline and replay fold the same `execution_events` through one pure reducer, so they cannot disagree, and replay is provably side-effect-free (an E2E test asserts the event count is unchanged and no mutating request is sent).

**Simulation vs live.** The simulation provider is deterministic (including injected transient failures and malformed outputs), which makes scenarios and tests repeatable. The live provider exists but has only been tested against a local fake server, and the UI says "Not verified" until a real call has succeeded. There is no silent fallback to simulation.

**What I'd be upfront about.** Single shared-token auth (not multi-tenant); Docker Compose untested; live provider untested against a real endpoint; performance measured on a loaded laptop only; no CSP. All listed in the README and SECURITY.md.

**Numbers you may quote** (measured, see TEST_REPORT.md for dates and commands): the unit and integration suite, the E2E suite and the security suite counts are in TEST_REPORT.md. Do not quote figures from this guide that are not in that file.
