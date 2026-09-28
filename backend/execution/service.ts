import type { ExecutionResultDTO, PositionDTO } from '../../shared/api-types';
import type { ExecutionVenue, TradeSide } from '../../shared/domain';
import { assessRisk, validateTradeGeometry } from '../../shared/risk';
import type { ExecutionRequestInput } from '../../shared/schemas';
import { LIVE_ELIGIBLE_SOURCES } from '../../shared/signal-state';
import type { AuditActor, AuditService } from '../audit/service';
import type { DB } from '../db/database';
import type { PositionsTable, SignalsTable } from '../db/schema';
import { AppError, isAppError, isUniqueViolation } from '../errors';
import type { FlagService } from '../flags/service';
import type { Logger } from '../logger';
import type { InstrumentService } from '../market-data/instruments';
import type { NotificationService } from '../notifications/service';
import type { SettingsService } from '../settings/service';
import type { SignalService } from '../signals/service';
import { nowIso, parseJson, uuid } from '../util';
import type { ExecutionAdapter } from './adapters';

export interface ExecutionLimits {
  maxRiskPercent: number;
  maxOpenPositions: number;
  maxSignalAgeMinutes: number;
  maxRequestSkewMinutes: number;
}

type Actor = AuditActor & { userId: string };

interface Deps {
  db: DB;
  logger: Logger;
  audit: AuditService;
  flags: FlagService;
  signals: SignalService;
  settings: SettingsService;
  notifications: NotificationService;
  instruments: InstrumentService;
  adapters: Record<ExecutionVenue, ExecutionAdapter>;
  limits: ExecutionLimits;
  now?: () => Date;
}

/**
 * Execution service. Every request passes, in order:
 * idempotency → kill switch → venue/feature flags → request freshness →
 * ownership & signal state → staleness → duplicate/position limits → risk limits → adapter.
 * Every accepted or rejected request is persisted and audited.
 */
export class ExecutionService {
  private readonly now: () => Date;

  constructor(private readonly d: Deps) {
    this.now = d.now ?? (() => new Date());
  }

  async execute(actor: Actor, req: ExecutionRequestInput, trigger: 'USER' | 'AUTO' = 'USER'): Promise<ExecutionResultDTO> {
    const payload = JSON.stringify({ ...req, trigger });
    const requestId = uuid();
    try {
      await this.d.db
        .insertInto('execution_requests')
        .values({
          id: requestId,
          user_id: actor.userId,
          idempotency_key: req.idempotencyKey,
          command: req.command,
          venue: req.venue,
          signal_id: req.signalId ?? null,
          position_id: req.positionId ?? null,
          payload,
          status: 'PROCESSING',
          reject_code: null,
          reject_reason: null,
          created_at: nowIso(),
          completed_at: null,
        })
        .execute();
    } catch (e) {
      if (isUniqueViolation(e)) return this.replay(actor.userId, req.idempotencyKey, payload);
      throw e;
    }

    await this.d.audit.record(actor, {
      action: 'execution.requested',
      targetType: 'execution_request',
      targetId: requestId,
      metadata: { command: req.command, venue: req.venue, signalId: req.signalId, positionId: req.positionId, trigger },
    });

    try {
      const position = await this.process(actor, req, trigger);
      await this.d.db
        .updateTable('execution_requests')
        .set({ status: 'ACCEPTED', position_id: position?.id ?? req.positionId ?? null, completed_at: nowIso() })
        .where('id', '=', requestId)
        .execute();
      await this.d.audit.record(actor, { action: 'execution.accepted', targetType: 'execution_request', targetId: requestId, metadata: { command: req.command, venue: req.venue, positionId: position?.id } });
      if (position) {
        await this.d.notifications.notify(actor.userId, {
          type: 'EXECUTION',
          title: `DEMIGOD ${req.venue} EXECUTION`,
          body: `${req.command.replace('_', ' ')} accepted — ${position.symbol} ${position.side} (${position.venue}).`,
          data: { positionId: position.id, signalId: position.signal_id },
          url: '/paper',
        });
      }
      return { requestId, idempotentReplay: false, status: 'ACCEPTED', command: req.command, venue: req.venue, rejectCode: null, rejectReason: null, position: position ? toPositionDTO(position) : null };
    } catch (e) {
      const err = isAppError(e) ? e : new AppError('EXECUTION_REJECTED', 'Execution failed.');
      if (!isAppError(e)) this.d.logger.error('execution.unexpected', { error: (e as Error).message });
      const status = isAppError(e) ? 'REJECTED' : 'FAILED';
      await this.d.db
        .updateTable('execution_requests')
        .set({ status, reject_code: err.code, reject_reason: err.message, completed_at: nowIso() })
        .where('id', '=', requestId)
        .execute();
      await this.d.audit.record(actor, { action: 'execution.rejected', targetType: 'execution_request', targetId: requestId, metadata: { command: req.command, venue: req.venue, code: err.code, reason: err.message } });
      throw new AppError(err.code, err.message, { requestId });
    }
  }

