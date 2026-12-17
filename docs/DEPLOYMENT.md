# Deployment

Three processes and one database: the **web app** (Next.js, UI + REST + SSE), the **worker** (queue consumer + scheduler tick) and **PostgreSQL**. The web app and the worker share nothing but the database, so they can be scaled and restarted independently; a worker that dies mid-step is recovered through lease expiry.

## What has and has not been verified

| Path | Status |
|---|---|
| Windows, `npm run dev` (embedded PostgreSQL) | developed and tested here |
| Windows, `npm run build` + `npm start` (production mode, embedded PostgreSQL) | built and run here; all 20 screens captured against it; the E2E suite runs against a production build |
| `docker compose up --build` | **never run** (no Docker on the development machine). Files are provided and reviewed, not tested |
| Cloud hosting, TLS, reverse proxy, backups | not done; guidance only |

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

## Hardening checklist before exposing it

1. Put it behind TLS; set `NEXORA_COOKIE_SECURE=1`.
2. Use a long random `NEXORA_ACCESS_TOKEN`; remember it is a single shared operator credential, not per-user auth.
3. Add a Content-Security-Policy at the proxy (the app sets nosniff, frame-deny, referrer and permissions policies only).
4. Do not publish the PostgreSQL port.
5. Remove or protect the `/lab/*` development pages if you do not want them reachable.
6. Read [SECURITY.md](SECURITY.md), especially the limitations section.
