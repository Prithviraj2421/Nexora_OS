'use client';
import { useRef, useState } from 'react';
import Link from 'next/link';
import { useMutation, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { Ban, CircleCheck, CircleX, MessageSquareWarning, TriangleAlert } from 'lucide-react';
import { apiPost, isApiError } from '@/lib/api';
import { Button, ConfirmDialog, PanelFrame, StatusPill, Textarea, useToast } from '@/components/ui';
import { qk } from '@/lib/query';
import { usd } from '@/lib/format';
import type { ApprovalDecisionRequest, ApprovalDecisionResponse, ApprovalDto } from '@/lib/api-types';

type Decision = ApprovalDecisionRequest['decision'];
const STATUS_FOR: Record<Decision, ApprovalDto['status']> = { approve: 'approved', reject: 'rejected', request_changes: 'changes_requested', cancel_run: 'cancelled' };
/** Only these decisions are applied optimistically: they can never start execution, so showing them early is safe. Approve always waits for the server. */
const OPTIMISTIC: Decision[] = ['reject', 'request_changes', 'cancel_run'];

type Snapshot = Array<[readonly unknown[], unknown]>;
function patchCaches(qc: QueryClient, id: string, status: ApprovalDto['status']): Snapshot {
  const snap: Snapshot = qc.getQueriesData({ queryKey: qk.approvals }) as Snapshot;
  qc.setQueriesData({ queryKey: qk.approvals }, (old: unknown) => {
    if (!old || typeof old !== 'object') return old;
    const o = old as { id?: string; items?: ApprovalDto[] };
    if (o.id === id) return { ...o, status };
    if (Array.isArray(o.items)) return { ...o, items: o.items.map((x) => (x.id === id ? { ...x, status } : x)) };
    return old;
  });
  return snap;
}

const describe = (r: ApprovalDecisionResponse): string => (r.action === 'resume_enqueued' ? (r.outcome === 'approved' ? 'The run was re-queued. The approved action executes in the worker.' : r.outcome === 'rejected' ? 'Rejected: the action will never run. The run records the rejection and stops.' : 'Changes requested: the action did not run and your comment is recorded.') : DESCRIBE[r.action]);
const DESCRIBE: Record<ApprovalDecisionResponse['action'], string> = {
  resume_enqueued: '',
  run_cancelled: 'The run was cancelled and its reservations released.',
  budget_increase_applied: 'The new limit is in force and blocked runs were re-queued.',
  noop: 'Decision recorded.',
};

export function DecisionPanel({ a, expired, onReload }: { a: ApprovalDto; expired: boolean; onReload: () => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [comment, setComment] = useState('');
  const [reviewed, setReviewed] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [problem, setProblem] = useState<{ title: string; body: string; tone: 'danger' | 'warn' } | null>(null);
  const [done, setDone] = useState<ApprovalDecisionResponse | null>(null);
  const snapshot = useRef<Snapshot>([]);
  const needsAck = a.riskLevel === 'high' || a.riskLevel === 'critical';
  const pending = a.status === 'pending' && !expired;

  const m = useMutation<ApprovalDecisionResponse, unknown, Decision>({
    mutationFn: (decision) => apiPost(`/approvals/${a.id}/decision`, { decision, actionHash: a.actionHash, ...(comment.trim() ? { comment: comment.trim() } : {}) } satisfies ApprovalDecisionRequest),
    onMutate: (decision) => { setProblem(null); if (OPTIMISTIC.includes(decision)) snapshot.current = patchCaches(qc, a.id, STATUS_FOR[decision]); },
    onError: (e, decision) => {
      if (OPTIMISTIC.includes(decision)) for (const [k, v] of snapshot.current) qc.setQueryData(k, v);
      if (isApiError(e) && e.code === 'HASH_MISMATCH') setProblem({ tone: 'danger', title: 'This request changed after you opened it', body: 'The action hash no longer matches, so the server refused your decision and nothing was approved, rejected or run. Reload to review the current parameters, then decide again.' });
      else if (isApiError(e) && (e.code === 'APPROVAL_NOT_PENDING' || e.code === 'APPROVAL_EXPIRED')) { setProblem({ tone: 'warn', title: e.code === 'APPROVAL_EXPIRED' ? 'This approval expired' : 'Someone already decided this', body: `${e.message} The page is refreshing with the recorded outcome.` }); onReload(); }
      else toast({ tone: 'danger', title: 'Decision was not recorded', description: e instanceof Error ? e.message : 'Unexpected error' });
    },
    onSuccess: (r) => {
      setDone(r);
      qc.setQueriesData({ queryKey: qk.approvals }, (old: unknown) => { const o = old as { id?: string } | undefined; return o && o.id === a.id ? r.approval : old; });
      toast({ tone: r.outcome === 'approved' ? 'ok' : 'info', title: `${r.outcome === 'changes_requested' ? 'Changes requested' : r.outcome[0]!.toUpperCase() + r.outcome.slice(1)}`, description: describe(r) });
    },
    onSettled: () => { for (const k of [qk.approvals, qk.runs, qk.overview, qk.budgets, qk.tasks]) void qc.invalidateQueries({ queryKey: k }); },
  });
  const busy = m.isPending ? m.variables : null;

  if (a.status !== 'pending' || done) {
    const r = done?.approval ?? a;
    return (
      <PanelFrame label="Decision record" id="decision">
        <div className="space-y-3">
          <StatusPill domain="approval" status={r.status} />
          {r.decidedBy && <p className="text-sm">Decided by <span className="font-mono">{r.decidedBy}</span>{r.decidedAt && <> on <time dateTime={r.decidedAt}>{new Date(r.decidedAt).toLocaleString('en-GB')}</time></>}.</p>}
          {r.decisionComment && <blockquote className="border-l-2 border-accent-2/50 pl-3 text-sm text-text/90">{r.decisionComment}</blockquote>}
          {done && <p role="status" className="text-sm text-muted">{describe(done)}</p>}
          {done?.budget && <p className="font-mono text-xs text-ok">{done.budget.name} limit is now {usd(done.budget.limitMicro)}</p>}
          {done?.applyError && <p role="alert" className="border border-warn/40 bg-warn/5 p-2 text-xs text-warn">Decision recorded, but the increase was not applied: {done.applyError.message}</p>}
          {done?.resumedRuns && done.resumedRuns.length > 0 && <p className="text-xs text-muted">Re-queued {done.resumedRuns.reduce((n, x) => n + x.resumed, 0)} blocked step(s).</p>}
          {r.consumedAt && <p className="font-mono text-[11px] text-muted">approval consumed by execution at {new Date(r.consumedAt).toLocaleTimeString('en-GB')}</p>}
          {r.runId && <Button asChild variant="secondary" size="sm"><Link href={`/runs/${r.runId}`}>Follow the run</Link></Button>}
        </div>
      </PanelFrame>
    );
  }
  if (expired) return <PanelFrame label="Decision" id="decision"><p role="status" className="text-sm text-muted">This approval has passed its expiry. The server will refuse a decision; reload to see its final state.</p><Button className="mt-3" size="sm" variant="secondary" onClick={onReload}>Reload</Button></PanelFrame>;

  const blocked = !!busy || (needsAck && !reviewed);
  const changesNeedComment = comment.trim().length === 0;
  return (
    <PanelFrame label="Your decision" id="decision" className="scroll-mt-24">
      <div className="space-y-4">
        {problem && (
          <div role="alert" className={`space-y-2 border p-3 ${problem.tone === 'danger' ? 'border-danger/50 bg-danger/[0.06]' : 'border-warn/50 bg-warn/[0.06]'}`}>
            <p className={`flex items-center gap-2 text-sm font-medium ${problem.tone === 'danger' ? 'text-danger' : 'text-warn'}`}><TriangleAlert aria-hidden size={15} />{problem.title}</p>
            <p className="text-xs leading-relaxed text-text/80">{problem.body}</p>
            <Button size="sm" variant="secondary" onClick={() => { setProblem(null); setReviewed(false); onReload(); }}>Reload approval</Button>
          </div>
        )}
        <div className="space-y-1.5">
          <label htmlFor="decision-comment" className="mono-label block">Comment {changesNeedComment ? '(required to request changes)' : ''}</label>
          <Textarea id="decision-comment" rows={3} maxLength={1000} value={comment} onChange={(e) => setComment(e.target.value)} placeholder="Why this decision? Recorded in the audit log." />
        </div>
        {needsAck && (
          <label className="flex cursor-pointer items-start gap-2.5 text-sm text-text/90">
            <input type="checkbox" checked={reviewed} onChange={(e) => setReviewed(e.target.checked)} className="mt-1 size-4 accent-[#5eead4]" />
            <span>I reviewed the preview and exact parameters. This is a <strong className="font-medium">{a.riskLevel}-risk</strong> action.</span>
          </label>
        )}
        <div className="grid gap-2 sm:grid-cols-2 min-[1760px]:grid-cols-1">
          <Button variant="primary" size="lg" disabled={blocked} loading={busy === 'approve'} onClick={() => m.mutate('approve')}><CircleCheck aria-hidden size={16} />Approve</Button>
          <Button variant="danger" size="lg" disabled={!!busy} loading={busy === 'reject'} onClick={() => m.mutate('reject')}><CircleX aria-hidden size={16} />Reject</Button>
          <Button variant="secondary" disabled={!!busy || changesNeedComment} loading={busy === 'request_changes'} onClick={() => m.mutate('request_changes')}><MessageSquareWarning aria-hidden size={15} />Request changes</Button>
          {a.runId && <Button variant="ghost" disabled={!!busy} loading={busy === 'cancel_run'} onClick={() => setConfirmCancel(true)} className="text-danger hover:text-danger"><Ban aria-hidden size={15} />Cancel run</Button>}
        </div>
        <p className="text-xs leading-relaxed text-muted">{a.kind === 'budget_increase' ? 'Approving applies the new limit and re-queues runs that were paused on budget. ' : 'Approving lets the paused step run exactly this action once. '}Rejecting means it never runs.</p>
      </div>
      <ConfirmDialog open={confirmCancel} onOpenChange={setConfirmCancel} destructive title="Cancel the whole run?" confirmLabel="Cancel run"
        description={<>This rejects the request and cancels “{a.runName ?? 'the run'}”. Completed work is kept; it cannot be resumed.</>}
        onConfirm={async () => { await m.mutateAsync('cancel_run').catch(() => undefined); }} />
    </PanelFrame>
  );
}
