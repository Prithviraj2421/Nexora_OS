/** Minimal undo/redo stack of immutable snapshots. Consecutive commits with the same `key` inside `coalesceMs` merge (e.g. typing in a field). */
export interface History<T> { past: T[]; present: T; future: T[]; lastKey: string | null; lastAt: number }

export function createHistory<T>(initial: T): History<T> { return { past: [], present: initial, future: [], lastKey: null, lastAt: 0 }; }

export function commit<T>(h: History<T>, next: T, opts: { key?: string; now?: number; coalesceMs?: number; limit?: number } = {}): History<T> {
  if (Object.is(next, h.present)) return h;
  const now = opts.now ?? Date.now(); const limit = opts.limit ?? 100;
  const coalesce = !!opts.key && opts.key === h.lastKey && now - h.lastAt <= (opts.coalesceMs ?? 800);
  if (coalesce) return { ...h, present: next, future: [], lastAt: now };
  const past = [...h.past, h.present]; if (past.length > limit) past.shift();
  return { past, present: next, future: [], lastKey: opts.key ?? null, lastAt: now };
}

export const canUndo = <T,>(h: History<T>) => h.past.length > 0;
export const canRedo = <T,>(h: History<T>) => h.future.length > 0;

export function undo<T>(h: History<T>): History<T> {
  if (!h.past.length) return h;
  const past = h.past.slice(0, -1); const prev = h.past[h.past.length - 1]!;
  return { past, present: prev, future: [h.present, ...h.future], lastKey: null, lastAt: 0 };
}
export function redo<T>(h: History<T>): History<T> {
  if (!h.future.length) return h;
  const [next, ...future] = h.future;
  return { past: [...h.past, h.present], present: next!, future, lastKey: null, lastAt: 0 };
}
