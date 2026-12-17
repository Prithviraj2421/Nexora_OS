import { getTask, patchTask } from '@/lib/server/handlers/tasks';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = getTask;
export const PATCH = patchTask;
