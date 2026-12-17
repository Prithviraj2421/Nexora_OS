'use client';
import * as React from 'react';
import Link from 'next/link';
import { useQueryClient } from '@tanstack/react-query';
import { motion, useReducedMotion } from 'motion/react';
import { ArrowUpRight, CircleAlert, CircleCheck, CircleX, Crosshair, Eye, Hand, Play, ShieldCheck, TriangleAlert } from 'lucide-react';
import { formatUsd, usdToMicro, type WorkflowGraph } from '@nexora/contracts';
import { Button, Field, Input, Sheet, SheetContent, Spinner } from '@/components/ui';
import { api, isApiError } from '@/lib/api';
import { qk } from '@/lib/query';
import { cn } from '@/lib/cn';
import type { PreflightReport, RunListItemDto } from '@/lib/api-types';
import { errMsg } from '../_shared/kit';

type Check = PreflightReport['checks'][number];

/** The server hands back raw paths; normalise to routes that exist in this app. */
function fixLink(href: string): string {
  if (href === '/budgets') return '/budget';
  const m = /^\/agents\/([0-9a-f-]{36})$/i.exec(href);
  return m ? `/agents?agent=${m[1]}` : href;
}

export interface MissionPanelProps {
  open: boolean; onOpenChange: (o: boolean) => void;
  workflowId: string; workflowName: string; version: number;
  graph: WorkflowGraph;
  /** start immediately re-checking when opened from the Run button */
  intent: 'preflight' | 'run';
  onSelectNode: (id: string) => void;
  onWatch: (runId: string) => void;
  /** every report (also a PREFLIGHT_FAILED one) so the host can badge the affected nodes */
  onReport?: (r: PreflightReport) => void;
}

