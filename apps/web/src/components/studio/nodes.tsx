'use client';

import { memo, type ReactNode } from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import { formatUsd, type Condition, type NodeType } from '@nexora/contracts';
import { NODE_META, STEP_STATUS_COLOR, STEP_STATUS_LABEL, nodeDisplayName } from './nodeMeta';
import { useStudioCtx } from './studioContext';
import type { NodeDataOf, StudioNode } from './types';

export function Glyph({ type, size = 16, color }: { type: NodeType; size?: number; color?: string }) {
  return (
    <svg className="nx-glyph" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color ?? 'currentColor'} strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false" style={color ? { color } : undefined}>
      <path d={NODE_META[type].glyph} />
    </svg>
  );
}

function AgentChip({ agentId, fallback }: { agentId: string | null | undefined; fallback?: string }) {
  const { agents } = useStudioCtx();
  const a = agentId ? agents.get(agentId) : undefined;
  if (!a) return <span className="nx-chip" style={{ borderStyle: 'dashed' }}><span className="nx-chip-dot" style={{ background: '#566376' }} /><span>{fallback ?? (agentId ? 'unknown agent' : 'no agent')}</span></span>;
  return <span className="nx-chip" title={`${a.name}${a.role ? ` · ${a.role}` : ''}${a.status !== 'active' ? ` (${a.status})` : ''}`}><span className="nx-chip-dot" style={{ background: a.accent }} /><span>{a.name}{a.status !== 'active' ? ` · ${a.status}` : ''}</span></span>;
}

export function describeCondition(c: Condition): string {
  const left = `${c.source === 'variable' ? 'input.' : ''}${c.ref}${c.path ? `.${c.path}` : ''}`;
  const op = { eq: '==', neq: '!=', contains: 'contains', gt: '>', lt: '<', exists: 'exists' }[c.op];
  return c.op === 'exists' ? `${left} exists` : `${left} ${op} ${c.value === undefined ? '…' : JSON.stringify(c.value)}`;
}

