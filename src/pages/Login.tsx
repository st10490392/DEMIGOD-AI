import { Zap } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { Navigate } from 'react-router-dom';
import { PRODUCER_ATTRIBUTION } from '../../shared/domain';
import { get, post } from '../api/client';
import { FailureState, Field } from '../components/ui';
import { useAuth } from '../state/auth';

export default function Login() {
  const { me, login, verifyMfa } = useAuth();
  const [challenge, setChallenge] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [registrationEnabled, setRegistrationEnabled] = useState(true);

  useEffect(() => {
    get<{ registrationEnabled: boolean }>('/system/public')
      .then((r) => setRegistrationEnabled(r.registrationEnabled))
      .catch(() => undefined);
  }, []);

  if (me) return <Navigate to="/" replace />;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (challenge) {
        await verifyMfa(challenge, code);
        return;
      }
      if (mode === 'register') await post('/auth/register', { email, password, displayName });
      setChallenge(await login(email, password));
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth-screen">
      <form className="panel auth-card" onSubmit={submit} noValidate>
        <div className="brand center">
          <div className="mark" aria-hidden>
            <Zap />
          </div>
          <div>
            <b>DEMIGOD</b>
            <small>AI TRADING TERMINAL</small>
          </div>
        </div>
        <h2 className="auth-title">{challenge ? 'Two-factor authentication' : mode === 'login' ? 'Sign in' : 'Create account'}</h2>
        {challenge ? (
          <>
            <p className="muted small">Enter the 6-digit code from your authenticator app.</p>
            <Field label="Authentication code">
              <input value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} inputMode="numeric" autoComplete="one-time-code" autoFocus pattern="\d{6}" />
            </Field>
            {error ? <FailureState error={error} compact /> : null}
            <button className="primary wide" disabled={busy || code.length !== 6}>
              {busy ? 'Verifying…' : 'Verify'}
            </button>
            <button type="button" className="ghost wide" onClick={() => { setChallenge(null); setCode(''); setError(null); }}>
              Back
            </button>
          </>
        ) : (
          <>
            {mode === 'register' && (
              <Field label="Display name">
                <input value={displayName} onChange={(e) => setDisplayName(e.target.value)} autoComplete="name" required maxLength={80} />
              </Field>
            )}
            <Field label="Email">
              <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" required inputMode="email" />
            </Field>
            <Field label="Password" hint={mode === 'register' ? 'At least 10 characters.' : undefined}>
              <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete={mode === 'login' ? 'current-password' : 'new-password'} required minLength={mode === 'register' ? 10 : undefined} />
            </Field>
            {error ? <FailureState error={error} compact /> : null}
            <button className="primary wide" disabled={busy || !email || !password}>
              {busy ? 'Please wait…' : mode === 'login' ? 'Sign in' : 'Create account'}
            </button>
            {registrationEnabled && (
              <button type="button" className="ghost wide" onClick={() => setMode(mode === 'login' ? 'register' : 'login')}>
                {mode === 'login' ? 'New to DEMIGOD? Create an account' : 'Already have an account? Sign in'}
              </button>
            )}
          </>
        )}
        <p className="fine">
          Trading involves substantial risk. DEMIGOD provides analysis tools, not financial advice, and does not guarantee profits.
        </p>
        <p className="fine attribution">{PRODUCER_ATTRIBUTION}</p>
      </form>
    </div>
  );
}
