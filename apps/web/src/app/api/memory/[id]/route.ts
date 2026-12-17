import { getMemoryEntry, patchMemory, deleteMemoryEntry } from '@/lib/server/handlers/memory';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = getMemoryEntry;
export const PATCH = patchMemory;
export const DELETE = deleteMemoryEntry;
