import { listNotifications } from '@/lib/server/handlers/notifications';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = listNotifications;
