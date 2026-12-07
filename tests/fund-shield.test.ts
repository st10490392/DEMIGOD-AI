import { describe, expect, it } from 'vitest';
import { FUND_LIMITS } from '../backend/fund/config';
import { activeWindow, inDeadZone, sastMinuteOfDay, windowEndTime, windowInstanceKey } from '../backend/fund/sessions';
import { applyClosedTrade, checkOrder, driftAlarm, evaluateKill, isNewsBlackout, lotsForRisk, newShieldState, rollDay, type NewsEvent, type ProposedOrder } from '../backend/fund/shield';

const at = (h: number, m: number, day = 7): Date => new Date(Date.UTC(2026, 11, day, h, m)); // 07 Dec 2026 is a Monday
const LONDON_NOW = at(8, 30); // 10:30 SAST

const goodOrder = (over: Partial<ProposedOrder> = {}): ProposedOrder => ({
  source: 'STRATEGY',
  venue: 'PAPER',
  symbol: 'EURUSD',
  side: 'BUY',
  orderType: 'LIMIT',
  entry: 1.1,
  stopLoss: 1.0985,
  takeProfit: 1.103,
  lots: 0.08,
  expiresAt: at(10, 0).toISOString(),
  ...over,
});

describe('owner limits are what the owner specified', () => {
  it('matches the baseline: $5,000, 0.25% risk, 1% daily loss, 5% drawdown, 1 trade, 2R', () => {
    expect(FUND_LIMITS.startBalance).toBe(5000);
    expect((FUND_LIMITS.startBalance * FUND_LIMITS.riskPerTradePct) / 100).toBe(12.5);
    expect((FUND_LIMITS.startBalance * FUND_LIMITS.maxDailyLossPct) / 100).toBe(50);
    expect((FUND_LIMITS.startBalance * FUND_LIMITS.maxTotalDrawdownPct) / 100).toBe(250);
    expect(FUND_LIMITS.maxOpenTrades).toBe(1);
    expect(FUND_LIMITS.maxTradesPerWindow).toBe(1);
    expect(FUND_LIMITS.takeProfitR).toBe(2);
    expect(FUND_LIMITS.liveUnlocked).toBe(false);
  });
});

describe('session windows (SAST)', () => {
  it('London Kill Zone 09:45–12:00 and NYSE window 16:30–18:00 SAST; dead zone 12:00–16:25 blocked', () => {
    expect(sastMinuteOfDay(at(7, 45))).toBe(9 * 60 + 45);
    expect(activeWindow(at(7, 44))).toBeNull();
    expect(activeWindow(at(7, 45))?.id).toBe('LONDON_KZ');
    expect(activeWindow(at(9, 59))?.id).toBe('LONDON_KZ');
    expect(activeWindow(at(10, 0))).toBeNull(); // 12:00 SAST
    expect(inDeadZone(at(10, 0))).toBe(true);
    expect(inDeadZone(at(14, 24))).toBe(true); // 16:24 SAST
    expect(inDeadZone(at(14, 25))).toBe(false); // 16:25 SAST
    expect(activeWindow(at(14, 29))).toBeNull(); // 16:29 SAST, between dead zone and NYSE
    expect(activeWindow(at(14, 30))?.id).toBe('NYSE_OPEN');
    expect(activeWindow(at(15, 59))?.id).toBe('NYSE_OPEN');
    expect(activeWindow(at(16, 0))).toBeNull(); // 18:00 SAST
  });

  it('window end and instance key', () => {
    const w = activeWindow(LONDON_NOW)!;
    expect(windowEndTime(LONDON_NOW, w).toISOString()).toBe(at(10, 0).toISOString());
    expect(windowInstanceKey(LONDON_NOW, w)).toBe('2026-12-07|LONDON_KZ');
  });
});

