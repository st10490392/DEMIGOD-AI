import { CheckCircle2, Zap } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { PRODUCER_ATTRIBUTION } from '../../shared/domain';
import { post } from '../api/client';
import { FailureState, Field, Notice, Spinner } from '../components/ui';
import { useAuth } from '../state/auth';

function AuthCard({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="auth-screen">
      <div className="panel auth-card">
        <div className="brand center">
          <div className="mark" aria-hidden>
            <Zap />
          </div>
          <div>
            <b>DEMIGOD</b>
            <small>AI TRADING TERMINAL</small>
          </div>
        </div>
        <h2 className="auth-title">{title}</h2>
        {children}
        <p className="fine attribution">{PRODUCER_ATTRIBUTION}</p>
      </div>
    </div>
  );
}

export function ForgotPassword({ onBack }: { onBack: () => void }) {
  const [email, setEmail] = useState('');
  const [done, setDone] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await post('/auth/password/forgot', { email });
      setDone(true);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="form" onSubmit={submit}>
      {done ? (
        <Notice tone="ok">If an account exists for that email, a reset link has been sent. It expires in 30 minutes.</Notice>
      ) : (
        <>
          <p className="muted small">Enter your account email and we will send you a link to choose a new password.</p>
          <Field label="Email">
            <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" inputMode="email" required />
          </Field>
          {error ? <FailureState error={error} compact /> : null}
          <button className="primary wide" disabled={busy || !email}>
            {busy ? 'Sending…' : 'Send reset link'}
          </button>
        </>
      )}
      <button type="button" className="ghost wide" onClick={onBack}>
        Back to sign in
      </button>
    </form>
  );
}

export function ResetPassword() {
  const [params] = useSearchParams();
  const token = params.get('token') ?? '';
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [done, setDone] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const { logout } = useAuth();

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await post('/auth/password/reset', { token, newPassword: password });
      await logout();
      setDone(true);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthCard title="Choose a new password">
      {done ? (
        <>
          <Notice tone="ok">Password changed. You have been signed out of all devices.</Notice>
          <Link className="primary wide as-button" to="/">Sign in</Link>
        </>
      ) : !token ? (
        <Notice tone="danger">This reset link is incomplete. Request a new one from the sign-in screen.</Notice>
      ) : (
        <form className="form" onSubmit={submit}>
          <Field label="New password" hint="At least 10 characters.">
            <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" minLength={10} required />
          </Field>
          <Field label="Confirm new password">
            <input type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="new-password" required />
          </Field>
          {confirm && confirm !== password && <p className="small sell">Passwords do not match.</p>}
          {error ? <FailureState error={error} compact /> : null}
          <button className="primary wide" disabled={busy || password.length < 10 || password !== confirm}>
            {busy ? 'Saving…' : 'Set new password'}
          </button>
        </form>
      )}
    </AuthCard>
  );
}

export function VerifyEmail() {
  const [params] = useSearchParams();
  const token = params.get('token') ?? '';
  const { me, refresh } = useAuth();
  const [state, setState] = useState<'working' | 'done' | 'error'>('working');
  const [error, setError] = useState<unknown>(null);
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return; // StrictMode double-invoke: the token is single-use
    started.current = true;
    if (!token) {
      setState('error');
      setError(new Error('This verification link is incomplete.'));
      return;
    }
    post('/auth/email/verify', { token })
      .then(async () => {
        setState('done');
        if (me) await refresh();
      })
      .catch((e) => {
        setState('error');
        setError(e);
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  return (
    <AuthCard title="Email verification">
      {state === 'working' && <Spinner label="Verifying…" />}
      {state === 'done' && (
        <Notice tone="ok">
          <CheckCircle2 size={16} aria-hidden /> Your email address is verified.
        </Notice>
      )}
      {state === 'error' && <FailureState error={error} />}
      <Link className="secondary wide as-button" to="/">
        Continue to DEMIGOD
      </Link>
    </AuthCard>
  );
}
