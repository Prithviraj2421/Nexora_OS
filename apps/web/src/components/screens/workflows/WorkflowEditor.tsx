'use client';
import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Eye, EyeOff, History, Radio } from 'lucide-react';
import { WorkflowGraphSchema, reduceEvents, type GraphIssue, type WorkflowGraph } from '@nexora/contracts';
import { WorkflowStudio } from '@/components/studio/WorkflowStudio';
import type { StudioAgent, StudioTool } from '@/components/studio/types';
import { Button, ConfirmDialog, ErrorState, Select, Skeleton, StatusPill, useToast } from '@/components/ui';
import { useApiQuery, itemsOf, type ListResponse } from '@/hooks/useApi';
import { api, apiPost, isApiError } from '@/lib/api';
import { qk } from '@/lib/query';
import { relativeTime } from '@/lib/format';
import type { AgentDto, PreflightReport, RunDetailDto, RunListItemDto, ToolDto, WorkflowDetailDto, WorkflowSaveResponse } from '@/lib/api-types';
import { ACTIVE_RUN, useRunEvents } from '../_shared/runEvents';
import { errMsg } from '../_shared/kit';
import { MissionPanel } from './MissionPanel';
import { VersionsPanel } from './VersionsPanel';

const FALLBACK_ACCENTS = ['#5EEAD4', '#60A5FA', '#FBBF24', '#A78BFA', '#F472B6', '#4ADE80'];

function toIssues(details: unknown): GraphIssue[] {
  const raw = (details as { issues?: unknown } | undefined)?.issues;
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((x): GraphIssue[] => {
    if (!x || typeof x !== 'object') return [];
    const o = x as Partial<GraphIssue>;
    if (typeof o.message !== 'string') return [];
    return [{ severity: o.severity === 'warning' ? 'warning' : 'error', code: typeof o.code === 'string' ? o.code : 'SERVER', message: o.message, ...(o.nodeId ? { nodeId: o.nodeId } : {}), ...(o.edgeId ? { edgeId: o.edgeId } : {}) }];
  });
}

