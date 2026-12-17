import { sanitizePayload as sanitizeByShape } from '@nexora/contracts';

/**
 * The secrets THIS process actually knows. `sanitizePayload` redacts by key name and by well-known value shapes; this adds exact-value
 * redaction so that the configured access token, a provider key without a recognisable prefix, or the database password can never be
 * echoed to a client even if some payload carries them under an innocuous key or inside free text. Values shorter than 8 characters
 * are ignored (they would corrupt ordinary text and are not meaningful secrets).
 */
function knownSecrets(): string[] {
  const out = new Set<string>();
  const add = (v: string | undefined) => { const t = v?.trim(); if (t && t.length >= 8) out.add(t); };
  add(process.env.NEXORA_ACCESS_TOKEN); add(process.env.OPENAI_API_KEY);
  const url = process.env.DATABASE_URL;
  if (url) {
    add(url);
    try { const u = new URL(url); if (u.password) add(decodeURIComponent(u.password)); } catch { /* not a URL */ }
  }
  return [...out];
}

/** Replace every occurrence of a configured secret (in keys and values, at any depth) with [REDACTED]. */
export function scrubSecrets<T>(value: T): T {
  const secrets = knownSecrets();
  if (!secrets.length || value === null || value === undefined) return value;
  let text: string;
  try { text = JSON.stringify(value); } catch { return value; }
  if (typeof text !== 'string') return value;
  let changed = false;
  for (const s of secrets) {
    const esc = JSON.stringify(s).slice(1, -1); // as it appears inside a JSON string
    for (const needle of new Set([esc, s])) if (text.includes(needle)) { text = text.split(needle).join('[REDACTED]'); changed = true; }
  }
  if (!changed) return value;
  try { return JSON.parse(text) as T; } catch { return '[REDACTED]' as unknown as T; }
}

/** What every API DTO uses: shape-based redaction first, then exact-value scrubbing of the secrets this process knows. */
export const sanitizePayload = <T>(value: T): T => scrubSecrets(sanitizeByShape(value));
