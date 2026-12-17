import { test, expect } from './fixtures';
import type { Page } from '@playwright/test';

const focusedName = (page: Page) => page.evaluate(() => {
  const el = document.activeElement as HTMLElement | null;
  if (!el) return '';
  return (el.getAttribute('aria-label') || el.textContent || el.tagName).trim().slice(0, 60);
});
async function tabUntil(page: Page, pred: (name: string, href: string | null) => boolean, max = 40) {
  for (let i = 0; i < max; i++) {
    await page.keyboard.press('Tab');
    const [n, h] = await page.evaluate(() => { const e = document.activeElement as HTMLElement | null; return [(e?.getAttribute('aria-label') || e?.textContent || '').trim().slice(0, 60), e?.getAttribute('href') ?? null] as const; });
    if (pred(n, h)) return i + 1;
  }
  throw new Error(`focus never reached the target within ${max} Tab presses`);
}

test.describe('keyboard navigation', () => {
  test('the skip link is the first tab stop; activating it moves focus to the main content', async ({ page }) => {
    await page.goto('/agents');
    await expect(page.locator('main#main-content')).toBeVisible();
    await page.keyboard.press('Tab');
    const skip = page.getByRole('link', { name: 'Skip to main content' });
    await expect(skip).toBeFocused();
    await expect(skip).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(page.locator('main#main-content')).toBeFocused();
  });

  test('Tab reaches the primary navigation and Enter follows a nav link', async ({ page }) => {
    await page.goto('/agents');
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press('Tab');
    await expect(page.getByRole('link', { name: 'Skip to main content' })).toBeFocused();
    const presses = await tabUntil(page, (_n, h) => h === '/budget');
    expect(presses).toBeLessThan(30);
    await expect(page.getByRole('navigation', { name: 'Primary', exact: true }).getByRole('link', { name: /Budget/ })).toBeFocused();
    // visible focus indicator
    const outline = await page.evaluate(() => { const s = getComputedStyle(document.activeElement as HTMLElement); return `${s.outlineStyle}/${s.outlineWidth}/${s.boxShadow}`; });
    expect(outline).not.toBe('none/0px/none');
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/budget$/);
  });

  test('Ctrl+K opens the command palette, filters, navigates with Enter, and Escape closes it', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('main#main-content')).toBeVisible();
    await page.keyboard.press('Control+k');
    const palette = page.getByRole('dialog', { name: 'Command palette' });
    await expect(palette).toBeVisible();
    const input = palette.getByPlaceholder('Jump to a section or run an action…');
    await expect(input).toBeFocused();
    await input.fill('budget');
    await expect(palette.getByRole('option', { name: /Budget/ }).first()).toBeVisible();
    await expect(palette.getByRole('option', { name: /Tasks/ })).toHaveCount(0);
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/budget$/);
    await expect(palette).toBeHidden();

    // arrow keys move the selection; Escape closes without navigating
    await page.keyboard.press('Control+k');
    await expect(palette).toBeVisible();
    const before = await palette.locator('[cmdk-item][data-selected="true"]').textContent();
    await page.keyboard.press('ArrowDown');
    await expect.poll(async () => palette.locator('[cmdk-item][data-selected="true"]').textContent()).not.toBe(before);
    await page.keyboard.press('Escape');
    await expect(palette).toBeHidden();
    await expect(page).toHaveURL(/\/budget$/);
    // toggling: the topbar trigger opens it as well, and the shortcut closes it again
    await page.getByRole('button', { name: 'Open command palette' }).first().click();
    await expect(palette).toBeVisible();
    await page.keyboard.press('Control+k');
    await expect(palette).toBeHidden();
  });

  test('the palette "Create agent" action opens the agent form', async ({ page }) => {
    await page.goto('/tasks');
    await page.keyboard.press('Control+k');
    await page.getByPlaceholder('Jump to a section or run an action…').fill('create agent');
    await page.getByRole('option', { name: 'Create agent' }).click();
    await expect(page).toHaveURL(/\/agents/);
    await expect(page.getByRole('dialog', { name: 'New agent' })).toBeVisible();   // the quick action really opens the composer
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog', { name: 'New agent' })).toBeHidden();
    await page.reload();
    await expect(page.locator('main#main-content')).toBeVisible();
    await expect(page.getByRole('dialog', { name: 'New agent' })).toHaveCount(0);   // reload must not reopen it
  });

  test('dialogs trap focus, close with Escape and return focus to the trigger', async ({ page }) => {
    await page.goto('/agents');
    const trigger = page.getByRole('button', { name: 'New agent' });
    await trigger.focus();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'New agent' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Close dialog' })).toBeVisible();
    // Tab many times: focus must never leave the dialog
    for (let i = 0; i < 40; i++) {
      await page.keyboard.press('Tab');
      const inside = await dialog.evaluate((d) => d.contains(document.activeElement));
      expect(inside, `focus escaped the dialog on Tab #${i + 1} (${await focusedName(page)})`).toBe(true);
    }
    for (let i = 0; i < 6; i++) {
      await page.keyboard.press('Shift+Tab');
      expect(await dialog.evaluate((d) => d.contains(document.activeElement))).toBe(true);
    }
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(trigger).toBeFocused();
  });

  test('the task drawer and the confirm dialog also close on Escape', async ({ page, api }) => {
    const t = await api.post('/tasks', { title: `E2E Kbd ${Date.now()}`, objective: 'Keyboard test objective text.', priority: 'low', routing: 'manual' });
    await page.goto(`/tasks?task=${t.id}`);
    const drawer = page.getByRole('dialog', { name: t.title });
    await expect(drawer).toBeVisible();
    for (let i = 0; i < 25; i++) { await page.keyboard.press('Tab'); expect(await drawer.evaluate((d) => d.contains(document.activeElement))).toBe(true); }
    await page.keyboard.press('Escape');
    await expect(drawer).toBeHidden();
    await expect(page).toHaveURL(/\/tasks$/);

    await page.goto('/settings');
    await page.getByRole('button', { name: 'Reset demo data…' }).click();
    const confirm = page.getByRole('dialog', { name: 'Reset demo data?' });
    await expect(confirm).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(confirm).toBeHidden();
  });

  test('the Kanban board is operable without a mouse (Move to… select)', async ({ page, api }) => {
    const t = await api.post('/tasks', { title: `E2E KbdMove ${Date.now()}`, objective: 'Move me with the keyboard only.', priority: 'low', routing: 'manual' });
    await page.goto('/tasks');
    await page.getByLabel('Search tasks').fill(t.title);
    const select = page.getByLabel(`Move ${t.title} to`);
    await select.focus();
    await select.selectOption({ label: 'Queued' });
    await expect.poll(async () => (await api.get(`/tasks/${t.id}`)).status).toBe('queued');
  });
});
