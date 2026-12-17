import type { Metadata } from 'next';
import { DemoPage } from '@/components/screens/demo/DemoPage';

export const metadata: Metadata = { title: 'Demo playground' };
export default function Page() { return <DemoPage />; }