  private async replay(userId: string, key: string, payload: string): Promise<ExecutionResultDTO> {
    const prev = await this.d.db.selectFrom('execution_requests').selectAll().where('user_id', '=', userId).where('idempotency_key', '=', key).executeTakeFirstOrThrow();
    if (prev.payload !== payload) throw new AppError('CONFLICT', 'Idempotency key was already used for a different request.');
    if (prev.status === 'PROCESSING') throw new AppError('CONFLICT', 'An identical request is still being processed.');
    if (prev.status !== 'ACCEPTED') throw new AppError((prev.reject_code as never) ?? 'EXECUTION_REJECTED', prev.reject_reason ?? 'Request was rejected.', { requestId: prev.id, idempotentReplay: true });
    const pos = prev.position_id ? await this.d.db.selectFrom('positions').selectAll().where('id', '=', prev.position_id).executeTakeFirst() : undefined;
    return {
      requestId: prev.id,
      idempotentReplay: true,
      status: 'ACCEPTED',
      command: prev.command as ExecutionResultDTO['command'],
      venue: prev.venue as ExecutionVenue,
      rejectCode: null,
      rejectReason: null,
      position: pos ? toPositionDTO(pos) : null,
    };
  }

  private async process(actor: Actor, req: ExecutionRequestInput, trigger: 'USER' | 'AUTO'): Promise<PositionsTable | null> {
    // 1. Global kill switch (environment OR admin console).
    if (await this.d.flags.isExecutionHalted()) throw new AppError('EXECUTION_HALTED', 'All execution is halted by the DEMIGOD kill switch.');
    // 2. Venue and mode gates (server-side flags; the client cannot override).
    if (req.venue === 'LIVE' && !(await this.d.flags.isEnabled('LIVE_EXECUTION_ENABLED'))) {
      throw new AppError('LIVE_EXECUTION_DISABLED', 'Live (real-money) execution is disabled on this server.');
    }
    if (req.venue === 'PAPER' && !(await this.d.flags.isEnabled('PAPER_EXECUTION_ENABLED'))) {
      throw new AppError('FEATURE_DISABLED', 'Paper execution is disabled on this server.');
    }
    if (trigger === 'AUTO' && !(await this.d.flags.isEnabled('AUTO_MODE_ENABLED'))) {
      throw new AppError('AUTO_MODE_DISABLED', 'AUTO mode is disabled on this server.');
    }
    // 3. Request freshness (rejects delayed or replayed-from-storage requests).
    const skew = Math.abs(this.now().getTime() - Date.parse(req.requestedAt));
    if (skew > this.d.limits.maxRequestSkewMinutes * 60_000) throw new AppError('EXECUTION_REJECTED', 'Request timestamp is too far from server time.');

    const adapter = this.d.adapters[req.venue];
    switch (req.command) {
      case 'OPEN_TRADE':
        return this.open(actor, req, adapter);
      case 'CLOSE_TRADE':
        return this.close(actor, req, adapter);
      case 'MODIFY_STOP':
      case 'MODIFY_TARGET':
        return this.modify(actor, req, adapter);
      case 'CANCEL_PENDING':
        await adapter.cancelPending(req.positionId ?? '');
        return null;
    }
  }

