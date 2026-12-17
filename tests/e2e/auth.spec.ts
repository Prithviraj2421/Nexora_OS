import { test, expect } from './fixtures';
import { E2E_TOKEN } from './env';

test.describe('authentication', () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test('unauthenticated visitors are redirected to /login from a protected page', async ({ page }) => {
    await page.goto('/agents');
    await expect(page).toHaveURL(/\/login/);
    await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'Primary' })).toHaveCount(0);
  });

  test('the API refuses unauthenticated and wrong-token requests', async ({ request }) => {
    expect((await request.get('/api/agents')).status()).toBe(401);
    expect((await request.get('/api/agents', { headers: { 'x-nexora-token': 'definitely-wrong' } })).status()).toBe(401);
    expect((await request.get('/api/agents', { headers: { 'x-nexora-token': E2E_TOKEN } })).status()).toBe(200);
    expect((await request.get('/api/health')).status()).toBe(200);
  });

  test('a wrong token shows an error and stays on /login', async ({ page }) => {
    await page.goto('/login');
    const token = page.getByLabel('Access token');
    await expect(token).toBeFocused();
    await token.fill('not-the-token');
    await page.getByRole('button', { name: 'Enter workspace' }).click();
    await expect(page.getByText('That access token was not accepted.')).toBeVisible();
    await expect(token).toHaveAttribute('aria-invalid', 'true');
    await expect(page).toHaveURL(/\/login/);
    // still locked out of the app
    await page.goto('/tasks');
    await expect(page).toHaveURL(/\/login/);
  });

  test('the submit button stays disabled until a token is typed', async ({ page }) => {
    await page.goto('/login');
    await expect(page.getByRole('button', { name: 'Enter workspace' })).toBeDisabled();
    await page.getByLabel('Access token').fill('x');
    await expect(page.getByRole('button', { name: 'Enter workspace' })).toBeEnabled();
  });

  test('the correct token signs in through the UI and returns to the requested page', async ({ page }) => {
    await page.goto('/login?next=/budget');
    await page.getByLabel('Access token').fill(E2E_TOKEN);
    await page.getByRole('button', { name: 'Enter workspace' }).click();
    await expect(page).toHaveURL(/\/budget$/);
    await expect(page.getByRole('heading', { level: 1, name: /budget/i })).toBeVisible();
    const me = await page.request.get('/api/auth/me');
    expect(me.ok()).toBe(true);
    expect((await me.json()).via).toBe('session');
  });

  test('an open redirect in ?next is ignored', async ({ page }) => {
    await page.goto('/login?next=//evil.example.com');
    await page.getByLabel('Access token').fill(E2E_TOKEN);
    await page.getByRole('button', { name: 'Enter workspace' }).click();
    await expect(page).toHaveURL((u) => u.pathname === '/' && u.hostname === 'localhost');
  });
});
