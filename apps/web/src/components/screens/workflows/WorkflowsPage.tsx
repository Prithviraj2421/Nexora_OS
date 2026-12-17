'use client';
import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import { Archive, ArrowUpRight, Copy, Download, FileJson, Plus, Sparkles, Waypoints } from 'lucide-react';
import { Button, ConfirmDialog, EmptyState, ErrorState, IconButton, SectionHeader, SkeletonRows, StatusPill, Switch, useToast } from '@/components/ui';
import { useApiQuery, itemsOf, type ListResponse } from '@/hooks/useApi';
import { api, apiDelete, apiPost, isApiError } from '@/lib/api';
import { qk } from '@/lib/query';
import { relativeTime } from '@/lib/format';
import { formatUsd } from '@nexora/contracts';
import type { WorkflowDto, WorkflowSaveResponse } from '@/lib/api-types';
import { errMsg } from '../_shared/kit';
import { GenerateDialog } from './GenerateDialog';
import { ImportDialog } from './ImportDialog';

export function WorkflowsPage() {
  const router = useRouter();
  const qc = useQueryClient();
  const { toast } = useToast();
  const [archived, setArchived] = React.useState(false);
  const [gen, setGen] = React.useState(false);
  const [imp, setImp] = React.useState(false);
  const [toArchive, setToArchive] = React.useState<WorkflowDto | null>(null);
  const [busyId, setBusyId] = React.useState<string | null>(null);
  const q = useApiQuery<ListResponse<WorkflowDto>>(qk.workflows, '/workflows', { includeArchived: archived || undefined });
  const rows = itemsOf(q.data);

  const duplicate = async (w: WorkflowDto) => {
    setBusyId(w.id);
    try {
      const r = await apiPost<WorkflowSaveResponse>(`/workflows/${w.id}/duplicate`);
      await qc.invalidateQueries({ queryKey: qk.workflows });
      toast({ tone: 'ok', title: 'Workflow duplicated', description: `Created "${r.workflow.name}" as version 1.` });
    } catch (e) { toast({ tone: 'danger', title: 'Could not duplicate', description: errMsg(e) }); } finally { setBusyId(null); }
  };
  const archive = async (w: WorkflowDto) => {
    try { await apiDelete(`/workflows/${w.id}`); await qc.invalidateQueries({ queryKey: qk.workflows }); toast({ tone: 'ok', title: 'Workflow archived', description: `"${w.name}" is hidden but its versions and runs are kept.` }); }
    catch (e) { toast({ tone: 'danger', title: 'Could not archive', description: errMsg(e) }); throw e; }
  };
  const createBlank = async () => {
    setBusyId('new');
    try {
      const graph = { nodes: [{ id: 'start', type: 'start', position: { x: 0, y: 0 }, label: 'Start', data: { inputVariables: [] } }, { id: 'end', type: 'end', position: { x: 420, y: 0 }, label: 'End', data: {} }], edges: [{ id: 'e_start_end', source: 'start', target: 'end' }] };
      const r = await api<WorkflowSaveResponse>('/workflows', { method: 'POST', body: { name: `Untitled workflow ${new Date().toISOString().slice(11, 19)}`, description: '', graph, note: 'Blank workflow' } });
      await qc.invalidateQueries({ queryKey: qk.workflows });
      router.push(`/workflows/${r.workflow.id}`);
    } catch (e) { toast({ tone: 'danger', title: 'Could not create the workflow', description: isApiError(e) ? e.message : 'Unexpected error' }); setBusyId(null); }
  };

  return (
    <div className="space-y-8">
      <SectionHeader kicker="Orchestration" title="Workflows"
        lede="Directed graphs of agent steps, approval gates and handoffs. Every save is a new immutable version, and every run is preflighted against budgets and policy first."
        actions={<>
          <Button variant="secondary" size="sm" onClick={() => setImp(true)}><FileJson aria-hidden size={14} />Import JSON</Button>
          <Button variant="secondary" size="sm" loading={busyId === 'new'} onClick={() => void createBlank()}><Plus aria-hidden size={14} />Blank workflow</Button>
        </>} />

      {/* focal point: the objective command bar */}
      <section aria-labelledby="gen-h" className="relative border border-accent/40 bg-surface/80">
        <span aria-hidden className="absolute -left-px -top-px size-3 border-l-2 border-t-2 border-accent" />
        <div className="grid items-center gap-5 p-5 md:grid-cols-[minmax(0,1fr)_auto] md:p-7">
          <div>
            <h2 id="gen-h" className="font-display text-2xl font-semibold tracking-tight md:text-3xl">Describe the objective, get a draft graph</h2>
            <p className="mt-2 max-w-2xl text-sm leading-relaxed text-muted">The generator picks agents by capability and wires a sequence for you to review in the studio. It never saves or runs anything on its own: you confirm each step.</p>
          </div>
          <Button variant="primary" size="lg" onClick={() => setGen(true)}><Sparkles aria-hidden size={16} />Generate a workflow</Button>
        </div>
      </section>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="mono-label flex items-center gap-2 text-text/80"><span aria-hidden className="size-1 bg-accent" />Registry{q.data ? <span className="text-muted">{rows.length}</span> : null}</h2>
        <label className="flex cursor-pointer items-center gap-2.5 font-mono text-[11px] text-muted"><Switch checked={archived} onCheckedChange={setArchived} aria-label="Show archived workflows" />Show archived</label>
      </div>

      {q.isPending && <SkeletonRows rows={6} />}
      {q.isError && <ErrorState error={q.error} onRetry={() => void q.refetch()} retrying={q.isFetching} />}
      {q.isSuccess && rows.length === 0 && (
        <EmptyState icon={<Waypoints size={18} />} title={archived ? 'No workflows at all' : 'No workflows yet'} description="Generate a draft from an objective, import an exported workflow, or start from a blank Start to End graph and build it in the studio."
          action={<div className="flex gap-2"><Button variant="primary" size="sm" onClick={() => setGen(true)}><Sparkles aria-hidden size={14} />Generate a workflow</Button><Button size="sm" onClick={() => void createBlank()}>Blank workflow</Button></div>} />
      )}
      {rows.length > 0 && (
        <ul className="border-y border-border" aria-label="Workflows">
          {rows.map((w) => (
            <li key={w.id} className={`grid gap-x-6 gap-y-3 border-b border-border/70 py-4 last:border-0 lg:grid-cols-[minmax(0,1fr)_7.5rem_14rem_auto] lg:items-center ${w.archived ? 'opacity-60' : ''}`}>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <Link href={`/workflows/${w.id}`} className="font-display text-lg font-semibold tracking-tight text-text hover:text-accent">{w.name}</Link>
                  {w.archived && <span className="border border-border-strong px-1.5 py-px font-mono text-[10px] uppercase text-muted">Archived</span>}
                  {w.scenarioKey && <span className="border border-accent-2/40 px-1.5 py-px font-mono text-[10px] text-accent-2">demo · {w.scenarioKey}</span>}
                </div>
                {w.description && <p className="mt-1 line-clamp-2 max-w-3xl text-[13px] leading-relaxed text-muted">{w.description}</p>}
                <p className="mt-1.5 font-mono text-[11px] text-muted">{w.nodeCount} nodes{w.budgetLimitMicro != null ? ` · run cap ${formatUsd(w.budgetLimitMicro, 4)}` : ''} · updated {relativeTime(w.updatedAt)}</p>
              </div>
              <div className="flex items-baseline gap-2 lg:block">
                <p className="font-display text-3xl font-semibold leading-none tabular text-text">v{w.currentVersion}</p>
                <p className="mt-1 font-mono text-[11px] text-muted">{w.versionCount} version{w.versionCount === 1 ? '' : 's'}</p>
              </div>
              <div className="min-w-0">
                <p className="mono-label mb-1.5">Last run</p>
                {w.lastRun ? (
                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1"><StatusPill domain="run" status={w.lastRun.status} size="sm" /><span className="font-mono text-[11px] text-muted">{relativeTime(w.lastRun.createdAt)}</span><Link href={`/audit/${w.lastRun.id}`} className="inline-flex items-center gap-0.5 font-mono text-[11px] text-accent-2 hover:text-text">replay<ArrowUpRight aria-hidden size={11} /></Link></div>
                ) : <span className="text-xs text-muted">Never run</span>}
              </div>
              <div className="flex items-center gap-1 lg:justify-end">
                <Button asChild size="sm" variant="outline"><Link href={`/workflows/${w.id}`}>Open studio</Link></Button>
                <IconButton label={`Duplicate ${w.name}`} icon={<Copy size={15} />} size="sm" disabled={busyId === w.id} onClick={() => void duplicate(w)} />
                <IconButton label={`Export ${w.name} as JSON`} icon={<Download size={15} />} size="sm" onClick={() => { window.location.href = `/api/workflows/${w.id}/export`; }} />
                {!w.archived && <IconButton label={`Archive ${w.name}`} icon={<Archive size={15} />} size="sm" onClick={() => setToArchive(w)} />}
              </div>
            </li>
          ))}
        </ul>
      )}

      <GenerateDialog open={gen} onOpenChange={setGen} />
      <ImportDialog open={imp} onOpenChange={setImp} />
      <ConfirmDialog open={!!toArchive} onOpenChange={(o) => { if (!o) setToArchive(null); }} destructive title="Archive this workflow?" confirmLabel="Archive"
        description={<>"{toArchive?.name}" will be hidden from the registry and can no longer be started. Its versions and past runs are kept for audit; this is not a deletion.</>}
        onConfirm={async () => { if (toArchive) await archive(toArchive); }} />
    </div>
  );
}
