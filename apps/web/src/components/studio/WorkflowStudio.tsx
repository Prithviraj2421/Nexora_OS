'use client';

import '@xyflow/react/dist/style.css';
import './studio.css';

import { useCallback, useEffect, useMemo, useReducer, useRef, useState, type DragEvent, type KeyboardEvent, type ReactNode } from 'react';
import {
  Background, BackgroundVariant, Controls, MarkerType, MiniMap, ReactFlow, ReactFlowProvider, useEdgesState, useNodesState, useReactFlow,
  type Connection, type Edge, type OnSelectionChangeParams,
} from '@xyflow/react';
import type { GraphIssue, NodeType, WorkflowGraph } from '@nexora/contracts';
import { checkConnection } from './connect';
import { EDGE_TYPE, edgeId, flowToGraph, graphToFlow } from './convert';
import { edgeTypes } from './edges';
import { canRedo, canUndo, commit, createHistory, redo, undo } from './history';
import { NodeInspector } from './Inspector';
import { computeIssues } from './issues';
import { autoLayout } from './layout';
import { nodeTypes } from './nodes';
import { NODE_META, defaultNode, nextNodeId, nodeDisplayName } from './nodeMeta';
import { DND_MIME, NodePalette } from './Palette';
import { StudioCtx, type StudioCtxValue } from './studioContext';
import type { StudioEdge, StudioNode, ToolbarAction, WorkflowStudioProps } from './types';

const cx = (...a: Array<string | false | null | undefined>) => a.filter(Boolean).join(' ');
const tb = 'inline-flex items-center gap-1.5 rounded-sm border border-border bg-surface px-2.5 py-1.5 font-mono text-[11px] text-text transition-colors hover:bg-elevated focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-40';

function useReduced(prop?: boolean) {
  const [os, setOs] = useState(false);
  useEffect(() => { const m = window.matchMedia('(prefers-reduced-motion: reduce)'); const f = () => setOs(m.matches); f(); m.addEventListener('change', f); return () => m.removeEventListener('change', f); }, []);
  return prop ?? os;
}

