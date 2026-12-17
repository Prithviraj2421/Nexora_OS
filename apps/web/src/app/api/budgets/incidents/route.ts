import { listIncidents } from '@/lib/server/handlers/budgets';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = listIncidents;
