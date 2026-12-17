import { defineConfig, devices } from '@playwright/test';
import { AUTH_FILE } from './tests/e2e/env';

/**
 * Browser E2E suite. The stack is fully isolated (scripts/e2e-stack.ts): its own PostgreSQL (:54322), worker and Next app (:3100).
 * Nothing here talks to the dev stack on :3000 / :54320.
 *   npm run test:e2e            (or: npx playwright test)
 *   E2E_MODE=dev npx playwright test      use `next dev` instead of a production build
 *   E2E_REUSE_BUILD=1 npx playwright test skip the build freshness check
 *   E2E_REUSE_STACK=1 npx playwright test  attach to an already running scripts/e2e-stack.ts (fast iteration)
 */
const PORT = Number(process.env.E2E_WEB_PORT ?? 3100);
export const BASE_URL = `http://localhost:${PORT}`;

export default defineConfig({
  testDir: './tests/e2e',
  testMatch: '**/*.spec.ts',
  outputDir: 'test-results',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: true,
  workers: process.env.E2E_WORKERS ? Number(process.env.E2E_WORKERS) : 3,
  retries: 0,
  forbidOnly: !!process.env.CI,
  reporter: [['list'], ['html', { open: 'never', outputFolder: 'playwright-report' }]],
  globalSetup: './tests/e2e/global-setup.ts',
  use: {
    baseURL: BASE_URL,
    storageState: AUTH_FILE,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    actionTimeout: 10_000,
    navigationTimeout: 30_000,
  },
  webServer: {
    command: 'node node_modules/tsx/dist/cli.mjs scripts/e2e-stack.ts',
    url: `${BASE_URL}/api/health`,
    reuseExistingServer: process.env.E2E_REUSE_STACK === '1', // dev loop: start scripts/e2e-stack.ts yourself and keep it up
    timeout: 1_200_000, // a cold production build is slow on small machines
    gracefulShutdown: { signal: 'SIGTERM', timeout: 10_000 },
    stdout: 'pipe',
    stderr: 'pipe',
  },
  projects: [
    // the destructive project (demo reset) runs alone, after every other test finished (even failed ones)
    { name: 'main', testIgnore: '**/*.destructive.spec.ts', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } }, teardown: 'destructive' },
    { name: 'destructive', testMatch: '**/*.destructive.spec.ts', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } } },
  ],
});
