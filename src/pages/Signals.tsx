import { Plus, Signal } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import type { ExecutionResultDTO, PositionDTO, SignalDTO, SignalReviewDTO } from '../../shared/api-types';
import { SIGNAL_OUTCOMES, TIMEFRAMES } from '../../shared/domain';
import { canTransition } from '../../shared/signal-state';
import { get, newIdempotencyKey, post } from '../api/client';
import { SignalLevels, SignalRow } from '../components/signals';
import { DirectionBadge, Empty, FailureState, Field, KV, Notice, Page, Panel, Spinner, StatusBadge, useLoad } from '../components/ui';
import { fmtPrice, fmtTime } from '../lib/format';
import { useAuth } from '../state/auth';

const FILTERS = ['', 'PENDING_REVIEW', 'APPROVED', 'ACTIVE', 'COMPLETED', 'REJECTED', 'EXPIRED'];

export default function Signals() {
  const [status, setStatus] = useState('');
  const [showManual, setShowManual] = useState(false);
  const list = useLoad((s) => get<{ items: SignalDTO[] }>(`/signals?limit=100${status ? `&status=${status}` : ''}`, s), [status]);
  return (
    <Page>
      <Panel
        title="Signals"
        kicker="SETUPS AWAITING YOUR DECISION"
        actions={
          <button className="secondary small" onClick={() => setShowManual((v) => !v)}>
            <Plus size={14} aria-hidden /> Manual setup
          </button>
        }
      >
        {showManual && <ManualSignalForm onDone={() => { setShowManual(false); list.reload(); }} />}
        <div className="chips" role="tablist" aria-label="Filter by status">
          {FILTERS.map((f) => (
            <button key={f || 'all'} role="tab" aria-selected={status === f} className={status === f ? 'chip on' : 'chip'} onClick={() => setStatus(f)}>
              {f ? f.replace('_', ' ') : 'ALL'}
            </button>
          ))}
        </div>
        {list.loading ? <Spinner /> : list.error ? <FailureState error={list.error} /> : list.data?.items.length ? (
          <div className="list">{list.data.items.map((s) => <SignalRow key={s.id} s={s} />)}</div>
        ) : (
          <Empty icon={<Signal size={28} />} title="No signals" text="Signals from the strategy scanner, AI chart analysis and manual setups appear here." />
        )}
      </Panel>
    </Page>
  );
}

function ManualSignalForm({ onDone }: { onDone: () => void }) {
  const [f, setF] = useState({ symbol: '', timeframe: 'H1', direction: 'BUY', entry: '', stopLoss: '', tp: '', note: '' });
  const [error, setError] = useState<unknown>(null);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await post('/signals/manual', {
        symbol: f.symbol,
        timeframe: f.timeframe,
        direction: f.direction,
        entry: Number(f.entry),
        stopLoss: Number(f.stopLoss),
        takeProfits: f.tp.split(/[,\s/]+/).filter(Boolean).map(Number),
        ...(f.note ? { note: f.note } : {}),
      });
      onDone();
    } catch (err) {
      setError(err);
    }
  }
  return (
    <form className="form inset" onSubmit={submit}>
      <p className="muted small">Record your own setup to track it and paper-trade it. Manual setups are labelled and are never eligible for live execution.</p>
      <div className="form-row">
        <Field label="Symbol"><input value={f.symbol} onChange={(e) => setF({ ...f, symbol: e.target.value.toUpperCase() })} required /></Field>
        <Field label="Timeframe"><select value={f.timeframe} onChange={set('timeframe')}>{TIMEFRAMES.map((t) => <option key={t}>{t}</option>)}</select></Field>
        <Field label="Direction"><select value={f.direction} onChange={set('direction')}><option>BUY</option><option>SELL</option></select></Field>
      </div>
      <div className="form-row">
        <Field label="Entry"><input inputMode="decimal" value={f.entry} onChange={set('entry')} required /></Field>
        <Field label="Stop loss"><input inputMode="decimal" value={f.stopLoss} onChange={set('stopLoss')} required /></Field>
        <Field label="Take profit(s)" hint="Comma-separated"><input inputMode="decimal" value={f.tp} onChange={set('tp')} required /></Field>
      </div>
      <Field label="Reason (optional)"><input value={f.note} onChange={set('note')} maxLength={1000} /></Field>
      {error ? <FailureState error={error} compact /> : null}
      <button className="primary">Save setup</button>
    </form>
  );
}

