// Cancel-latency probe against the running stack (read-only DB queries + API calls).
// node scripts/cancel-probe.mjs <scenarioKey> [waitStatus]   e.g. budget-breach paused_budget
import pg from 'pg';
const base = process.env.BASE ?? 'http://localhost:3000';
const h = { 'x-nexora-token': process.env.NEXORA_ACCESS_TOKEN ?? 'change-me-demo-token', 'content-type': 'application/json' };
const key = process.argv[2] ?? 'budget-breach';
const want = process.argv[3] ?? 'paused_budget';
const j = async (p, o = {}) => { const r = await fetch(base + p, { ...o, headers: h }); const t = await r.json().catch(() => ({})); if (!r.ok) throw new Error(`${p} -> ${r.status} ${JSON.stringify(t)}`); return t; };
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL ?? 'postgres://nexora:nexora@localhost:54320/nexora', max: 2 });
const t0 = Date.now(); const T = () => `${Date.now() - t0}ms`;
const started = await j(`/api/demo/scenarios/${key}/start`, { method: 'POST', body: '{}' });
const id = started.run.id; console.log(T(), 'started', id);
let st;
for (let i = 0; i < 240; i++) { st = (await pool.query('select status from workflow_runs where id=$1', [id])).rows[0]?.status; if (st === want || ['completed', 'failed', 'cancelled'].includes(st)) break; await new Promise((r) => setTimeout(r, 250)); }
console.log(T(), 'reached', st);
const tc = Date.now();
const cancelP = fetch(`${base}/api/runs/${id}/cancel`, { method: 'POST', headers: h, body: JSON.stringify({ reason: 'probe' }) }).then(async (r) => ({ status: r.status, ms: Date.now() - tc, body: await r.json().catch(() => null) }));
let done = false; cancelP.then(() => { done = true; });
const samples = [];
while (!done) {
  const [s, w] = await Promise.all([
    pool.query('select status from workflow_runs where id=$1', [id]),
    pool.query(`select pid, state, wait_event_type, wait_event, now()-xact_start as xact_age, left(query,90) as q from pg_stat_activity where datname=current_database() and pid<>pg_backend_pid() and (wait_event_type='Lock' or state like 'idle in transaction%' or (state='active' and now()-xact_start > interval '1 second'))`),
  ]);
  samples.push({ t: Date.now() - tc, status: s.rows[0]?.status, blockers: w.rows });
  await new Promise((r) => setTimeout(r, 500));
}
const c = await cancelP; console.log(T(), 'cancel http', c.status, `${c.ms}ms`, c.body?.run?.status);
for (const s of samples) console.log(`  +${s.t}ms run=${s.status} lockOrLongTx=${JSON.stringify(s.blockers)}`);
const q = async (sql) => (await pool.query(sql, [id])).rows;
console.log('final run', (await q('select status from workflow_runs where id=$1'))[0]);
console.log('active reservations', (await q(`select count(*)::int n from budget_reservations where run_id=$1 and status='active'`))[0].n);
console.log('pending approvals', (await q(`select count(*)::int n from approval_requests where run_id=$1 and status='pending'`))[0].n);
console.log('queued/active jobs', (await q(`select status, count(*)::int n from jobs where run_id=$1 and status in ('queued','active') group by status`)));
console.log('non-terminal steps', (await q(`select status, count(*)::int n from run_steps where run_id=$1 and status not in ('completed','failed','cancelled','skipped') group by status`)));
await pool.end();
