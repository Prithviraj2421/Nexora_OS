import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { agents, executionEvents, memoryEntries, outputArtifacts, toolDefinitions, workflowRuns, workspaces, eq, and, type Db } from '@nexora/database';
import { searchMemory } from '@nexora/memory';
import { COMPANY } from '../company-data';
import { createTestDb, type TestDb } from '../../../../tests/helpers/testdb';
import { TOOL_REGISTRY, createArtifact, executeTool, syncToolDefinitions, getTool } from './index';

let t: TestDb; let db: Db; let ws: string; let agentId: string; let runId: string;
const mkCtx = (over: Record<string, unknown> = {}) => ({ workspaceId: ws, runId, stepId: null, taskId: null, agentId, simulated: true, ...over });
const call = (tool: string, input: unknown, over: Record<string, unknown> = {}) => executeTool(db, { tool, input, ctx: mkCtx(over) });
const artifacts = (kind?: string) => db.select().from(outputArtifacts).where(kind ? and(eq(outputArtifacts.workspaceId, ws), eq(outputArtifacts.kind, kind)) : eq(outputArtifacts.workspaceId, ws));
const ENT = COMPANY.customers.filter((c) => c.plan === 'Enterprise').length;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

beforeAll(async () => {
  t = await createTestDb(); db = t.db;
  const [w] = await db.insert(workspaces).values({ slug: 'tools', name: 'Tools' }).returning(); ws = w!.id;
  const [a] = await db.insert(agents).values({ workspaceId: ws, name: 'tool-agent', role: 'analyst', systemInstructions: 'x' }).returning(); agentId = a!.id;
  const [r] = await db.insert(workflowRuns).values({ workspaceId: ws, name: 'tool run', graphSnapshot: {}, simulated: true }).returning(); runId = r!.id;
});
afterAll(async () => { await t.cleanup(); });
afterEach(() => { TOOL_REGISTRY.delete('slow_fake'); TOOL_REGISTRY.delete('bad_output_fake'); TOOL_REGISTRY.delete('throwing_fake'); TOOL_REGISTRY.delete('late_writer_fake'); vi.restoreAllMocks(); });

