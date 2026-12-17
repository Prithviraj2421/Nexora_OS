# Requirement matrix

Status of every area of the brief. **Evidence** says how it was verified. "Tests" means automated tests that were run and passed (counts are in [TEST_REPORT.md](TEST_REPORT.md)); "browser" means it was exercised in a real browser by an agent or by me; "not verified" means exactly that.

Legend: ✅ done and verified as stated · 🟡 done with a stated gap · ❌ not done.

## P0, mandatory

| # | Requirement | Status | Evidence / gap |
|---|---|---|---|
| 1 | Agent Registry (create, edit, clone, disable, archive, capabilities, tool permissions, per-agent budget, health/metrics computed from records) | ✅ | tests; E2E (create, validation, duplicate name, edit, clone, archive, disable/activate) |
| 2 | Exactly 5 Asteriq agents (Nexus, Atlas, Vector, Scribe, Sentinel) and exactly 20 sample tasks | ✅ | seed integration tests assert counts |
| 3 | Task management: Kanban + table, validated state machine, dependencies without cycles, search/filter | ✅ | DB triggers + tests; E2E (move, legal/illegal transitions, search). Kanban drag-and-drop logic is exercised with **synthetic** HTML5 drag events (`dispatchEvent`); a real pointer drag on the board was not automated. Table-view interactions less so |
| 4 | Manager routing with explainable deterministic scoring | ✅ | unit tests; E2E checks the explanation; UI wording fixed so a preview says "Would assign". A backend explanation string can contain an empty `()` that the UI strips |
| 5 | Orchestration engine: DAG, parallel, conditional, handoffs, checkpoints, retries, cancel, resume, idempotency | ✅ | integration tests on real PostgreSQL incl. two-worker exactly-once and restart/lease tests; scenarios smoke-run via API and worker |
| 6 | Restart-safe | ✅ | lease-expiry and resume tests. A manual kill-the-worker-mid-run drill on the full stack was **not** performed in this audit |
| 7 | Budget Firewall: integer minor-unit money, atomic reserve/settle/release, hard caps, ledger | ✅ | tests incl. 40 parallel raw reservations and 10 racing runs; DB `CHECK` backstop proven via raw SQL; E2E breach scenario |
| 8 | Budget increase request → human approval → resume | ✅ | E2E (increase requested, approved, run completes) |
| 9 | Policy engine and human approvals bound to the exact action hash; replay protection; rejected never runs | ✅ | tests incl. raw-SQL attempts; E2E (approve, reject, hash mismatch, duplicate decision) |
| 10 | Shared memory with permissions and revisions | ✅ | tests; E2E memory spec. Memory entry drawer and "new entry" dialog were not re-verified after the last UI changes |
| 11 | Typed tool sandbox (no shell/fs/SQL for agents) | ✅ | 11 typed tools, allowlist per agent; security tests (injection, allowlist bypass, NUL, oversized names) |
| 12 | Persistent scheduler (cron, missed-run policy) | ✅ | tests; browser CRUD flow |
| 13 | Live event stream (SSE) with no secrets | ✅ | tests incl. secret scans of every GET and SSE; browser |
| 14 | Mission Control and all 12 sections + Demo Playground | ✅ | built, screenshots at 4 viewports, E2E layout test (no horizontal overflow on all 13 top-level routes at 390 px) |
| 15 | Seed data: 3 multi-agent scenarios, 2 approval scenarios, budget breach, transient failure | ✅ | 8 scenarios run through the API; outcomes in the README table |
| 16 | Deterministic simulation provider, clearly labelled; optional OpenAI-compatible live provider | 🟡 | simulation ✅. Live provider tested **only against a local fake server**; never against a real endpoint; UI says "Not verified" |
| 17 | No silent live→simulation fallback | ✅ | tests; `PROVIDER_UNAVAILABLE` |
| 18 | Auth, CSRF, rate limiting, security headers | 🟡 | single shared token, CSRF double-submit (tested on every mutating route), DB-backed rate limits (tests cover login throttling, the auth-failure lockout and the read limiter; the **write limiter is not tested**). No per-user accounts; no CSP |
| 19 | Honest metrics: nothing fabricated | ✅ | Reports computed from stored records; simulated cost labelled; seeded states limited to ones that are truthful without a worker |
| 20 | Demo-only reset with confirmation | ✅ | E2E (type-to-confirm; created records survive per spec; a scenario starts again afterwards) |
| 21 | Postgres + ORM, persistent job queue, worker | ✅ | Drizzle + `jobs` table; deviation from pg-boss documented |
| 22 | Windows support | ✅ | everything developed and run on Windows 11 |
| 23 | Docker Compose | 🟡 | files present and corrected for the production token rule; **never run** |
| 24 | Typecheck, lint, unit, integration, E2E, build | ✅ | see TEST_REPORT.md |

