import { test, expect, uniq } from './fixtures';
import type { Locator, Page } from '@playwright/test';

/** React Flow needs real pointer movement to connect two handles. */
async function connect(page: Page, from: Locator, to: Locator) {
  const a = await from.boundingBox(); const b = await to.boundingBox();
  if (!a || !b) throw new Error('handle not visible');
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 6 });
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 6 });
  await page.mouse.up();
}
const flowNode = (page: Page, id: string) => page.locator(`.react-flow__node[data-id="${id}"]`);
const toolbar = (page: Page) => page.getByRole('toolbar', { name: 'Workflow toolbar' });

test.describe('workflow studio', () => {
  test('create a blank workflow, build a graph on the canvas, save a new version, reload and see it persisted', async ({ page, api }) => {
    await page.goto('/workflows');
    await page.getByRole('button', { name: 'Blank workflow' }).first().click();
    await expect(page).toHaveURL(/\/workflows\/[0-9a-f-]{36}$/);
    const id = page.url().split('/').pop()!;
    await expect(toolbar(page)).toBeVisible();
    await expect(flowNode(page, 'start')).toBeVisible();
    await expect(page.getByText('v1', { exact: true })).toBeVisible();

    // drag AGENT_TASK from the palette onto the canvas
    const canvas = page.getByLabel('Workflow canvas');
    const box = (await canvas.boundingBox())!;
    const before = await page.locator('.react-flow__node').count();
    await page.getByRole('navigation', { name: 'Node palette' }).getByRole('button', { name: /AGENT_TASK/ }).dragTo(canvas, { targetPosition: { x: box.width * 0.45, y: box.height * 0.72 } });
    await expect(page.locator('.react-flow__node')).toHaveCount(before + 1);
    const agentNode = page.locator('.react-flow__node[data-id^="agent_task"]');
    const agentId = (await agentNode.getAttribute('data-id'))!;
    expect(agentId).toMatch(/^agent_task/);
    await expect(page.getByText('UNSAVED')).toBeVisible();

    // configure through the inspector (the new node is selected)
    const inspector = page.getByLabel('Inspector for Agent task');
    await expect(inspector).toBeVisible();
    await inspector.getByLabel('Title').fill('E2E research step');
    await inspector.getByLabel('Instructions').fill('Summarise the competitor landscape in five bullet points.');
    const agentSelect = inspector.getByLabel('Agent', { exact: true });
    const agentOptions = await agentSelect.locator('option:not([disabled])').evaluateAll((os) => os.map((o) => ({ v: (o as HTMLOptionElement).value, t: o.textContent })).filter((o) => o.v));
    expect(agentOptions.length).toBeGreaterThan(0);
    await agentSelect.selectOption(agentOptions[0]!.v);

    // wire start -> agent -> end
    await connect(page, flowNode(page, 'start').locator('.react-flow__handle.source'), flowNode(page, agentId).locator('.react-flow__handle.target'));
    await connect(page, flowNode(page, agentId).locator('.react-flow__handle.source'), flowNode(page, 'end').locator('.react-flow__handle.target'));
    await expect(page.locator('.react-flow__edge')).toHaveCount(3); // start->end (existing), start->agent, agent->end

    // remove the direct start -> end edge by selecting it and pressing Delete
    await page.locator('.react-flow__edge[data-id="e_start_end"]').locator('.react-flow__edge-interaction, path').first().click({ force: true });
    await page.keyboard.press('Delete');
    await expect(page.locator('.react-flow__edge')).toHaveCount(2);

    await toolbar(page).getByRole('button', { name: 'Validate' }).click();
    await expect(page.getByText('Graph is valid')).toBeVisible();

    await toolbar(page).getByRole('button', { name: 'Save' }).click();
    await expect(page.getByText('Saved as version 2')).toBeVisible();
    await expect(page.getByText('UNSAVED')).toHaveCount(0);
    await expect(page.getByText('v2', { exact: true })).toBeVisible();

    // server side: a NEW immutable version, v1 untouched
    const wf = await api.get(`/workflows/${id}`);
    expect(wf.workflow.currentVersion).toBe(2);
    expect(wf.versions.length).toBe(2);
    const types = wf.graph.nodes.map((n: any) => n.type).sort();
    expect(types).toEqual(['agent_task', 'end', 'start']);
    expect(wf.graph.edges.length).toBe(2);
    const v1 = await api.get(`/workflows/${id}/versions?version=1`);
    expect(JSON.stringify(v1)).not.toContain('E2E research step');

    // reload: the edit is still there
    await page.reload();
    await expect(page.getByText('v2', { exact: true })).toBeVisible();
    await expect(page.locator('.react-flow__node')).toHaveCount(3);
    await expect(flowNode(page, agentId)).toContainText('E2E research step');
    await expect(page.locator('.react-flow__edge')).toHaveCount(2);
  });

  test('invalid connections are refused by the editor and issues are listed', async ({ page, api }) => {
    const g = await api.post('/workflows', { name: uniq('E2E Invalid'), description: '', note: 'e2e', graph: { nodes: [
      { id: 'start', type: 'start', position: { x: 0, y: 0 }, label: 'Start', data: { inputVariables: [] } },
      { id: 'end', type: 'end', position: { x: 420, y: 0 }, label: 'End', data: {} }], edges: [{ id: 'e1', source: 'start', target: 'end' }] } });
    await page.goto(`/workflows/${g.workflow.id}`);
    await expect(flowNode(page, 'start')).toBeVisible();
    // a second Start node is not allowed
    await expect(page.getByRole('navigation', { name: 'Node palette' }).getByRole('button', { name: /START/ })).toBeDisabled();
    // an unconnected node is an issue; the Run button is disabled while errors exist
    await page.getByRole('navigation', { name: 'Node palette' }).getByRole('button', { name: /TOOL_ACTION/ }).click();
    await expect(toolbar(page).getByRole('status')).toContainText(/error/);
    await toolbar(page).getByRole('button', { name: 'Validate' }).click();
    await expect(page.getByRole('list', { name: 'Validation issues' }).getByRole('listitem').first()).toBeVisible();
    // undo removes the node again
    await toolbar(page).getByRole('button', { name: 'Undo' }).click();
    await expect(page.locator('.react-flow__node')).toHaveCount(2);
    await toolbar(page).getByRole('button', { name: 'Redo' }).click();
    await expect(page.locator('.react-flow__node')).toHaveCount(3);
  });

  test('the workflow list shows the workflow, supports duplicate and archive', async ({ page, api }) => {
    const name = uniq('E2E Listed');
    const g = await api.post('/workflows', { name, description: '', note: 'e2e', graph: { nodes: [
      { id: 'start', type: 'start', position: { x: 0, y: 0 }, label: 'Start', data: { inputVariables: [] } },
      { id: 'end', type: 'end', position: { x: 420, y: 0 }, label: 'End', data: {} }], edges: [{ id: 'e1', source: 'start', target: 'end' }] } });
    await page.goto('/workflows');
    const list = page.getByRole('list', { name: 'Workflows' });
    await expect(list.getByText(name, { exact: true })).toBeVisible();
    await page.getByRole('button', { name: `Duplicate ${name}` }).click();
    await expect.poll(async () => (await api.get('/workflows')).items.filter((w: any) => w.name.startsWith(name)).length).toBe(2);
    await page.getByRole('button', { name: `Archive ${name}`, exact: true }).click();
    await page.getByRole('alertdialog').or(page.getByRole('dialog', { name: 'Archive this workflow?' })).getByRole('button', { name: 'Archive' }).click();
    await expect.poll(async () => (await api.get(`/workflows/${g.workflow.id}`)).workflow.archived).toBe(true);
  });
});
