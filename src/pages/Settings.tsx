import { useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { ANALYSIS_MODES, APP_VERSION, PRODUCER_ATTRIBUTION, TIMEFRAMES, type Timeframe } from '../../shared/domain';
import type { UserSettings } from '../../shared/schemas';
import { get, post, put } from '../api/client';
import { FailureState, Field, KV, Notice, Page, Panel, Spinner } from '../components/ui';
import { disablePush, enablePush, pushSupported } from '../pwa/push';
import { useAuth } from '../state/auth';
import { LicenceSummary } from './Activate';

const MODE_TEXT: Record<string, string> = {
  ANALYSIS: 'DEMIGOD analyses and alerts you. You trade manually.',
  CONFIRM: 'DEMIGOD prepares the order; nothing executes until you press APPROVE.',
  AUTO: 'Automatic execution. Hard-disabled on this server.',
};

export default function Settings() {
  const { me, status } = useAuth();
  const [s, setS] = useState<UserSettings | null>(null);
  const [symbols, setSymbols] = useState('');
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [pwError, setPwError] = useState<unknown>(null);
  const [pw, setPw] = useState({ current: '', next: '' });
  const [pushMsg, setPushMsg] = useState('');

  useEffect(() => {
    get<UserSettings>('/settings')
      .then((d) => {
        setS(d);
        setSymbols(d.defaultSymbols.join(', '));
      })
      .catch(setError);
  }, []);

  if (!s) return <Page>{error ? <FailureState error={error} /> : <Spinner />}</Page>;

  const update = <K extends keyof UserSettings>(k: K, v: UserSettings[K]) => setS({ ...s, [k]: v });

  async function save(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSaved(false);
    try {
      const body = { ...s!, defaultSymbols: symbols.split(/[,\s]+/).filter(Boolean).map((x) => x.toUpperCase()) };
      setS(await put<UserSettings>('/settings', body));
      setSaved(true);
    } catch (err) {
      setError(err);
    }
  }

  async function togglePush(on: boolean) {
    setPushMsg('');
    try {
      if (on) await enablePush(status?.push.publicKey ?? null);
      else await disablePush();
      update('notifications', { ...s!.notifications, push: on });
      setPushMsg(on ? 'Push enabled on this device. Save settings to keep it on.' : 'Push disabled on this device.');
    } catch (e) {
      setPushMsg((e as Error).message);
    }
  }

  return (
    <Page>
      <form onSubmit={save} className="grid two">
        <Panel title="Trading preferences" kicker="ANALYSIS">
          <Field label="Operating mode">
            <select value={s.analysisMode} onChange={(e) => update('analysisMode', e.target.value as UserSettings['analysisMode'])}>
              {ANALYSIS_MODES.map((m) => (
                <option key={m} value={m} disabled={m === 'AUTO' && !status?.execution.autoEnabled}>
                  {m === 'CONFIRM' ? 'CONFIRM-TO-TRADE' : m}
                  {m === 'AUTO' && !status?.execution.autoEnabled ? ' (disabled)' : ''}
                </option>
              ))}
            </select>
          </Field>
          <p className="muted small">{MODE_TEXT[s.analysisMode]}</p>
          <Field label="Default symbols" hint="Comma-separated, e.g. EURUSD, XAUUSD, NAS100">
            <input value={symbols} onChange={(e) => setSymbols(e.target.value)} />
          </Field>
          <fieldset className="field">
            <span>Default timeframes</span>
            <div className="chips">
              {TIMEFRAMES.map((t) => {
                const on = s.defaultTimeframes.includes(t);
                return (
                  <button type="button" key={t} className={on ? 'chip on' : 'chip'} aria-pressed={on} onClick={() => update('defaultTimeframes', on ? s.defaultTimeframes.filter((x) => x !== t) : ([...s.defaultTimeframes, t] as Timeframe[]))}>
                    {t}
                  </button>
                );
              })}
            </div>
          </fieldset>
          <label className="check">
            <input type="checkbox" checked={s.autoScan} onChange={(e) => update('autoScan', e.target.checked)} /> Background scanning of my default markets (server-side, requires market data)
          </label>
        </Panel>
        <Panel title="Risk preferences" kicker="RISK ENGINE">
          <div className="form-row">
            <Field label="Account balance"><input inputMode="decimal" value={s.risk.accountBalance ?? ''} onChange={(e) => update('risk', { ...s.risk, accountBalance: e.target.value ? Number(e.target.value) : null })} /></Field>
            <Field label="Currency"><input value={s.risk.accountCurrency} maxLength={3} onChange={(e) => update('risk', { ...s.risk, accountCurrency: e.target.value.toUpperCase() })} /></Field>
          </div>
          <div className="form-row">
            <Field label="Risk per trade %"><input inputMode="decimal" value={s.risk.riskPercent} onChange={(e) => update('risk', { ...s.risk, riskPercent: Number(e.target.value) })} /></Field>
            <Field label="Preferred minimum R:R"><input inputMode="decimal" value={s.risk.minRiskReward} onChange={(e) => update('risk', { ...s.risk, minRiskReward: Number(e.target.value) })} /></Field>
          </div>
        </Panel>
        <Panel title="Notifications" kicker="ALERTS">
          {(['inApp', 'signals', 'execution', 'system'] as const).map((k) => (
            <label className="check" key={k}>
              <input type="checkbox" checked={s.notifications[k]} onChange={(e) => update('notifications', { ...s.notifications, [k]: e.target.checked })} />
              {{ inApp: 'In-app notifications', signals: 'Signal alerts', execution: 'Execution confirmations', system: 'System notices' }[k]}
            </label>
          ))}
          <label className="check">
            <input type="checkbox" checked={s.notifications.email} disabled={!me!.email.verificationAvailable || !me!.email.verified} onChange={(e) => update('notifications', { ...s.notifications, email: e.target.checked })} />
            Email notifications {!me!.email.verificationAvailable ? '(email not configured on server)' : !me!.email.verified ? '(verify your email first)' : ''}
          </label>
          <label className="check">
            <input type="checkbox" checked={s.notifications.push} disabled={!pushSupported() || !status?.push.configured} onChange={(e) => void togglePush(e.target.checked)} />
            Push notifications on this device {!status?.push.configured ? '(not configured on server)' : !pushSupported() ? '(not supported here — on iPhone, add DEMIGOD to your Home Screen first)' : ''}
          </label>
          {pushMsg && <p className="small muted">{pushMsg}</p>}
        </Panel>
        <Panel title="Save" kicker="SETTINGS">
          {error ? <FailureState error={error} compact /> : null}
          {saved && <Notice tone="ok">Settings saved.</Notice>}
          <button className="primary wide">Save settings</button>
        </Panel>
      </form>
      <div className="grid two">
        <Panel title="Account" kicker="SECURITY">
          <KV items={[['NAME', me!.user.displayName], ['EMAIL', me!.user.email], ['ROLE', me!.user.role], ['EMAIL STATUS', me!.email.verified ? 'Verified' : 'Not verified']]} />
          <EmailVerification />
          <form
            className="form"
            onSubmit={async (e) => {
              e.preventDefault();
              setPwError(null);
              try {
                await post('/auth/change-password', { currentPassword: pw.current, newPassword: pw.next });
                setPw({ current: '', next: '' });
                alert('Password changed. Other sessions were signed out.');
              } catch (err) {
                setPwError(err);
              }
            }}
          >
            <Field label="Current password"><input type="password" autoComplete="current-password" value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} /></Field>
            <Field label="New password" hint="At least 10 characters"><input type="password" autoComplete="new-password" value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} /></Field>
            {pwError ? <FailureState error={pwError} compact /> : null}
            <button className="secondary" disabled={!pw.current || pw.next.length < 10}>Change password</button>
          </form>
        </Panel>
        <SecurityPanel />
        <Panel title="Licence & device" kicker="ENTITLEMENT" actions={<Link className="link" to="/activate">Manage →</Link>}>
          <p>State: <b>{me!.licence.state.replace(/_/g, ' ')}</b></p>
          <LicenceSummary status={me!.licence} />
        </Panel>
        <Panel title="About & legal" kicker="VERSION">
          <KV items={[['APP VERSION', APP_VERSION], ['STRATEGY', status?.strategy.version ?? '—'], ['MARKET DATA', status?.marketData.configured ? status.marketData.provider : 'NOT CONFIGURED'], ['AI PROVIDER', status?.ai.configured ? `${status.ai.provider} · ${status.ai.model}` : 'NOT CONFIGURED']]} />
          <p className="fine">{PRODUCER_ATTRIBUTION} · <Link to="/about">About, risk disclosure & licence terms</Link></p>
        </Panel>
      </div>
    </Page>
  );
}

