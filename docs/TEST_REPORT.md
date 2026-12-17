# Test report

Measured results only. Every number below was produced by a command in this document, run on the date and machine stated. Where a number comes from a sub-agent's report and was **not** re-run by me, it is marked *(agent-reported)*. Nothing here is projected or estimated.

**Environment:** Windows 11 Home, 8 logical CPUs, ~6 GB RAM (frequently under 300 MB free during the work), Node 24.14.1, npm 11.11.0, PostgreSQL 19 via `embedded-postgres`, Chromium via Playwright 1.66. Final verification run: 2026-12-17. The machine was heavily loaded throughout, so all durations are pessimistic and not benchmarks.

## Summary

| Gate | Command | Result |
|---|---|---|
| Typecheck | `npm run typecheck` | **OK for all 14 workspaces** (12 packages, `apps/web`, `apps/worker`) |
| Lint | `npx eslint .` | **0 errors, 95 warnings** (the warnings I inspected were mostly `no-explicit-any` in test files; I did not tabulate them by rule) |
| Unit + integration | `npm test` | **49 files, 715 tests, all passed** (145 s) |
| End-to-end | `npx playwright test` (3 workers) | **63 passed, 0 failed** (6.4 min), on a fresh production build |
| Production build | `npm run build` | **succeeded** (190 s); 53 API routes and all pages listed in the route table |
| Screenshots | `node scripts/screenshots.mjs` against the production server | **80 captures** (20 per viewport × 4), 0 failed, **0 horizontal overflow**; the only console error is the expected 404 on the not-found page |
| Clean install | source-only copy (no `node_modules`, build output or data) → `npm ci` → migrate → seed → typecheck → `npm test` | **all passed**: `npm ci` 152 s; fresh embedded PostgreSQL migrated and seeded (5 agents, 20 tasks, 7 workflows, 11 tools; server encoding UTF8); typecheck OK for 14 workspaces; **715 tests in 49 files passed** (152 s) |
| Dependency audit | `npm audit` | **4 moderate**, one chain via the dev-only `drizzle-kit` → old `esbuild` (see SECURITY.md); not in the runtime path; not fixed (breaking downgrade) |

Integration tests run against a **real PostgreSQL** (one isolated database per test file); nothing database-related is mocked.

## What the test suites cover

- **Unit / package tests** (`*.test.ts`): money arithmetic, state machines, graph validation and layout, routing scores, replay reducer, sanitisation, cron maths, provider simulation, XSS rendering of untrusted text.
- **Integration tests** (`*.int.test.ts`, `tests/integration/**`): DB invariants (append-only ledger and events, immutable approvals, replay guard, gated-tool guard, cycle and state-machine triggers), budget engine, policy engine, memory, queue, orchestration scenarios (parallel, conditional, approval pause/resume, budget breach, retry, cancel, restart/lease recovery), the REST API (auth, CSRF, rate limiting, flows), a security suite, and connection-pool resilience.
- **Security suite** (`tests/integration/security/*`, `tests/unit/security/*`): *(agent-reported)* 180 integration and 32 unit tests, covering approval hash binding and immutability, exactly-once execution with concurrent resumes, approve-versus-cancel races, 40 parallel reservations against a budget that holds seven, 10 racing runs, cross-workspace access, CSRF and Origin on every mutating route, ~5,900 hostile query-string combinations (no 5xx), prototype pollution, secret scans of responses/SSE/logs. These files are part of the 715 above; I did not separately re-count them.
- **E2E** (`tests/e2e`, 63 tests, Chromium, isolated stack on :3100 with its own PostgreSQL :54322, simulation provider): agents CRUD, auth, tasks and Kanban, workflow Studio, mission launch and live events, governance (approve, reject, hash mismatch, duplicate decision, budget breach and increase), replay purity (event count unchanged, no mutating request), audit filters, memory, keyboard operation, 390 px layout without horizontal overflow on 13 routes, and a type-to-confirm demo reset.

## Failures and fixes along the way (not hidden)

