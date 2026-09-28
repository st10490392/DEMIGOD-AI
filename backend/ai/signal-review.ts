import { z } from 'zod';
import type { SignalReviewDTO } from '../../shared/api-types';
import { TIMEFRAMES, type Timeframe } from '../../shared/domain';
import type { AuditService } from '../audit/service';
import type { DB } from '../db/database';
import type { SignalReviewsTable } from '../db/schema';
import { AppError, isAppError } from '../errors';
import type { FlagService } from '../flags/service';
import type { MarketDataService } from '../market-data/service';
import type { SignalService } from '../signals/service';
import { nowIso, parseJson, uuid } from '../util';
import { extractJsonObject } from './chart-analysis';
import type { AIProvider } from './provider';

export const SIGNAL_REVIEW_PROMPT_VERSION = 'signal-review-v1';

/** The only shape an AI review may take. It has no fields that could alter a signal. */
export const signalReviewSchema = z
  .object({
    verdict: z.enum(['SUPPORTS', 'CAUTION', 'CONTRADICTS', 'INSUFFICIENT_DATA']),
    summary: z.string().trim().min(1).max(1200),
    risks: z.array(z.string().trim().min(1).max(400)).max(8),
  })
  .strict();

const SYSTEM = `You are the DEMIGOD AI review module, produced by CodePhantom Technologies.
You review a trade setup that was ALREADY produced and validated by DEMIGOD's deterministic rules.

Your role is advisory only:
- You cannot change the direction, entry, stop loss, targets or status. Do not propose new levels.
- Judge only from the data provided. If candles are not provided, say so and use verdict INSUFFICIENT_DATA unless the setup itself is clearly problematic.
- Never invent prices or claim knowledge of live market conditions, news or events that are not in the data.
- Never promise outcomes. This is not financial advice.

Verdicts: SUPPORTS (price action in the data is consistent with the setup), CAUTION (notable risks),
CONTRADICTS (the data clearly argues against the setup), INSUFFICIENT_DATA.

Respond with ONLY one JSON object, no markdown:
{"verdict": "SUPPORTS" | "CAUTION" | "CONTRADICTS" | "INSUFFICIENT_DATA", "summary": string, "risks": string[]}`;

export class SignalReviewService {
  constructor(
    private readonly d: {
      db: DB;
      ai: AIProvider;
      flags: FlagService;
      audit: AuditService;
      signals: SignalService;
      marketData: MarketDataService;
    },
  ) {}

  /**
   * Requests an advisory review. The signal row is read, never written: hybrid review cannot
   * bypass deterministic validation, risk checks or execution controls.
   */
  async review(userId: string, signalId: string, trigger: 'USER' | 'AUTO' = 'USER'): Promise<SignalReviewDTO> {
    await this.d.flags.require('AI_ANALYSIS_ENABLED', 'AI analysis is disabled on this server.');
    const signal = this.d.signals.toDTO(await this.d.signals.get(userId, signalId));
    if (signal.direction === 'NO_TRADE') throw new AppError('VALIDATION_FAILED', 'NO_TRADE results have nothing to review.');

    let candlesText = 'No market data was provided (market data provider not configured or unavailable).';
    let dataUsed: SignalReviewDTO['dataUsed'] = 'SIGNAL_ONLY';
    if (this.d.marketData.configured && (TIMEFRAMES as readonly string[]).includes(signal.timeframe)) {
      try {
        const series = await this.d.marketData.getCandles(signal.symbol, signal.timeframe as Timeframe, 60);
        if (series.candles.length) {
          dataUsed = 'CANDLES';
          candlesText = `Last ${series.candles.length} CLOSED ${signal.timeframe} candles from ${series.provider} (time,open,high,low,close):\n` + series.candles.map((c) => `${c.time},${c.open},${c.high},${c.low},${c.close}`).join('\n');
        }
      } catch (e) {
        if (!isAppError(e)) throw e;
        candlesText = `Market data could not be loaded (${e.code}). Review the setup without candles.`;
      }
    }

    const setup = {
      symbol: signal.symbol,
      timeframe: signal.timeframe,
      direction: signal.direction,
      entry: signal.entry,
      stopLoss: signal.stopLoss,
      takeProfits: signal.takeProfits,
      riskReward: signal.riskReward,
      source: signal.source,
      strategyVersion: signal.strategyVersion,
      setupReasons: signal.setupReasons,
      invalidationReason: signal.invalidationReason,
      detectedAt: signal.detectedAt,
    };
    const completion = await this.d.ai.chat({
      system: SYSTEM,
      messages: [{ role: 'user', content: `SETUP (read-only):\n${JSON.stringify(setup, null, 1)}\n\n${candlesText}\n\nReturn the JSON review.` }],
      maxTokens: 4000,
    });
    const parsed = signalReviewSchema.safeParse(extractJsonObject(completion.text));
    if (!parsed.success) {
      throw new AppError('AI_OUTPUT_INVALID', 'AI review failed schema validation.', parsed.error.issues.slice(0, 8).map((i) => `${i.path.join('.') || 'root'}: ${i.message}`));
    }
    const row: SignalReviewsTable = {
      id: uuid(),
      signal_id: signal.id,
      user_id: userId,
      provider: completion.provider,
      model: completion.model,
      prompt_version: SIGNAL_REVIEW_PROMPT_VERSION,
      verdict: parsed.data.verdict,
      summary: parsed.data.summary,
      risks: JSON.stringify(parsed.data.risks),
      data_used: dataUsed,
      trigger,
      created_at: nowIso(),
    };
    await this.d.db.insertInto('signal_reviews').values(row).execute();
    await this.d.audit.record({ userId, role: trigger === 'AUTO' ? 'SYSTEM' : null, ip: null }, { action: 'signal.ai_reviewed', targetType: 'signal', targetId: signal.id, metadata: { verdict: row.verdict, model: row.model, dataUsed } });
    return toReviewDTO(row);
  }

  async list(userId: string, signalId: string): Promise<SignalReviewDTO[]> {
    await this.d.signals.get(userId, signalId); // ownership
    const rows = await this.d.db.selectFrom('signal_reviews').selectAll().where('signal_id', '=', signalId).where('user_id', '=', userId).orderBy('created_at', 'desc').execute();
    return rows.map(toReviewDTO);
  }
}

export const toReviewDTO = (r: SignalReviewsTable): SignalReviewDTO => ({
  id: r.id,
  signalId: r.signal_id,
  provider: r.provider,
  model: r.model,
  promptVersion: r.prompt_version,
  verdict: r.verdict as SignalReviewDTO['verdict'],
  summary: r.summary,
  risks: parseJson<string[]>(r.risks, []),
  dataUsed: r.data_used as SignalReviewDTO['dataUsed'],
  trigger: r.trigger as SignalReviewDTO['trigger'],
  createdAt: r.created_at,
});
