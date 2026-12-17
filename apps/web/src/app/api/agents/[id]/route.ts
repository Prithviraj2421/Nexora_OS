import { getAgent, patchAgent } from '@/lib/server/handlers/agents';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = getAgent;
export const PATCH = patchAgent;
