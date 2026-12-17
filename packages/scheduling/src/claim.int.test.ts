import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, executionEvents, schedules, workflows, workspaces, type Db } from '@nexora/database';
import { createTestDb, type TestDb } from '../../../tests/helpers/testdb';
import { expectDbError } from '../../../tests/helpers/expect';
import {
  CATCH_UP_CAP, ScheduleValidationError, claimDueSchedules, createSchedule, deleteSchedule, fireDedupeKey, getSchedule, listSchedules,
  recordScheduleOutcome, updateSchedule, upcomingOccurrences,
} from './index';

let t: TestDb; let db: Db; let ws: string; let wf: string;
const D = (s: string) => new Date(s);
const NOW = D('2025-06-01T12:00:30Z');

beforeAll(async () => {
  t = await createTestDb(); db = t.db;
  const [w] = await db.insert(workspaces).values({ slug: 'sched', name: 'Sched' }).returning(); ws = w!.id;
  const [f] = await db.insert(workflows).values({ workspaceId: ws, name: 'wf' }).returning(); wf = f!.id;
});
afterAll(async () => { await t.cleanup(); });

async function reset() { await db.delete(schedules).where(eq(schedules.workspaceId, ws)); }
async function seed(n: number, over: Partial<typeof schedules.$inferInsert> = {}) {
  const rows = Array.from({ length: n }, (_, i) => ({ workspaceId: ws, workflowId: wf, name: `s${i}`, cron: '0 * * * *', nextRunAt: D('2025-06-01T12:00:00Z'), ...over }));
  return db.insert(schedules).values(rows).returning();
}
const events = async (type: string) => (await db.select().from(executionEvents).where(eq(executionEvents.workspaceId, ws))).filter((e) => e.type === type);

