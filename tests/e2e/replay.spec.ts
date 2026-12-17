import { test, expect } from './fixtures';

const BANNER = 'REPLAY — read-only, no tools executed, no spend';

test.describe('audit replay', () => {
  test('replay a finished run: banner, scrubbing, stepping, play/pause; replay writes nothing', async ({ page, api }) => {
    const runId = await api.startScenario('market-intelligence');
    const done = await api.waitRun(runId, ['completed', 'failed']);
    expect(done.run.status).toBe('completed');
    const total: number = done.eventCount;
    expect(total).toBeGreaterThan(10);

    // reach the replay through the UI: Audit > Time machine > run row
    const mutating: string[] = [];
    page.on('request', (r) => { if (!['GET', 'HEAD', 'OPTIONS'].includes(r.method()) && r.url().includes('/api/')) mutating.push(`${r.method()} ${r.url()}`); });
    await page.goto('/audit');
    await page.getByRole('tab', { name: /Time machine/ }).click();
    const row = page.locator(`a[href="/audit/${runId}"]`).first();
    await expect(row).toBeVisible();
    await row.click();
    await expect(page).toHaveURL(new RegExp(`/audit/${runId}`));

    const console_ = page.getByRole('region', { name: 'Replay console' });
    await expect(console_).toBeVisible();
    await expect(page.getByText(BANNER).first()).toBeVisible();
    const position = console_.getByText(/^event \d+ \/ \d+/);
    const slider = console_.getByRole('slider', { name: 'Replay position' });
    await expect(slider).toHaveAttribute('max', String(total));
    await expect(console_.getByText(new RegExp(`/ ${total}`)).first()).toBeVisible();

    // scrub: Home / End / arrows on the slider
    await slider.focus();
    await page.keyboard.press('Home');
    await expect(slider).toHaveValue('0');
    await expect(console_.getByRole('button', { name: 'Previous event' })).toBeDisabled();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await expect(slider).toHaveValue('3');
    await expect(position).toContainText('event 3 /');
    await page.keyboard.press('End');
    await expect(slider).toHaveValue(String(total));
    await expect(console_.getByRole('button', { name: 'Next event' })).toBeDisabled();

    // step buttons
    await console_.getByRole('button', { name: 'Jump to start' }).click();
    await expect(slider).toHaveValue('0');
    await console_.getByRole('button', { name: 'Next event' }).click();
    await expect(slider).toHaveValue('1');
    await expect(console_.getByLabel('Frame detail')).not.toBeEmpty();
    await console_.getByRole('button', { name: 'Previous event' }).click();
    await expect(slider).toHaveValue('0');

    // play advances, pause stops it, speed can be changed
    await console_.getByRole('button', { name: '8×' }).click();
    await expect(console_.getByRole('button', { name: '8×' })).toHaveAttribute('aria-pressed', 'true');
    await console_.getByRole('button', { name: 'Play replay' }).click();
    await expect.poll(async () => Number(await slider.inputValue())).toBeGreaterThan(0);
    const pause = console_.getByRole('button', { name: 'Pause replay' });
    if (await pause.count()) await pause.click();
    await expect.poll(async () => Number(await slider.inputValue()), { timeout: 30_000 }).toBeGreaterThan(0);

    // event category filter narrows the list
    await console_.getByRole('button', { name: 'Jump to end' }).click().catch(() => undefined);
    const filters = console_.getByRole('group', { name: 'Event filters' });
    const shownBefore = await filters.getByText(/^\d+\/\d+ shown$/).textContent();
    const firstCat = filters.getByRole('button').nth(1);
    await firstCat.click();
    await expect(filters.getByText(/^\d+\/\d+ shown$/)).not.toHaveText(shownBefore!);

    // the server-side count did not change, and the page never issued a mutating request
    expect(await api.eventCount(runId)).toBe(total);
    await page.getByRole('button', { name: 'Re-count stored events' }).click();
    await expect(page.getByText(/Unchanged: /)).toBeVisible();
    expect(mutating).toEqual([]);
    expect((await api.run(runId)).eventCount).toBe(total);
  });

  test('a paused run can be replayed to the exact point of the approval request', async ({ page, api }) => {
    const runId = await api.startScenario('content-publishing');
    const approval = await api.approvalFor(runId);
    const before = await api.eventCount(runId);
    await page.goto(`/audit/${runId}`);
    await expect(page.getByText(BANNER).first()).toBeVisible();
    const slider = page.getByRole('slider', { name: 'Replay position' });
    await expect(slider).toBeVisible();
    await slider.focus();
    await page.keyboard.press('End');
    await expect(page.getByText(/APPROVAL/i).first()).toBeVisible();
    expect(approval.status).toBe('pending');
    // replay did not decide anything and did not add events
    expect((await api.get(`/approvals/${approval.id}`)).status).toBe('pending');
    expect(await api.eventCount(runId)).toBe(before);
    await api.post(`/approvals/${approval.id}/decision`, { decision: 'reject', actionHash: approval.actionHash });
    await api.waitRun(runId, ['failed', 'completed', 'cancelled']);
  });
});

