import type { ReactNode } from 'react';
import { notFound } from 'next/navigation';

/** DEV LAB: visual verification routes driven by a deterministic SYNTHETIC event script. Not linked from navigation; 404 in production. */
export default function LabLayout({ children }: { children: ReactNode }) {
  if (process.env.NODE_ENV === 'production') notFound();
  return (
    <div className="min-h-screen bg-bg text-text">
      <div className="flex flex-wrap items-center gap-3 border-b border-warn/50 bg-warn/10 px-4 py-2 font-mono text-[11px] text-warn" role="note">
        <strong className="tracking-widest">DEV LAB</strong>
        <span>Synthetic, deterministic data for visual verification only. Nothing here is a metric or a real run.</span>
        <nav className="ml-auto flex gap-3" aria-label="Lab pages">
          <a className="underline-offset-2 hover:underline" href="/lab/constellation">constellation</a>
          <a className="underline-offset-2 hover:underline" href="/lab/studio">studio</a>
          <a className="underline-offset-2 hover:underline" href="/lab/replay">replay</a>
        </nav>
      </div>
      <div className="mx-auto max-w-[1600px] p-4">{children}</div>
    </div>
  );
}
