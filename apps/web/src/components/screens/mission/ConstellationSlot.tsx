'use client';
import { useMemo } from 'react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/navigation';
import type { ConstellationProps } from '@/components/constellation/types';
import { ErrorState, Skeleton } from '@/components/ui';
import { useLiveStore } from '@/stores/live';
import { toConstellationAgents, useAgents, useRunTimeline } from '../ops/hooks';

/** Client-only, lazy: the 3D scene must never run on the server. */
const ConstellationPanel = dynamic<ConstellationProps>(
  () => import('@/components/constellation/ConstellationPanel').then((m) => m.ConstellationPanel),
  { ssr: false, loading: () => <Skeleton className="h-full min-h-[420px] w-full" /> },
);

/** The dominant Mission Control element. Agents from /api/agents; scene state folded from the focus run's stored events + the live SSE stream. Calm when nothing runs. */
export function ConstellationSlot({ focusRunId }: { focusRunId: string | null }) {
  const router = useRouter();
  const q = useAgents();
  const selectedAgentId = useLiveStore((s) => s.selectedAgentId);
  const selectAgent = useLiveStore((s) => s.selectAgent);
  const agents = useMemo(() => toConstellationAgents(q.data?.items ?? []), [q.data]);
  const { replay } = useRunTimeline(focusRunId);

  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} retrying={q.isFetching} title="Constellation unavailable" className="h-full" />;
  return (
    <div className="relative h-[480px] sm:h-[560px] xl:h-[min(720px,calc(100dvh-14rem))] xl:min-h-[540px]">
      {q.isPending
        ? <Skeleton className="h-full w-full" />
        : <ConstellationPanel agents={agents} replay={replay} selectedAgentId={selectedAgentId} onSelectAgent={selectAgent} onOpenAgent={(id) => router.push(`/agents?agent=${id}`)} mode="live" className="h-full !min-h-0 !rounded-none !border-0" />}
    </div>
  );
}
