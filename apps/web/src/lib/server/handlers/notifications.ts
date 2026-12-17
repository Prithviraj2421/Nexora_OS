import { z } from 'zod';
import { and, desc, eq, sql, schema } from '@nexora/database';
import type { NotificationDto } from '../../api-types';
import { notFound } from '../errors';
import { decodeOffset, encodeOffset, qBool, qCursor, qLimit, uuidParam } from '../http';
import { withApi } from '../with-api';

const N = schema.notifications;
const dto = (n: typeof N.$inferSelect): NotificationDto => ({ id: n.id, level: n.level, title: n.title, body: n.body, link: n.link, read: n.read, createdAt: n.createdAt.toISOString() });
const Q = z.object({ unread: qBool, limit: qLimit(50, 200), cursor: qCursor });

/** GET /api/notifications?unread=true */
export const listNotifications = withApi<undefined, z.infer<typeof Q>>(async ({ db, query, workspace }) => {
  const ws = await workspace();
  const conds = [eq(N.workspaceId, ws.id)];
  if (query.unread) conds.push(eq(N.read, false));
  const off = decodeOffset(query.cursor);
  const rows = await db.select().from(N).where(and(...conds)).orderBy(desc(N.createdAt), desc(N.id)).limit(query.limit + 1).offset(off);
  const [tot] = await db.select({ n: sql<number>`count(*)::int` }).from(N).where(and(...conds));
  const [un] = await db.select({ n: sql<number>`count(*)::int` }).from(N).where(and(eq(N.workspaceId, ws.id), eq(N.read, false)));
  return { items: rows.slice(0, query.limit).map(dto), nextCursor: rows.length > query.limit ? encodeOffset(off + query.limit) : null, total: Number(tot?.n ?? 0), unread: Number(un?.n ?? 0) };
}, { query: Q });

/** POST /api/notifications/:id/read */
export const markRead = withApi(async ({ db, params, workspace }) => {
  const ws = await workspace();
  const [row] = await db.update(N).set({ read: true }).where(and(eq(N.id, uuidParam(params)), eq(N.workspaceId, ws.id))).returning();
  if (!row) throw notFound('notification');
  return dto(row);
});

/** POST /api/notifications/read-all */
export const markAllRead = withApi(async ({ db, workspace }) => {
  const ws = await workspace();
  const rows = await db.update(N).set({ read: true }).where(and(eq(N.workspaceId, ws.id), eq(N.read, false))).returning({ id: N.id });
  return { updated: rows.length };
});
