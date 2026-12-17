import { test, expect, uniq, type Api } from './fixtures';
import type { Page } from '@playwright/test';

const INSTR = 'You are a careful test agent. Summarise inputs and never invent facts.';

async function createAgentViaApi(api: Api, name: string, extra: Record<string, unknown> = {}) {
  return api.post('/agents', { name, role: 'QA Specialist', description: 'created by e2e', systemInstructions: INSTR, capabilityTags: ['e2e_testing'], allowedTools: ['read_document'], budgetLimitMicro: 1_000_000, ...extra });
}
const rosterRow = (page: Page, name: string) => page.getByRole('button', { name: new RegExp(`^Inspect ${name}, `) });
async function searchRoster(page: Page, q: string) { await page.getByLabel('Search agents').fill(q); }

test.describe('agents', () => {
  test('create an agent through the form; it appears in the roster and the API', async ({ page, api }) => {
    const name = uniq('E2E Agent');
    await page.goto('/agents');
    await page.getByRole('button', { name: 'New agent' }).click();
    const dialog = page.getByRole('dialog', { name: 'New agent' });
    await expect(dialog).toBeVisible();
    await dialog.locator('#ag-name').fill(name);
    await dialog.locator('#ag-role').fill('Release Verifier');
    await dialog.locator('#ag-desc').fill('Checks that releases behave.');
    await dialog.locator('#ag-sys').fill(INSTR);
    await dialog.getByRole('checkbox', { name: /read_document/ }).check();
    await dialog.locator('#ag-tags').fill('release_checks');
    await dialog.locator('#ag-tags').press('Enter');
    await dialog.locator('#ag-budget').fill('1.25');
    await dialog.getByRole('button', { name: 'Create agent' }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText('Agent created').first()).toBeVisible();

    await searchRoster(page, name);
    await expect(rosterRow(page, name)).toBeVisible();
    await expect(page.getByRole('complementary', { name: 'Agent inspector' }).getByRole('heading', { name })).toBeVisible();

    const list = await api.get('/agents?includeArchived=true&limit=200');
    const created = list.items.find((a: any) => a.name === name);
    expect(created).toBeTruthy();
    expect(created.role).toBe('Release Verifier');
    expect(created.budgetLimitMicro).toBe(1_250_000);
    expect(created.allowedTools).toEqual(['read_document']);
    expect(created.capabilityTags).toContain('release_checks');
    expect(created.status).toBe('active');
  });

  test('client-side validation shows per-field errors and sends nothing', async ({ page }) => {
    const posted: string[] = [];   // other tests create agents concurrently, so count requests instead of rows
    page.on('request', (r) => { if (r.method() === 'POST' && r.url().endsWith('/api/agents')) posted.push(r.url()); });
    await page.goto('/agents');
    await page.getByRole('button', { name: 'New agent' }).click();
    const dialog = page.getByRole('dialog', { name: 'New agent' });
    await dialog.locator('#ag-budget').fill('abc');
    await dialog.locator('#ag-it').fill('99');
    await dialog.locator('#ag-tok').fill('3');
    await dialog.getByRole('button', { name: 'Create agent' }).click();
    await expect(dialog.getByText('Fix the highlighted fields and save again.')).toBeVisible();
    await expect(dialog.getByText('Name is required')).toBeVisible();
    await expect(dialog.getByText('Role is required')).toBeVisible();
    await expect(dialog.getByText('Instructions are required')).toBeVisible();
    await expect(dialog.getByText(/Enter a USD amount/)).toBeVisible();
    await expect(dialog.getByText('Max iterations must be between 1 and 12')).toBeVisible();
    await expect(dialog.getByText('Max output tokens must be between 16 and 32000')).toBeVisible();
    await expect(dialog.locator('#ag-name')).toHaveAttribute('aria-invalid', 'true');
    // typing into a field clears its error
    await dialog.locator('#ag-name').fill('x');
    await expect(dialog.getByText('Name is required')).toHaveCount(0);
    expect(posted).toEqual([]);
    // Escape closes the dialog
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
  });

  test('a duplicate name is rejected by the server and reported on the name field', async ({ page, api }) => {
    const name = uniq('E2E Dup');
    await createAgentViaApi(api, name);
    await page.goto('/agents');
    await page.getByRole('button', { name: 'New agent' }).click();
    const dialog = page.getByRole('dialog', { name: 'New agent' });
    await dialog.locator('#ag-name').fill(name);
    await dialog.locator('#ag-role').fill('Other');
    await dialog.locator('#ag-sys').fill(INSTR);
    await dialog.getByRole('button', { name: 'Create agent' }).click();
    await expect(dialog.getByText('An active agent already has this name.', { exact: false })).toBeVisible();
    await expect(dialog.getByText('The server rejected some fields.')).toBeVisible();
    await expect(dialog).toBeVisible();
  });

  test('edit an agent: change role, budget and tools; persisted', async ({ page, api }) => {
    const name = uniq('E2E Edit');
    const a = await createAgentViaApi(api, name);
    await page.goto('/agents');
    await searchRoster(page, name);
    await rosterRow(page, name).click();
    const inspector = page.getByRole('complementary', { name: 'Agent inspector' });
    await expect(inspector.getByRole('heading', { name })).toBeVisible();
    await inspector.getByRole('button', { name: 'Edit' }).click();
    const dialog = page.getByRole('dialog', { name: `Edit ${name}` });
    await expect(dialog.locator('#ag-name')).toHaveValue(name);
    await dialog.locator('#ag-role').fill('Edited Role');
    await dialog.locator('#ag-budget').fill('2.5');
    await dialog.getByRole('checkbox', { name: /calculate/ }).check();
    await dialog.getByRole('button', { name: 'Save changes' }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText('Agent updated').first()).toBeVisible();
    await expect.poll(async () => (await api.get(`/agents/${a.id}`)).role).toBe('Edited Role');
    const after = await api.get(`/agents/${a.id}`);
    expect(after.budgetLimitMicro).toBe(2_500_000);
    expect([...after.allowedTools].sort()).toEqual(['calculate', 'read_document']);
    await expect(rosterRow(page, name)).toContainText('Edited Role', { useInnerText: false });
  });

  test('clone creates an independent copy', async ({ page, api }) => {
    const name = uniq('E2E Clone');
    const a = await createAgentViaApi(api, name);
    await page.goto('/agents');
    await searchRoster(page, name);
    await rosterRow(page, name).click();
    const inspector = page.getByRole('complementary', { name: 'Agent inspector' });
    await inspector.getByRole('button', { name: 'Clone' }).click();
    await expect(page.getByText(/^Cloned as /).first()).toBeVisible();
    await expect.poll(async () => (await api.get('/agents?includeArchived=true&limit=200')).items.filter((x: any) => x.name.startsWith(name) && x.id !== a.id).length).toBe(1);
    const clone = (await api.get('/agents?includeArchived=true&limit=200')).items.find((x: any) => x.name.startsWith(name) && x.id !== a.id);
    expect(clone.role).toBe('QA Specialist');
    expect(clone.allowedTools).toEqual(['read_document']);
    expect(clone.id).not.toBe(a.id);
  });

  test('archive requires confirmation, hides the agent from the live roster and keeps it under Archived', async ({ page, api }) => {
    const name = uniq('E2E Archive');
    const a = await createAgentViaApi(api, name);
    await page.goto('/agents');
    await searchRoster(page, name);
    await rosterRow(page, name).click();
    const inspector = page.getByRole('complementary', { name: 'Agent inspector' });
    await inspector.getByRole('button', { name: 'Archive' }).click();
    const confirm = page.getByRole('alertdialog').or(page.getByRole('dialog', { name: `Archive ${name}?` }));
    await expect(confirm).toBeVisible();
    // cancel first: nothing changes
    await confirm.getByRole('button', { name: 'Cancel' }).click();
    await expect(confirm).toBeHidden();
    expect((await api.get(`/agents/${a.id}`)).status).toBe('active');
    await inspector.getByRole('button', { name: 'Archive' }).click();
    await page.getByRole('button', { name: 'Archive agent' }).click();
    await expect(page.getByText(`${name} archived`)).toBeVisible();
    await expect.poll(async () => (await api.get(`/agents/${a.id}`)).status).toBe('archived');
    await expect(rosterRow(page, name)).toHaveCount(0);
    await page.getByRole('radio', { name: /Archived/ }).or(page.getByRole('button', { name: /Archived/ })).first().click();
    await expect(rosterRow(page, name)).toBeVisible();
  });

  test('disable and re-activate an agent', async ({ page, api }) => {
    const name = uniq('E2E Toggle');
    const a = await createAgentViaApi(api, name);
    await page.goto('/agents');
    await searchRoster(page, name);
    await rosterRow(page, name).click();
    const inspector = page.getByRole('complementary', { name: 'Agent inspector' });
    await inspector.getByRole('button', { name: 'Disable' }).click();
    await expect.poll(async () => (await api.get(`/agents/${a.id}`)).status).toBe('disabled');
    await inspector.getByRole('button', { name: 'Activate' }).click();
    await expect.poll(async () => (await api.get(`/agents/${a.id}`)).status).toBe('active');
  });
});
