import type { Metadata } from 'next';
import { Suspense } from 'react';
import { AgentsView } from '@/components/screens/agents/AgentsView';

export const metadata: Metadata = { title: 'Agents' };
export default function Page() { return <Suspense fallback={null}><AgentsView /></Suspense>; }
