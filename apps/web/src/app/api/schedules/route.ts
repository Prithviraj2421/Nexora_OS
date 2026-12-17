import { listSchedulesRoute, postSchedule } from '@/lib/server/handlers/schedules';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = listSchedulesRoute;
export const POST = postSchedule;
