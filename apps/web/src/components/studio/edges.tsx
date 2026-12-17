'use client';

import { memo } from 'react';
import { BaseEdge, EdgeLabelRenderer, getBezierPath, type EdgeProps } from '@xyflow/react';
import { EDGE_EXEC_COLOR, edgeExecState } from './exec';
import { useStudioCtx } from './studioContext';

/** Edge that lights up from real execution state (handoff in flight / target running / waiting / blocked), never from timers. */
function FlowEdgeView({ id, source, target, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, sourceHandleId, selected, markerEnd }: EdgeProps) {
  const { replay, reducedMotion } = useStudioCtx();
  const [path, lx, ly] = getBezierPath({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, curvature: 0.3 });
  const state = edgeExecState(replay, source, target);
  const color = selected ? '#e8eef5' : EDGE_EXEC_COLOR[state];
  const live = state === 'active';
  const label = sourceHandleId === 'true' ? 'TRUE' : sourceHandleId === 'false' ? 'FALSE' : null;
  return (
    <>
      <BaseEdge id={id} path={path} markerEnd={markerEnd} interactionWidth={18}
        style={{ stroke: color, strokeWidth: live || state === 'traversed' || selected ? 2 : 1.4, strokeDasharray: state === 'skipped' ? '4 5' : undefined, opacity: state === 'skipped' ? 0.6 : 1 }} />
      {live && <path d={path} fill="none" stroke="#5EEAD4" strokeWidth={2.4} strokeDasharray="6 14" className="nx-edge-flow" opacity={0.9} pointerEvents="none" />}
      {live && !reducedMotion && <circle r={3.5} fill="#9CF3E6"><animateMotion dur="1.8s" repeatCount="indefinite" path={path} /></circle>}
      {label && (
        <EdgeLabelRenderer>
          <div className="nx-edge-label" style={{ left: lx, top: ly, color: label === 'TRUE' ? '#4ADE80' : '#F87171' }}>{label}</div>
        </EdgeLabelRenderer>
      )}
    </>
  );
}

export const FlowEdge = memo(FlowEdgeView);
export const edgeTypes = { flow: FlowEdge };
