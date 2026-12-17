/**
 * Single-container start for free hosting tiers (one web service, external PostgreSQL):
 *   1. applies migrations and the idempotent demo seed against DATABASE_URL (never starts an embedded database)
 *   2. runs the orchestration worker AND the built Next.js web app side by side, as direct `node` children
 *      (no npm/shell wrappers: fewer processes in a small container, and SIGTERM reaches the real process)
 *   3. exits non-zero if either dies, so the platform restarts the whole service
 * Used by render.yaml. Needs `npm run build` first. Locally you want `npm start` instead.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import path from 'node:path';

if (!process.env.DATABASE_URL) { console.error('[start-free] DATABASE_URL is not set'); process.exit(1); }
const root = process.cwd();
const procs: ChildProcess[] = [];
let stopping = false;

// Register shutdown handling first, so a SIGTERM during migrate/seed does not orphan children.
const stop = (code: number) => {
  if (stopping) return; stopping = true;
  for (const p of procs) { try { p.kill('SIGTERM'); } catch { /* ignore */ } }
  // The worker drains in-flight jobs for WORKER_SHUTDOWN_GRACE_MS (render.yaml sets 5000); leave it room to finish.
  setTimeout(() => process.exit(code), 8000).unref();
  const check = setInterval(() => { if (procs.every((p) => p.exitCode !== null || p.signalCode !== null)) process.exit(code); }, 200);
  check.unref();
};
process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));

const runToEnd = (name: string, args: string[]) => new Promise<void>((res, rej) => {
  // shell only on Windows (npm is npm.cmd there); the args are fixed constants, not user input
  const p = process.platform === 'win32'
    ? spawn('npm', args, { stdio: 'inherit', shell: true, env: process.env })
    : spawn('npm', args, { stdio: 'inherit', env: process.env });
  procs.push(p);
  p.on('error', rej);
  p.on('exit', (c) => (c === 0 ? res() : rej(new Error(`${name} failed (exit ${c})`))));
});
const run = (name: string, cwd: string, args: string[], heapMb: number) => {
  const env = { ...process.env, NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --max-old-space-size=${heapMb}`.trim() };
  const p = spawn(process.execPath, args, { stdio: 'inherit', cwd: path.join(root, cwd), env });
  p.on('error', (e) => { console.error(`[start-free] ${name} failed to start: ${e.message}`); stop(1); });
  p.on('exit', (c) => { if (!stopping) console.error(`[start-free] ${name} exited (${c}); stopping the service so it restarts`); stop(c === 0 ? 1 : (c ?? 1)); });
  procs.push(p);
};

try {
  await runToEnd('db:migrate', ['run', 'db:migrate']);
  await runToEnd('db:seed', ['run', 'db:seed']);
} catch (e) { console.error('[start-free] ' + (e instanceof Error ? e.message : String(e))); process.exit(1); }
if (stopping) await new Promise(() => { /* shutdown in progress: exit comes from stop() */ });

run('worker', 'apps/worker', ['--import', 'tsx', 'src/main.ts'], 160);
run('web', 'apps/web', [path.join(root, 'node_modules/next/dist/bin/next'), 'start', '-p', '3000'], 220);
