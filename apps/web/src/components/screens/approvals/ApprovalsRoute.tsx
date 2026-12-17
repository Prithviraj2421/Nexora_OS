'use client';
import { useParams } from 'next/navigation';
import { ApprovalsScreen } from './ApprovalsScreen';

export function ApprovalsRoute() {
  const p = useParams<{ id?: string[] }>();
  return <ApprovalsScreen selectedId={p.id?.[0]} />;
}
