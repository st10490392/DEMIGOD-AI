# DEMIGOD Strategy Engine

The final DEMIGOD methodology (Supply & Demand + CRT + Price Action) **has not been supplied**. This repository contains **no trading rules**. It contains the contract, validation and plumbing so the strategy can be inserted without application changes.

## Where DEMIGOD-SDCRT-v1.0 goes

| File | Role |
|---|---|
| `backend/strategy/contract.ts` | The `StrategyEngine` / `StrategyContext` / `StrategyResult` interfaces. **Do not change lightly** — everything depends on it. |
| `backend/strategy/sdcrt-v1.ts` | **Implement the rules here** (`sdcrtV1Strategy.evaluate`). Currently throws `StrategyNotImplementedError`. |
| `backend/strategy/registry.ts` | Add `sdcrtV1Strategy` to `ENGINES` once implemented and tested. |
| `backend/strategy/validation.ts` | Output validation the strategy cannot bypass. |
| `backend/strategy/placeholder.ts` | Current active engine: always NO_TRADE, flagged `placeholder: true`. |
| `tests/strategy.test.ts` | Add golden cases from the owner's backtests (e.g. `tests/strategy-sdcrt.test.ts`). |

Activate with `STRATEGY_ID=demigod-sdcrt` or from **Admin → Strategies** (`POST /api/admin/strategies/active`, audited as `strategy.version_changed`).

## Contract

```ts
interface StrategyEngine {
  id: string;                 // 'demigod-sdcrt'
  version: string;            // 'DEMIGOD-SDCRT-v1.0' — bump for ANY rule change
  name: string; description: string;
  placeholder: boolean;       // must be false for a real strategy
  supportedTimeframes: Timeframe[];
  minCandles: number;         // closed candles needed on the primary timeframe
  higherTimeframes: Timeframe[]; // e.g. ['H4'] — loaded and passed in ctx.higherTimeframes
  evaluate(ctx: StrategyContext): StrategyResult | Promise<StrategyResult>;
}

interface StrategyContext {
  symbol: string; timeframe: Timeframe;
  candles: Candle[];                              // CLOSED candles only, oldest first
  higherTimeframes: Partial<Record<Timeframe, Candle[]>>;
  now: Date;                                      // use instead of Date.now()
}

interface StrategyResult {
  strategyId; strategyVersion; symbol; timeframe;
  direction: 'BUY' | 'SELL' | 'NO_TRADE';
  entry; stopLoss; takeProfits: number[];
  riskReward: number | null;      // the risk engine computes this; may be null
  confidence: number | null;      // 0–100 setup quality as defined by the strategy
  setupReasons: string[];         // deterministic, human-readable
  invalidationReason: string | null;
  candleTime: string | null;      // open time of the candle the setup formed on (used for de-dup)
  detectedAt: string;
  status: 'CANDIDATE' | 'NO_SETUP';
  evidence?: Record<string, unknown>; // zones/levels for DEMI explanations and future charting
}
```

Use `noTrade(engine, ctx, reasons)` from `contract.ts` for NO_TRADE results.

## Rules for implementations

1. **Pure and deterministic**: no I/O, no clock (use `ctx.now`), no randomness. The same input must produce the same output — this is what makes backtests and live results comparable.
2. **Throw on internal failure.** The scanner records `STRATEGY_FAILED`; it is never converted into NO_TRADE.
3. **Closed candles only** are provided; the forming bar is removed by `MarketDataService`.
4. **Version bump** on every change to rules or parameters. Signals record the version that produced them; history remains attributable.

## What validation enforces (`validateStrategyResult`)

- Output matches the schema (types, ranges, ISO timestamps).
- `strategyId`/`strategyVersion` equal the registered engine; `symbol`/`timeframe` equal the request.
- BUY/SELL: status `CANDIDATE`, at least one setup reason, coherent geometry (BUY: SL < entry < TPs; SELL: SL > entry > TPs).
- NO_TRADE: status `NO_SETUP`.
- Engines flagged `placeholder: true` **cannot** emit BUY/SELL.

After validation, the risk engine computes stop distance, R:R per target and (if the user configured a balance) risk amount. The execution service applies its own independent checks later.

## Pipeline behaviour

| Situation | Result |
|---|---|
| No market-data provider | `MARKET_DATA_NOT_CONFIGURED` (503), scan recorded as FAILED |
| Provider error / unknown symbol | `MARKET_DATA_UNAVAILABLE` / `UNSUPPORTED_SYMBOL` |
| Latest closed candle older than `MARKET_DATA_STALE_CANDLES` bars | `MARKET_DATA_STALE` |
| Fewer than `minCandles` | `INSUFFICIENT_MARKET_DATA` |
| Strategy throws / invalid output | `STRATEGY_FAILED` |
| Valid NO_TRADE | scan outcome `NO_TRADE`, no signal |
| Valid candidate | signal created (`DETECTED` → notification → `PENDING_REVIEW`) |
| Same candidate again on the same candle | existing signal returned, no duplicate |

## Hybrid mode

Advisory AI reviews of strategy signals are implemented (see `docs/AI_ARCHITECTURE.md`). The general flow is: deterministic candidate → optional AI review/explanation attached to the signal → same validation and risk checks. AI may add commentary or lower confidence; it may not create, alter levels of, or approve a candidate. See `docs/AI_ARCHITECTURE.md`.
