import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { accessConfig, cookieSecure, sessionTtlSec, trustProxy } from './env';

export const SESSION_COOKIE = 'nexora_session';
export const CSRF_COOKIE = 'nexora_csrf';
export const TOKEN_HEADER = 'x-nexora-token';
export const CSRF_HEADER = 'x-nexora-csrf';

export interface Principal {
  /** 'session' = HttpOnly cookie (CSRF applies); 'token' = x-nexora-token header (scripts/tests; no ambient credential, CSRF does not apply) */
  via: 'session' | 'token';
  /** label recorded as decidedBy / actor on audited operator actions */
  label: string;
  /** stable per-credential key for rate limiting (never the credential itself) */
  key: string;
  sessionNonce?: string;
  expiresAt?: Date;
}

const b64 = (b: Buffer) => b.toString('base64url');
const sha256 = (s: string) => createHash('sha256').update(s, 'utf8').digest();

/** Constant-time string equality independent of length (compares fixed-size digests). */
export function safeEqual(a: string, b: string): boolean {
  return timingSafeEqual(sha256(a), sha256(b));
}

/** Signing key derived from the access token: rotating NEXORA_ACCESS_TOKEN invalidates every session and CSRF token. */
function signingKey(token: string): Buffer {
  return createHmac('sha256', token).update('nexora/session-signing-key/v1').digest();
}
const sign = (key: Buffer, data: string) => b64(createHmac('sha256', key).update(data).digest());

export interface SessionMaterial { sessionToken: string; csrfToken: string; expiresAt: Date; maxAgeSec: number }

export function createSession(now = new Date()): SessionMaterial {
  const cfg = accessConfig();
  if (!cfg.configured) throw new Error('access token not configured');
  const key = signingKey(cfg.token);
  const maxAgeSec = sessionTtlSec();
  const exp = now.getTime() + maxAgeSec * 1000;
  const nonce = b64(randomBytes(16));
  const body = `s1.${nonce}.${exp}`;
  return { sessionToken: `${body}.${sign(key, body)}`, csrfToken: csrfFor(key, nonce), expiresAt: new Date(exp), maxAgeSec };
}

const csrfFor = (key: Buffer, nonce: string) => sign(key, `c1|${nonce}`);

export function verifySession(value: string | undefined, now = new Date()): { nonce: string; expiresAt: Date; csrf: string } | null {
  const cfg = accessConfig();
  if (!value || !cfg.configured) return null;
  const parts = value.split('.');
  if (parts.length !== 4 || parts[0] !== 's1') return null;
  const [, nonce, expRaw, sig] = parts as [string, string, string, string];
  const key = signingKey(cfg.token);
  const expected = sign(key, `s1.${nonce}.${expRaw}`);
  if (!safeEqual(sig, expected)) return null;
  const exp = Number(expRaw);
  if (!Number.isSafeInteger(exp) || exp <= now.getTime()) return null;
  return { nonce, expiresAt: new Date(exp), csrf: csrfFor(key, nonce) };
}

export function parseCookies(header: string | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim(); if (!k) continue;
    try { out[k] = decodeURIComponent(part.slice(i + 1).trim()); } catch { out[k] = part.slice(i + 1).trim(); }
  }
  return out;
}

export type AuthResult =
  | { ok: true; principal: Principal; csrf?: string }
  | { ok: false; presented: boolean; reason: 'none' | 'invalid' | 'not_configured' };

/** Who is calling? Session cookie first, then the script header. `presented` tells the caller whether credentials were supplied at all (failed-attempt throttling). */
export function authenticate(req: Request, now = new Date()): AuthResult {
  const cfg = accessConfig();
  const cookies = parseCookies(req.headers.get('cookie'));
  const hdr = req.headers.get(TOKEN_HEADER);
  const presented = Boolean(cookies[SESSION_COOKIE] || hdr);
  if (!cfg.configured) return { ok: false, presented, reason: 'not_configured' };
  if (cookies[SESSION_COOKIE]) {
    const s = verifySession(cookies[SESSION_COOKIE], now);
    if (s) return { ok: true, principal: { via: 'session', label: 'operator', key: `s:${s.nonce.slice(0, 12)}`, sessionNonce: s.nonce, expiresAt: s.expiresAt }, csrf: s.csrf };
  }
  if (hdr && safeEqual(hdr, cfg.token)) return { ok: true, principal: { via: 'token', label: 'operator (api token)', key: 't:api' } };
  return { ok: false, presented, reason: presented ? 'invalid' : 'none' };
}

/** Double-submit CSRF: header must equal the cookie AND be the token derived for this very session (an injected cookie cannot pass). */
export function csrfOk(req: Request, expected: string): boolean {
  const header = req.headers.get(CSRF_HEADER);
  const cookie = parseCookies(req.headers.get('cookie'))[CSRF_COOKIE];
  if (!header || !cookie) return false;
  return safeEqual(header, cookie) && safeEqual(header, expected);
}

/** Cross-origin browsers send Origin on mutating requests; refuse when it is present and not our own host. */
export function originOk(req: Request): boolean {
  const origin = req.headers.get('origin');
  if (!origin || origin === 'null') return origin !== 'null';
  let oh: string;
  try { oh = new URL(origin).host; } catch { return false; }
  const hosts = new Set<string>([new URL(req.url).host]);
  const h = req.headers.get('host'); if (h) hosts.add(h);
  if (trustProxy()) { const xf = req.headers.get('x-forwarded-host'); if (xf) hosts.add(xf.split(',')[0]!.trim()); }
  return hosts.has(oh);
}

function cookieAttrs(maxAgeSec: number, httpOnly: boolean): string {
  return `Path=/; Max-Age=${maxAgeSec}; SameSite=Lax${httpOnly ? '; HttpOnly' : ''}${cookieSecure() ? '; Secure' : ''}`;
}

export function sessionCookies(m: SessionMaterial): string[] {
  return [`${SESSION_COOKIE}=${encodeURIComponent(m.sessionToken)}; ${cookieAttrs(m.maxAgeSec, true)}`, `${CSRF_COOKIE}=${encodeURIComponent(m.csrfToken)}; ${cookieAttrs(m.maxAgeSec, false)}`];
}
export function clearedCookies(): string[] {
  return [`${SESSION_COOKIE}=; ${cookieAttrs(0, true)}`, `${CSRF_COOKIE}=; ${cookieAttrs(0, false)}`];
}

/**
 * Best-effort client address for throttling. X-Forwarded-For is only honoured when NEXORA_TRUST_PROXY=1 (otherwise all clients share one
 * bucket). With a trusted proxy the RIGHT-MOST entry is used: a proxy appends the peer it actually saw, whereas everything to its left is
 * whatever the client chose to send, so taking the first entry would let any caller pick a fresh identity per request and walk around the throttle.
 */
export function clientKey(req: Request): string {
  if (trustProxy()) {
    const parts = req.headers.get('x-forwarded-for')?.split(',').map((p) => p.trim()).filter(Boolean);
    const xf = parts?.length ? parts[parts.length - 1] : req.headers.get('x-real-ip')?.trim();
    if (xf) return xf.slice(0, 64);
  }
  return 'shared';
}
