'use client';
import { useState } from 'react';
import { useOverview, isActiveRunStatus } from '../ops/hooks';

const ORDER: Record<string, number> = { running: 0, created: 1, paused_approval: 2, paused_budget: 3 };

/** The run Mission Control follows: the user's pick, else running > paused for approval > paused for budget. null = calm. */
export function useFocusRun() {
  const ov = useOverview();
  const [picked, setPicked] = useState<string | null>(null);
  const active = (ov.data?.activeRuns ?? []).filter((r) => isActiveRunStatus(r.status)).sort((a, b) => (ORDER[a.status] ?? 9) - (ORDER[b.status] ?? 9) || b.createdAt.localeCompare(a.createdAt));
  const focus = active.find((r) => r.id === picked) ?? active[0] ?? null;
  return { overview: ov, active, focus, setPicked };
}
export type FocusRunCtx = ReturnType<typeof useFocusRun>;
