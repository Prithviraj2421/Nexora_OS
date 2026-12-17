/**
 * Isolated end-to-end stack (used by playwright.config.ts `webServer`). Never touches the dev database or the dev server:
 *   - fresh embedded PostgreSQL on :54322 (db nexora_e2e, non-persistent temp dir)
 *   - migrations + seedDemo
 *   - worker (simulation provider, fast polling)
 *   - Next.js on :3100 (production build into .next-e2e when fresh; E2E_MODE=dev uses `next dev` with the same distDir)
 * Stays in the foreground until killed; Playwright kills the whole process tree on teardown. A state file lets the next
 * start clean up orphans left by a crashed run (Windows keeps child processes alive when the parent is killed).
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { closeDb, createDb, runMigrations, startEmbeddedPostgres } from '@nexora/database';
import { seedDemo } from '@nexora/demo';

const ROOT = path.resolve(import.meta.dirname, '..');
const WEB = path.join(ROOT, 'apps', 'web');
const STATE_DIR = path.join(ROOT, '.e2e');
const STATE_FILE = path.join(STATE_DIR, 'state.json');
const PG_PORT = Number(process.env.E2E_PG_PORT ?? 54322);
const WEB_PORT = Number(process.env.E2E_WEB_PORT ?? 3100);
const TOKEN = process.env.E2E_TOKEN ?? 'e2e-operator-token';
const DIST = '.next-e2e';
const MODE = process.env.E2E_MODE === 'dev' ? 'dev' : 'start';
const log = (m: string) => console.log(`[e2e-stack] ${m}`);

const killTree = (pid: number) => {
  try {
    if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore' });
    else process.kill(-pid, 'SIGKILL');
  } catch { /* already gone */ }
};

/** postgres.exe workers keep the listening socket alive when only their parent is killed: take the whole family down, parent first so the tree link still exists. */
const killPostgresFamily = (dir: string) => {
  try {
    const pid = Number(fs.readFileSync(path.join(dir, 'postmaster.pid'), 'utf8').split(/\r?\n/)[0]);
    if (!pid) return;
    if (process.platform === 'win32') {
      spawnSync('powershell', ['-NoProfile', '-Command', "Get-CimInstance Win32_Process -Filter 'ParentProcessId=" + pid + "' | ForEach-Object { taskkill /pid $_.ProcessId /T /F | Out-Null }"], { stdio: 'ignore', windowsHide: true });
    }
    killTree(pid);
  } catch { /* no postmaster.pid: nothing to do */ }
};

// 1. orphans from a previous crashed run
if (fs.existsSync(STATE_FILE)) {
  try {
    const old = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')) as { pids: number[]; dir?: string };
    if (old.dir) killPostgresFamily(old.dir);
    for (const pid of old.pids) killTree(pid);
    if (old.dir) fs.rmSync(old.dir, { recursive: true, force: true });
  } catch { /* ignore */ }
}
fs.mkdirSync(STATE_DIR, { recursive: true });
const state: { pids: number[]; dir?: string } = { pids: [process.pid] };
const saveState = () => fs.writeFileSync(STATE_FILE, JSON.stringify(state));

const children: ChildProcess[] = [];
let pg: { stop: () => Promise<void> } | undefined;
let stopping = false;
const shutdown = async (code = 0) => {
  if (stopping) return; stopping = true;
  for (const c of children) if (c.pid) killTree(c.pid);
  try { await pg?.stop(); } catch { /* ignore */ }
  if (state.dir) killPostgresFamily(state.dir);
  if (state.dir) { try { fs.rmSync(state.dir, { recursive: true, force: true }); } catch { /* windows file locks */ } }
  try { fs.rmSync(STATE_FILE, { force: true }); } catch { /* ignore */ }
  process.exit(code);
};
for (const sig of ['SIGINT', 'SIGTERM', 'SIGBREAK'] as const) process.on(sig, () => void shutdown(0));
process.on('uncaughtException', (e) => { console.error('[e2e-stack] fatal', e); void shutdown(1); });

const newestMtime = (dir: string): number => {
  let max = 0;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name.startsWith('.next')) continue;
    const p = path.join(dir, e.name);
    max = Math.max(max, e.isDirectory() ? newestMtime(p) : fs.statSync(p).mtimeMs);
  }
  return max;
};
const sourcesMtime = () => Math.max(
  newestMtime(path.join(WEB, 'src')), newestMtime(path.join(WEB, 'public')), fs.statSync(path.join(WEB, 'next.config.ts')).mtimeMs,
  ...fs.readdirSync(path.join(ROOT, 'packages')).map((p) => (fs.existsSync(path.join(ROOT, 'packages', p, 'src')) ? newestMtime(path.join(ROOT, 'packages', p, 'src')) : 0)),
);

