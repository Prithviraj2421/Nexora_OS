'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Ban, RotateCcw, Shuffle, Wallet } from 'lucide-react';
import { apiPost } from '@/lib/api';
import { Button, ConfirmDialog, Dialog, DialogContent, Field, Select, useToast } from '@/components/ui';
import { qk } from '@/lib/query';
import type { AgentDto, RunCancelResponse, RunResumeResponse, RunStepDto } from '@/lib/api-types';
import { errMessage } from '../ops/hooks';

type ResumeBody = { action?: 'auto' | 'retry' | 'reassign'; stepId?: string; agentId?: string };

export function useRunMutations(runId: string) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const refresh = () => { void qc.invalidateQueries({ queryKey: qk.runs }); void qc.invalidateQueries({ queryKey: qk.overview }); void qc.invalidateQueries({ queryKey: qk.approvals }); void qc.invalidateQueries({ queryKey: ['run-events', runId] }); };
  const cancel = useMutation<RunCancelResponse, unknown, string>({
    mutationFn: (reason) => apiPost(`/runs/${runId}/cancel`, { reason }),
    onSuccess: () => { toast({ tone: 'ok', title: 'Run cancelled', description: 'Reservations were settled or released.' }); refresh(); },
    onError: (e) => toast({ tone: 'danger', title: 'Could not cancel the run', description: errMessage(e) }),
  });
  const resume = useMutation<RunResumeResponse, unknown, ResumeBody>({
    mutationFn: (b) => apiPost(`/runs/${runId}/resume`, b),
    onSuccess: (r) => { toast({ tone: 'ok', title: r.action === 'budget_resumed' ? `Re-queued ${r.resumed} blocked step${r.resumed === 1 ? '' : 's'}` : `Step ${r.mode === 'retry' ? 'retry' : 'reassignment'} queued`, description: r.action === 'budget_resumed' ? r.note : undefined }); refresh(); },
    onError: (e) => toast({ tone: 'danger', title: 'Recovery was refused', description: errMessage(e) }),
  });
  return { cancel, resume };
}

export function CancelRunButton({ runId, runName }: { runId: string; runName: string }) {
  const [open, setOpen] = useState(false);
  const { cancel } = useRunMutations(runId);
  return (
    <>
      <Button variant="danger" size="sm" onClick={() => setOpen(true)}><Ban aria-hidden size={14} />Cancel run</Button>
      <ConfirmDialog open={open} onOpenChange={setOpen} destructive title="Cancel this run?" confirmLabel="Cancel run" cancelLabel="Keep running"
        description={<>“{runName}” stops where it is. Completed steps and their cost are kept; unspent reservations are released. A cancelled run cannot be resumed.</>}
        onConfirm={async () => { await cancel.mutateAsync('Cancelled by operator from Live Runs').catch(() => undefined); }} pending={cancel.isPending} />
    </>
  );
}

export function ResumeBudgetButton({ runId }: { runId: string }) {
  const { resume } = useRunMutations(runId);
  return <Button variant="primary" size="sm" loading={resume.isPending} onClick={() => resume.mutate({ action: 'auto' })}><Wallet aria-hidden size={14} />Resume blocked steps</Button>;
}

/** Retry the same agent, or reassign the failed step to another active agent. */
export function RecoverStep({ runId, step, agents }: { runId: string; step: RunStepDto; agents: AgentDto[] }) {
  const { resume } = useRunMutations(runId);
  const [open, setOpen] = useState(false);
  const [agentId, setAgentId] = useState('');
  const candidates = agents.filter((a) => a.status === 'active' && a.id !== step.agentId);
  return (
    <div className="flex flex-wrap gap-2">
      <Button size="sm" variant="primary" loading={resume.isPending && resume.variables?.action === 'retry'} onClick={() => resume.mutate({ action: 'retry', stepId: step.id })}><RotateCcw aria-hidden size={14} />Retry step</Button>
      <Button size="sm" variant="secondary" onClick={() => setOpen(true)}><Shuffle aria-hidden size={14} />Reassign…</Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent title="Reassign failed step" description={`Re-run “${step.label}” with a different agent. The agent's allowlist and budget still apply.`}>
          <Field label="Agent" htmlFor="reassign-agent"><Select id="reassign-agent" value={agentId} onValueChange={setAgentId} placeholder="Choose an agent" options={candidates.map((a) => ({ value: a.id, label: `${a.name} · ${a.role}` }))} /></Field>
          <div className="mt-6 flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
            <Button variant="primary" disabled={!agentId} loading={resume.isPending} onClick={() => resume.mutate({ action: 'reassign', stepId: step.id, agentId }, { onSuccess: () => setOpen(false) })}>Reassign and retry</Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export const BudgetLink = ({ children = 'Request a budget increase' }: { children?: React.ReactNode }) => <Link href="/budget#increase" className="text-accent underline underline-offset-2 hover:text-accent/80">{children}</Link>;
