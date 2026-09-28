import type { ScanDTO, SignalDTO } from '../../shared/api-types';
import { assessRisk } from '../../shared/risk';
import type { Timeframe } from '../../shared/domain';
import type { UserSettings } from '../../shared/schemas';
import type { ChartAnalysisService } from '../ai/chart-analysis';
import type { AIProvider, ImageInput } from '../ai/provider';
import type { AuditService } from '../audit/service';
import type { DB } from '../db/database';
import type { ScansTable, SignalsTable } from '../db/schema';
import { AppError, isAppError } from '../errors';
import type { FlagService } from '../flags/service';
import type { Logger } from '../logger';
import type { InstrumentService } from '../market-data/instruments';
import type { MarketDataService } from '../market-data/service';
import type { Candle } from '../market-data/types';
import type { NotificationService } from '../notifications/service';
import { formatSignalNotification } from '../notifications/service';
import type { SettingsService } from '../settings/service';
import type { SignalService } from '../signals/service';
import type { StrategyContext } from '../strategy/contract';
import { describe, type StrategyRegistry } from '../strategy/registry';
import { validateStrategyResult } from '../strategy/validation';
import { nowIso, parseJson, sha256, uuid } from '../util';

export interface ScanResponse {
  scan: ScanDTO;
  signal: SignalDTO | null;
  strategy: ReturnType<typeof describe>;
  marketData: { provider: string; lastCandleTime: string | null; candles: number; stale: boolean } | null;
}

export type OnSignalHook = (userId: string, signal: SignalsTable, settings: UserSettings) => Promise<void>;

interface Deps {
  db: DB;
  logger: Logger;
  audit: AuditService;
  flags: FlagService;
  marketData: MarketDataService;
  instruments: InstrumentService;
  strategies: StrategyRegistry;
  signals: SignalService;
  settings: SettingsService;
  notifications: NotificationService;
  chartAnalysis: ChartAnalysisService;
  ai: AIProvider;
  maxRiskPercent: number;
  now?: () => Date;
}

/**
 * Orchestrates: market data → strategy → validation → risk → signal → history → notification.
 * Every failure is recorded as a FAILED scan with its error code and re-thrown; nothing is
 * ever converted into NO_TRADE.
 */
export class ScannerService {
  onSignal: OnSignalHook | null = null;
  private readonly now: () => Date;

  constructor(private readonly d: Deps) {
    this.now = d.now ?? (() => new Date());
  }

