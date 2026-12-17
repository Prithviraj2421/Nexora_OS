'use client';
import { useMemo, useState } from 'react';
import dynamic from 'next/dynamic';
import { Network } from 'lucide-react';
import type { ReplayState, WorkflowGraph } from '@nexora/contracts';
import type { WorkflowStudioProps } from '@/components/studio/types';
import { Button, Skeleton } from '@/components/ui';
import { toStudioAgents, toStudioTools, useAgents, useMedia, useTools } from '../ops/hooks';

const WorkflowStudio = dynamic<WorkflowStudioProps>(() => import('@/components/studio/WorkflowStudio').then((m) => m.WorkflowStudio), { ssr: false, loading: () => <Skeleton className="h-[620px] w-full" /> });

/** Read-only workflow graph of the run snapshot with the live execution overlay. Mobile gets the step list instead (toggle to force the graph). */
export function RunGraph({ graph, replay, selectedNodeId, onSelectNode }: { graph: WorkflowGraph; replay: ReplayState; selectedNodeId: string | null; onSelectNode: (id: string | null) => void }) {
  const wide = useMedia('(min-width: 768px)');
  const [force, setForce] = useState(false);
  const agents = useAgents();
  const tools = useTools();
  const sa = useMemo(() => toStudioAgents(agents.data?.items ?? []), [agents.data]);
  const st = useMemo(() => toStudioTools(tools.data?.items ?? []), [tools.data]);
  if (wide === null) return <Skeleton className="h-[620px] w-full" />;
  if (!wide && !force) {
    return (
      <div className="flex flex-col items-start gap-3 border border-dashed border-border-strong/70 p-5">
        <Network aria-hidden size={18} className="text-accent" />
        <p className="max-w-sm text-sm text-muted">The graph canvas is built for wider screens. The steps list below carries the same information: status, agent, cost and handoffs.</p>
        <Button size="sm" variant="secondary" onClick={() => setForce(true)}>Show graph anyway</Button>
      </div>
    );
  }
  // Linear workflows are a single row: size the canvas to the graph's vertical extent instead of leaving a dead band.
  const ys = graph.nodes.map((n) => n.position.y);
  const extent = ys.length ? Math.max(...ys) - Math.min(...ys) : 0;
  const heightCls = extent < 120 ? 'h-[400px]' : extent < 320 ? 'h-[480px]' : 'h-[560px]';
  return <WorkflowStudio className={`${heightCls} !min-h-0`} graph={graph} agents={sa} tools={st} replay={replay} readOnly selectedNodeId={selectedNodeId} onSelectNode={onSelectNode} />;
}
