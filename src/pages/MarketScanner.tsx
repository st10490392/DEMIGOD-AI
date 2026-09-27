import { Radar } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import type { ScanDTO, SignalDTO } from '../../shared/api-types';
import { TIMEFRAMES, type Timeframe } from '../../shared/domain';
import type { UserSettings } from '../../shared/schemas';
import { get, post } from '../api/client';
import { SignalLevels } from '../components/signals';
import { DirectionBadge, FailureState, Field, KV, Notice, Page, Panel } from '../components/ui';
import { fmtTime } from '../lib/format';
import { useAuth } from '../state/auth';
import { PlatformNotices } from './Dashboard';

interface ScanResponse {
  scan: ScanDTO;
  signal: SignalDTO | null;
  strategy: { id: string; version: string; name: string; placeholder: boolean };
  marketData: { provider: string; lastCandleTime: string | null; candles: number; stale: boolean } | null;
}

export default function MarketScanner() {
  const { status } = useAuth();
  const [symbols, setSymbols] = useState<{ symbol: string; description: string }[]>([]);
  const [symbol, setSymbol] = useState('EURUSD');
  const [timeframe, setTimeframe] = useState<Timeframe>('M15');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ScanResponse | null>(null);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    get<{ symbols: { symbol: string; description: string }[] }>('/market/symbols').then((r) => setSymbols(r.symbols)).catch(() => undefined);
    get<UserSettings>('/settings')
      .then((s) => {
        if (s.defaultSymbols[0]) setSymbol(s.defaultSymbols[0]);
        if (s.defaultTimeframes[0]) setTimeframe(s.defaultTimeframes[0]);
      })
      .catch(() => undefined);
  }, []);

  async function scan() {
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      setResult(await post<ScanResponse>('/scanner/scan', { symbol, timeframe }));
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  const r = result?.scan.result as { setupReasons?: string[]; invalidationReason?: string | null } | null;
  return (
    <Page>
      <PlatformNotices />
      <div className="scan">
        <Panel title="Market Scanner" kicker="DETERMINISTIC STRATEGY ENGINE">
          <p className="muted small">
            Scans real OHLC market data with the active DEMIGOD strategy ({status?.strategy.version ?? '…'}). No screenshots required. DEMIGOD never fabricates prices.
          </p>
          <div className="form-row">
            <Field label="Symbol">
              <select value={symbol} onChange={(e) => setSymbol(e.target.value)}>
                {(symbols.length ? symbols : [{ symbol, description: '' }]).map((s) => (
                  <option key={s.symbol} value={s.symbol}>
                    {s.symbol} {s.description && `— ${s.description}`}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Timeframe">
              <select value={timeframe} onChange={(e) => setTimeframe(e.target.value as Timeframe)}>
                {TIMEFRAMES.map((t) => (
                  <option key={t}>{t}</option>
                ))}
              </select>
            </Field>
          </div>
          <button className="primary wide" disabled={busy} onClick={() => void scan()}>
            <Radar size={16} aria-hidden /> {busy ? 'SCANNING MARKET…' : 'RUN SCAN'}
          </button>
        </Panel>
        <Panel className="result" kicker="RESULT">
          <div aria-live="polite">
            {error ? (
              <FailureState error={error} />
            ) : result ? (
              <>
                <DirectionBadge direction={result.signal?.direction ?? 'NO_TRADE'} large />
                {result.strategy.placeholder && <Notice tone="info">Placeholder strategy — no trading rules were evaluated.</Notice>}
                {result.signal ? (
                  <>
                    <SignalLevels s={result.signal} />
                    <Link className="primary wide as-button" to={`/signals/${result.signal.id}`}>
                      Review setup →
                    </Link>
                  </>
                ) : (
                  <p className="muted">NO TRADE — the strategy evaluated the market and found no qualifying setup.</p>
                )}
                {r?.setupReasons?.map((x, i) => (
                  <p key={i} className="reason">
                    • {x}
                  </p>
                ))}
                <KV
                  items={[
                    ['STRATEGY', `${result.strategy.version}`],
                    ['DATA', result.marketData ? `${result.marketData.provider} · ${result.marketData.candles} candles` : '—'],
                    ['LAST CANDLE', fmtTime(result.marketData?.lastCandleTime)],
                    ['SCANNED', fmtTime(result.scan.createdAt)],
                  ]}
                />
              </>
            ) : (
              <p className="muted">Choose a market and run a scan.</p>
            )}
          </div>
        </Panel>
      </div>
    </Page>
  );
}
