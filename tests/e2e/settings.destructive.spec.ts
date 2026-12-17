import { test, expect, uniq } from './fixtures';

// Runs in the "destructive" project: alone, after every other spec. Safe because the whole stack is isolated.
test.describe('settings danger zone', () => {
  test('type-to-confirm demo reset removes demo runs but keeps user-created records', async ({ page, api }) => {
    const agentName = uniq('E2E Survivor Agent');
    const taskTitle = uniq('E2E Survivor Task');
    const memTitle = uniq('E2E Survivor Memo');
    const agent = await api.post('/agents', { name: agentName, role: 'Survivor', description: 'must survive reset', systemInstructions: 'Be careful and never invent facts.', capabilityTags: ['e2e'], allowedTools: ['read_document'], budgetLimitMicro: 500_000 });
    const task = await api.post('/tasks', { title: taskTitle, objective: 'Must survive the demo reset.', priority: 'low', routing: 'manual' });
    const mem = await api.post('/memory', { title: memTitle, content: `survivor ${Math.random().toString(36).slice(2)} note`, tags: ['e2e'] });
    const runId = await api.startScenario('market-intelligence');
    await api.waitRun(runId, ['completed', 'failed']);
    expect((await api.get('/runs?limit=1')).items.length).toBe(1);

    await page.goto('/settings');
    await page.getByRole('link', { name: 'Danger zone' }).click();
    await page.getByRole('button', { name: 'Reset demo data…' }).click();
    const dialog = page.getByRole('dialog', { name: 'Reset demo data?' });
    await expect(dialog).toBeVisible();
    const confirm = dialog.getByRole('button', { name: 'Reset demo data' });
    await expect(confirm).toBeDisabled();
    await dialog.getByLabel(/Type RESET DEMO DATA to confirm/).fill('reset demo data');   // wrong case
    await expect(confirm).toBeDisabled();
    await expect(dialog.getByLabel(/Type RESET DEMO DATA/)).toHaveAttribute('aria-invalid', 'true');
    await dialog.getByLabel(/Type RESET DEMO DATA/).fill('RESET DEMO DATA');
    await expect(confirm).toBeEnabled();
    await confirm.click();
    await expect(dialog).toBeHidden();

    // demo runs are gone ...
    await expect.poll(async () => (await api.raw('get', `/runs/${runId}`)).status).toBe(404);
    expect((await api.get('/runs?limit=5')).items.length).toBe(0);
    // ... the user's records survive
    expect((await api.get(`/agents/${agent.id}`)).name).toBe(agentName);
    expect((await api.get(`/tasks/${task.id}`)).title).toBe(taskTitle);
    expect((await api.get(`/memory/${mem.entry?.id ?? mem.id}`)).title).toBe(memTitle);
    // ... and the seeded demo is intact: the five agents and the scenario workflows are still there
    const names = (await api.get('/agents?limit=200')).items.map((a: any) => a.name);
    for (const n of ['Nexus', 'Atlas', 'Vector', 'Scribe', 'Sentinel']) expect(names).toContain(n);
    expect((await api.get('/workflows')).items.some((w: any) => w.name === 'Market intelligence report')).toBe(true);
    // a second reset through the API is a no-op, a wrong confirmation is refused
    expect((await api.raw('post', '/demo/reset', { confirm: 'nope' })).status).toBe(400);
    // the platform still works after a reset: scenarios can be started again
    const again = await api.startScenario('market-intelligence');
    expect((await api.waitRun(again, ['completed', 'failed'])).run.status).toBe('completed');
  });

  test('cancel keeps everything', async ({ page, api }) => {
    const runId = await api.startScenario('market-intelligence');
    await api.waitRun(runId, ['completed', 'failed']);
    await page.goto('/settings');
    await page.getByRole('button', { name: 'Reset demo data…' }).click();
    const dialog = page.getByRole('dialog', { name: 'Reset demo data?' });
    await dialog.getByLabel(/Type RESET DEMO DATA/).fill('RESET DEMO DATA');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toBeHidden();
    expect((await api.raw('get', `/runs/${runId}`)).status).toBe(200);
  });
});
