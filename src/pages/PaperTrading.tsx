import { Wallet } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import type { PositionDTO } from '../../shared/api-types';
import { get, newIdempotencyKey, post } from '../api/client';
import { DirectionBadge, Empty, FailureState, Notice, Page, Panel, Spinner, useLoad } from '../components/ui';
import { fmtPrice, fmtTime } from '../lib/format';
import { useAuth } from '../state/auth';

export default function PaperTrading() {
  const { status } = useAuth();
  const positions = useLoad((s) => get<{ items: PositionDTO[] }>('/positions?limit=200', s));
  const stats = useLoad((s) => get<{ paper: { open: number; closed: number; wins: number; losses: number; totalR: number } }>('/signals/stats', s));
  const [error, setError] = useState<unknown>(null);
  const [exit, setExit] = useState<Record<string, string>>({});
  const [editing, setEditing] = useState<{ id: string; sl: string; tp: string } | null>(null);

  async function saveLevels(p: PositionDTO) {
    if (!editing) return;
    setError(null);
    const send = (command: 'MODIFY_STOP' | 'MODIFY_TARGET', level: object) =>
      post('/execution', { idempotencyKey: newIdempotencyKey(), command, venue: 'PAPER', positionId: p.id, ...level, requestedAt: new Date().toISOString() });
    try {
      if (editing.sl && Number(editing.sl) !== p.stopLoss) await send('MODIFY_STOP', { stopLoss: Number(editing.sl) });
      if (editing.tp && Number(editing.tp) !== p.takeProfit) await send('MODIFY_TARGET', { takeProfit: Number(editing.tp) });
      setEditing(null);
      positions.reload();
    } catch (e) {
      setError(e);
    }
  }

  async function close(p: PositionDTO) {
    setError(null);
    try {
      await post('/execution', {
        idempotencyKey: newIdempotencyKey(),
        command: 'CLOSE_TRADE',
        venue: 'PAPER',
        positionId: p.id,
        ...(exit[p.id] ? { exitPrice: Number(exit[p.id]) } : {}),
        requestedAt: new Date().toISOString(),
      });
      positions.reload();
      stats.reload();
    } catch (e) {
      setError(e);
    }
  }

  const st = stats.data?.paper;
  return (
    <Page>
      <Notice tone="info">PAPER / DEMO MODE — simulated positions only. No broker is connected and no real money is used. Live execution is disabled server-side.</Notice>
      <Notice tone={status?.marketData.configured ? 'ok' : 'warn'}>
        {status?.marketData.configured
          ? 'Market monitor active: open paper positions close automatically when a closed candle reaches the stop loss or take profit (stop assumed first if both are touched in one candle).'
          : 'MARKET DATA NOT CONFIGURED — paper positions are not monitored automatically; close them manually with an exit price.'}
      </Notice>
      {status?.execution.halted && <Notice tone="danger">EXECUTION HALTED by the kill switch.</Notice>}
      <div className="stats">
        <div className="stat"><small>OPEN</small><b>{st?.open ?? '—'}</b></div>
        <div className="stat"><small>CLOSED</small><b>{st?.closed ?? '—'}</b></div>
        <div className="stat"><small>WINS / LOSSES</small><b>{st ? `${st.wins} / ${st.losses}` : '—'}</b></div>
        <div className="stat"><small>TOTAL (R)</small><b className={st && st.totalR > 0 ? 'buy' : st && st.totalR < 0 ? 'sell' : ''}>{st?.totalR ?? '—'}</b></div>
      </div>
      <Panel title="Paper positions" kicker="SIMULATED EXECUTION">
        {error ? <FailureState error={error} compact /> : null}
        {positions.loading ? <Spinner /> : positions.error ? <FailureState error={positions.error} /> : positions.data?.items.length ? (
          <div className="table-wrap">
            <table>
              <thead>
                <tr><th>Market</th><th>Side</th><th>Fill</th><th>SL</th><th>TP</th><th>Status</th><th>Result</th><th /></tr>
              </thead>
              <tbody>
                {positions.data.items.map((p) => (
                  <tr key={p.id}>
                    <td><Link to={`/signals/${p.signalId}`}>{p.symbol}</Link><br /><small className="muted">{fmtTime(p.openedAt)}</small></td>
                    <td><DirectionBadge direction={p.side} /></td>
                    <td>{fmtPrice(p.fillPrice)}<br /><small className="muted" title="How the simulated fill price was determined">{p.fillSource.replace(/_/g, ' ').toLowerCase()}</small></td>
                    <td>{fmtPrice(p.stopLoss)}{p.initialStopLoss !== p.stopLoss && <><br /><small className="muted">initial {fmtPrice(p.initialStopLoss)}</small></>}</td>
                    <td>{fmtPrice(p.takeProfit)}</td>
                    <td>{p.status}</td>
                    <td>
                      {p.realizedR !== null ? `${p.realizedR}R @ ${fmtPrice(p.exitPrice)}` : '—'}
                      {p.closeReason && <><br /><small className="muted">{p.closeReason.replace(/_/g, ' ').toLowerCase()}</small></>}
                    </td>
                    <td>
                      {p.status === 'OPEN' && editing?.id !== p.id && (
                        <div className="row wrap">
                          <input className="small-input" inputMode="decimal" placeholder={status?.marketData.configured ? 'Market' : 'Exit price'} value={exit[p.id] ?? ''} onChange={(e) => setExit({ ...exit, [p.id]: e.target.value })} aria-label="Exit price" />
                          <button className="ghost small" onClick={() => void close(p)}>Close</button>
                          <button className="ghost small" onClick={() => setEditing({ id: p.id, sl: String(p.stopLoss), tp: p.takeProfit !== null ? String(p.takeProfit) : '' })}>Edit SL/TP</button>
                        </div>
                      )}
                      {p.status === 'OPEN' && editing?.id === p.id && (
                        <div className="row wrap">
                          <input className="small-input" inputMode="decimal" value={editing.sl} onChange={(e) => setEditing({ ...editing, sl: e.target.value })} aria-label="New stop loss" placeholder="Stop loss" />
                          <input className="small-input" inputMode="decimal" value={editing.tp} onChange={(e) => setEditing({ ...editing, tp: e.target.value })} aria-label="New take profit" placeholder="Take profit" />
                          <button className="secondary small" onClick={() => void saveLevels(p)}>Save</button>
                          <button className="ghost small" onClick={() => setEditing(null)}>Cancel</button>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty icon={<Wallet size={28} />} title="No paper positions" text="Open a paper trade from any executable signal to test the approval-to-execution flow without real capital." />
        )}
      </Panel>
    </Page>
  );
}
