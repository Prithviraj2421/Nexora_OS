# NEXORA OS

**Orchestrate intelligence. Govern autonomy.**

NEXORA OS is a web operating system for running a team of specialised AI agents under hard governance: tasks, a real multi-agent orchestration engine, a budget firewall, human approvals bound to the exact action, shared memory, a scheduler, a live 3D "constellation" of the agents, a visual workflow studio and a time-machine replay of every run.

The orchestration, persistence, budgets, approvals, queue, scheduler and audit trail are real software on a real PostgreSQL. The language model is a pluggable provider: a **deterministic simulation** (default, offline, always labelled *simulated*) and an optional OpenAI-compatible live provider.

> **Honesty notes up front**
> - Everything you see in the demo ran on the **simulation provider**. The live provider has **never been called against a real endpoint**; it was exercised only against a local fake server. It is never shown as "tested" unless a real call has succeeded and been recorded.
> - Docker Compose files are included but **were never run** (there is no Docker on the development machine). The supported, tested path is the Windows-friendly one below.
> - Costs shown in the UI come from stored usage × a versioned price table and are labelled **simulated** unless a provider-reported live call produced them.

Fictional demo company: **Asteriq Technologies** (business-intelligence research), with exactly five agents: Nexus (Manager), Atlas (Researcher), Vector (Data Analyst), Scribe (Writer), Sentinel (Reviewer), and exactly 20 seeded tasks.

---

## Quick start (Windows, no Docker needed)

Requirements: Node.js 24 (developed on 24.14), npm 11. Nothing else: a real PostgreSQL is started for you by the `embedded-postgres` package.

```powershell
npm install
Copy-Item .env.example .env      # defaults are fine for local/demo use
npm run dev                      # PostgreSQL :54320, migrate, seed, worker, web on http://localhost:3000
```

Open <http://localhost:3000> and sign in with the token from `.env` (`NEXORA_ACCESS_TOKEN`, default `change-me-demo-token`). The first page compile in dev mode is slow; for a fast, production-style run:

```powershell
npm run build
$env:NEXORA_ACCESS_TOKEN = "choose-a-long-random-string"   # production refuses the default token
$env:NEXORA_COOKIE_SECURE = "0"                            # only because this is plain http on localhost
npm start                                                  # migrate, seed if empty, worker + `next start`
```

| Command | What it does |
|---|---|
| `npm run db:dev` | start only the embedded PostgreSQL (:54320, data in `.pgdata/dev`) |
| `npm run db:migrate` / `db:seed` | apply migrations / seed Asteriq (idempotent) |
| `npm run db:seed -- --reset` | restore pristine demo data (removes demo runs and spend) |
| `npm run typecheck` | `tsc --noEmit` for every workspace |
| `npm run lint` | ESLint (errors fail; the warning count at the last audit is in TEST_REPORT) |
| `npm test` | unit + integration tests (integration tests use a real PostgreSQL, one isolated database per test file) |
| `npm run test:e2e` | Playwright against an isolated stack (own PostgreSQL :54322, web :3100) |
| `node scripts/screenshots.mjs` | capture every screen at 1440×900, 1920×1080, 1024×768 and 390×844 into `docs/screenshots/` |
| `node scripts/smoke.mjs <scenario>` | start a scenario through the real API and print run status, steps and events |
| `node scripts/licenses.mjs` | regenerate `docs/THIRD_PARTY_LICENSES.md` |

### Environment variables

| Variable | Default | Meaning |
|---|---|---|
| `DATABASE_URL` | `postgres://nexora:nexora@localhost:54320/nexora` | application database |
| `NEXORA_ACCESS_TOKEN` | `change-me-demo-token` | shared operator token. **In production the default is refused** (`AUTH_NOT_CONFIGURED`) |
| `NEXORA_COOKIE_SECURE` | on in production | set `0` only for plain-http localhost |
| `NEXORA_TRUST_PROXY` | off | trust `X-Forwarded-For` (right-most entry) for rate-limit keys |
| `NEXORA_WORKSPACE_SLUG` | `asteriq` | workspace served by the web app |
| `NEXORA_PROVIDER` | `simulation` | informational/test default only: it does **not** switch the provider. The provider is chosen per run from the workspace setting (Settings → Model provider, default simulation); live runs are possible only when `OPENAI_API_KEY` is set for the process that runs them |
| `OPENAI_API_KEY`, `OPENAI_BASE_URL`, `OPENAI_MODEL` | empty / `https://api.openai.com/v1` / `gpt-4o-mini` | live provider; the key is read **server and worker side only** and never shown or stored by the UI |
| `WORKER_CONCURRENCY`, `WORKER_POLL_MS`, `SCHEDULER_TICK_MS` | `4`, `500`, `5000` | worker tuning |

