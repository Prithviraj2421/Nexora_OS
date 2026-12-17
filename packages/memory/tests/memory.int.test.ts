import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { agents, executionEvents, memoryEntries, memoryRevisions, tasks, workflowRuns, workspaces, eq, and, type Db } from '@nexora/database';
import { createTestDb, type TestDb } from '../../../tests/helpers/testdb';
import {
  writeMemory, updateMemory, deleteMemory, searchMemory, getMemory, listRevisions, knowledgeGraph, MemoryError, contentHash,
  type MemoryCtx,
} from '../src';

let t: TestDb; let db: Db;
let ws: string; let otherWs: string;
let a1: string; let a2: string; let a3: string; let runId: string; let taskId: string;
const op = (): MemoryCtx => ({ workspaceId: ws, actorLabel: 'operator:test' });
const ag = (id: string, extra: Partial<MemoryCtx> = {}): MemoryCtx => ({ workspaceId: ws, agentId: id, actorLabel: `agent:${id.slice(0, 4)}`, ...extra });

async function mkAgent(name: string) {
  const [a] = await db.insert(agents).values({ workspaceId: ws, name, role: 'tester', systemInstructions: 'x' }).returning();
  return a!.id;
}
async function events(type: string) {
  return db.select().from(executionEvents).where(and(eq(executionEvents.workspaceId, ws), eq(executionEvents.type, type)));
}
const rejects = async (p: Promise<unknown>, code: string) => {
  const e = await p.then(() => null, (x: unknown) => x);
  expect(e).toBeInstanceOf(MemoryError); expect((e as MemoryError).code).toBe(code);
};

beforeAll(async () => {
  t = await createTestDb(); db = t.db;
  [{ id: ws }] = (await db.insert(workspaces).values({ slug: 'w1', name: 'W1' }).returning()) as [{ id: string }];
  [{ id: otherWs }] = (await db.insert(workspaces).values({ slug: 'w2', name: 'W2' }).returning()) as [{ id: string }];
  a1 = await mkAgent('alpha'); a2 = await mkAgent('beta'); a3 = await mkAgent('gamma');
  const [r] = await db.insert(workflowRuns).values({ workspaceId: ws, name: 'r', graphSnapshot: {} }).returning(); runId = r!.id;
  const [tk] = await db.insert(tasks).values({ workspaceId: ws, title: 'Research task', objective: 'o' }).returning(); taskId = tk!.id;
});
afterAll(async () => { await t.cleanup(); });