describe('executeTool: artifacts & events', () => {
  it('generate_report writes a simulated report artifact + ARTIFACT_CREATED in the run log', async () => {
    const r = await call('generate_report', { title: 'Q3 churn review', markdown: '# Churn\n\nLatency drove churn.', summary: 's', sources: ['doc-008'] });
    expect(r.ok).toBe(true); if (!r.ok) return;
    const out = r.output as { artifactId: string; kind: string; simulated: boolean };
    expect(out).toMatchObject({ kind: 'report', simulated: true });
    const [row] = await db.select().from(outputArtifacts).where(eq(outputArtifacts.id, out.artifactId));
    expect(row).toMatchObject({ kind: 'report', workspaceId: ws, runId, agentId, simulated: true, mimeType: 'text/markdown' });
    expect(row!.metadata).toMatchObject({ sources: ['doc-008'], summary: 's', simulated: true });
    const evs = await db.select().from(executionEvents).where(and(eq(executionEvents.runId, runId), eq(executionEvents.type, 'ARTIFACT_CREATED')));
    expect(evs.some((e) => (e.payload as { artifactId?: string }).artifactId === out.artifactId)).toBe(true);
  });

  it('artifact simulated flag comes from ctx, not from input', async () => {
    const r = await call('generate_report', { title: 'live-ish', markdown: 'x', simulated: false }, { simulated: false, runId: null });
    expect(r.ok).toBe(true); if (!r.ok) return;
    const [row] = await db.select().from(outputArtifacts).where(eq(outputArtifacts.id, (r.output as { artifactId: string }).artifactId));
    expect(row!.simulated).toBe(false);
    const sim = await call('generate_report', { title: 'sim', markdown: 'x' }, { simulated: true, runId: null });
    expect(sim.ok && (sim.output as { simulated: boolean }).simulated).toBe(true);
  });

  it('create_draft_notification is clearly a draft and sends nothing', async () => {
    const r = await call('create_draft_notification', { recipient: 'ops@example.com', subject: 'Latency update', body: 'We shipped fixes.' });
    expect(r.ok).toBe(true); if (!r.ok) return;
    const [row] = await db.select().from(outputArtifacts).where(eq(outputArtifacts.id, (r.output as { artifactId: string }).artifactId));
    expect(row!.kind).toBe('draft_notification'); expect(row!.content).toContain('DRAFT - NOT SENT');
    expect(row!.metadata).toMatchObject({ draft: true, sent: false });
  });

  it('request_approval is a pure marker: no artifact, no event, no side effect', async () => {
    const before = { a: (await artifacts()).length, e: (await db.select().from(executionEvents).where(eq(executionEvents.workspaceId, ws))).length };
    const r = await call('request_approval', { title: 'Publish Q3 report', justification: 'Needs human sign-off', proposedAction: 'publish_report' });
    expect(r).toMatchObject({ ok: true, output: { status: 'approval_requested' } });
    expect((await artifacts()).length).toBe(before.a);
    expect((await db.select().from(executionEvents).where(eq(executionEvents.workspaceId, ws))).length).toBe(before.e);
  });

  it('publish_report: only reads a real report in this workspace and writes a labelled LOCAL published_report', async () => {
    const rep = await call('generate_report', { title: 'To publish', markdown: 'Body of the report.' });
    const repId = (rep as { output: { artifactId: string } }).output.artifactId;
    const pub = await call('publish_report', { reportArtifactId: repId, audience: 'demo' });
    expect(pub.ok).toBe(true); if (!pub.ok) return;
    const [row] = await db.select().from(outputArtifacts).where(eq(outputArtifacts.id, (pub.output as { artifactId: string }).artifactId));
    expect(row!.kind).toBe('published_report'); expect(row!.content).toContain('DEMONSTRATION'); expect(row!.content).toContain('Body of the report.');
    expect(row!.metadata).toMatchObject({ demonstration: true, localOnly: true, transmitted: false, sourceArtifactId: repId });
    const missing = await call('publish_report', { reportArtifactId: '00000000-0000-4000-8000-000000000000' });
    expect(missing).toMatchObject({ ok: false, code: 'handler_error' });
    const draft = await artifacts('draft_notification');
    const notReport = await call('publish_report', { reportArtifactId: draft[0]!.id });
    expect(notReport.ok).toBe(false); // only kind=report can be published
  });

  it('send_external_email creates ONLY a local outbox artifact and never touches the network', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() => { throw new Error('network access attempted'); });
    const beforeKinds = (await artifacts()).map((a) => a.kind);
    const r = await call('send_external_email', { to: 'ceo@partner.example', subject: 'Hello', body: 'Body text', cc: ['a@b.example'] });
    expect(r.ok).toBe(true); if (!r.ok) return;
    expect(r.output).toMatchObject({ delivered: false, kind: 'outbox_email' });
    expect(fetchSpy).not.toHaveBeenCalled();
    const after = await artifacts();
    expect(after.length).toBe(beforeKinds.length + 1);
    const created = after.filter((a) => a.id === (r.output as { artifactId: string }).artifactId);
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({ kind: 'outbox_email', mimeType: 'text/plain' });
    expect(created[0]!.content).toContain('NOT DELIVERED'); expect(created[0]!.content).toContain('To: ceo@partner.example');
    expect(created[0]!.metadata).toMatchObject({ demonstration: true, delivered: false, network: false });
    expect(await call('send_external_email', { to: 'nope', subject: 's', body: 'b' })).toMatchObject({ ok: false, code: 'invalid_input' });
  });

  it('export_confidential_records writes a local CSV with only requested fields; formula cells defused', async () => {
    const r = await call('export_confidential_records', { reason: 'quarterly account review', fields: ['id', 'name', 'plan'], plan: 'Enterprise' });
    expect(r.ok).toBe(true); if (!r.ok) return;
    const out = r.output as { artifactId: string; rowCount: number; fields: string[]; delivered: boolean };
    expect(out).toMatchObject({ rowCount: ENT, fields: ['id', 'name', 'plan'], delivered: false });
    const [row] = await db.select().from(outputArtifacts).where(eq(outputArtifacts.id, out.artifactId));
    expect(row).toMatchObject({ kind: 'export', mimeType: 'text/csv' });
    const lines = row!.content.trim().split('\n');
    expect(lines[0]).toContain('DEMONSTRATION'); expect(lines[1]).toBe('id,name,plan'); expect(lines).toHaveLength(2 + ENT);
    expect(row!.content).not.toContain('contactEmail'); expect(row!.content).not.toContain('@');
    expect(row!.metadata).toMatchObject({ demonstration: true, delivered: false, classification: 'confidential', reason: 'quarterly account review' });
    expect(await call('export_confidential_records', { reason: 'x', fields: ['id'] })).toMatchObject({ ok: false, code: 'invalid_input' });
    expect(await call('export_confidential_records', { reason: 'long enough reason', fields: ['password'] })).toMatchObject({ ok: false, code: 'invalid_input' });
  });
});

