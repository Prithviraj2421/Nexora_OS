import type { Metadata } from 'next';
import { AuditPage } from '@/components/screens/audit/AuditPage';
import { PageSuspense } from '@/components/screens/_shared/kit';

export const metadata: Metadata = { title: 'Audit & replay' };
export default function Page() { return <PageSuspense><AuditPage /></PageSuspense>; }