Never commit `.env`. There are no secrets in the repository.

---

## Architecture

```
 Browser (Next.js App Router UI)                                         apps/web
   │  REST /api/*   +   SSE /api/events/stream
   ▼
 Route handlers ──► @nexora/orchestration ◄── apps/worker (queue consumer + scheduler tick)
                      │  runner · queue · preflight · replay · workflow service
                      ├─► budget-engine   reserve / settle / release, ledger, incidents
                      ├─► policy-engine   decisions, approvals, action hashes, replay guard
                      ├─► agents          tool registry, routing, metrics, templates, company data
                      ├─► memory          shared knowledge, permissions, revisions, full-text search
                      ├─► providers       simulation | OpenAI-compatible
                      └─► scheduling      cron maths, atomic claims
 PostgreSQL  = single source of truth: tables + append-only execution_events + jobs queue
```

Key properties (details in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)):

- **Restart-safe execution.** Runs are rows (`workflow_runs`, `run_steps` with checkpoints, `jobs`). A worker claims a job with `FOR UPDATE SKIP LOCKED` and a lease; a dead worker's lease expires and another resumes from the checkpoint. Duplicate protection: dedupe keys on jobs, idempotency keys on tool calls and budget reservations.
- **Budget Firewall.** Money is integer micro-USD end to end. Every model call **reserves before** spending: in one transaction the engine takes an advisory lock on the idempotency key, locks the run row, locks every applicable budget row (run, workflow, agent, workspace) `FOR UPDATE` in id order, checks headroom on all of them, then increments `reserved` and writes the reservation and ledger rows; it then settles or releases. A DB `CHECK (reserved + settled <= limit)` is the last line of defence. Breach pauses the run (`paused_budget`) without calling the provider.
- **Approvals bound to the exact action.** Sensitive tools never run without an approved, hash-matching, unconsumed approval. DB triggers make the proposed operation immutable, decisions one-way, and a consumed approval unusable again. Rejected means it never runs.
- **One event log feeds every visual.** `execution_events` is append-only. The live UI, the 3D constellation, the workflow graph and the replay all fold events through the same pure reducer (`reduceEvents`), so they cannot disagree. Replay performs only `GET`s and never executes a tool or calls a model.
- **Untrusted text.** Model output, memory content and tool results are treated as data. Agents can only request tools on their own allowlist; every call is validated and authorised server-side. Agents have no shell, filesystem or SQL access.

### Monorepo layout

`packages/contracts` (zod schemas, state machines, event types, workflow graph, money math: pure, no I/O) · `database` (Drizzle schema, migrations incl. hand-written invariants, `appendEvent`, embedded-Postgres launcher) · `budget-engine` · `policy-engine` · `memory` · `agents` · `providers` · `scheduling` · `orchestration` · `observability` · `demo` (Asteriq seed, scenarios, reset) · `apps/worker` · `apps/web`.

---

## The product

Twelve sections: **Mission Control**, **Agent Registry**, **Workflow Studio**, **Tasks** (Kanban + table, validated state machine, dependencies without cycles), **Live Runs**, **Approval Center**, **Budget Intelligence**, **Memory**, **Scheduler**, **Audit & Replay**, **Reports** (weekly report, CSV and print view), **Settings**, plus a **Demo Playground**.

Signature features: Agent Constellation (3D scene driven only by real events, with an accessible 2D fallback), React Flow workflow studio with validation, preflight and a deterministic natural-language workflow generator, Mission Preflight (cost, risk and approval forecast before a run), explainable manager routing, agent recovery of failed steps (retry with a fresh attempt, or reassign to another agent that holds the required tool permissions), time-machine replay, team templates.

Screenshots at the four required sizes are in [docs/screenshots](docs/screenshots).

---

## Demo scenarios and expected outcomes

Start them from **Demo Playground** or `POST /api/demo/scenarios/<key>/start`. All run on the simulation provider.

