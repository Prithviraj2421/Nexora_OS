# NEXORA OS security model

This document describes what the API layer (`apps/web/src/lib/server/**`, `apps/web/src/app/api/**`) actually does, and what it does not. NEXORA OS is a local, single-operator system; it is **not** hardened for hostile multi-tenant or internet-facing use.

## Trust model

- One workspace, one shared operator access token. Anyone holding `NEXORA_ACCESS_TOKEN` is a full operator.
- Everything produced by an agent or model (text, tool arguments, memory content, workflow graphs it suggests) is **untrusted data**. It never selects tools outside the agent's allowlist and never grants permissions.
- The API process never executes agent work; it writes rows and jobs. The worker executes.

## Controls implemented

| Control | Where |
|---|---|
| Authentication: HMAC-signed stateless session cookie (`nexora_session`, HttpOnly, SameSite=Lax, Secure in production, 12 h TTL) or `x-nexora-token`; token compared via SHA-256 digests + `timingSafeEqual`; the signing key is derived from the token (`HMAC(token, label)`), so rotating the token invalidates all sessions | `lib/server/auth.ts`, `with-api.ts` |
| Production refuses to authenticate when `NEXORA_ACCESS_TOKEN` is unset or the documented default (`503 AUTH_NOT_CONFIGURED`); in development the default token works and `/api/settings` shows a warning | `env.ts`, `handlers/settings.ts` |
| CSRF: double-submit (`x-nexora-csrf` == `nexora_csrf` cookie == value derived from the session) on cookie-authenticated mutations, plus `Origin` check | `with-api.ts`, `auth.ts` |
| Rate limiting in PostgreSQL (`rate_limit_hits`, atomic upsert): generic read/write buckets, a strict login bucket, and a failed-token lockout that also blocks the correct token while locked (no guessing around the throttle) | `rate-limit.ts`, `with-api.ts`, `handlers/auth.ts` |
| Input validation: zod on every body/query (strict objects, bounded sizes, JSON-only, body size cap); malformed ids are 404 | `schemas.ts`, `with-api.ts`, `http.ts` |
| Error mapping: typed errors and database constraint violations become stable 4xx codes; unknown errors are a generic 500 with only a request id (stack/SQL are logged server-side, never returned) | `errors.ts` |
| Approvals: `decideApproval` needs a pending, unexpired approval and an `actionHash` equal to the stored SHA-256 of `{kind, runId, stepId, tool, params}` (`409 HASH_MISMATCH` otherwise); decisions are immutable (database trigger); a sensitive tool runs only with an approved, hash-matching, unconsumed approval (enforced in the orchestration/policy engines, not in the UI). Rejected means never executed. | `handlers/approvals.ts` -> `@nexora/policy-engine`, `@nexora/orchestration` |
| Approval previews are computed from the hash-bound stored parameters, so what the operator sees is what would run | `handlers/approvals.ts` |
| Budget firewall: the API starts runs/increases through the budget engine; limits change only through an approved `budget_increase` approval. Money is integer µUSD. | `handlers/budgets.ts`, `@nexora/budget-engine` |
| Secret hygiene: `sanitizePayload` on events/logs/SSE (applied again at read time, because rows can be inserted raw), secrets are never put in settings output (`liveConfigured` is a boolean), CSV export defuses formula injection | `dto.ts`, `handlers/events.ts`, `handlers/settings.ts`, `handlers/reports.ts` |
| No arbitrary shell/filesystem/SQL for agents: the tool registry is the only capability surface (`GET /api/tools`); the API exposes no code-execution endpoint | `@nexora/agents` |
| Live provider honesty: switching to live without a key is a 409, never a silent fallback; `liveVerified` is true only when the ledger proves a real call; demos always run on the simulation provider | `handlers/settings.ts`, `handlers/demo.ts` |
| Demo reset needs the literal confirmation string and touches seeded data only | `handlers/demo.ts`, `@nexora/demo` |
| Response headers: `cache-control: no-store`, `nosniff`, request id on every response | `with-api.ts` |
| Tenant scoping: every query filters by the resolved workspace; foreign ids are 404; ids smuggled into request bodies (workflow, agent, task, memory `allowedAgentIds`, graph `agentId`) are refused. Proven against a second, fully populated workspace (REST, filters, search, SSE) | `handlers/*`, `handlers/memory.ts` |
| Untrusted model output is normalised at the trust boundary: strict action schema, tool name bounded to 120 chars, NUL characters stripped (PostgreSQL cannot store them) before anything is persisted | `execute-step.ts`, `util.ts` (`stripNul`) |
| NUL characters in query strings / JSON bodies are a clean 400; PostgreSQL errors for untranslatable characters, invalid byte sequences, over-long values and out-of-range numbers map to 400 `INVALID_INPUT`, never 500 | `with-api.ts` (`containsNul`), `errors.ts` |
| Exact-value secret scrubbing on every API DTO: the configured access token, `OPENAI_API_KEY` and the database password are removed from any payload even when stored under an innocuous key or in free text (in addition to the shape-based `sanitizePayload`, which now also covers `passwd`/`pwd`/`private_key`/`cookie` keys and JWT / AWS / GitHub token shapes) | `lib/server/sanitize.ts`, `packages/contracts/src/events.ts` |
| Embedded PostgreSQL clusters and test databases are created with UTF8 encoding | `packages/database/src/embedded.ts`, `tests/helpers/testdb.ts` |

