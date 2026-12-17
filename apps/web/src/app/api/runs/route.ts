import { listRuns, postRun } from '@/lib/server/handlers/runs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = listRuns;
export const POST = postRun;
