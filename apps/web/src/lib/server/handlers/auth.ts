import { z } from 'zod';
import type { LoginResponse, MeResponse } from '../../api-types';
import { accessConfig, openDemo, rateLimitConfig } from '../env';
import { clearedCookies, createSession, safeEqual, sessionCookies } from '../auth';
import { HttpError } from '../errors';
import { json } from '../http';
import { withApi } from '../with-api';
import { eq, schema } from '@nexora/database';
import { workspaceSlug } from '../env';

const LoginBody = z.object({ token: z.string().min(1).max(512).optional(), demo: z.literal(true).optional() }).strict();

/** POST /api/auth/login — constant-time token check (or `{ demo: true }` when NEXORA_OPEN_DEMO=1), strict per-client throttle, sets HttpOnly session cookie + readable CSRF cookie. */
export const login = withApi<z.infer<typeof LoginBody>>(async ({ body, log, requestId }) => {
  const cfg = accessConfig();
  if (!cfg.configured) throw new HttpError(503, 'AUTH_NOT_CONFIGURED', 'NEXORA_ACCESS_TOKEN is not set; sign-in is disabled until it is configured');
  if (body.demo === true && body.token === undefined) {
    if (!openDemo()) throw new HttpError(403, 'DEMO_ACCESS_DISABLED', 'open demo sign-in is not enabled on this server; use the access token');
    log.warn('open-demo sign-in', { traceId: requestId });
  } else if (body.token === undefined || body.demo !== undefined) {
    throw new HttpError(400, 'VALIDATION_ERROR', 'send either { token } or { demo: true }');
  } else if (!safeEqual(body.token, cfg.token)) {
    log.warn('login failed', { traceId: requestId });
    throw new HttpError(401, 'UNAUTHENTICATED', 'that access token was not accepted');
  }
  const s = createSession();
  const res = json({ ok: true, csrfToken: s.csrfToken, expiresAt: s.expiresAt.toISOString() } satisfies LoginResponse);
  for (const c of sessionCookies(s)) res.headers.append('set-cookie', c);
  return res;
}, { auth: 'none', body: LoginBody, rateLimit: { name: 'login', limit: () => rateLimitConfig().login, windowSec: 60, by: 'client' } });

/** POST /api/auth/logout — clears both cookies. Stateless sessions cannot be revoked server-side (rotate NEXORA_ACCESS_TOKEN to revoke all). */
export const logout = withApi(async () => {
  const res = json({ ok: true });
  for (const c of clearedCookies()) res.headers.append('set-cookie', c);
  return res;
}, { auth: 'none', rateLimit: false });

/** GET /api/auth/me */
export const me = withApi(async ({ principal, db }) => {
  const [w] = await db.select({ id: schema.workspaces.id, slug: schema.workspaces.slug, name: schema.workspaces.name }).from(schema.workspaces).where(eq(schema.workspaces.slug, workspaceSlug())).catch(() => []);
  return {
    authenticated: true, via: principal!.via, label: principal!.label, sessionExpiresAt: principal!.expiresAt?.toISOString() ?? null, workspace: w ?? null,
  } satisfies MeResponse;
});
