import type { Metadata } from 'next';
import { ReportsPage } from '@/components/screens/reports/ReportsPage';
import { PageSuspense } from '@/components/screens/_shared/kit';

export const metadata: Metadata = { title: 'Reports' };
export default function Page() { return <PageSuspense><ReportsPage /></PageSuspense>; }
