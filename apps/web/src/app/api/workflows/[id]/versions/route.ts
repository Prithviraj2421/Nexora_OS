import { getVersions, postVersion } from '@/lib/server/handlers/workflows';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = getVersions;
export const POST = postVersion;
