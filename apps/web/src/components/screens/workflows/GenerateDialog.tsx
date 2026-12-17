'use client';
import * as React from 'react';
import { useRouter } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import { CircleAlert, Sparkles, TriangleAlert } from 'lucide-react';
import { Button, Dialog, DialogContent, Field, Input, Textarea, useToast } from '@/components/ui';
import { api, apiPost, isApiError } from '@/lib/api';
import { qk } from '@/lib/query';
import type { GraphIssue, WorkflowDraftResponse, WorkflowSaveResponse } from '@/lib/api-types';
import { errMsg } from '../_shared/kit';
import { GraphGlyph } from './GraphGlyph';

/** Natural-language generator: objective -> deterministic draft preview -> explicit human confirmation -> saved as a draft workflow (never run). */
export function GenerateDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const router = useRouter(); const qc = useQueryClient(); const { toast } = useToast();
  const [objective, setObjective] = React.useState('');
  const [draft, setDraft] = React.useState<WorkflowDraftResponse | null>(null);
  const [name, setName] = React.useState('');
  const [confirmed, setConfirmed] = React.useState(false);
  const [busy, setBusy] = React.useState<'gen' | 'save' | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  React.useEffect(() => { if (!open) { setDraft(null); setConfirmed(false); setError(null); setBusy(null); } }, [open]);

  const trimmed = objective.trim();
  const generate = async () => {
    setBusy('gen'); setError(null); setConfirmed(false);
    try {
      const d = await apiPost<WorkflowDraftResponse>('/workflows/generate', { objective: trimmed });
      setDraft(d); setName(trimmed.length > 70 ? `${trimmed.slice(0, 67)}...` : trimmed);
    } catch (e) { setDraft(null); setError(errMsg(e)); } finally { setBusy(null); }
  };
  const blocking = draft?.issues.filter((i) => i.severity === 'error') ?? [];
  const create = async () => {
    if (!draft) return;
    setBusy('save'); setError(null);
    try {
      const r = await api<WorkflowSaveResponse>('/workflows', { method: 'POST', body: { name: name.trim(), description: `Generated from objective: ${trimmed}`.slice(0, 1000), graph: draft.graph, note: 'Draft generated from a natural-language objective; reviewed and confirmed by a human.' } });
      await qc.invalidateQueries({ queryKey: qk.workflows });
      toast({ tone: 'ok', title: 'Draft workflow created', description: 'Nothing has run. Review it in the studio, then preflight and run when ready.' });
      onOpenChange(false); router.push(`/workflows/${r.workflow.id}`);
    } catch (e) {
      setError(isApiError(e) && e.code === 'WORKFLOW_INVALID' ? 'The server rejected the graph as invalid. Open the issues above and adjust the objective.' : errMsg(e));
    } finally { setBusy(null); }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="Generate a workflow" description="Describe what the team should achieve. You get a draft to review; nothing is saved or run until you confirm." className="w-[min(94vw,46rem)]">
        <form onSubmit={(e) => { e.preventDefault(); if (trimmed.length >= 8 && !busy) void generate(); }} className="space-y-4">
          <Field label="Objective" htmlFor="gen-objective" hint="For example: research competitor pricing and write a summary for leadership.">
            <Textarea id="gen-objective" rows={3} value={objective} maxLength={1000} onChange={(e) => { setObjective(e.target.value); }} placeholder="What should the agents accomplish?" />
          </Field>
          <div className="flex items-center gap-3">
            <Button type="submit" variant={draft ? 'secondary' : 'primary'} loading={busy === 'gen'} disabled={trimmed.length < 8}><Sparkles aria-hidden size={14} />{draft ? 'Regenerate draft' : 'Generate draft'}</Button>
            {trimmed.length > 0 && trimmed.length < 8 && <span className="text-xs text-muted">Add a little more detail (8+ characters).</span>}
          </div>
        </form>
        {error && <p role="alert" className="mt-4 border border-danger/40 bg-danger/[0.05] p-3 text-sm text-danger">{error}</p>}

        {draft && (
          <div className="mt-6 space-y-5 border-t border-border pt-5" aria-live="polite">
            <div>
              <p className="mono-label mb-2">Draft graph · {draft.graph.nodes.length} nodes · {draft.graph.edges.length} edges</p>
              <div className="border border-border bg-bg/70 p-2"><GraphGlyph graph={draft.graph} height={110} className="h-28 w-full" /></div>
              <ol className="mt-2 flex flex-wrap gap-x-4 gap-y-1 font-mono text-[11px] text-muted" aria-label="Stages">
                {draft.stages.map((s) => <li key={s.nodeId}><span className="text-text">{s.kind}</span> → {s.agentName ?? 'unassigned'}</li>)}
              </ol>
            </div>
            <div>
              <p className="mono-label mb-2">Rationale</p>
              <ul className="space-y-1.5 text-[13px] leading-relaxed text-text/90">{draft.rationale.map((r, i) => <li key={i} className="flex gap-2"><span aria-hidden className="mt-2 size-1 shrink-0 bg-accent" />{r}</li>)}</ul>
            </div>
            <div>
              <p className="mono-label mb-2">Validation</p>
              {draft.issues.length === 0 ? <p className="text-[13px] text-ok">No issues found by the server-side validator.</p> : (
                <ul className="space-y-1.5">{draft.issues.map((i, k) => <IssueRow key={k} i={i} />)}</ul>
              )}
            </div>
            <div className="space-y-4 border border-accent/40 bg-accent/[0.04] p-4">
              <Field label="Workflow name" htmlFor="gen-name"><Input id="gen-name" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} /></Field>
              <label className="flex cursor-pointer items-start gap-3 text-[13px] leading-relaxed text-text">
                <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} className="mt-1 size-4 accent-[#5EEAD4]" />
                <span>I have reviewed the draft and want to save it as a new draft workflow. I understand it will not run until I start it.</span>
              </label>
              <div className="flex flex-wrap items-center justify-end gap-2">
                <Button variant="ghost" onClick={() => onOpenChange(false)}>Discard</Button>
                <Button variant="primary" disabled={!confirmed || !name.trim() || blocking.length > 0} loading={busy === 'save'} onClick={() => void create()}>Create as draft workflow</Button>
              </div>
              {blocking.length > 0 && <p className="text-xs text-danger">This draft has blocking errors; refine the objective before creating it.</p>}
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

export function IssueRow({ i }: { i: GraphIssue }) {
  const err = i.severity === 'error';
  const Icon = err ? CircleAlert : TriangleAlert;
  return <li className={`flex items-start gap-2 text-[13px] ${err ? 'text-danger' : 'text-warn'}`}><Icon aria-hidden size={14} className="mt-0.5 shrink-0" /><span><span className="font-mono text-[10px] uppercase tracking-wider">{err ? 'Error' : 'Warning'} · {i.code}</span><span className="block text-text/90">{i.message}</span></span></li>;
}