export function MissionPanel({ open, onOpenChange, workflowId, workflowName, version, graph, intent, onSelectNode, onWatch, onReport }: MissionPanelProps) {
  const qc = useQueryClient();
  const reduce = useReducedMotion();
  const vars = React.useMemo(() => { const s = graph.nodes.find((n) => n.type === 'start'); return s && s.type === 'start' ? s.data.inputVariables : []; }, [graph]);
  const [inputs, setInputs] = React.useState<Record<string, string>>({});
  const [cap, setCap] = React.useState('');
  const [report, setReport] = React.useState<PreflightReport | null>(null);
  const [stale, setStale] = React.useState(false);
  const [busy, setBusy] = React.useState<'check' | 'run' | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [started, setStarted] = React.useState<RunListItemDto | null>(null);

  React.useEffect(() => { if (open) setInputs((cur) => Object.fromEntries(vars.map((v) => [v.name, cur[v.name] ?? v.default ?? '']))); }, [open, vars]);
  const capOk = cap.trim() === '' || /^\d+(\.\d{1,6})?$/.test(cap.trim());
  const body = () => ({ inputs, ...(cap.trim() ? { budgetLimitMicro: usdToMicro(cap.trim()) } : {}) });
  const missing = vars.filter((v) => v.required && !(inputs[v.name] ?? '').trim());

  const check = React.useCallback(async () => {
    setBusy('check'); setError(null); setStale(false); setStarted(null);
    try { const rep = await api<PreflightReport>(`/workflows/${workflowId}/preflight`, { method: 'POST', body: body() }); setReport(rep); onReport?.(rep); }
    catch (e) { setReport(null); setError(errMsg(e)); } finally { setBusy(null); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workflowId, inputs, cap]);

  // opening from Run (or Preflight) runs the checks straight away when no input is missing
  const autoRef = React.useRef(false);
  React.useEffect(() => {
    if (!open) { autoRef.current = false; return; }
    if (autoRef.current) return;
    if (vars.length === 0 || vars.every((v) => !v.required || v.default)) { autoRef.current = true; void check(); }
    else { autoRef.current = true; setReport(null); }
  }, [open, vars, check]);
  React.useEffect(() => { if (!open) { setReport(null); setStarted(null); setError(null); setStale(false); } }, [open]);

  const start = async () => {
    setBusy('run'); setError(null);
    try {
      const r = await api<{ run: RunListItemDto }>(`/workflows/${workflowId}/run`, { method: 'POST', body: body() });
      setStarted(r.run);
      void qc.invalidateQueries({ queryKey: qk.runs }); void qc.invalidateQueries({ queryKey: qk.workflows });
    } catch (e) {
      if (isApiError(e) && e.code === 'PREFLIGHT_FAILED') { const rep = (e.details as { report?: PreflightReport } | undefined)?.report; if (rep) { setReport(rep); onReport?.(rep); } setError('Preflight refused the run. See the blocking problems below.'); }
      else setError(errMsg(e));
    } finally { setBusy(null); }
  };

  const select = (id: string) => { onSelectNode(id); onOpenChange(false); };
  const cleared = !!report && report.ok && !stale;

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent title="Mission preflight" description={`Pre-launch checks for ${workflowName}, version ${version}. Nothing runs until you start it.`} className="w-[min(96vw,44rem)]">
        <div className="flex h-full min-h-0 flex-col">
          <div className="min-h-0 flex-1 space-y-7 overflow-y-auto p-5">
            <div>
              <p className="mono-label">{workflowName} · v{version} · saved version</p>
              <p className="mt-1 text-xs text-muted">Preflight checks the saved version against agents, tools, budgets and policy. It makes no model call and spends nothing.</p>
            </div>

            {(vars.length > 0 || true) && (
              <form onSubmit={(e) => { e.preventDefault(); if (capOk && missing.length === 0 && !busy) void check(); }} className="space-y-4 border border-border bg-bg/40 p-4">
                <p className="mono-label text-text/80">Run inputs</p>
                {vars.length === 0 && <p className="text-xs text-muted">This workflow declares no input variables.</p>}
                {vars.map((v, i) => (
                  <Field key={v.name} label={`${v.name}${v.required ? ' (required)' : ''}`} htmlFor={`in-${i}`} hint={v.description}>
                    <Input id={`in-${i}`} value={inputs[v.name] ?? ''} onChange={(e) => { setInputs((s) => ({ ...s, [v.name]: e.target.value })); setStale(true); }} className="font-mono" aria-required={v.required} />
                  </Field>
                ))}
                <Field label="Run budget cap in USD (optional)" htmlFor="run-cap" hint="Leave blank to use the workflow default. A tighter cap pauses the run when it would be exceeded." error={capOk ? undefined : 'Use a plain amount like 0.25'}>
                  <Input id="run-cap" inputMode="decimal" value={cap} onChange={(e) => { setCap(e.target.value); setStale(true); }} placeholder="0.25" className="w-40 font-mono" aria-invalid={!capOk} />
                </Field>
                <Button type="submit" variant="secondary" size="sm" loading={busy === 'check'} disabled={!capOk || missing.length > 0}><ShieldCheck aria-hidden size={14} />{report ? 'Re-run preflight' : 'Run preflight'}</Button>
                {missing.length > 0 && <p className="text-xs text-warn">Fill in {missing.map((m) => m.name).join(', ')} to continue.</p>}
              </form>
            )}

            {busy === 'check' && !report && <div className="flex items-center gap-2 text-sm text-muted"><Spinner /> Checking the saved version...</div>}
            {error && <p role="alert" className="border border-danger/40 bg-danger/[0.05] p-3 text-sm text-danger">{error}</p>}

            {report && (
              <motion.div initial={reduce ? false : { opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.25 }} className={cn('space-y-7', stale && 'opacity-50')} aria-busy={busy === 'check'}>
                {stale && <p role="status" className="border border-warn/40 bg-warn/[0.06] p-2.5 text-xs text-warn">Inputs changed since this report. Re-run preflight before starting.</p>}
                <Verdict r={report} />
                {report.blocking.length > 0 && <Issues title="Blocking problems" tone="fail" items={report.blocking} onSelect={select} />}
                {report.warnings.length > 0 && <Issues title="Warnings" tone="warn" items={report.warnings} onSelect={select} />}
                {report.missingInputs.length > 0 && <p className="text-[13px] text-danger">Missing inputs: <span className="font-mono">{report.missingInputs.join(', ')}</span></p>}
                {report.graphIssues.length > 0 && (
                  <div><p className="mono-label mb-2">Graph issues</p><ul className="space-y-1.5">{report.graphIssues.map((g, i) => <li key={i} className="flex gap-2 text-[13px]">{g.severity === 'error' ? <CircleAlert aria-hidden size={14} className="mt-0.5 shrink-0 text-danger" /> : <TriangleAlert aria-hidden size={14} className="mt-0.5 shrink-0 text-warn" />}<span><span className="font-mono text-[10px] uppercase text-muted">{g.severity} · {g.code}</span><br />{g.message}{g.nodeId && <button type="button" onClick={() => select(g.nodeId!)} className="ml-2 font-mono text-[11px] text-accent hover:underline">show node</button>}</span></li>)}</ul></div>
                )}
                <Estimate r={report} />
                <Sequence r={report} onSelect={select} />
                <Checkpoints r={report} onSelect={select} />
                <details className="group">
                  <summary className="mono-label cursor-pointer py-1 hover:text-text">Passed checks · {report.checks.filter((c) => c.status === 'pass').length}</summary>
                  <ul className="mt-2 space-y-1.5">{report.checks.filter((c) => c.status === 'pass').map((c) => <li key={c.id} className="flex gap-2 text-[13px]"><CircleCheck aria-hidden size={14} className="mt-0.5 shrink-0 text-ok" /><span><span className="text-text">{c.label}</span><span className="block text-xs text-muted">{c.detail}</span></span></li>)}</ul>
                </details>
              </motion.div>
            )}

            {started && (
              <div role="status" className="space-y-2 border border-ok/50 bg-ok/[0.06] p-4">
                <p className="flex items-center gap-2 font-display text-lg font-semibold text-ok"><CircleCheck aria-hidden size={18} />Run started</p>
                <p className="text-[13px] text-text/90">{started.name} is queued as {started.simulated ? 'a simulation' : 'a live-model run'}. The worker executes it; this panel does nothing further.</p>
                <p className="font-mono text-[11px] text-muted">{started.id}</p>
                <div className="flex flex-wrap gap-2 pt-1">
                  <Button variant="primary" size="sm" onClick={() => { onWatch(started.id); onOpenChange(false); }}><Eye aria-hidden size={14} />Watch on the canvas</Button>
                  <Button asChild variant="secondary" size="sm"><Link href={`/audit/${started.id}`}>Open replay<ArrowUpRight aria-hidden size={13} /></Link></Button>
                </div>
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border bg-surface px-5 py-3">
            <p className="max-w-[18rem] text-xs text-muted">{cleared ? 'Cleared by preflight. Starting creates a real run record.' : report && !report.ok ? 'Resolve the blocking problems to enable starting.' : 'Run preflight to enable starting.'}</p>
            <Button variant="primary" disabled={!cleared || !!started} loading={busy === 'run'} onClick={() => void start()}><Play aria-hidden size={14} />Start run</Button>
          </div>
        </div>
      </SheetContent>
    </Sheet>
  );
}

function Verdict({ r }: { r: PreflightReport }) {
  const pass = r.checks.filter((c) => c.status === 'pass').length;
  const ok = r.ok;
  return (
    <div className={cn('flex flex-wrap items-center gap-x-6 gap-y-3 border-l-4 bg-surface px-5 py-4', ok ? 'border-ok' : 'border-danger')}>
      <div>
        <p className={cn('flex items-center gap-2 font-display text-3xl font-semibold leading-none tracking-tight', ok ? 'text-ok' : 'text-danger')}>{ok ? <CircleCheck aria-hidden size={26} /> : <CircleX aria-hidden size={26} />}{ok ? 'Cleared' : 'Blocked'}</p>
        <p className="mt-2 font-mono text-[11px] text-muted">provider: {r.providerName === 'simulation' ? 'simulation (no live model, no real spend)' : 'live model (real spend)'}</p>
      </div>
      <dl className="ml-auto flex gap-6 font-mono text-[11px] text-muted">
        <div><dt>Passed</dt><dd className="font-display text-2xl text-text tabular">{pass}</dd></div>
        <div><dt>Warnings</dt><dd className={cn('font-display text-2xl tabular', r.warnings.length ? 'text-warn' : 'text-text')}>{r.warnings.length}</dd></div>
        <div><dt>Blocking</dt><dd className={cn('font-display text-2xl tabular', r.blocking.length ? 'text-danger' : 'text-text')}>{r.blocking.length}</dd></div>
      </dl>
    </div>
  );
}

function Issues({ title, tone, items, onSelect }: { title: string; tone: 'fail' | 'warn'; items: Check[]; onSelect: (id: string) => void }) {
  return (
    <div>
      <p className={cn('mono-label mb-2', tone === 'fail' ? 'text-danger' : 'text-warn')}>{title} · {items.length}</p>
      <ul className="space-y-2">
        {items.map((c) => (
          <li key={c.id} className={cn('border-l-2 bg-surface/60 p-3', tone === 'fail' ? 'border-danger' : 'border-warn')}>
            <p className="flex items-center gap-2 text-sm font-medium text-text">{tone === 'fail' ? <CircleX aria-hidden size={14} className="text-danger" /> : <TriangleAlert aria-hidden size={14} className="text-warn" />}{c.label}</p>
            <p className="mt-1 text-[13px] leading-relaxed text-muted">{c.detail}</p>
            <div className="mt-2 flex flex-wrap gap-3">
              {c.nodeId && <button type="button" onClick={() => onSelect(c.nodeId!)} className="inline-flex items-center gap-1 font-mono text-[11px] text-accent hover:underline"><Crosshair aria-hidden size={12} />Select node {c.nodeId}</button>}
              {c.settingsLink && <Link href={fixLink(c.settingsLink)} className="inline-flex items-center gap-1 font-mono text-[11px] text-accent-2 hover:underline">Open settings<ArrowUpRight aria-hidden size={11} /></Link>}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Estimate({ r }: { r: PreflightReport }) {
  const rows = [...r.estimate.perAgent].sort((a, b) => b.maxCostMicro - a.maxCostMicro);
  const max = Math.max(1, ...rows.map((a) => a.maxCostMicro));
  return (
    <div>
      <p className="mono-label mb-2">Cost estimate</p>
      <div className="flex flex-wrap items-end gap-x-5 gap-y-2 border border-warn/40 bg-warn/[0.04] p-4" style={{ backgroundImage: 'repeating-linear-gradient(135deg, rgba(251,191,36,0.05) 0 6px, transparent 6px 14px)' }}>
        <div><p className="font-mono text-[10px] uppercase tracking-wider text-warn">Estimate, upper bound</p><p className="mt-1 font-display text-4xl font-semibold tabular leading-none">up to {formatUsd(r.estimate.maxCostMicro, 4)}</p></div>
        <p className="min-w-[12rem] flex-1 text-xs leading-relaxed text-muted">{r.estimate.label}. Actual cost is usually lower and is recorded in the budget ledger.</p>
      </div>
      {rows.length > 0 && (
        <ul className="mt-4 space-y-2.5" aria-label="Agent allocation">
          {rows.map((a) => (
            <li key={a.agentId} className="grid grid-cols-[6rem_minmax(0,1fr)_auto] items-center gap-3">
              <span className="truncate text-[13px] text-text">{a.name}</span>
              <div className="relative h-2 bg-bg" role="img" aria-label={`${a.name}: up to ${formatUsd(a.maxCostMicro, 4)} of ${a.remainingBudgetMicro == null ? 'unlimited' : formatUsd(a.remainingBudgetMicro, 4)} remaining budget`}>
                                <div className={cn('absolute inset-y-0 left-0', a.sufficient ? 'bg-accent' : 'bg-danger')} style={{ width: `${(a.maxCostMicro / max) * 100}%`, backgroundImage: a.sufficient ? undefined : 'repeating-linear-gradient(135deg, #090C12 0 2px, transparent 2px 5px)' }} />
              </div>
              <span className="w-[11rem] text-right font-mono text-[11px] tabular text-muted">{formatUsd(a.maxCostMicro, 4)} <span className={a.sufficient ? 'text-ok' : 'text-danger'}>{a.sufficient ? 'fits' : 'exceeds'}</span><span className="block text-[10px]">{a.remainingBudgetMicro == null ? 'no agent cap' : `${formatUsd(a.remainingBudgetMicro, 4)} left`}</span></span>
            </li>
          ))}
          <li className="pl-[6.75rem] font-mono text-[10px] text-muted">bars are scaled to the largest upper-bound cost; "fits" means the agent's remaining budget covers it</li>
        </ul>
      )}
    </div>
  );
}

function Sequence({ r, onSelect }: { r: PreflightReport; onSelect: (id: string) => void }) {
  const groups = new Map<number, PreflightReport['expectedSequence']>();
  for (const s of r.expectedSequence) groups.set(s.parallelGroup, [...(groups.get(s.parallelGroup) ?? []), s]);
  const list = [...groups.entries()].sort((a, b) => a[0] - b[0]);
  if (list.length === 0) return null;
  return (
    <div>
      <p className="mono-label mb-2">Expected sequence</p>
      <ol className="relative space-y-2 pl-6 before:absolute before:bottom-2 before:left-[7px] before:top-2 before:w-px before:bg-border-strong">
        {list.map(([g, steps]) => (
          <li key={g} className="relative">
            <span aria-hidden className="absolute -left-6 top-1.5 size-[15px] border border-border-strong bg-bg text-center font-mono text-[9px] leading-[13px] text-muted">{g}</span>
            <div className="flex flex-wrap gap-2">
              {steps.map((s) => <button key={s.nodeId} type="button" onClick={() => onSelect(s.nodeId)} className="border border-border bg-surface px-2.5 py-1 text-left text-[13px] hover:border-accent/50">{s.label}{s.agentName && <span className="ml-1.5 font-mono text-[11px] text-muted">{s.agentName}</span>}</button>)}
            </div>
            {steps.length > 1 && <p className="mt-1 font-mono text-[10px] text-muted">these {steps.length} run in parallel</p>}
          </li>
        ))}
      </ol>
    </div>
  );
}

function Checkpoints({ r, onSelect }: { r: PreflightReport; onSelect: (id: string) => void }) {
  return (
    <div>
      <p className="mono-label mb-2">Approval checkpoints · {r.approvalCheckpoints.length}</p>
      {r.approvalCheckpoints.length === 0 ? <p className="text-[13px] text-muted">None. The run will not pause for a human.</p> : (
        <ul className="space-y-2">{r.approvalCheckpoints.map((c) => (
          <li key={c.nodeId} className="flex items-start gap-3 border border-warn/40 bg-warn/[0.04] p-3"><Hand aria-hidden size={15} className="mt-0.5 shrink-0 text-warn" />
            <div className="min-w-0"><p className="text-sm text-text">{c.title}</p><p className="font-mono text-[11px] text-muted">tool {c.tool} · the run pauses here until a human decides</p></div>
            <button type="button" onClick={() => onSelect(c.nodeId)} className="ml-auto shrink-0 font-mono text-[11px] text-accent hover:underline">show node</button></li>
        ))}</ul>
      )}
    </div>
  );
}
