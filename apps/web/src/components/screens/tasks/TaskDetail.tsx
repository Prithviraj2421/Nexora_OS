'use client';
import * as React from 'react';
import Link from 'next/link';
import { useQueryClient } from '@tanstack/react-query';
import { Ban, Compass, ExternalLink, FileText, Play, RotateCcw } from 'lucide-react';
import { Badge, Button, EmptyState, ErrorState, Skeleton, StatusPill, useToast } from '@/components/ui';
import { api, isApiError } from '@/lib/api';
import { useApiQuery } from '@/hooks/useApi';
import { qk } from '@/lib/query';
import { formatDateTime, humanize, relativeTime, shortId } from '@/lib/format';
import type { RunDetailDto, TaskDetailDto, TaskRouteResponse, TaskRunResponse } from '@/lib/api-types';
import { Drawer, runHref } from '../kit';
import { DependencyPicker } from './DependencyPicker';
import { RoutingExplain } from './RoutingExplain';
import { PRIORITY_TONE } from './meta';

function Section({ id, title, aside, children }: { id: string; title: string; aside?: React.ReactNode; children: React.ReactNode }) {
  return <section aria-labelledby={id}><h3 id={id} className="mono-label mb-3 flex items-center justify-between gap-3"><span>{title}</span>{aside && <span className="normal-case tracking-normal text-[11px]">{aside}</span>}</h3>{children}</section>;
}

export function TaskDetailDrawer({ taskId, onClose, onOpenTask, autoPreviewRouting }: { taskId: string | null; onClose: () => void; onOpenTask: (id: string) => void; autoPreviewRouting?: boolean }) {
  const open = taskId != null;
  return (
    <Drawer open={open} onOpenChange={(o) => { if (!o) onClose(); }} width="xl" kicker="Task" title={<TitleSlot id={taskId} />} description="Lifecycle, routing, dependencies, outputs and event history">
      {taskId && <Body key={taskId} id={taskId} onOpenTask={onOpenTask} autoPreviewRouting={autoPreviewRouting} />}
    </Drawer>
  );
}
function TitleSlot({ id }: { id: string | null }) {
  const q = useApiQuery<TaskDetailDto>(qk.tasks, `/tasks/${id}`, undefined, { enabled: !!id });
  return <>{q.data?.title ?? (id ? 'Loading task…' : '')}</>;
}