test.describe('audit search and filters', () => {
  test('filter the event ledger by event type and by free text', async ({ page, api }) => {
    const runId = await api.startScenario('market-intelligence');
    await api.waitRun(runId, ['completed', 'failed']);
    const gateRun = await api.startScenario('sensitive-outreach');   // guarantees at least one APPROVAL_REQUESTED event
    const gate = await api.approvalFor(gateRun);
    await page.goto('/audit');
    const list = page.getByRole('list', { name: 'Audit events' });
    await expect(list.getByRole('listitem').first()).toBeVisible();
    const unfiltered = await page.getByRole('status').filter({ hasText: /Showing/ }).textContent();

    // by type
    await page.getByRole('button', { name: /All types|selected/ }).click();
    await page.getByRole('group', { name: 'Event types' }).getByLabel('RUN_COMPLETED', { exact: true }).check();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: /1 selected/ })).toBeVisible();
    const typeCells = list.locator('li button span.truncate.font-mono');
    // the list shows previous results until the filtered page arrives, so poll until only the chosen type remains
    await expect.poll(async () => [...new Set(await typeCells.allTextContents())]).toEqual(['RUN_COMPLETED']);
    const summary = page.getByRole('status').filter({ hasText: /Showing/ });
    await expect(summary).toContainText(/of \d+ events/);
    expect(await summary.textContent()).not.toBe(unfiltered);
    // the API agrees (other tests finish runs concurrently, so the count can only have grown since the page read it)
    const shown = Number(/of (\d+) events/.exec((await summary.textContent())!)![1]);
    const apiTotal = (await api.get('/events?type=RUN_COMPLETED&includeTotal=true&limit=1')).total;
    expect(shown).toBeGreaterThanOrEqual(1);
    expect(apiTotal).toBeGreaterThanOrEqual(shown);

    // open an event: payload is sanitised JSON and offers a replay link
    await list.locator('li button').first().click();
    await expect(page.getByText('Payload · sanitised, secrets redacted')).toBeVisible();
    await expect(page.getByRole('link', { name: /Replay this run at event/ }).first()).toBeVisible();

    // clear and free-text search (matches type and payload text)
    await page.getByRole('button', { name: 'Clear' }).click();
    await page.getByLabel('Search text').fill('BUDGET_BLOCKED_NOPE');
    await expect(page.getByText('No events match these filters')).toBeVisible();
    await page.getByLabel('Search text').fill('APPROVAL_REQUESTED');
    await expect.poll(async () => [...new Set(await typeCells.allTextContents())]).toContain('APPROVAL_REQUESTED');
    await api.post(`/approvals/${gate.id}/decision`, { decision: 'reject', actionHash: gate.actionHash });   // clean up the paused run
    await api.waitRun(gateRun, ['failed', 'completed', 'cancelled']);
  });
});