describe('write / dedupe / revisions', () => {
  it('creates entry + revision v1 + MEMORY_WRITTEN (when run-scoped)', async () => {
    const { entry, duplicateOf } = await writeMemory(db, ag(a1, { runId, taskId }), { title: 'Churn drivers', content: 'Reporting latency is the top churn driver in Q2.', tags: ['churn'] });
    expect(duplicateOf).toBeUndefined();
    expect(entry).toMatchObject({ version: 1, authorAgentId: a1, runId, taskId, visibility: 'workspace', deleted: false });
    expect(entry.contentHash).toBe(contentHash(entry.content));
    const revs = await listRevisions(db, entry.id);
    expect(revs.map((r) => r.version)).toEqual([1]);
    const evs = (await events('MEMORY_WRITTEN')).filter((e) => e.runId === runId);
    expect(evs).toHaveLength(1);
    expect(evs[0]!.payload).toMatchObject({ memoryId: entry.id, version: 1, action: 'created' });
    expect(evs[0]!.agentId).toBe(a1);
  });

  it('detects duplicates (whitespace-insensitive) and returns duplicateOf without writing', async () => {
    const first = await writeMemory(db, op(), { title: 'Dup', content: 'Exactly   this text\nhere' });
    const before = (await db.select().from(memoryEntries).where(eq(memoryEntries.workspaceId, ws))).length;
    const second = await writeMemory(db, ag(a1), { title: 'Other title', content: 'Exactly this text here' });
    expect(second.duplicateOf).toBe(first.entry.id);
    expect(second.entry.id).toBe(first.entry.id);
    expect((await db.select().from(memoryEntries).where(eq(memoryEntries.workspaceId, ws))).length).toBe(before);
  });

  it('does not reveal invisible entries as duplicates', async () => {
    const priv = await writeMemory(db, ag(a1), { title: 'Secret', content: 'private plan alpha-only unique-1', visibility: 'private' });
    const mine = await writeMemory(db, ag(a2), { title: 'Same text', content: 'private plan alpha-only unique-1' });
    expect(mine.duplicateOf).toBeUndefined();
    expect(mine.entry.id).not.toBe(priv.entry.id);
  });

  it('concurrent identical writes converge on a single row', async () => {
    const res = await Promise.all(Array.from({ length: 8 }, (_, i) => writeMemory(db, ag(a2), { title: `c${i}`, content: 'concurrent identical content 42' })));
    const ids = new Set(res.map((r) => r.entry.id));
    expect(ids.size).toBe(1);
    expect(res.filter((r) => !r.duplicateOf)).toHaveLength(1);
  });

  it('isolates workspaces', async () => {
    const x = await writeMemory(db, { workspaceId: otherWs, actorLabel: 'op' }, { title: 'Other ws', content: 'lighthouse keeper manual' });
    expect((await searchMemory(db, op(), { query: 'lighthouse' })).items).toHaveLength(0);
    expect(await getMemory(db, op(), x.entry.id)).toBeNull();
  });

  it('rejects invalid input', async () => {
    await rejects(writeMemory(db, op(), { title: '', content: 'x' }), 'invalid');
    await rejects(writeMemory(db, op(), { title: 't', content: 'x', visibility: 'nope' as never }), 'invalid');
  });
});

describe('visibility', () => {
  let wsE: string; let agE: string; let prE: string; let reE: string;
  beforeAll(async () => {
    wsE = (await writeMemory(db, ag(a1), { title: 'vis-workspace', content: 'zebra visibility workspace entry', visibility: 'workspace' })).entry.id;
    agE = (await writeMemory(db, ag(a1), { title: 'vis-agents', content: 'zebra visibility agents entry', visibility: 'agents' })).entry.id;
    prE = (await writeMemory(db, ag(a1), { title: 'vis-private', content: 'zebra visibility private entry', visibility: 'private' })).entry.id;
    reE = (await writeMemory(db, ag(a1), { title: 'vis-restricted', content: 'zebra visibility restricted entry', visibility: 'restricted', allowedAgentIds: [a2] })).entry.id;
  });
  const titles = async (ctx: MemoryCtx) => (await searchMemory(db, ctx, { query: 'zebra visibility', limit: 50 })).items.map((i) => i.title).sort();

  it('operator sees everything', async () => {
    expect(await titles(op())).toEqual(['vis-agents', 'vis-private', 'vis-restricted', 'vis-workspace']);
  });
  it('author sees all of its own', async () => {
    expect(await titles(ag(a1))).toEqual(['vis-agents', 'vis-private', 'vis-restricted', 'vis-workspace']);
  });
  it('allowed agent sees restricted but not private', async () => {
    expect(await titles(ag(a2))).toEqual(['vis-agents', 'vis-restricted', 'vis-workspace']);
  });
  it('other agent sees only workspace+agents', async () => {
    expect(await titles(ag(a3))).toEqual(['vis-agents', 'vis-workspace']);
  });
  it('getMemory applies the same rules (null, not forbidden)', async () => {
    expect(await getMemory(db, ag(a3), prE)).toBeNull();
    expect(await getMemory(db, ag(a3), reE)).toBeNull();
    expect((await getMemory(db, ag(a2), reE))?.id).toBe(reE);
    expect((await getMemory(db, op(), prE))?.id).toBe(prE);
    expect((await getMemory(db, ag(a3), agE))?.id).toBe(agE);
    expect((await getMemory(db, ag(a3), wsE))?.id).toBe(wsE);
    expect(await getMemory(db, op(), 'not-a-uuid')).toBeNull();
  });
  it('invisible entries cannot be edited or deleted (not_found)', async () => {
    await rejects(updateMemory(db, ag(a3), prE, { title: 'hack' }), 'not_found');
    await rejects(deleteMemory(db, ag(a3), reE), 'not_found');
  });
  it('visibility filter composes with the access rule (cannot widen it)', async () => {
    const r = await searchMemory(db, ag(a3), { query: 'zebra', visibility: 'private' });
    expect(r.items).toHaveLength(0);
  });
  it('allowed (non-author) agent may edit restricted content but not change visibility or delete', async () => {
    await updateMemory(db, ag(a2), reE, { content: 'zebra visibility restricted entry edited by beta' });
    await rejects(updateMemory(db, ag(a2), reE, { visibility: 'workspace' }), 'forbidden');
    await rejects(deleteMemory(db, ag(a2), reE), 'forbidden');
  });
  it('changing visibility away from restricted clears the allow-list', async () => {
    const e = (await writeMemory(db, ag(a1), { title: 'x', content: 'allowlist clearing sample', visibility: 'restricted', allowedAgentIds: [a2, a3] })).entry;
    const u = await updateMemory(db, ag(a1), e.id, { visibility: 'private' });
    expect(u.allowedAgentIds).toEqual([]);
  });
});

