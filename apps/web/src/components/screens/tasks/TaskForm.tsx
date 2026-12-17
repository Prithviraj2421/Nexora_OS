'use client';
import * as React from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Plus, Trash2 } from 'lucide-react';
import { Button, Field, Input, Select, Textarea, useToast } from '@/components/ui';
import { api } from '@/lib/api';
import { useApiQuery } from '@/hooks/useApi';
import { qk } from '@/lib/query';
import type { AgentDto, TaskDetailDto } from '@/lib/api-types';
import { FormBanner, Modal, Segmented, TagInput, fieldErrorsOf } from '../kit';
import { DependencyPicker } from './DependencyPicker';
import { PRIORITIES } from './meta';

interface Sub { title: string }

/** Task composer. AUTO routing: the task is created as a draft and the routing explanation is previewed on its detail panel (nothing is assigned until you accept). */
export function TaskFormDialog({ open, onOpenChange, onCreated }: { open: boolean; onOpenChange: (o: boolean) => void; onCreated: (t: TaskDetailDto, opts: { previewRouting: boolean }) => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const agents = useApiQuery<{ items: AgentDto[] }>(qk.agents, '/agents', { includeArchived: true });
  const [title, setTitle] = React.useState('');
  const [objective, setObjective] = React.useState('');
  const [priority, setPriority] = React.useState<(typeof PRIORITIES)[number]>('medium');
  const [deadline, setDeadline] = React.useState('');
  const [routing, setRouting] = React.useState<'manual' | 'auto'>('auto');
  const [agentId, setAgentId] = React.useState('');
  const [caps, setCaps] = React.useState<string[]>([]);
  const [deliverables, setDeliverables] = React.useState<string[]>([]);
  const [deps, setDeps] = React.useState<string[]>([]);
  const [subs, setSubs] = React.useState<Sub[]>([]);
  const [errors, setErrors] = React.useState<Record<string, string>>({});
  const [form, setForm] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    if (!open) return;
    setTitle(''); setObjective(''); setPriority('medium'); setDeadline(''); setRouting('auto'); setAgentId(''); setCaps([]); setDeliverables([]); setDeps([]); setSubs([]); setErrors({}); setForm(null);
  }, [open]);
  const clear = (k: string) => setErrors((e) => { const { [k]: _x, ...r } = e; return r; });
  const usable = (agents.data?.items ?? []).filter((a) => a.status === 'active');
  const capSuggestions = React.useMemo(() => [...new Set(usable.flatMap((a) => a.capabilityTags))].sort(), [usable]);

  const submit = async (ev: React.FormEvent) => {
    ev.preventDefault();
    const v: Record<string, string> = {};
    if (!title.trim()) v.title = 'Title is required'; else if (title.length > 160) v.title = 'Title must be 160 characters or fewer';
    if (!objective.trim()) v.objective = 'Describe the objective'; else if (objective.length > 4000) v.objective = 'Objective must be 4000 characters or fewer';
    if (routing === 'manual' && !agentId) v.assignedAgentId = 'Pick an agent, or switch to automatic routing';
    if (deadline && Number.isNaN(new Date(deadline).getTime())) v.deadline = 'Enter a valid date and time';
    if (subs.some((s) => !s.title.trim())) v.subtasks = 'Subtasks need a title, or remove the empty rows';
    if (Object.keys(v).length) { setErrors(v); setForm('Fix the highlighted fields and create again.'); return; }
    setBusy(true); setForm(null);
    try {
      const body = {
        title: title.trim(), objective: objective.trim(), priority, deadline: deadline ? new Date(deadline).toISOString() : null, routing,
        assignedAgentId: routing === 'manual' ? agentId : null, requiredCapabilities: caps, expectedDeliverables: deliverables, dependsOn: deps,
        subtasks: subs.map((s) => ({ title: s.title.trim() })),
      };
      const t = await api<TaskDetailDto>('/tasks', { method: 'POST', body });
      void qc.invalidateQueries({ queryKey: qk.tasks }); void qc.invalidateQueries({ queryKey: qk.overview });
      toast({ tone: 'ok', title: 'Task created', description: t.title });
      onCreated(t, { previewRouting: routing === 'auto' }); onOpenChange(false);
    } catch (e) {
      const r = fieldErrorsOf(e, { dependsOn: 'dependsOn' });
      const code = (e as { code?: string }).code;
      if (code === 'DEPENDENCY_CYCLE') r.fields.dependsOn = `Those dependencies form a cycle. ${(e as Error).message}`;
      if (code === 'TASK_INVALID') r.fields[/agent/i.test((e as Error).message) ? 'assignedAgentId' : 'dependsOn'] = (e as Error).message;
      setErrors(r.fields); setForm(Object.keys(r.fields).length ? 'The server rejected some fields. See the messages below.' : r.form);
    } finally { setBusy(false); }
  };

  return (
    <Modal open={open} onOpenChange={onOpenChange} wide title="New task" description="A task is a unit of work with an owner and a lifecycle. Pick the agent yourself, or let capability-scored routing explain a choice."
      footer={<><Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button><Button variant="primary" type="submit" form="task-form" loading={busy}>{routing === 'auto' ? 'Create and preview routing' : 'Create task'}</Button></>}>
      <form id="task-form" onSubmit={submit} noValidate className="space-y-5">
        <FormBanner message={form} />
        <Field label="Title" htmlFor="tk-title" error={errors.title}><Input id="tk-title" value={title} autoFocus onChange={(e) => { setTitle(e.target.value); clear('title'); }} aria-invalid={!!errors.title} /></Field>
        <Field label="Objective" htmlFor="tk-obj" error={errors.objective} hint={`${objective.length}/4000. State the outcome, not the steps.`}><Textarea id="tk-obj" rows={4} value={objective} onChange={(e) => { setObjective(e.target.value); clear('objective'); }} aria-invalid={!!errors.objective} /></Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Priority" htmlFor="tk-prio" error={errors.priority}><Select id="tk-prio" value={priority} onValueChange={(v) => setPriority(v as typeof priority)} options={PRIORITIES.map((p) => ({ value: p, label: p[0]!.toUpperCase() + p.slice(1) }))} /></Field>
          <Field label="Deadline" htmlFor="tk-dl" error={errors.deadline} hint="Optional, in your local time"><Input id="tk-dl" type="datetime-local" value={deadline} onChange={(e) => { setDeadline(e.target.value); clear('deadline'); }} className="font-mono" aria-invalid={!!errors.deadline} /></Field>
        </div>
        <div>
          <div className="mono-label mb-1.5">Assignment</div>
          <Segmented<'manual' | 'auto'> label="Routing mode" value={routing} onChange={(v) => { setRouting(v); clear('assignedAgentId'); }} options={[{ value: 'auto', label: 'Auto-route' }, { value: 'manual', label: 'Pick agent' }]} />
          <div className="mt-3">
            {routing === 'manual' ? (
              <Field label="Agent" htmlFor="tk-agent" error={errors.assignedAgentId}>
                <Select id="tk-agent" value={agentId} onValueChange={(v) => { setAgentId(v); clear('assignedAgentId'); }} placeholder={agents.isPending ? 'Loading agents…' : 'Choose an active agent'} options={usable.map((a) => ({ value: a.id, label: `${a.name} · ${a.role}` }))} />
              </Field>
            ) : (
              <p className="border-l-2 border-accent-2/60 pl-3 text-xs leading-relaxed text-muted">Routing scores every active agent on capability tags, keywords, workload, budget headroom and tool permissions. After you create the task, the ranked explanation is shown and you decide whether to assign it.</p>
            )}
          </div>
        </div>
        <Field label="Required capabilities" htmlFor="tk-caps" hint="Optional. These weigh most in routing (40%).">
          <TagInput id="tk-caps" value={caps} onChange={setCaps} placeholder="competitive_analysis" suggestions={capSuggestions} normalize={(s) => s.toLowerCase().replace(/[\s-]+/g, '_')} />
        </Field>
        <Field label="Expected deliverables" htmlFor="tk-del" hint="Up to 10. Enter to add each one.">
          <TagInput id="tk-del" value={deliverables} onChange={setDeliverables} max={10} maxLen={200} placeholder="Five-line summary" />
        </Field>
        <div>
          <div className="mono-label mb-1.5">Dependencies</div>
          <DependencyPicker id="tk-deps" value={deps} onChange={(v) => { setDeps(v); clear('dependsOn'); }} error={errors.dependsOn} />
        </div>
        <fieldset>
          <legend className="mono-label mb-1.5">Subtasks</legend>
          <div className="space-y-2">
            {subs.map((s, i) => (
              <div key={i} className="flex items-center gap-2">
                <Input aria-label={`Subtask ${i + 1} title`} value={s.title} placeholder="Subtask title" onChange={(e) => { setSubs((x) => x.map((y, j) => (j === i ? { title: e.target.value } : y))); clear('subtasks'); }} />
                <Button variant="ghost" size="sm" aria-label={`Remove subtask ${i + 1}`} onClick={() => setSubs((x) => x.filter((_, j) => j !== i))}><Trash2 aria-hidden size={14} /></Button>
              </div>
            ))}
            <Button size="sm" variant="secondary" onClick={() => setSubs((x) => [...x, { title: '' }])}><Plus aria-hidden size={13} />Add subtask</Button>
            {errors.subtasks && <p role="alert" className="text-xs text-danger">{errors.subtasks}</p>}
          </div>
        </fieldset>
      </form>
    </Modal>
  );
}
