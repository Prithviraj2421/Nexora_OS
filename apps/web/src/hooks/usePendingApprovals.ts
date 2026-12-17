'use client';
import { useApiQuery, type ListResponse } from './useApi';
import { qk } from '@/lib/query';

export interface ApprovalRow {
  id: string; title: string; kind?: string; status: string; proposedTool: string; riskLevel: string; riskCategory: string;
  runId: string | null; requestingAgentId?: string | null; actionHash: string; createdAt?: string; context?: Record<string, unknown>;
  proposedParams?: Record<string, unknown>;
}

/** GET /api/approvals?status=pending — also drives the nav + top-bar badge. */
export function usePendingApprovals() {
  const q = useApiQuery<ListResponse<ApprovalRow>>(qk.approvals, '/approvals', { status: 'pending' }, { refetchInterval: 30_000 });
  const items = q.data?.items ?? [];
  const count = q.data ? (q.data.total ?? items.length) : 0;
  return { ...q, items, count };
}
