# Strategy card: DEMIGOD-LSDF-v1.0

**Job:** find liquidity sweeps that immediately reverse with force, and enter the retest of the gap the reversal leaves behind.
**Code:** `backend/strategy/lsdf-v1.ts` · **Idea card for the gates:** `lsdf-v1.idea.json`
**Status:** forward-tested by the owner (live-forward results to be added to `learning.md`). Not yet run through the 7 gates in this repo. Paper only.

## Rules (the owner's)

1. **Bias and map** on D1 / H4 / H1. Track liquidity pools: PDH/PDL, Asia H/L, London H/L, NYSE Opening Range H/L, equal highs/lows (BSL/SSL).
2. **Sweep:** price wicks beyond a tracked pool and closes back inside within 1–3 candles.
3. **Displacement:** within 1–3 candles of the sweep, an impulsive candle in the reversal direction with body > 1.3 × ATR(14) leaves a 3-candle Fair Value Gap (bullish: `candle[i].low > candle[i-2].high`; bearish: `candle[i].high < candle[i-2].low`).
4. **Entry:** limit order on the pullback into the FVG, at the 50% midpoint (or proximal edge).
5. **Stop:** just past the sweep extreme plus an ATR buffer. **Target:** 2.0R.
6. **Cancel** the pending order if price runs to 1.5R without pulling back, or when the session window ends.
7. **Trade only** in the London Kill Zone (09:45–12:00 SAST) and the NYSE Opening Range Window (16:30–18:00 SAST). Never in the dead zone, never around red-folder news.
8. **Score** 0–10; only 8+ is taken. HTF bias alignment plus SMT divergence.

## Where I filled gaps in the rules (owner to confirm or change)

| Gap | What the code does now |
|---|---|
| Which candle is "the impulsive candle" | The middle candle of the 3-candle gap |
| ATR(14) | Simple average of True Range over 14 candles |
| "ATR buffer" size | 0.25 × ATR(14) beyond the sweep extreme |
| Equal highs/lows | Two 2-candle swing points within 0.15 × ATR |
| Higher-timeframe bias | Close vs EMA(20) and EMA(20) slope over 5 candles |
| Asia range | 02:00–09:00 SAST |
| London range (as a pool) | 09:00–16:30 SAST, usable after it ends |
| NYSE Opening Range | first 15 minutes of the window (16:30–16:45 SAST) |
| Previous day | UTC calendar day |
| A pool's sweep counts | first sweep only, after the pool has formed |
| Time stop for an open trade | none (held to stop or target) |
| NYSE window and US daylight saving | fixed 16:30–18:00 SAST all year |

## Who loses (gate 1, owner to confirm)

Traders whose stops and breakout entries sit just beyond obvious highs and lows. Price is run through that liquidity, their orders fill the other side, and the move reverses. Breakout chasers and stop-holders pay.

## Kill it if

Expectancy after real costs turns negative over 30+ live trades, or the drift alarm fires (last 20 live trades below the worst 5% of the backtest).

## Backtest IDs

None yet. Add each run here with its settings and result.