## Limitations (read these)

- **Single shared token, no per-user identity or RBAC.** There are no roles; every authenticated caller can approve anything. The audit label for decisions is the generic principal label (`operator`), not a person.
- **Sessions are stateless and cannot be revoked individually.** Logout only clears cookies in the browser; to revoke all sessions rotate `NEXORA_ACCESS_TOKEN`. The token doubles as the signing secret root.
- **Single workspace.** Multi-tenant isolation has not been designed or tested.
- **No TLS termination.** Serve behind a TLS-terminating reverse proxy for anything beyond localhost, and set `NEXORA_TRUST_PROXY=1` only when that proxy sets `X-Forwarded-For` truthfully; otherwise all clients share one rate-limit bucket (`shared`), and a client can lock out the others by failing authentication. With trust enabled the **right-most** `X-Forwarded-For` entry is used (the one a proxy appends; everything to its left is client-controlled), so a client cannot mint a new rate-limit identity per request by sending its own header; a client that can reach the app directly (bypassing the proxy) can still spoof it, so only enable this behind a proxy that is the sole path to the app.
- **Rate limiter scope.** A fixed-window counter per client key in the database: a brake against brute force and runaway scripts, not DDoS protection. It adds a database write per request. Heavy read bursts (for example the SSE polling, which is deliberately not counted) are bounded only by the connection pool.
- **Embedded PostgreSQL** (default in development) is a convenience: no authentication hardening, no backups, no TLS. Use a managed PostgreSQL for anything real. Demo reset requires a superuser.
- **The email outbox is simulated.** `send_external_email` writes a local `outbox_email` artifact; nothing is delivered. The same holds for report publication and data export (local artifacts only).
- **Prompt-injection mitigation is partial.** Model output cannot add tools, approve actions or change budgets, and sensitive tools need hash-bound approval, but a model can still produce misleading content that a human then approves. Approval previews show exactly what will run; they cannot judge intent. Memory entries written by agents are untrusted and are shown as data.
- **Task, agent and workflow CRUD is not written to the event log** (the contracts have no event types for them); changes to settings are recorded as notifications and server logs only. Run/approval/budget activity is fully evented.
- **Live provider settings are per process.** The API's `providerMode` is stored in the workspace row, but the worker reads its own environment (`OPENAI_API_KEY`); a mismatch fails live runs with `PROVIDER_UNAVAILABLE` rather than falling back.
- **The `tool_calls` guard trigger is narrower than the application check.** `nexora_toolcall_guard` verifies only that the linked approval is `approved` and that its `action_hash` matches; it does not verify the approval's `kind` or that it is unconsumed (`consumed_at`). Those two checks are enforced in application code. Tightening the trigger needs a new migration (not added, because `/api/health` compares applied migrations on live stacks). Anyone with raw database write access is outside the trust model.
- **Cost figures for live providers are estimates** until the provider reports usage; simulated cost is explicitly not billed.
- The SSE stream is capped at 15 minutes per connection, so a long-lived revoked session ends at its next reconnect; the session is re-validated then.
- No Next.js `proxy`/middleware layer is installed (outside the API ownership): authentication is enforced per route handler, not at the edge. Pages are not protected by the API layer (they are static shells that call the API).
- No SBOM or continuous dependency scanning. A one-off `npm audit` on 2026-12-17 reported **4 moderate** findings, all one chain: `drizzle-kit` (a dev-time migration generator) → `@esbuild-kit/*` → `esbuild <= 0.24.2` (GHSA-67mh-4wv8-2f99: a website can send requests to a running esbuild *development server* and read the response). It is not in the web, worker or production path and no esbuild dev server is started by this project; the only offered fix is a breaking downgrade of drizzle-kit, which was not applied. Re-run `npm audit` before any release. Page routes get `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: same-origin` and a restrictive `Permissions-Policy` from `apps/web/next.config.ts`; there is **no Content-Security-Policy** (Next.js inline scripts and the 3D scene would need a nonce-based policy that has not been designed). XSS defence therefore rests on output encoding (see below), not on CSP.