  async scan(userId: string, symbolIn: string, timeframe: Timeframe, trigger: 'USER' | 'SCHEDULER' = 'USER'): Promise<ScanResponse> {
    await this.d.flags.require('SCANNER_ENABLED', 'The market scanner is disabled on this server.');
    const engine = this.d.strategies.active;
    const strategy = describe(engine);
    const symbol = symbolIn.toUpperCase();
    const started = Date.now();
    const base = {
      id: uuid(),
      user_id: userId,
      kind: 'STRATEGY',
      trigger,
      symbol,
      timeframe,
      strategy_id: engine.id,
      strategy_version: engine.version,
      ai_provider: null,
      ai_model: null,
      image_sha256: null,
    } as const;

    let marketData: ScanResponse['marketData'] = null;
    try {
      if (!engine.supportedTimeframes.includes(timeframe)) throw new AppError('VALIDATION_FAILED', `${engine.version} does not support ${timeframe}.`);
      const series = await this.d.marketData.getCandles(symbol, timeframe, Math.max(engine.minCandles, 50) + 50);
      marketData = { provider: series.provider, lastCandleTime: series.lastCandleTime, candles: series.candles.length, stale: series.stale };
      if (series.stale) throw new AppError('MARKET_DATA_STALE', `Market data is stale: ${series.staleReason}`);
      if (series.candles.length < engine.minCandles) {
        throw new AppError('INSUFFICIENT_MARKET_DATA', `${engine.version} needs ${engine.minCandles} closed candles; provider returned ${series.candles.length}.`);
      }
      const higher: Partial<Record<Timeframe, Candle[]>> = {};
      for (const htf of engine.higherTimeframes) {
        const h = await this.d.marketData.getCandles(symbol, htf, 300);
        if (h.stale) throw new AppError('MARKET_DATA_STALE', `Higher-timeframe ${htf} data is stale: ${h.staleReason}`);
        higher[htf] = h.candles;
      }
      const ctx: StrategyContext = { symbol, timeframe, candles: series.candles, higherTimeframes: higher, now: this.now() };

      let raw: unknown;
      try {
        raw = await engine.evaluate(ctx);
      } catch (e) {
        this.d.logger.error('strategy.evaluate_failed', { strategy: engine.id, version: engine.version, error: (e as Error).message });
        throw new AppError('STRATEGY_FAILED', `Strategy ${engine.version} failed to evaluate: ${(e as Error).message}`);
      }
      const v = validateStrategyResult(strategy, raw, { symbol, timeframe });
      if (!v.ok || !v.result) {
        this.d.logger.error('strategy.invalid_result', { strategy: engine.id, issues: v.issues });
        throw new AppError('STRATEGY_FAILED', 'Strategy output failed validation.', v.issues);
      }
      const r = v.result;

      if (r.direction === 'NO_TRADE') {
        const scan = await this.saveScan({ ...base, outcome: 'NO_TRADE', result: r, marketAsOf: series.lastCandleTime, started });
        return { scan, signal: null, strategy, marketData };
      }

      const settings = await this.d.settings.get(userId);
      const instrument = await this.d.instruments.resolve(symbol, settings.risk.accountCurrency);
      const risk = assessRisk(
        { direction: r.direction, entry: r.entry, stopLoss: r.stopLoss, takeProfits: r.takeProfits, accountBalance: settings.risk.accountBalance, riskPercent: settings.risk.riskPercent, instrument: instrument.spec },
        { maxRiskPercent: this.d.maxRiskPercent, minRiskReward: settings.risk.minRiskReward },
      );
      if (!risk.stopDistance) throw new AppError('STRATEGY_FAILED', 'Risk engine rejected the candidate geometry.', risk.errors);

      const scanId = base.id;
      const signal = await this.d.signals.create({
        userId,
        source: 'STRATEGY',
        strategyId: engine.id,
        strategyVersion: engine.version,
        analysisMode: settings.analysisMode,
        symbol,
        timeframe,
        direction: r.direction,
        entry: r.entry,
        stopLoss: r.stopLoss,
        takeProfits: r.takeProfits,
        riskReward: risk.primaryRiskReward,
        confidence: r.confidence,
        setupReasons: r.setupReasons,
        invalidationReason: r.invalidationReason,
        warnings: risk.warnings,
        risk,
        scanId,
        candleTime: r.candleTime,
        detectedAt: r.detectedAt,
      });
      if (!signal) {
        // Same strategy version already produced this signal on this candle — report it, don't duplicate it.
        const existing = await this.d.db
          .selectFrom('signals')
          .selectAll()
          .where('user_id', '=', userId)
          .where('strategy_id', '=', engine.id)
          .where('strategy_version', '=', engine.version)
          .where('symbol', '=', symbol)
          .where('timeframe', '=', timeframe)
          .where('candle_time', '=', r.candleTime)
          .where('direction', '=', r.direction)
          .executeTakeFirst();
        const scan = await this.saveScan({ ...base, outcome: 'SIGNAL', result: { ...r, duplicateOf: existing?.id }, marketAsOf: series.lastCandleTime, started, signalId: existing?.id ?? null });
        return { scan, signal: existing ? this.d.signals.toDTO(existing) : null, strategy, marketData };
      }
      const scan = await this.saveScan({ ...base, outcome: 'SIGNAL', result: r, marketAsOf: series.lastCandleTime, started, signalId: signal.id });
      const dto = this.d.signals.toDTO(signal);
      await this.d.notifications.notify(userId, formatSignalNotification(dto));
      await this.d.signals.forceStatus(signal.id, 'PENDING_REVIEW');
      signal.status = 'PENDING_REVIEW';
      if (this.onSignal) {
        try {
          await this.onSignal(userId, signal, settings);
        } catch (e) {
          this.d.logger.warn('scanner.on_signal_hook_failed', { error: (e as Error).message });
        }
      }
      return { scan, signal: this.d.signals.toDTO(signal), strategy, marketData };
    } catch (e) {
      const err = isAppError(e) ? e : new AppError('ANALYSIS_FAILED', 'Scan failed unexpectedly.');
      if (!isAppError(e)) this.d.logger.error('scanner.unexpected', { error: (e as Error).message });
      await this.saveScan({ ...base, outcome: 'FAILED', failure: err, marketAsOf: marketData?.lastCandleTime ?? null, started });
      throw err;
    }
  }