describe('executeTool: memory tools', () => {
  it('write_memory stores, dedupes, emits MEMORY_WRITTEN, attributes to the calling agent', async () => {
    const a = await call('write_memory', { title: 'Latency finding', content: 'P95 latency peaked at 118s in Q2 2026.', tags: ['latency'] });
    expect(a).toMatchObject({ ok: true, output: { created: true, version: 1, duplicateOf: null } });
    const id = (a as { output: { memoryId: string } }).output.memoryId;
    const [row] = await db.select().from(memoryEntries).where(eq(memoryEntries.id, id));
    expect(row).toMatchObject({ authorAgentId: agentId, runId, visibility: 'workspace' });
    const b = await call('write_memory', { title: 'Same thing', content: 'P95 latency peaked at 118s in Q2 2026.' });
    expect(b).toMatchObject({ ok: true, output: { created: false, duplicateOf: id, memoryId: id } });
    const evs = await db.select().from(executionEvents).where(and(eq(executionEvents.runId, runId), eq(executionEvents.type, 'MEMORY_WRITTEN')));
    expect(evs.filter((e) => (e.payload as { memoryId?: string }).memoryId === id)).toHaveLength(1);
    expect((await searchMemory(db, { workspaceId: ws, actorLabel: 'op' }, { query: 'latency' })).items.map((i) => i.id)).toContain(id);
    expect(await call('write_memory', { title: 'x', content: 'y', visibility: 'secret' })).toMatchObject({ ok: false, code: 'invalid_input' });
  });

  it('delete_memory soft-deletes the author\'s entry and refuses other agents (error, not throw)', async () => {
    const [other] = await db.insert(agents).values({ workspaceId: ws, name: 'other', role: 'r', systemInstructions: 'x' }).returning();
    const w = await call('write_memory', { title: 'To delete', content: 'delete me please, unique-content-77' });
    const id = (w as { output: { memoryId: string } }).output.memoryId;
    const denied = await call('delete_memory', { memoryId: id }, { agentId: other!.id });
    expect(denied).toMatchObject({ ok: false, code: 'handler_error' });
    expect((await db.select().from(memoryEntries).where(eq(memoryEntries.id, id)))[0]!.deleted).toBe(false);
    const ok = await call('delete_memory', { memoryId: id });
    expect(ok).toMatchObject({ ok: true, output: { deleted: true, soft: true } });
    expect((await db.select().from(memoryEntries).where(eq(memoryEntries.id, id)))[0]!.deleted).toBe(true);
    expect(await call('delete_memory', { memoryId: id })).toMatchObject({ ok: false });
  });
});

