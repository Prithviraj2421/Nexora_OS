/**
 * Server-side configuration. Every value is read from process.env at CALL time (never cached at import) so tests and
 * `next dev` env reloads behave. Secrets are only ever returned to in-process callers; nothing here is serialised to clients.
 */
export const DEFAULT_DEV_TOKEN = 'change-me-demo-token';

const num = (name: string, fallback: number, min = 1): number => {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n >= min ? Math.floor(n) : fallback;
};

export const isProduction = (): boolean => process.env.NODE_ENV === 'production';

export interface AccessConfig {
  /** false => the server refuses to authenticate anyone (production without NEXORA_ACCESS_TOKEN) */
  configured: boolean;
  token: string;
  /** the documented development default is in use (or was set explicitly) */
  isDefault: boolean;
}

export function accessConfig(): AccessConfig {
  const raw = process.env.NEXORA_ACCESS_TOKEN?.trim();
  const isDefault = !raw || raw === DEFAULT_DEV_TOKEN;
  if (isProduction() && isDefault) return { configured: false, token: '', isDefault: true };
  return { configured: true, token: raw || DEFAULT_DEV_TOKEN, isDefault };
}

export const workspaceSlug = (): string => process.env.NEXORA_WORKSPACE_SLUG?.trim() || 'asteriq';

/** `Secure` cookie attribute: default on in production; NEXORA_COOKIE_SECURE=0|1 overrides (e.g. production build served over plain http on localhost). */
export function cookieSecure(): boolean {
  const o = process.env.NEXORA_COOKIE_SECURE?.trim();
  if (o === '1' || o === 'true') return true;
  if (o === '0' || o === 'false') return false;
  return isProduction();
}

export const sessionTtlSec = (): number => num('NEXORA_SESSION_TTL_MIN', 12 * 60) * 60;

/** a live-provider API key is present in the environment (the key itself is never exposed) */
export const liveConfigured = (): boolean => Boolean(process.env.OPENAI_API_KEY?.trim());

/**
 * Opt-in OPEN DEMO mode (NEXORA_OPEN_DEMO=1): the login page offers a one-click sign-in that needs no access token. Anyone who can reach
 * the URL gets full operator access, so it is for throwaway public demos only. NEXORA_ACCESS_TOKEN must still be set to a non-default value
 * (it signs the session cookies), and token sign-in keeps working.
 */
export const openDemo = (): boolean => process.env.NEXORA_OPEN_DEMO === '1';

export const trustProxy = (): boolean => process.env.NEXORA_TRUST_PROXY === '1';

export interface RateLimitConfig { read: number; write: number; login: number; authFail: number; windowSec: number; loginWindowSec: number }
export function rateLimitConfig(): RateLimitConfig {
  return {
    read: num('NEXORA_RATE_LIMIT_READ_PER_MIN', 900),
    write: num('NEXORA_RATE_LIMIT_WRITE_PER_MIN', 180),
    login: num('NEXORA_RATE_LIMIT_LOGIN_PER_MIN', 8),
    authFail: num('NEXORA_RATE_LIMIT_AUTHFAIL_PER_MIN', 20),
    windowSec: 60,
    loginWindowSec: 60,
  };
}

export const sseMaxMs = (): number => num('NEXORA_SSE_MAX_MS', 15 * 60_000, 50);
export const ssePollMs = (): number => num('NEXORA_SSE_POLL_MS', 500, 20);
export const sseHeartbeatMs = (): number => num('NEXORA_SSE_HEARTBEAT_MS', 15_000, 20);
