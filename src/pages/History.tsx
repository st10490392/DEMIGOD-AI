import { History as HistoryIcon } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import type { ScanDTO, SignalDTO } from '../../shared/api-types';
import { FAILURE_TITLES, failureKindFor } from '../../shared/errors';
import { get } from '../api/client';
import { SignalRow } from '../components/signals';
import { Empty, FailureState, Page, Panel, Spinner, useLoad } from '../components/ui';
import { fmtTime } from '../lib/format';

const OUTCOME_LABEL: Record<ScanDTO['outcome'], string> = { SIGNAL: 'SIGNAL', NO_TRADE: 'NO TRADE', FAILED: 'FAILED', NOT_TRADEABLE: 'FAILED VALIDATION' };

export default function History() {
  const [tab, setTab] = useState<'signals' | 'scans'>('signals');
  const [kind, setKind] = useState('');
  const signals = useLoad((s) => get<{ items: SignalDTO[] }>('/signals?limit=200', s));
  const scans = useLoad((s) => get<{ items: ScanDTO[] }>(`/scans?limit=200${kind ? `&kind=${kind}` : ''}`, s), [kind]);

  return (
    <Page>
      <Panel title="History" kicker="SCANS · SIGNALS · OUTCOMES">
        <div className="chips" role="tablist">
          <button role="tab" aria-selected={tab === 'signals'} className={tab === 'signals' ? 'chip on' : 'chip'} onClick={() => setTab('signals')}>SIGNALS</button>
          <button role="tab" aria-selected={tab === 'scans'} className={tab === 'scans' ? 'chip on' : 'chip'} onClick={() => setTab('scans')}>ALL SCANS</button>
          {tab === 'scans' && (
            <select className="chip-select" value={kind} onChange={(e) => setKind(e.target.value)} aria-label="Scan type">
              <option value="">All types</option>
              <option value="STRATEGY">Strategy scans</option>
              <option value="AI_CHART">AI chart scans</option>
            </select>
          )}
        </div>
        {tab === 'signals' ? (
          signals.loading ? <Spinner /> : signals.error ? <FailureState error={signals.error} /> : signals.data?.items.length ? (
            <div className="list">{signals.data.items.map((s) => <SignalRow key={s.id} s={s} />)}</div>
          ) : (
            <Empty icon={<HistoryIcon size={28} />} title="No signals recorded" />
          )
        ) : scans.loading ? <Spinner /> : scans.error ? <FailureState error={scans.error} /> : scans.data?.items.length ? (
          <div className="table-wrap">
            <table>
              <thead>
                <tr><th>Time</th><th>Type</th><th>Market</th><th>Engine</th><th>Result</th><th>Detail</th></tr>
              </thead>
              <tbody>
                {scans.data.items.map((s) => (
                  <tr key={s.id}>
                    <td>{fmtTime(s.createdAt)}</td>
                    <td>{s.kind === 'AI_CHART' ? 'AI chart' : 'Strategy'}{s.trigger === 'SCHEDULER' ? ' · auto' : ''}</td>
                    <td>{s.symbol ?? '—'} {s.timeframe ?? ''}</td>
                    <td className="mono">{s.strategyVersion ?? s.aiModel ?? '—'}</td>
                    <td><span className={`badge out-${s.outcome.toLowerCase()}`}>{OUTCOME_LABEL[s.outcome]}</span></td>
                    <td className="small">
                      {s.outcome === 'FAILED' && s.failureCode ? (
                        <span title={s.failureMessage ?? ''}>{FAILURE_TITLES[failureKindFor(s.failureCode)]} · {s.failureCode}</span>
                      ) : s.signalId ? (
                        <Link to={`/signals/${s.signalId}`}>View signal</Link>
                      ) : (
                        <span className="muted">{s.durationMs} ms</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty icon={<HistoryIcon size={28} />} title="No scans yet" />
        )}
      </Panel>
    </Page>
  );
}
