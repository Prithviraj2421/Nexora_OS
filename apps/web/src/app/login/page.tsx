import type { Metadata } from 'next';
import { Suspense } from 'react';
import { LoginScreen } from '@/components/screens/login/LoginScreen';
import { openDemo } from '@/lib/server/env';

export const metadata: Metadata = { title: 'Sign in' };
export const dynamic = 'force-dynamic'; // the open-demo flag is read from the environment at request time
export default function Page() { return <Suspense><LoginScreen openDemo={openDemo()} /></Suspense>; }