describe('Shield checkOrder', () => {
  const state = () => newShieldState(LONDON_NOW);

  it('allows a compliant paper order and warns that instrument specs are unverified', () => {
    const d = checkOrder(goodOrder(), state(), LONDON_NOW);
    expect(d.reasons).toEqual([]);
    expect(d.allowed).toBe(true);
    expect(d.riskPct).toBeCloseTo(0.24, 5);
    expect(d.warnings.join(' ')).toMatch(/unverified/);
  });

  it.each<[string, Partial<ProposedOrder>, RegExp]>([
    ['AI-originated order', { source: 'AI_CHART' }, /Only the strategy engine/],
    ['live venue while locked', { venue: 'LIVE' }, /LIVE orders are locked/],
    ['missing stop', { stopLoss: null }, /No stop loss/],
    ['missing target', { takeProfit: null }, /No take-profit/],
    ['target not 2R', { takeProfit: 1.1022 }, /must be 2/],
    ['stop on wrong side', { stopLoss: 1.1015 }, /stop loss must be on the losing side/],
    ['too much risk', { lots: 0.2 }, /limit is 0.25%/],
    ['no expiry on a pending order', { expiresAt: null }, /no expiry/],
    ['expiry past window end', { expiresAt: at(11, 0).toISOString() }, /no later than the end/],
    ['unknown symbol', { symbol: 'DOGEUSD' }, /not in the instrument list/],
  ])('denies: %s', (_name, over, re) => {
    const d = checkOrder(goodOrder(over), state(), LONDON_NOW);
    expect(d.allowed).toBe(false);
    expect(d.reasons.join(' | ')).toMatch(re);
  });

  it('denies entries in the midday dead zone', () => {
    const now = at(11, 0); // 13:00 SAST
    const d = checkOrder(goodOrder({ expiresAt: null, orderType: 'MARKET' }), newShieldState(now), now);
    expect(d.allowed).toBe(false);
    expect(d.reasons.join(' ')).toMatch(/dead zone/);
  });

  it('denies a second open trade and any stacking on the same symbol', () => {
    const s = { ...state(), openPositions: [{ symbol: 'EURUSD' }] };
    const d = checkOrder(goodOrder(), s, LONDON_NOW);
    expect(d.reasons.join(' ')).toMatch(/max 1 at a time/);
    expect(d.reasons.join(' ')).toMatch(/no stacking/);
  });

  it('denies a second trade in the same window', () => {
    const s = { ...state(), tradesByWindow: { '2026-12-07|LONDON_KZ': 1 } };
    expect(checkOrder(goodOrder(), s, LONDON_NOW).reasons.join(' ')).toMatch(/max 1 per window/);
  });

  it('blocks around red-folder news for the affected currencies only', () => {
    const nfp: NewsEvent = { time: at(8, 45).toISOString(), title: 'US NFP', currencies: ['USD'] };
    expect(isNewsBlackout(LONDON_NOW, 'EURUSD', [nfp])).not.toBeNull();
    expect(isNewsBlackout(at(8, 10), 'EURUSD', [nfp])).toBeNull(); // 35 min before
    expect(isNewsBlackout(at(9, 16), 'EURUSD', [nfp])).toBeNull(); // 31 min after
    const eurOnly: NewsEvent = { time: at(8, 45).toISOString(), title: 'ECB', currencies: ['EUR'] };
    expect(isNewsBlackout(LONDON_NOW, 'XAUUSD', [eurOnly])).toBeNull();
    expect(checkOrder(goodOrder(), state(), LONDON_NOW, [nfp]).reasons.join(' ')).toMatch(/news blackout/);
  });

  it('stops new entries at -1% on the day, and resets on the next day', () => {
    let s = state();
    s = applyClosedTrade(s, -50, LONDON_NOW); // exactly $50 = 1%
    expect(s.killed).toBe(false);
    expect(checkOrder(goodOrder(), s, LONDON_NOW).reasons.join(' ')).toMatch(/Daily loss 1.00%/);
    const tomorrow = at(8, 30, 8);
    const rolled = rollDay(s, tomorrow);
    expect(checkOrder(goodOrder({ expiresAt: at(10, 0, 8).toISOString() }), rolled, tomorrow).allowed).toBe(true);
  });

  it('trips the kill switch at -5% total drawdown and stays tripped', () => {
    let s = state();
    for (let d = 0; d < 5; d++) s = applyClosedTrade(s, -50, at(8, 30, 7 + d)); // five days of -$50
    expect(s.balance).toBe(4750);
    expect(s.killed).toBe(true);
    expect(s.killReason).toMatch(/KILL SWITCH/);
    const later = at(8, 30, 20);
    const d = checkOrder(goodOrder({ expiresAt: at(10, 0, 20).toISOString() }), { ...s, balance: 5000 }, later);
    expect(d.allowed).toBe(false); // even after a balance recovery the owner must reset it
    expect(evaluateKill({ ...s, balance: 5100 }).killed).toBe(true);
  });
});

describe('lot sizing', () => {
  it('never exceeds 0.25% risk, rounding down to the lot step', () => {
    for (const [sym, entry, stop] of [
      ['EURUSD', 1.1, 1.0985],
      ['EURUSD', 1.1, 1.0993],
      ['GBPUSD', 1.27, 1.2661],
      ['XAUUSD', 2650, 2644.5],
    ] as const) {
      const lots = lotsForRisk(entry, stop, sym);
      const risk = lots * Math.abs(entry - stop) * { EURUSD: 100_000, GBPUSD: 100_000, XAUUSD: 100 }[sym];
      expect(risk).toBeLessThanOrEqual(12.5 + 1e-9);
      expect(lots).toBeGreaterThan(0);
    }
  });

  it('returns 0 when even the minimum lot would exceed the limit', () => {
    expect(lotsForRisk(1.1, 1.05, 'EURUSD')).toBe(0); // 500-pip stop
  });
});

describe('drift alarm', () => {
  const backtest = Array.from({ length: 200 }, (_, i) => (i % 3 === 0 ? 2 : -1)); // +2R one in three → ~0R expectancy, wide spread
  it('stays quiet until 20 live trades exist', () => {
    expect(driftAlarm([-1, -1, -1], backtest).alarm).toBe(false);
  });
  it('fires when the last 20 live trades are far below the backtest range', () => {
    const live = Array.from({ length: 20 }, () => -1);
    expect(driftAlarm(live, backtest).alarm).toBe(true);
  });
  it('does not fire for live results inside the backtest range', () => {
    const live = Array.from({ length: 20 }, (_, i) => (i % 3 === 0 ? 2 : -1));
    expect(driftAlarm(live, backtest).alarm).toBe(false);
  });
});