function NodeView({ id, type, data, selected }: NodeProps<StudioNode>) {
  const { replay, issuesByNode, reducedMotion } = useStudioCtx();
  const meta = NODE_META[type];
  const stepId = replay?.nodeToStep[id]; const step = stepId ? replay?.steps[stepId] : undefined;
  const issues = issuesByNode.get(id) ?? [];
  const errors = issues.filter((i) => i.severity === 'error').length;
  const statusColor = step ? STEP_STATUS_COLOR[step.status] : undefined;
  const cfg = data.config;
  const title = nodeDisplayName({ id, type, label: data.label, data: cfg as { title?: unknown } });

  let body: ReactNode = null;
  switch (type) {
    case 'start': { const c = cfg as NodeDataOf<'start'>; body = <span className="nx-sub">{c.inputVariables.length ? c.inputVariables.map((v) => v.name).join(', ') : 'no input variables'}</span>; break; }
    case 'agent_task': {
      const c = cfg as NodeDataOf<'agent_task'>;
      body = (<>
        <span className="nx-row">
          {c.routing === 'manual' ? <AgentChip agentId={c.agentId} fallback="unassigned" /> : <span className="nx-chip" style={{ color: '#60A5FA' }}>auto-route</span>}
          {c.routing === 'auto' && c.requiredCapabilities.slice(0, 2).map((t) => <span key={t} className="nx-chip">{t}</span>)}
          {c.routing === 'auto' && c.requiredCapabilities.length > 2 && <span className="nx-chip">+{c.requiredCapabilities.length - 2}</span>}
        </span>
        {c.instructions && <span className="nx-sub" style={{ display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>{c.instructions}</span>}
      </>);
      break;
    }
    case 'parallel': { const c = cfg as NodeDataOf<'parallel'>; body = <span className="nx-sub">fan-out · max {c.maxConcurrency} concurrent</span>; break; }
    case 'conditional': body = <span className="nx-sub" style={{ fontFamily: 'var(--font-mono)' }}>{describeCondition((cfg as NodeDataOf<'conditional'>).condition)}</span>; break;
    case 'tool_action': { const c = cfg as NodeDataOf<'tool_action'>; body = <span className="nx-row"><span className="nx-chip" style={{ color: '#A78BFA' }}>{c.toolName || 'no tool'}</span><AgentChip agentId={c.agentId} /></span>; break; }
    case 'memory_action': { const c = cfg as NodeDataOf<'memory_action'>; body = (<><span className="nx-row"><span className="nx-chip" style={{ color: '#F0ABFC' }}>{c.operation}</span><AgentChip agentId={c.agentId} /></span>{(c.title || c.query) && <span className="nx-sub">{c.title ?? c.query}</span>}</>); break; }
    case 'approval': { const c = cfg as NodeDataOf<'approval'>; body = (<><span className="nx-row"><span className="nx-chip" style={{ color: c.riskLevel === 'high' || c.riskLevel === 'critical' ? '#F87171' : '#FBBF24' }}>{c.riskLevel} risk</span><span className="nx-chip">{c.proposedTool || 'no tool'}</span></span><span className="nx-sub">Runs only if a human approves</span></>); break; }
    case 'end': body = <span className="nx-sub">terminates workflow</span>; break;
  }

  return (
    <div className="nx-node" style={{ ['--nx-c' as string]: meta.color, ['--nx-s' as string]: statusColor ?? '#566376' }}
      data-selected={selected ? 'true' : 'false'} data-status={step?.status ?? 'none'} data-type={type}
      aria-label={`${meta.title}: ${title}${step ? `, ${STEP_STATUS_LABEL[step.status]}` : ''}${errors ? `, ${errors} errors` : ''}`}>
      {type !== 'start' && <Handle type="target" position={Position.Left} className="nx-handle" />}
      <div className="nx-node-head">
        <Glyph type={type} />
        <span className="nx-mono">{meta.mono}</span>
        {step && (
          <span className="nx-ring" data-pulse={step.status === 'running' && !reducedMotion ? 'true' : 'false'} title={STEP_STATUS_LABEL[step.status]} role="img" aria-label={STEP_STATUS_LABEL[step.status]} />
        )}
      </div>
      <div className="nx-node-body">
        <span className="nx-title">{title}</span>
        {body}
        {step && (
          <span className="nx-row">
            <span className="nx-chip" style={{ color: statusColor }}>{STEP_STATUS_LABEL[step.status]}</span>
            {step.costMicro > 0 && <span className="nx-chip" title={replay?.simulated ? 'Simulated cost' : 'Recorded cost'}>{formatUsd(step.costMicro)}</span>}
            {step.attempt > 1 && <span className="nx-chip">attempt {step.attempt}</span>}
          </span>
        )}
      </div>
      {type === 'conditional' && (<>
        <Handle type="source" position={Position.Right} id="true" className="nx-handle nx-handle-true" style={{ top: '38%' }} />
        <Handle type="source" position={Position.Right} id="false" className="nx-handle nx-handle-false" style={{ top: '72%' }} />
        <span className="nx-branch" style={{ top: '38%', transform: 'translateY(-50%)', color: '#4ADE80' }}>TRUE</span>
        <span className="nx-branch" style={{ top: '72%', transform: 'translateY(-50%)', color: '#F87171' }}>FALSE</span>
      </>)}
      {type !== 'end' && type !== 'conditional' && <Handle type="source" position={Position.Right} className="nx-handle" />}
      {issues.length > 0 && <span className="nx-issue" style={{ background: errors ? '#F87171' : '#FBBF24' }} title={issues.map((i) => i.message).join('\n')} aria-hidden="true">{issues.length}</span>}
    </div>
  );
}

export const StudioNodeView = memo(NodeView);
export const nodeTypes = Object.fromEntries((Object.keys(NODE_META) as NodeType[]).map((t) => [t, StudioNodeView])) as Record<NodeType, typeof StudioNodeView>;
