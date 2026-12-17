import { listMemory, postMemory } from '@/lib/server/handlers/memory';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = listMemory;
export const POST = postMemory;
