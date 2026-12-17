// Same cron engine the worker uses (pure module: no database imports), so the calendar matches what will actually fire.
import { describeCron, occurrencesAfter, validateCron } from '@nexora/scheduling/src/cron';
export { describeCron, validateCron };

export const DAY = 86_400_000;
export const SCHEDULE_COLORS = ['#5EEAD4', '#60A5FA', '#F472B6', '#FBBF24', '#A78BFA', '#4ADE80'] as const;

/** All occurrences in [from, to), capped. Never throws (bad cron -> []). */
export function occurrencesBetween(cron: string, tz: string, from: Date, to: Date, cap = 600): Date[] {
  try {
    const out: Date[] = [];
    let cursor = new Date(from.getTime() - 1);
    while (out.length < cap) {
      const batch = occurrencesAfter(cron, tz, cursor, 100);
      if (!batch.length) break;
      for (const d of batch) { if (d >= to) return out; if (out.length < cap) out.push(d); }
      cursor = batch[batch.length - 1]!;
    }
    return out;
  } catch { return []; }
}

export const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
export const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
export const mondayOf = (d: Date) => addDays(startOfDay(d), -((d.getDay() + 6) % 7));
export const sameDay = (a: Date, b: Date) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
export const hhmm = (d: Date) => d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false });
export const dayLabel = (d: Date) => d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
export const localTz = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
export const timezones = (): string[] => {
  try { const l = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.('timeZone'); if (l?.length) return ['UTC', ...l.filter((z) => z !== 'UTC')]; } catch { /* ignore */ }
  return ['UTC', 'Europe/London', 'Europe/Berlin', 'America/New_York', 'America/Los_Angeles', 'Asia/Tokyo', 'Asia/Kolkata', 'Australia/Sydney'];
};
