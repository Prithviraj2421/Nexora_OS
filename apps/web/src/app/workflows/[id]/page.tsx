import type { Metadata } from 'next';
import { WorkflowEditor } from '@/components/screens/workflows/WorkflowEditor';

export const metadata: Metadata = { title: 'Workflow studio' };
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <WorkflowEditor id={id} />;
}
