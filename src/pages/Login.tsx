import { Zap } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { Navigate } from 'react-router-dom';
import { PRODUCER_ATTRIBUTION } from '../../shared/domain';
import { get, post } from '../api/client';
import { FailureState, Field } from '../components/ui';
import { useAuth } from '../state/auth';
import { ForgotPassword } from './AccountRecovery';

export default function Login() {
  const { me, login, verifyMfa } = useAuth();
  const [challenge, setChallenge] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [mode, setMode] = useState<'login' | 'register' | 'forgot'>('login');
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
  const Card = mode === 'forgot' ? 'div' : 'form';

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
      {/* The forgot-password view has its own form; never nest forms. */}
      <Card className="panel auth-card" {...(mode === 'forgot' ? {} : { onSubmit: submit, noValidate: true })}>
        <div className="brand center">
          <div className="mark" aria-hidden>
            <Zap />
          </div>
          <div>
            <b>DEMIGOD</b>
            <small>AI TRADING TERMINAL</small>
          </div>
        </div>
        <h2 className="auth-title">{challenge ? 'Two-factor authentication' : mode === 'forgot' ? 'Reset password' : mode === 'login' ? 'Sign in' : 'Create account'}</h2>
        {challenge ? (
          <>
            <p className="muted small">Enter the 6-digit code from your authenticator app, or one of your recovery codes.</p>
            <Field label="Authentication code">
              <input value={code} onChange={(e) => setCode(e.target.value.replace(/[^0-9A-Za-z-]/g, '').slice(0, 11))} autoComplete="one-time-code" autoFocus autoCapitalize="characters" spellCheck={false} />
            </Field>
            {error ? <FailureState error={error} compact /> : null}
            <button className="primary wide" disabled={busy || !(/^\d{6}$/.test(code) || code.replace('-', '').length === 10)}>
              {busy ? 'Verifying…' : 'Verify'}
            </button>
            <button type="button" className="ghost wide" onClick={() => { setChallenge(null); setCode(''); setError(null); }}>
              Back
            </button>
          </>
        ) : mode === 'forgot' ? (
          <ForgotPassword onBack={() => setMode('login')} />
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
            {mode === 'login' && (
              <button type="button" className="ghost wide" onClick={() => { setMode('forgot'); setError(null); }}>
                Forgot password?
              </button>
            )}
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
      </Card>
    </div>
  );
}
