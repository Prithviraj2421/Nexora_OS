/* global document -- used inside page.evaluate / waitForFunction callbacks, which run in the browser */
// Captures every screen at the four required viewports into docs/screenshots/<viewport>/<screen>.png
// Usage: node scripts/screenshots.mjs [baseUrl]   (stack must be running and seeded; uses the demo token)
import { chromium } from '@playwright/test';
import { mkdirSync } from 'node:fs';

const BASE = process.argv[2] ?? 'http://localhost:3000';
const TOKEN = process.env.NEXORA_ACCESS_TOKEN ?? 'change-me-demo-token';
const VIEWPORTS = [
  { name: '1440x900', width: 1440, height: 900 },
  { name: '1920x1080', width: 1920, height: 1080 },
  { name: '1024x768', width: 1024, height: 768 },
  { name: '390x844', width: 390, height: 844 },
];

const api = async (path) => {
  const r = await fetch(`${BASE}${path}`, { headers: { 'x-nexora-token': TOKEN } });
  if (!r.ok) throw new Error(`${path} -> ${r.status}`);
  return r.json();
};
const list = (j) => j.items ?? j.runs ?? j.workflows ?? j.data ?? j;

const runs = list(await api('/api/runs?limit=50'));
const completed = runs.find((r) => r.status === 'completed');
const paused = runs.find((r) => r.status === 'paused_approval');
const workflows = list(await api('/api/workflows'));
const approvals = list(await api('/api/approvals?status=pending'));

const SCREENS = [
  ['mission-control', '/'],
  ['agents', '/agents'],
  ['workflows', '/workflows'],
  workflows[0] && ['workflow-studio', `/workflows/${workflows[0].id}`],
  ['tasks', '/tasks'],
  ['runs', '/runs'],
  completed && ['run-detail', `/runs/${completed.id}`],
  paused && ['run-paused', `/runs/${paused.id}`],
  ['approvals', '/approvals'],
  approvals[0] && ['approval-detail', `/approvals/${approvals[0].id}`],
  ['budget', '/budget'],
  ['memory', '/memory'],
  ['scheduler', '/scheduler'],
  ['audit', '/audit'],
  completed && ['audit-replay', `/audit/${completed.id}`],
  ['reports', '/reports'],
  ['settings', '/settings'],
  ['demo', '/demo'],
  ['not-found', '/this-route-does-not-exist'],
].filter(Boolean);

// Optional filters: ONLY_SCREENS=workflows,reports ONLY_VIEWPORTS=1440x900
const onlyScreens = process.env.ONLY_SCREENS?.split(',');
const onlyVps = process.env.ONLY_VIEWPORTS?.split(',');
if (onlyScreens) { for (let i = SCREENS.length - 1; i >= 0; i--) if (!onlyScreens.includes(SCREENS[i][0])) SCREENS.splice(i, 1); }
if (onlyVps) { for (let i = VIEWPORTS.length - 1; i >= 0; i--) if (!onlyVps.includes(VIEWPORTS[i].name)) VIEWPORTS.splice(i, 1); }

const browser = await chromium.launch();
const failures = [];
for (const vp of VIEWPORTS) {
  mkdirSync(`docs/screenshots/${vp.name}`, { recursive: true });
  const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, reducedMotion: 'reduce' });
  const page = await ctx.newPage();
  const consoleErrors = [];
  page.on('console', (m) => { if (m.type() === 'error' && !/favicon|hmr|WebSocket/.test(m.text())) consoleErrors.push(m.text().slice(0, 160)); });
  page.on('pageerror', (e) => consoleErrors.push(`pageerror: ${e.message.slice(0, 160)}`));

  // unauthenticated login screen first
  await page.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded', timeout: 120000 });
  await page.waitForTimeout(1500);
  await page.screenshot({ path: `docs/screenshots/${vp.name}/login.png` });
  const login = await ctx.request.post(`${BASE}/api/auth/login`, { data: { token: TOKEN } });
  if (!login.ok()) throw new Error(`login failed ${login.status()}`);

  for (const [name, path] of SCREENS) {
    consoleErrors.length = 0;
    try {
      await page.goto(`${BASE}${path}`, { waitUntil: 'domcontentloaded', timeout: 120000 });
      // wait for skeletons / loading statuses to clear (best effort), then let charts/3D settle
      await page.waitForFunction(() => !document.querySelector('[aria-busy="true"], .skeleton, [data-skeleton]') && !/Loading/.test(document.querySelector('main')?.innerText ?? ''), null, { timeout: 45000 }).catch(() => {});
      await page.waitForTimeout(1500);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      await page.screenshot({ path: `docs/screenshots/${vp.name}/${name}.png` });
      console.log(`${vp.name} ${name}: ok overflowX=${overflow} consoleErrors=${consoleErrors.length}${consoleErrors.length ? ' ' + JSON.stringify(consoleErrors) : ''}`);
      if (overflow > 0) failures.push(`${vp.name} ${name}: horizontal overflow ${overflow}px`);
    } catch (e) {
      failures.push(`${vp.name} ${name}: ${e.message.split('\n')[0]}`);
      console.log(`${vp.name} ${name}: FAILED ${e.message.split('\n')[0]}`);
    }
  }
  await ctx.close();
}
await browser.close();
console.log(failures.length ? `\nISSUES:\n${failures.join('\n')}` : '\nall captures ok, no horizontal overflow');
process.exit(failures.length ? 1 : 0);