describe('update / optimistic concurrency / revisions', () => {
  it('bumps version, stores a revision per version, emits events', async () => {
    const e = (await writeMemory(db, ag(a1, { runId }), { title: 'Plan', content: 'v1 text about pricing' })).entry;
    const u2 = await updateMemory(db, ag(a2, { runId }), e.id, { content: 'v2 text about pricing and packaging', expectedVersion: 1 });
    const u3 = await updateMemory(db, op(), e.id, { title: 'Plan (final)', expectedVersion: 2 });
    expect([u2.version, u3.version]).toEqual([2, 3]);
    expect(u3.contentHash).toBe(contentHash('v2 text about pricing and packaging'));
    const revs = await listRevisions(db, e.id);
    expect(revs.map((r) => [r.version, r.title, r.editedByAgentId])).toEqual([[1, 'Plan', a1], [2, 'Plan', a2], [3, 'Plan (final)', null]]);
    expect(revs[1]!.content).toBe('v2 text about pricing and packaging');
    const evs = (await events('MEMORY_WRITTEN')).filter((x) => (x.payload as { memoryId?: string }).memoryId === e.id);
    expect(evs.map((x) => (x.payload as { action: string }).action).sort()).toEqual(['created', 'updated', 'updated']);
  });

  it('stale expectedVersion raises version_conflict and changes nothing', async () => {
    const e = (await writeMemory(db, op(), { title: 'Conflict', content: 'conflict base text' })).entry;
    await updateMemory(db, op(), e.id, { content: 'first writer wins', expectedVersion: 1 });
    const err = await updateMemory(db, op(), e.id, { content: 'late writer', expectedVersion: 1 }).catch((x: unknown) => x) as MemoryError;
    expect(err.code).toBe('version_conflict'); expect(err.details).toMatchObject({ currentVersion: 2, expectedVersion: 1 });
    expect((await getMemory(db, op(), e.id))?.content).toBe('first writer wins');
    expect(await listRevisions(db, e.id)).toHaveLength(2);
  });

  it('concurrent updates with the same expectedVersion: exactly one wins', async () => {
    const e = (await writeMemory(db, op(), { title: 'Race', content: 'race base text' })).entry;
    const res = await Promise.allSettled(Array.from({ length: 6 }, (_, i) => updateMemory(db, op(), e.id, { content: `racer ${i}`, expectedVersion: 1 })));
    expect(res.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    for (const r of res.filter((x) => x.status === 'rejected')) expect(((r as PromiseRejectedResult).reason as MemoryError).code).toBe('version_conflict');
    const cur = await getMemory(db, op(), e.id);
    expect(cur?.version).toBe(2);
    expect(await listRevisions(db, e.id)).toHaveLength(2);
  });

  it('validates patches (strict)', async () => {
    const e = (await writeMemory(db, op(), { title: 'Strict', content: 'strict patch base' })).entry;
    await rejects(updateMemory(db, op(), e.id, { content: '' }), 'invalid');
    await rejects(updateMemory(db, op(), e.id, { authorAgentId: a1 } as never), 'invalid');
  });
});

describe('soft delete', () => {
  it('hides the entry everywhere but keeps revisions; emits event; author/operator only', async () => {
    const e = (await writeMemory(db, ag(a1, { runId }), { title: 'Ephemeral', content: 'ephemeral narwhal note' })).entry;
    await updateMemory(db, ag(a1, { runId }), e.id, { content: 'ephemeral narwhal note v2' });
    await rejects(deleteMemory(db, ag(a2), e.id), 'forbidden'); // readable but not author
    await deleteMemory(db, ag(a1, { runId }), e.id);
    const [row] = await db.select().from(memoryEntries).where(eq(memoryEntries.id, e.id));
    expect(row?.deleted).toBe(true);
    expect(await getMemory(db, op(), e.id)).toBeNull();
    expect((await searchMemory(db, op(), { query: 'narwhal' })).items).toHaveLength(0);
    expect(await db.select().from(memoryRevisions).where(eq(memoryRevisions.memoryId, e.id))).toHaveLength(2);
    expect((await knowledgeGraph(db, ws)).nodes.some((n) => n.id === `memory:${e.id}`)).toBe(false);
    await rejects(updateMemory(db, op(), e.id, { title: 'zombie' }), 'not_found');
    await rejects(deleteMemory(db, op(), e.id), 'not_found');
    const del = (await events('MEMORY_WRITTEN')).filter((x) => (x.payload as { action?: string }).action === 'deleted' && (x.payload as { memoryId: string }).memoryId === e.id);
    expect(del).toHaveLength(1);
  });
  it('a deleted entry no longer counts as duplicate; content can be rewritten', async () => {
    const e = await writeMemory(db, op(), { title: 'Gone', content: 'recreate me after deletion' });
    await deleteMemory(db, op(), e.entry.id);
    const again = await writeMemory(db, op(), { title: 'Gone', content: 'recreate me after deletion' });
    expect(again.duplicateOf).toBeUndefined(); expect(again.entry.id).not.toBe(e.entry.id);
  });
});

describe('full-text search', () => {
  beforeAll(async () => {
    await writeMemory(db, op(), { title: 'Onboarding checklist', content: 'Steps for customer setup. Mentions latency once.', tags: ['ops', 'cx'] });
    await writeMemory(db, op(), { title: 'Latency report', content: 'Report latency latency latency analysis for dashboards.', tags: ['ops'] });
    await writeMemory(db, op(), { title: 'Dashboards guide', content: 'How to build dashboards; occasionally slow reporting latency.', tags: ['cx'] });
    await writeMemory(db, op(), { title: 'Unrelated', content: 'Office plants watering schedule.' });
  });
  it('ranks title+body matches above a single body mention and ignores non-matches', async () => {
    const r = await searchMemory(db, op(), { query: 'latency report' });
    const titles = r.items.map((i) => i.title);
    expect(titles[0]).toBe('Latency report');
    expect(titles).not.toContain('Unrelated');
    const ranks = r.items.map((i) => i.rank!);
    expect([...ranks].sort((a, b) => b - a)).toEqual(ranks);
    expect(r.items[0]!.snippet).toContain('<<');
  });
  it('stems words (English config)', async () => {
    expect((await searchMemory(db, op(), { query: 'watered plant' })).items.map((i) => i.title)).toContain('Unrelated');
  });
  it('tag filter is AND across tags', async () => {
    expect((await searchMemory(db, op(), { tags: ['ops', 'cx'] })).items.map((i) => i.title)).toEqual(['Onboarding checklist']);
    expect((await searchMemory(db, op(), { query: 'latency', tags: ['cx'] })).items.map((i) => i.title).sort()).toEqual(['Dashboards guide', 'Onboarding checklist']);
  });
  it('author filter', async () => {
    const r = await searchMemory(db, op(), { authorAgentId: a1, limit: 100 });
    expect(r.items.length).toBeGreaterThan(0);
    expect(r.items.every((i) => i.authorAgentId === a1)).toBe(true);
  });
  it('paginates stably without overlap', async () => {
    const seen = new Set<string>(); let cursor: string | null = null; let pages = 0; let total = 0;
    do {
      const p = await searchMemory(db, op(), { limit: 5, cursor }); pages++; total = p.total ?? 0;
      for (const i of p.items) { expect(seen.has(i.id)).toBe(false); seen.add(i.id); }
      cursor = p.nextCursor;
    } while (cursor);
    expect(pages).toBeGreaterThan(1); expect(seen.size).toBe(total);
  });
  it('arbitrary punctuation / operators in the query cannot break SQL', async () => {
    for (const q of ["'; drop table memory_entries; --", '& | ! ( ) :*', '"unterminated', '   ']) {
      await expect(searchMemory(db, op(), { query: q })).resolves.toBeDefined();
    }
    expect((await db.select().from(memoryEntries)).length).toBeGreaterThan(0);
  });
  it('invalid cursor / author id rejected', async () => {
    await rejects(searchMemory(db, op(), { cursor: 'garbage' }), 'invalid');
    await rejects(searchMemory(db, op(), { authorAgentId: 'x' }), 'invalid');
  });
});

describe('MEMORY_READ events + knowledge graph', () => {
  it('agent reads (search + get) append MEMORY_READ; operator reads do not', async () => {
    const e = (await writeMemory(db, op(), { title: 'Graph target', content: 'graph target unicorn content', tags: [] })).entry;
    const before = (await events('MEMORY_READ')).length;
    await searchMemory(db, op(), { query: 'unicorn' });
    await getMemory(db, op(), e.id);
    expect((await events('MEMORY_READ')).length).toBe(before);
    await searchMemory(db, ag(a2, { runId }), { query: 'unicorn' });
    await getMemory(db, ag(a2, { runId }), e.id);
    await getMemory(db, ag(a3), e.id);
    const reads = (await events('MEMORY_READ')).slice(before);
    expect(reads).toHaveLength(3);
    expect(reads[0]!.payload).toMatchObject({ query: 'unicorn', hits: 1, memoryIds: [e.id] });
    expect(reads[0]!.runId).toBe(runId);
    expect(reads[2]!.runId).toBeNull();

    const g = await knowledgeGraph(db, ws);
    const readBy = g.edges.filter((x) => x.kind === 'read_by' && x.source === `memory:${e.id}`);
    expect(readBy.find((x) => x.target === `agent:${a2}`)?.weight).toBe(2);
    expect(readBy.find((x) => x.target === `agent:${a3}`)?.weight).toBe(1);
  });
  it('graph has authored_by / derived_in_task / derived_in_run edges and typed nodes', async () => {
    const e = (await writeMemory(db, ag(a1, { runId, taskId }), { title: 'Derived finding', content: 'derived finding about kestrels' })).entry;
    const g = await knowledgeGraph(db, ws);
    const ids = new Set(g.nodes.map((n) => n.id));
    for (const id of [`memory:${e.id}`, `agent:${a1}`, `task:${taskId}`, `run:${runId}`]) expect(ids.has(id)).toBe(true);
    const kinds = g.edges.filter((x) => x.source === `memory:${e.id}`).map((x) => x.kind).sort();
    expect(kinds).toEqual(['authored_by', 'derived_in_run', 'derived_in_task']);
    for (const ed of g.edges) { expect(ids.has(ed.source)).toBe(true); expect(ids.has(ed.target)).toBe(true); }
  });
});
