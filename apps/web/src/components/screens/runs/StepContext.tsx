'use client';
import Link from 'next/link';
import { MousePointerClick } from 'lucide-react';
import { Badge, EmptyState, MeterBar, PanelFrame, StatusPill } from '@/components/ui';
import { formatDuration, formatTokens, humanize, usd } from '@/lib/format';
import type { AgentDto, RunDetailDto, RunStepDto } from '@/lib/api-types';
import { JsonBlock } from '../ops/JsonBlock';
import { Markdown } from '../ops/Markdown';
import { RecoverStep, ResumeBudgetButton, BudgetLink } from './RunActions';

export function stepForNode(steps: RunStepDto[], nodeId: string | null): RunStepDto | null {
  if (!nodeId) return null;
  const all = steps.filter((s) => s.nodeId === nodeId).sort((a, b) => b.iteration - a.iteration || b.attempt - a.attempt);
  return all[0] ?? null;
}

const dl = 'grid grid-cols-[6.5rem_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-xs';

export function StepContext({ detail, nodeId, agents, onClear }: { detail: RunDetailDto; nodeId: string | null; agents: AgentDto[]; onClear: () => void }) {
  const step = stepForNode(detail.steps, nodeId);
  const node = nodeId ? detail.graph.nodes.find((n) => n.id === nodeId) : null;
  const run = detail.run;
  if (!nodeId || !node) {
    return (
      <PanelFrame label="Run context" className="xl:sticky xl:top-20">
        <dl className={dl}>
          <dt className="mono-label">Inputs</dt><dd>{Object.keys(run.inputs).length ? <ul className="space-y-1">{Object.entries(run.inputs).map(([k, v]) => <li key={k}><span className="font-mono text-muted">{k}</span> <span className="text-text/90">{v}</span></li>)}</ul> : <span className="text-muted">none</span>}</dd>
          <dt className="mono-label">Provider</dt><dd className="font-mono">{run.providerName}</dd>
          <dt className="mono-label">Trigger</dt><dd className="font-mono">{run.trigger}</dd>
        </dl>
        {detail.budget && <div className="mt-4 border-t border-border pt-4"><p className="mono-label mb-2">Run budget</p><MeterBar label="Run budget" limitMicro={detail.budget.limitMicro} consumedMicro={detail.budget.settledMicro} reservedMicro={detail.budget.reservedMicro} /></div>}
        {run.error && <p role="alert" className="mt-4 border border-danger/40 bg-danger/5 p-2 text-xs text-danger">{run.error}</p>}
        <p className="mt-4 flex items-start gap-2 text-xs text-muted"><MousePointerClick aria-hidden size={14} className="mt-0.5 shrink-0 text-accent" />Select a node in the graph or a row in Steps to see its agent, cost, tool calls and recovery options.</p>
      </PanelFrame>
    );
  }
  const agent = agents.find((a) => a.id === (step?.agentId ?? (node.type === 'agent_task' ? (node.data as { agentId?: string }).agentId : undefined)));
  const calls = detail.toolCalls.filter((c) => step && c.stepId === step.id);
  const apps = detail.approvals.filter((a) => step && a.stepId === step.id);
  const out = step?.output as { text?: unknown; summary?: unknown } | null;
  const dur = step?.startedAt && step.finishedAt ? new Date(step.finishedAt).getTime() - new Date(step.startedAt).getTime() : null;
  return (
    <PanelFrame label="Selected step" className="xl:sticky xl:top-20" actions={<button type="button" onClick={onClear} className="text-accent hover:underline">Clear</button>}>
      <div className="space-y-4">
        <div>
          <h3 className="font-display text-base font-semibold leading-snug">{step?.label ?? node.label ?? node.id}</h3>
          <div className="mt-2 flex flex-wrap items-center gap-2"><StatusPill domain="step" status={step?.status ?? 'pending'} size="sm" /><Badge size="sm">{humanize(node.type)}</Badge></div>
        </div>
        {agent && (
          <div className="flex items-center gap-3 border border-border bg-bg/50 p-3">
            <span aria-hidden className="size-3 shrink-0 rotate-45" style={{ background: agent.accent }} />
            <div className="min-w-0 flex-1"><p className="truncate text-sm font-medium">{agent.name}</p><p className="truncate text-xs text-muted">{agent.role} · {agent.model}</p></div>
            <Link href={`/agents?agent=${agent.id}`} className="text-xs text-accent hover:underline">Open</Link>
          </div>
        )}
        {step ? (
          <dl className={dl}>
            <dt className="mono-label">Attempt</dt><dd className="font-mono">{step.attempt}{step.iteration > 1 ? ` · iteration ${step.iteration}` : ''}</dd>
            <dt className="mono-label">Tokens</dt><dd className="font-mono">{formatTokens(step.inputTokens)} in · {formatTokens(step.outputTokens)} out</dd>
            <dt className="mono-label">Cost</dt><dd className="font-mono">{usd(step.costMicro)}{detail.simulated ? ' simulated' : ''}</dd>
            <dt className="mono-label">Duration</dt><dd className="font-mono">{dur != null ? formatDuration(dur) : step.status === 'running' ? 'in progress' : '—'}</dd>
            {step.nextAttemptAt && <><dt className="mono-label">Next attempt</dt><dd className="font-mono">{new Date(step.nextAttemptAt).toLocaleTimeString('en-GB')}</dd></>}
          </dl>
        ) : <p className="text-xs text-muted">This node has not started. No step record exists yet.</p>}
        {step?.error && <p role="alert" className="border border-danger/40 bg-danger/5 p-2 text-xs text-danger">{step.error}</p>}
        {step?.status === 'failed' && run.status !== 'cancelled' && <div><p className="mono-label mb-2">Recover</p><RecoverStep runId={run.id} step={step} agents={agents} /></div>}
        {step?.status === 'budget_blocked' && <div className="space-y-2 text-xs text-muted"><p>This step is waiting on budget. Raise the limit first, then resume.</p><div className="flex flex-wrap items-center gap-3"><ResumeBudgetButton runId={run.id} /><BudgetLink /></div></div>}
        {apps.map((a) => <p key={a.id} className="border border-warn/40 bg-warn/5 p-2 text-xs"><StatusPill domain="approval" status={a.status} size="sm" /> <Link href={`/approvals/${a.id}`} className="ml-1 text-accent hover:underline">{a.title}</Link></p>)}
        {typeof out?.text === 'string' && out.text && <div><p className="mono-label mb-2">Output</p><div className="max-h-72 overflow-y-auto border border-border bg-bg/50 p-3"><Markdown source={out.text} /></div></div>}
        {step && out && typeof out.text !== 'string' && <div><p className="mono-label mb-2">Output</p><JsonBlock value={step.output} /></div>}
        {calls.length > 0 && (
          <div>
            <p className="mono-label mb-2">Tool calls · {calls.length}</p>
            <ul className="divide-y divide-border/60 border border-border">
              {calls.map((c) => <li key={c.id} className="flex items-center justify-between gap-2 px-2 py-1.5 text-xs"><span className="min-w-0 truncate font-mono">{c.toolName}</span><span className="shrink-0 font-mono text-muted">{c.status}{c.decision ? ` · ${c.decision}` : ''}</span></li>)}
            </ul>
          </div>
        )}
        {step?.routingDecision != null && <details className="text-xs"><summary className="mono-label cursor-pointer py-1 hover:text-text">Routing decision</summary><JsonBlock value={step.routingDecision} className="mt-2" /></details>}
      </div>
      {!step && <EmptyState compact title="Not started" description="Nothing has executed on this node yet." className="mt-4" />}
    </PanelFrame>
  );
}
