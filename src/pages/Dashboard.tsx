import { KeyRound, Radar, ScanSearch, Upload } from 'lucide-react';
import { Link, useNavigate } from 'react-router-dom';
import type { SignalDTO } from '../../shared/api-types';
import { get } from '../api/client';
import { SignalRow } from '../components/signals';
import { Empty, Notice, Page, Panel, Spinner, useLoad } from '../components/ui';
import { fmtPct, fmtRR } from '../lib/format';
import { useAuth } from '../state/auth';

export function PlatformNotices() {
  const { status, licensed } = useAuth();
  return (
    <>
      {!licensed && (
        <Notice tone="warn">
          <KeyRound size={16} aria-hidden /> Your licence is not active on this device. <Link to="/activate">Activate licence →</Link>
        </Notice>
      )}
      {status?.strategy.placeholder && (
        <Notice tone="info">
          STRATEGY NOT INTEGRATED — the final DEMIGOD strategy ({'DEMIGOD-SDCRT-v1.0'}) has not been installed yet. The deterministic scanner runs the
          placeholder <code>{status.strategy.version}</code>, which never produces trade setups.
        </Notice>
      )}
      {status && !status.marketData.configured && <Notice tone="warn">MARKET DATA NOT CONFIGURED — live market scanning is unavailable until a market-data provider is configured on the server.</Notice>}
      {status?.execution.halted && <Notice tone="danger">EXECUTION HALTED — the DEMIGOD kill switch is engaged. No orders (paper or live) will be accepted.</Notice>}
    </>
  );
}

export default function Dashboard() {
  const nav = useNavigate();
  const { status } = useAuth();
  const signals = useLoad((s) => get<{ items: SignalDTO[] }>('/signals?limit=5', s));
  const stats = useLoad((s) => get<{ signals: { byStatus: Record<string, number> }; paper: { open: number; closed: number; totalR: number } }>('/signals/stats', s));
  const latest = signals.data?.items[0];

  return (
    <Page>
      <PlatformNotices />
      <div className="hero">
        <div>
          <small>DEMIGOD AI</small>
          <h2>
            See the chart.
            <br />
            <em>Find the setup.</em>
          </h2>
          <p>Scan live markets with the DEMIGOD strategy engine, or upload a chart for AI analysis. Every setup comes with entry, stop, targets and risk — you decide.</p>
          <div className="row">
            <button className="primary" onClick={() => nav('/scanner')}>
              <Radar size={18} aria-hidden /> Scan Markets
            </button>
            <button className="secondary" onClick={() => nav('/chart')}>
              <Upload size={18} aria-hidden /> Scan a Chart
            </button>
          </div>
        </div>
        <div className="orb" aria-hidden>
          <Radar size={70} />
          <span>
            AI
            <br />
            {status?.ai.configured ? 'READY' : 'OFFLINE'}
          </span>
        </div>
      </div>
      <div className="stats">
        <Stat n="LATEST SIGNAL" v={latest ? `${latest.symbol} ${latest.direction === 'NO_TRADE' ? 'NO TRADE' : latest.direction}` : '—'} cls={latest?.direction === 'BUY' ? 'buy' : latest?.direction === 'SELL' ? 'sell' : ''} />
        <Stat n="CONFIDENCE" v={latest ? fmtPct(latest.confidence) : '—'} />
        <Stat n="RISK / REWARD" v={latest ? fmtRR(latest.riskReward) : '—'} />
        <Stat n="PENDING REVIEW" v={String(stats.data?.signals.byStatus.PENDING_REVIEW ?? 0)} />
        <Stat n="PAPER POSITIONS" v={stats.data ? `${stats.data.paper.open} open` : '—'} />
        <Stat n="STRATEGY" v={status?.strategy.version ?? '—'} small />
      </div>
      <Panel title="Recent signals" kicker="LATEST SETUPS" actions={<Link className="link" to="/signals">View all →</Link>}>
        {signals.loading ? (
          <Spinner />
        ) : signals.data?.items.length ? (
          <div className="list">{signals.data.items.map((s) => <SignalRow key={s.id} s={s} />)}</div>
        ) : (
          <Empty icon={<ScanSearch size={28} />} title="No signals yet" text="Run a market scan or analyse a chart to create your first setup." />
        )}
      </Panel>
    </Page>
  );
}

function Stat({ n, v, cls = '', small }: { n: string; v: string; cls?: string; small?: boolean }) {
  return (
    <div className="stat">
      <small>{n}</small>
      <b className={`${cls} ${small ? 'smaller' : ''}`}>{v}</b>
    </div>
  );
}
