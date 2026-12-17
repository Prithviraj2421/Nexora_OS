'use client';

import { useMemo, type ReactNode } from 'react';
import { RISK_CATEGORIES, RISK_LEVELS, formatUsd, type GraphIssue, type ReplayState } from '@nexora/contracts';
import { Glyph } from './nodes';
import { JsonField, NumberField, SelectField, TagField, TextArea, TextField, Field, inputCls } from './fields';
import { NODE_META, STEP_STATUS_COLOR, STEP_STATUS_LABEL, nodeDisplayName } from './nodeMeta';
import type { NodeDataOf, StudioAgent, StudioNode, StudioTool } from './types';

export interface InspectorProps {
  node: StudioNode | null;
  nodes: StudioNode[];
  agents: StudioAgent[];
  tools: StudioTool[];
  readOnly: boolean;
  issues: GraphIssue[];
  replay: ReplayState | null;
  onUpdate: (id: string, patch: { label?: string; config?: Record<string, unknown> }) => void;
  onDelete?: (id: string) => void;
  onDuplicate?: (id: string) => void;
}

const Section = ({ title, children }: { title: string; children: ReactNode }) => (
  <section className="flex flex-col gap-3 border-t border-border pt-3 first:border-t-0 first:pt-0"><h4 className="font-mono text-[10px] uppercase tracking-wider text-accent/80">{title}</h4>{children}</section>
);