## Open demo mode (opt-in, public demos only)

`NEXORA_OPEN_DEMO=1` makes the login page offer a one-click "Enter the demo" button (`POST /api/auth/login` with `{ "demo": true }`) that issues a normal session **without an access token**. It is **off by default**; without it the server answers 403 `DEMO_ACCESS_DISABLED`. Consequences to understand before turning it on:

- **Anyone who can reach the URL gets full operator access**: they can run, cancel and approve work, edit agents, budgets and memory, and use "Reset demo data" where it works. There is no per-user identity. Use it only for a throwaway demo, never with real data or a live provider key (a visitor could spend your model budget up to the configured caps).
- `NEXORA_ACCESS_TOKEN` must still be set to a non-default value: it signs the session cookies. Token sign-in and the `X-Nexora-Token` API header keep working unchanged.
- The login throttle still applies. Sessions are the usual 12 hours and cannot be revoked server-side; stop the server or rotate the token to cut everyone off.
- Covered by integration tests (refused unless opted in; ambiguous bodies rejected). Not covered: abuse by many anonymous visitors at once.

## Configuration reference

| Variable | Meaning |
|---|---|
| `NEXORA_ACCESS_TOKEN` | Shared operator token (required in production). |
| `NEXORA_WORKSPACE_SLUG` | Workspace slug (default `asteriq`). |
| `NEXORA_SESSION_TTL_MIN` | Session lifetime in minutes (default 720). |
| `NEXORA_COOKIE_SECURE` | Override the `Secure` cookie flag (defaults to on in production). |
| `NEXORA_TRUST_PROXY` | `1` to derive the client key from `X-Forwarded-For`. |
| `NEXORA_RATE_LIMIT_{READ,WRITE,LOGIN,AUTHFAIL}_PER_MIN` | Rate limit overrides. |
| `NEXORA_SSE_{POLL,HEARTBEAT,MAX}_MS` | SSE timings (defaults 500 / 15000 / 900000). |
| `OPENAI_API_KEY` | Enables live mode; never returned or logged. |

## Adversarial review and security test suite

An adversarial review of the whole platform was run as a test suite against real PostgreSQL, the real orchestration engine and the real route handlers (the route table is discovered from `apps/web/src/app/api/**/route.ts`, so a new route cannot silently skip the CSRF/authentication checks). Models are treated as **fully compromised**: the fake providers obey every injected instruction.

