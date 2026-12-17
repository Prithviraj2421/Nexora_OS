# Deployment

Three processes and one database (the free setup at the end collapses web and worker into one service): the **web app** (Next.js, UI + REST + SSE), the **worker** (queue consumer + scheduler tick) and **PostgreSQL**. The web app and the worker share nothing but the database, so they can be scaled and restarted independently; a worker that dies mid-step is recovered through lease expiry.

## What has and has not been verified

| Path | Status |
|---|---|
| Windows, `npm run dev` (embedded PostgreSQL) | developed and tested here |
| Windows, `npm run build` + `npm start` (production mode, embedded PostgreSQL) | built and run here; all 20 screens captured against it; the E2E suite runs against a production build |
| `docker compose up --build` | **never run** (no Docker on the development machine). Files are provided and reviewed, not tested |
| Cloud hosting, TLS, reverse proxy, backups | not done; guidance only |
| Render + Neon free-tier Blueprint (`render.yaml`) | **written, never deployed**; the start script was smoke-tested locally only (see the free-deployment section) |

## Local production-style run (tested)

```powershell
npm install
npm run build
$env:NEXORA_ACCESS_TOKEN = "choose-a-long-random-string"
$env:NEXORA_COOKIE_SECURE = "0"     # plain http on localhost only; remove behind TLS
npm start
```

