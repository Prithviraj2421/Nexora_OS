import { getMemoryGraph } from '@/lib/server/handlers/memory';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = getMemoryGraph;
