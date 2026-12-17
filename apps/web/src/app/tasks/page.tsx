import type { Metadata } from 'next';
import { Suspense } from 'react';
import { TasksView } from '@/components/screens/tasks/TasksView';

export const metadata: Metadata = { title: 'Tasks' };
export default function Page() { return <Suspense fallback={null}><TasksView /></Suspense>; }
