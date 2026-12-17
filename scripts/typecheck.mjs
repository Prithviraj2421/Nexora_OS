// Typechecks every workspace with its own tsconfig (the repo uses no project references).
import { spawnSync } from 'node:child_process';
import { readdirSync, existsSync } from 'node:fs';
const dirs = [...readdirSync('packages').map((d) => `packages/${d}`), ...readdirSync('apps').map((d) => `apps/${d}`)].filter((d) => existsSync(`${d}/tsconfig.json`));
let failed = 0;
for (const d of dirs) {
  // apps/web has a check config that skips generated .next/types (stale while a dev server runs).
  const cfg = existsSync(`${d}/tsconfig.check.json`) ? `${d}/tsconfig.check.json` : `${d}/tsconfig.json`;
  const r = spawnSync('npx', ['tsc', '-p', cfg, '--noEmit', '--pretty', 'false'], { encoding: 'utf8', shell: true });
  const out = (r.stdout + r.stderr).trim();
  console.log(`${r.status === 0 ? 'OK  ' : 'FAIL'} ${d}`);
  if (r.status !== 0) { failed++; console.log(out.split('\n').slice(0, 15).join('\n')); }
}
process.exit(failed ? 1 : 0);
