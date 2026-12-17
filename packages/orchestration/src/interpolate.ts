/**
 * Safe template interpolation. Syntax: {{input.name}} {{steps.<nodeId>.text}} {{steps.<nodeId>.summary}} {{steps.<nodeId>.data.path.to.value}}
 * No expressions, no code execution, no property access beyond OWN enumerable data (prototype keys are refused).
 * Unknown references are LEFT VISIBLE ({{...}} stays in the text) and reported in `unresolved`, so preflight can flag them
 * and a human reading a prompt can see what failed to resolve.
 */

export interface StepOutputView { text?: string; summary?: string; data?: unknown; output?: unknown }
export interface InterpolationContext {
  input: Record<string, string>;
  steps: Record<string, StepOutputView | undefined>;
}

const TOKEN = /\{\{\s*([A-Za-z0-9_][A-Za-z0-9_.\-]*)\s*\}\}/g;
const WHOLE = /^\s*\{\{\s*([A-Za-z0-9_][A-Za-z0-9_.\-]*)\s*\}\}\s*$/;
const FORBIDDEN = new Set(['__proto__', 'prototype', 'constructor']);
const MAX_INSERT_CHARS = 20_000;

const hasOwn = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

/** Walk an own-property path; undefined when any segment is missing or forbidden. */
export function getPath(root: unknown, segments: string[]): unknown {
  let cur: unknown = root;
  for (const seg of segments) {
    if (FORBIDDEN.has(seg)) return undefined;
    if (Array.isArray(cur)) {
      if (!/^\d+$/.test(seg)) return undefined;
      cur = cur[Number(seg)];
    } else if (cur && typeof cur === 'object') {
      if (!hasOwn(cur, seg)) return undefined;
      cur = (cur as Record<string, unknown>)[seg];
    } else return undefined;
  }
  return cur;
}

/** Resolve one reference ("input.x", "steps.n.text"); undefined when unknown. */
export function resolveRef(ref: string, ctx: InterpolationContext): unknown {
  const parts = ref.split('.');
  if (parts.some((p) => !p || FORBIDDEN.has(p))) return undefined;
  if (parts[0] === 'input') {
    if (parts.length !== 2) return undefined;
    return hasOwn(ctx.input, parts[1]!) ? ctx.input[parts[1]!] : undefined;
  }
  if (parts[0] === 'steps') {
    if (parts.length < 3) return undefined;
    const step = hasOwn(ctx.steps, parts[1]!) ? ctx.steps[parts[1]!] : undefined;
    if (!step) return undefined;
    const field = parts[2]!;
    if (field === 'text' || field === 'summary') return parts.length === 3 ? step[field] : undefined;
    if (field === 'data') return getPath(step.data, parts.slice(3));
    if (field === 'output') return getPath(step.output, parts.slice(3));
    return undefined;
  }
  return undefined;
}

function stringify(v: unknown): string {
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  try { return JSON.stringify(v) ?? ''; } catch { return ''; }
}
const bound = (s: string) => (s.length > MAX_INSERT_CHARS ? `${s.slice(0, MAX_INSERT_CHARS)}…[truncated]` : s);

export interface InterpolationResult { text: string; unresolved: string[] }

export function interpolate(template: string, ctx: InterpolationContext): InterpolationResult {
  const unresolved: string[] = [];
  const text = template.replace(TOKEN, (whole, ref: string) => {
    const v = resolveRef(ref, ctx);
    if (v === undefined || v === null) { if (!unresolved.includes(ref)) unresolved.push(ref); return whole; }
    return bound(stringify(v));
  });
  return { text, unresolved };
}

/** Deep interpolation of tool inputs. A string that is exactly one token keeps the resolved NATIVE type (number/bool/object). */
export function interpolateValue(value: unknown, ctx: InterpolationContext, unresolved: string[] = []): { value: unknown; unresolved: string[] } {
  const walk = (v: unknown, depth: number): unknown => {
    if (depth > 12) return v;
    if (typeof v === 'string') {
      const m = WHOLE.exec(v);
      if (m) {
        const r = resolveRef(m[1]!, ctx);
        if (r === undefined || r === null) { if (!unresolved.includes(m[1]!)) unresolved.push(m[1]!); return v; }
        return typeof r === 'string' ? bound(r) : r;
      }
      const res = interpolate(v, ctx);
      for (const u of res.unresolved) if (!unresolved.includes(u)) unresolved.push(u);
      return res.text;
    }
    if (Array.isArray(v)) return v.map((x) => walk(x, depth + 1));
    if (v && typeof v === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, x] of Object.entries(v as Record<string, unknown>)) { if (FORBIDDEN.has(k)) continue; out[k] = walk(x, depth + 1); }
      return out;
    }
    return v;
  };
  return { value: walk(value, 0), unresolved };
}

/** Every {{ref}} appearing in a string / nested value (used by preflight). */
export function collectRefs(value: unknown, out: Set<string> = new Set(), depth = 0): Set<string> {
  if (depth > 12) return out;
  if (typeof value === 'string') { for (const m of value.matchAll(TOKEN)) out.add(m[1]!); }
  else if (Array.isArray(value)) for (const x of value) collectRefs(x, out, depth + 1);
  else if (value && typeof value === 'object') for (const x of Object.values(value as Record<string, unknown>)) collectRefs(x, out, depth + 1);
  return out;
}