function Body({ id, onOpenTask, autoPreviewRouting }: { id: string; onOpenTask: (id: string) => void; autoPreviewRouting?: boolean }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const q = useApiQuery<TaskDetailDto>(qk.tasks, `/tasks/${id}`);
  const t = q.data;
  const run = useApiQuery<RunDetailDto>(qk.runs, `/runs/${t?.runId}`, undefined, { enabled: !!t?.runId });
  const [busy, setBusy] = React.useState<string | null>(null);
  const [route, setRoute] = React.useState<TaskRouteResponse | null>(null);
  const [routeErr, setRouteErr] = React.useState<string | null>(null);
  const [editDeps, setEditDeps] = React.useState<string[] | null>(null);
  const [depErr, setDepErr] = React.useState<string | null>(null);
  const [expand, setExpand] = React.useState(false);
  const refresh = () => { void qc.invalidateQueries({ queryKey: qk.tasks }); void qc.invalidateQueries({ queryKey: qk.overview }); };

  const doRoute = React.useCallback(async () => {
    setBusy('route'); setRouteErr(null);
    try { setRoute(await api<TaskRouteResponse>(`/tasks/${id}/route`, { method: 'POST', body: {} })); }
    catch (e) { setRouteErr(isApiError(e) ? e.message : 'Routing preview failed'); } finally { setBusy(null); }
  }, [id]);
  const auto = React.useRef(autoPreviewRouting);
  React.useEffect(() => { if (auto.current) { auto.current = false; void doRoute(); } }, [doRoute]);

  const call = async (key: string, fn: () => Promise<unknown>, ok: string) => {
    setBusy(key);
    try { await fn(); refresh(); toast({ tone: 'ok', title: ok }); }
    catch (e) { toast({ tone: 'danger', title: `Could not ${key}`, description: isApiError(e) ? `${e.message}${e.code === 'TASK_RUN_ACTIVE' ? ' Cancel the run instead.' : ''}` : 'Unexpected error' }); }
    finally { setBusy(null); }
  };
  const runTask = () => call('run task', async () => {
    const r = await api<TaskRunResponse>(`/tasks/${id}/run`, { method: 'POST', body: {} });
    if (r.status === 'waiting_dependency') toast({ tone: 'info', title: 'Waiting on dependencies', description: `${r.unmetDependencies.length} unmet dependency(ies) must complete first.` });
  }, 'Run requested');
  const [assigning, setAssigning] = React.useState<string | null>(null);
  const assign = async (agentId: string) => { setAssigning(agentId); await call('assign agent', () => api(`/tasks/${id}`, { method: 'PATCH', body: { assignedAgentId: agentId } }), 'Agent assigned'); setAssigning(null); };
  const saveDeps = async () => {
    setBusy('deps'); setDepErr(null);
    try { await api(`/tasks/${id}`, { method: 'PATCH', body: { dependsOn: editDeps } }); refresh(); setEditDeps(null); toast({ tone: 'ok', title: 'Dependencies saved' }); }
    catch (e) { setDepErr(isApiError(e) ? (e.code === 'DEPENDENCY_CYCLE' ? `That would create a dependency cycle. ${e.message}` : e.message) : 'Unexpected error'); } finally { setBusy(null); }
  };

  if (q.isPending) return <div className="space-y-4 p-5"><Skeleton className="h-8 w-1/2" /><Skeleton className="h-24" /><Skeleton className="h-40" /></div>;
  if (q.isError) return <div className="p-5"><ErrorState error={q.error} onRetry={() => void q.refetch()} retrying={q.isFetching} /></div>;
  if (!t) return null;
  const decision = route?.decision ?? t.routingDecision;
  const artifacts = (run.data?.artifacts ?? []).filter((a) => a.taskId === t.id);
  const objective = t.objective;
  const long = objective.length > 480;

  return (
    <div className="space-y-8 p-5">
      <div className="flex flex-wrap items-center gap-2">
        <StatusPill domain="task" status={t.status} />
        <Badge tone={PRIORITY_TONE[t.priority] ?? 'muted'}>{t.priority}</Badge>
        <Badge tone={t.routing === 'auto' ? 'info' : 'muted'}>{t.routing === 'auto' ? 'Auto-routed' : 'Manual'}</Badge>
        <span className="font-mono text-[11px] text-muted">#{shortId(t.id)} · attempts {t.attempts}</span>
      </div>

      <div className="flex flex-wrap gap-2" role="group" aria-label="Task actions">
        {['draft', 'queued'].includes(t.status) && <Button size="sm" variant="primary" loading={busy === 'run task'} onClick={() => void runTask()}><Play aria-hidden size={13} />Run task</Button>}
        {(t.status === 'failed' || t.status === 'cancelled') && <Button size="sm" variant="primary" loading={busy === 'retry task'} onClick={() => void call('retry task', async () => { await api(`/tasks/${id}/retry`, { method: 'POST', body: {} }); }, 'Retry started')}><RotateCcw aria-hidden size={13} />Retry</Button>}
        {!['completed', 'failed', 'cancelled'].includes(t.status) && <Button size="sm" variant="danger" loading={busy === 'cancel task'} onClick={() => void call('cancel task', () => api(`/tasks/${id}/cancel`, { method: 'POST', body: {} }), 'Task cancelled')}><Ban aria-hidden size={13} />Cancel</Button>}
        {t.run && <Button size="sm" variant="secondary" asChild><Link href={runHref(t.run.id)}><ExternalLink aria-hidden size={13} />Open run</Link></Button>}
      </div>

      {t.allowedTransitions.length > 0 && (
        <Section id="td-move" title="Move to" aside="legal transitions from the state machine">
          <div className="flex flex-wrap gap-1.5">{t.allowedTransitions.map((s) => (
            <Button key={s} size="sm" variant="secondary" disabled={!!busy} onClick={() => void call(`move to ${humanize(s).toLowerCase()}`, () => api(`/tasks/${id}`, { method: 'PATCH', body: { status: s } }), `Moved to ${humanize(s)}`)}>{humanize(s)}</Button>
          ))}</div>
        </Section>
      )}

      {t.failureReason && <div role="alert" className="border border-danger/40 bg-danger/[0.06] p-3 text-sm"><p className="mono-label mb-1 text-danger">Failure reason</p><p className="text-text/90">{t.failureReason}</p></div>}

      <Section id="td-obj" title="Objective" aside="treated as untrusted text">
        <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-text/90">{long && !expand ? `${objective.slice(0, 480)}…` : objective}</p>
        {long && <button type="button" onClick={() => setExpand((e) => !e)} className="mt-1 font-mono text-[11px] text-accent-2 hover:underline">{expand ? 'Show less' : 'Show full objective'}</button>}
        <dl className="mt-4 grid grid-cols-2 gap-4 border-y border-border py-3 sm:grid-cols-4">
          <div><dt className="mono-label mb-1">Assigned</dt><dd className="text-sm">{t.assignedAgentName ?? <span className="text-muted">Unassigned</span>}</dd></div>
          <div><dt className="mono-label mb-1">Deadline</dt><dd className="font-mono text-xs">{formatDateTime(t.deadline)}</dd></div>
          <div><dt className="mono-label mb-1">Created</dt><dd className="font-mono text-xs">{relativeTime(t.createdAt)}</dd></div>
          <div><dt className="mono-label mb-1">Completed</dt><dd className="font-mono text-xs">{t.completedAt ? relativeTime(t.completedAt) : '—'}</dd></div>
        </dl>
        {(t.requiredCapabilities.length > 0 || t.expectedDeliverables.length > 0) && (
          <div className="mt-3 grid gap-4 sm:grid-cols-2">
            {t.requiredCapabilities.length > 0 && <div><p className="mono-label mb-1.5">Required capabilities</p><ul className="flex flex-wrap gap-1.5">{t.requiredCapabilities.map((c) => <li key={c} className="border border-border-strong px-1.5 py-0.5 font-mono text-[11px]">{c}</li>)}</ul></div>}
            {t.expectedDeliverables.length > 0 && <div><p className="mono-label mb-1.5">Expected deliverables</p><ul className="list-inside list-disc text-sm text-text/90">{t.expectedDeliverables.map((c) => <li key={c}>{c}</li>)}</ul></div>}
          </div>
        )}
      </Section>

      <Section id="td-route" title="Routing" aside={t.routing === 'auto' ? 'automatic' : 'manual assignment'}
        >
        <div className="mb-3 flex items-center gap-2"><Button size="sm" variant="secondary" loading={busy === 'route'} onClick={() => void doRoute()}><Compass aria-hidden size={13} />{decision ? 'Re-run preview' : 'Preview routing'}</Button><span className="text-[11px] text-muted">Preview only. Nothing is assigned until you press Assign.</span></div>
        {routeErr && <p role="alert" className="mb-3 text-sm text-danger">{routeErr}</p>}
        {decision ? <RoutingExplain decision={decision} preview={!!route} onAssign={(a) => void assign(a)} assigningId={assigning} /> : <p className="text-sm text-muted">No routing decision has been stored for this task.</p>}
      </Section>

      <Section id="td-deps" title="Dependencies" aside={editDeps ? undefined : <button type="button" className="text-accent-2 hover:underline" onClick={() => { setEditDeps(t.dependsOn); setDepErr(null); }}>Edit</button>}>
        {editDeps ? (
          <div className="space-y-3"><DependencyPicker id="td-dep-picker" value={editDeps} onChange={setEditDeps} excludeId={t.id} error={depErr} />
            <div className="flex gap-2"><Button size="sm" variant="primary" loading={busy === 'deps'} onClick={() => void saveDeps()}>Save dependencies</Button><Button size="sm" variant="ghost" onClick={() => setEditDeps(null)}>Cancel</Button></div></div>
        ) : t.dependencies.length === 0 ? <p className="text-sm text-muted">This task does not depend on any other task.</p> : (
          <ol className="relative space-y-1 border-l border-border-strong pl-4">{t.dependencies.map((d) => (
            <li key={d.id} className="relative flex items-center justify-between gap-3 border border-border px-3 py-2"><span aria-hidden className="absolute -left-4 top-1/2 h-px w-4 bg-border-strong" /><button type="button" onClick={() => onOpenTask(d.id)} className="min-w-0 truncate text-left text-sm hover:text-accent">{d.title}</button><StatusPill domain="task" status={d.status} size="sm" /></li>
          ))}</ol>
        )}
      </Section>

      <Section id="td-sub" title="Subtasks" aside={`${t.subtasks.length}`}>
        {t.subtasks.length === 0 ? <p className="text-sm text-muted">No subtasks.</p> : (
          <ul className="divide-y divide-border border border-border">{t.subtasks.map((s) => (
            <li key={s.id} className="flex items-center justify-between gap-3 px-3 py-2"><button type="button" onClick={() => onOpenTask(s.id)} className="min-w-0 truncate text-left text-sm hover:text-accent">{s.title}</button><span className="flex items-center gap-2"><Badge size="sm" tone={PRIORITY_TONE[s.priority] ?? 'muted'}>{s.priority}</Badge><StatusPill domain="task" status={s.status} size="sm" /></span></li>
          ))}</ul>
        )}
        {t.parentTaskId && <p className="mt-2 text-xs text-muted">Subtask of <button type="button" className="text-accent-2 hover:underline" onClick={() => onOpenTask(t.parentTaskId!)}>{shortId(t.parentTaskId)}</button></p>}
      </Section>

      <Section id="td-out" title="Output artifacts" aside={t.run ? <Link href={runHref(t.run.id)} className="text-accent-2 hover:underline">run {shortId(t.run.id)} · {humanize(t.run.status)}{t.run.simulated ? ' · simulated' : ''}</Link> : 'no run yet'}>
        {!t.runId ? <p className="text-sm text-muted">Artifacts appear after a run produces them.</p> : run.isPending ? <Skeleton className="h-12" /> : run.isError ? <p className="text-sm text-danger">{run.error.message}</p>
          : artifacts.length === 0 ? <p className="text-sm text-muted">This task's run has not produced artifacts for it.</p> : (
          <ul className="divide-y divide-border border border-border">{artifacts.map((a) => (
            <li key={a.id} className="px-3 py-2.5"><div className="flex items-center justify-between gap-2"><span className="flex items-center gap-2 text-sm text-text"><FileText aria-hidden size={14} className="text-accent-2" />{a.title}</span><span className="flex gap-1.5"><Badge size="sm">{a.kind}</Badge>{a.simulated && <Badge size="sm" tone="warn">simulated</Badge>}</span></div><p className="mt-1 line-clamp-3 whitespace-pre-wrap text-xs text-muted">{a.contentPreview}</p></li>
          ))}</ul>
        )}
      </Section>

      <Section id="td-hist" title="Event history" aside={`${t.history.length} events`}>
        {t.history.length === 0 ? <EmptyState compact title="No events yet" description="State changes and run activity for this task are recorded here." /> : (
          <ol className="relative space-y-3 border-l border-border pl-4">{t.history.slice(0, 40).map((h) => {
            const summary = typeof h.payload?.summary === 'string' ? h.payload.summary : typeof h.payload?.reason === 'string' ? h.payload.reason : null;
            return (
              <li key={h.eventId} className="relative"><span aria-hidden className="absolute -left-[1.3rem] top-1.5 size-1.5 bg-accent/80" />
                <div className="flex flex-wrap items-baseline gap-x-3"><span className="font-mono text-xs text-text">{humanize(h.type.toLowerCase())}</span><time dateTime={h.ts} className="font-mono text-[11px] text-muted" title={formatDateTime(h.ts)}>{relativeTime(h.ts)}</time>{h.simulated && <span className="font-mono text-[10px] uppercase text-warn">simulated</span>}{h.runId && <Link href={runHref(h.runId)} className="font-mono text-[11px] text-accent-2 hover:underline">run {shortId(h.runId)}</Link>}</div>
                {summary && <p className="mt-0.5 line-clamp-2 text-xs text-muted">{summary}</p>}
              </li>
            );
          })}</ol>
        )}
      </Section>
    </div>
  );
}
