import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Db } from '@nexora/database';
import type { Logger } from '@nexora/observability';
import { authenticate, clientKey, csrfOk, originOk, TOKEN_HEADER, type Principal } from './auth';
import { rateLimitConfig } from './env';
import { HttpError, mapError, zodDetails } from './errors';
import { Reply, json } from './http';
import { apiLogger } from './log';
import { hit, peek, tooMany } from './rate-limit';
import { db as getDbHandle, resolveWorkspace, type WorkspaceRow } from './workspace';

export interface ApiContext<B = undefined, Q = Record<string, never>> {
  req: Request;
  url: URL;
  db: Db;
  log: Logger;
  requestId: string;
  params: Record<string, string>;
  body: B;
  query: Q;
  /** null only for `auth: 'none'` routes */
  principal: Principal | null;
  /** the single workspace; 503 NOT_SEEDED / NOT_MIGRATED when absent. Memoised per request. */
  workspace: () => Promise<WorkspaceRow>;
}

export interface RateLimitOption {
  /** per-minute (or per `windowSec`) hit budget; a function is evaluated per request so env changes apply */
  limit: number | (() => number);
  windowSec?: number;
  /** bucket name; combined with the caller identity */
  name?: string;
  /** 'client' = remote address bucket (login), 'principal' = authenticated credential bucket (default) */
  by?: 'client' | 'principal';
}

export interface ApiOptions<B, Q> {
  /** default 'required' */
  auth?: 'required' | 'none';
  /** force-treat as mutating (CSRF + write rate limit); by default any method other than GET/HEAD/OPTIONS is mutating */
  mutating?: boolean;
  /** false disables the generic limiter (SSE); an object adds a dedicated bucket in addition to it */
  rateLimit?: false | RateLimitOption;
  /** zod schema for the JSON body (400 VALIDATION_ERROR on failure) */
  body?: z.ZodType<B>;
  /** an empty/missing body is parsed as {} (all fields optional) instead of 400 */
  bodyOptional?: boolean;
  maxBodyBytes?: number;
  /** zod schema for the query string */
  query?: z.ZodType<Q>;
}

export type RouteContext = { params?: Promise<Record<string, string>> };
export type RouteHandler = (req: Request, ctx?: RouteContext) => Promise<Response>;

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const DEFAULT_MAX_BODY = 1_000_000;

async function readBody(req: Request, max: number): Promise<string> {
  const len = Number(req.headers.get('content-length') ?? '0');
  if (Number.isFinite(len) && len > max) throw new HttpError(413, 'PAYLOAD_TOO_LARGE', `request body exceeds ${max} bytes`);
  const text = await req.text();
  if (Buffer.byteLength(text, 'utf8') > max) throw new HttpError(413, 'PAYLOAD_TOO_LARGE', `request body exceeds ${max} bytes`);
  return text;
}

/** PostgreSQL cannot store U+0000 in text/jsonb; refuse it at the boundary (a clean 400) instead of surfacing a driver error as a 500. Checks keys and values. */
export function containsNul(v: unknown, depth = 0): boolean {
  if (typeof v === 'string') return v.includes('\u0000');
  if (depth > 64 || v === null || typeof v !== 'object') return false;
  if (Array.isArray(v)) return v.some((x) => containsNul(x, depth + 1));
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) if (k.includes('\u0000') || containsNul(x, depth + 1)) return true;
  return false;
}

function finalize(res: Response, requestId: string): Response {
  try {
    res.headers.set('x-request-id', requestId);
    if (!res.headers.has('cache-control')) res.headers.set('cache-control', 'no-store');
    res.headers.set('x-content-type-options', 'nosniff');
  } catch { /* immutable headers (redirect responses): leave as is */ }
  return res;
}

/**
 * Wraps a route handler with: authentication (HttpOnly session cookie OR x-nexora-token), CSRF double-submit + Origin check for
 * cookie-authenticated mutations, DB-backed rate limiting, Zod validation of query/body, typed-error -> HTTP mapping that never
 * leaks stack traces, request-id + structured logging.
 */
