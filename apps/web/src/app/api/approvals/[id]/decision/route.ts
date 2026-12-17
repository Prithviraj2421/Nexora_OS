import { decideApprovalRoute } from '@/lib/server/handlers/approvals';

export const runtime = 'nodejs';

export const POST = decideApprovalRoute;
