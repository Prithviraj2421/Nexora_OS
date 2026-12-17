import path from 'node:path';

export const E2E_TOKEN = process.env.E2E_TOKEN ?? 'e2e-operator-token';
/** Playwright runs from the repo root */
export const AUTH_FILE = path.resolve(process.cwd(), '.e2e', 'auth.json');
