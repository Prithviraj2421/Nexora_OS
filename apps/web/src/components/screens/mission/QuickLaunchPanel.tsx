'use client';
import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CircleAlert, CircleCheck, Play, TriangleAlert } from 'lucide-react';
import type { WorkflowGraph } from '@nexora/contracts';
import { apiGet, apiPost, isApiError } from '@/lib/api';
import { useSettings } from '@/hooks/useSettings';
import { Button, EmptyState, ErrorState, Field, Input, PanelFrame, Select, SkeletonRows, Spinner, Textarea, useToast } from '@/components/ui';
import { qk } from '@/lib/query';
import { usd } from '@/lib/format';
import type { PreflightReport, RunListItemDto, WorkflowDetailDto } from '@/lib/api-types';
import { useWorkflows, errMessage } from '../ops/hooks';
import { ModeBadge } from '../ops/badges';

interface InputVar { name: string; required: boolean; description?: string; default?: string }
const startVars = (g: WorkflowGraph | undefined): InputVar[] => {
  const s = g?.nodes.find((n) => n.type === 'start');
  return s && s.type === 'start' ? (s.data.inputVariables as InputVar[]) : [];
};
const useDebounced = <T,>(v: T, ms: number) => { const [d, setD] = useState(v); useEffect(() => { const t = setTimeout(() => setD(v), ms); return () => clearTimeout(t); }, [v, ms]); return d; };

export function PreflightView({ report }: { report: PreflightReport }) {
  return (
    <div className="space-y-2 border border-border bg-bg/50 p-3 text-xs" aria-live="polite">
      <p className="flex items-center gap-2 font-medium">{report.ok ? <><CircleCheck aria-hidden size={14} className="text-ok" />Preflight passed</> : <><CircleAlert aria-hidden size={14} className="text-danger" />Preflight blocked this launch</>}
        <span className="ml-auto font-mono text-[11px] text-muted">max {usd(report.estimate.maxCostMicro)} est.</span></p>
      {report.blocking.map((c) => <p key={c.id} className="flex gap-2 text-danger"><CircleAlert aria-hidden size={13} className="mt-0.5 shrink-0" /><span><strong className="font-medium">Blocking:</strong> {c.label}. {c.detail}</span></p>)}
      {report.warnings.map((c) => <p key={c.id} className="flex gap-2 text-warn"><TriangleAlert aria-hidden size={13} className="mt-0.5 shrink-0" /><span><strong className="font-medium">Warning:</strong> {c.label}. {c.detail}</span></p>)}
      {report.missingInputs.length > 0 && <p className="text-danger">Missing inputs: {report.missingInputs.join(', ')}</p>}
      {report.approvalCheckpoints.length > 0 && <p className="text-muted">Will pause for approval: {report.approvalCheckpoints.map((a) => a.title).join('; ')}</p>}
      <p className="text-[11px] text-muted">{report.estimate.label}</p>
    </div>
  );
}

