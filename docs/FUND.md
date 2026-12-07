# DEMIGOD Fund: the one-person hedge-fund system

The research, risk and journaling system built around the DEMIGOD-LSDF-v1.0 strategy
(Liquidity Sweep → Displacement → Fair Value Gap). It follows the structure of the "One-Person AI Hedge Fund" setup prompt and the "AI trading team" prompt, adapted to forex, gold and US indices on MT5.

**Status: paper only.** Live execution is hard-locked (`liveUnlocked: false`, `LIVE_EXECUTION_ENABLED=false`).
Nothing here is financial advice and nothing is guaranteed.

```
Data (MT5 → UTC CSV) → Strategy engine → Backtester (costs, fills) → 7 gates → Score 0–10
      → shortlist (8+/10) → Coordinator brief → YOU approve → Pilot → SHIELD (code) → PAPER order
      → Journal → learning loop → drift alarm
```

## What was added

| Piece | Where |
|---|---|
| Strategy engine `demigod-lsdf` / DEMIGOD-LSDF-v1.0 | `backend/strategy/lsdf-v1.ts`, registered in `registry.ts` (not the default) |
| Session windows (SAST), pool sessions | `backend/fund/sessions.ts` |
| Hard limits and instrument assumptions | `backend/fund/config.ts` |
| Shield: limits, kill switch, news blackout, drift alarm, lot sizing | `backend/fund/shield.ts` |
| Backtester, walk-forward, baselines | `backend/fund/backtest.ts` |
| The 7 gates and report | `backend/fund/gates.ts`, `backend/fund/pipeline.ts` |
| 0–10 score with SMT divergence | `backend/fund/scoring.ts` |
| Journal files | `backend/fund/journal.ts`, `fund/` |
| Agent prompts (Coordinator, Scout, Lab, Pilot, Shield, Journal) | `fund/agents/` |
| CLI | `npm run fund -- <command>` (`scripts/fund-cli.ts`) |
| MT5 → UTC CSV exporter | `scripts/mt5_export.py` |
| Server caps profile | `.env.fund.example` |
| Tests | `tests/fund-*.test.ts` |

## The strategy, exactly as implemented

See `fund/strategies/lsdf-v1.md` for the full rule list and, importantly, the table of **gaps I had to fill** (ATR buffer size, pool clock times, bias definition, which candle is the impulse). Each is a named parameter you can change; changing any one is a rule change and bumps the version.

## The 7 gates

| # | Gate | Pass bar |
|---|---|---|
| 1 | Reason | written "who loses and why" + kill condition |
| 2 | Costs | still profitable at 2× real costs |
| 3 | Out of sample | walk-forward (tune 12 months, test next 3, roll) combined test windows profitable |
| 4 | Robustness | ≥75% of nearby parameter sets profitable (≥4 tested); half of other instruments profitable; no judged regime (bull/bear/chop) negative |
| 5 | Luck | worst 5% of 5,000 Monte Carlo shuffles inside the 5% drawdown limit; deflated Sharpe ≥ 90% across every variant tried |
| 6 | Baseline | beats the 95th percentile of random entries with the same exits, and buy-and-hold on return per unit of drawdown |
| 7 | Sample | 100+ out-of-sample trades |

Backtest realism: limit orders fill only when price trades through them; on the fill candle only the stop is checked; stop beats target when both are touched; costs (spread + slippage, × multiplier) are subtracted in R; one open trade, one trade per window, 1% daily loss and 5% kill switch applied during the test.

## How to run it

```bash
npm install
# 1. On the Windows PC with MT5: export UTC candles (use your broker's server offset!)
python scripts/mt5_export.py --symbols EURUSD,GBPUSD,XAUUSD,NAS100,US30,SPX500 --years 4 --server-utc-offset-hours 2
# 2. Check the data
npm run fund -- check-data --file fund/data/clean/EURUSD_M15.csv --tf M15
# 3. Backtest, then the 7 gates
npm run fund -- backtest --symbol EURUSD --tf M15
npm run fund -- gates --symbol EURUSD --tf M15 --others GBPUSD,XAUUSD
# 4. Ask the Shield about an order
npm run fund -- shield-check --symbol EURUSD --side BUY --entry 1.1 --stop 1.0985 --tp 1.103 --expires 2026-12-07T10:00:00Z --news fund/calendar.json
# 5. Weekly scoreboard and drift alarm
npm run fund -- weekly
```

Activate the engine in the app with `STRATEGY_ID=demigod-lsdf` (see `.env.fund.example`) or Admin → Strategies.

## Before you trust any number

1. **Verify contract specs.** `INSTRUMENTS` in `backend/fund/config.ts` holds *assumed* spreads, slippage and value-per-point. Copy the real values from MT5 (Market Watch → Symbol → Specification) and set `verified: true`. Gate 2 and lot sizing are only meaningful with the real values. Index contract sizes especially vary by broker.
2. **Confirm the gap-fills** in `fund/strategies/lsdf-v1.md`.
3. **Decide the daylight-saving question.** Windows are fixed in SAST all year. The NYSE open moves by an hour in US summer.
4. **MT5 time zone.** Wrong server offset shifts every window and can create or destroy an "edge".
5. **Put your forward-test record** in `fund/learning.md`. Until live-forward trades are logged with `backtest_expected_r`, the drift alarm has nothing to compare.

## The daily rhythm (SAST)

| Time | What happens |
|---|---|
| Morning | Coordinator sends the brief (only 8+/10 setups, or "no trade tonight") |
| 09:45–12:00 | London Kill Zone: Scout watches, Pilot places approved paper orders after Shield approval |
| 12:00–16:25 | Dead zone: no new entries |
| 16:30–18:00 | NYSE window |
| Every hour | Shield health check |
| Evening | Journal review; Scout scan; Lab overnight pipeline (≤50 variants) |
| Friday | Weekly review; drift check |

## What is NOT done

- **Live trading.** Locked on purpose. Unlocking needs your written "go live", real-spec verification, 30+ paper trades that match the backtest, and a code change to `liveUnlocked`.
- **The Shield is not wired into the app's execution service.** The app already enforces `MAX_RISK_PER_TRADE_PERCENT` and `MAX_OPEN_POSITIONS` server-side (set them via `.env.fund.example`); the Shield's window, news, daily-loss and kill-switch checks are used by Pilot through the CLI. Wiring it into `ExecutionService.open()` is the natural next step.
- **The MT5 bridge is heartbeat-only** (existing EAs). Orders to MT5 are not sent.
- **No results are claimed.** No backtest has been run on real data in this repo: that needs your MT5 exports.