| Suite | What it proves |
|---|---|
| `tests/integration/security/injection.test.ts` (A) | poisoned memory / upstream output / fake approval text and forged delimiters reach the model only as wrapped, defanged data; an obeyed injection cannot run a tool outside the allowlist (`TOOL_CALL_DENIED`, no approval created); hostile or unknown tool names, schema-invalid input and over-long names are refused; a gated tool requested by a malicious provider becomes a pending approval with schema-stripped params and runs only after a human approves, with exactly the stored operation; tampering with the stored call after approval makes the worker refuse; agent loops are cut at `maxIterations` |
| `tests/integration/security/approvals.test.ts` (B) | decision replay and conflicting/concurrent decisions (one winner), reject is final (service **and** DB trigger), re-request after reject creates a new pending approval, approve-vs-cancel races, approval id with another approval's/mangled hash (`HASH_MISMATCH`), exactly-once execution with concurrent resume jobs and two workers, `consumeApproval` compare-and-swap, expiry, a budget-increase approval cannot authorise a tool and a tool approval cannot raise a budget, workspace policy cannot switch off the gate for sensitive tools |
| `tests/integration/security/budget.test.ts` (C) | 10 runs racing one agent budget (only reservations that fit reach the provider), 40 parallel raw reservations against a budget that holds 7 (exactly 7 succeed), settle clamping, hostile token/amount numbers refused by the engine, idempotent settle/release, cancellation while a call is in flight releases the hold, `budgets_cap` / `budgets_nonneg` / append-only ledger via raw SQL |
| `tests/integration/security/api-auth.test.ts` (D) | 401 on every non-public route, cookie forgery (signature, expiry, nonce, arity, rotation), header-token variants, CSRF double-submit + Origin on **every** mutating route, no side effects when CSRF fails, mass assignment (`id`, `workspaceId`, `status`, `runId`, `decidedBy`, `consumedAt` ignored or rejected), `X-Forwarded-For` handling |
| `tests/integration/security/api-data.test.ts` (D, F) | second workspace: every read 404s, every mutation is refused and leaves the rival rows byte-identical, foreign ids in bodies are refused, lists/search/filters/overview/budgets/SSE never contain rival data; ~4,000 hostile query-string combinations (SQL metacharacters, LIKE wildcards, NUL, unicode, huge values) across all list routes never produce a 5xx; malformed/oversized/wrong-type/deeply nested/`__proto__` bodies; path-traversal strings in every `[id]`/`[key]`/`[action]` segment; every GET route, SSE and the server log are scanned for the access token, the live key and the database URL; pagination caps; graph/import limits; agent bounds; hostile budget numbers; login and token-failure lockout, per-client buckets behind a trusted proxy |
| `tests/unit/security/xss.test.ts` (E) | the safe Markdown renderer and `JsonView` (the only `dangerouslySetInnerHTML` in the web app; it escapes before tinting) render `<script>`, `onerror`, `javascript:`/`data:`/`vbscript:` links, attribute-breaking URLs and pathological input inert (react-dom/server) |
| `tests/unit/security/hardening.test.ts` | `sanitizePayload` bypass attempts, exact-value secret scrubbing, NUL helpers |

### Findings

