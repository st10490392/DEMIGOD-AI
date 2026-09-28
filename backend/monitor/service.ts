import { TIMEFRAME_MINUTES, TIMEFRAMES, type Timeframe } from '../../shared/domain';
import { OPEN_SIGNAL_STATUSES } from '../../shared/signal-state';
import type { DB } from '../db/database';
import type { PositionsTable, SignalsTable } from '../db/schema';
import type { ExecutionService } from '../execution/service';
import type { Logger } from '../logger';
import type { MarketDataService } from '../market-data/service';
import type { Candle } from '../market-data/types';
import type { NotificationService } from '../notifications/service';
import type { SignalService } from '../signals/service';

const MAX_LOOKBACK_CANDLES = 500;

export interface MonitorResult {
  skipped: string | null;
  positionsClosed: number;
  signalsInvalidated: number;
  errors: number;
}

/**
 * Server-side market monitor, driven by REAL closed candles only.
 *
 *  - Paper positions: closes at the stop loss or take profit when a closed candle after the
 *    fill trades through it. If one candle touches both, the STOP is assumed first
 *    (conservative — candles do not reveal intrabar order).
 *  - Open signals: marked INVALIDATED when price trades through the stop before execution.
 *
 * Does nothing when no market-data provider is configured: outcomes are never inferred
 * without data.
 */
export class MarketMonitor {
  constructor(
    private readonly d: {
      db: DB;
      logger: Logger;
      marketData: MarketDataService;
      signals: SignalService;
      execution: ExecutionService;
      notifications: NotificationService;
      now?: () => Date;
    },
  ) {}

  private now() {
    return this.d.now?.() ?? new Date();
  }

  async run(): Promise<MonitorResult> {
    const result: MonitorResult = { skipped: null, positionsClosed: 0, signalsInvalidated: 0, errors: 0 };
    if (!this.d.marketData.configured) return { ...result, skipped: 'market data not configured' };
    const cache = new Map<string, Promise<Candle[]>>();

    const positions = await this.d.db
      .selectFrom('positions')
      .innerJoin('signals', 'signals.id', 'positions.signal_id')
      .selectAll('positions')
      .select('signals.timeframe as signal_timeframe')
      .where('positions.status', '=', 'OPEN')
      .where('positions.venue', '=', 'PAPER')
      .execute();
    for (const p of positions) {
      try {
        const candles = await this.candlesSince(cache, p.symbol, asTimeframe(p.signal_timeframe), p.opened_at);
        const hit = firstHit(p.side as 'BUY' | 'SELL', p.stop_loss, p.take_profit, candles);
        if (!hit) continue;
        const { signal_timeframe: _tf, ...pos } = p;
        const closed = await this.d.execution.finalizeClose({ userId: pos.user_id, role: 'SYSTEM', ip: null }, pos as PositionsTable, { price: hit.price, source: hit.kind === 'STOP' ? 'MARKET_DATA_STOP' : 'MARKET_DATA_TARGET' }, hit.kind === 'STOP' ? 'STOP_LOSS_HIT' : 'TAKE_PROFIT_HIT');
        result.positionsClosed++;
        await this.d.notifications.notify(pos.user_id, {
          type: 'EXECUTION',
          title: `DEMIGOD PAPER ${hit.kind === 'STOP' ? 'STOP LOSS' : 'TAKE PROFIT'}`,
          body: `${pos.symbol} ${pos.side} closed at ${hit.price} (${closed.realized_r}R) — candle ${hit.candleTime}.`,
          data: { positionId: pos.id, signalId: pos.signal_id },
          url: '/paper',
        });
      } catch (e) {
        result.errors++;
        this.d.logger.warn('monitor.position_failed', { positionId: p.id, error: (e as Error).message });
      }
    }

    const signals = await this.d.db
      .selectFrom('signals')
      .selectAll()
      .where('status', 'in', [...OPEN_SIGNAL_STATUSES])
      .where('direction', '!=', 'NO_TRADE')
      .where('stop_loss', 'is not', null)
      .execute();
    for (const s of signals) {
      try {
        if (this.d.signals.isExpired(s)) continue; // the expiry sweep handles these
        const candles = await this.candlesSince(cache, s.symbol, asTimeframe(s.timeframe), s.detected_at);
        const breach = stopBreach(s, candles);
        if (!breach) continue;
        const reason = `Price traded through the stop loss (${s.stop_loss}) on the ${breach.time} candle before execution.`;
        await this.d.signals.transition({ userId: s.user_id, role: 'SYSTEM', ip: null }, s.id, 'INVALIDATED', reason);
        result.signalsInvalidated++;
        await this.d.notifications.notify(s.user_id, {
          type: 'SIGNAL',
          title: 'DEMIGOD SIGNAL INVALIDATED',
          body: `${s.symbol} — ${s.timeframe} ${s.direction}\n${reason}`,
          data: { signalId: s.id },
          url: `/signals/${s.id}`,
        });
      } catch (e) {
        result.errors++;
        this.d.logger.warn('monitor.signal_failed', { signalId: s.id, error: (e as Error).message });
      }
    }
    return result;
  }

  /** Closed candles that opened at or after `sinceIso` (strictly after the event, never before it). */
  private async candlesSince(cache: Map<string, Promise<Candle[]>>, symbol: string, tf: Timeframe, sinceIso: string): Promise<Candle[]> {
    const tfMs = TIMEFRAME_MINUTES[tf] * 60_000;
    const needed = Math.min(MAX_LOOKBACK_CANDLES, Math.ceil((this.now().getTime() - Date.parse(sinceIso)) / tfMs) + 2);
    const key = `${symbol}|${tf}`;
    let pending = cache.get(key);
    if (!pending) {
      pending = this.d.marketData.getCandles(symbol, tf, MAX_LOOKBACK_CANDLES).then((s) => s.candles);
      cache.set(key, pending);
    }
    const since = Date.parse(sinceIso);
    return (await pending).slice(-needed).filter((c) => Date.parse(c.time) >= since);
  }
}

function asTimeframe(tf: string): Timeframe {
  return (TIMEFRAMES as readonly string[]).includes(tf) ? (tf as Timeframe) : 'H1';
}

export function firstHit(side: 'BUY' | 'SELL', stop: number, target: number | null, candles: Candle[]) {
  for (const c of candles) {
    const stopHit = side === 'BUY' ? c.low <= stop : c.high >= stop;
    if (stopHit) return { kind: 'STOP' as const, price: stop, candleTime: c.time };
    const targetHit = target !== null && (side === 'BUY' ? c.high >= target : c.low <= target);
    if (targetHit) return { kind: 'TARGET' as const, price: target, candleTime: c.time };
  }
  return null;
}

export function stopBreach(s: Pick<SignalsTable, 'direction' | 'stop_loss'>, candles: Candle[]) {
  const stop = s.stop_loss!;
  return candles.find((c) => (s.direction === 'BUY' ? c.low <= stop : c.high >= stop)) ?? null;
}