export function SignalDetail() {
  const { id } = useParams();
  const nav = useNavigate();
  const { status } = useAuth();
  const sig = useLoad((s) => get<SignalDTO>(`/signals/${id}`, s), [id]);
  const positions = useLoad((s) => get<{ items: PositionDTO[] }>('/positions?limit=200', s), [id]);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [risk, setRisk] = useState('');

  if (sig.loading) return <Page><Spinner /></Page>;
  if (sig.error || !sig.data) return <Page><FailureState error={sig.error} /></Page>;
  const s = sig.data;
  const pos = positions.data?.items.find((p) => p.signalId === s.id);

  async function act(fn: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
      sig.reload();
      positions.reload();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  const openPaper = () =>
    act(() =>
      post<ExecutionResultDTO>('/execution', {
        idempotencyKey: newIdempotencyKey(),
        command: 'OPEN_TRADE',
        venue: 'PAPER',
        signalId: s.id,
        orderType: 'MARKET',
        ...(risk ? { requestedRiskPercent: Number(risk) } : {}),
        requestedAt: new Date().toISOString(),
      }),
    );

  return (
    <Page>
      <button className="ghost small" onClick={() => nav(-1)}>← Back</button>
      <div className="grid two">
        <Panel title={`${s.symbol} · ${s.timeframe}`} kicker={`${s.source.replace('_', ' ')} SIGNAL`} actions={<StatusBadge status={s.status} />}>
          <DirectionBadge direction={s.direction} large />
          {s.source !== 'STRATEGY' && <Notice tone="info">{s.source === 'AI_CHART' ? 'AI chart analysis' : 'Manual setup'} — not produced by the deterministic DEMIGOD strategy.</Notice>}
          <SignalLevels s={s} />
          <h4>Setup reasons</h4>
          {s.setupReasons.map((r, i) => <p key={i} className="reason">• {r}</p>)}
          {s.invalidationReason && <p className="reason">Invalidation: {s.invalidationReason}</p>}
          {s.warnings.map((w, i) => <p key={i} className="reason warn">⚠ {w}</p>)}
          <KV
            items={[
              ['STRATEGY', s.strategyVersion ?? '—'],
              ['AI MODEL', s.aiModel ? `${s.aiProvider} · ${s.aiModel}` : '—'],
              ['MODE', s.analysisMode],
              ['DETECTED', fmtTime(s.detectedAt)],
              ['EXPIRES', fmtTime(s.expiresAt)],
              ['CANDLE', fmtTime(s.candleTime)],
            ]}
          />
        </Panel>
        <div className="stack">
          <Panel title="Risk" kicker="RISK ENGINE">
            {s.risk ? (
              <KV
                items={[
                  ['STOP DISTANCE', fmtPrice(s.risk.stopDistance)],
                  ['RISK AMOUNT', s.risk.riskAmount !== null ? String(s.risk.riskAmount) : 'Set account balance in Settings'],
                  ['PRIMARY R:R', s.risk.primaryRiskReward ? `1:${s.risk.primaryRiskReward}` : '—'],
                  ['TARGETS', s.risk.targets.map((t) => `${fmtPrice(t.price)} (1:${t.riskReward})`).join(', ') || '—'],
                ]}
              />
            ) : <p className="muted">No risk profile.</p>}
            {s.risk?.warnings.map((w, i) => <p key={i} className="reason warn">⚠ {w}</p>)}
          </Panel>
          <Panel title="Decision" kicker="YOU DECIDE">
            {error ? <FailureState error={error} compact /> : null}
            {s.executable ? (
              <>
                <div className="row wrap">
                  {canTransition(s.status, 'APPROVED') && <button className="secondary" disabled={busy} onClick={() => act(() => post(`/signals/${s.id}/approve`))}>Approve</button>}
                  {canTransition(s.status, 'REJECTED') && <button className="ghost" disabled={busy} onClick={() => act(() => post(`/signals/${s.id}/reject`))}>Reject</button>}
                </div>
                <div className="execute">
                  <Field label="Risk % for this trade (optional)" hint="Defaults to your Settings value. The server enforces its maximum.">
                    <input inputMode="decimal" value={risk} onChange={(e) => setRisk(e.target.value)} placeholder="e.g. 1" />
                  </Field>
                  <button className="primary wide" disabled={busy || !status?.execution.paperEnabled || status?.execution.halted} onClick={() => void openPaper()}>
                    APPROVE & OPEN PAPER TRADE
                  </button>
                  <p className="fine">
                    Paper (simulated) execution only. Live, real-money execution is disabled on this server{status?.execution.halted ? ' and the kill switch is engaged' : ''}.
                  </p>
                </div>
              </>
            ) : (
              <p className="muted">This signal is {s.status.replace('_', ' ').toLowerCase()} and cannot be executed.</p>
            )}
            {canTransition(s.status, 'CANCELLED') && !s.executable && s.status !== 'ACTIVE' && (
              <button className="ghost small" onClick={() => act(() => post(`/signals/${s.id}/cancel`))}>Cancel signal</button>
            )}
            {pos && (
              <p>
                Position: <Link to="/paper">{pos.status} · filled {fmtPrice(pos.fillPrice)} ({pos.fillSource.replace(/_/g, ' ').toLowerCase()})</Link>
              </p>
            )}
          </Panel>
          {s.direction !== 'NO_TRADE' && <ReviewPanel s={s} />}
          {s.direction !== 'NO_TRADE' && <OutcomePanel s={s} onSaved={sig.reload} />}
        </div>
      </div>
    </Page>
  );
}

function OutcomePanel({ s, onSaved }: { s: SignalDTO; onSaved: () => void }) {
  const [outcome, setOutcome] = useState(s.outcome ?? 'WIN');
  const [r, setR] = useState(s.outcomeR?.toString() ?? '');
  const [note, setNote] = useState(s.outcomeNote ?? '');
  const [error, setError] = useState<unknown>(null);
  const locked = s.outcomeSource === 'PAPER_POSITION';
  return (
    <Panel title="Outcome" kicker={s.outcome ? `RECORDED · ${s.outcomeSource?.replace('_', ' ')}` : 'NOT RECORDED'}>
      {s.outcome && <p><b>{s.outcome}</b> {s.outcomeR !== null && `(${s.outcomeR}R)`} {s.outcomeNote && `— ${s.outcomeNote}`}</p>}
      {!locked && (
        <form
          className="form"
          onSubmit={async (e) => {
            e.preventDefault();
            try {
              await post(`/signals/${s.id}/outcome`, { outcome, resultR: r === '' ? null : Number(r), ...(note ? { note } : {}) });
              onSaved();
            } catch (err) {
              setError(err);
            }
          }}
        >
          <p className="muted small">DEMIGOD never infers outcomes. Record what actually happened if you traded this setup yourself.</p>
          <div className="form-row">
            <Field label="Outcome"><select value={outcome} onChange={(e) => setOutcome(e.target.value as typeof outcome)}>{SIGNAL_OUTCOMES.map((o) => <option key={o}>{o}</option>)}</select></Field>
            <Field label="Result (R)"><input inputMode="decimal" value={r} onChange={(e) => setR(e.target.value)} placeholder="e.g. 2 or -1" /></Field>
          </div>
          <Field label="Note"><input value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} /></Field>
          {error ? <FailureState error={error} compact /> : null}
          <button className="secondary">Save outcome</button>
        </form>
      )}
    </Panel>
  );
}

