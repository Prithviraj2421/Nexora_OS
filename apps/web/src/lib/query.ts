import { QueryClient } from '@tanstack/react-query';
import { isApiError } from './api';

/** Central query-key registry; the event stream invalidates by these roots. */
export const qk = {
  settings: ['settings'] as const,
  overview: ['overview'] as const,
  agents: ['agents'] as const,
  tasks: ['tasks'] as const,
  workflows: ['workflows'] as const,
  runs: ['runs'] as const,
  approvals: ['approvals'] as const,
  budgets: ['budgets'] as const,
  memory: ['memory'] as const,
  schedules: ['schedules'] as const,
  events: ['events'] as const,
  reports: ['reports'] as const,
};

export function makeQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 10_000, gcTime: 5 * 60_000, refetchOnWindowFocus: false,
        retry: (count, err) => (isApiError(err) && (err.status === 401 || err.status === 404 || err.status === 403 || err.status === 400) ? false : count < 2),
        retryDelay: (n) => Math.min(1000 * 2 ** n, 8000),
      },
      mutations: { retry: false },
    },
  });
}
