import { test, expect, uniq, type Api } from './fixtures';
import type { Page } from '@playwright/test';

const board = (page: Page) => page.getByRole('list', { name: 'Task lifecycle board' });
const column = (page: Page, label: string) => board(page).locator(`section[aria-label^="${label},"]`);
const card = (page: Page, title: string) => page.locator('li[draggable="true"]').filter({ has: page.getByRole('button', { name: title, exact: true }) });
async function search(page: Page, q: string) { await page.getByLabel('Search tasks').fill(q); }
const createTask = (api: Api, title: string, extra: Record<string, unknown> = {}) =>
  api.post('/tasks', { title, objective: 'Compare competitor pricing and summarise the differences for the sales team.', priority: 'medium', routing: 'manual', ...extra });

test.describe('tasks', () => {
  test('create a task with auto-routing; the routing explanation is shown and nothing is assigned until accepted', async ({ page, api }) => {
    const title = uniq('E2E Route');
    await page.goto('/tasks');
    await page.getByRole('button', { name: 'New task' }).first().click();
    const dialog = page.getByRole('dialog', { name: 'New task' });
    await expect(dialog).toBeVisible();
    await dialog.locator('#tk-title').fill(title);
    await dialog.locator('#tk-obj').fill('Analyse competitor pricing, summarise the differences and recommend a response.');
    await dialog.locator('#tk-caps').fill('competitive_analysis');
    await dialog.locator('#tk-caps').press('Enter');
    await expect(dialog.getByText('Routing scores every active agent')).toBeVisible();
    await dialog.getByRole('button', { name: 'Create and preview routing' }).click();
    await expect(dialog).toBeHidden();

    const drawer = page.getByRole('dialog', { name: title });
    await expect(drawer).toBeVisible();
    await expect(page).toHaveURL(/\/tasks\?task=/);
    const routing = drawer.locator('section[aria-labelledby="td-route"]');
    await expect(routing.getByText('Chosen')).toBeVisible();
    await expect(routing.getByText(/^Weights: capability 0\.4/)).toBeVisible();
    await expect(routing.getByLabel(/^Score \d\.\d\d of 1$/).first()).toBeVisible();
    await expect(routing.getByLabel(/^Capability: /).first()).toBeVisible();

    const created = (await api.get(`/tasks?q=${encodeURIComponent(title)}`)).items[0];
    expect(created.status).toBe('draft');
    expect(created.routing).toBe('auto');
    expect(created.assignedAgentId ?? null).toBeNull();   // preview only
    expect(created.requiredCapabilities).toContain('competitive_analysis');

    // accept the top candidate explicitly
    await routing.getByRole('button', { name: 'Assign' }).first().click();
    await expect.poll(async () => (await api.get(`/tasks/${created.id}`)).assignedAgentId).toBeTruthy();
  });

  test('form validation: required fields, manual routing needs an agent', async ({ page }) => {
    const posted: string[] = [];
    page.on('request', (r) => { if (r.method() === 'POST' && r.url().endsWith('/api/tasks')) posted.push(r.url()); });
    await page.goto('/tasks');
    await page.getByRole('button', { name: 'New task' }).first().click();
    const dialog = page.getByRole('dialog', { name: 'New task' });
    await dialog.getByRole('radio', { name: 'Pick agent' }).click();
    await dialog.getByRole('button', { name: 'Create task' }).click();
    await expect(dialog.getByText('Fix the highlighted fields and create again.')).toBeVisible();
    await expect(dialog.getByText('Title is required')).toBeVisible();
    await expect(dialog.getByText('Describe the objective')).toBeVisible();
    await expect(dialog.getByText('Pick an agent, or switch to automatic routing')).toBeVisible();
    expect(posted).toEqual([]);   // nothing is sent while the form is invalid
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toBeHidden();
  });

  test('kanban: a legal move via "Move to…" updates the column and the server', async ({ page, api }) => {
    const title = uniq('E2E Move');
    const t = await createTask(api, title);
    await page.goto('/tasks');
    await search(page, title);
    await expect(column(page, 'Draft').getByRole('button', { name: title })).toBeVisible();
    const sel = page.getByLabel(`Move ${title} to`);
    // only legal targets are offered: draft -> queued | waiting dependency | cancelled
    await expect(sel.locator('option')).toHaveText(['Move to…', 'Queued', 'Waiting on dependency', 'Cancelled']);
    await sel.selectOption({ label: 'Queued' });
    await expect(column(page, 'Queued').getByRole('button', { name: title })).toBeVisible();
    await expect(column(page, 'Draft').getByRole('button', { name: title })).toHaveCount(0);
    await expect.poll(async () => (await api.get(`/tasks/${t.id}`)).status).toBe('queued');
  });

  test('kanban: while dragging, illegal columns are marked and refuse the drop; a legal drop moves the task', async ({ page, api }) => {
    const title = uniq('E2E Drag');
    const t = await createTask(api, title);
    await page.goto('/tasks');
    await search(page, title);
    const source = card(page, title);
    await expect(source).toBeVisible();
    // synthetic HTML5 drag events: a real pointer drag is unreliable here because the columns resize the moment a drag starts
    const dt = await page.evaluateHandle(() => new DataTransfer());
    await source.dispatchEvent('dragstart', { dataTransfer: dt });
    await expect(page.getByText(/Drop on a highlighted column/)).toBeVisible();
    // draft -> completed is not a legal transition: the column is flagged and never becomes a drop target
    await expect(column(page, 'Completed').getByText('Not allowed')).toBeVisible();
    await expect(column(page, 'Cancelled').getByText('Not allowed')).toHaveCount(0);   // draft -> cancelled is legal
    await column(page, 'Completed').dispatchEvent('dragover', { dataTransfer: dt });
    await source.dispatchEvent('dragend', { dataTransfer: dt });
    await expect(column(page, 'Completed').getByText('Not allowed')).toHaveCount(0);
    await expect(column(page, 'Draft').getByRole('button', { name: title })).toBeVisible();
    expect((await api.get(`/tasks/${t.id}`)).status).toBe('draft');
    // a forced drop on the illegal column is still refused by the client check and by the server
    await source.dispatchEvent('dragstart', { dataTransfer: dt });
    await column(page, 'Completed').dispatchEvent('drop', { dataTransfer: dt });
    await expect(page.getByText('Not a legal move')).toBeVisible();
    await source.dispatchEvent('dragend', { dataTransfer: dt });
    expect((await api.get(`/tasks/${t.id}`)).status).toBe('draft');
    // draft -> cancelled is legal
    await source.dispatchEvent('dragstart', { dataTransfer: dt });
    await column(page, 'Cancelled').dispatchEvent('dragover', { dataTransfer: dt });
    await column(page, 'Cancelled').dispatchEvent('drop', { dataTransfer: dt });
    await source.dispatchEvent('dragend', { dataTransfer: dt });
    await expect(column(page, 'Cancelled').getByRole('button', { name: title })).toBeVisible();
    await expect.poll(async () => (await api.get(`/tasks/${t.id}`)).status).toBe('cancelled');
  });

  test('the API refuses an illegal transition with 409 and lists the allowed targets', async ({ api }) => {
    const t = await createTask(api, uniq('E2E Illegal'));
    const r = await api.raw('patch', `/tasks/${t.id}`, { status: 'completed' });
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('ILLEGAL_TASK_TRANSITION');
    expect((await api.get(`/tasks/${t.id}`)).status).toBe('draft');
  });

  test('task detail: move-to buttons expose only legal transitions', async ({ page, api }) => {
    const title = uniq('E2E Detail');
    const t = await createTask(api, title);
    await page.goto(`/tasks?task=${t.id}`);
    const drawer = page.getByRole('dialog', { name: title });
    const moves = drawer.locator('section[aria-labelledby="td-move"]');
    await expect(moves.getByRole('button')).toHaveText(['Queued', 'Waiting dependency', 'Cancelled']);
    await moves.getByRole('button', { name: 'Cancelled' }).click();
    await expect(page.getByText('Moved to Cancelled').first()).toBeVisible();
    await expect.poll(async () => (await api.get(`/tasks/${t.id}`)).status).toBe('cancelled');
    await expect(drawer.locator('section[aria-labelledby="td-move"]').getByRole('button')).toHaveText(['Draft']);
  });

  test('search narrows the board and the table, and clear filters restores it', async ({ page, api }) => {
    const a = uniq('E2E Findme');
    const b = uniq('E2E Other');
    await createTask(api, a);
    await createTask(api, b);
    await page.goto('/tasks');
    await search(page, a);
    await expect(board(page).getByRole('button', { name: a })).toBeVisible();
    await expect(board(page).getByRole('button', { name: b })).toHaveCount(0);
    await page.getByRole('radio', { name: 'Table' }).click();
    const table = page.getByRole('table');
    await expect(table.getByText(a)).toBeVisible();
    await expect(table.getByText(b)).toHaveCount(0);
    await page.getByRole('button', { name: 'clear filters' }).click();
    await expect(page.getByLabel('Search tasks')).toHaveValue('');
    await search(page, b);
    await expect(table.getByText(b)).toBeVisible();
    await expect(table.getByText(a)).toHaveCount(0);
    await search(page, 'zzz-no-such-task-zzz');
    await expect(table.getByText(a)).toHaveCount(0);
  });
});