export function QuickLaunchPanel() {
  const router = useRouter();
  const qc = useQueryClient();
  const { toast } = useToast();
  const { view } = useSettings();
  const wfs = useWorkflows();
  const [wf, setWf] = useState('');
  const [inputs, setInputs] = useState<Record<string, string>>({});
  const workflows = useMemo(() => (wfs.data?.items ?? []).filter((w) => !w.archived), [wfs.data]);
  const detail = useQuery<WorkflowDetailDto>({ queryKey: ['workflow-detail', wf], queryFn: ({ signal }) => apiGet(`/workflows/${wf}`, undefined, signal), enabled: !!wf });
  const vars = useMemo(() => startVars(detail.data?.graph), [detail.data]);
  useEffect(() => { setInputs(Object.fromEntries(vars.map((v) => [v.name, v.default ?? '']))); }, [vars]);
  const body = useDebounced(useMemo(() => ({ inputs: Object.fromEntries(Object.entries(inputs).filter(([, v]) => v.trim())) }), [inputs]), 450);
  const pre = useQuery<PreflightReport>({
    queryKey: ['preflight', wf, body], enabled: !!wf && !!detail.data, staleTime: 0,
    queryFn: () => apiPost<PreflightReport>(`/workflows/${wf}/preflight`, body),
  });
  const missing = vars.filter((v) => v.required && !inputs[v.name]?.trim());
  const launch = useMutation<{ run: RunListItemDto }, unknown, void>({
    mutationFn: () => apiPost(`/workflows/${wf}/run`, { inputs: Object.fromEntries(Object.entries(inputs).filter(([, v]) => v.trim())) }),
    onSuccess: (r) => { toast({ tone: 'ok', title: 'Mission launched', description: r.run.name }); void qc.invalidateQueries({ queryKey: qk.runs }); void qc.invalidateQueries({ queryKey: qk.overview }); router.push(`/runs/${r.run.id}`); },
    onError: (e) => toast({ tone: 'danger', title: isApiError(e) && e.code === 'PREFLIGHT_FAILED' ? 'Preflight refused this launch' : 'Launch failed', description: errMessage(e) }),
  });
  const blocked = (pre.data && !pre.data.ok) || missing.length > 0;
  return (
    <PanelFrame label="Quick mission launch" meta={view.mode ? <ModeBadge simulated={view.mode !== 'live'} size="sm" /> : null}>
      {wfs.isPending ? <SkeletonRows rows={2} /> : wfs.isError ? <ErrorState compact error={wfs.error} onRetry={() => void wfs.refetch()} retrying={wfs.isFetching} title="Workflows unavailable" /> : workflows.length === 0 ? (
        <EmptyState compact icon={<Play size={18} />} title="Nothing to launch" description="Define a workflow first, then launch missions from here." action={<Button asChild size="sm" variant="secondary"><Link href="/workflows">Go to Workflows</Link></Button>} />
      ) : (
        <form onSubmit={(e) => { e.preventDefault(); if (!blocked) launch.mutate(); }} className="space-y-4">
          <Field label="Workflow" htmlFor="ql-wf"><Select id="ql-wf" value={wf} onValueChange={setWf} placeholder="Choose a workflow" options={workflows.map((w) => ({ value: w.id, label: w.name }))} /></Field>
          {wf && detail.isPending && <SkeletonRows rows={2} />}
          {wf && detail.isError && <ErrorState compact error={detail.error} onRetry={() => void detail.refetch()} title="Could not read the workflow" />}
          {vars.map((v, i) => (
            <Field key={v.name} label={`${v.name}${v.required ? ' (required)' : ''}`} htmlFor={`ql-in-${i}`} hint={v.description}>
              {v.name.match(/objective|brief|question|topic|request/i) ? <Textarea id={`ql-in-${i}`} rows={3} maxLength={2000} value={inputs[v.name] ?? ''} onChange={(e) => setInputs((s) => ({ ...s, [v.name]: e.target.value }))} />
                : <Input id={`ql-in-${i}`} maxLength={500} value={inputs[v.name] ?? ''} onChange={(e) => setInputs((s) => ({ ...s, [v.name]: e.target.value }))} />}
            </Field>
          ))}
          {wf && detail.data && vars.length === 0 && <p className="text-xs text-muted">This workflow declares no input variables.</p>}
          {wf && detail.data && (pre.isFetching && !pre.data ? <p className="flex items-center gap-2 text-xs text-muted"><Spinner size={12} />Running preflight…</p> : pre.isError ? (
            <p role="alert" className="text-xs text-danger">Preflight failed: {errMessage(pre.error)}</p>
          ) : pre.data ? <PreflightView report={pre.data} /> : null)}
          <Button type="submit" variant="primary" disabled={!wf || !detail.data || blocked || pre.isPending} loading={launch.isPending}><Play aria-hidden size={14} />{blocked ? 'Resolve blockers to launch' : 'Launch mission'}</Button>
        </form>
      )}
    </PanelFrame>
  );
}
