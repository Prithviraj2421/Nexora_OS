import { test, expect, type Api } from './fixtures';
import type { Page } from '@playwright/test';

/** Opens the approval in the inbox (real navigation through the list, not a deep link). */
async function openApproval(page: Page, approvalId: string, title: string) {
  await page.goto('/approvals');
  await page.getByLabel('Search approvals').fill(title.slice(0, 18));
  const link = page.locator(`a[href="/approvals/${approvalId}"]`);
  await expect(link).toBeVisible();
  await link.click();
  await expect(page).toHaveURL(new RegExp(`/approvals/${approvalId}$`));
  await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
}
/** High/critical-risk approvals require an explicit review acknowledgement before Approve is enabled. */
async function acknowledgeIfNeeded(page: Page) {
  const approve = page.getByRole('button', { name: 'Approve', exact: true });
  await expect(approve).toBeVisible();
  if (await approve.isDisabled()) await page.getByRole('checkbox', { name: /I reviewed the preview/ }).check();
  await expect(approve).toBeEnabled();
}
const tabs = (page: Page) => page.getByRole('tablist', { name: 'Run detail sections' });
async function openArtifacts(page: Page) { await tabs(page).getByRole('tab', { name: /^Artifacts/ }).click(); }

test.describe('approval gates (simulation)', () => {
  test('approving content-publishing: the run pauses, the operator approves, the run completes and the published artifact is visible', async ({ page, api }) => {
    const runId = await api.startScenario('content-publishing');
    const approval = await api.approvalFor(runId);
    expect(approval.status).toBe('pending');
    expect(approval.proposedTool).toBe('publish_report');
    await expect.poll(async () => (await api.run(runId)).run.status).toBe('paused_approval');
    // nothing is published before the decision
    expect((await api.run(runId)).artifacts.some((a: any) => a.kind === 'published_report')).toBe(false);

    await page.goto(`/runs/${runId}`);
    await expect(page.getByText('Paused: waiting for your approval')).toBeVisible();

    await openApproval(page, approval.id, approval.title);
    await expect(page.getByText(/publish/i).first()).toBeVisible();
    await acknowledgeIfNeeded(page);
    await page.getByRole('button', { name: 'Approve', exact: true }).click();
    await expect(page.getByText('Decision record')).toBeVisible();
    await expect(page.getByText('Approved', { exact: true }).first()).toBeVisible();

    const done = await api.waitRun(runId, ['completed', 'failed']);
    expect(done.run.status).toBe('completed');
    const published = done.artifacts.find((a: any) => a.kind === 'published_report');
    expect(published, 'published_report artifact').toBeTruthy();
    const full = await api.get(`/artifacts/${published.id}`);
    expect(full.content).toContain('DEMONSTRATION');
    expect(full.simulated).toBe(true);

    // the approval was consumed exactly once and recorded in the history tab
    const after = await api.get(`/approvals/${approval.id}`);
    expect(after.status).toBe('approved');
    expect(after.consumedAt).toBeTruthy();

    await page.goto(`/runs/${runId}`);
    await expect(page.getByText('Completed', { exact: true }).first()).toBeVisible();
    await openArtifacts(page);
    await page.getByRole('button', { name: /PUBLISHED \(demo\)/ }).click();
    await expect(page.getByText(/DEMONSTRATION/).first()).toBeVisible();

    await page.goto('/approvals');
    await page.getByRole('tab', { name: 'Decision history' }).click();
    await expect(page.locator(`a[href="/approvals/${approval.id}"]`)).toBeVisible();
  });

  test('rejecting sensitive-outreach: the tool never runs, no outbox artifact exists, the run ends as failed (approval_rejected)', async ({ page, api }) => {
    const runId = await api.startScenario('sensitive-outreach');
    const approval = await api.approvalFor(runId);
    await openApproval(page, approval.id, approval.title);
    await page.getByLabel(/^Comment/).fill('E2E: external e-mail not allowed');
    await page.getByRole('button', { name: 'Reject', exact: true }).click();
    await expect(page.getByText('Decision record')).toBeVisible();
    await expect(page.getByText('Rejected', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('E2E: external e-mail not allowed')).toBeVisible();

    const done = await api.waitRun(runId, ['failed', 'completed', 'cancelled']);
    expect(done.run.status).toBe('failed');
    expect(JSON.stringify(done.run)).toContain('approval_rejected');
    expect(done.artifacts.some((a: any) => a.kind === 'outbox_email')).toBe(false);
    expect(done.toolCalls.some((t: any) => t.toolName === 'send_external_email' && t.status === 'completed')).toBe(false);
    expect((await api.get(`/approvals/${approval.id}`)).status).toBe('rejected');
    expect((await api.get(`/approvals/${approval.id}`)).consumedAt ?? null).toBeNull();

    await page.goto(`/runs/${runId}`);
    await expect(page.getByText('Failed', { exact: true }).first()).toBeVisible();
    await openArtifacts(page);
    await expect(page.getByRole('button', { name: /OUTBOX/ })).toHaveCount(0);
    // the audit trail says why, and records the rejection
    const evs = (await api.get(`/events?run=${runId}&limit=200`)).items.map((e: any) => e.type);
    expect(evs).toContain('APPROVAL_REJECTED');
  });

  test('a decided approval cannot be decided again (server refuses with APPROVAL_NOT_PENDING)', async ({ api }) => {
    const runId = await api.startScenario('sensitive-outreach');
    const a = await api.approvalFor(runId);
    const r1 = await api.post(`/approvals/${a.id}/decision`, { decision: 'reject', actionHash: a.actionHash });
    expect(r1.outcome).toBe('rejected');
    const r2 = await api.raw('post', `/approvals/${a.id}/decision`, { decision: 'approve', actionHash: a.actionHash });
    expect(r2.status).toBe(409);
    expect(r2.body.error.code).toBe('APPROVAL_NOT_PENDING');
    await api.waitRun(runId, ['failed', 'completed', 'cancelled']);
  });

  test('an approval with a wrong action hash is refused and changes nothing', async ({ api }) => {
    const runId = await api.startScenario('content-publishing');
    const a = await api.approvalFor(runId);
    const r = await api.raw('post', `/approvals/${a.id}/decision`, { decision: 'approve', actionHash: 'f'.repeat(64) });
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('HASH_MISMATCH');
    expect((await api.get(`/approvals/${a.id}`)).status).toBe('pending');
    await api.post(`/approvals/${a.id}/decision`, { decision: 'reject', actionHash: a.actionHash });   // clean up so the run ends
    await api.waitRun(runId, ['failed', 'completed', 'cancelled']);
  });
});

async function startBreach(api: Api) {
  const runId = await api.startScenario('budget-breach');
  await api.waitRun(runId, ['paused_budget', 'failed', 'completed']);
  return runId;
}

test.describe('budget firewall', () => {
  // both tests create a budget-breach run; run budgets share one name, so they must not overlap (the 2nd relies on the 1st having acknowledged its incident)
  test.describe.configure({ mode: 'serial' });

  test('budget-breach: the run pauses on budget, the incident and the reason are visible in the Budget page', async ({ page, api }) => {
    const runId = await startBreach(api);
    const run = await api.run(runId);
    expect(run.run.status).toBe('paused_budget');
    const incidents = (await api.get(`/budgets/incidents?kind=breach&runId=${runId}`)).items;
    expect(incidents.length).toBeGreaterThan(0);
    const incident = incidents[0];
    expect(incident.acknowledged).toBe(false);

    // run page: paused with a reason
    await page.goto(`/runs/${runId}`);
    await expect(page.getByText('Paused: budget exhausted')).toBeVisible();
    await expect(page.getByText(/Blocked on/)).toBeVisible();

    // budget page: the breach incident for this run with its message
    await page.goto('/budget');
    const panel = page.locator('#incidents');
    await expect(panel).toBeVisible();
    const item = panel.getByRole('listitem').filter({ has: page.locator(`a[href="/runs/${runId}"]`) }).first();
    await expect(item).toBeVisible();
    await expect(item.getByText('Breach', { exact: true })).toBeVisible();
    await expect(item.getByText(incident.message, { exact: false })).toBeVisible();
    await expect(page.getByText(/The blocked step did not run and nothing was spent beyond the limit/)).toBeVisible();

    // acknowledging moves it out of "Open"
    await item.getByRole('button', { name: 'Acknowledge' }).click();
    await expect(page.getByText('Incident acknowledged')).toBeVisible();
    await expect.poll(async () => (await api.get(`/budgets/incidents?runId=${runId}`)).items[0].acknowledged).toBe(true);
    await panel.getByRole('tab', { name: 'All' }).click();
    await expect(panel.getByRole('listitem').filter({ has: page.locator(`a[href="/runs/${runId}"]`) }).getByText('Acknowledged')).toBeVisible();

    // the firewall held: settled + reserved never exceed the run budget
    const b = (await api.run(runId)).budget;
    expect(b.settledMicro + b.reservedMicro).toBeLessThanOrEqual(b.limitMicro);
  });

  test('a budget increase request creates an approval and does not change the limit until it is approved', async ({ page, api }) => {
    const runId = await startBreach(api);
    const before = (await api.run(runId)).budget;
    const newLimit = before.limitMicro + 50_000;

    await page.goto('/budget');
    // the breach banner presets the form with the blocked budget (the previous test acknowledged its own incident, so this is the only open one)
    await page.getByRole('button', { name: 'Request a higher limit' }).click();
    const form = page.locator('#increase');
    await expect(form.getByRole('combobox', { name: 'Budget' })).toContainText('Budget breach');
    // validation first
    await form.getByLabel('New limit (USD)').fill('abc');
    await form.getByLabel('New limit (USD)').blur();
    await expect(form.getByText(/Enter a dollar amount/)).toBeVisible();
    await form.getByLabel('New limit (USD)').fill((newLimit / 1_000_000).toFixed(6));
    await form.getByLabel('Reason').fill('E2E: need more headroom to finish the research step');
    await form.getByRole('button', { name: 'Request approval' }).click();
    await expect(page.getByText('Approval requested')).toBeVisible();
    const link = form.getByRole('link', { name: /Review/ });
    await expect(link).toBeVisible();

    expect((await api.run(runId)).budget.limitMicro).toBe(before.limitMicro);   // unchanged until approved
    await link.click();
    await expect(page).toHaveURL(/\/approvals\/[0-9a-f-]{36}$/);
    await acknowledgeIfNeeded(page);
    await page.getByRole('button', { name: 'Approve', exact: true }).click();
    await expect(page.getByText(/limit is now/)).toBeVisible();
    await expect.poll(async () => (await api.run(runId)).budget.limitMicro).toBe(newLimit);
    // the blocked step is re-queued: the run leaves paused_budget
    const done = await api.waitRun(runId, ['completed', 'failed', 'cancelled']);
    expect(done.run.status).toBe('completed');
  });
});
