import type { Metadata } from 'next';
import { ApprovalsRoute } from '@/components/screens/approvals/ApprovalsRoute';

export const metadata: Metadata = { title: 'Approval Center' };
export default function Page() { return <ApprovalsRoute />; }
