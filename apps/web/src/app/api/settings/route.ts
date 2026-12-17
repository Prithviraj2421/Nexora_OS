import { getSettings, patchSettings } from '@/lib/server/handlers/settings';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = getSettings;
export const PATCH = patchSettings;
