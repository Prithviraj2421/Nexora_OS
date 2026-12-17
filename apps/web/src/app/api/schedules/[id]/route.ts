import { patchSchedule, removeSchedule } from '@/lib/server/handlers/schedules';

export const runtime = 'nodejs';

export const PATCH = patchSchedule;
export const DELETE = removeSchedule;
