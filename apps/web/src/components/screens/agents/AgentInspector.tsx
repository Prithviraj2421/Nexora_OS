'use client';
import * as React from 'react';
import Link from 'next/link';
import { useQueryClient } from '@tanstack/react-query';
import { Archive, Copy, Pencil, Power, PowerOff, ExternalLink } from 'lucide-react';
import { Badge, Button, ConfirmDialog, EmptyState, MeterBar, StatusPill, useToast } from '@/components/ui';
import { api, isApiError } from '@/lib/api';
import { useApiQuery } from '@/hooks/useApi';
import { qk } from '@/lib/query';
import { formatCompact, formatDuration, formatNumber, humanize, relativeTime, usd } from '@/lib/format';
import type { AgentDto, TaskDto, ToolDto } from '@/lib/api-types';
import { AgentGlyph, Readout, runHref } from '../kit';

const ACTIVE_TASK_STATES = 'queued,running,waiting_dependency,awaiting_approval,budget_blocked';

export function AgentInspector({ agent, onEdit, onChanged, onCloned }: { agent: AgentDto; onEdit: () => void; onChanged: (a: AgentDto) => void; onCloned: (a: AgentDto) => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [confirmArchive, setConfirmArchive] = React.useState(false);
  const [busy, setBusy] = React.useState<string | null>(null);
  const tools = useApiQuery<{ items: ToolDto[] }>(['tools'], '/tools', undefined, { staleTime: 5 * 60_000 });
  const tasks = useApiQuery<{ items: TaskDto[]; total?: number }>(qk.tasks, '/tasks', { agent: agent.id, status: ACTIVE_TASK_STATES, limit: 8 });
  const m = agent.metrics;
  const toolMeta = new Map((tools.data?.items ?? []).map((t) => [t.name, t]));

  const act = async (action: 'activate' | 'disable' | 'archive' | 'clone') => {
    setBusy(action);
    try {
      const r = await api<AgentDto>(`/agents/${agent.id}/${action}`, { method: 'POST', body: {} });
      void qc.invalidateQueries({ queryKey: qk.agents }); void qc.invalidateQueries({ queryKey: qk.overview });
      toast({ tone: 'ok', title: action === 'clone' ? `Cloned as ${r.name}` : `${agent.name} ${action === 'activate' ? 'activated' : action === 'disable' ? 'disabled' : 'archived'}` });
      if (action === 'clone') onCloned(r); else onChanged(r);
    } catch (e) {
      toast({ tone: 'danger', title: `Could not ${action} ${agent.name}`, description: isApiError(e) ? e.message : 'Unexpected error' });
    } finally { setBusy(null); }
  };

  const b = agent.budget;
  const used = b ? b.settledMicro + b.reservedMicro : 0;
  return (
    <div className="space-y-7 p-5">
      <div className="flex items-start gap-4">
        <div className="relative grid size-20 shrink-0 place-items-center border border-border-strong bg-bg/60">
          <span aria-hidden className="absolute -left-px -top-px size-2 border-l border-t" style={{ borderColor: agent.accent }} />
          <span aria-hidden className="absolute -bottom-px -right-px size-2 border-b border-r" style={{ borderColor: agent.accent }} />
          <AgentGlyph shape={agent.shape} accent={agent.accent} size={52} />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2"><StatusPill domain="agent" status={agent.status} size="sm" />{agent.isManager && <Badge size="sm" tone="info">Manager</Badge>}</div>
          <h2 className="mt-2 font-display text-3xl font-semibold leading-none tracking-tight">{agent.name}</h2>
          <p className="mt-1.5 text-sm text-muted">{agent.role}</p>
          <p className="mt-2 font-mono text-[11px] text-muted"><span style={{ color: agent.accent }}>{agent.shape}</span> · {agent.provider}/{agent.model}</p>
        </div>
      </div>

      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="secondary" onClick={onEdit} disabled={agent.status === 'archived'}><Pencil aria-hidden size={13} />Edit</Button>
        <Button size="sm" variant="secondary" loading={busy === 'clone'} onClick={() => void act('clone')}><Copy aria-hidden size={13} />Clone</Button>
        {agent.status === 'active' ? <Button size="sm" variant="secondary" loading={busy === 'disable'} onClick={() => void act('disable')}><PowerOff aria-hidden size={13} />Disable</Button>
          : <Button size="sm" variant="outline" loading={busy === 'activate'} onClick={() => void act('activate')} disabled={agent.status === 'archived'} title={agent.status === 'archived' ? 'Archived agents re-enter as disabled; clone instead' : undefined}><Power aria-hidden size={13} />Activate</Button>}
        {agent.status !== 'archived' && <Button size="sm" variant="danger" onClick={() => setConfirmArchive(true)}><Archive aria-hidden size={13} />Archive</Button>}
        {agent.status === 'archived' && <Button size="sm" variant="secondary" loading={busy === 'disable'} onClick={() => void act('disable')}>Restore as disabled</Button>}
      </div>

      {agent.description && <p className="max-w-prose text-sm leading-relaxed text-text/85">{agent.description}</p>}

      <section aria-labelledby="ins-perf">
        <h3 id="ins-perf" className="mono-label mb-3 flex items-center justify-between"><span>Performance</span><span className="normal-case tracking-normal text-[11px]">{m.hasData ? 'from stored steps and events' : 'no data'}</span></h3>
        {!m.hasData ? (
          <p className="border border-dashed border-border-strong/70 px-3 py-4 text-sm text-muted">This agent has not completed any steps, so there is nothing to measure yet. Numbers appear after its first run; none are estimated.</p>
        ) : (
          <dl className="grid grid-cols-2 gap-x-6 gap-y-5 border-y border-border py-4 sm:grid-cols-4">
            <Readout label="Success" value={m.successRate == null ? 'no data' : `${Math.round(m.successRate * 100)}%`} sub={`${m.completedSteps} done · ${m.failedSteps} failed`} />
            <Readout label="Avg step" value={formatDuration(m.avgDurationMs)} sub={m.avgDurationMs == null ? 'no timed steps' : 'completed steps'} />
            <Readout label="Tokens" value={formatCompact(m.inputTokens + m.outputTokens)} sub={`${formatNumber(m.inputTokens)} in · ${formatNumber(m.outputTokens)} out`} />
            <Readout label="Step cost" value={usd(m.stepCostMicro)} sub="recorded on steps" />
          </dl>
        )}
      </section>

      <section aria-labelledby="ins-budget">
        <h3 id="ins-budget" className="mono-label mb-3">Budget</h3>
        {b ? <MeterBar label={`${agent.name} budget`} limitMicro={b.limitMicro} consumedMicro={b.settledMicro} reservedMicro={b.reservedMicro} />
          : <p className="text-sm text-muted">No budget row for this agent. Ceiling on file: {usd(agent.budgetLimitMicro)}.</p>}
        {b && <p className="mt-2 text-[11px] text-muted">Committed {usd(used)} of {usd(b.limitMicro)}. Simulated spend is not billed.</p>}
      </section>

      <section aria-labelledby="ins-caps">
        <h3 id="ins-caps" className="mono-label mb-3">Capabilities</h3>
        {agent.capabilityTags.length ? <ul className="flex flex-wrap gap-1.5">{agent.capabilityTags.map((t) => <li key={t} className="border border-border-strong bg-elevated/60 px-2 py-1 font-mono text-[11px] text-text">{t}</li>)}</ul> : <p className="text-sm text-muted">No capability tags. Routing cannot match tasks to this agent by capability.</p>}
      </section>

      <section aria-labelledby="ins-tools">
        <h3 id="ins-tools" className="mono-label mb-3">Tool permissions <span className="ml-1 normal-case tracking-normal">({agent.allowedTools.length})</span></h3>
        {agent.allowedTools.length === 0 ? <p className="text-sm text-muted">No tools allowed. This agent can only produce text.</p> : (
          <ul className="divide-y divide-border border border-border">
            {agent.allowedTools.map((t) => {
              const meta = toolMeta.get(t);
              return (
                <li key={t} className="flex items-center justify-between gap-3 px-3 py-2">
                  <div className="min-w-0"><p className="font-mono text-xs text-text">{t}</p>{meta && <p className="truncate text-[11px] text-muted">{humanize(meta.sideEffect)}{meta.requiresApprovalByDefault ? ' · needs approval' : ''}</p>}</div>
                  {meta ? <StatusPill domain="risk" status={meta.risk} size="sm" /> : <Badge size="sm">unknown</Badge>}
                </li>
              );
            })}
          </ul>
        )}
        <p className="mt-2 text-[11px] text-muted">Limits: {agent.maxConcurrency} concurrent · {agent.maxIterations} iterations · {formatNumber(agent.maxOutputTokens)} max output tokens.</p>
      </section>

      <section aria-labelledby="ins-load">
        <h3 id="ins-load" className="mono-label mb-3 flex items-center justify-between"><span>Workload</span><span className="normal-case tracking-normal text-[11px]">{m.workload.activeSteps} active steps · {m.workload.queuedTasks} queued tasks</span></h3>
        {tasks.isPending ? <div className="skeleton-sweep h-12 bg-elevated/70" /> : tasks.isError ? <p role="alert" className="text-sm text-danger">{tasks.error.message}</p>
          : tasks.data.items.length === 0 ? <p className="text-sm text-muted">Nothing assigned right now.</p> : (
          <ul className="divide-y divide-border border border-border">
            {tasks.data.items.map((t) => (
              <li key={t.id} className="flex items-center justify-between gap-3 px-3 py-2"><Link href={`/tasks?task=${t.id}`} className="min-w-0 truncate text-sm text-text hover:text-accent">{t.title}</Link><StatusPill domain="task" status={t.status} size="sm" /></li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="ins-act">
        <h3 id="ins-act" className="mono-label mb-3">Recent activity</h3>
        {m.recentActivity.length === 0 ? <EmptyState compact title="No events yet" description="Events appear here once the agent takes part in a run." /> : (
          <ol className="relative space-y-3 border-l border-border pl-4">
            {m.recentActivity.slice(0, 10).map((ev) => {
              const summary = typeof ev.payload?.summary === 'string' ? ev.payload.summary : typeof ev.payload?.message === 'string' ? ev.payload.message : null;
              return (
                <li key={ev.eventId} className="relative">
                  <span aria-hidden className="absolute -left-[1.3rem] top-1.5 size-1.5" style={{ background: agent.accent }} />
                  <div className="flex flex-wrap items-baseline gap-x-3"><span className="font-mono text-xs text-text">{humanize(ev.type.toLowerCase())}</span><time dateTime={ev.ts} className="font-mono text-[11px] text-muted">{relativeTime(ev.ts)}</time>
                    {ev.runId && <Link href={runHref(ev.runId)} className="inline-flex items-center gap-1 font-mono text-[11px] text-accent-2 hover:underline">run {ev.runId.slice(0, 8)}<ExternalLink aria-hidden size={10} /></Link>}</div>
                  {summary && <p className="mt-0.5 line-clamp-2 text-xs text-muted">{summary}</p>}
                </li>
              );
            })}
          </ol>
        )}
      </section>

      <ConfirmDialog open={confirmArchive} onOpenChange={setConfirmArchive} destructive title={`Archive ${agent.name}?`} confirmLabel="Archive agent"
        description={<>Archived agents stop receiving work and free their name. History is kept. You can restore it later as a disabled agent, or clone it.</>}
        onConfirm={() => act('archive')} />
    </div>
  );
}
