import { AlertTriangle, Ban, CloudOff, KeyRound, Loader2, Lock, ServerCrash, ShieldAlert, WifiOff } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { FAILURE_TITLES, failureKindFor, type FailureKind } from '../../shared/errors';
import { ApiError } from '../api/client';
import { directionClass, directionLabel } from '../lib/format';

export function Panel({ title, kicker, children, className = '', actions }: { title?: string; kicker?: string; children: ReactNode; className?: string; actions?: ReactNode }) {
  return (
    <section className={`panel ${className}`}>
      {(title || actions) && (
        <div className="panel-head">
          <div>
            {title && <h3>{title}</h3>}
            {kicker && <small className="kicker">{kicker}</small>}
          </div>
          {actions}
        </div>
      )}
      {children}
    </section>
  );
}

export function Page({ children }: { children: ReactNode }) {
  return <div className="page">{children}</div>;
}

export function Spinner({ label = 'Loading…' }: { label?: string }) {
  return (
    <div className="spinner" role="status">
      <Loader2 size={18} className="spin" aria-hidden /> {label}
    </div>
  );
}

const FAILURE_ICON: Record<FailureKind, typeof AlertTriangle> = {
  ANALYSIS_FAILED: AlertTriangle,
  MARKET_DATA_UNAVAILABLE: CloudOff,
  AI_PROVIDER_UNAVAILABLE: ServerCrash,
  LICENCE_INVALID: KeyRound,
  SERVICE_UNAVAILABLE: WifiOff,
  FEATURE_DISABLED: Ban,
  ACCESS_DENIED: Lock,
  REQUEST_REJECTED: ShieldAlert,
};

/**
 * Renders an API error as its specific failure state. Errors are never displayed
 * as NO TRADE — each category has its own title, icon and colour.
 */
export function FailureState({ error, compact }: { error: unknown; compact?: boolean }) {
  const e = error instanceof ApiError ? error : new ApiError('INTERNAL_ERROR', (error as Error)?.message ?? 'Unknown error', 0);
  const kind = failureKindFor(e.code);
  const Icon = FAILURE_ICON[kind];
  const details = Array.isArray(e.details) ? (e.details as unknown[]).map((d) => (typeof d === 'string' ? d : (d as { message?: string }).message ?? JSON.stringify(d))) : [];
  return (
    <div className={`failure failure-${kind.toLowerCase()} ${compact ? 'compact' : ''}`} role="alert">
      <Icon size={compact ? 18 : 28} aria-hidden />
      <div>
        <strong>{FAILURE_TITLES[kind]}</strong>
        <p>{e.message}</p>
        {details.length > 0 && (
          <ul>
            {details.slice(0, 6).map((d, i) => (
              <li key={i}>{d}</li>
            ))}
          </ul>
        )}
        {e.code === 'MFA_REQUIRED' && (
          <Link className="link" to="/settings">
            Set up two-factor authentication →
          </Link>
        )}
        {kind === 'LICENCE_INVALID' && (
          <Link className="link" to="/activate">
            Manage licence →
          </Link>
        )}
        <small className="code">{e.code}</small>
      </div>
    </div>
  );
}

export function DirectionBadge({ direction, large }: { direction: string; large?: boolean }) {
  return <span className={`dir ${directionClass(direction)} ${large ? 'large' : ''}`}>{directionLabel(direction)}</span>;
}

export function StatusBadge({ status }: { status: string }) {
  return <span className={`badge st-${status.toLowerCase()}`}>{status.replace(/_/g, ' ')}</span>;
}

export function KV({ items }: { items: [string, ReactNode][] }) {
  return (
    <dl className="kv">
      {items.map(([k, v]) => (
        <div key={k}>
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
      {hint && <small>{hint}</small>}
    </label>
  );
}

export function Empty({ icon, title, text, children }: { icon?: ReactNode; title: string; text?: string; children?: ReactNode }) {
  return (
    <div className="empty">
      {icon}
      <h3>{title}</h3>
      {text && <p>{text}</p>}
      {children}
    </div>
  );
}

export function Notice({ tone = 'info', children }: { tone?: 'info' | 'warn' | 'danger' | 'ok'; children: ReactNode }) {
  return <div className={`notice notice-${tone}`}>{children}</div>;
}

/** Tiny data hook: loads on mount / when deps change, exposes error distinctly from data. */
export function useLoad<T>(fn: (signal: AbortSignal) => Promise<T>, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const ctrl = new AbortController();
    setLoading(true);
    fn(ctrl.signal)
      .then((d) => {
        setData(d);
        setError(null);
      })
      .catch((e) => {
        if ((e as Error).name !== 'AbortError') setError(e);
      })
      .finally(() => setLoading(false));
    return () => ctrl.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick]);
  return { data, error, loading, reload: () => setTick((t) => t + 1), setData };
}
