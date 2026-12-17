import type { Metadata } from 'next';
import { SchedulerView } from '@/components/screens/scheduler/SchedulerView';

export const metadata: Metadata = { title: 'Scheduler' };
export default function Page() { return <SchedulerView />; }
