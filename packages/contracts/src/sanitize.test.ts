import { describe, it, expect } from 'vitest';
import { sanitizePayload } from './events';

describe('sanitizePayload', () => {
  it('redacts secrets but keeps numeric token counts', () => {
    const out = sanitizePayload({ apiKey: 'abc', accessToken: 'x', inputTokens: 12, maxOutputTokens: 100, nested: { password: 'p', note: 'use sk-abcdefghijklmnopqrstuv now' } });
    expect(out.apiKey).toBe('[REDACTED]'); expect(out.accessToken).toBe('[REDACTED]');
    expect(out.inputTokens).toBe(12); expect(out.maxOutputTokens).toBe(100);
    expect(out.nested.password).toBe('[REDACTED]'); expect(out.nested.note).not.toContain('sk-abc');
  });
  it('still redacts a string value under a token-count-looking key', () => {
    expect(sanitizePayload({ inputTokens: 'secret-string' }).inputTokens).toBe('[REDACTED]');
  });
});
