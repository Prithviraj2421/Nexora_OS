import { chromium, type FullConfig } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { E2E_TOKEN, AUTH_FILE } from './env';

/** Logs in once through the real /login UI and stores the session (cookie + CSRF cookie) for every test. */
export default async function globalSetup(config: FullConfig): Promise<void> {
  const baseURL = config.projects[0]!.use.baseURL!;
  fs.mkdirSync(path.dirname(AUTH_FILE), { recursive: true });
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ baseURL });
    await page.goto('/login');
    await page.getByLabel('Access token').fill(E2E_TOKEN);
    await page.getByRole('button', { name: 'Enter workspace' }).click();
    await page.waitForURL((u) => u.pathname === '/', { timeout: 60_000 });
    await page.context().storageState({ path: AUTH_FILE });
  } finally { await browser.close(); }
}
