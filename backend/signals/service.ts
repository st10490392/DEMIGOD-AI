import type { SignalDTO } from '../../shared/api-types';
import {
  TIMEFRAME_MINUTES,
  type AnalysisMode,
  type Direction,
  type SignalOutcome,
  type SignalSource,
  type SignalStatus,
  type Timeframe,
} from '../../shared/domain';
import type { RiskAssessment } from '../../shared/risk';
import { canTransition, OPEN_SIGNAL_STATUSES } from '../../shared/signal-state';
import type { AuditActor, AuditService } from '../audit/service';
import type { DB } from '../db/database';
import type { SignalsTable } from '../db/schema';
import { AppError, isUniqueViolation } from '../errors';
import { nowIso, parseJson, uuid } from '../util';

export interface NewSignal {
  userId: string;
  source: SignalSource;
  strategyId?: string | null;
  strategyVersion?: string | null;
  analysisMode: AnalysisMode;
  aiProvider?: string | null;
  aiModel?: string | null;
  symbol: string;
  timeframe: string;
  direction: Direction;
  entry: number | null;
  stopLoss: number | null;
  takeProfits: number[];
  riskReward: number | null;
  confidence: number | null;
  setupReasons: string[];
  invalidationReason?: string | null;
  warnings?: string[];
  risk?: RiskAssessment | null;
  scanId?: string | null;
  candleTime?: string | null;
  detectedAt?: string;
}

export interface SignalServiceOptions {
  expiryCandles: number;
  now?: () => Date;
}

export class SignalService {
  private readonly now: () => Date;

  constructor(
    private readonly db: DB,
    private readonly audit: AuditService,
    private readonly opts: SignalServiceOptions,
  ) {
    this.now = opts.now ?? (() => new Date());
  }

  /** Inserts a signal. Returns null when an identical strategy signal already exists (de-duplication). */
  async create(s: NewSignal): Promise<SignalsTable | null> {
    const detectedAt = s.detectedAt ?? this.now().toISOString();
    const tfMinutes = TIMEFRAME_MINUTES[s.timeframe as Timeframe] ?? 60;
    const row: SignalsTable = {
      id: uuid(),
      user_id: s.userId,
      source: s.source,
      strategy_id: s.strategyId ?? null,
      strategy_version: s.strategyVersion ?? null,
      analysis_mode: s.analysisMode,
      ai_provider: s.aiProvider ?? null,
      ai_model: s.aiModel ?? null,
      symbol: s.symbol,
      timeframe: s.timeframe,
      direction: s.direction,
      entry: s.entry,
      stop_loss: s.stopLoss,
      take_profits: JSON.stringify(s.takeProfits),
      risk_reward: s.riskReward,
      confidence: s.confidence,
      setup_reasons: JSON.stringify(s.setupReasons),
      invalidation_reason: s.invalidationReason ?? null,
      warnings: JSON.stringify(s.warnings ?? []),
      risk: s.risk ? JSON.stringify(s.risk) : null,
      status: 'DETECTED',
      scan_id: s.scanId ?? null,
      candle_time: s.candleTime ?? null,
      detected_at: detectedAt,
      expires_at: new Date(Date.parse(detectedAt) + tfMinutes * this.opts.expiryCandles * 60_000).toISOString(),
      reviewed_at: null,
      outcome: null,
      outcome_source: null,
      outcome_r: null,
      outcome_note: null,
      created_at: nowIso(),
      updated_at: nowIso(),
    };
    try {
      await this.db.insertInto('signals').values(row).execute();
    } catch (e) {
      if (isUniqueViolation(e)) return null;
      throw e;
    }
    return row;
  }

  async get(userId: string, id: string): Promise<SignalsTable> {
    const row = await this.db.selectFrom('signals').selectAll().where('id', '=', id).where('user_id', '=', userId).executeTakeFirst();
    if (!row) throw new AppError('NOT_FOUND', 'Signal not found.');
    return row;
  }

  async list(userId: string, opts: { limit: number; before?: string; status?: string; symbol?: string; source?: string }) {
    let q = this.db.selectFrom('signals').selectAll().where('user_id', '=', userId).orderBy('detected_at', 'desc').limit(opts.limit);
    if (opts.before) q = q.where('detected_at', '<', opts.before);
    if (opts.status) q = q.where('status', '=', opts.status);
    if (opts.symbol) q = q.where('symbol', '=', opts.symbol);
    if (opts.source) q = q.where('source', '=', opts.source);
    return q.execute();
  }

  /** Moves a signal along its lifecycle; rejects illegal transitions. */
  async transition(actor: AuditActor & { userId: string }, id: string, to: SignalStatus, reason?: string, trx: DB = this.db): Promise<SignalsTable> {
    const row = await trx.selectFrom('signals').selectAll().where('id', '=', id).where('user_id', '=', actor.userId).executeTakeFirst();
    if (!row) throw new AppError('NOT_FOUND', 'Signal not found.');
    const from = row.status as SignalStatus;
    if (!canTransition(from, to)) throw new AppError('CONFLICT', `Signal cannot move from ${from} to ${to}.`);
    if ((to === 'APPROVED' || to === 'ACTIVE') && this.isExpired(row)) {
      await this.forceStatus(row.id, 'EXPIRED', trx);
      throw new AppError('SIGNAL_EXPIRED', 'This signal has expired and can no longer be approved or executed.');
    }
    const now = nowIso();
    const set: Partial<SignalsTable> = { status: to, updated_at: now };
    if (to === 'APPROVED' || to === 'REJECTED') set.reviewed_at = now;
    if (to === 'INVALIDATED' && reason) set.invalidation_reason = reason;
    const res = await trx.updateTable('signals').set(set).where('id', '=', id).where('status', '=', from).executeTakeFirst();
    if (Number(res.numUpdatedRows) !== 1) throw new AppError('CONFLICT', 'Signal status changed concurrently; reload and retry.');
    await this.audit.record(actor, { action: `signal.${to.toLowerCase()}`, targetType: 'signal', targetId: id, metadata: { from, reason } }, trx);
    return { ...row, ...set } as SignalsTable;
  }

