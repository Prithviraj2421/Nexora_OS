import type { Metadata } from 'next';
import { ReplayPage } from '@/components/screens/audit/ReplayPage';
import { PageSuspense } from '@/components/screens/_shared/kit';

export const metadata: Metadata = { title: 'Time-machine replay' };
export default async function Page({ params }: { params: Promise<{ runId: string }> }) {
  const { runId } = await params;
  return <PageSuspense><ReplayPage runId={runId} /></PageSuspense>;
}