function StudioInner(props: WorkflowStudioProps) {
  const { graph, agents, tools, replay = null, readOnly = false, busy = {}, dirty = false, className } = props;
  const rf = useReactFlow<StudioNode, StudioEdge>();
  const reduced = useReduced(props.reducedMotion);
  const initial = useMemo(() => graphToFlow(graph), []); // eslint-disable-line react-hooks/exhaustive-deps
  const [nodes, setNodes, onNodesChange] = useNodesState<StudioNode>(initial.nodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState<StudioEdge>(initial.edges);
  const nodesRef = useRef(nodes); nodesRef.current = nodes;
  const edgesRef = useRef(edges); edgesRef.current = edges;
  const [committed, setCommitted] = useState<WorkflowGraph>(graph);
  const lastEmitted = useRef<WorkflowGraph>(graph);
  const hist = useRef(createHistory(graph));
  const [, bump] = useReducer((x: number) => x + 1, 0);
  const [tab, setTab] = useState<'inspector' | 'issues'>('inspector');
  const [paletteOpen, setPaletteOpen] = useState(true);
  useEffect(() => { if (window.innerWidth < 1024) setPaletteOpen(false); }, []);
  const [notice, setNotice] = useState<string | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const wrapper = useRef<HTMLDivElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const say = useCallback((m: string) => { setNotice(m); if (noticeTimer.current) clearTimeout(noticeTimer.current); noticeTimer.current = setTimeout(() => setNotice(null), 3800); }, []);
  useEffect(() => () => { if (noticeTimer.current) clearTimeout(noticeTimer.current); }, []);

  /* ---------------------------------------------------------------- selection (controlled or internal) */
  const [innerSel, setInnerSel] = useState<string | null>(null);
  const selId = props.selectedNodeId !== undefined ? props.selectedNodeId : innerSel;
  const select = useCallback((id: string | null) => { setInnerSel(id); props.onSelectNode?.(id); }, [props.onSelectNode]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    setNodes((ns) => (ns.some((n) => !!n.selected !== (n.id === selId)) ? ns.map((n) => (!!n.selected === (n.id === selId) ? n : { ...n, selected: n.id === selId })) : ns));
  }, [selId, setNodes]);
  const onSelectionChange = useCallback(({ nodes: sel }: OnSelectionChangeParams) => {
    const id = sel.length === 1 ? sel[0]!.id : null;
    if (id !== null || sel.length === 0) select(id);
  }, [select]);

  /* ---------------------------------------------------------------- commit helpers */
  const commitGraph = useCallback((g: WorkflowGraph, key?: string) => {
    lastEmitted.current = g; hist.current = commit(hist.current, g, { key }); setCommitted(g); bump(); props.onChange?.(g);
  }, [props.onChange]); // eslint-disable-line react-hooks/exhaustive-deps
  const commitFlow = useCallback((ns: StudioNode[], es: StudioEdge[], key?: string) => commitGraph(flowToGraph(ns, es), key), [commitGraph]);

  // host replaced the graph (load / import / server refresh)
  useEffect(() => {
    if (graph === lastEmitted.current) return;
    lastEmitted.current = graph;
    const f = graphToFlow(graph);
    setNodes(f.nodes.map((n) => ({ ...n, selected: n.id === selId }))); setEdges(f.edges);
    hist.current = commit(hist.current, graph); setCommitted(graph); bump();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [graph]);

  /* ---------------------------------------------------------------- validation */
  const issues = useMemo(() => computeIssues(committed, agents, tools, props.issues), [committed, agents, tools, props.issues]);
  const errors = issues.filter((i) => i.severity === 'error').length;
  const warnings = issues.length - errors;
  const issuesByNode = useMemo(() => { const m = new Map<string, GraphIssue[]>(); for (const i of issues) if (i.nodeId) m.set(i.nodeId, [...(m.get(i.nodeId) ?? []), i]); return m; }, [issues]);
  const ctx = useMemo<StudioCtxValue>(() => ({ agents: new Map(agents.map((a) => [a.id, a])), replay, issuesByNode, readOnly, reducedMotion: reduced }), [agents, replay, issuesByNode, readOnly, reduced]);

  /* ---------------------------------------------------------------- editing operations */
  const addNode = useCallback((type: NodeType, at?: { x: number; y: number }) => {
    if (readOnly) return;
    if (type === 'start' && nodesRef.current.some((n) => n.type === 'start')) { say('A workflow has exactly one Start node.'); return; }
    let pos = at;
    if (!pos) {
      const r = wrapper.current?.getBoundingClientRect(); const c = r ? rf.screenToFlowPosition({ x: r.left + r.width / 2, y: r.top + r.height / 2 }) : { x: 0, y: 0 };
      const k = nodesRef.current.length % 6; pos = { x: c.x - 112 + k * 22, y: c.y - 50 + k * 22 };
    }
    const id = nextNodeId(type, nodesRef.current.map((n) => n.id));
    const [fn] = graphToFlow({ nodes: [defaultNode(type, id, pos, { agents, tools })], edges: [] }).nodes;
    const next = [...nodesRef.current.map((n) => (n.selected ? { ...n, selected: false } : n)), { ...fn!, selected: true }];
    setNodes(next); select(id); commitFlow(next, edgesRef.current);
  }, [agents, tools, readOnly, rf, say, select, setNodes, commitFlow]);

  const onDragOver = (e: DragEvent) => { if (readOnly) return; e.preventDefault(); e.dataTransfer.dropEffect = 'move'; };
  const onDrop = (e: DragEvent) => {
    if (readOnly) return; e.preventDefault();
    const t = e.dataTransfer.getData(DND_MIME) as NodeType; if (!(t in NODE_META)) return;
    const p = rf.screenToFlowPosition({ x: e.clientX, y: e.clientY }); addNode(t, { x: Math.round(p.x - 112), y: Math.round(p.y - 40) });
  };

  const onConnect = useCallback((c: Connection) => {
    const chk = checkConnection(c, nodesRef.current, edgesRef.current);
    if (!chk.ok) { say(chk.reason); return; }
    const e: StudioEdge = { id: edgeId(c.source, c.sourceHandle, c.target), source: c.source, target: c.target, type: EDGE_TYPE, ...(c.sourceHandle ? { sourceHandle: c.sourceHandle } : {}) };
    const next = [...edgesRef.current, e]; setEdges(next); commitFlow(nodesRef.current, next);
  }, [say, setEdges, commitFlow]);
  const isValidConnection = useCallback((c: Connection | Edge) => checkConnection({ source: c.source, target: c.target, sourceHandle: c.sourceHandle }, nodesRef.current, edgesRef.current).ok, []);

  const onNodeDragStop = useCallback((_: unknown, __: unknown, dragged: StudioNode[]) => {
    const m = new Map(dragged.map((n) => [n.id, n.position]));
    commitFlow(nodesRef.current.map((n) => (m.has(n.id) ? { ...n, position: m.get(n.id)! } : n)), edgesRef.current, 'drag');
  }, [commitFlow]);

  const onDelete = useCallback(({ nodes: dn, edges: de }: { nodes: StudioNode[]; edges: StudioEdge[] }) => {
    const gone = new Set(dn.map((n) => n.id)); const goneE = new Set(de.map((e) => e.id));
    const ns = nodesRef.current.filter((n) => !gone.has(n.id));
    const es = edgesRef.current.filter((e) => !goneE.has(e.id) && !gone.has(e.source) && !gone.has(e.target));
    if (selId && gone.has(selId)) select(null);
    commitFlow(ns, es);
  }, [commitFlow, select, selId]);

  const deleteNode = useCallback((id: string) => { const n = nodesRef.current.find((x) => x.id === id); if (n) { setNodes((ns) => ns.filter((x) => x.id !== id)); setEdges((es) => es.filter((e) => e.source !== id && e.target !== id)); onDelete({ nodes: [n], edges: [] }); } }, [onDelete, setNodes, setEdges]);

  const duplicateNode = useCallback((id: string) => {
    const n = nodesRef.current.find((x) => x.id === id); if (!n || n.type === 'start') return;
    const nid = nextNodeId(n.type, nodesRef.current.map((x) => x.id));
    const copy: StudioNode = { ...structuredClone(n), id: nid, position: { x: n.position.x + 40, y: n.position.y + 40 }, selected: true };
    const next = [...nodesRef.current.map((x) => (x.selected ? { ...x, selected: false } : x)), copy];
    setNodes(next); select(nid); commitFlow(next, edgesRef.current);
  }, [select, setNodes, commitFlow]);

  const updateNode = useCallback((id: string, patch: { label?: string; config?: Record<string, unknown> }) => {
    const next = nodesRef.current.map((n) => (n.id !== id ? n : { ...n, data: { ...n.data, ...(patch.label !== undefined ? { label: patch.label || undefined } : {}), ...(patch.config ? { config: patch.config as StudioNode['data']['config'] } : {}) } }));
    setNodes(next); commitFlow(next, edgesRef.current, `edit:${id}`);
  }, [setNodes, commitFlow]);

  const runLayout = useCallback(() => {
    if (readOnly) return;
    const pos = autoLayout(nodesRef.current.map((n) => ({ id: n.id })), edgesRef.current.map((e) => ({ source: e.source, target: e.target })), { nodeWidth: 224, nodeHeight: (id) => (nodesRef.current.find((n) => n.id === id)?.measured?.height ?? 112), layerGap: 96, rowGap: 40 });
    const next = nodesRef.current.map((n) => ({ ...n, position: pos.get(n.id) ?? n.position }));
    setNodes(next); commitFlow(next, edgesRef.current, 'layout');
    requestAnimationFrame(() => { void rf.fitView({ duration: reduced ? 0 : 350, padding: 0.18, maxZoom: 1 }); });
  }, [readOnly, rf, setNodes, commitFlow, reduced]);

  const applySnapshot = useCallback((g: WorkflowGraph) => {
    const f = graphToFlow(g); lastEmitted.current = g;
    setNodes(f.nodes.map((n) => ({ ...n, selected: n.id === selId }))); setEdges(f.edges); setCommitted(g); bump(); props.onChange?.(g);
  }, [props.onChange, selId, setNodes, setEdges]); // eslint-disable-line react-hooks/exhaustive-deps
  const doUndo = () => { if (readOnly || !canUndo(hist.current)) return; hist.current = undo(hist.current); applySnapshot(hist.current.present); };
  const doRedo = () => { if (readOnly || !canRedo(hist.current)) return; hist.current = redo(hist.current); applySnapshot(hist.current.present); };

  const onKeyDown = (e: KeyboardEvent) => {
    const t = e.target as HTMLElement; if (['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName) || t.isContentEditable) return;
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); if (e.shiftKey) doRedo(); else doUndo(); }
    else if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); doRedo(); }
  };

  const focusIssue = (i: GraphIssue) => {
    const id = i.nodeId ?? edgesRef.current.find((e) => e.id === i.edgeId)?.source; if (!id) return;
    select(id); setTab('inspector');
    void rf.fitView({ nodes: [{ id }], duration: reduced ? 0 : 400, maxZoom: 1.1, padding: 0.9 });
  };

  /* ---------------------------------------------------------------- toolbar */
  const fire = (a: ToolbarAction) => {
    if (a === 'validate') { setTab('issues'); props.onValidate?.(committed, issues); return; }
    if (a === 'save') props.onSave?.(committed); else if (a === 'run') props.onRun?.(committed); else if (a === 'preflight') props.onPreflight?.(committed);
    else if (a === 'duplicate') props.onDuplicate?.(committed); else if (a === 'export') props.onExport?.(committed);
  };
  const onFile = async (file: File | undefined) => {
    if (!file) return; setImportError(null);
    try { const text = await file.text(); JSON.parse(text); props.onImport?.(text); } catch (e) { setImportError(`Not valid JSON: ${e instanceof Error ? e.message : 'unreadable file'}`); }
    if (fileInput.current) fileInput.current.value = '';
  };
  const act = (a: ToolbarAction, children: ReactNode, o: { disabled?: boolean; title?: string } = {}) => (
    <button key={a} type="button" className={tb} disabled={o.disabled || !!busy[a]} aria-busy={!!busy[a]} title={o.title} onClick={() => fire(a)}>{busy[a] && <span aria-hidden="true" className="inline-block h-2.5 w-2.5 animate-spin rounded-full border border-accent border-t-transparent" />}{children}</button>
  );

  const selectedNode = nodes.find((n) => n.id === selId) ?? null;
  const hasStart = nodes.some((n) => n.type === 'start');
  const overlay = !!replay && replay.runId !== null;

  return (
    <div ref={wrapper} onKeyDown={onKeyDown} data-reduced={reduced} className={cx('nx-studio flex min-h-[560px] flex-col overflow-hidden rounded-md border bg-bg', overlay && readOnly ? 'border-warn/60' : 'border-border', className)}>
      <div className="flex flex-wrap items-center gap-2 border-b border-border bg-surface/70 px-3 py-2" role="toolbar" aria-label="Workflow toolbar">
        <h2 className="mr-2 font-display text-xs font-semibold uppercase tracking-[0.18em] text-text">Workflow studio</h2>
        {readOnly && <span className="rounded-sm border border-warn/50 bg-warn/10 px-1.5 py-0.5 font-mono text-[10px] text-warn">READ-ONLY{overlay ? ' · execution overlay' : ''}</span>}
        {!readOnly && dirty && <span className="rounded-sm border border-warn/40 px-1.5 py-0.5 font-mono text-[10px] text-warn">UNSAVED</span>}
        <span className={cx('rounded-sm border px-1.5 py-0.5 font-mono text-[10px]', errors ? 'border-danger/50 text-danger' : warnings ? 'border-warn/50 text-warn' : 'border-ok/40 text-ok')} role="status">{errors ? `${errors} error${errors > 1 ? 's' : ''}` : 'valid'}{warnings ? ` · ${warnings} warning${warnings > 1 ? 's' : ''}` : ''}</span>
        <div className="ml-auto flex flex-wrap items-center gap-1.5">
          {!readOnly && <>
            <button type="button" className={tb} onClick={doUndo} disabled={!canUndo(hist.current)} aria-label="Undo" title="Undo (Ctrl+Z)">↶ Undo</button>
            <button type="button" className={tb} onClick={doRedo} disabled={!canRedo(hist.current)} aria-label="Redo" title="Redo (Ctrl+Shift+Z)">↷ Redo</button>
            <button type="button" className={tb} onClick={runLayout} title="Left-to-right layered layout">⇆ Auto-layout</button>
            <span className="mx-1 h-5 w-px bg-border" aria-hidden="true" />
          </>}
          {!readOnly && <button type="button" className={tb} aria-pressed={paletteOpen} onClick={() => setPaletteOpen((o) => !o)} title="Show or hide the node palette">Palette</button>}
          {act('validate', 'Validate')}
          {props.onPreflight && act('preflight', 'Preflight', { title: 'Check budgets, agents and policies without spending' })}
          {!readOnly && props.onSave && act('save', 'Save')}
          {props.onRun && act('run', '▶ Run', { disabled: errors > 0, title: errors ? 'Fix validation errors before running' : 'Start a run' })}
          {props.onDuplicate && act('duplicate', 'Duplicate')}
          {!readOnly && <>
            <button type="button" className={tb} disabled={!props.onImport || !!busy.import} aria-busy={!!busy.import} onClick={() => fileInput.current?.click()}>Import JSON</button>
            <input ref={fileInput} type="file" accept="application/json,.json" className="sr-only" tabIndex={-1} aria-label="Import workflow JSON file" onChange={(e) => void onFile(e.target.files?.[0])} />
          </>}
          {act('export', 'Export JSON', { disabled: !props.onExport })}
        </div>
        {(importError || notice) && <p role="alert" className="w-full font-mono text-[11px] text-warn">{importError ?? notice}</p>}
      </div>

      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        {!readOnly && paletteOpen && <aside className="shrink-0 overflow-y-auto border-b border-border bg-surface/40 lg:w-[210px] lg:border-b-0 lg:border-r"><NodePalette onAdd={(t) => addNode(t)} disabled={hasStart ? { start: 'Already present' } : {}} /></aside>}

        <div className="relative min-h-[420px] flex-1" onDragOver={onDragOver} onDrop={onDrop}>
          <StudioCtx.Provider value={ctx}>
            <ReactFlow<StudioNode, StudioEdge>
              nodes={nodes} edges={edges} nodeTypes={nodeTypes} edgeTypes={edgeTypes}
              onNodesChange={onNodesChange} onEdgesChange={onEdgesChange} onConnect={onConnect} isValidConnection={isValidConnection}
              onNodeDragStop={onNodeDragStop} onDelete={onDelete} onSelectionChange={onSelectionChange}
              onPaneClick={() => { if (!readOnly) select(null); }}
              nodesDraggable={!readOnly} nodesConnectable={!readOnly} elementsSelectable edgesFocusable={!readOnly}
              deleteKeyCode={readOnly ? null : ['Backspace', 'Delete']} multiSelectionKeyCode={['Shift', 'Meta', 'Control']}
              fitView fitViewOptions={{ padding: 0.08, maxZoom: 1 }} minZoom={0.15} maxZoom={1.8} snapToGrid snapGrid={[10, 10]}
              defaultEdgeOptions={{ type: EDGE_TYPE, markerEnd: { type: MarkerType.ArrowClosed, width: 14, height: 14, color: '#566376' } }}
              aria-label="Workflow canvas"
            >
              <Background variant={BackgroundVariant.Dots} gap={22} size={1.2} color="#1c2838" />
              <Controls showInteractive={false} position="bottom-left" />
              <MiniMap pannable zoomable position="bottom-right" nodeColor={(n) => NODE_META[n.type as NodeType]?.color ?? '#8E9CAE'} nodeStrokeWidth={0} maskColor="rgba(9,12,18,0.72)" style={{ width: 150, height: 100 }} />
            </ReactFlow>
          </StudioCtx.Provider>
          {nodes.length === 0 && <p className="pointer-events-none absolute inset-0 grid place-items-center font-mono text-xs text-muted">Empty workflow. Drag a Start node from the palette.</p>}
        </div>

        <aside className="flex max-h-[520px] shrink-0 flex-col border-t border-border bg-surface/40 lg:max-h-none lg:w-[310px] lg:border-l lg:border-t-0" aria-label="Details">
          <div role="tablist" aria-label="Details panel" className="flex border-b border-border">
            {(['inspector', 'issues'] as const).map((t) => (
              <button key={t} role="tab" type="button" aria-selected={tab === t} onClick={() => setTab(t)}
                className={cx('flex-1 px-3 py-2 font-mono text-[11px] uppercase tracking-wider focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent', tab === t ? 'border-b-2 border-accent text-text' : 'text-muted hover:text-text')}>
                {t === 'inspector' ? 'Inspector' : `Issues${issues.length ? ` · ${issues.length}` : ''}`}
              </button>
            ))}
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto" role="tabpanel">
            {tab === 'inspector'
              ? <NodeInspector node={selectedNode} nodes={nodes} agents={agents} tools={tools} readOnly={readOnly} issues={issues} replay={replay} onUpdate={updateNode} onDelete={readOnly ? undefined : deleteNode} onDuplicate={readOnly ? undefined : duplicateNode} />
              : (
                <ul className="flex flex-col" aria-label="Validation issues">
                  {issues.length === 0 && <li className="p-4 text-xs text-ok">No issues. The graph passes structural validation (the server re-validates and runs preflight).</li>}
                  {issues.map((i, k) => {
                    const n = i.nodeId ? nodes.find((x) => x.id === i.nodeId) : undefined;
                    return (
                      <li key={k} className="border-b border-border/60">
                        <button type="button" onClick={() => focusIssue(i)} className="flex w-full items-start gap-2 px-3 py-2 text-left hover:bg-elevated focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">
                          <span aria-hidden="true" className="mt-0.5 font-mono text-xs" style={{ color: i.severity === 'error' ? '#F87171' : '#FBBF24' }}>{i.severity === 'error' ? '✕' : '▲'}</span>
                          <span className="min-w-0 flex-1"><span className="block text-xs text-text">{i.message}</span><span className="block font-mono text-[10px] text-muted">{i.code}{n ? ` · ${nodeDisplayName({ id: n.id, type: n.type, label: n.data.label, data: n.data.config as { title?: unknown } })}` : ''}</span></span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
          </div>
        </aside>
      </div>
    </div>
  );
}

/** Controlled workflow editor / read-only execution overlay. Data in, callbacks out; no fetching. */
export function WorkflowStudio(props: WorkflowStudioProps) {
  return <ReactFlowProvider><StudioInner {...props} /></ReactFlowProvider>;
}

export default WorkflowStudio;
