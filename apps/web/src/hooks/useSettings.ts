'use client';
import { useApiQuery } from './useApi';
import { qk } from '@/lib/query';

export type ProviderModeLabel = 'simulation' | 'live';
export interface SettingsView {
  mode: ProviderModeLabel | null;
  workspaceName: string;
  raw: Record<string, unknown> | undefined;
}

const rec = (v: unknown): Record<string, unknown> | undefined => (v && typeof v === 'object' ? (v as Record<string, unknown>) : undefined);

/** Reads GET /api/settings; tolerant of flat or nested shapes until the API contract is final. */
export function useSettings() {
  const q = useApiQuery<Record<string, unknown>>(qk.settings, '/settings', undefined, { staleTime: 30_000 });
  const d = q.data;
  const ws = rec(d?.workspace);
  const modeRaw = (d?.providerMode ?? ws?.providerMode ?? rec(d?.settings)?.providerMode) as unknown;
  const mode: ProviderModeLabel | null = modeRaw === 'live' ? 'live' : modeRaw === 'simulation' ? 'simulation' : null;
  const name = (d?.workspaceName ?? ws?.name ?? d?.name) as unknown;
  const view: SettingsView = { mode, workspaceName: typeof name === 'string' && name ? name : 'Workspace', raw: d };
  return { ...q, view };
}
