# Performance notes

Only measured values are listed. Nothing is extrapolated. Date of measurements: 2026-12-16/17.

## Environment (what was actually observed)
- Windows 11 Home, 8 logical CPUs, one Chrome 158 (channel `chrome`, headless, driven by Playwright), viewport 1440x900, dpr 1.
- WebGL renderer string (from `WEBGL_debug_renderer_info`, shown in the `?perf=1` readout):
  `ANGLE (AMD, AMD Radeon(TM) Vega 8 Graphics (0x000015D8) Direct3D11 vs_5_0 ps_5_0, D3D11)` => **hardware GPU (integrated AMD Vega 8), not software rendering**, in the runs below.
  (An earlier draft of this file measured `SwiftShader` software rendering at 0.7-5.6 FPS; that run used a different Chrome launch and is superseded.)
- App under test: the **Next dev server** (unoptimised, on-demand compilation) + worker + embedded PostgreSQL, **shared with other agents working at the
  same time on the same machine**. Compilation and other agents' processes caused multi-second to multi-minute stalls of every endpoint, including
  `/api/health` (observed 20-85 s). All latency numbers below are therefore "dev server under contention", not product numbers. No production build was measured.
- Dataset: seeded DB with 17 runs / 102 steps / 794 events.

## Agent Constellation (3D), `?perf=1` readout (DEV only; also `window.__nexoraPerf`)
Scene: 6 agents. Draw calls / triangles are summed over every `gl.render()` of a frame (post-processing renders several passes).

| Case | FPS (Chrome, AMD Vega 8) | Draw calls | Triangles | Geometries | Textures |
|---|---|---|---|---|---|
| Mission Control idle, settled, 12 one-second samples | 51.6 - 56.6 (typical ~56) | 56 | 11,613 | 40 | 18 |
| During a live `market-intelligence` run (49 samples) | median ~52, range 2.4 - 56.5 | 56 | 11,613 | 40 | 18 |

- The FPS dips (2.4 - 27) during the live run coincide with the dev server/other processes saturating the machine; they were not attributed to the scene
  (draw calls/triangles/geometries stayed constant, handoff particles are pooled). Do not read the minimum as a scene cost.
- Pause motion: after pausing, `__nexoraPerf.ts` stopped advancing for 6 s (no frames rendered, `frameloop=demand`); after resume it advanced again.
- `prefers-reduced-motion: reduce` (emulated): `frameloop` became `demand`, sample timestamp stopped advancing (no continuous rendering), bloom is not mounted.
  The `fps` figure in the readout then is the stale last value; it is not a measurement of the demand loop.
- No WebGL (Chrome launched with `--disable-gpu --disable-3d-apis --disable-webgl --disable-webgl2`; `getContext('webgl')` confirmed `null`):
  the panel shows "WebGL is not available in this browser. Showing the 2D view.", the "3D view" and "Reset camera" buttons are disabled, no `<canvas>`,
  the agent list, inspector (opens on selection), Pause and Follow path work, and `/agents` renders. App stays usable.
- Not measured: other GPUs, mobile devices, production build FPS.

## API latency (`node scripts/bench-api.mjs 50`, sequential, one warm-up request not counted)
Run against the contended dev server, 2026-12-16T19:20Z (the run was cut at the runs list because the dev server stalled; later endpoints were not completed):

| endpoint | bytes | min ms | p50 ms | p95 ms | max ms |
|---|---|---|---|---|---|
| GET /api/overview | 11,903 | 108.1 | 405.9 | 31,985 | 73,126 |
| GET /api/runs (default page) | 7,720 | 74.5 | 158.5 | 18,513 | 22,171 |

The p95/max values are dominated by dev-server stalls (see Environment), so they say nothing about the handlers. Quiet single requests measured with curl
at other times: `/api/overview` 0.46 s, `/api/runs` 0.16 s (dev server, includes auth + JSON). Events (limit 500) and SSE time-to-first-event were not
obtained with usable numbers; re-run `scripts/bench-api.mjs` against a quiet (preferably production-built) stack to fill these in.

## Database (read-only `EXPLAIN (ANALYZE)` against the seeded dev DB)
- Runs list query: 1.45 ms execution (planning 11 ms), uses `approvals_one_pending_per_action` index-only scan for the pending-approvals subquery;
  `workflow_runs` / `run_steps` are sequentially scanned because they have 17 / 102 rows (expected at this size).
- Events by run (`run_id = ? and seq > 0 order by seq limit 501`, 113 rows): 0.60 ms via `events_run_seq`.
- No missing index or N+1 was found at this data size; larger datasets were not measured.

## Simulated scenario completion (from stored `workflow_runs` timestamps, `started_at` -> `finished_at`)
| scenario | steps | queued -> started | run duration |
|---|---|---|---|
| market-intelligence (quiet machine) | 7 | 1.8 s | 6.3 s |
| market-intelligence (machine under load) | 7 | 1.5 - 1.9 s | 20.6 s, 24.1 s |
| transient-failure-recovery | 5 | 1.0 s | 13.3 s |

## Cancel latency (item: "paused_budget shows for ~15 s after cancel")
`scripts/cancel-probe.mjs` (polls the run every 500 ms, samples `pg_stat_activity` for lock waits / long transactions while `POST /api/runs/:id/cancel` is in flight):
- On a quiet machine: cancel HTTP 233 ms and 242 ms (paused_budget), 2.0 s including a cold route (running run).
- When the machine/dev server was saturated: 18.6 s (paused_approval), 23 - 47 s (paused_budget). In the same windows `GET /api/health` (no DB) took 16 - 55 s,
  and no lock waits were observed in `pg_stat_activity`. The delay is the Next dev server stalling (on-demand compilation / CPU contention), not a row lock.
- After every cancel (paused_budget, paused_approval, running): 0 active reservations, 0 pending approvals, 0 queued/active jobs, 0 non-terminal steps.
- Regression test: `packages/orchestration/tests/cancel-latency.int.test.ts`.
