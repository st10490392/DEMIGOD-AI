import type { ExecutionVenue, OrderType, TradeSide } from '../../shared/domain';
import { AppError } from '../errors';
import type { MarketDataService } from '../market-data/service';

export interface OpenOrder {
  userId: string;
  signalId: string;
  symbol: string;
  side: TradeSide;
  orderType: OrderType;
  requestedEntry: number;
  stopLoss: number;
  takeProfit: number | null;
  volumeLots: number | null;
  idempotencyKey: string;
}

export interface Fill {
  price: number;
  source: 'MARKET_QUOTE' | 'SIGNAL_ENTRY_SIMULATED' | 'BROKER';
  brokerOrderId: string | null;
}

export interface ExitFill {
  price: number;
  source: 'MARKET_QUOTE' | 'USER_ENTERED' | 'BROKER';
}

/**
 * Broker-neutral execution adapter. The service performs all validation, limits,
 * idempotency and persistence; adapters only talk to the venue.
 */
export interface ExecutionAdapter {
  readonly venue: ExecutionVenue;
  readonly id: string;
  open(order: OpenOrder): Promise<Fill>;
  close(pos: { symbol: string; side: TradeSide }, exitPrice?: number): Promise<ExitFill>;
  modifyStop(pos: { symbol: string }, stopLoss: number): Promise<void>;
  modifyTarget(pos: { symbol: string }, takeProfit: number): Promise<void>;
  cancelPending(orderId: string): Promise<void>;
}

/**
 * PAPER adapter — simulated fills, no capital at risk.
 * Fill price: live quote when a market-data provider is configured, otherwise the
 * signal's own entry price, explicitly labelled SIGNAL_ENTRY_SIMULATED.
 */
export class PaperExecutionAdapter implements ExecutionAdapter {
  readonly venue = 'PAPER' as const;
  readonly id = 'paper';

  constructor(private readonly marketData: MarketDataService) {}

  async open(order: OpenOrder): Promise<Fill> {
    if (order.orderType !== 'MARKET') {
      throw new AppError('EXECUTION_REJECTED', 'The paper adapter currently simulates MARKET orders only.');
    }
    if (this.marketData.configured) {
      const q = await this.marketData.getQuote(order.symbol);
      return { price: q.price, source: 'MARKET_QUOTE', brokerOrderId: null };
    }
    return { price: order.requestedEntry, source: 'SIGNAL_ENTRY_SIMULATED', brokerOrderId: null };
  }

  async close(pos: { symbol: string }, exitPrice?: number): Promise<ExitFill> {
    if (exitPrice !== undefined) return { price: exitPrice, source: 'USER_ENTERED' };
    if (this.marketData.configured) {
      const q = await this.marketData.getQuote(pos.symbol);
      return { price: q.price, source: 'MARKET_QUOTE' };
    }
    throw new AppError('MARKET_DATA_NOT_CONFIGURED', 'MARKET DATA NOT CONFIGURED — enter the exit price to close this paper position.');
  }

  async modifyStop(): Promise<void> {}
  async modifyTarget(): Promise<void> {}
  async cancelPending(): Promise<void> {
    throw new AppError('EXECUTION_REJECTED', 'Paper mode has no pending orders to cancel.');
  }
}

/**
 * LIVE adapter for a future MT5 terminal/VPS bridge. NOT IMPLEMENTED and unreachable
 * while LIVE_EXECUTION_ENABLED is false. Even if both flag layers were switched on,
 * every method refuses until a reviewed bridge implementation replaces this class.
 * See docs/EXECUTION_ARCHITECTURE.md.
 */
export class Mt5BridgeAdapter implements ExecutionAdapter {
  readonly venue = 'LIVE' as const;
  readonly id = 'mt5-bridge';
  private refuse(): never {
    throw new AppError('LIVE_EXECUTION_DISABLED', 'Live execution is not available: no reviewed broker bridge is installed.');
  }
  async open(): Promise<Fill> {
    this.refuse();
  }
  async close(): Promise<ExitFill> {
    this.refuse();
  }
  async modifyStop(): Promise<void> {
    this.refuse();
  }
  async modifyTarget(): Promise<void> {
    this.refuse();
  }
  async cancelPending(): Promise<void> {
    this.refuse();
  }
}
