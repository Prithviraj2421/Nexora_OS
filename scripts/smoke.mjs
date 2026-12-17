// Smoke test against the running stack: node scripts/smoke.mjs <scenarioKey>
const base = process.env.BASE ?? 'http://localhost:3000';
const h = { 'x-nexora-token': process.env.NEXORA_ACCESS_TOKEN ?? 'change-me-demo-token', 'content-type': 'application/json' };
const j = async (p, o = {}) => { const r = await fetch(base + p, { ...o, headers: h }); const t = await r.json().catch(() => ({})); if (!r.ok) throw new Error(`${p} -> ${r.status} ${JSON.stringify(t)}`); return t; };
const key = process.argv[2] ?? 'market-intelligence';
const sc = await j('/api/demo/scenarios');
console.log('scenarios:', (sc.items ?? sc.scenarios ?? sc).map((s) => s.key).join(', '));
const started = await j(`/api/demo/scenarios/${key}/start`, { method: 'POST', body: '{}' });
const id = started.run?.id ?? started.runId ?? started.id;
console.log('started run', id);
let d;
for (let i = 0; i < 60; i++) {
  await new Promise((r) => setTimeout(r, 1000));
  d = await j(`/api/runs/${id}`);
  const st = d.run?.status ?? d.status;
  if (['completed', 'failed', 'cancelled', 'paused_approval', 'paused_budget'].includes(st)) break;
}
const run = d.run ?? d;
console.log('RUN STATUS:', run.status, '| cost µUSD:', run.costMicro ?? '?', '| simulated:', run.simulated);
for (const s of d.steps ?? []) console.log(' ', String(s.label).padEnd(28), s.status.padEnd(18), 'cost', s.costMicro, 'tokens', s.inputTokens, '/', s.outputTokens);
const ev = await j(`/api/runs/${id}/events?limit=500`);
const evs = ev.events ?? ev.items ?? [];
console.log('events:', evs.length, '| types:', [...new Set(evs.map((e) => e.type))].join(','));