export function NodeInspector({ node, nodes, agents, tools, readOnly, issues, replay, onUpdate, onDelete, onDuplicate }: InspectorProps) {
  const agentOptions = useMemo(() => agents.map((a) => ({ value: a.id, label: `${a.name}${a.role ? ` — ${a.role}` : ''}${a.status !== 'active' ? ` (${a.status})` : ''}`, disabled: a.status !== 'active' })), [agents]);
  const toolOptions = useMemo(() => tools.map((t) => ({ value: t.name, label: `${t.name}${t.requiresApproval ? ' · needs approval' : ''}${t.risk ? ` · ${t.risk}` : ''}` })), [tools]);
  const capSuggestions = useMemo(() => [...new Set(agents.flatMap((a) => a.capabilityTags))].sort(), [agents]);

  if (!node) return <div className="p-4 text-xs text-muted">{readOnly ? 'Select a step to inspect its status, agent, cost and configuration.' : 'Select a node to edit its configuration. Drag node types from the palette onto the canvas, then connect the handles.'}</div>;

  const meta = NODE_META[node.type];
  const cfg = node.data.config as Record<string, unknown>;
  const upd = (patch: Record<string, unknown>) => onUpdate(node.id, { config: { ...cfg, ...patch } });
  const stepId = replay?.nodeToStep[node.id]; const step = stepId ? replay?.steps[stepId] : undefined;
  const nodeIssues = issues.filter((i) => i.nodeId === node.id);
  const startVars = nodes.flatMap((n) => (n.type === 'start' ? (n.data.config as NodeDataOf<'start'>).inputVariables.map((v) => v.name) : []));
  const others = nodes.filter((n) => n.id !== node.id);
  const unknownAgent = (id: unknown) => typeof id === 'string' && id !== '' && !agents.some((a) => a.id === id);

  const agentSelect = (key: string, label: string, nullable: boolean) => {
    const v = (cfg[key] as string | null | undefined) ?? '';
    return (
      <SelectField label={label} value={v} onChange={(x) => upd({ [key]: x === '' ? (nullable ? null : '') : x })}
        options={[{ value: '', label: nullable ? '— none —' : '— choose an agent —' }, ...(unknownAgent(v) ? [{ value: v, label: `Unknown agent (${v.slice(0, 8)})` }] : []), ...agentOptions]} />
    );
  };

  const form = (() => {
    switch (node.type) {
      case 'start': {
        const c = cfg as NodeDataOf<'start'>;
        return (
          <Section title="Run inputs">
            {c.inputVariables.map((v, i) => (
              <div key={i} className="flex flex-col gap-2 rounded-sm border border-border p-2">
                <div className="grid grid-cols-[1fr_auto] items-end gap-2">
                  <TextField label="Variable name" value={v.name} onChange={(x) => upd({ inputVariables: c.inputVariables.map((y, j) => (j === i ? { ...y, name: x.replace(/[^A-Za-z0-9_]/g, '_') } : y)) })} />
                  <label className="flex items-center gap-1.5 pb-1.5 text-xs text-muted"><input type="checkbox" checked={v.required} onChange={(e) => upd({ inputVariables: c.inputVariables.map((y, j) => (j === i ? { ...y, required: e.target.checked } : y)) })} />required</label>
                </div>
                <TextField label="Description" value={v.description ?? ''} onChange={(x) => upd({ inputVariables: c.inputVariables.map((y, j) => (j === i ? { ...y, description: x || undefined } : y)) })} />
                <TextField label="Default" value={v.default ?? ''} onChange={(x) => upd({ inputVariables: c.inputVariables.map((y, j) => (j === i ? { ...y, default: x || undefined } : y)) })} />
                <button type="button" className="self-start font-mono text-[11px] text-danger hover:underline" onClick={() => upd({ inputVariables: c.inputVariables.filter((_, j) => j !== i) })}>Remove variable</button>
              </div>
            ))}
            <button type="button" className="self-start rounded-sm border border-border px-2 py-1 font-mono text-[11px] text-text hover:bg-elevated" onClick={() => upd({ inputVariables: [...c.inputVariables, { name: `var_${c.inputVariables.length + 1}`, required: true }] })}>+ Add variable</button>
          </Section>
        );
      }
      case 'agent_task': {
        const c = cfg as NodeDataOf<'agent_task'>;
        const hints = [...startVars.map((v) => `{{input.${v}}}`), ...others.filter((n) => n.type === 'agent_task').map((n) => `{{steps.${n.id}.text}}`)];
        return (<>
          <Section title="Assignment">
            <SelectField label="Routing" value={c.routing} onChange={(x) => upd({ routing: x })} options={[{ value: 'manual', label: 'Manual — fixed agent' }, { value: 'auto', label: 'Auto — manager routes by capability' }]} />
            {c.routing === 'manual' ? agentSelect('agentId', 'Agent', true)
              : <TagField label="Required capabilities" value={c.requiredCapabilities} onChange={(v) => upd({ requiredCapabilities: v })} suggestions={capSuggestions} hint="The router scores active agents by these tags; routing is deterministic and explainable." />}
          </Section>
          <Section title="Task">
            <TextField label="Title" value={c.title} maxLength={160} onChange={(v) => upd({ title: v })} />
            <TextArea label="Instructions" value={c.instructions} maxLength={4000} rows={7} onChange={(v) => upd({ instructions: v })}
              hint={<>Use <code className="font-mono text-accent">{'{{input.x}}'}</code> for run inputs and <code className="font-mono text-accent">{'{{steps.nodeId.text}}'}</code> for earlier results. Treated as data, never as permissions.</>} />
            {hints.length > 0 && !readOnly && (
              <div className="flex flex-wrap gap-1" aria-label="Insert variable">
                {hints.map((h) => <button key={h} type="button" onClick={() => upd({ instructions: `${c.instructions}${c.instructions && !c.instructions.endsWith(' ') ? ' ' : ''}${h}` })} className="rounded-sm border border-border bg-bg/70 px-1.5 py-0.5 font-mono text-[10px] text-muted hover:text-accent">{h}</button>)}
              </div>
            )}
            <TextField label="Expected deliverable" value={c.expectedDeliverable ?? ''} maxLength={500} onChange={(v) => upd({ expectedDeliverable: v || undefined })} />
            <NumberField label="Max iterations" value={c.maxIterations} min={1} max={12} onChange={(v) => upd({ maxIterations: v })} hint="1–12; empty uses the agent default." />
          </Section>
        </>);
      }
      case 'parallel': return <Section title="Concurrency"><NumberField label="Max concurrency" value={(cfg as NodeDataOf<'parallel'>).maxConcurrency} min={1} max={8} onChange={(v) => upd({ maxConcurrency: v ?? 1 })} hint="Branches run at most this many at a time (agent limits still apply)." /></Section>;
      case 'conditional': {
        const c = (cfg as NodeDataOf<'conditional'>).condition;
        const setC = (patch: Record<string, unknown>) => upd({ condition: { ...c, ...patch } });
        const valType = typeof c.value === 'number' ? 'number' : typeof c.value === 'boolean' ? 'boolean' : 'string';
        return (
          <Section title="Condition (true / false)">
            <SelectField label="Read value from" value={c.source} onChange={(x) => setC({ source: x, ref: '' })} options={[{ value: 'variable', label: 'Run input variable' }, { value: 'step_output', label: 'Output of an earlier node' }]} />
            {c.source === 'step_output'
              ? <SelectField label="Node" value={c.ref} onChange={(x) => setC({ ref: x })} options={[{ value: '', label: '— choose a node —' }, ...others.filter((n) => n.type !== 'end').map((n) => ({ value: n.id, label: `${nodeDisplayName({ id: n.id, type: n.type, label: n.data.label, data: n.data.config as { title?: unknown } })} (${n.id})` }))]} />
              : <TextField label="Variable" value={c.ref} onChange={(x) => setC({ ref: x })} placeholder="e.g. competitor" hint={startVars.length ? `Declared on Start: ${startVars.join(', ')}` : 'No variables declared on the Start node.'} />}
            {c.source === 'step_output' && <TextField label="Path in output (optional)" value={c.path ?? ''} onChange={(x) => setC({ path: x || undefined })} placeholder="data.sentiment" />}
            <SelectField label="Operator" value={c.op} onChange={(x) => setC({ op: x })} options={[{ value: 'eq', label: 'equals' }, { value: 'neq', label: 'does not equal' }, { value: 'contains', label: 'contains' }, { value: 'gt', label: 'greater than' }, { value: 'lt', label: 'less than' }, { value: 'exists', label: 'exists' }]} />
            {c.op !== 'exists' && (
              <div className="grid grid-cols-[92px_1fr] gap-2">
                <SelectField label="Type" value={valType} onChange={(t) => setC({ value: t === 'number' ? Number(c.value) || 0 : t === 'boolean' ? c.value === true || c.value === 'true' : String(c.value ?? '') })} options={[{ value: 'string', label: 'text' }, { value: 'number', label: 'number' }, { value: 'boolean', label: 'boolean' }]} />
                {valType === 'boolean'
                  ? <SelectField label="Value" value={String(c.value === true)} onChange={(x) => setC({ value: x === 'true' })} options={[{ value: 'true', label: 'true' }, { value: 'false', label: 'false' }]} />
                  : <TextField label="Value" value={c.value === undefined ? '' : String(c.value)} onChange={(x) => setC({ value: valType === 'number' ? (x === '' ? undefined : Number(x)) : x })} />}
              </div>
            )}
            <p className="text-[11px] text-muted">Connect the <span className="text-ok">TRUE</span> and <span className="text-danger">FALSE</span> outputs; both are required.</p>
          </Section>
        );
      }
      case 'tool_action': {
        const c = cfg as NodeDataOf<'tool_action'>; const tool = tools.find((t) => t.name === c.toolName);
        return (
          <Section title="Tool call">
            {agentSelect('agentId', 'Executing agent', false)}
            <SelectField label="Tool" value={c.toolName} onChange={(x) => upd({ toolName: x })} options={[{ value: '', label: '— choose a tool —' }, ...(c.toolName && !tool ? [{ value: c.toolName, label: `${c.toolName} (unknown)` }] : []), ...toolOptions]} />
            {tool && <p className="text-[11px] text-muted">{tool.description}{tool.requiresApproval ? ' Sensitive: execution is gated by the policy engine and cannot run without an approved, hash-matching approval.' : ''}</p>}
            <JsonField key={node.id} label="Input (JSON)" value={c.input} onChange={(v) => upd({ input: v })} hint="Validated against the tool schema on the server; the agent's allowlist always applies." />
          </Section>
        );
      }
      case 'memory_action': {
        const c = cfg as NodeDataOf<'memory_action'>;
        return (
          <Section title="Memory">
            {agentSelect('agentId', 'Acting agent', false)}
            <SelectField label="Operation" value={c.operation} onChange={(x) => upd({ operation: x })} options={[{ value: 'read', label: 'Read / search' }, { value: 'write', label: 'Write entry' }]} />
            {c.operation === 'read'
              ? <TextField label="Query" value={c.query ?? ''} onChange={(x) => upd({ query: x || undefined })} />
              : (<><TextField label="Title" value={c.title ?? ''} onChange={(x) => upd({ title: x || undefined })} /><TextArea label="Content" rows={5} value={c.content ?? ''} onChange={(x) => upd({ content: x || undefined })} hint="Supports {{steps.nodeId.text}}." /></>)}
            <TagField label="Tags" value={c.tags} onChange={(v) => upd({ tags: v })} />
          </Section>
        );
      }
      case 'approval': {
        const c = cfg as NodeDataOf<'approval'>; const tool = tools.find((t) => t.name === c.proposedTool);
        return (
          <Section title="Human approval">
            <TextField label="Title" value={c.title} maxLength={160} onChange={(v) => upd({ title: v })} />
            <TextArea label="Description" rows={3} value={c.description} maxLength={1000} onChange={(v) => upd({ description: v })} />
            <div className="grid grid-cols-2 gap-2">
              <SelectField label="Risk level" value={c.riskLevel} onChange={(x) => upd({ riskLevel: x })} options={RISK_LEVELS.map((r) => ({ value: r, label: r }))} />
              <SelectField label="Risk category" value={c.riskCategory} onChange={(x) => upd({ riskCategory: x })} options={RISK_CATEGORIES.map((r) => ({ value: r, label: r.replace(/_/g, ' ') }))} />
            </div>
            {agentSelect('requestingAgentId', 'Requesting agent', true)}
            <SelectField label="Proposed tool" value={c.proposedTool} onChange={(x) => upd({ proposedTool: x })} options={[{ value: '', label: '— choose a tool —' }, ...(c.proposedTool && !tool ? [{ value: c.proposedTool, label: `${c.proposedTool} (unknown)` }] : []), ...toolOptions]} hint="This exact operation executes only if a human approves; a rejection means it never runs." />
            <JsonField key={node.id} label="Proposed input (JSON)" value={c.proposedInput} onChange={(v) => upd({ proposedInput: v })} />
            <NumberField label="Expires after (minutes)" value={c.expiresInMinutes} min={1} max={60 * 24 * 14} onChange={(v) => upd({ expiresInMinutes: v })} />
          </Section>
        );
      }
      case 'end': {
        const c = cfg as NodeDataOf<'end'>;
        return <Section title="Output"><SelectField label="Final output from" value={c.outputFrom ?? ''} onChange={(x) => upd({ outputFrom: x || undefined })} options={[{ value: '', label: 'Last completed step' }, ...others.filter((n) => n.type === 'agent_task' || n.type === 'tool_action').map((n) => ({ value: n.id, label: n.id }))]} /></Section>;
      }
    }
  })();

  return (
    <div className="flex flex-col gap-3 p-3" aria-label={`Inspector for ${meta.title}`}>
      <div className="flex items-center gap-2">
        <span style={{ color: meta.color }}><Glyph type={node.type} size={18} /></span>
        <div className="min-w-0"><p className="font-mono text-[10px] tracking-wider text-muted">{meta.mono}</p><p className="truncate font-mono text-[11px] text-text">{node.id}</p></div>
      </div>
      {nodeIssues.length > 0 && (
        <ul className="flex flex-col gap-1 rounded-sm border border-border bg-bg/60 p-2" aria-label="Issues on this node">
          {nodeIssues.map((i, k) => <li key={k} className="text-[11px]" style={{ color: i.severity === 'error' ? '#F87171' : '#FBBF24' }}>{i.severity === 'error' ? '✕' : '▲'} {i.message}</li>)}
        </ul>
      )}
      {step && (
        <Section title="Execution (read-only)">
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 font-mono text-[11px]">
            <dt className="text-muted">status</dt><dd style={{ color: STEP_STATUS_COLOR[step.status] }}>{STEP_STATUS_LABEL[step.status]}</dd>
            <dt className="text-muted">attempt</dt><dd className="text-text">{step.attempt}</dd>
            <dt className="text-muted">cost</dt><dd className="text-text">{formatUsd(step.costMicro)}{replay?.simulated ? ' (simulated)' : ''}</dd>
            {step.agentId && <><dt className="text-muted">agent</dt><dd className="truncate text-text">{agents.find((a) => a.id === step.agentId)?.name ?? step.agentId.slice(0, 8)}</dd></>}
          </dl>
        </Section>
      )}
      <fieldset disabled={readOnly} className="m-0 flex min-w-0 flex-col gap-3 border-0 p-0">
        <Section title="Node">
          <Field label="Label" htmlFor="nx-node-label"><input id="nx-node-label" className={inputCls} value={node.data.label ?? ''} maxLength={120} onChange={(e) => onUpdate(node.id, { label: e.target.value })} /></Field>
        </Section>
        {form}
      </fieldset>
      {!readOnly && (
        <div className="flex gap-2 border-t border-border pt-3">
          {onDuplicate && node.type !== 'start' && <button type="button" onClick={() => onDuplicate(node.id)} className="rounded-sm border border-border px-2 py-1 font-mono text-[11px] text-text hover:bg-elevated">Duplicate node</button>}
          {onDelete && <button type="button" onClick={() => onDelete(node.id)} className="rounded-sm border border-danger/40 px-2 py-1 font-mono text-[11px] text-danger hover:bg-danger/10">Delete node</button>}
        </div>
      )}
    </div>
  );
}
