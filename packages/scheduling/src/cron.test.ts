import { describe, expect, it } from 'vitest';
import { CATCH_UP_CAP, describeCron, nextOccurrence, normalizeCron, occurrencesAfter, planFires, previousOccurrence, validateCron } from './index';
import { upcomingOccurrences } from './service';

const iso = (d: Date) => d.toISOString();
const D = (s: string) => new Date(s);

describe('validateCron / normalizeCron', () => {
  it('accepts 5-field cron and aliases, rejects others', () => {
    expect(validateCron('*/5 * * * *')).toEqual({ ok: true, normalized: '*/5 * * * *' });
    expect(validateCron('@hourly')).toEqual({ ok: true, normalized: '0 * * * *' });
    expect(normalizeCron('@daily')).toBe('0 0 * * *'); expect(normalizeCron('@weekly')).toBe('0 0 * * 0');
    expect(normalizeCron('  0   9  * *  1-5 ')).toBe('0 9 * * 1-5');
    for (const bad of ['* * * *', '0 0 0 * * *', '61 * * * *', '* 25 * * *', 'hello', '@sometimes', '', '*/0 * * * *']) {
      const r = validateCron(bad); expect(r.ok, bad).toBe(false);
    }
  });
  it('rejects unknown timezone', () => {
    const r = validateCron('0 9 * * *', 'Mars/Olympus'); expect(r.ok).toBe(false); if (!r.ok) expect(r.error).toMatch(/timezone/);
    expect(validateCron('0 9 * * *', 'Asia/Kolkata').ok).toBe(true);
  });
});

describe('nextOccurrence across timezones & DST', () => {
  it('is strictly after `after`', () => {
    expect(iso(nextOccurrence('0 9 * * *', 'UTC', D('2025-06-01T09:00:00Z')))).toBe('2025-06-02T09:00:00.000Z');
    expect(iso(nextOccurrence('0 9 * * *', 'UTC', D('2025-06-01T08:59:59Z')))).toBe('2025-06-01T09:00:00.000Z');
  });
  it('same wall clock, different UTC instants per timezone', () => {
    const after = D('2025-01-14T20:00:00Z');
    expect(iso(nextOccurrence('0 9 * * *', 'UTC', after))).toBe('2025-01-15T09:00:00.000Z');
    expect(iso(nextOccurrence('0 9 * * *', 'America/New_York', after))).toBe('2025-01-15T14:00:00.000Z');
    expect(iso(nextOccurrence('0 9 * * *', 'Asia/Kolkata', after))).toBe('2025-01-15T03:30:00.000Z');
    expect(iso(nextOccurrence('0 9 * * *', 'Asia/Tokyo', after))).toBe('2025-01-15T00:00:00.000Z');
  });
  it('wall-clock 09:00 stays 09:00 local across spring-forward (New York) and London BST start', () => {
    expect(occurrencesAfter('0 9 * * *', 'America/New_York', D('2025-03-08T15:00:00Z'), 3).map(iso))
      .toEqual(['2025-03-09T13:00:00.000Z', '2025-03-10T13:00:00.000Z', '2025-03-11T13:00:00.000Z']); // EST(14Z) on 8th -> EDT(13Z)
    expect(occurrencesAfter('0 9 * * *', 'Europe/London', D('2025-03-29T12:00:00Z'), 2).map(iso))
      .toEqual(['2025-03-30T08:00:00.000Z', '2025-03-31T08:00:00.000Z']);
  });
  it('nonexistent local time (02:30 on spring-forward) fires exactly once that day, shifted forward', () => {
    const o = occurrencesAfter('30 2 * * *', 'America/New_York', D('2025-03-08T12:00:00Z'), 3).map(iso);
    expect(o).toEqual(['2025-03-09T07:30:00.000Z', '2025-03-10T06:30:00.000Z', '2025-03-11T06:30:00.000Z']);
  });
  it('ambiguous local time (01:30 on fall-back) fires exactly once that day', () => {
    const o = occurrencesAfter('30 1 * * *', 'America/New_York', D('2025-11-01T12:00:00Z'), 3).map(iso);
    expect(o.filter((x) => x.startsWith('2025-11-02')).length).toBe(1);
    expect(o[1]).toBe('2025-11-03T06:30:00.000Z');
  });
  it('southern hemisphere DST end (Auckland)', () => {
    expect(occurrencesAfter('0 0 * * *', 'Pacific/Auckland', D('2025-04-05T00:00:00Z'), 3).map(iso))
      .toEqual(['2025-04-05T11:00:00.000Z', '2025-04-06T12:00:00.000Z', '2025-04-07T12:00:00.000Z']);
  });
  it('previousOccurrence and upcomingOccurrences', () => {
    expect(iso(previousOccurrence('0 * * * *', 'UTC', D('2025-01-01T10:30:00Z'))!)).toBe('2025-01-01T10:00:00.000Z');
    expect(iso(previousOccurrence('0 * * * *', 'UTC', D('2025-01-01T10:00:00Z'))!)).toBe('2025-01-01T10:00:00.000Z');
    expect(upcomingOccurrences({ cron: '@daily', timezone: 'UTC' }, 3, D('2025-01-01T00:00:00Z')).map(iso))
      .toEqual(['2025-01-02T00:00:00.000Z', '2025-01-03T00:00:00.000Z', '2025-01-04T00:00:00.000Z']);
    expect(upcomingOccurrences({ cron: 'garbage', timezone: 'UTC' }, 3)).toEqual([]);
  });
});

