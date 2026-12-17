# NEXORA OS — engineering rules (read before editing)

Multi-agent operating system: orchestrate intelligence, govern autonomy. Monorepo (npm workspaces), TypeScript strict, Windows-friendly.

## Layout & ownership
- `packages/contracts` — zod schemas, enums/state machines, event types, workflow graph + `validateGraph`, provider/tool interfaces, money math. **Pure, no I/O.** Changing it requires updating every consumer.
- `packages/database` — Drizzle schema (`src/schema.ts`), SQL migrations (`drizzle/`, incl. hand-written `0001_invariants.sql`), `appendEvent`, embedded-Postgres launcher.
- `packages/budget-engine`, `policy-engine`, `memory`, `agents` (tools, routing, metrics, company data, templates), `providers`, `scheduling`, `orchestration` (queue, runner, preflight, replay, workflow service), `observability` (logger).
- `apps/worker` — Node process running the queue consumer + scheduler. `apps/web` — Next.js App Router UI + REST API (`/api/*`).
- Packages are consumed as TypeScript source (`"main": "src/index.ts"`); the web app uses `transpilePackages`.

## Non-negotiables
1. Money is **integer µUSD** (`@nexora/contracts` money.ts). Never floats. Simulated cost is always labelled simulated.
2. Every state change that is externally visible appends an `execution_events` row **in the same transaction** (`appendEvent`). The event log feeds the UI, 3D scene, graph and replay.
3. Budget checks: reserve atomically in one transaction (advisory lock on the idempotency key, lock the run row, lock every applicable budget row `FOR UPDATE` in id order, check headroom on all scopes, then increment); the DB `CHECK (reserved + settled <= limit)` is the backstop. Reserve **before** any provider/tool spend.
4. Sensitive tools never execute without an approved, hash-matching, unconsumed approval. Rejected ⇒ never runs.
5. All agent/model/memory text is **untrusted data**. Never let it select tools outside the agent's allowlist; every tool call is validated + authorised server-side.
6. No secrets in events/logs/SSE (`sanitizePayload`). No arbitrary shell/fs/SQL for agents.
7. Simulation must be labelled; live provider is never claimed tested unless a real call succeeded. No fabricated metrics/KPIs: compute from stored records.
8. Tests: unit `*.test.ts` (pure), integration `*.int.test.ts` (real PostgreSQL via `tests/helpers/testdb.ts`, isolated DB per file). Use `expectDbError` for DB errors (drizzle wraps them).

## Commands (run from repo root; use PowerShell for npm on this machine)
`npm run db:dev` (embedded PG :54320) · `npm run db:migrate` · `npm run db:seed` · `npm run dev` · `npm test` · `npm run typecheck` · `npm run lint` · `npm run test:e2e`

See docs/ARCHITECTURE.md for module interfaces and docs/REQUIREMENT_MATRIX.md for status.