function SecurityPanel() {
  const { me, refresh } = useAuth();
  const [setup, setSetup] = useState<{ secret: string; otpauthUri: string } | null>(null);
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const mfa = me!.mfa;
  const [codes, setCodes] = useState<string[] | null>(null);
  const [regenCode, setRegenCode] = useState('');

  async function run(fn: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Panel title="Two-factor authentication" kicker="SECURITY">
      {mfa.requiredForStaff && !mfa.verified && <Notice tone="warn">Your role requires two-factor authentication before the CodePhantom Admin console can be used.</Notice>}
      <p>
        Status: <b>{mfa.enabled ? 'ENABLED' : 'NOT ENABLED'}</b>
        {mfa.enabled && !mfa.verified && <span className="muted small"> — this session was not verified with a code; sign in again to use admin features.</span>}
      </p>
      {!mfa.enabled && !setup && (
        <button className="secondary" disabled={busy} onClick={() => void run(async () => setSetup(await post<{ secret: string; otpauthUri: string }>('/auth/mfa/setup')))}>
          Set up authenticator app
        </button>
      )}
      {!mfa.enabled && setup && (
        <form
          className="form"
          onSubmit={(e) => {
            e.preventDefault();
            void run(async () => {
              const r = await post<{ recoveryCodes: string[] }>('/auth/mfa/enable', { code });
              setCodes(r.recoveryCodes);
              setSetup(null);
              setCode('');
              await refresh();
            });
          }}
        >
          <p className="muted small">
            Add DEMIGOD to an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password, Authy…). On this phone, <a href={setup.otpauthUri}>open in authenticator app</a>, or enter this key manually:
          </p>
          <div className="token-box">
            <code>{setup.secret.replace(/(.{4})/g, '$1 ').trim()}</code>
          </div>
          <Field label="6-digit code from the app">
            <input value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} inputMode="numeric" autoComplete="one-time-code" />
          </Field>
          {error ? <FailureState error={error} compact /> : null}
          <button className="primary" disabled={busy || code.length !== 6}>Enable two-factor authentication</button>
        </form>
      )}
      {codes && <RecoveryCodes codes={codes} onDone={() => setCodes(null)} />}
      {mfa.enabled && !codes && (
        <>
          <p className="small">
            Recovery codes remaining: <b className={mfa.recoveryCodesRemaining <= 2 ? 'sell' : ''}>{mfa.recoveryCodesRemaining}</b>
          </p>
          <form
            className="row wrap"
            onSubmit={(e) => {
              e.preventDefault();
              void run(async () => {
                const r = await post<{ recoveryCodes: string[] }>('/auth/mfa/recovery-codes', { code: regenCode });
                setCodes(r.recoveryCodes);
                setRegenCode('');
                await refresh();
              });
            }}
          >
            <input className="small-input" value={regenCode} onChange={(e) => setRegenCode(e.target.value.replace(/\D/g, '').slice(0, 6))} inputMode="numeric" placeholder="6-digit code" aria-label="Authentication code to regenerate recovery codes" />
            <button className="ghost small" disabled={busy || regenCode.length !== 6}>New recovery codes</button>
          </form>
        </>
      )}
      {mfa.enabled && !codes && (
        <form
          className="form"
          onSubmit={(e) => {
            e.preventDefault();
            void run(async () => {
              await post('/auth/mfa/disable', { password, code });
              setPassword('');
              setCode('');
              await refresh();
            });
          }}
        >
          <Field label="Current password"><input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
          <Field label="Authentication code"><input value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} inputMode="numeric" autoComplete="one-time-code" /></Field>
          {error ? <FailureState error={error} compact /> : null}
          <button className="ghost danger" disabled={busy || !password || code.length !== 6}>Disable two-factor authentication</button>
        </form>
      )}
      <p className="fine">Lost your authenticator? CodePhantom support can reset two-factor authentication after verifying your identity.</p>
    </Panel>
  );
}