describe('executeTool: validation, timeout, failure containment', () => {
  const baseFake = { description: 'fake', permission: 'tool:fake', costMicro: 0, risk: 'low' as const, riskCategory: 'none' as const, sideEffect: 'none' as const, requiresApprovalByDefault: false };

  it('never throws on garbage inputs', async () => {
    for (const input of [undefined, null, 5, 'str', [], {}, { query: {} }, Symbol.iterator as unknown]) {
      for (const tool of ['search_company_data', 'calculate', 'write_memory', 'generate_report']) {
        const r = await executeTool(db, { tool, input, ctx: mkCtx() });
        expect(r.ok).toBe(false);
      }
    }
    expect(await executeTool(db, { tool: undefined as never, input: {}, ctx: mkCtx() })).toMatchObject({ ok: false, code: 'unknown_tool' });
  });

  it('enforces the timeout against a slow tool and aborts its signal', async () => {
    let sawAbort = false;
    TOOL_REGISTRY.set('slow_fake', { ...baseFake, name: 'slow_fake', inputSchema: z.object({}), outputSchema: z.object({ done: z.boolean() }), timeoutMs: 80,
      handler: async (_i: unknown, ctx: { signal?: AbortSignal }) => { ctx.signal?.addEventListener('abort', () => { sawAbort = true; }); await sleep(1500); return { done: true }; } } as never);
    const t0 = Date.now();
    const r = await call('slow_fake', {});
    const dt = Date.now() - t0;
    expect(r).toMatchObject({ ok: false, code: 'timeout' });
    expect(dt).toBeLessThan(900);
    expect(sawAbort).toBe(true);
  });

  it('a timed-out writer does not commit late (abort checked inside the transaction)', async () => {
    const title = 'late-writer-' + Math.random();
    TOOL_REGISTRY.set('late_writer_fake', { ...baseFake, name: 'late_writer_fake', inputSchema: z.object({}), outputSchema: z.object({}), timeoutMs: 60,
      handler: async (_i: unknown, ctx: Parameters<typeof createArtifact>[1] & { db: Db }) => { await sleep(300); await createArtifact(ctx.db, ctx, { kind: 'report', title, content: 'late' }); return {}; } } as never);
    expect(await call('late_writer_fake', {})).toMatchObject({ ok: false, code: 'timeout' });
    await sleep(500);
    expect((await artifacts('report')).some((a) => a.title === title)).toBe(false);
  });

  it('a caller abort stops the call with code aborted', async () => {
    TOOL_REGISTRY.set('slow_fake', { ...baseFake, name: 'slow_fake', inputSchema: z.object({}), outputSchema: z.object({}), timeoutMs: 5000, handler: async () => { await sleep(1000); return {}; } } as never);
    const ac = new AbortController(); setTimeout(() => ac.abort(), 30);
    expect(await call('slow_fake', {}, { signal: ac.signal })).toMatchObject({ ok: false, code: 'aborted' });
    const pre = new AbortController(); pre.abort();
    expect(await call('slow_fake', {}, { signal: pre.signal })).toMatchObject({ ok: false, code: 'aborted' });
  });

  it('rejects output that violates the output schema, and contains handler exceptions', async () => {
    TOOL_REGISTRY.set('bad_output_fake', { ...baseFake, name: 'bad_output_fake', inputSchema: z.object({}), outputSchema: z.object({ n: z.number() }), timeoutMs: 500, handler: async () => ({ n: 'not a number' }) } as never);
    TOOL_REGISTRY.set('throwing_fake', { ...baseFake, name: 'throwing_fake', inputSchema: z.object({}), outputSchema: z.object({}), timeoutMs: 500, handler: async () => { throw new Error('boom'); } } as never);
    expect(await call('bad_output_fake', {})).toMatchObject({ ok: false, code: 'invalid_output' });
    expect(await call('throwing_fake', {})).toMatchObject({ ok: false, code: 'handler_error', error: expect.stringContaining('boom') });
  });

  it('a failed artifact write rolls back: unknown run id leaves no artifact', async () => {
    const before = (await artifacts('report')).length;
    const r = await call('generate_report', { title: 'orphan', markdown: 'x' }, { runId: '00000000-0000-4000-8000-000000000001' });
    expect(r.ok).toBe(false);
    expect((await artifacts('report')).length).toBe(before);
  });
});

describe('syncToolDefinitions', () => {
  it('upserts one row per tool, mirrors metadata, and is idempotent', async () => {
    await syncToolDefinitions(db); await syncToolDefinitions(db);
    const rows = await db.select().from(toolDefinitions);
    const real = rows.filter((r) => ['search_company_data', 'send_external_email', 'calculate', 'delete_memory'].includes(r.name));
    expect(rows.length).toBe(TOOL_REGISTRY.size);
    expect(real).toHaveLength(4);
    const send = rows.find((r) => r.name === 'send_external_email')!;
    expect(send).toMatchObject({ permission: 'tool:send_external_email', risk: 'critical', riskCategory: 'external_communication', requiresApprovalByDefault: true });
    expect(send.inputJsonSchema).toMatchObject({ type: 'object' });
    expect(rows.find((r) => r.name === 'calculate')!.inputJsonSchema).toMatchObject({ type: 'object' });
    expect(getTool('calculate')!.costMicro).toBe(rows.find((r) => r.name === 'calculate')!.costMicro);
  });
});