async function main() {
  // 2. database
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexora-e2e-pg-'));
  state.dir = dir; saveState();
  log(`starting PostgreSQL on :${PG_PORT} (${dir})`);
  const h = await startEmbeddedPostgres({ dataDir: dir, port: PG_PORT, database: 'nexora_e2e', persistent: false });
  pg = h;
  const db = createDb(h.url, { max: 4 });
  await runMigrations(db);
  const seeded = await seedDemo(db);
  await closeDb(db);
  log(`seeded workspace '${seeded.slug}'`);

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    DATABASE_URL: h.url, NEXORA_ACCESS_TOKEN: TOKEN, NEXORA_WORKSPACE_SLUG: 'asteriq', NEXORA_PROVIDER: 'simulation', OPENAI_API_KEY: '',
    WORKER_POLL_MS: '100', WORKER_CONCURRENCY: '6', SCHEDULER_TICK_MS: '3600000', LOG_LEVEL: 'warn',
    NEXORA_COOKIE_SECURE: '0', NEXT_DIST_DIR: DIST, NEXT_TELEMETRY_DISABLED: '1', PORT: String(WEB_PORT),
    // login is throttled to 8/min by default; the suite logs in more often than that
    NEXORA_RATE_LIMIT_LOGIN_PER_MIN: '1000', NEXORA_RATE_LIMIT_READ_PER_MIN: '100000', NEXORA_RATE_LIMIT_WRITE_PER_MIN: '100000', NEXORA_RATE_LIMIT_AUTHFAIL_PER_MIN: '1000',
  };
  delete env.NODE_ENV;
  const spawnNode = (name: string, args: string[], cwd: string, extra: NodeJS.ProcessEnv = {}) => {
    const c = spawn(process.execPath, args, { cwd, env: { ...env, ...extra }, stdio: ['ignore', 'inherit', 'inherit'], windowsHide: true });
    if (c.pid) { state.pids.push(c.pid); saveState(); }
    children.push(c);
    c.on('exit', (code) => { if (!stopping) { console.error(`[e2e-stack] ${name} exited unexpectedly (${code})`); void shutdown(1); } });
    return c;
  };
  const tsx = path.join(ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs');
  const next = path.join(ROOT, 'node_modules', 'next', 'dist', 'bin', 'next');

  // 3. worker
  log('starting worker');
  spawnNode('worker', [tsx, path.join(ROOT, 'apps', 'worker', 'src', 'main.ts')], ROOT);

  // 4. web
  if (MODE === 'start') {
    const buildId = path.join(WEB, DIST, 'BUILD_ID');
    const fresh = fs.existsSync(buildId) && (process.env.E2E_REUSE_BUILD === '1' || fs.statSync(buildId).mtimeMs > sourcesMtime());
    if (!fresh) {
      log('production build missing or stale: building into apps/web/' + DIST + ' (this takes a while)');
      const r = spawnSync(process.execPath, [next, 'build'], { cwd: WEB, env: { ...env, NODE_ENV: 'production' }, stdio: 'inherit', windowsHide: true });
      if (r.status !== 0) throw new Error(`next build failed (${r.status}); rerun with E2E_MODE=dev to use the dev server instead`);
    } else log('reusing fresh production build');
    spawnNode('web', [next, 'start', '-p', String(WEB_PORT)], WEB, { NODE_ENV: 'production' });
  } else {
    log('starting next dev (E2E_MODE=dev)');
    spawnNode('web', [next, 'dev', '-p', String(WEB_PORT)], WEB, { NODE_ENV: 'development' });
  }

  // 5. readiness
  const t0 = Date.now();
  for (;;) {
    try {
      const r = await fetch(`http://localhost:${WEB_PORT}/api/health`);
      const j = (await r.json()) as { ok?: boolean; workspace?: { seeded?: boolean } };
      if (r.ok && j.ok && j.workspace?.seeded) break;
    } catch { /* not up yet */ }
    if (Date.now() - t0 > 300_000) throw new Error("web did not become healthy in 300s");
    await new Promise((r) => setTimeout(r, 500));
  }
  log(`READY web http://localhost:${WEB_PORT} (${MODE}), database ${h.url}`);
  setInterval(() => {}, 1 << 30);
}

main().catch((e) => { console.error('[e2e-stack] failed:', e); void shutdown(1); });