export function withApi<B = undefined, Q = Record<string, never>>(
  handler: (c: ApiContext<B, Q>) => Promise<unknown> | unknown,
  opts: ApiOptions<B, Q> = {},
): RouteHandler {
  return async (req, routeCtx) => {
    const requestId = req.headers.get('x-request-id')?.slice(0, 64).replace(/[^\w.-]/g, '') || randomUUID();
    const started = performance.now();
    const log = apiLogger().child({ traceId: requestId });
    const url = new URL(req.url);
    const method = req.method.toUpperCase();
    const mutating = opts.mutating ?? !SAFE_METHODS.has(method);
    let principal: Principal | null = null;
    let res: Response;
    try {
      const d = getDbHandle();
      const rl = rateLimitConfig();

      /* ---- authentication ---- */
      if ((opts.auth ?? 'required') === 'required') {
        if (req.headers.get(TOKEN_HEADER)) {
          const p = await peek(d, `authfail:${clientKey(req)}`, rl.authFail, rl.windowSec);
          if (!p.allowed) throw tooMany(p, 'failed authentication attempts');
        }
        const auth = authenticate(req);
        if (!auth.ok) {
          if (auth.reason === 'not_configured') throw new HttpError(503, 'AUTH_NOT_CONFIGURED', 'NEXORA_ACCESS_TOKEN is not set; the server refuses all authenticated requests in production until it is configured');
          if (auth.presented) {
            const r = await hit(d, `authfail:${clientKey(req)}`, rl.authFail, rl.windowSec);
            if (!r.allowed) throw tooMany(r, 'failed authentication attempts');
          }
          throw new HttpError(401, 'UNAUTHENTICATED', 'authentication required: sign in (POST /api/auth/login) or send the x-nexora-token header');
        }
        principal = auth.principal;
        if (mutating && principal.via === 'session') {
          if (!originOk(req)) throw new HttpError(403, 'CSRF_ORIGIN', 'cross-origin request refused');
          if (!csrfOk(req, auth.csrf!)) throw new HttpError(403, 'CSRF_FAILED', 'missing or invalid CSRF token: send the nexora_csrf cookie value in the x-nexora-csrf header');
        }
      } else if (mutating && !originOk(req)) {
        throw new HttpError(403, 'CSRF_ORIGIN', 'cross-origin request refused');
      }

      /* ---- rate limiting ---- */
      if (opts.rateLimit !== false) {
        if (principal) {
          const r = await hit(d, `rl:${principal.key}:${mutating ? 'w' : 'r'}`, mutating ? rl.write : rl.read, rl.windowSec);
          if (!r.allowed) throw tooMany(r);
        }
        if (opts.rateLimit) {
          const o = opts.rateLimit; const limit = typeof o.limit === 'function' ? o.limit() : o.limit;
          const who = o.by === 'principal' && principal ? principal.key : clientKey(req);
          const r = await hit(d, `${o.name ?? 'route'}:${who}`, limit, o.windowSec ?? 60);
          if (!r.allowed) throw tooMany(r, o.name === 'login' ? 'sign-in attempts' : 'requests');
        }
      }

      /* ---- validation ---- */
      let query = {} as Q;
      if (opts.query) {
        const raw: Record<string, string> = {};
        for (const [k, v] of url.searchParams) raw[k] = v;
        if (containsNul(raw)) throw new HttpError(400, 'VALIDATION_ERROR', 'invalid query parameters: NUL characters are not allowed');
        const r = opts.query.safeParse(raw);
        if (!r.success) throw new HttpError(400, 'VALIDATION_ERROR', 'invalid query parameters', zodDetails(r.error));
        query = r.data;
      }
      let body = undefined as B;
      if (opts.body) {
        const text = await readBody(req, opts.maxBodyBytes ?? DEFAULT_MAX_BODY);
        let raw: unknown;
        if (text.trim() === '') {
          if (!opts.bodyOptional) throw new HttpError(400, 'VALIDATION_ERROR', 'a JSON request body is required');
          raw = {};
        } else {
          const ct = req.headers.get('content-type') ?? '';
          if (!/json/i.test(ct)) throw new HttpError(415, 'UNSUPPORTED_MEDIA_TYPE', 'content-type must be application/json');
          try { raw = JSON.parse(text); } catch { throw new HttpError(400, 'INVALID_JSON', 'request body is not valid JSON'); }
        }
        if (containsNul(raw)) throw new HttpError(400, 'VALIDATION_ERROR', 'request validation failed: NUL characters are not allowed');
        const r = opts.body.safeParse(raw);
        if (!r.success) throw new HttpError(400, 'VALIDATION_ERROR', 'request validation failed', zodDetails(r.error));
        body = r.data;
      }

      /* ---- handler ---- */
      let ws: Promise<WorkspaceRow> | undefined;
      const params = routeCtx?.params ? await routeCtx.params : {};
      const out = await handler({
        req, url, db: d, log, requestId, params, body, query, principal,
        workspace: () => (ws ??= resolveWorkspace(d)),
      });
      if (out instanceof Response) res = out;
      else if (out instanceof Reply) res = json(out.body, out.status, out.headers);
      else if (out === undefined) res = new Response(null, { status: 204 });
      else res = json(out);
    } catch (e) {
      const m = mapError(e);
      if (m.log === 'error') log.error('request failed', { method, path: url.pathname, status: m.status, code: m.body.error.code, err: e instanceof Error ? e : new Error(String(e)) });
      else if (m.log === 'warn') log.warn('request failed', { method, path: url.pathname, status: m.status, code: m.body.error.code });
      res = json(m.body, m.status, m.headers);
    }
    const status = res.status;
    const ms = Math.round(performance.now() - started);
    const fields = { method, path: url.pathname, status, durationMs: ms, via: principal?.via };
    if (status >= 500) log.warn('request', fields); else if (mutating || status >= 400) log.info('request', fields); else log.debug('request', fields);
    return finalize(res, requestId);
  };
}
