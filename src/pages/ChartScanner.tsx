import { Upload } from 'lucide-react';
import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import type { ScanDTO, SignalDTO } from '../../shared/api-types';
import { TIMEFRAMES } from '../../shared/domain';
import type { AiChartAnalysis } from '../../shared/schemas';
import { post } from '../api/client';
import { DirectionBadge, FailureState, Field, KV, Notice, Page, Panel } from '../components/ui';
import { fmtPct, fmtPrice } from '../lib/format';
import { useAuth } from '../state/auth';

interface ChartResponse {
  scan: ScanDTO;
  analysis: AiChartAnalysis;
  tradeable: boolean;
  validationIssues: string[];
  signal: SignalDTO | null;
  provider: string;
  model: string;
}

const MAX_BYTES = 5 * 1024 * 1024;

export default function ChartScanner() {
  const { status } = useAuth();
  const ref = useRef<HTMLInputElement>(null);
  const [img, setImg] = useState<string | null>(null);
  const [symbol, setSymbol] = useState('');
  const [timeframe, setTimeframe] = useState('');
  const [save, setSave] = useState(false);
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<ChartResponse | null>(null);
  const [error, setError] = useState<unknown>(null);

  function upload(f?: File) {
    setError(null);
    if (!f) return;
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(f.type)) return setError(new Error('Please choose a PNG, JPG or WEBP image.'));
    if (f.size > MAX_BYTES) return setError(new Error('Image is larger than 5 MB.'));
    const r = new FileReader();
    r.onload = () => {
      setImg(String(r.result));
      setRes(null);
    };
    r.readAsDataURL(f);
  }

  async function analyze() {
    if (!img) return;
    setBusy(true);
    setError(null);
    setRes(null);
    try {
      setRes(await post<ChartResponse>('/scanner/chart', { image: img, symbol: symbol || undefined, timeframe: timeframe || undefined, saveAsSignal: save }));
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  const a = res?.analysis;
  return (
    <Page>
      {status && !status.ai.configured && <Notice tone="warn">AI PROVIDER UNAVAILABLE — no AI provider is configured on the server, so chart analysis cannot run yet.</Notice>}
      <div className="scan">
        <Panel title="Chart Scanner" kicker="AI IMAGE ANALYSIS · SEPARATE FROM THE DETERMINISTIC STRATEGY">
          <input ref={ref} hidden type="file" accept="image/png,image/jpeg,image/webp" onChange={(e) => upload(e.target.files?.[0])} />
          {img ? (
            <div className="preview">
              <img src={img} alt="Uploaded chart" />
              <button onClick={() => ref.current?.click()}>Change chart</button>
            </div>
          ) : (
            <button className="drop" onClick={() => ref.current?.click()}>
              <Upload size={34} aria-hidden />
              <b>UPLOAD CHART SCREENSHOT</b>
              <span>PNG, JPG or WEBP · max 5 MB</span>
            </button>
          )}
          <div className="form-row">
            <Field label="Symbol (optional hint)">
              <input value={symbol} onChange={(e) => setSymbol(e.target.value.toUpperCase())} placeholder="e.g. XAUUSD" maxLength={20} />
            </Field>
            <Field label="Timeframe (optional hint)">
              <select value={timeframe} onChange={(e) => setTimeframe(e.target.value)}>
                <option value="">Detect</option>
                {TIMEFRAMES.map((t) => (
                  <option key={t}>{t}</option>
                ))}
              </select>
            </Field>
          </div>
          <label className="check">
            <input type="checkbox" checked={save} onChange={(e) => setSave(e.target.checked)} /> Save valid setups to Signals (marked as AI chart analysis)
          </label>
          <button disabled={!img || busy} className="primary wide" onClick={() => void analyze()}>
            {busy ? 'ANALYZING CHART…' : 'ANALYZE WITH AI'}
          </button>
        </Panel>
        <Panel className="result" kicker="AI ANALYSIS">
          <div aria-live="polite">
            {error ? (
              <FailureState error={error} />
            ) : a ? (
              <>
                <DirectionBadge direction={a.direction} large />
                {a.direction !== 'NO_TRADE' && !res!.tradeable && (
                  <Notice tone="danger">
                    FAILED VALIDATION — the AI suggested a {a.direction} but it did not pass DEMIGOD's checks. Do not treat this as a trade.
                    <ul>
                      {res!.validationIssues.map((i) => (
                        <li key={i}>{i}</li>
                      ))}
                    </ul>
                  </Notice>
                )}
                <KV
                  items={[
                    ['CONFIDENCE', fmtPct(a.confidence)],
                    ['INSTRUMENT', a.instrument ?? 'Not identifiable'],
                    ['TIMEFRAME', a.timeframe ?? 'Not identifiable'],
                    ['ENTRY', fmtPrice(a.entry)],
                    ['STOP LOSS', fmtPrice(a.stopLoss)],
                    ['TARGETS', a.takeProfits.length ? a.takeProfits.map(fmtPrice).join(' / ') : '—'],
                    ['PRICE SCALE', a.priceScaleReadable ? 'Readable' : 'Not readable'],
                    ['MODEL', `${res!.provider} · ${res!.model}`],
                  ]}
                />
                {a.reasoning.map((x, i) => (
                  <p key={i} className="reason">
                    • {x}
                  </p>
                ))}
                {a.warnings.map((x, i) => (
                  <p key={i} className="reason warn">
                    ⚠ {x}
                  </p>
                ))}
                {res!.signal && (
                  <Link className="primary wide as-button" to={`/signals/${res!.signal.id}`}>
                    Review saved setup →
                  </Link>
                )}
                <p className="fine">AI chart analysis is educational and can be wrong. It is not produced by the DEMIGOD strategy and is not financial advice.</p>
              </>
            ) : (
              <p className="muted">Upload a chart screenshot and run the analysis.</p>
            )}
          </div>
        </Panel>
      </div>
    </Page>
  );
}
