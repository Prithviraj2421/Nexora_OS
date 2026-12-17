import { describe, expect, it } from 'vitest';
import { sanitizePayload } from '@nexora/contracts';
import { stripNul } from '../../../packages/orchestration/src/util';
import { containsNul } from '@/lib/server/with-api';
import { scrubSecrets } from '@/lib/server/sanitize';

describe('sanitizePayload: bypass attempts', () => {
  const R = '[REDACTED]';
  it('redacts by key name regardless of case, separators or nesting (objects inside arrays inside objects)', () => {
    const out = sanitizePayload({
      apiKey: 'a', API_KEY: 'b', 'x-api-key': 'c', api_key: 'd', Authorization: 'e', password: 'f', passwd: 'g', pwd: 'g2', secret: 'h', client_secret: 'i', accessToken: 'j', bearer: 'k',
      privateKey: 'l', private_key: 'm', cookie: 'n', 'set-cookie': 'o', credential: 'p',
      nested: { list: [{ token: 'q' }, [{ password: 'r' }]] },
    }) as Record<string, unknown>;
    const flat = JSON.stringify(out);
    for (const leaked of ['"a"', '"b"', '"c"', '"d"', '"e"', '"f"', '"g"', '"g2"', '"h"', '"i"', '"j"', '"k"', '"l"', '"m"', '"n"', '"o"', '"p"', '"q"', '"r"']) expect(flat, leaked).not.toContain(leaked);
    expect(flat).toContain(R);
  });

  it('redacts credential-looking VALUES in free text: sk- keys, bearer tokens, connection strings, JWTs, AWS and GitHub tokens', () => {
    const values = [
      'sk-proj-abcdefghijklmnopqrstuvwxyz0123456789', 'Bearer abcdefghijklmnopqrstuvwxyz0123456789', 'postgres://user:hunter2@db.internal:5432/prod', 'postgresql://u:p@h/d',
      'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dBjftJeZ4CVPmB92K27uhbUJU1p1r_wW1gFWFOEjXk', 'AKIAIOSFODNN7EXAMPLE', 'ghp_0123456789abcdefghijklmnopqrstuvwxyz',
    ];
    for (const v of values) {
      const s = JSON.stringify(sanitizePayload({ note: `before ${v} after`, list: [`x ${v}`], deep: { a: { b: `${v}` } } }));
      expect(s, v.slice(0, 14)).not.toContain(v);
    }
  });

  it('metrics that merely contain the word "token" are kept (counts are not secrets)', () => {
    const o = sanitizePayload({ inputTokens: 12, outputTokens: 3, maxOutputTokens: 256, totalTokens: 15 }) as Record<string, unknown>;
    expect(o.inputTokens).toBe(12); expect(o.outputTokens).toBe(3); expect(o.maxOutputTokens).toBe(256); expect(o.totalTokens).toBe(15);
  });

  it('is depth- and size-bounded: huge arrays, deep nesting and giant strings cannot blow up the response', () => {
    let deep: unknown = { secret: 'x' }; for (let i = 0; i < 50; i++) deep = { d: deep };
    expect(() => sanitizePayload(deep)).not.toThrow();
    expect(JSON.stringify(sanitizePayload(deep))).not.toContain('"x"');
    expect((sanitizePayload(Array.from({ length: 10_000 }, (_, i) => i)) as unknown[]).length).toBeLessThanOrEqual(200);
    expect((sanitizePayload('y'.repeat(1_000_000)) as string).length).toBeLessThan(9_000);
  });

  it('does not mutate its input and tolerates cycle-free exotic values', () => {
    const input = { password: 'p', ok: 1 }; const copy = JSON.stringify(input);
    sanitizePayload(input);
    expect(JSON.stringify(input)).toBe(copy);
    expect(() => sanitizePayload({ d: new Date(), n: null, u: undefined, b: true, big: 1e300 })).not.toThrow();
  });
});

describe('scrubSecrets: exact configured secrets are removed wherever they appear', () => {
  const env = (o: Record<string, string | undefined>, fn: () => void) => {
    const keep = { ...process.env };
    for (const [k, v] of Object.entries(o)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    try { fn(); } finally { for (const k of Object.keys(o)) { if (keep[k] === undefined) delete process.env[k]; else process.env[k] = keep[k]; } }
  };
  it('removes the access token, the live key and the database password from any string, key, array or nested value', () => {
    env({ NEXORA_ACCESS_TOKEN: 'my-very-secret-access-token-123', OPENAI_API_KEY: 'plain-key-without-prefix-ABCDEF', DATABASE_URL: 'postgres://app:S3cretDbPassw0rd@db:5432/x' }, () => {
      const out = JSON.stringify(scrubSecrets({
        msg: 'oops my-very-secret-access-token-123 leaked', list: ['plain-key-without-prefix-ABCDEF', { k: 'S3cretDbPassw0rd' }], 'my-very-secret-access-token-123': 1, quote: 'a"my-very-secret-access-token-123"b',
      }));
      for (const s of ['my-very-secret-access-token-123', 'plain-key-without-prefix-ABCDEF', 'S3cretDbPassw0rd']) expect(out).not.toContain(s);
      expect(out).toContain('[REDACTED]');
    });
  });
  it('short or default secrets are not scrubbed (they would corrupt ordinary text), and non-secret data is untouched', () => {
    env({ NEXORA_ACCESS_TOKEN: 'abc', OPENAI_API_KEY: undefined, DATABASE_URL: undefined }, () => {
      expect(scrubSecrets({ a: 'abc def', n: 5, b: [1, 2] })).toEqual({ a: 'abc def', n: 5, b: [1, 2] });
    });
  });
});

describe('NUL handling', () => {
  it('stripNul removes U+0000 from keys and values, recursively, without touching other data', () => {
    const o = stripNul({ 'k\u0000ey': 'va\u0000lue', n: 1, arr: ['a\u0000', { x: 'y\u0000z' }], nul: null, t: true });
    expect(JSON.stringify(o)).not.toContain('\\u0000');
    expect(o).toEqual({ key: 'value', n: 1, arr: ['a', { x: 'yz' }], nul: null, t: true });
    expect(stripNul('plain')).toBe('plain');
  });
  it('containsNul finds NUL in nested keys and values and ignores clean data', () => {
    expect(containsNul({ a: ['x', { b: 'c\u0000' }] })).toBe(true);
    expect(containsNul({ 'a\u0000': 1 })).toBe(true);
    expect(containsNul({ a: ['x', { b: 'c' }], n: 1, z: null })).toBe(false);
  });
});
