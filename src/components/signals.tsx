import { ChevronRight } from 'lucide-react';
import { Link } from 'react-router-dom';
import type { SignalDTO } from '../../shared/api-types';
import { fmtPct, fmtPrice, fmtRR, relTime } from '../lib/format';
import { DirectionBadge, KV, StatusBadge } from './ui';

const SOURCE_LABEL: Record<string, string> = { STRATEGY: 'Strategy', AI_CHART: 'AI chart', MANUAL: 'Manual', HYBRID: 'Hybrid' };

export function SignalRow({ s }: { s: SignalDTO }) {
  return (
    <Link to={`/signals/${s.id}`} className="signal-row">
      <DirectionBadge direction={s.direction} />
      <div className="grow">
        <b>
          {s.symbol} <span className="muted">· {s.timeframe}</span>
        </b>
        <small className="muted">
          {SOURCE_LABEL[s.source]} · {s.strategyVersion ?? s.aiModel ?? 'user'} · {relTime(s.detectedAt)}
        </small>
      </div>
      <div className="right hide-sm">
        <small className="muted">R:R</small>
        <b>{fmtRR(s.riskReward)}</b>
      </div>
      <StatusBadge status={s.status} />
      <ChevronRight size={16} className="muted" aria-hidden />
    </Link>
  );
}

export function SignalLevels({ s }: { s: Pick<SignalDTO, 'entry' | 'stopLoss' | 'takeProfits' | 'riskReward' | 'confidence' | 'symbol' | 'timeframe'> }) {
  return (
    <KV
      items={[
        ['INSTRUMENT', s.symbol || 'N/A'],
        ['TIMEFRAME', s.timeframe || 'N/A'],
        ['ENTRY', fmtPrice(s.entry)],
        ['STOP LOSS', fmtPrice(s.stopLoss)],
        ['TAKE PROFIT', s.takeProfits.length ? s.takeProfits.map((t) => fmtPrice(t)).join(' / ') : '—'],
        ['R:R', fmtRR(s.riskReward)],
        ['CONFIDENCE', fmtPct(s.confidence)],
      ]}
    />
  );
}
