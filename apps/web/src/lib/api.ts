/** Typed fetch wrapper for the NEXORA REST API (base '/api'). */

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;
  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
  get isUnauthorized(): boolean { return this.status === 401; }
}

export const isApiError = (e: unknown): e is ApiError => e instanceof ApiError;

export function readCookie(name: string): string | null {
  if (typeof document === 'undefined') return null;
  const m = document.cookie.split('; ').find((c) => c.startsWith(`${name}=`));
  return m ? decodeURIComponent(m.slice(name.length + 1)) : null;
}

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
export interface ApiOptions {
  method?: Method;
  body?: unknown;
  query?: Record<string, string | number | boolean | null | undefined>;
  signal?: AbortSignal;
}

export function buildPath(path: string, query?: ApiOptions['query']): string {
  const p = path.startsWith('/api') ? path : `/api${path.startsWith('/') ? '' : '/'}${path}`;
  if (!query) return p;
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== null && v !== '') sp.set(k, String(v));
  const qs = sp.toString();
  if (!qs) return p;
  return p.includes('?') ? `${p}&${qs}` : `${p}?${qs}`;
}

export async function api<T = unknown>(path: string, opts: ApiOptions = {}): Promise<T> {
  const method = opts.method ?? 'GET';
  const headers: Record<string, string> = { accept: 'application/json' };
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  if (method !== 'GET') {
    const csrf = readCookie('nexora_csrf');
    if (csrf) headers['x-nexora-csrf'] = csrf;
  }
  let res: Response;
  try {
    res = await fetch(buildPath(path, opts.query), {
      method, headers, credentials: 'same-origin', signal: opts.signal,
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    });
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') throw e;
    throw new ApiError(0, 'NETWORK', 'Could not reach the NEXORA API. Check that the server is running.');
  }
  const text = await res.text();
  let json: unknown = undefined;
  if (text) { try { json = JSON.parse(text); } catch { /* non-JSON body */ } }
  if (!res.ok) {
    const env = (json as { error?: { code?: string; message?: string; details?: unknown } } | undefined)?.error;
    throw new ApiError(res.status, env?.code ?? `HTTP_${res.status}`, env?.message ?? (res.status === 404 ? 'Endpoint not found (API not available yet).' : `Request failed (${res.status}).`), env?.details);
  }
  return json as T;
}

export const apiGet = <T,>(path: string, query?: ApiOptions['query'], signal?: AbortSignal) => api<T>(path, { query, signal });
export const apiPost = <T,>(path: string, body?: unknown) => api<T>(path, { method: 'POST', body: body ?? {} });
export const apiPatch = <T,>(path: string, body: unknown) => api<T>(path, { method: 'PATCH', body });
export const apiDelete = <T,>(path: string) => api<T>(path, { method: 'DELETE' });