const VERDICT_TONE: Record<SignalReviewDTO['verdict'], string> = { SUPPORTS: 'buy', CAUTION: 'none', CONTRADICTS: 'sell', INSUFFICIENT_DATA: 'muted' };

function ReviewPanel({ s }: { s: SignalDTO }) {
  const { status } = useAuth();
  const reviews = useLoad((sig) => get<{ items: SignalReviewDTO[] }>(`/signals/${s.id}/reviews`, sig), [s.id]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const request = async () => {
    setBusy(true);
    setError(null);
    try {
      await post(`/signals/${s.id}/reviews`);
      reviews.reload();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Panel title="AI review" kicker="ADVISORY · CANNOT CHANGE THIS SETUP" actions={<Link className="link" to={`/demi?signal=${s.id}`}>Ask DEMI →</Link>}>
      <p className="muted small">An independent AI opinion on this setup using the data DEMIGOD holds. It never changes direction, levels or status.</p>
      {reviews.data?.items.map((r) => (
        <div key={r.id} className="review">
          <b className={VERDICT_TONE[r.verdict]}>{r.verdict.replace('_', ' ')}</b>
          <small className="muted"> · {r.model} · {r.dataUsed === 'CANDLES' ? 'with market candles' : 'setup only, no market data'} · {fmtTime(r.createdAt)}{r.trigger === 'AUTO' ? ' · automatic' : ''}</small>
          <p className="reason">{r.summary}</p>
          {r.risks.map((x, i) => <p key={i} className="reason warn">⚠ {x}</p>)}
        </div>
      ))}
      {error ? <FailureState error={error} compact /> : null}
      <button className="secondary small" disabled={busy || !status?.ai.configured} onClick={() => void request()}>
        {busy ? 'Reviewing…' : status?.ai.configured ? 'Request AI review' : 'AI provider not configured'}
      </button>
    </Panel>
  );
}
