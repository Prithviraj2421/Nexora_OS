import type { Metadata } from 'next';
import { MissionControlScreen } from '@/components/screens/mission/MissionControlScreen';

export const metadata: Metadata = { title: 'Mission Control' };
export default function Page() { return <MissionControlScreen />; }
