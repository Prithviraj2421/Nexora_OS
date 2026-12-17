'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ShieldCheck } from 'lucide-react';
import { usdToMicro } from '@nexora/contracts';
import { apiPost } from '@/lib/api';
import { Button, Field, Input, PanelFrame, Select, Textarea, useToast } from '@/components/ui';
import { qk } from '@/lib/query';
import { usd, relativeTime } from '@/lib/format';
import type { ApprovalDto, BudgetsResponse, IncreaseRequest } from '@/lib/api-types';
import { errMessage } from '../ops/hooks';

const AMOUNT = /^\d{1,7}(\.\d{1,6})?$/;

export function IncreaseRequestForm({ data, presetBudgetId }: { data: BudgetsResponse; presetBudgetId?: string }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [budgetId, setBudgetId] = useState(presetBudgetId ?? '');
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [touched, setTouched] = useState(false);
  const [last, setLast] = useState<ApprovalDto | null>(null);
  const b = data.budgets.find((x) => x.id === budgetId);
  const valid = AMOUNT.test(amount.trim());
  const newLimit = valid ? usdToMicro(amount.trim()) : null;
  const err = !touched ? undefined : !valid ? 'Enter a dollar amount such as 5 or 2.50 (up to 6 decimals).' : b && newLimit! <= b.limitMicro ? `The new limit must exceed the current ${usd(b.limitMicro, 2)}.` : b && newLimit! < b.settledMicro + b.reservedMicro ? 'The new limit is below what is already committed.' : undefined;
  const m = useMutation<{ approval: ApprovalDto }, unknown, IncreaseRequest>({
    mutationFn: (body) => apiPost('/budgets/increase-requests', body),
    onSuccess: (r) => { toast({ tone: 'ok', title: 'Approval requested', description: 'The limit stays unchanged until you approve it in the Approval Center.' }); setAmount(''); setReason(''); setTouched(false); void qc.invalidateQueries({ queryKey: qk.budgets }); void qc.invalidateQueries({ queryKey: qk.approvals }); void qc.invalidateQueries({ queryKey: qk.overview }); setLast(r.approval); },
    onError: (e) => toast({ tone: 'danger', title: 'Request was not created', description: errMessage(e) }),
  });
  const submit = (e: React.FormEvent) => {
    e.preventDefault(); setTouched(true);
    if (!b || !valid || err || reason.trim().length < 3) return;
    m.mutate({ budgetId: b.id, newLimitMicro: newLimit!, reason: reason.trim() });
  };
  const sorted = [...data.budgets].sort((a, b) => b.percentUsed - a.percentUsed);
  return (
    <PanelFrame label="Request a budget increase" id="increase" className="scroll-mt-24">
      <form onSubmit={submit} className="space-y-4" noValidate>
        <p className="flex items-start gap-2 text-xs leading-relaxed text-muted"><ShieldCheck aria-hidden size={14} className="mt-0.5 shrink-0 text-accent" />A budget never raises itself. This creates an approval request; the limit changes only after a person approves it, then blocked runs are re-queued.</p>
        <Field label="Budget" htmlFor="inc-budget"><Select id="inc-budget" value={budgetId} onValueChange={setBudgetId} placeholder="Choose a budget" options={sorted.map((x) => ({ value: x.id, label: `${x.name} · ${x.percentUsed}% used` }))} /></Field>
        {b && <p className="font-mono text-[11px] text-muted">Current limit {usd(b.limitMicro, 4)} · committed {usd(b.settledMicro + b.reservedMicro)} · {usd(b.remainingMicro)} left</p>}
        <Field label="New limit (USD)" htmlFor="inc-amount" error={err}><Input id="inc-amount" inputMode="decimal" autoComplete="off" value={amount} aria-invalid={!!err} onChange={(e) => setAmount(e.target.value)} onBlur={() => setTouched(true)} placeholder="e.g. 0.05" /></Field>
        <Field label="Reason" htmlFor="inc-reason" error={touched && reason.trim().length < 3 ? 'Say why this budget needs more room.' : undefined}><Textarea id="inc-reason" rows={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="What is blocked, and why is the extra spend worth it?" /></Field>
        <Button type="submit" variant="primary" loading={m.isPending} disabled={!budgetId}>Request approval</Button>
        {last && <p role="status" className="border border-ok/40 bg-ok/[0.05] p-2.5 text-xs">Created for {usd(last.proposedParams.newLimitMicro as number)}. <Link href={`/approvals/${last.id}`} className="text-accent underline underline-offset-2">Review it in the Approval Center</Link> ({relativeTime(last.createdAt)}).</p>}
      </form>
      {data.pendingIncreaseRequests.length > 0 && (
        <div className="mt-5 border-t border-border pt-4">
          <p className="mono-label mb-2">Waiting for approval · {data.pendingIncreaseRequests.length}</p>
          <ul className="space-y-2">{data.pendingIncreaseRequests.map((p) => <li key={p.id} className="text-xs"><Link href={`/approvals/${p.id}`} className="text-accent hover:underline">{p.title}</Link><span className="ml-2 font-mono text-muted">{relativeTime(p.createdAt)}</span></li>)}</ul>
        </div>
      )}
    </PanelFrame>
  );
}