  private async open(actor: Actor, req: ExecutionRequestInput, adapter: ExecutionAdapter): Promise<PositionsTable> {
    if (!req.signalId) throw new AppError('VALIDATION_FAILED', 'OPEN_TRADE requires signalId.');
    const signal = await this.d.signals.get(actor.userId, req.signalId);
    this.assertExecutable(signal, req.venue);

    const existing = await this.d.db.selectFrom('positions').select('id').where('user_id', '=', actor.userId).where('signal_id', '=', signal.id).executeTakeFirst();
    if (existing) throw new AppError('DUPLICATE_ORDER', 'A position already exists for this signal.');

    const open = await this.d.db
      .selectFrom('positions')
      .select((eb) => eb.fn.countAll<number>().as('n'))
      .where('user_id', '=', actor.userId)
      .where('status', '=', 'OPEN')
      .executeTakeFirstOrThrow();
    if (Number(open.n) >= this.d.limits.maxOpenPositions) {
      throw new AppError('POSITION_LIMIT_REACHED', `Maximum of ${this.d.limits.maxOpenPositions} open positions reached.`);
    }

    const settings = await this.d.settings.get(actor.userId);
    const riskPercent = req.requestedRiskPercent ?? settings.risk.riskPercent;
    if (riskPercent > this.d.limits.maxRiskPercent) {
      throw new AppError('RISK_LIMIT_EXCEEDED', `Requested risk ${riskPercent}% exceeds the server maximum of ${this.d.limits.maxRiskPercent}% per trade.`);
    }

    const side = signal.direction as TradeSide;
    const tps = parseJson<number[]>(signal.take_profits, []);
    const stopLoss = req.stopLoss ?? signal.stop_loss!;
    const takeProfit = req.takeProfit ?? tps[0] ?? null;
    const geo = validateTradeGeometry(side, signal.entry, stopLoss, takeProfit !== null ? [takeProfit] : []);
    if (geo.length) throw new AppError('EXECUTION_REJECTED', geo.join(' '));

    const fill = await adapter.open({
      userId: actor.userId,
      signalId: signal.id,
      symbol: signal.symbol,
      side,
      orderType: req.orderType,
      requestedEntry: signal.entry!,
      stopLoss,
      takeProfit,
      volumeLots: null,
      idempotencyKey: req.idempotencyKey,
    });
    // A live quote may already be through the stop — never open an instantly-invalid position.
    if ((side === 'BUY' && fill.price <= stopLoss) || (side === 'SELL' && fill.price >= stopLoss)) {
      throw new AppError('SIGNAL_NOT_EXECUTABLE', 'Current price is already beyond the stop loss; the setup is invalid.');
    }

    // Size the position from the actual fill and stop when the instrument specification permits.
    const instrument = await this.d.instruments.resolve(signal.symbol, settings.risk.accountCurrency);
    const sizing = assessRisk({ direction: side, entry: fill.price, stopLoss, takeProfits: takeProfit !== null ? [takeProfit] : [], accountBalance: settings.risk.accountBalance, riskPercent, instrument: instrument.spec });

    const position: PositionsTable = {
      id: uuid(),
      user_id: actor.userId,
      signal_id: signal.id,
      venue: adapter.venue,
      symbol: signal.symbol,
      side,
      order_type: req.orderType,
      entry_price: signal.entry!,
      fill_price: fill.price,
      fill_source: fill.source,
      stop_loss: stopLoss,
      initial_stop_loss: stopLoss,
      take_profit: takeProfit,
      volume_lots: sizing.positionSizeLots || null,
      risk_amount: settings.risk.accountBalance ? Number(((settings.risk.accountBalance * riskPercent) / 100).toFixed(2)) : null,
      risk_percent: riskPercent,
      status: 'OPEN',
      opened_at: nowIso(),
      closed_at: null,
      exit_price: null,
      exit_source: null,
      realized_r: null,
      close_reason: null,
    };
    await this.d.db.transaction().execute(async (trx) => {
      try {
        await trx.insertInto('positions').values(position).execute();
      } catch (e) {
        if (isUniqueViolation(e)) throw new AppError('DUPLICATE_ORDER', 'A position already exists for this signal.');
        throw e;
      }
      // Explicit user approval (CONFIRM-TO-TRADE) is this authenticated request.
      if (signal.status === 'PENDING_REVIEW' || signal.status === 'DETECTED') {
        if (signal.status === 'DETECTED') await this.d.signals.transition(actor, signal.id, 'PENDING_REVIEW', undefined, trx);
        await this.d.signals.transition(actor, signal.id, 'APPROVED', undefined, trx);
      }
      await this.d.signals.transition(actor, signal.id, 'ACTIVE', undefined, trx);
    });
    return position;
  }