describe('claimDueSchedules', () => {
  it('concurrent claimers claim each due schedule exactly once', async () => {
    await reset();
    const rows = await seed(30);
    const results = await Promise.all(Array.from({ length: 8 }, () => claimDueSchedules(db, NOW, 100)));
    const claimed = results.flat();
    expect(claimed.length).toBe(30);
    expect(new Set(claimed.map((c) => c.schedule.id)).size).toBe(30);
    expect(new Set(rows.map((r) => r.id))).toEqual(new Set(claimed.map((c) => c.schedule.id)));
    for (const c of claimed) {
      expect(c.fires.map((f) => f.toISOString())).toEqual(['2025-06-01T12:00:00.000Z']);
      expect(c.schedule.nextRunAt!.toISOString()).toBe('2025-06-01T13:00:00.000Z');
      expect(c.schedule.claimedUntil).not.toBeNull();
    }
    // work was actually split between claimers or serialised - never duplicated; and a later claim gets nothing
    expect(await claimDueSchedules(db, NOW, 100)).toEqual([]);
  });

  it('respects limit across concurrent calls (no schedule claimed twice, none lost)', async () => {
    await reset(); await seed(25);
    const results = await Promise.all(Array.from({ length: 10 }, () => claimDueSchedules(db, NOW, 4)));
    const ids = results.flat().map((c) => c.schedule.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.length).toBeLessThanOrEqual(40); expect(ids.length).toBeGreaterThanOrEqual(4);
    for (const r of results) expect(r.length).toBeLessThanOrEqual(4);
    let rest = 25 - ids.length; let guard = 0;
    while (rest > 0 && guard++ < 20) rest -= (await claimDueSchedules(db, NOW, 4)).length;
    expect(rest).toBe(0);
  });

  it('ignores disabled, not-yet-due and null next_run_at schedules; invalid limit claims nothing', async () => {
    await reset();
    await seed(1, { name: 'disabled', enabled: false }); await seed(1, { name: 'future', nextRunAt: D('2025-06-01T13:00:00Z') }); await seed(1, { name: 'never', nextRunAt: null });
    const [due] = await seed(1, { name: 'due' });
    const c = await claimDueSchedules(db, NOW, 10);
    expect(c.map((x) => x.schedule.id)).toEqual([due!.id]);
    expect(await claimDueSchedules(db, NOW, 0)).toEqual([]);
  });

  it('a rolled-back transaction releases the claim (claim + enqueue atomicity when a tx is passed)', async () => {
    await reset(); const [s] = await seed(1);
    await expect(db.transaction(async (tx) => {
      const c = await claimDueSchedules(tx, NOW, 10); expect(c.length).toBe(1);
      throw new Error('enqueue failed');
    })).rejects.toThrow('enqueue failed');
    const again = await claimDueSchedules(db, NOW, 10);
    expect(again.map((c) => c.schedule.id)).toEqual([s!.id]);
  });

  it('applies missed-run policies and appends SCHEDULE_MISSED', async () => {
    await reset();
    const late = D('2025-06-01T08:00:00Z'); const now = D('2025-06-01T12:30:00Z');
    const [sk] = await seed(1, { name: 'skip', nextRunAt: late, missedRunPolicy: 'skip' });
    const [ro] = await seed(1, { name: 'once', nextRunAt: late, missedRunPolicy: 'run_once' });
    const [cu] = await seed(1, { name: 'catch', nextRunAt: late, missedRunPolicy: 'catch_up' });
    const before = (await events('SCHEDULE_MISSED')).length;
    const by = new Map((await claimDueSchedules(db, now, 10)).map((c) => [c.schedule.id, c]));
    expect(by.get(sk!.id)!.fires).toEqual([]); expect(by.get(sk!.id)!.missed.length).toBe(5);
    expect(by.get(ro!.id)!.fires.map((f) => f.toISOString())).toEqual(['2025-06-01T12:00:00.000Z']);
    expect(by.get(cu!.id)!.fires.length).toBe(5);
    for (const c of by.values()) expect(c.schedule.nextRunAt!.toISOString()).toBe('2025-06-01T13:00:00.000Z');
    const ev = (await events('SCHEDULE_MISSED')).slice(before);
    expect(ev.length).toBe(3);
    const skipEv = ev.find((e) => (e.payload as any).scheduleId === sk!.id)!;
    expect(skipEv.payload).toMatchObject({ missedCount: 5, policy: 'skip' }); expect(skipEv.runId).toBeNull(); expect(skipEv.simulated).toBe(false);
  });

  it('catch_up is capped per claim and drains over successive claims without duplicates', async () => {
    await reset();
    const [s] = await seed(1, { missedRunPolicy: 'catch_up', nextRunAt: D('2025-06-01T00:00:00Z'), cron: '*/10 * * * *' });
    const now = D('2025-06-02T00:00:10Z'); // 145 occurrences due
    const all: string[] = [];
    for (let i = 0; i < 5; i++) { const c = await claimDueSchedules(db, now, 5); if (!c.length) break; expect(c[0]!.fires.length).toBeLessThanOrEqual(CATCH_UP_CAP); all.push(...c[0]!.fires.map((f) => f.toISOString())); }
    expect(all.length).toBe(145); expect(new Set(all).size).toBe(145);
    expect(all).toEqual([...all].sort());
    const row = await getSchedule(db, s!.id); expect(row!.nextRunAt!.toISOString()).toBe('2025-06-02T00:10:00.000Z');
  });

  it('an invalid stored cron is disabled instead of wedging the scheduler', async () => {
    await reset();
    const [bad] = await seed(1, { name: 'bad', cron: 'not a cron' }); const [good] = await seed(1, { name: 'good' });
    const c = await claimDueSchedules(db, NOW, 10);
    expect(c.map((x) => x.schedule.id)).toEqual([good!.id]);
    const row = await getSchedule(db, bad!.id); expect(row!.enabled).toBe(false); expect(row!.nextRunAt).toBeNull(); expect(row!.lastOutcome).toMatch(/invalid/);
  });

  it('dedupe key is stable per occurrence', () => {
    expect(fireDedupeKey('abc', D('2025-06-01T12:00:00Z'))).toBe('schedule:abc:2025-06-01T12:00:00.000Z');
  });
});

describe('recordScheduleOutcome', () => {
  it('started => SCHEDULE_FIRED with run id, updates last_* and clears claim', async () => {
    await reset(); const [s] = await seed(1); await claimDueSchedules(db, NOW, 1);
    const runId = '11111111-1111-4111-8111-111111111111';
    const before = (await events('SCHEDULE_FIRED')).length;
    await recordScheduleOutcome(db, s!.id, runId, 'started', { now: NOW });
    const row = await getSchedule(db, s!.id);
    expect(row).toMatchObject({ lastRunId: runId, lastOutcome: 'started', claimedUntil: null }); expect(row!.lastRunAt!.toISOString()).toBe(NOW.toISOString());
    const ev = (await events('SCHEDULE_FIRED')).slice(before); expect(ev.length).toBe(1);
    expect(ev[0]!.payload).toEqual({ scheduleId: s!.id, runId }); expect(ev[0]!.runId).toBeNull();
  });
  it('failed => SCHEDULE_MISSED with reason; unknown schedule throws', async () => {
    await reset(); const [s] = await seed(1);
    await recordScheduleOutcome(db, s!.id, null, 'failed', { now: NOW, detail: 'preflight refused' });
    expect((await getSchedule(db, s!.id))!.lastOutcome).toBe('failed: preflight refused');
    const ev = (await events('SCHEDULE_MISSED')).filter((e) => (e.payload as any).scheduleId === s!.id);
    expect(ev[0]!.payload).toMatchObject({ reason: 'failed', detail: 'preflight refused' });
    await expect(recordScheduleOutcome(db, '22222222-2222-4222-8222-222222222222', null, 'failed')).rejects.toThrow(/not found/);
  });
});

