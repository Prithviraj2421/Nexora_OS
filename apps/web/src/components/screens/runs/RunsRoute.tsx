'use client';
import { useParams } from 'next/navigation';
import { RunsScreen } from './RunsScreen';

export function RunsRoute() {
  const p = useParams<{ id?: string[] }>();
  return <RunsScreen runId={p.id?.[0]} />;
}