## P1, signature features

| Requirement | Status | Evidence / gap |
|---|---|---|
| Agent Constellation (R3F digital twin driven only by real events; 2D accessible fallback) | 🟡 | works in browser; 3D/2D toggle bug fixed; renders with and without WebGL. Status caption can overlap an agent label on some angles |
| Visual Workflow Studio (React Flow): validate, preflight, save versions, import/export JSON | 🟡 | E2E (build, save as v2, reload, invalid connections, duplicate/archive). Import dialog end to end not E2E-tested. Graph renders small for long chains on narrow canvases |
| Time-Machine Replay never re-executes side effects | ✅ | E2E asserts event count unchanged and no mutating requests; reducer is pure |
| Mission Preflight (cost forecast, approvals, missing inputs, graph issues) | ✅ | tests; used in the UI before runs |
| Natural-language workflow generator | 🟡 | deterministic keyword/template generator (no model call), never creates a run. It is not an LLM planner |
| Agent recovery | 🟡 | retry and reassign (reassign refused when the replacement lacks required tool permissions). No "skip" action. Reassign **success** path not seen in a browser |
| Weekly report with CSV export | 🟡 | report ✅ (browser); CSV endpoint and print view tested via API; file download in a browser not verified |
| Team templates | 🟡 | catalog and install exist; **install returns 409 in the seeded workspace** (name collisions with seeded agents) |

## P2, extras

| Extra | Status |
|---|---|
| Command palette (Ctrl+K) | ✅ E2E; fixed "Create task/agent" to open the form and search to match labels |
| Keyboard operation, focus return after dialogs | ✅ E2E keyboard spec; fixed focus loss after closing dialogs |
| Reduced-motion support | ✅ honoured by the 3D scene and animations; a hydration mismatch on `/demo` under reduced motion was found and fixed |
| Print view for the report | ✅ route builds; visual check limited |
| Notifications | 🟡 API only (list, mark read, read-all); there is **no bell or notification UI** |

## Documentation and delivery

| Item | Status |
|---|---|
| README, ARCHITECTURE, API, SECURITY, DESIGN_SYSTEM, DEMO_DATA, PERFORMANCE_NOTES | ✅ present |
| TEST_REPORT (measured numbers only), DEMO_GUIDE, REQUIREMENT_MATRIX, DEPLOYMENT, CONTRACTS, BUILD_PLAN, THIRD_PARTY_LICENSES | ✅ present |
| Screenshots at 1440×900, 1920×1080, 1024×768, 390×844 | ✅ 20 captures (login + 18 screens + the 404 page) at each of the 4 viewports, from the production build (`node scripts/screenshots.mjs`) |
| Clean install from scratch audit | see TEST_REPORT.md |

## Known open issues (also in the README)

Contracts PATCH schemas re-apply defaults (API uses its own schemas); CRUD events not in the event log; no budget-limit-changed / approval-cancelled event types; shared login-throttle bucket; sessions revocable only by rotating the token; the reassign dialog lists agents the server will then refuse; Kanban "Move to…" and task-detail buttons word one status differently ("Waiting on dependency" vs "Waiting dependency"); identical run budget names make two breach runs indistinguishable in the increase-request dropdown; Docker untested; live provider untested.
