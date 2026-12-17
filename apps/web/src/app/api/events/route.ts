import { listEvents } from '@/lib/server/handlers/events';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = listEvents;
