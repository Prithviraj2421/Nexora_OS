import { getWorkflowRoute, putWorkflow, deleteWorkflow } from '@/lib/server/handlers/workflows';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = getWorkflowRoute;
export const PUT = putWorkflow;
export const PATCH = putWorkflow;
export const DELETE = deleteWorkflow;
