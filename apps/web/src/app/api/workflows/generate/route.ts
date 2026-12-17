import { generateWorkflow } from '@/lib/server/handlers/workflows';

export const runtime = 'nodejs';

export const POST = generateWorkflow;