  async forceStatus(id: string, status: SignalStatus, trx: DB = this.db) {
    await trx.updateTable('signals').set({ status, updated_at: nowIso() }).where('id', '=', id).execute();
  }

  isExpired(row: Pick<SignalsTable, 'expires_at'>): boolean {
    return row.expires_at !== null && Date.parse(row.expires_at) <= this.now().getTime();
  }

  /** Marks open signals past their expiry as EXPIRED. Returns the number updated. */
  async expireStale(): Promise<number> {
    const res = await this.db
      .updateTable('signals')
      .set({ status: 'EXPIRED', updated_at: nowIso() })
      .where('status', 'in', [...OPEN_SIGNAL_STATUSES])
      .where('expires_at', '<=', this.now().toISOString())
      .executeTakeFirst();
    return Number(res.numUpdatedRows);
  }

  /** Records an outcome. User-recorded outcomes are labelled as such — DEMIGOD never infers outcomes. */
  async recordOutcome(
    actor: AuditActor & { userId: string },
    id: string,
    input: { outcome: SignalOutcome; resultR?: number | null; note?: string },
    source: 'USER_RECORDED' | 'PAPER_POSITION' = 'USER_RECORDED',
    trx: DB = this.db,
  ) {
    const row = await trx.selectFrom('signals').selectAll().where('id', '=', id).where('user_id', '=', actor.userId).executeTakeFirst();
    if (!row) throw new AppError('NOT_FOUND', 'Signal not found.');
    if (row.direction === 'NO_TRADE') throw new AppError('VALIDATION_FAILED', 'NO_TRADE results have no trade outcome.');
    if (source === 'USER_RECORDED' && row.outcome_source === 'PAPER_POSITION') {
      throw new AppError('CONFLICT', 'This signal already has an outcome recorded from its paper position.');
    }
    await trx
      .updateTable('signals')
      .set({ outcome: input.outcome, outcome_r: input.resultR ?? null, outcome_note: input.note ?? null, outcome_source: source, updated_at: nowIso() })
      .where('id', '=', id)
      .execute();
    await this.audit.record(actor, { action: 'signal.outcome_recorded', targetType: 'signal', targetId: id, metadata: { outcome: input.outcome, source } }, trx);
    return trx.selectFrom('signals').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
  }

  async stats(userId: string) {
    const rows = await this.db
      .selectFrom('signals')
      .select(['status', 'outcome', (eb) => eb.fn.countAll<number>().as('n')])
      .where('user_id', '=', userId)
      .groupBy(['status', 'outcome'])
      .execute();
    const byStatus: Record<string, number> = {};
    const byOutcome: Record<string, number> = {};
    for (const r of rows) {
      byStatus[r.status] = (byStatus[r.status] ?? 0) + Number(r.n);
      if (r.outcome) byOutcome[r.outcome] = (byOutcome[r.outcome] ?? 0) + Number(r.n);
    }
    return { byStatus, byOutcome };
  }

  toDTO(r: SignalsTable): SignalDTO {
    const status = r.status as SignalStatus;
    const expired = this.isExpired(r);
    return {
      id: r.id,
      source: r.source as SignalSource,
      strategyId: r.strategy_id,
      strategyVersion: r.strategy_version,
      analysisMode: r.analysis_mode as AnalysisMode,
      aiProvider: r.ai_provider,
      aiModel: r.ai_model,
      symbol: r.symbol,
      timeframe: r.timeframe,
      direction: r.direction as Direction,
      entry: r.entry,
      stopLoss: r.stop_loss,
      takeProfits: parseJson<number[]>(r.take_profits, []),
      riskReward: r.risk_reward,
      confidence: r.confidence,
      setupReasons: parseJson<string[]>(r.setup_reasons, []),
      invalidationReason: r.invalidation_reason,
      warnings: parseJson<string[]>(r.warnings, []),
      risk: parseJson<RiskAssessment | null>(r.risk, null),
      status: expired && OPEN_SIGNAL_STATUSES.includes(status) ? 'EXPIRED' : status,
      scanId: r.scan_id,
      candleTime: r.candle_time,
      detectedAt: r.detected_at,
      expiresAt: r.expires_at,
      reviewedAt: r.reviewed_at,
      outcome: r.outcome as SignalOutcome | null,
      outcomeSource: r.outcome_source,
      outcomeR: r.outcome_r,
      outcomeNote: r.outcome_note,
      executable: r.direction !== 'NO_TRADE' && (status === 'PENDING_REVIEW' || status === 'APPROVED') && !expired,
    };
  }
}
