import type { Metadata } from 'next';
import { RunsRoute } from '@/components/screens/runs/RunsRoute';

export const metadata: Metadata = { title: 'Live Runs' };
export default function Page() { return <RunsRoute />; }