| Scenario key | What happens | Expected outcome |
|---|---|---|
| `market-intelligence` | Nexus plans, Atlas researches, Vector analyses, Scribe writes, Sentinel reviews | run `completed`, handoffs and tool calls recorded, simulated cost shown |
| `customer-insight` | parallel analyses, AND-join, conditional branch on a run input | `completed`; the branch taken is deterministic |
| `content-publishing` | drafts a report, then an approval gate on `publish_report` | `paused_approval`; **approve** ⇒ run completes and the report is published locally |
| `sensitive-outreach` | drafts an external email, critical-risk approval gate | **reject** ⇒ the email is never sent (local outbox only), the run ends failed with `approval_rejected` |
| `confidential-export` | analysis then an export approval gate | pauses for approval; approve produces a minimum-field local CSV |
| `budget-breach` | four-step chain with a tiny run cap | run `paused_budget`; the blocked step never calls the provider; later steps stay pending; an incident and an increase request are available |
| `budget-hog-overrun` | usage exceeds its reservation | overrun is clamped and recorded; the `reserved + settled <= limit` invariant holds |
| `transient-failure-recovery` | provider fails twice | `RETRY_SCHEDULED` with backoff, then `completed` |

"Publishing" and "sending email" are **local** side effects (an artifact and an outbox row). Nothing leaves the machine.

---

## Pricing model

Cost = `ceil(tokens × price / 1,000,000)` per direction, in integer micro-USD, using a versioned `model_pricing` table. Seeded prices: simulation model `sim-1` at $1.00 in / $3.00 out per 1M tokens (labelled simulated), and `gpt-4o-mini` at $0.15 / $0.60 per 1M tokens (a list price entered by hand at build time; **check it before relying on it**). A reservation is the worst case (estimated input + the full output allowance); settlement uses actual usage. Live-mode token estimates are heuristic and documented as such.

## Assumptions

- Single workspace, single shared operator token (a demo access model, not multi-tenant, no per-user accounts).
- The simulation provider is deterministic: the same inputs give the same outputs, which is what makes scenarios, replays and tests repeatable.
- "Publish", "email" and "export" tools are local simulations of side effects.

## Known limitations

- **Live provider untested** against a real endpoint (see top). No silent fallback: with no key, live runs fail with `PROVIDER_UNAVAILABLE`.
- **Docker Compose never run.** Node 22 is used in the Dockerfile while development used Node 24.
- Authentication is one shared token; sessions can only be revoked by rotating it. The login throttle bucket is shared when no trusted proxy is configured, so one noisy client can briefly lock others out.
- No Content-Security-Policy header; other security headers are set.
- Task, agent and workflow CRUD is not written to `execution_events` (no event types exist for it).
- Team-template install returns 409 in the seeded workspace because template agent names collide with the seeded agents.
- The Studio canvas renders small for long linear workflows on narrow canvases (fit-to-screen zoom); zoom or hide the palette.
- The 3D constellation's status caption can overlap an agent label on some camera angles.
- The existing database trigger on gated tool calls checks approval status and hash only; `consumed_at` and `kind` are enforced in application code.
- Performance numbers in [docs/PERFORMANCE_NOTES.md](docs/PERFORMANCE_NOTES.md) were measured on a heavily loaded development laptop and are indicative only. No load testing was done.
- The embedded Postgres is for local development and tests only.

## Infrastructure cost

Running locally costs nothing beyond the machine (simulation mode makes no network calls). A hosted deployment needs: one PostgreSQL instance, one long-running Node process for the worker, and one Node process for the web app; no other services. A one-service free-tier demo setup (Render + Neon, never deployed) is described in [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md). These were **not priced or load-tested**, so no monthly figure is claimed. Live mode adds model spend, which the Budget Firewall caps per run, workflow, agent and workspace.

## AI-tool disclosure

This project was designed and built with **Claude Code** (Anthropic), using multiple coordinated sub-agents for implementation, testing and review, under the direction of the project owner. All dependency licenses are listed in [docs/THIRD_PARTY_LICENSES.md](docs/THIRD_PARTY_LICENSES.md).

## Documentation

[ARCHITECTURE](docs/ARCHITECTURE.md) · [API](docs/API.md) · [SECURITY](docs/SECURITY.md) · [TEST_REPORT](docs/TEST_REPORT.md) · [DEMO_GUIDE](docs/DEMO_GUIDE.md) · [REQUIREMENT_MATRIX](docs/REQUIREMENT_MATRIX.md) · [DEPLOYMENT](docs/DEPLOYMENT.md) · [CONTRACTS](docs/CONTRACTS.md) · [DESIGN_SYSTEM](docs/DESIGN_SYSTEM.md) · [BUILD_PLAN](docs/BUILD_PLAN.md) · [DEMO_DATA](docs/DEMO_DATA.md) · [PERFORMANCE_NOTES](docs/PERFORMANCE_NOTES.md) · [THIRD_PARTY_LICENSES](docs/THIRD_PARTY_LICENSES.md)
