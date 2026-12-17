import type { Metadata } from 'next';
import { Suspense } from 'react';
import { LoginScreen } from '@/components/screens/login/LoginScreen';

export const metadata: Metadata = { title: 'Sign in' };
export default function Page() { return <Suspense><LoginScreen /></Suspense>; }