  private assertExecutable(signal: SignalsTable, venue: ExecutionVenue) {
    if (signal.direction === 'NO_TRADE') throw new AppError('SIGNAL_NOT_EXECUTABLE', 'NO_TRADE results cannot be executed.');
    if (!['DETECTED', 'PENDING_REVIEW', 'APPROVED'].includes(signal.status)) {
      throw new AppError('SIGNAL_NOT_EXECUTABLE', `Signal is ${signal.status} and cannot be executed.`);
    }
    if (this.d.signals.isExpired(signal)) throw new AppError('SIGNAL_EXPIRED', 'Signal has expired.');
    const ageMin = (this.now().getTime() - Date.parse(signal.detected_at)) / 60_000;
    if (ageMin > this.d.limits.maxSignalAgeMinutes) throw new AppError('SIGNAL_EXPIRED', `Signal is ${Math.round(ageMin)} minutes old; the maximum is ${this.d.limits.maxSignalAgeMinutes}.`);
    if (venue === 'LIVE' && !LIVE_ELIGIBLE_SOURCES.includes(signal.source as never)) {
      throw new AppError('SIGNAL_NOT_EXECUTABLE', 'Only deterministic strategy signals may ever be executed live.');
    }
    if (signal.entry === null || signal.stop_loss === null) throw new AppError('SIGNAL_NOT_EXECUTABLE', 'Signal has no entry/stop loss.');
  }

  private async ownedOpenPosition(userId: string, positionId: string | undefined, venue: ExecutionVenue) {
    if (!positionId) throw new AppError('VALIDATION_FAILED', 'positionId is required.');
    const pos = await this.d.db.selectFrom('positions').selectAll().where('id', '=', positionId).where('user_id', '=', userId).executeTakeFirst();
    if (!pos) throw new AppError('NOT_FOUND', 'Position not found.');
    if (pos.venue !== venue) throw new AppError('VALIDATION_FAILED', `Position is on the ${pos.venue} venue.`);
    if (pos.status !== 'OPEN') throw new AppError('CONFLICT', `Position is already ${pos.status}.`);
    return pos;
  }

  private async close(actor: Actor, req: ExecutionRequestInput, adapter: ExecutionAdapter): Promise<PositionsTable> {
    const pos = await this.ownedOpenPosition(actor.userId, req.positionId, req.venue);
    const exit = await adapter.close({ symbol: pos.symbol, side: pos.side as TradeSide }, req.exitPrice);
    return this.finalizeClose(actor, pos, exit, 'USER_CLOSE');
  }

  /**
   * Records a closed position, completes its signal and records the outcome from the position.
   * Used for user closes and for the market monitor (stop-loss / take-profit hits).
   * Realised R is measured against the initial stop (risk at entry).
   */
  async finalizeClose(actor: Actor, pos: PositionsTable, exit: { price: number; source: string }, reason: string): Promise<PositionsTable> {
    const initialStop = pos.initial_stop_loss ?? pos.stop_loss;
    const riskPerUnit = Math.abs(pos.fill_price - initialStop);
    const move = pos.side === 'BUY' ? exit.price - pos.fill_price : pos.fill_price - exit.price;
    const r = riskPerUnit > 0 ? Number((move / riskPerUnit).toFixed(2)) : 0;
    const closed: PositionsTable = { ...pos, status: 'CLOSED', closed_at: nowIso(), exit_price: exit.price, exit_source: exit.source, realized_r: r, close_reason: reason };
    await this.d.db.transaction().execute(async (trx) => {
      const res = await trx
        .updateTable('positions')
        .set({ status: 'CLOSED', closed_at: closed.closed_at, exit_price: exit.price, exit_source: exit.source, realized_r: r, close_reason: reason })
        .where('id', '=', pos.id)
        .where('status', '=', 'OPEN')
        .executeTakeFirst();
      if (Number(res.numUpdatedRows) !== 1) throw new AppError('CONFLICT', 'Position was closed concurrently.');
      await this.d.signals.transition(actor, pos.signal_id, 'COMPLETED', undefined, trx);
      const outcome = Math.abs(r) < 0.05 ? 'BREAKEVEN' : r > 0 ? 'WIN' : 'LOSS';
      await this.d.signals.recordOutcome(actor, pos.signal_id, { outcome, resultR: r, note: `${pos.venue} position closed at ${exit.price} (${exit.source}).` }, 'PAPER_POSITION', trx);
    });
    return closed;
  }