`npm start` (`scripts/start.ts`) makes sure a PostgreSQL is reachable (starting the embedded one if nothing listens on `DATABASE_URL`'s port), applies migrations, seeds the demo company **only if the workspace does not exist**, then starts `next start` and the worker.

In production mode the server **refuses to authenticate with the default token** (`change-me-demo-token` or empty): every authenticated request returns `503 AUTH_NOT_CONFIGURED`. This is deliberate.

## Docker Compose (provided, untested)

```powershell
$env:NEXORA_ACCESS_TOKEN = "choose-a-long-random-string"
docker compose up --build
```

Services: `db` (postgres:17-alpine, volume `nexora-pg`), `migrate` (runs `npm run db:migrate` and `db:seed`, then exits), `web` (`next start`, port 3000) and `worker`. Compose fails fast if `NEXORA_ACCESS_TOKEN` is unset. `NEXORA_COOKIE_SECURE` defaults to `0` because the compose file serves plain http; set it to `1` once TLS terminates in front of the web service.

Caveats: the Dockerfile uses `node:22-alpine` while development used Node 24; one image serves all three roles by command override; the `db` port is published on the host (`54320`) for convenience and should be removed for anything but local use.

## Environment

See the table in the README. Required for production: `DATABASE_URL`, a non-default `NEXORA_ACCESS_TOKEN`. Optional: `OPENAI_API_KEY` (read by the web and worker processes only), `NEXORA_TRUST_PROXY=1` when behind exactly one trusted reverse proxy that appends `X-Forwarded-For`.

**Live provider.** The web app and the worker each read their own environment. If the key is only set for one of them, live runs fail with `PROVIDER_UNAVAILABLE` and never fall back to simulation. The live provider has not been verified against a real endpoint (Settings shows "Not verified" until a real call succeeds).

## Database

- Migrations: `drizzle/0000_init.sql` (generated) and `drizzle/0001_invariants.sql` (hand-written triggers, checks, indexes). `/api/health` reports applied versus expected migration count.
- `npm run db:seed -- --reset` restores pristine demo data. `POST /api/demo/reset` does the same and requires type-to-confirm in the UI; it is intended for demo environments only.
- A WIN1252 cluster created by an early version of the embedded launcher cannot store non-Latin text. New clusters are created as UTF8; recreate an old `.pgdata/dev` directory (delete it and re-run `npm run dev`) to pick that up.
- Back up with standard PostgreSQL tooling (`pg_dump`). The event log is append-only; do not truncate it.

## Public demo without a token (open demo mode)

For a short-lived public demo (for example a tunnel to your own machine) set `NEXORA_OPEN_DEMO=1` next to a non-default `NEXORA_ACCESS_TOKEN`. The sign-in page then shows an "Enter the demo" button and visitors need no token. This gives every visitor full operator access; read [SECURITY.md](SECURITY.md#open-demo-mode-opt-in-public-demos-only) before using it, and do not combine it with a live provider key.

## Hardening checklist before exposing it

1. Put it behind TLS; set `NEXORA_COOKIE_SECURE=1`.
2. Use a long random `NEXORA_ACCESS_TOKEN`; remember it is a single shared operator credential, not per-user auth.
3. Add a Content-Security-Policy at the proxy (the app sets nosniff, frame-deny, referrer and permissions policies only).
4. Do not publish the PostgreSQL port.
5. Remove or protect the `/lab/*` development pages if you do not want them reachable.
6. Read [SECURITY.md](SECURITY.md), especially the limitations section.

## Free deployment: Render + Neon (Blueprint provided, NOT yet deployed)

Everything here is intended to cost nothing, but it is a **demo-grade** setup, and **nobody has deployed it yet**. The Render and Neon free-tier facts below come from memory of their documentation and may have changed: confirm them at render.com/docs and neon.tech/docs before relying on them. [`render.yaml`](../render.yaml) was written from Render's Blueprint format and this repo's scripts, so the first deploy is the test.

Why this shape: Render's free plan has no background workers and its free PostgreSQL expires, so the database is an external free **Neon** Postgres and the web app and the worker run together in **one free Render web service** ([`scripts/start-free.ts`](../scripts/start-free.ts): migrate, idempotent seed, then web + worker; if either process dies the service exits and Render restarts it).

Steps:

1. **Neon:** create a free project at neon.tech, then copy the **direct** (non-pooled) connection string (confirm its format in the Neon console; it normally ends in `?sslmode=require`). The app only uses transaction-scoped advisory locks (`pg_advisory_xact_lock`) and `FOR UPDATE` row locks, which should also work through a transaction-mode pooler, but that was not tested, so use the direct host. The installed `pg` logs a deprecation warning about `sslmode=require` semantics at start-up; it is harmless against Neon.
2. **GitHub:** the repository must contain `render.yaml` (push first).
3. **Render:** New, Blueprint, select the repository. When prompted for `DATABASE_URL`, paste the Neon string. Apply.
4. **Sign in:** open the service's Environment tab and copy the generated `NEXORA_ACCESS_TOKEN`. There is no preset password: that generated value is the access token the login page asks for. Anyone with access to your Render dashboard can read it. The default demo token `change-me-demo-token` only works locally; production refuses it.

What to expect (these are properties of the free tiers, not bugs):

- **Cold starts.** A free web service sleeps after about 15 minutes without traffic and takes tens of seconds to wake. The worker and scheduler run inside it, so **nothing executes and no schedule fires while it sleeps**. Queued work is stored in PostgreSQL and resumes after the wake-up; a run in flight when the service sleeps is designed to be recovered through lease expiry (worker restart recovery has integration tests; it was not drilled on Render, and an interrupted job consumes one retry attempt). Every wake re-runs migrate and the seed check before the port opens, and Neon free compute also suspends when idle, so the first query after a pause is slow.
- **Runtime memory.** The container runs the worker and `next start` as two Node processes with heap caps of 160 MB and 220 MB (set in `scripts/start-free.ts`). That fits 512 MB only on paper and was not measured on Render. If the service is OOM-killed it restarts in a loop.
- **Build memory (main risk).** A free instance has 512 MB RAM and `next build` is memory hungry; the build command caps Node's heap at 400 MB, which may still fail. If the build is killed, the options are a paid instance for the build or building the image elsewhere (for example with the provided `Dockerfile`, which has also never been run).
- **Run time.** Free instance hours are limited per month and Neon's free tier has storage and compute limits; check both providers' current terms.
- **"Reset demo data" fails.** It needs a PostgreSQL superuser (`session_replication_role = replica`); Neon and Render do not give you one, so the API is expected to answer 409 `DEMO_RESET_PRIVILEGE` (confirm the role in Neon if you need it). Everything else works.
- **Simulation provider only.** The live OpenAI provider has never been called against a real endpoint. `NEXORA_PROVIDER` is informational; to try live, add `OPENAI_API_KEY` and pick it in Settings.
- Migrations run on every start; keep them forward-only. Single shared token, no per-user accounts, no CSP header (see the checklist above).
