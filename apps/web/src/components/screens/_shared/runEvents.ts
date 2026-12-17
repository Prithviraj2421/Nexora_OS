'use client';
import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import type { ExecutionEvent } from '@nexora/contracts';
import { apiGet, type ApiError } from '@/lib/api';
import type { RunEventsPage } from '@/lib/api-types';

/** Page a run's stored events to completion (per-run seq order), resuming after `prior`. Read-only GETs. */
export async function fetchAllRunEvents(runId: string, prior: ExecutionEvent[] = [], signal?: AbortSignal): Promise<ExecutionEvent[]> {
  let after = prior.length ? prior[prior.length - 1]!.seq : 0;
  const out = [...prior];
  for (let guard = 0; guard < 400; guard++) {
    const page = await apiGet<RunEventsPage>(`/runs/${runId}/events`, { afterSeq: after, limit: 1000 }, signal);
    out.push(...page.items);
    if (!page.hasMore || page.nextCursor == null) break;
    after = Number(page.nextCursor);
  }
  return out.length === prior.length ? prior : out;
}

/** All stored events of a run. `poll` re-fetches incrementally (only new events) while a run is live. */
export function useRunEvents(runId: string | null, poll: boolean) {
  const cache = React.useRef<{ id: string; ev: ExecutionEvent[] } | null>(null);
  return useQuery<ExecutionEvent[], ApiError>({
    queryKey: ['run-events', runId],
    enabled: !!runId,
    structuralSharing: false,
    staleTime: 0,
    refetchInterval: poll ? 1500 : false,
    queryFn: async ({ signal }) => {
      const prior = cache.current?.id === runId ? cache.current.ev : [];
      const ev = await fetchAllRunEvents(runId!, prior, signal);
      cache.current = { id: runId!, ev };
      return ev;
    },
  });
}

export const ACTIVE_RUN = new Set(['created', 'running', 'paused_approval', 'paused_budget']);
