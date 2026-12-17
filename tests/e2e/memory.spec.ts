import { test, expect, uniq } from './fixtures';

const word = () => Array.from({ length: 12 }, () => 'abcdefghijklmnopqrstuvwxyz'[Math.floor(Math.random() * 26)]).join('');

test.describe('memory', () => {
  test('full-text search finds an entry by a word in its content, not unrelated ones', async ({ page, api }) => {
    const a = word(); const b = word();
    const tA = uniq('E2E Memo A'); const tB = uniq('E2E Memo B');
    await api.post('/memory', { title: tA, content: `Zebra migration notes containing the marker ${a} for the e2e search test.`, tags: ['e2e'] });
    await api.post('/memory', { title: tB, content: `Different content with another marker ${b} entirely.`, tags: ['e2e'] });
    await page.goto('/memory');
    const search = page.getByLabel('Full-text search');
    await search.fill(a);
    await expect(page.getByRole('button', { name: new RegExp(tA) })).toBeVisible();
    await expect(page.getByRole('button', { name: new RegExp(tB) })).toHaveCount(0);
    await search.fill(b);
    await expect(page.getByRole('button', { name: new RegExp(tB) })).toBeVisible();
    await expect(page.getByRole('button', { name: new RegExp(tA) })).toHaveCount(0);
    await search.fill(`${word()}${word()}`);
    await expect(page.getByText('No entries match')).toBeVisible();
    await page.getByRole('button', { name: 'clear filters' }).click();
    await expect(search).toHaveValue('');
    // a tag chip filter
    await page.getByRole('group', { name: 'Filter by tag' }).getByRole('button', { name: /^e2e/ }).click();
    await expect(page.getByRole('button', { name: new RegExp(tA) })).toBeVisible();
  });

  test('create an entry through the form, then open it', async ({ page, api }) => {
    const title = uniq('E2E Created Note'); const marker = word();
    await page.goto('/memory');
    await page.getByRole('button', { name: 'New entry' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Title').fill(title);
    await dialog.getByLabel('Content').fill(`Body with the marker ${marker}.`);
    await dialog.getByRole('button', { name: 'Store entry' }).click();
    await expect.poll(async () => (await api.get(`/memory?q=${marker}`)).items.some((m: any) => m.title === title)).toBe(true);
    // after saving, the new entry opens in the detail drawer
    const drawer = page.getByRole('dialog', { name: title });
    await expect(drawer).toBeVisible();
    await drawer.getByRole('button', { name: 'Close panel' }).click();
    await expect(drawer).toBeHidden();
    await page.getByLabel('Full-text search').fill(marker);
    await expect(page.getByRole('button', { name: new RegExp(title) })).toBeVisible();
  });
});