export function WorkflowEditor({ id }: { id: string }) {
  const router = useRouter();
  const qc = useQueryClient();
  const { toast } = useToast();
  const detailQ = useApiQuery<WorkflowDetailDto>(qk.workflows, `/workflows/${id}`);
  const agentsQ = useApiQuery<ListResponse<AgentDto>>(qk.agents, '/agents', { limit: 200 });
  const toolsQ = useApiQuery<ListResponse<ToolDto>>(['tools'], '/tools');
  const runsQ = useApiQuery<ListResponse<RunListItemDto>>(qk.runs, '/runs', { workflowId: id, limit: 15 }, { refetchInterval: 5000 });

  const [draft, setDraft] = React.useState<WorkflowGraph | null>(null);
  const [dirty, setDirty] = React.useState(false);
  const [serverIssues, setServerIssues] = React.useState<GraphIssue[]>([]);
  const [selected, setSelected] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState<{ save?: boolean; duplicate?: boolean; import?: boolean }>({});
  const [panel, setPanel] = React.useState<null | 'preflight' | 'run'>(null);
  const [versionsOpen, setVersionsOpen] = React.useState(false);
  const [saveFirst, setSaveFirst] = React.useState<null | 'preflight' | 'run'>(null);
  const [overlayRun, setOverlayRun] = React.useState<string | null>(null);
  const syncedVersion = React.useRef<number | null>(null);

  const detail = detailQ.data;
  const version = detail?.workflow.currentVersion ?? 0;
  React.useEffect(() => {
    if (!detail) return;
    if (syncedVersion.current === detail.workflow.currentVersion) return;
    if (dirty && syncedVersion.current !== null) return; // keep the user's edits; they were warned on save
    syncedVersion.current = detail.workflow.currentVersion; setDraft(detail.graph); setDirty(false);
  }, [detail, dirty]);

  const agents = React.useMemo<StudioAgent[]>(() => itemsOf(agentsQ.data).map((a, i) => ({ id: a.id, name: a.name, role: a.role, accent: a.accent ?? FALLBACK_ACCENTS[i % FALLBACK_ACCENTS.length]!, status: a.status, capabilityTags: a.capabilityTags ?? [], allowedTools: a.allowedTools })), [agentsQ.data]);
  const tools = React.useMemo<StudioTool[]>(() => itemsOf(toolsQ.data).map((t) => ({ name: t.name, description: t.description, risk: t.risk, requiresApproval: t.requiresApprovalByDefault })), [toolsQ.data]);
  const agentMeta = React.useMemo(() => Object.fromEntries(agents.map((a) => [a.id, { name: a.name, accent: a.accent }])), [agents]);

  /* ---------------------------------------------------------------- live overlay */
  const runs = itemsOf(runsQ.data);
  const runQ = useApiQuery<RunDetailDto>(qk.runs, `/runs/${overlayRun ?? 'none'}`, undefined, { enabled: !!overlayRun, refetchInterval: (q) => (q.state.data && ACTIVE_RUN.has(q.state.data.run.status) ? 2000 : false) });
  const active = !!runQ.data && ACTIVE_RUN.has(runQ.data.run.status);
  const evQ = useRunEvents(overlayRun, active || !runQ.data);
  const replay = React.useMemo(() => (overlayRun && evQ.data ? reduceEvents(evQ.data) : null), [overlayRun, evQ.data]);
  const overlayGraph = runQ.data?.graph ?? null;
  const overlayOn = !!overlayRun;
  const overlayReady = overlayOn && !!overlayGraph && !!replay;

  const startOverlay = (rid?: string) => {
    const pick = rid ?? runs.find((r) => ACTIVE_RUN.has(r.status))?.id ?? runs[0]?.id;
    if (!pick) { toast({ tone: 'info', title: 'No runs to attach', description: 'Run this workflow first; its real execution path then animates on the canvas.' }); return; }
    setOverlayRun(pick);
  };

  /* ---------------------------------------------------------------- actions */
  const save = React.useCallback(async (graph: WorkflowGraph, note: string): Promise<WorkflowSaveResponse | null> => {
    setBusy((b) => ({ ...b, save: true }));
    try {
      const r = await api<WorkflowSaveResponse>(`/workflows/${id}`, { method: 'PUT', body: { graph, note } });
      syncedVersion.current = r.workflow.currentVersion; setDraft(r.graph); setDirty(false); setServerIssues(r.issues ?? []);
      await qc.invalidateQueries({ queryKey: qk.workflows });
      toast({ tone: 'ok', title: `Saved as version ${r.version.version}`, description: r.issues.length ? `${r.issues.length} issue${r.issues.length === 1 ? '' : 's'} reported; see the Issues tab.` : 'Previous versions are kept in the history.' });
      return r;
    } catch (e) {
      if (isApiError(e) && e.code === 'WORKFLOW_INVALID') {
        const issues = toIssues(e.details); setServerIssues(issues);
        toast({ tone: 'danger', title: 'The server rejected this graph', description: `${issues.length || 'Some'} validation issue${issues.length === 1 ? '' : 's'}${issues[0] ? `: ${issues[0].message}` : ''}. Affected nodes are badged.` });
        const first = issues.find((i) => i.nodeId)?.nodeId; if (first) setSelected(first);
      } else toast({ tone: 'danger', title: 'Could not save', description: errMsg(e) });
      return null;
    } finally { setBusy((b) => ({ ...b, save: false })); }
  }, [id, qc, toast]);

  const onReport = React.useCallback((r: PreflightReport) => {
    const mapped: GraphIssue[] = [...r.blocking, ...r.warnings].filter((c) => c.nodeId).map((c) => ({ severity: c.status === 'fail' ? 'error' : 'warning', code: `PREFLIGHT:${c.id}`, message: c.detail, nodeId: c.nodeId }));
    setServerIssues((cur) => [...cur.filter((i) => !i.code.startsWith('PREFLIGHT:')), ...mapped]);
  }, []);

  const openPanel = (intent: 'preflight' | 'run') => { if (dirty) setSaveFirst(intent); else setPanel(intent); };

  const importText = (text: string) => {
    try {
      const j = JSON.parse(text) as unknown;
      const candidate = j && typeof j === 'object' && 'graph' in (j as object) ? (j as { graph: unknown }).graph : j;
      const r = WorkflowGraphSchema.safeParse(candidate);
      if (!r.success) { toast({ tone: 'danger', title: 'Import rejected', description: r.error.issues.slice(0, 2).map((i) => `${i.path.join('.') || 'graph'}: ${i.message}`).join('; ') }); return; }
      setDraft(r.data); setDirty(true); setSelected(null);
      toast({ tone: 'ok', title: 'Imported into the editor', description: 'Not saved yet. Review it, then Save to create a new version.' });
    } catch (e) { toast({ tone: 'danger', title: 'Import rejected', description: errMsg(e) }); }
  };
  const exportGraph = (g: WorkflowGraph) => {
    if (!dirty) { window.location.href = `/api/workflows/${id}/export`; return; }
    const doc = { format: 'nexora.workflow', formatVersion: 1, exportedAt: new Date().toISOString(), name: detail?.workflow.name ?? 'workflow', description: detail?.workflow.description ?? '', budgetLimitMicro: detail?.workflow.budgetLimitMicro ?? null, graph: g, note: 'Exported from unsaved editor state' };
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify(doc, null, 2)], { type: 'application/json' })); a.download = `${(detail?.workflow.name ?? 'workflow').replace(/[^\w.-]+/g, '_')}.unsaved.nexora-workflow.json`; a.click(); URL.revokeObjectURL(a.href);
  };
  const duplicate = async () => {
    setBusy((b) => ({ ...b, duplicate: true }));
    try { const r = await apiPost<WorkflowSaveResponse>(`/workflows/${id}/duplicate`); await qc.invalidateQueries({ queryKey: qk.workflows }); toast({ tone: 'ok', title: 'Duplicated', description: `Opened "${r.workflow.name}". The saved version was copied${dirty ? '; unsaved edits were not' : ''}.` }); router.push(`/workflows/${r.workflow.id}`); }
    catch (e) { toast({ tone: 'danger', title: 'Could not duplicate', description: errMsg(e) }); } finally { setBusy((b) => ({ ...b, duplicate: false })); }
  };

  /* ---------------------------------------------------------------- render */
  if (detailQ.isPending) return <div className="space-y-3"><Skeleton className="h-12" /><Skeleton className="h-[60vh]" /></div>;
  if (detailQ.isError) return (
    <ErrorState error={detailQ.error} title={detailQ.error.status === 404 ? 'Workflow not found' : 'Could not load this workflow'} onRetry={() => void detailQ.refetch()} retrying={detailQ.isFetching}
      className="mt-2" />
  );
  const wf = detail!.workflow;
  const studioGraph = overlayOn ? overlayGraph : draft;

  return (
    <div className="-mx-4 -mt-6 md:-mx-8 md:-mt-8">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-border bg-bg/70 px-4 py-2 md:px-6">
        <Button asChild variant="ghost" size="sm"><Link href="/workflows"><ArrowLeft aria-hidden size={14} />Workflows</Link></Button>
        <div className="flex min-w-0 items-baseline gap-3">
          <h1 className="truncate font-display text-lg font-semibold tracking-tight" title={wf.name}>{wf.name}</h1>
          <span className="font-mono text-xs text-muted">v{version}</span>
          {wf.archived && <span className="border border-border-strong px-1.5 py-px font-mono text-[10px] uppercase text-muted">Archived</span>}
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <Button size="sm" variant="secondary" onClick={() => setVersionsOpen(true)}><History aria-hidden size={14} />History<span className="font-mono text-[11px] text-muted">{detail!.versions.length}</span></Button>
          {overlayOn ? (
            <Button size="sm" variant="outline" onClick={() => setOverlayRun(null)}><EyeOff aria-hidden size={14} />Exit live overlay</Button>
          ) : (
            <Button size="sm" variant="secondary" onClick={() => startOverlay()}><Radio aria-hidden size={14} />Live overlay</Button>
          )}
        </div>
      </div>

      {overlayOn && (
        <div role="status" className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-warn/50 bg-warn/[0.07] px-4 py-2 md:px-6" style={{ backgroundImage: 'repeating-linear-gradient(135deg, rgba(251,191,36,0.07) 0 10px, transparent 10px 20px)' }}>
          <span className="inline-flex items-center gap-1.5 font-mono text-[11px] font-medium uppercase tracking-wider text-warn"><Eye aria-hidden size={13} />Live overlay · read-only</span>
          <label className="flex items-center gap-2 text-xs text-muted"><span className="sr-only md:not-sr-only">Run</span>
            <Select aria-label="Run shown on the canvas" value={overlayRun ?? undefined} onValueChange={setOverlayRun} className="h-8 w-72 max-w-[60vw] text-xs"
              options={(runs.some((r) => r.id === overlayRun) ? runs : [...(runQ.data ? [{ id: overlayRun!, name: runQ.data.run.name, status: runQ.data.run.status, createdAt: runQ.data.run.createdAt } as Pick<RunListItemDto, 'id' | 'name' | 'status' | 'createdAt'>] : []), ...runs]).map((r) => ({ value: r.id, label: `${r.name} · ${r.status.replace(/_/g, ' ')} · ${relativeTime(r.createdAt)}` }))} />
          </label>
          {runQ.data && <StatusPill domain="run" status={runQ.data.run.status} size="sm" />}
          <span className="font-mono text-[11px] text-muted">{evQ.data ? `${evQ.data.length} events` : 'loading events'}{active ? ' · following live' : ''}{runQ.data?.simulated ? ' · simulated' : ''}</span>
          {overlayRun && <Link href={`/audit/${overlayRun}`} className="ml-auto font-mono text-[11px] text-accent hover:underline">Open time-machine replay</Link>}
        </div>
      )}
      {overlayOn && (runQ.isError || evQ.isError) && <div className="p-4"><ErrorState compact error={runQ.error ?? evQ.error} title="Could not load that run" onRetry={() => { void runQ.refetch(); void evQ.refetch(); }} /></div>}

      <div className="px-0">
        {studioGraph && (!overlayOn || overlayReady) ? (
          <WorkflowStudio
            key={overlayOn ? 'overlay' : 'edit'}
            className="h-[calc(100dvh-3.5rem-3.25rem-4.75rem)] !rounded-none !border-x-0 md:h-[calc(100dvh-3.5rem-3.25rem)]"
            graph={studioGraph} agents={agents} tools={tools}
            readOnly={overlayOn || wf.archived} replay={overlayOn ? replay : null}
            dirty={dirty} issues={overlayOn ? undefined : serverIssues}
            selectedNodeId={selected} onSelectNode={setSelected}
            busy={busy}
            onChange={(g) => { if (overlayOn) return; setDraft(g); setDirty(true); }}
            onSave={(g) => { void save(g, 'Edited in the workflow studio'); }}
            onValidate={(_, issues) => { const e = issues.filter((i) => i.severity === 'error').length; toast({ tone: e ? 'danger' : 'ok', title: e ? `${e} error${e === 1 ? '' : 's'} found` : 'Graph is valid', description: e ? 'Open the Issues tab; select an issue to jump to its node.' : `${issues.length} warning${issues.length === 1 ? '' : 's'}. The server re-validates on save and preflight.` }); }}
            onPreflight={() => openPanel('preflight')}
            onRun={() => openPanel('run')}
            onDuplicate={() => void duplicate()}
            onImport={importText} onExport={exportGraph}
          />
        ) : overlayOn && !runQ.isError && !evQ.isError ? <Skeleton className="m-4 h-[60vh]" /> : <Skeleton className="m-4 h-[60vh]" />}
      </div>

      {draft && (
        <MissionPanel open={panel !== null} onOpenChange={(o) => { if (!o) setPanel(null); }} workflowId={id} workflowName={wf.name} version={version} graph={detail!.graph}
          intent={panel ?? 'preflight'} onSelectNode={(nid) => { setOverlayRun(null); setSelected(nid); }} onWatch={(rid) => startOverlay(rid)} onReport={onReport} />
      )}
      <VersionsPanel open={versionsOpen} onOpenChange={setVersionsOpen} workflowId={id} versions={detail!.versions} current={version} dirty={dirty}
        onLoad={(v, g) => { setOverlayRun(null); setDraft(g); setDirty(true); setSelected(null); toast({ tone: 'info', title: `Version ${v} opened as an unsaved draft`, description: 'Save to record it as a new version.' }); }}
        onRestore={async (v, g) => { setOverlayRun(null); await save(g, `Restored from version ${v}`); }} />
      <ConfirmDialog open={saveFirst !== null} onOpenChange={(o) => { if (!o) setSaveFirst(null); }} title="Save before checking?" confirmLabel="Save as new version"
        description={<>Preflight and runs use the saved version, not what is on the canvas. Save your edits as version {version + 1} first?</>}
        onConfirm={async () => { const intent = saveFirst; if (!intent || !draft) return; const r = await save(draft, 'Edited in the workflow studio'); if (r) setTimeout(() => setPanel(intent), 50); }} />
    </div>
  );
}