describe('describeCron', () => {
  it.each([
    ['* * * * *', 'Every minute'], ['*/15 * * * *', 'Every 15 minutes'], ['30 * * * *', 'Hourly at minute 30'],
    ['@hourly', 'Hourly at minute 0'], ['0 9 * * *', 'Daily at 09:00'], ['@daily', 'Daily at 00:00'], ['0 9 * * 1-5', 'Weekdays at 09:00'],
    ['30 8 * * 1', 'Every Monday at 08:30'], ['@weekly', 'Every Sunday at 00:00'], ['0 6 1 * *', 'Monthly on day 1 at 06:00'],
    ['0 */6 * * *', 'Every 6 hours at minute 0'], ['0 9 * * 1,3,5', 'Every Monday, Wednesday, Friday at 09:00'],
  ])('%s => %s', (c, d) => expect(describeCron(c)).toBe(d));
  it('falls back for exotic / invalid', () => {
    expect(describeCron('5-10 2,4 * 3 *')).toMatch(/^Custom schedule/); expect(describeCron('nope')).toMatch(/^Invalid/);
  });
});

describe('planFires missed-run policies', () => {
  const base = { cron: '0 * * * *', timezone: 'UTC' };
  const now = D('2025-01-01T12:00:30Z');

  it('not due: nothing happens, nextRunAt unchanged', () => {
    const p = planFires({ ...base, missedRunPolicy: 'skip', nextRunAt: D('2025-01-01T13:00:00Z') }, now);
    expect(p.fires).toEqual([]); expect(p.missed).toEqual([]); expect(iso(p.nextRunAt)).toBe('2025-01-01T13:00:00.000Z');
  });
  it('null nextRunAt => compute next, fire nothing', () => {
    const p = planFires({ ...base, missedRunPolicy: 'catch_up', nextRunAt: null }, now);
    expect(p.fires).toEqual([]); expect(iso(p.nextRunAt)).toBe('2025-01-01T13:00:00.000Z');
  });
  it('on-time tick (within grace) fires under every policy and reports nothing missed', () => {
    for (const policy of ['skip', 'run_once', 'catch_up']) {
      const p = planFires({ ...base, missedRunPolicy: policy, nextRunAt: D('2025-01-01T12:00:00Z') }, now);
      expect(p.fires.map(iso), policy).toEqual(['2025-01-01T12:00:00.000Z']); expect(p.missed, policy).toEqual([]);
      expect(iso(p.nextRunAt), policy).toBe('2025-01-01T13:00:00.000Z');
    }
  });
  const down = { ...base, nextRunAt: D('2025-01-01T08:00:00Z') }; // down 08:00..12:00 => due 08,09,10,11,12; 12:00 is on time
  it('skip: drops late occurrences, jumps to next future', () => {
    const p = planFires({ ...down, missedRunPolicy: 'skip' }, now);
    expect(p.fires.map(iso)).toEqual(['2025-01-01T12:00:00.000Z']); expect(p.missed.length).toBe(4); expect(iso(p.nextRunAt)).toBe('2025-01-01T13:00:00.000Z');
    const long = planFires({ ...down, missedRunPolicy: 'skip' }, D('2025-01-01T12:30:00Z'));
    expect(long.fires).toEqual([]); expect(long.missed.length).toBe(5);
  });
  it('run_once: exactly one catch-up fire (latest), others reported missed', () => {
    const p = planFires({ ...down, missedRunPolicy: 'run_once' }, D('2025-01-01T12:30:00Z'));
    expect(p.fires.map(iso)).toEqual(['2025-01-01T12:00:00.000Z']); expect(p.missed.map(iso)).toEqual(['2025-01-01T08:00:00.000Z', '2025-01-01T09:00:00.000Z', '2025-01-01T10:00:00.000Z', '2025-01-01T11:00:00.000Z']);
    expect(iso(p.nextRunAt)).toBe('2025-01-01T13:00:00.000Z');
  });
  it('catch_up: fires every due occurrence oldest-first', () => {
    const p = planFires({ ...down, missedRunPolicy: 'catch_up' }, D('2025-01-01T12:30:00Z'));
    expect(p.fires.map(iso)).toEqual(['08', '09', '10', '11', '12'].map((h) => `2025-01-01T${h}:00:00.000Z`)); expect(p.missed.length).toBe(5);
    expect(iso(p.nextRunAt)).toBe('2025-01-01T13:00:00.000Z');
  });
  it('catch_up is capped at 50 and nextRunAt points at the first unfired occurrence', () => {
    const p = planFires({ ...base, missedRunPolicy: 'catch_up', nextRunAt: D('2025-01-01T00:00:00Z') }, D('2025-01-04T00:00:30Z')); // 73 hourly occurrences
    expect(p.fires.length).toBe(CATCH_UP_CAP); expect(iso(p.fires[0]!)).toBe('2025-01-01T00:00:00.000Z');
    expect(iso(p.nextRunAt)).toBe(iso(new Date(D('2025-01-01T00:00:00Z').getTime() + 50 * 3600_000)));
    // draining: next plan from that point fires the rest
    const p2 = planFires({ ...base, missedRunPolicy: 'catch_up', nextRunAt: p.nextRunAt }, D('2025-01-04T00:00:30Z'));
    expect(p2.fires.length).toBe(23); expect(iso(p2.nextRunAt)).toBe('2025-01-04T01:00:00.000Z');
  });
  it('huge gap on a per-minute cron is bounded and still correct for run_once/skip', () => {
    const s = { cron: '* * * * *', timezone: 'UTC', nextRunAt: D('2024-01-01T00:00:00Z') };
    const n = D('2025-01-01T00:00:10Z');
    const r = planFires({ ...s, missedRunPolicy: 'run_once' }, n);
    expect(r.truncated).toBe(true); expect(r.fires.map(iso)).toEqual(['2025-01-01T00:00:00.000Z']); expect(iso(r.nextRunAt)).toBe('2025-01-01T00:01:00.000Z');
    const k = planFires({ ...s, missedRunPolicy: 'skip' }, n);
    expect(k.fires.map(iso)).toEqual([]); expect(iso(k.nextRunAt)).toBe('2025-01-01T00:01:00.000Z');
  });
  it('DST-aware: daily 02:30 New York, down across spring-forward, catch_up fires each local day once', () => {
    const p = planFires({ cron: '30 2 * * *', timezone: 'America/New_York', missedRunPolicy: 'catch_up', nextRunAt: D('2025-03-08T07:30:00Z') }, D('2025-03-10T12:00:00Z'));
    expect(p.fires.map(iso)).toEqual(['2025-03-08T07:30:00.000Z', '2025-03-09T07:30:00.000Z', '2025-03-10T06:30:00.000Z']);
  });
  it('rejects unknown policy', () => { expect(() => planFires({ ...base, missedRunPolicy: 'bogus', nextRunAt: D('2025-01-01T00:00:00Z') }, now)).toThrow(/policy/); });
});
