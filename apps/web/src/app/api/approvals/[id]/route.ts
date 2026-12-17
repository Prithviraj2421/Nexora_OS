import { getApproval } from '@/lib/server/handlers/approvals';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = getApproval;
