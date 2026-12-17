/**
 * One-command local environment (Windows friendly):
 *  1. ensures a PostgreSQL is reachable (starts the embedded real PostgreSQL if nothing listens on DATABASE_URL's port)
 *  2. applies migrations, seeds the fictional company if the workspace is empty
 *  3. starts the Next.js web app and the orchestration worker
 */
import 'dotenv/config';
import net from 'node:net';
import pg from 'pg';
import { spawn, type ChildProcess } from 'node:child_process';

const url = new URL(process.env.DATABASE_URL ?? 'postgres://nexora:nexora@localhost:54320/nexora');
process.env.DATABASE_URL = url.toString();
const procs: ChildProcess[] = [];
const run = (name: string, cmd: string, args: string[]) => {
  const p = spawn(cmd, args, { stdio: 'inherit', shell: true, env: process.env });
  p.on('exit', (c) => { console.log(`[dev] ${name} exited (${c})`); });
  procs.push(p); return p;
};
const waitPort = (port: number, ms = 60_000) => new Promise<void>((res, rej) => {
  const t0 = Date.now();
  const tryOnce = () => { const s = net.connect(port, '127.0.0.1'); s.once('connect', () => { s.end(); res(); }); s.once('error', () => { s.destroy(); Date.now() - t0 > ms ? rej(new Error('db timeout')) : setTimeout(tryOnce, 400); }); };
  tryOnce();
});
const portOpen = (port: number) => new Promise<boolean>((res) => { const s = net.connect(port, '127.0.0.1'); s.once('connect', () => { s.end(); res(true); }); s.once('error', () => res(false)); });
const runToEnd = (cmd: string, args: string[]) => new Promise<void>((res, rej) => { const p = spawn(cmd, args, { stdio: 'inherit', shell: true, env: process.env }); p.on('exit', (c) => (c === 0 ? res() : rej(new Error(`${cmd} ${args.join(' ')} -> ${c}`)))); });

const port = Number(url.port || 5432);
if (!(await portOpen(port))) { console.log(`[dev] no PostgreSQL on :${port} — starting embedded PostgreSQL`); run('db', 'npm', ['run', 'db:dev']); }
await waitPort(port);
// the port can accept TCP before the server accepts queries ("starting up"): wait for a real query
for (let i = 0; ; i++) {
  const c = new pg.Client({ connectionString: process.env.DATABASE_URL });
  try { await c.connect(); await c.query('select 1'); await c.end(); break; }
  catch { try { await c.end(); } catch { /* ignore */ } if (i > 120) throw new Error('PostgreSQL did not become ready'); await new Promise((r) => setTimeout(r, 500)); }
}
await runToEnd('npm', ['run', 'db:migrate']);
await runToEnd('npm', ['run', 'db:seed']);
// `--prod` (used by `npm start`): run the built web app (`next start`, requires `npm run build`) and the non-watching worker
const prod = process.argv.includes('--prod');
run('worker', 'npm', prod ? ['run', 'start', '-w', '@nexora/worker'] : ['run', 'dev:worker']);
run('web', 'npm', prod ? ['run', 'start', '-w', '@nexora/web'] : ['run', 'dev:web']);
const stop = () => { for (const p of procs) { try { p.kill(); } catch { /* ignore */ } } process.exit(0); };
process.on('SIGINT', stop); process.on('SIGTERM', stop);
