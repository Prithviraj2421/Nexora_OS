import type { Metadata } from 'next';
import { PrintReport } from '@/components/screens/reports/PrintReport';
import { PageSuspense } from '@/components/screens/_shared/kit';

export const metadata: Metadata = { title: 'Weekly report (print)' };
export default function Page() { return <PageSuspense><PrintReport /></PageSuspense>; }