| # | Severity | Finding and evidence | Status |
|---|---|---|---|
| 1 | Medium | **A NUL character (U+0000) anywhere in model output (tool name, tool input, final text) broke the persisting transaction** (PostgreSQL cannot store it). The step's job failed and was retried; the run was left `running` (observed: 4 of 12 hostile tool calls processed, run status `running`). A compromised or buggy model could wedge a run. | **Fixed** — `stripNul` at the action boundary (`packages/orchestration/src/execute-step.ts`, `util.ts`); regression in `injection.test.ts` and `hardening.test.ts`. Note: a stripped name may coincide with a real tool name; that call still goes through the allowlist and approval, so it grants nothing. |
| 2 | Low | A model-chosen tool name was stored and evented unbounded (a 5,000-character name was persisted). | **Fixed** — clipped to 120 characters before storage. |
| 3 | Medium | **NUL characters in API query strings and JSON bodies, and characters the database encoding cannot store, surfaced as `500 INTERNAL`** (observed: `GET /api/runs?trigger=%E2%80%A8` -> 500, `character with byte sequence 0xe2 0x80 0xa8 ... has no equivalent in encoding "WIN1252"`). | **Fixed** — `containsNul` gives a clean 400; PostgreSQL errors 22021/22P05/22P06/22001/22003 map to 400 `INVALID_INPUT`. |
| 4 | Medium | **The embedded PostgreSQL cluster was created with the Windows ANSI encoding (`WIN1252`)**; verified read-only on the running dev database. Any text outside Windows-1252 (emoji, CJK, Devanagari) cannot be stored or searched: legitimate content fails, and it is the root cause of finding 3's 500. | **Fixed for new clusters** (`initdb --encoding=UTF8`, `create database ... encoding 'UTF8' template template0`, same in the test helper). **The existing dev data directory is still WIN1252**: it was not touched because the running stack must not be restarted by this review; recreate it (see DEPLOYMENT.md, section Database). Characters outside Windows-1252 now return a clean 400 instead of 500. |
| 5 | Low | `allowedAgentIds` on memory create/update accepted agent ids from **another workspace** (or unknown ids): a dangling cross-tenant reference (no data was readable through it). | **Fixed** — 400 unless every id is an agent of the workspace. |
| 6 | Medium when `NEXORA_TRUST_PROXY=1` | The client key used the **left-most** `X-Forwarded-For` entry, which a client controls: rotating the header gave a fresh login/failed-token budget per request and defeated the throttle. | **Fixed** — the right-most (proxy-appended) entry is used; tested. Direct clients that bypass the proxy can still spoof it (documented). |
| 7 | Low | `sanitizePayload` was shape-based only: the configured access token, a provider key without the `sk-` prefix or the database password would pass through an event/DTO payload stored under an innocuous key. Not reproduced through the product (nothing writes those values into events); found by review. | **Hardened** — exact-value scrubbing of the process's own secrets on every DTO (`lib/server/sanitize.ts`), plus extra key names (`passwd`, `pwd`, `private_key`, `cookie`) and value shapes (JWT, AWS, GitHub tokens). |
| 8 | Info | Login lockout bucket is shared by all clients when no trusted proxy is configured: a noisy client can lock everyone out of `POST /api/auth/login` for the rest of the minute. Failed header-token attempts lock only the header-token path, never an existing cookie session (tested). | **Accepted limitation, deliberately not "improved"**: keying by IP+User-Agent when no proxy is trusted would use attacker-controlled values and let a brute-forcer rotate them to defeat the throttle (tested: rotating `User-Agent`/`X-Forwarded-For` does **not** create a fresh budget). Behind a trusted proxy the buckets are per real client. |
| 9 | Info | DB trigger on `tool_calls` does not check approval `kind` / `consumed_at` (see the Limitations bullet on the guard trigger). Application layer enforces both. | Accepted (needs a migration; DB write access is outside the trust model). |
| 10 | Info | Budget limits accept any positive safe integer (up to 2^53-1 µUSD); fractional, negative, NaN, string, `null`, `>= 2^53` are rejected at every budget-carrying route. There is no business-level ceiling. | Accepted. |
| 11 | Info | The previous text of this document said page routes had no security headers; `next.config.ts` sets `nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy`. There is still no CSP. | Document corrected. |

Things that were attacked and held (no finding): approval hash binding and immutability (also via raw SQL), single execution under concurrent resume/worker races, `consumeApproval` CAS, the budget cap under racing reservations and via raw SQL, cross-workspace reads/writes/SSE, CSRF on every mutating route, cookie forgery and rotation, SQL injection through every list parameter, prototype pollution via JSON keys, path traversal in path parameters, secret leakage in responses/SSE/logs, XSS in the Markdown renderer.

### Not covered / not claimed

- Multi-tenant isolation is proven for the single-workspace API against a second workspace in the same database; there is no per-tenant authentication, so this is not a statement about a hostile multi-tenant deployment.
- No fuzzing of the Next.js page layer, no browser-level XSS test (the renderer is tested through `react-dom/server`), no CSP.
- No test against a live OpenAI response; prompt-injection resistance is proven against obedient fake providers, which is the strongest assumption but not a measurement of any real model's behaviour.
- Denial of service is bounded (body size, pagination, graph size, loop iterations, job attempts, rate limits) but not load-tested.
