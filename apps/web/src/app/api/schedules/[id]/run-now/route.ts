import { runScheduleNow } from '@/lib/server/handlers/schedules';

export const runtime = 'nodejs';

export const POST = runScheduleNow;