| Observation | Outcome |
|---|---|
| First full E2E run: 40 passed, 23 failed *(agent-reported)* | product bugs fixed (focus lost after closing dialogs; command-palette "Create task/agent" only navigated; palette search missed its own labels) and test-side issues fixed (17 layout failures were test-side); later runs 57/63, 63/63, then two single flaky failures fixed, then 63/63 twice *(agent-reported)* |
| In my own final E2E run before the last fix: 62 passed, **1 failed** (agent inspector overlay intercepted a click) | real UX defect: the floating inspector covered the 2D diagram on narrow panels. Fixed (inspector is in-flow below the scene unless the panel is wide). Re-ran: 63/63 |
| E2E teardown printed a dumped `pg` client object | root cause: the connection pool had no `'error'` listener, so a dropped idle connection would crash the process. Fixed in `packages/database/src/client.ts`; regression test `tests/integration/db-pool-resilience.test.ts` **failed before the fix and passes after** |
| `/demo` logged a React hydration mismatch under reduced motion | fixed (identical initial animation state on server and client); re-checked clean |
| `npm run typecheck` previously checked nothing (`tsc -b` with no references) and `apps/web` failed on stale `.next/types` | typecheck now runs each workspace; `apps/web/tsconfig.check.json` excludes generated types |
| No ESLint config existed | added; 20 initial errors resolved; later 5 errors in new scripts fixed |
| `npm start` referenced a missing `scripts/start.ts` | created |
| `docker-compose.yml` defaulted to a token that production refuses | token now required |
| Security review *(agent-reported)* | NUL byte in model output broke the persisting transaction (run stuck "running"), oversized tool names stored, NUL/out-of-encoding input returned 500, embedded cluster created as WIN1252, cross-workspace `allowedAgentIds`, spoofable left-most `X-Forwarded-For` — all fixed with tests |
| Other bugs found by QA agents *(agent-reported)* | `sanitizePayload` redacted token **counts**; preflight and run deep links pointed at wrong routes; unmount-a-root error and a 3D-to-2D toggle that stuck in 2D (drei `Html` labels, GL context loss handling); several layout defects at 1024/390 px |
| An independent documentation audit (4 read-only auditors, ~200 claims) | 16 inaccuracies found in my docs (for example the budget-reserve mechanism, notifications UI, rate-limit coverage); all corrected |
| QA agents failed on machine overload (3 of 6 failed, one blocked) | stack restarted on a fresh UTF8 database, agents re-run, remaining visual QA done by me against a production build |

## Performance (indicative only)

See [PERFORMANCE_NOTES.md](PERFORMANCE_NOTES.md). *(agent-reported, measured under heavy contention)*: constellation about 52–56 FPS on an integrated AMD Vega 8 GPU with 56 draw calls and ~11.6k triangles; a `market-intelligence` simulated run took 6.3 s on a quiet machine and 20–24 s under load; the runs-list and events queries took 1.45 ms and 0.60 ms on a small dataset. The API latency percentiles from the first attempt were dominated by dev-server stalls and are not quoted here. **No load test was run.**

## Not verified (read this)

- **Live provider against a real endpoint:** never called. It was exercised only against a local fake server.
- **Docker Compose:** never run (no Docker on this machine).
- **Worker killed mid-run on the full stack:** lease-expiry and resume are covered by integration tests; a manual kill-and-restart drill was not performed in the final audit.
- **CSV download in a browser**, the workflow **import dialog** end to end, **real pointer drag** on the Kanban board (E2E uses synthetic drag events), the Memory entry drawer after the last UI changes, and the reassign **success** path in a browser.
- The **write** rate limiter has no test; login, auth-failure and read limiters do.
- Behaviour under real multi-user load, hostile multi-tenant use, and a real model's resistance to prompt injection (proven only against obedient fake providers).
- Accessibility was checked by keyboard E2E and aria-label inspection only; no screen-reader or automated axe audit was run.

## How to reproduce

```powershell
npm run typecheck
npx eslint .
npm test
npm run build
npx playwright test          # builds its own production bundle and isolated stack; first run takes several minutes
node scripts/screenshots.mjs # against a running production server (set NEXORA_ACCESS_TOKEN to match)
```