  private async modify(actor: Actor, req: ExecutionRequestInput, adapter: ExecutionAdapter): Promise<PositionsTable> {
    const pos = await this.ownedOpenPosition(actor.userId, req.positionId, req.venue);
    const side = pos.side as TradeSide;
    if (req.command === 'MODIFY_STOP') {
      if (req.stopLoss === undefined) throw new AppError('VALIDATION_FAILED', 'stopLoss is required.');
      const geo = validateTradeGeometry(side, pos.fill_price, req.stopLoss, pos.take_profit !== null ? [pos.take_profit] : [pos.fill_price * (side === 'BUY' ? 2 : 0.5)]);
      if (geo.length) throw new AppError('EXECUTION_REJECTED', geo.join(' '));
      await adapter.modifyStop(pos, req.stopLoss);
      await this.d.db.updateTable('positions').set({ stop_loss: req.stopLoss }).where('id', '=', pos.id).execute();
      return { ...pos, stop_loss: req.stopLoss };
    }
    if (req.takeProfit === undefined) throw new AppError('VALIDATION_FAILED', 'takeProfit is required.');
    const geo = validateTradeGeometry(side, pos.fill_price, pos.stop_loss, [req.takeProfit]);
    if (geo.length) throw new AppError('EXECUTION_REJECTED', geo.join(' '));
    await adapter.modifyTarget(pos, req.takeProfit);
    await this.d.db.updateTable('positions').set({ take_profit: req.takeProfit }).where('id', '=', pos.id).execute();
    return { ...pos, take_profit: req.takeProfit };
  }

  /** AUTO-mode entry point (from the scanner). Gated by AUTO_MODE_ENABLED at execution time; PAPER venue only. */
  async autoExecute(userId: string, signal: SignalsTable): Promise<ExecutionResultDTO | null> {
    if (!(await this.d.flags.isEnabled('AUTO_MODE_ENABLED'))) return null;
    return this.execute(
      { userId, role: 'SYSTEM_AUTO', ip: null },
      { idempotencyKey: `auto:${signal.id}`, command: 'OPEN_TRADE', venue: 'PAPER', signalId: signal.id, orderType: 'MARKET', requestedAt: this.now().toISOString() },
      'AUTO',
    );
  }

  async listPositions(userId: string, opts: { status?: string; limit: number }) {
    let q = this.d.db.selectFrom('positions').selectAll().where('user_id', '=', userId).orderBy('opened_at', 'desc').limit(opts.limit);
    if (opts.status) q = q.where('status', '=', opts.status);
    return (await q.execute()).map(toPositionDTO);
  }

  async listRequests(userId: string, limit: number) {
    const rows = await this.d.db.selectFrom('execution_requests').selectAll().where('user_id', '=', userId).orderBy('created_at', 'desc').limit(limit).execute();
    return rows.map((r) => ({
      id: r.id,
      command: r.command,
      venue: r.venue,
      signalId: r.signal_id,
      positionId: r.position_id,
      status: r.status,
      rejectCode: r.reject_code,
      rejectReason: r.reject_reason,
      createdAt: r.created_at,
      completedAt: r.completed_at,
    }));
  }

  async paperStats(userId: string) {
    const rows = await this.d.db.selectFrom('positions').select(['status', 'realized_r']).where('user_id', '=', userId).where('venue', '=', 'PAPER').execute();
    const closed = rows.filter((r) => r.status === 'CLOSED' && r.realized_r !== null);
    const totalR = closed.reduce((s, r) => s + (r.realized_r ?? 0), 0);
    return {
      open: rows.filter((r) => r.status === 'OPEN').length,
      closed: closed.length,
      wins: closed.filter((r) => (r.realized_r ?? 0) >= 0.05).length,
      losses: closed.filter((r) => (r.realized_r ?? 0) <= -0.05).length,
      totalR: Number(totalR.toFixed(2)),
    };
  }
}

export const toPositionDTO = (p: PositionsTable): PositionDTO => ({
  id: p.id,
  signalId: p.signal_id,
  venue: p.venue as ExecutionVenue,
  symbol: p.symbol,
  side: p.side as TradeSide,
  orderType: p.order_type,
  entryPrice: p.entry_price,
  fillPrice: p.fill_price,
  fillSource: p.fill_source,
  stopLoss: p.stop_loss,
  initialStopLoss: p.initial_stop_loss ?? p.stop_loss,
  takeProfit: p.take_profit,
  volumeLots: p.volume_lots,
  riskAmount: p.risk_amount,
  riskPercent: p.risk_percent,
  status: p.status as PositionDTO['status'],
  openedAt: p.opened_at,
  closedAt: p.closed_at,
  exitPrice: p.exit_price,
  exitSource: p.exit_source,
  realizedR: p.realized_r,
  closeReason: p.close_reason,
});

