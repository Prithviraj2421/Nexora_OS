'use client';
import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { reduceEvents, type ExecutionEvent, type ReplayState } from '@nexora/contracts';
import { apiGet, type ApiError } from '@/lib/api';
import { useApiQuery } from '@/hooks/useApi';
import { qk } from '@/lib/query';
import { useLiveStore } from '@/stores/live';
import type { AgentDto, OverviewResponse, RunEventsPage, ToolDto, WorkflowDto, Page } from '@/lib/api-types';
import type { ConstellationAgent } from '@/components/constellation/types';
import type { StudioAgent, StudioTool } from '@/components/studio/types';

/** Ticking clock (default 1s) for countdowns and "waiting" timers. */
export function useNow(intervalMs = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), intervalMs); return () => clearInterval(t); }, [intervalMs]);
  return now;
}

/** SSR-safe media query (null until mounted). */
export function useMedia(query: string): boolean | null {
  const [v, setV] = useState<boolean | null>(null);
  useEffect(() => {
    const m = window.matchMedia(query); const on = () => setV(m.matches); on();
    m.addEventListener('change', on); return () => m.removeEventListener('change', on);
  }, [query]);
  return v;
}

export const useOverview = () => useApiQuery<OverviewResponse>(qk.overview, '/overview', undefined, { refetchInterval: 20_000 });
export const useAgents = () => useApiQuery<Page<AgentDto>>(qk.agents, '/agents', { limit: 100 });
export const useWorkflows = () => useApiQuery<Page<WorkflowDto>>(qk.workflows, '/workflows');
export const useTools = () => useApiQuery<Page<ToolDto>>(['tools'], '/tools', undefined, { staleTime: 5 * 60_000 });

const FALLBACK_ACCENTS = ['#5EEAD4', '#60A5FA', '#FBBF24', '#A78BFA', '#F472B6', '#4ADE80'];

export function toConstellationAgents(agents: AgentDto[]): ConstellationAgent[] {
  return agents.filter((a) => a.status !== 'archived').map((a, i) => ({
    id: a.id, name: a.name, role: a.role, status: a.status, accent: a.accent || FALLBACK_ACCENTS[i % FALLBACK_ACCENTS.length]!, shape: a.shape || 'octahedron',
    costMicro: a.metrics?.stepCostMicro ?? 0, budgetLimitMicro: a.budget?.limitMicro ?? a.budgetLimitMicro ?? 0,
    budgetUsedMicro: a.budget ? a.budget.settledMicro + a.budget.reservedMicro : 0,
    capabilityTags: a.capabilityTags ?? [], allowedTools: a.allowedTools ?? [],
  }));
}
export const toStudioAgents = (agents: AgentDto[]): StudioAgent[] => agents.map((a, i) => ({
  id: a.id, name: a.name, role: a.role, accent: a.accent || FALLBACK_ACCENTS[i % FALLBACK_ACCENTS.length]!, status: a.status, capabilityTags: a.capabilityTags ?? [], allowedTools: a.allowedTools,
}));
export const toStudioTools = (tools: ToolDto[]): StudioTool[] => tools.map((t) => ({ name: t.name, description: t.description, risk: t.risk, requiresApproval: t.requiresApprovalByDefault }));

/** Full persisted event history of one run (per-run seq order). Live events are merged on top by useRunReplay. */
export function useRunEvents(runId: string | null | undefined) {
  return useQuery<ExecutionEvent[], ApiError>({
    queryKey: ['run-events', runId],
    enabled: !!runId,
    staleTime: 15_000,
    queryFn: async ({ signal }) => {
      const all: ExecutionEvent[] = [];
      let after = 0;
      for (let i = 0; i < 10; i++) {
        const page = await apiGet<RunEventsPage>(`/runs/${runId}/events`, { afterSeq: after, limit: 1000 }, signal);
        all.push(...page.items);
        if (!page.hasMore || page.items.length === 0) break;
        after = page.items[page.items.length - 1]!.seq;
      }
      return all;
    },
  });
}

/** Stored history + live SSE events for one run, de-duplicated by per-run seq and folded into a ReplayState. */
export function useRunTimeline(runId: string | null | undefined): { events: ExecutionEvent[]; replay: ReplayState; loading: boolean; error: ApiError | null } {
  const stored = useRunEvents(runId);
  const live = useLiveStore((s) => s.events);
  const events = useMemo(() => {
    if (!runId) return [];
    const bySeq = new Map<number, ExecutionEvent>();
    for (const e of stored.data ?? []) bySeq.set(e.seq, e);
    for (const e of live) if (e.runId === runId) bySeq.set(e.seq, e);
    return [...bySeq.values()].sort((a, b) => a.seq - b.seq);
  }, [runId, stored.data, live]);
  const replay = useMemo(() => reduceEvents(events), [events]);
  return { events, replay, loading: stored.isPending && !!runId, error: stored.error };
}

export const isActiveRunStatus = (s: string) => s === 'running' || s === 'created' || s === 'paused_approval' || s === 'paused_budget';

export function errMessage(e: unknown): string {
  return e && typeof e === 'object' && 'message' in e ? String((e as { message: unknown }).message) : 'Unexpected error';
}

/** Machine reason codes (snake_case) become a readable sentence; free-text messages pass through untouched. */
export function humanizeReason(s: string | null | undefined): string {
  if (!s) return '';
  const known: Record<string, string> = {
    approval_changes_requested: 'A reviewer requested changes, so the action did not run',
    approval_rejected: 'A reviewer rejected the action, so it never ran',
    approval_expired: 'The approval expired before anyone decided',
  };
  if (known[s]) return known[s];
  return /^[a-z0-9]+(_[a-z0-9]+)+$/.test(s) ? s.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()) : s;
}