function RecoveryCodes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  const text = `DEMIGOD AI two-factor recovery codes\nEach code works once.\n\n${codes.join('\n')}\n`;
  const download = () => {
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'demigod-recovery-codes.txt';
    a.click();
    URL.revokeObjectURL(url);
  };
  return (
    <Notice tone="warn">
      <b>Save your recovery codes now.</b> Each code signs you in once if you lose your authenticator. They will not be shown again.
      <div className="codes-grid">
        {codes.map((c) => (
          <code key={c}>{c}</code>
        ))}
      </div>
      <div className="row wrap">
        <button type="button" className="ghost small" onClick={() => void navigator.clipboard?.writeText(text)}>Copy</button>
        <button type="button" className="ghost small" onClick={download}>Download .txt</button>
        <button type="button" className="secondary small" onClick={onDone}>I have saved them</button>
      </div>
    </Notice>
  );
}

function EmailVerification() {
  const { me } = useAuth();
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const e = me!.email;
  if (e.verified) return null;
  if (!e.verificationAvailable) {
    return <p className="fine">Email verification is not configured on this server. CodePhantom support can verify your email after confirming your identity.</p>;
  }
  return (
    <div>
      {e.verificationRequired && <Notice tone="warn">Your email must be verified before you can activate a licence.</Notice>}
      {sent ? (
        <Notice tone="ok">Verification email sent. Check your inbox.</Notice>
      ) : (
        <button
          type="button"
          className="ghost small"
          onClick={() =>
            void post('/auth/email/resend')
              .then(() => setSent(true))
              .catch(setError)
          }
        >
          Send verification email
        </button>
      )}
      {error ? <FailureState error={error} compact /> : null}
    </div>
  );
}
