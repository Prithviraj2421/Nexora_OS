'use client';
import { useMutation, useQuery, useQueryClient, type QueryKey, type UseQueryOptions } from '@tanstack/react-query';
import { api, apiGet, type ApiError } from '@/lib/api';

/** Thin typed GET query bound to the API wrapper. */
export function useApiQuery<T>(key: QueryKey, path: string, query?: Record<string, string | number | boolean | null | undefined>, opts?: Omit<UseQueryOptions<T, ApiError>, 'queryKey' | 'queryFn'>) {
  return useQuery<T, ApiError>({ queryKey: [...key, path, query ?? {}], queryFn: ({ signal }) => apiGet<T>(path, query, signal), ...opts });
}

/** Mutation that invalidates the given key roots on success. */
export function useApiMutation<TBody, TRes = unknown>(method: 'POST' | 'PATCH' | 'PUT' | 'DELETE', path: string | ((b: TBody) => string), invalidate: QueryKey[] = []) {
  const qc = useQueryClient();
  return useMutation<TRes, ApiError, TBody>({
    mutationFn: (body) => api<TRes>(typeof path === 'function' ? path(body) : path, { method, body: method === 'DELETE' ? undefined : body }),
    onSuccess: () => { for (const k of invalidate) void qc.invalidateQueries({ queryKey: k }); },
  });
}

export interface ListResponse<T> { items: T[]; nextCursor?: string | null; total?: number }
/** Accept either `{items: []}` or a bare array. */
export function itemsOf<T>(data: ListResponse<T> | T[] | undefined): T[] {
  if (!data) return [];
  return Array.isArray(data) ? data : (data.items ?? []);
}
