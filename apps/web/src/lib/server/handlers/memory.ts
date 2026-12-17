import { z } from 'zod';
import { MemoryVisibility } from '@nexora/contracts';
import { deleteMemory, getMemory, knowledgeGraph, listRevisions, searchMemory, updateMemory, writeMemory, MemoryPatchSchema, type MemoryCtx } from '@nexora/memory';
import type { MemoryEntryDto, MemoryGraphDto, MemoryListItemDto, MemoryRevisionDto, MemoryWriteResponse } from '../../api-types';
import { and, eq, inArray, schema, type Db } from '@nexora/database';
import { HttpError, notFound } from '../errors';
import { created, qCsv, qCursor, qLimit, qText, uuidParam, UUID } from '../http';
import { MemoryCreateSchema } from '../schemas';
import { withApi } from '../with-api';
import { Reply } from '../http';
import type { MemoryEntryRow } from '@nexora/memory';

/** allowedAgentIds must name agents of THIS workspace: a foreign/unknown id is refused instead of being stored as a dangling reference. */
async function assertAgentsInWorkspace(db: Db, workspaceId: string, ids: string[] | undefined): Promise<void> {
  const want = [...new Set(ids ?? [])];
  if (!want.length) return;
  const rows = await db.select({ id: schema.agents.id }).from(schema.agents).where(and(eq(schema.agents.workspaceId, workspaceId), inArray(schema.agents.id, want)));
  if (rows.length !== want.length) throw new HttpError(400, 'VALIDATION_ERROR', 'allowedAgentIds contains an agent that does not exist in this workspace');
}

const ctxFor = (workspaceId: string, label: string): MemoryCtx => ({ workspaceId, actorLabel: label, simulated: false });

const entryDto = (m: MemoryEntryRow): MemoryEntryDto => ({
  id: m.id, title: m.title, content: m.content, contentHash: m.contentHash, tags: m.tags, visibility: m.visibility as MemoryEntryDto['visibility'], allowedAgentIds: m.allowedAgentIds,
  authorAgentId: m.authorAgentId, authorLabel: m.authorLabel, source: m.source, taskId: m.taskId, runId: m.runId, version: m.version, createdAt: m.createdAt.toISOString(), updatedAt: m.updatedAt.toISOString(),
});

const ListQuery = z.object({ q: qText, tags: qCsv, visibility: MemoryVisibility.optional(), authorAgentId: UUID.optional(), limit: qLimit(20, 100), cursor: qCursor });

/** GET /api/memory?q=&tags=a,b&visibility=&authorAgentId= — full-text search (operator sees every visibility). Content is an excerpt; GET /api/memory/:id for the full text. */
export const listMemory = withApi<undefined, z.infer<typeof ListQuery>>(async ({ db, query, workspace, principal }) => {
  const ws = await workspace();
  const p = await searchMemory(db, ctxFor(ws.id, principal?.label ?? 'operator'), { query: query.q, tags: query.tags, visibility: query.visibility, authorAgentId: query.authorAgentId, limit: query.limit, cursor: query.cursor });
  const items: MemoryListItemDto[] = p.items.map((m) => ({
    id: m.id, title: m.title, excerpt: m.content.slice(0, 280), snippet: m.snippet, rank: m.rank, tags: m.tags, visibility: m.visibility as MemoryListItemDto['visibility'], allowedAgentIds: m.allowedAgentIds,
    authorAgentId: m.authorAgentId, authorLabel: m.authorLabel, source: m.source, taskId: m.taskId, runId: m.runId, version: m.version, createdAt: m.createdAt.toISOString(), updatedAt: m.updatedAt.toISOString(),
  }));
  return { items, nextCursor: p.nextCursor, total: p.total };
}, { query: ListQuery });

/** POST /api/memory — duplicate content (same normalised hash) is NOT stored twice: 200 + duplicateOf instead of 201 */
export const postMemory = withApi<z.infer<typeof MemoryCreateSchema>>(async ({ db, body, workspace, principal }) => {
  const ws = await workspace();
  await assertAgentsInWorkspace(db, ws.id, body.allowedAgentIds);
  const r = await writeMemory(db, ctxFor(ws.id, principal?.label ?? 'operator'), { ...body, source: body.source ?? 'operator' });
  const out: MemoryWriteResponse = { entry: entryDto(r.entry), created: !r.duplicateOf, duplicateOf: r.duplicateOf ?? null };
  return r.duplicateOf ? out : created(out);
}, { body: MemoryCreateSchema });

/** GET /api/memory/:id */
export const getMemoryEntry = withApi(async ({ db, params, workspace, principal }) => {
  const ws = await workspace();
  const m = await getMemory(db, ctxFor(ws.id, principal?.label ?? 'operator'), uuidParam(params));
  if (!m) throw notFound('memory entry');
  return entryDto(m);
});

/** PATCH /api/memory/:id — { title?, content?, tags?, visibility?, allowedAgentIds?, expectedVersion? }; stale expectedVersion => 409 VERSION_CONFLICT */
export const patchMemory = withApi<z.infer<typeof MemoryPatchSchema>>(async ({ db, params, body, workspace, principal }) => {
  const ws = await workspace();
  await assertAgentsInWorkspace(db, ws.id, body.allowedAgentIds);
  return entryDto(await updateMemory(db, ctxFor(ws.id, principal?.label ?? 'operator'), uuidParam(params), body));
}, { body: MemoryPatchSchema });

/** DELETE /api/memory/:id — soft delete (revisions are kept) */
export const deleteMemoryEntry = withApi(async ({ db, params, workspace, principal }) => {
  const ws = await workspace();
  return new Reply(await deleteMemory(db, ctxFor(ws.id, principal?.label ?? 'operator'), uuidParam(params)), 200);
});

/** GET /api/memory/:id/revisions */
export const getRevisions = withApi(async ({ db, params, workspace, principal }) => {
  const ws = await workspace(); const id = uuidParam(params);
  if (!(await getMemory(db, ctxFor(ws.id, principal?.label ?? 'operator'), id))) throw notFound('memory entry');
  const rows = await listRevisions(db, id);
  const items: MemoryRevisionDto[] = rows.map((r) => ({ id: r.id, version: r.version, title: r.title, content: r.content, editedByAgentId: r.editedByAgentId, editedByLabel: r.editedByLabel, runId: r.runId, createdAt: r.createdAt.toISOString() }));
  return { items, nextCursor: null, total: items.length };
});

/** GET /api/memory/graph */
export const getMemoryGraph = withApi(async ({ db, workspace }) => (await knowledgeGraph(db, (await workspace()).id)) as MemoryGraphDto);
