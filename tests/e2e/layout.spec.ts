import { test, expect } from './fixtures';
import { NAV_ROUTES } from './routes';

test.describe('responsive layout 390x844', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  for (const r of NAV_ROUTES) {
    test(`${r.path}: bottom nav visible and no horizontal overflow`, async ({ page }) => {
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.goto(r.path);
      await expect(page.locator('main#main-content')).toBeVisible();
      await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
      await expect(page.getByRole('navigation', { name: 'Primary mobile' })).toBeVisible();
      await expect(page.getByRole('navigation', { name: 'Primary', exact: true })).toBeHidden();   // desktop rail is hidden
      // let async content settle (skeletons -> data) before measuring
      await expect(page.locator('.skeleton-sweep')).toHaveCount(0, { timeout: 20_000 }).catch(() => undefined);
      const over = await page.evaluate(() => {
        const de = document.documentElement;
        const offenders = [...document.querySelectorAll('body *')].filter((el) => {
          const b = el.getBoundingClientRect();
          if (b.width === 0 || b.right <= de.clientWidth + 1) return false;
          // elements inside an intentionally scrollable region do not count
          for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
            const s = getComputedStyle(p);
            if (/(auto|scroll|hidden|clip)/.test(s.overflowX) && p.getBoundingClientRect().right <= de.clientWidth + 1) return false;
          }
          const s = getComputedStyle(el);
          return s.position !== 'fixed' && s.visibility !== 'hidden';
        }).slice(0, 5).map((el) => `${el.tagName.toLowerCase()}.${String((el as HTMLElement).className).slice(0, 60)}`);
        return { scrollWidth: de.scrollWidth, clientWidth: de.clientWidth, offenders };
      });
      expect(over.scrollWidth, `document scrolls horizontally; offenders: ${over.offenders.join(' | ')}`).toBeLessThanOrEqual(over.clientWidth);
      expect(errors).toEqual([]);
    });
  }

  test('the More button opens the full navigation drawer and navigates', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'More' }).click();
    const drawer = page.getByRole('dialog', { name: 'All sections' });
    await expect(drawer).toBeVisible();
    await drawer.getByRole('link', { name: 'Budget' }).click();
    await expect(page).toHaveURL(/\/budget$/);
    await expect(drawer).toBeHidden();
  });

  test('dialogs fit the viewport on mobile (new agent form scrolls inside, no page overflow)', async ({ page }) => {
    await page.goto('/agents');
    await page.getByRole('button', { name: 'New agent' }).click();
    const dialog = page.getByRole('dialog', { name: 'New agent' });
    await expect(dialog).toBeVisible();
    const box = (await dialog.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(390 + 1);
    expect(box.y + box.height).toBeLessThanOrEqual(844 + 1);
  });
});

test.describe('desktop navigation', () => {
  test('the rail lists every section with the active one marked', async ({ page }) => {
    await page.goto('/budget');
    const nav = page.getByRole('navigation', { name: 'Primary', exact: true });
    for (const r of NAV_ROUTES) await expect(nav.locator(`a[href="${r.path}"]`)).toBeVisible();
    await expect(nav.locator('a[aria-current="page"]')).toHaveAttribute('href', '/budget');
    await expect(page.getByRole('navigation', { name: 'Primary mobile' })).toBeHidden();
  });
});
