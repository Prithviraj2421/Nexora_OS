import { listWorkflowsRoute, postWorkflow } from '@/lib/server/handlers/workflows';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = listWorkflowsRoute;
export const POST = postWorkflow;
