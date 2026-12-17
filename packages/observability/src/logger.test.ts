import { describe, expect, it } from 'vitest';
import { createLogger, parseLogLevel, serializeError, timed } from './index';

function capture(opts: Parameters<typeof createLogger>[0] = {}) {
  const lines: Array<Record<string, any>> = [];
  const log = createLogger({ now: () => new Date('2025-01-01T00:00:00Z'), ...opts, sink: (l) => lines.push(JSON.parse(l)) });
  return { log, lines };
}

describe('createLogger', () => {
  it('emits one JSON object per line with ts/level/msg and respects level', () => {
    const { log, lines } = capture({ level: 'warn', name: 'worker' });
    log.debug('d'); log.info('i'); log.warn('w', { a: 1 }); log.error('e');
    expect(lines.map((l) => l.level)).toEqual(['warn', 'error']);
    expect(lines[0]).toMatchObject({ ts: '2025-01-01T00:00:00.000Z', level: 'warn', msg: 'w', a: 1, name: 'worker' });
    expect(log.isEnabled('info')).toBe(false); expect(log.isEnabled('error')).toBe(true);
  });
  it('child loggers carry correlation fields and merge', () => {
    const { log, lines } = capture();
    const c = log.child({ runId: 'r1', workerId: 'w1' }).child({ stepId: 's1' });
    c.info('hello', { extra: true });
    expect(lines[0]).toMatchObject({ runId: 'r1', workerId: 'w1', stepId: 's1', extra: true });
    log.info('parent unaffected'); expect(lines[1]).not.toHaveProperty('runId');
  });
  it('redacts secrets in fields, bound fields and messages', () => {
    const { log, lines } = capture({ fields: { apiKey: 'abc' } });
    log.info('connect postgres://user:pw@host/db with Bearer abcdefghijklmnopqrstuvwxyz', { authorization: 'Bearer x', nested: { password: 'p', ok: 'fine', s: 'sk-abcdefghijklmnopqrstuvwx' } });
    const s = JSON.stringify(lines[0]);
    expect(s).not.toMatch(/user:pw|abcdefghijklmnop|"abc"|"p"|sk-abc/);
    expect(lines[0]!.nested.ok).toBe('fine'); expect(lines[0]!.authorization).toBe('[REDACTED]'); expect(lines[0]!.apiKey).toBe('[REDACTED]');
  });
  it('fields cannot override ts/level/msg', () => {
    const { log, lines } = capture(); log.info('real', { level: 'debug', msg: 'fake', ts: 'x' } as any);
    expect(lines[0]).toMatchObject({ level: 'info', msg: 'real', ts: '2025-01-01T00:00:00.000Z' });
  });
  it('serialises errors (with cause and code) and redacts secrets in them', () => {
    const { log, lines } = capture();
    const e = Object.assign(new Error('failed with token sk-abcdefghijklmnopqrstuvwx', { cause: new Error('inner') }), { code: 'transient' });
    log.error('boom', { err: e });
    expect(lines[0]!.err).toMatchObject({ name: 'Error', code: 'transient', cause: { message: 'inner' } });
    expect(JSON.stringify(lines[0])).not.toContain('sk-abcdefghijklmnopqrstuvwx');
    expect(serializeError('str')).toEqual({ message: 'str' });
  });
  it('never throws: circular fields and failing sinks', () => {
    const { log, lines } = capture(); const a: any = {}; a.self = a; expect(() => log.info('circ', { a })).not.toThrow();
    expect(lines.length).toBe(1);
    const bad = createLogger({ sink: () => { throw new Error('disk full'); } }); expect(() => bad.error('x')).not.toThrow();
  });
  it('time(): logs duration on success and failure (and rethrows)', async () => {
    const { log, lines } = capture();
    expect(await log.time('step', async () => 42, { stepId: 's' })).toBe(42);
    await expect(log.time('bad', async () => { throw new Error('nope'); })).rejects.toThrow('nope');
    expect(lines[0]).toMatchObject({ level: 'info', msg: 'step', stepId: 's' }); expect(typeof lines[0]!.durationMs).toBe('number');
    expect(lines[1]).toMatchObject({ level: 'error', msg: 'bad' }); expect(lines[1]!.err.message).toBe('nope');
    const t = await timed(() => 1); expect(t.result).toBe(1); expect(t.durationMs).toBeGreaterThanOrEqual(0);
  });
  it('parseLogLevel', () => { expect(parseLogLevel('DEBUG')).toBe('debug'); expect(parseLogLevel('zzz')).toBe('info'); expect(parseLogLevel(undefined, 'warn')).toBe('warn'); });
});
