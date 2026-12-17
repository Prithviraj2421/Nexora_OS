'use client';

import type { NodeType } from '@nexora/contracts';
import { Glyph } from './nodes';
import { NODE_META, NODE_ORDER } from './nodeMeta';

export const DND_MIME = 'application/x-nexora-node';

/** Drag-and-drop palette. Every item is also a button (Enter/Space/click adds the node at the viewport centre) for keyboard users. */
export function NodePalette({ onAdd, disabled = {} }: { onAdd: (type: NodeType) => void; disabled?: Partial<Record<NodeType, string>> }) {
  return (
    <nav aria-label="Node palette" className="flex flex-col gap-1.5 p-2">
      <h3 className="px-1 font-mono text-[10px] uppercase tracking-wider text-muted">Nodes · drag onto canvas</h3>
      {NODE_ORDER.map((t) => {
        const m = NODE_META[t]; const off = disabled[t];
        return (
          <button key={t} type="button" draggable={!off} disabled={!!off} title={off ?? m.description}
            onDragStart={(e) => { e.dataTransfer.setData(DND_MIME, t); e.dataTransfer.setData('text/plain', t); e.dataTransfer.effectAllowed = 'move'; }}
            onClick={() => onAdd(t)}
            className="group flex items-center gap-2.5 rounded-sm border border-border bg-surface/70 px-2 py-1.5 text-left transition-colors hover:border-border hover:bg-elevated focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-40"
            style={{ borderLeft: `3px solid ${m.color}` }}>
            <span style={{ color: m.color }}><Glyph type={t} size={16} /></span>
            <span className="min-w-0"><span className="block font-mono text-[11px] tracking-wide text-text">{m.mono}</span><span className="block truncate text-[10px] text-muted">{off ?? m.description}</span></span>
          </button>
        );
      })}
    </nav>
  );
}
