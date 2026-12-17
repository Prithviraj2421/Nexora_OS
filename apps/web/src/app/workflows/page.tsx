import type { Metadata } from 'next';
import { WorkflowsPage } from '@/components/screens/workflows/WorkflowsPage';

export const metadata: Metadata = { title: 'Workflows' };
export default function Page() { return <WorkflowsPage />; }
