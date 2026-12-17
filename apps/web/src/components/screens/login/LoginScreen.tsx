'use client';
import { useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { ArrowRight, KeyRound } from 'lucide-react';
import { apiPost, isApiError } from '@/lib/api';
import { Button, Field, Input } from '@/components/ui';
import { BrandMark, Wordmark } from '@/components/shell/BrandMark';

export function LoginScreen({ openDemo = false }: { openDemo?: boolean }) {
  const router = useRouter();
  const params = useSearchParams();
  const [token, setToken] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [showToken, setShowToken] = useState(!openDemo);

  const signIn = async (body: { token: string } | { demo: true }) => {
    setBusy(true); setError(null);
    try {
      await apiPost('/auth/login', body);
      const next = params.get('next');
      router.replace(next && next.startsWith('/') && !next.startsWith('//') ? next : '/');
    } catch (err) {
      setError(isApiError(err) ? (err.status === 401 ? 'That access token was not accepted.' : err.message) : 'Sign-in failed.');
    } finally { setBusy(false); }
  };
  const submit = (e: React.FormEvent) => { e.preventDefault(); void signIn({ token: token.trim() }); };

  return (
    <div className="grid min-h-dvh lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
      <section className="relative hidden overflow-hidden border-r border-border lg:block" aria-hidden>
        <svg className="absolute inset-0 size-full opacity-60" viewBox="0 0 800 900" preserveAspectRatio="xMidYMid slice" fill="none">
          <g transform="translate(150 -130)">
          <g stroke="#233041" strokeWidth="1">
            <circle cx="420" cy="450" r="120" /><circle cx="420" cy="450" r="220" strokeDasharray="2 8" /><circle cx="420" cy="450" r="330" /><circle cx="420" cy="450" r="440" strokeDasharray="1 10" />
            <path d="M420 0V900M0 450H800" />
          </g>
          <g stroke="#5EEAD4" strokeOpacity=".55"><path d="M420 450 560 320 700 400M420 450 500 600 630 640" /></g>
          <g fill="#090C12" stroke="#5EEAD4" strokeWidth="1.5"><rect x="552" y="312" width="16" height="16" transform="rotate(45 560 320)" /><circle cx="700" cy="400" r="7" /><circle cx="500" cy="600" r="7" /><circle cx="630" cy="640" r="5" /></g>
          <rect x="410" y="440" width="20" height="20" transform="rotate(45 420 450)" fill="#5EEAD4" />
          </g>
        </svg>
        <div className="relative flex h-full flex-col justify-between p-12">
          <div className="flex items-center gap-4"><BrandMark size={40} /><Wordmark /></div>
          <div className="max-w-md">
            <p className="mono-label mb-4 flex items-center gap-2"><span className="h-px w-8 bg-accent" />Operational intelligence</p>
            <h2 className="font-display text-5xl font-semibold leading-[1.02] tracking-tight">Orchestrate intelligence.<br /><span className="text-accent">Govern autonomy.</span></h2>
          </div>
          <p className="mono-label">Multi-agent operating system</p>
        </div>
      </section>
      <main className="flex items-center justify-center p-6">
        <form onSubmit={(e) => void submit(e)} className="w-full max-w-sm space-y-6" aria-labelledby="login-title">
          <div className="lg:hidden"><div className="mb-6 flex items-center gap-3"><BrandMark size={34} /><Wordmark withTagline /></div></div>
          <div><p className="mono-label mb-3">{openDemo ? 'Live demo' : 'Operator access'}</p><h1 id="login-title" className="font-display text-3xl font-semibold">{openDemo ? 'Try NEXORA OS' : 'Sign in'}</h1><p className="mt-2 text-sm text-muted">{openDemo ? 'A simulated workspace for the fictional company Asteriq Technologies. No sign-up and no token needed. All model output is simulated.' : 'Enter the access token for this workspace.'}</p></div>
          {openDemo && (
            <>
              <Button type="button" variant="primary" size="lg" className="w-full" loading={busy && !showToken} onClick={() => void signIn({ demo: true })}>Enter the demo<ArrowRight aria-hidden size={15} /></Button>
              {error && !showToken && <p role="alert" className="text-sm text-error">{error}</p>}
              {!showToken && <button type="button" onClick={() => setShowToken(true)} className="text-sm text-muted underline underline-offset-4 hover:text-text">I have an access token</button>}
            </>
          )}
          {showToken && (<>
          <Field label="Access token" htmlFor="token" error={error ?? undefined}>
            <Input id="token" type="password" autoComplete="off" autoFocus required value={token} onChange={(e) => setToken(e.target.value)} aria-invalid={error ? true : undefined} className="font-mono" />
          </Field>
          <Button type="submit" variant="primary" size="lg" className="w-full" loading={busy} disabled={!token.trim()}><KeyRound aria-hidden size={15} />Enter workspace</Button>
          </>)}
        </form>
      </main>
    </div>
  );
}
