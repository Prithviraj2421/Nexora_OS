import { listTasks, postTask } from '@/lib/server/handlers/tasks';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = listTasks;
export const POST = postTask;
