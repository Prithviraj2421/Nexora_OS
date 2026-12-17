import { listAgents, postAgent } from '@/lib/server/handlers/agents';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = listAgents;
export const POST = postAgent;
