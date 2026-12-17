// Sequential API latency bench against a running stack (read-only GETs + one SSE time-to-first-event probe).
// node scripts/bench-api.mjs [N=50]      env: BASE (default http://localhost:3000), NEXORA_ACCESS_TOKEN
const base = process.env.BASE ?? 'http://localhost:3000';
const N = Number(process.argv[2] ?? 50);
const headers = { 'x-nexora-token': process.env.NEXORA_ACCESS_TOKEN ?? 'change-me-demo-token' };
const pct = (a, p) => { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)]; };
const fmt = (n) => n.toFixed(1);
const get = async (p) => { const t = performance.now(); const r = await fetch(base + p, { headers }); const b = await r.arrayBuffer(); return { ms: performance.now() - t, status: r.status, bytes: b.byteLength }; };

const runsRes = await (await fetch(base + '/api/runs?limit=1', { headers })).json();
const runId = (runsRes.runs ?? runsRes.items ?? [])[0]?.id;
const targets = [
  ['GET /api/overview', '/api/overview'],
  ['GET /api/runs (default page)', '/api/runs'],
  ...(runId ? [[`GET /api/runs/:id/events?limit=500`, `/api/runs/${runId}/events?limit=500`], ['GET /api/runs/:id', `/api/runs/${runId}`]] : []),
];
console.log(`bench N=${N} base=${base} ${new Date().toISOString()}`);
console.log('| endpoint | status | bytes | min ms | p50 ms | p95 ms | max ms |\n|---|---|---|---|---|---|---|');
for (const [name, path] of targets) {
  await get(path); // warm-up (not counted)
  const ms = []; let last;
  for (let i = 0; i < N; i++) { last = await get(path); ms.push(last.ms); }
  console.log(`| ${name} | ${last.status} | ${last.bytes} | ${fmt(Math.min(...ms))} | ${fmt(pct(ms, 50))} | ${fmt(pct(ms, 95))} | ${fmt(Math.max(...ms))} |`);
}
// SSE time-to-first-event (first byte of the stream body), N/5 samples
const sse = [];
for (let i = 0; i < Math.max(5, Math.round(N / 5)); i++) {
  const ac = new AbortController(); const t = performance.now();
  const r = await fetch(base + '/api/events/stream?backlog=1', { headers, signal: ac.signal });
  const rd = r.body.getReader(); await rd.read(); sse.push(performance.now() - t); ac.abort();
}
console.log(`SSE /api/events/stream first chunk (n=${sse.length}): p50 ${fmt(pct(sse, 50))} ms, p95 ${fmt(pct(sse, 95))} ms, max ${fmt(Math.max(...sse))} ms`);