  /** AI chart scan. Kept separate from the deterministic strategy pipeline. */
  async scanChart(userId: string, image: ImageInput, hints: { symbol?: string; timeframe?: string; saveAsSignal?: boolean }) {
    await this.d.flags.require('AI_ANALYSIS_ENABLED', 'AI chart analysis is disabled on this server.');
    const started = Date.now();
    const base = {
      id: uuid(),
      user_id: userId,
      kind: 'AI_CHART',
      trigger: 'USER',
      symbol: hints.symbol?.toUpperCase() ?? null,
      timeframe: hints.timeframe ?? null,
      strategy_id: null,
      strategy_version: null,
      ai_provider: this.d.ai.id,
      ai_model: this.d.ai.model,
      image_sha256: sha256(Buffer.from(image.base64, 'base64')),
    } as const;
    try {
      const out = await this.d.chartAnalysis.analyze(image, hints);
      const a = out.analysis;
      const outcome = a.direction === 'NO_TRADE' ? 'NO_TRADE' : out.tradeable ? 'SIGNAL' : 'NOT_TRADEABLE';
      let signal: SignalsTable | null = null;
      const symbol = (a.instrument ?? hints.symbol ?? '').toUpperCase().replace(/[^A-Z0-9._-]/g, '').slice(0, 20);
      const tf = a.timeframe ?? hints.timeframe ?? '';
      if (out.tradeable && hints.saveAsSignal && symbol && tf) {
        const settings = await this.d.settings.get(userId);
        const instrument = await this.d.instruments.resolve(symbol, settings.risk.accountCurrency);
        const risk = assessRisk(
          { direction: a.direction, entry: a.entry, stopLoss: a.stopLoss, takeProfits: a.takeProfits, accountBalance: settings.risk.accountBalance, riskPercent: settings.risk.riskPercent, instrument: instrument.spec },
          { maxRiskPercent: this.d.maxRiskPercent, minRiskReward: settings.risk.minRiskReward },
        );
        signal = await this.d.signals.create({
          userId,
          source: 'AI_CHART',
          analysisMode: settings.analysisMode,
          aiProvider: out.provider,
          aiModel: out.model,
          symbol,
          timeframe: tf,
          direction: a.direction,
          entry: a.entry,
          stopLoss: a.stopLoss,
          takeProfits: a.takeProfits,
          riskReward: risk.primaryRiskReward,
          confidence: a.confidence,
          setupReasons: a.reasoning,
          warnings: [...a.warnings, ...risk.warnings, 'AI chart analysis — not produced by the deterministic DEMIGOD strategy.'],
          risk,
          scanId: base.id,
        });
        if (signal) {
          await this.d.signals.forceStatus(signal.id, 'PENDING_REVIEW');
          signal.status = 'PENDING_REVIEW';
        }
      }
      const scan = await this.saveScan({
        ...base,
        ai_model: out.model,
        outcome,
        result: { ...out },
        marketAsOf: null,
        started,
        signalId: signal?.id ?? null,
      });
      return { scan, analysis: a, tradeable: out.tradeable, validationIssues: out.validationIssues, signal: signal ? this.d.signals.toDTO(signal) : null, provider: out.provider, model: out.model };
    } catch (e) {
      const err = isAppError(e) ? e : new AppError('ANALYSIS_FAILED', 'Chart analysis failed unexpectedly.');
      await this.saveScan({ ...base, outcome: 'FAILED', failure: err, marketAsOf: null, started });
      throw err;
    }
  }

  private async saveScan(s: Omit<ScansTable, 'outcome' | 'failure_code' | 'failure_message' | 'result' | 'signal_id' | 'market_data_as_of' | 'duration_ms' | 'created_at'> & {
    outcome: ScansTable['outcome'];
    result?: unknown;
    failure?: AppError;
    marketAsOf: string | null;
    started: number;
    signalId?: string | null;
  }): Promise<ScanDTO> {
    const row: ScansTable = {
      id: s.id,
      user_id: s.user_id,
      kind: s.kind,
      trigger: s.trigger,
      symbol: s.symbol,
      timeframe: s.timeframe,
      strategy_id: s.strategy_id,
      strategy_version: s.strategy_version,
      ai_provider: s.ai_provider,
      ai_model: s.ai_model,
      image_sha256: s.image_sha256,
      outcome: s.outcome,
      failure_code: s.failure?.code ?? null,
      failure_message: s.failure?.message ?? null,
      result: s.result !== undefined ? JSON.stringify(s.result) : null,
      signal_id: s.signalId ?? null,
      market_data_as_of: s.marketAsOf,
      duration_ms: Date.now() - s.started,
      created_at: nowIso(),
    };
    await this.d.db.insertInto('scans').values(row).execute();
    return toScanDTO(row);
  }

  async listScans(userId: string, opts: { limit: number; before?: string; kind?: string; outcome?: string }) {
    let q = this.d.db.selectFrom('scans').selectAll().where('user_id', '=', userId).orderBy('created_at', 'desc').limit(opts.limit);
    if (opts.before) q = q.where('created_at', '<', opts.before);
    if (opts.kind) q = q.where('kind', '=', opts.kind);
    if (opts.outcome) q = q.where('outcome', '=', opts.outcome);
    return (await q.execute()).map(toScanDTO);
  }

  async getScan(userId: string, id: string) {
    const row = await this.d.db.selectFrom('scans').selectAll().where('id', '=', id).where('user_id', '=', userId).executeTakeFirst();
    if (!row) throw new AppError('NOT_FOUND', 'Scan not found.');
    return toScanDTO(row);
  }
}

export const toScanDTO = (r: ScansTable): ScanDTO => ({
  id: r.id,
  kind: r.kind as ScanDTO['kind'],
  trigger: r.trigger as ScanDTO['trigger'],
  symbol: r.symbol,
  timeframe: r.timeframe,
  strategyId: r.strategy_id,
  strategyVersion: r.strategy_version,
  aiProvider: r.ai_provider,
  aiModel: r.ai_model,
  outcome: r.outcome as ScanDTO['outcome'],
  failureCode: r.failure_code,
  failureMessage: r.failure_message,
  result: parseJson(r.result, null),
  signalId: r.signal_id,
  marketDataAsOf: r.market_data_as_of,
  durationMs: r.duration_ms,
  createdAt: r.created_at,
});
