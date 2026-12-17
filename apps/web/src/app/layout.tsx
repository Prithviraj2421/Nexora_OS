import type { Metadata, Viewport } from 'next';
import './globals.css';
import { Providers } from '@/components/shell';

export const metadata: Metadata = { title: { default: 'NEXORA OS', template: '%s · NEXORA OS' }, description: 'Orchestrate intelligence. Govern autonomy.' };
export const viewport: Viewport = { themeColor: '#090C12', colorScheme: 'dark', width: 'device-width', initialScale: 1 };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" data-motion="running">
      <body><Providers>{children}</Providers></body>
    </html>
  );
}
