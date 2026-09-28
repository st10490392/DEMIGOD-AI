import { useEffect, useMemo, useState } from 'react';
import { assessRisk } from '../../shared/risk';
import type { UserSettings } from '../../shared/schemas';
import { INSTRUMENT_PROFILES } from '../../shared/instruments';
import { get } from '../api/client';
import { Field, KV, Notice, Page, Panel } from '../components/ui';
import { fmtPrice } from '../lib/format';

const num = (s: string) => (s.trim() === '' ? null : Number(s));

export default function RiskEngine() {
  const [direction, setDirection] = useState<'BUY' | 'SELL'>('BUY');
  const [balance, setBalance] = useState('10000');
  const [currency, setCurrency] = useState('USD');
  const [riskPct, setRiskPct] = useState('1');
  const [entry, setEntry] = useState('');
  const [sl, setSl] = useState('');
  const [tps, setTps] = useState('');
  const [pointSize, setPointSize] = useState('');
  const [valuePerPoint, setValuePerPoint] = useState('');
  const [minRR, setMinRR] = useState(1.5);
  const [symbol, setSymbol] = useState('');
  const [specNotes, setSpecNotes] = useState<string[]>([]);

  async function loadSpec(sym: string) {
    setSymbol(sym);
    setSpecNotes([]);
    if (!sym) return;
    try {
      const r = await get<{ spec: { pointSize?: number; valuePerPointPerLot?: number } | null; notes: string[] }>(`/risk/instrument?symbol=${sym}&currency=${currency}`);
      setPointSize(r.spec?.pointSize ? String(r.spec.pointSize) : '');
      setValuePerPoint(r.spec?.valuePerPointPerLot ? String(r.spec.valuePerPointPerLot) : '');
      setSpecNotes(r.notes);
    } catch (e) {
      setSpecNotes([(e as Error).message]);
    }
  }

  useEffect(() => {
    get<UserSettings>('/settings')
      .then((s) => {
        if (s.risk.accountBalance) setBalance(String(s.risk.accountBalance));
        setRiskPct(String(s.risk.riskPercent));
        setCurrency(s.risk.accountCurrency);
        setMinRR(s.risk.minRiskReward);
      })
      .catch(() => undefined);
  }, []);

  const r = useMemo(
    () =>
      assessRisk(
        {
          direction,
          entry: num(entry),
          stopLoss: num(sl),
          takeProfits: tps.split(/[,\s/]+/).filter(Boolean).map(Number),
          accountBalance: num(balance),
          riskPercent: num(riskPct),
          instrument: pointSize || valuePerPoint ? { pointSize: num(pointSize) ?? undefined, valuePerPointPerLot: num(valuePerPoint) ?? undefined, lotStep: 0.01, minLot: 0.01 } : null,
        },
        { minRiskReward: minRR },
      ),
    [direction, entry, sl, tps, balance, riskPct, pointSize, valuePerPoint, minRR],
  );
  const cashRisk = num(balance) && num(riskPct) ? ((num(balance)! * num(riskPct)!) / 100).toFixed(2) : '—';

  return (
    <Page>
      <div className="grid two">
        <Panel title="Risk Engine" kicker="POSITION RISK CALCULATOR" className="form">
          <div className="form-row">
            <Field label="Direction">
              <select value={direction} onChange={(e) => setDirection(e.target.value as 'BUY' | 'SELL')}><option>BUY</option><option>SELL</option></select>
            </Field>
            <Field label={`Account balance (${currency})`}><input inputMode="decimal" value={balance} onChange={(e) => setBalance(e.target.value)} /></Field>
            <Field label="Risk %"><input inputMode="decimal" value={riskPct} onChange={(e) => setRiskPct(e.target.value)} /></Field>
          </div>
          <div className="form-row">
            <Field label="Entry"><input inputMode="decimal" value={entry} onChange={(e) => setEntry(e.target.value)} /></Field>
            <Field label="Stop loss"><input inputMode="decimal" value={sl} onChange={(e) => setSl(e.target.value)} /></Field>
            <Field label="Take profit(s)" hint="Comma-separated"><input inputMode="decimal" value={tps} onChange={(e) => setTps(e.target.value)} /></Field>
          </div>
          <details>
            <summary>Instrument metadata (for position sizing)</summary>
            <Field label="Instrument preset">
              <select value={symbol} onChange={(e) => void loadSpec(e.target.value)}>
                <option value="">Custom (enter below)</option>
                {Object.keys(INSTRUMENT_PROFILES).map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </select>
            </Field>
            {specNotes.map((n) => <p key={n} className="fine">{n}</p>)}
            <div className="form-row">
              <Field label="Point size" hint="e.g. 0.0001 for EURUSD pips"><input inputMode="decimal" value={pointSize} onChange={(e) => setPointSize(e.target.value)} /></Field>
              <Field label={`Value per point per lot (${currency})`} hint="From your broker's contract specification"><input inputMode="decimal" value={valuePerPoint} onChange={(e) => setValuePerPoint(e.target.value)} /></Field>
            </div>
          </details>
        </Panel>
        <Panel title="Assessment" kicker="RESULT">
          <div className="risk">
            Risk cash amount: <b>{currency} {cashRisk}</b>
          </div>
          {r.errors.length > 0 && entry && sl ? (
            <Notice tone="danger"><ul>{r.errors.map((e) => <li key={e}>{e}</li>)}</ul></Notice>
          ) : null}
          <KV
            items={[
              ['STOP DISTANCE', fmtPrice(r.stopDistance)],
              ['STOP (POINTS)', r.stopDistancePoints?.toString() ?? '—'],
              ['RISK AMOUNT', r.riskAmount !== null ? `${currency} ${r.riskAmount}` : '—'],
              ['POSITION SIZE', r.positionSizeLots !== null ? `${r.positionSizeLots} lots` : '—'],
              ['PRIMARY R:R', r.primaryRiskReward ? `1:${r.primaryRiskReward}` : '—'],
              ['TARGETS', r.targets.map((t) => `1:${t.riskReward}`).join(' · ') || '—'],
            ]}
          />
          {r.warnings.map((w) => <p key={w} className="reason warn">⚠ {w}</p>)}
          <p className="fine">Calculations only. Slippage, spread, commissions and gaps can make real losses larger. No outcome is guaranteed.</p>
        </Panel>
      </div>
    </Page>
  );
}
