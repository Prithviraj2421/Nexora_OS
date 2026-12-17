import { test, expect } from './fixtures';
import type { Page } from '@playwright/test';

const WORKFLOW = 'Market intelligence report';

async function dismissToasts(page: Page) { await page.keyboard.press('Escape').catch(() => undefined); }

test.describe('mission control and live runs', () => {
  test('quick launch: choose a workflow, see preflight, launch, follow the run live to completion', async ({ page, api }) => {
    const wf = (await api.get('/workflows')).items.find((w: any) => w.name === WORKFLOW);
    expect(wf, `seeded workflow "${WORKFLOW}"`).toBeTruthy();
    const detail = await api.get(`/workflows/${wf.id}`);
    const start = detail.graph.nodes.find((n: any) => n.type === 'start');
    const vars: Array<{ name: string; required: boolean }> = start.data.inputVariables;

    await page.goto('/');
    await expect(page.getByRole('button', { name: 'Resolve blockers to launch' }).or(page.getByRole('button', { name: 'Launch mission' }))).toBeDisabled();
    await page.getByRole('combobox', { name: 'Workflow' }).click();
    await page.getByRole('option', { name: WORKFLOW }).click();

    // required inputs gate the launch button
    for (const v of vars.filter((x) => x.required)) {
      await expect(page.getByLabel(new RegExp(`^${v.name} \\(required\\)`))).toBeVisible();
    }
    if (vars.some((v) => v.required)) await expect(page.getByRole('button', { name: 'Resolve blockers to launch' })).toBeDisabled();
    for (const [i, v] of vars.entries()) {
      if (v.required) await page.locator(`#ql-in-${i}`).fill(`E2E ${v.name}: Asteriq competitor pricing`);
    }
    await expect(page.getByText('Preflight passed')).toBeVisible();
    const launch = page.getByRole('button', { name: 'Launch mission' });
    await expect(launch).toBeEnabled();
    await launch.click();

    // lands on the run page; events stream in and the run completes
    await expect(page).toHaveURL(/\/runs\/[0-9a-f-]{36}$/);
    const runId = page.url().split('/').pop()!;
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    const eventsStat = page.locator('dt', { hasText: /^Events$/ }).locator('xpath=following-sibling::dd');
    const seen: number[] = [];
    await expect.poll(async () => { const n = Number((await eventsStat.textContent())?.trim() ?? 0); seen.push(n); return n; }, { timeout: 60_000 }).toBeGreaterThan(5);
    const done = await api.waitRun(runId, ['completed', 'failed', 'cancelled']);
    expect(done.run.status).toBe('completed');
    await expect(page.locator('header').filter({ has: page.getByRole('heading', { level: 1 }) }).getByText('Completed', { exact: true })).toBeVisible();
    expect(done.simulated).toBe(true);
    // the page reflects the final stored event count (no stale snapshot)
    await expect.poll(async () => Number((await eventsStat.textContent())?.trim())).toBe(done.eventCount);
    expect(Math.max(...seen)).toBeGreaterThan(0);
    await expect(page.getByText('SIMULATED').first()).toBeVisible();
  });

  test('Live Runs lists an in-flight run, updates its status without a reload, and filters by status', async ({ page, api }) => {
    const runId = await api.startScenario('market-intelligence');
    await page.goto('/runs');
    const link = page.locator(`a[href="/runs/${runId}"]`);
    await expect(link).toBeVisible({ timeout: 30_000 });
    // the row eventually shows the final state through live invalidation or polling
    await expect(link.getByText('Completed', { exact: true })).toBeVisible({ timeout: 90_000 });
    await expect(link.getByText(/\d+\/\d+ steps/)).toBeVisible();
    // status filter
    await page.getByRole('group', { name: 'Filter runs by status' }).getByRole('button', { name: /^Failed/ }).click();
    await expect(page.locator(`a[href="/runs/${runId}"]`)).toHaveCount(0);
    await page.getByRole('group', { name: 'Filter runs by status' }).getByRole('button', { name: /^Completed/ }).click();
    await expect(page.locator(`a[href="/runs/${runId}"]`)).toBeVisible();
    await link.click();
    await expect(page).toHaveURL(new RegExp(`/runs/${runId}$`));
  });

  test('a run can be cancelled from its page', async ({ page, api }) => {
    const runId = await api.startScenario('content-publishing');   // pauses for approval, so it stays active
    await api.approvalFor(runId);
    await page.goto(`/runs/${runId}`);
    await expect(page.getByText('Paused: waiting for your approval')).toBeVisible();
    await page.getByRole('button', { name: /Cancel run/i }).first().click();
    const confirm = page.getByRole('alertdialog').or(page.getByRole('dialog')).filter({ hasText: /cancel/i });
    await confirm.getByRole('button', { name: /Cancel run|Confirm|Yes/i }).last().click();
    await expect.poll(async () => (await api.run(runId)).run.status).toBe('cancelled');
    await dismissToasts(page);
  });
});

test.describe('agent constellation', () => {
  test('agents can be inspected from the list and from the 2D view; the inspector shows real data', async ({ page, api }) => {
    const agents = (await api.get('/agents?status=active&limit=50')).items as any[];
    expect(agents.length).toBeGreaterThan(2);
    await page.goto('/');
    const panel = page.getByRole('region', { name: 'Agent constellation' });
    await expect(panel).toBeVisible();
    const toggle = panel.getByRole('button', { name: /^(2D|3D) view$/ });
    if ((await toggle.textContent())?.startsWith('2D')) await toggle.click();   // force the accessible 2D rendering
    await expect(panel.getByRole('group', { name: /^Agent constellation, \d+ agents/ })).toBeVisible();

    const list = panel.getByRole('list', { name: 'Agents' });
    await expect(list.getByRole('button')).toHaveCount(agents.length);
    const first = agents[0];
    await list.getByRole('button', { name: new RegExp(first.name) }).click();
    const inspector = panel.getByRole('complementary', { name: `Agent inspector: ${first.name}` });
    await expect(inspector).toBeVisible();
    await expect(inspector.getByText(first.role, { exact: false })).toBeVisible();
    if (first.allowedTools.length) await expect(inspector.getByText(`tool:${first.allowedTools[0]}`)).toBeVisible();
    await expect(inspector.getByRole('meter', { name: 'Budget used' })).toBeVisible();

    // select a different agent directly in the 2D diagram
    const second = agents[1];
    await panel.getByRole('group', { name: /^Agent constellation, / }).getByRole('button', { name: new RegExp(`^${second.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}, `) }).click();
    await expect(panel.getByRole('complementary', { name: `Agent inspector: ${second.name}` })).toBeVisible();
    await expect(panel.getByRole('complementary', { name: `Agent inspector: ${first.name}` })).toHaveCount(0);

    // keyboard: close the inspector
    await panel.getByRole('button', { name: 'Close inspector' }).click();
    await expect(panel.getByRole('complementary', { name: /^Agent inspector/ })).toHaveCount(0);

    // "Open agent" navigates to the roster with that agent selected
    await list.getByRole('button', { name: new RegExp(second.name) }).click();
    await panel.getByRole('button', { name: /Open agent/ }).click();
    await expect(page).toHaveURL(/\/agents/);
  });
});
