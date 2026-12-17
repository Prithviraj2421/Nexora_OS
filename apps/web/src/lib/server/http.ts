import { z } from 'zod';
import type { Page } from '@nexora/contracts';
import { HttpError } from './errors';

export const UUID = z.string().uuid();
export const isUuid = (s: string) => UUID.safeParse(s).success;

/** Route param that must be a uuid; anything else is a 404 (not a 500 from the database). */
export function uuidParam(params: Record<string, string>, name = 'id'): string {
  const v = params[name];
  if (!v || !isUuid(v)) throw new HttpError(404, 'NOT_FOUND', 'resource not found');
  return v;
}

/** ---- opaque offset cursors (lists without a natural keyset) ---- */
export const encodeOffset = (o: number) => Buffer.from(JSON.stringify({ o })).toString('base64url');
export function decodeOffset(c: string | undefined | null): number {
  if (!c) return 0;
  try {
    const o = (JSON.parse(Buffer.from(c, 'base64url').toString()) as { o?: unknown }).o;
    if (typeof o === 'number' && Number.isSafeInteger(o) && o >= 0) return o;
  } catch { /* fall through */ }
  throw new HttpError(400, 'INVALID_CURSOR', 'invalid cursor');
}

export function paginateArray<T>(items: T[], limit: number, cursor: string | undefined): Page<T> {
  const off = decodeOffset(cursor);
  const slice = items.slice(off, off + limit);
  return { items: slice, nextCursor: off + limit < items.length ? encodeOffset(off + limit) : null, total: items.length };
}

/** ---- query-string field helpers (all query values arrive as strings) ---- */
export const qLimit = (def = 50, max = 200) => z.coerce.number().int().min(1).max(max).default(def);
export const qCursor = z.string().min(1).max(300).optional();
export const qBool = z.enum(['true', 'false', '1', '0']).transform((v) => v === 'true' || v === '1').optional();
export const qCsv = z.string().max(1000).optional().transform((v) => (v ? v.split(',').map((s) => s.trim()).filter(Boolean) : undefined));
export const qDate = z.string().max(40).optional().refine((v) => v === undefined || !Number.isNaN(Date.parse(v)), 'must be an ISO-8601 date or datetime').transform((v) => (v ? new Date(v) : undefined));
export const qText = z.string().max(200).optional().transform((v) => v?.trim() || undefined);

/** Escape LIKE/ILIKE metacharacters so user text is matched literally. */
export const likeEscape = (s: string) => s.replace(/[\\%_]/g, (m) => `\\${m}`);

export const iso = (d: Date | null | undefined): string | null => (d ? d.toISOString() : null);

/** JSON response with consistent headers. */
export function json(body: unknown, status = 200, headers?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', ...headers } });
}

/** Marker so a handler can pick a non-200 status without building a Response. */
export class Reply { constructor(public readonly body: unknown, public readonly status = 200, public readonly headers?: Record<string, string>) {} }
export const created = (body: unknown) => new Reply(body, 201);
export const accepted = (body: unknown) => new Reply(body, 202);
