import { Zap } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { Navigate } from 'react-router-dom';
import { PRODUCER_ATTRIBUTION } from '../../shared/domain';
import { get, post } from '../api/client';
import { FailureState, Field } from '../components/ui';
import { useAuth } from '../state/auth';

export default function Login() {
  const { me, login } = useAuth();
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
      if (mode === 'register') await post('/auth/register', { email, password, displayName });
      await login(email, password);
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
        <h2 className="auth-title">{mode === 'login' ? 'Sign in' : 'Create account'}</h2>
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
        <p className="fine">
          Trading involves substantial risk. DEMIGOD provides analysis tools, not financial advice, and does not guarantee profits.
        </p>
        <p className="fine attribution">{PRODUCER_ATTRIBUTION}</p>
      </form>
    </div>
  );
}