describe('schedule CRUD', () => {
  it('createSchedule validates and computes next_run_at in the schedule timezone', async () => {
    await reset();
    const s = await createSchedule(db, { workspaceId: ws, workflowId: wf, name: 'daily', cron: '@daily', timezone: 'Asia/Kolkata', missedRunPolicy: 'run_once' }, D('2025-06-01T12:00:00Z'));
    expect(s.cron).toBe('0 0 * * *'); expect(s.nextRunAt!.toISOString()).toBe('2025-06-01T18:30:00.000Z');
    const off = await createSchedule(db, { workspaceId: ws, workflowId: wf, name: 'off', cron: '* * * * *', enabled: false }, NOW);
    expect(off.nextRunAt).toBeNull();
    await expect(createSchedule(db, { workspaceId: ws, workflowId: wf, name: 'x', cron: 'bad' })).rejects.toBeInstanceOf(ScheduleValidationError);
    await expect(createSchedule(db, { workspaceId: ws, workflowId: wf, name: 'x', cron: '* * * * *', timezone: 'Nope/Zone' })).rejects.toThrow(/timezone/);
    await expect(createSchedule(db, { workspaceId: ws, workflowId: wf, name: 'x', cron: '* * * * *', missedRunPolicy: 'weird' as never })).rejects.toThrow(/policy/);
  });
  it('updateSchedule recomputes next_run_at on cron/tz change and on re-enable; disable clears it', async () => {
    await reset();
    const s = await createSchedule(db, { workspaceId: ws, workflowId: wf, name: 'u', cron: '0 9 * * *' }, D('2025-06-01T00:00:00Z'));
    expect(s.nextRunAt!.toISOString()).toBe('2025-06-01T09:00:00.000Z');
    const renamed = await updateSchedule(db, s.id, { name: 'u2' }, D('2025-06-01T05:00:00Z')); expect(renamed.nextRunAt!.toISOString()).toBe('2025-06-01T09:00:00.000Z');
    const tz = await updateSchedule(db, s.id, { timezone: 'America/New_York' }, D('2025-06-01T05:00:00Z')); expect(tz.nextRunAt!.toISOString()).toBe('2025-06-01T13:00:00.000Z');
    const dis = await updateSchedule(db, s.id, { enabled: false }, NOW); expect(dis.nextRunAt).toBeNull();
    const en = await updateSchedule(db, s.id, { enabled: true }, D('2025-06-10T20:00:00Z')); expect(en.nextRunAt!.toISOString()).toBe('2025-06-11T13:00:00.000Z'); // no catch-up of the disabled period
    await expect(updateSchedule(db, s.id, { cron: '99 * * * *' })).rejects.toBeInstanceOf(ScheduleValidationError);
    await expect(updateSchedule(db, '33333333-3333-4333-8333-333333333333', { name: 'z' })).rejects.toBeInstanceOf(ScheduleValidationError);
  });
  it('list / upcoming / delete', async () => {
    await reset();
    const a = await createSchedule(db, { workspaceId: ws, workflowId: wf, name: 'a', cron: '@hourly' }, NOW);
    await createSchedule(db, { workspaceId: ws, workflowId: wf, name: 'b', cron: '@hourly', enabled: false }, NOW);
    expect((await listSchedules(db, ws)).map((x) => x.name)).toEqual(['a', 'b']);
    expect((await listSchedules(db, ws, { enabled: true })).map((x) => x.name)).toEqual(['a']);
    expect(upcomingOccurrences(a, 3, NOW).map((d) => d.toISOString())).toEqual(['2025-06-01T13:00:00.000Z', '2025-06-01T14:00:00.000Z', '2025-06-01T15:00:00.000Z']);
    expect(await deleteSchedule(db, a.id)).toBe(true); expect(await deleteSchedule(db, a.id)).toBe(false);
  });
  it('database rejects a schedule referencing a missing workflow', async () => {
    await expectDbError(db.insert(schedules).values({ workspaceId: ws, workflowId: '44444444-4444-4444-8444-444444444444', name: 'orphan', cron: '* * * * *' }), /foreign key|violates/i);
  });
});
