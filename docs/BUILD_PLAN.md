# Build plan

How NEXORA OS was built and in what order. This is a record of what happened, not a promise; for current status see [REQUIREMENT_MATRIX.md](REQUIREMENT_MATRIX.md).

## Method

A principal-engineer pass defined the architecture and the shared contracts first, then independent workstreams were built in parallel against those contracts by separate AI sub-agents (Claude Code), each owning a disjoint set of packages. After each phase the integrated result was verified by running it (typecheck, lint, tests, real HTTP calls, browser). The contracts package and `docs/ARCHITECTURE.md` (module signatures) were the interface between workstreams.

## Phases

| Phase | Scope | Outcome |
|---|---|---|
| 0. Foundation | repo, npm workspaces, strict TypeScript, `@nexora/contracts` (schemas, state machines, event vocabulary, graph validator, money, replay reducer), Drizzle schema, hand-written invariants migration, embedded real PostgreSQL launcher, isolated-database test harness | DB invariant tests pass (append-only log and ledger, immutable approvals, replay guard, gated-tool guard, dependency-cycle and task-state triggers) |
| 1. Engines | budget-engine, policy-engine, memory, agents (tools, routing, templates, company data), providers (simulation, OpenAI-compatible), scheduling, observability | package unit and integration tests |
| 2. Orchestration | Postgres job queue, advance/execute/resume jobs, agent loop with checkpoints, approvals and budget pauses, retry, cancel, recovery, preflight, replay, workflow service and generator, task service; demo company seed and eight scenarios | end-to-end scenario tests on real PostgreSQL; scenarios also smoke-run through the real API and worker |
| 3. API and UI | 53 REST routes plus SSE, auth/CSRF/rate limiting, design system, application shell, 12 screens, Demo Playground, 3D Constellation, React Flow Studio, Replay | typecheck, build, API integration tests, browser checks per screen |
| 4. QA | Playwright E2E on an isolated stack, multi-viewport visual QA, console and performance checks, adversarial security review with a dedicated test suite | bugs found and fixed (listed in TEST_REPORT.md); some QA agents failed on machine overload and were re-run |
| 5. Documentation and final audit | README, API, SECURITY, TEST_REPORT, DEMO_GUIDE, REQUIREMENT_MATRIX, DEPLOYMENT, CONTRACTS, DESIGN_SYSTEM, licenses, screenshots; clean verification run | this document set |

## Deviations from the original brief (deliberate)

- **Custom Postgres queue instead of pg-boss**, to keep state change, event and job in one transaction under our control.
- **Embedded PostgreSQL instead of Docker** as the default local database, because the development machine had no Docker. A Docker Compose file and a Dockerfile exist but were never run.
- **Drizzle plus one hand-written SQL migration** for the invariants Drizzle cannot express (triggers, generated columns, append-only rules).

## Known process issues

- A long-running dev server under memory pressure (about 94 MB free of 6 GB at one point) caused cascading timeouts and failed QA agents. The remedy was to stop leaked processes, run capture and tests against a production build, and avoid running builds, tests and browsers at once.
- A stale generated `.next/types` directory made the web typecheck fail intermittently; fixed with a dedicated `apps/web/tsconfig.check.json`.
