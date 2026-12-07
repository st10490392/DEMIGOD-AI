# DEMIGOD Fund Playbook

The single source of truth for what this fund trades, how much it can lose and what it never does.
Every number below is enforced in code by the Shield (`backend/fund/config.ts`). Agents read this file; they cannot change it.
To change a limit the owner edits `backend/fund/config.ts` and commits it.

## 1. Mandate

**One line:** Liquidity Sweep → Displacement → FVG on forex, gold and US indices, in two fixed daily windows, 0.25% risk per trade, 2R target, one trade at a time.

| | |
|---|---|
| Owner | Omarger Baloyi |
| Strategy | DEMIGOD-LSDF-v1.0 (`fund/strategies/lsdf-v1.md`) |
| Markets | EURUSD, GBPUSD, XAUUSD, NAS100, US30, SPX500 |
| Platform | MT5 (Headway / funded account) |
| Entry timeframes | M15, M5 |
| Bias timeframes | D1, H4, H1 |
| Time zone | SAST (UTC+2). Everything stored and computed in UTC |
| Morning brief | `[SET: time in SAST]` |
| Status | **PAPER ONLY** until the owner writes "go live" |

## 2. Execution windows (SAST)

| Window | Time | Trades allowed |
|---|---|---|
| London Kill Zone | 09:45–12:00 | Yes |
| Midday Dead Zone | 12:00–16:25 | **No new entries** |
| NYSE Opening Range Window | 16:30–18:00 | Yes |

Pending orders are cancelled when their window ends. Max 1 trade per window.

## 3. Hard risk limits (Shield, AI cannot override)

| Rule | Limit | On the $5,000 baseline |
|---|---|---|
| Risk per trade | 0.25% | $12.50 |
| Max daily loss | 1.0% | $50, then no new entries until the next UTC day |
| Max total drawdown (kill switch) | 5.0% | $250, then stop everything, keep the stops, wait for the owner |
| Open trades | 1 | |
| Trades per window | 1 | |
| Take-profit | exactly 2.0R | resting on the exchange from the moment it opens |
| Stop loss | required | resting on the exchange from the moment it opens |
| Stacking / averaging down / moving or removing a stop | never | |

## 4. News guardrails

- Block entries 30 minutes before and 30 minutes after every red-folder release (NFP 15:30 SAST, CPI, FOMC, and the rest of the high-impact list).
- Never fade a vertical news spike.
- Dates and times come from the official calendars (BLS, Federal Reserve, central banks) only. Scout writes them to `calendar.md` and `calendar.json`.

## 5. Setup score (0–10, "A+ only")

| Component | Points |
|---|---|
| Liquidity pool significance (PDH/PDL 2, session / equal highs-lows / NYSE OR 1) | 0–2 |
| Displacement strength (≥1.3×ATR 1, ≥1.8×ATR 2) | 1–2 |
| Daily bias agrees | 2 |
| H4 bias agrees | 1 |
| H1 bias agrees | 1 |
| SMT divergence (EURUSD vs GBPUSD; NAS100 vs SPX500 vs US30) | 0 or 2 |

**8 or more reaches the shortlist. Below 8 stays on the watchlist.** Nothing is guaranteed: every brief shows the worst case next to the best case.

## 6. Golden rules

- No reason, no test.
- No passing all 7 gates, no setup.
- No score of 8+, no trade.
- No stop on the exchange, no position.
- No "go live" from the owner, no real money.

## 7. Never

- Invent prices, fills, backtest numbers or profits. Real data with a source, or blank. Label every estimate.
- Trade, deposit, withdraw, change a limit or raise leverage without the owner's written yes.
- Put API keys in code, chat, logs or screenshots. Keys are trade-only, withdrawals off, IP-locked, rotated every 90 days.
- Manage other people's money.
- Chase a result: one change at a time, no verdict under 30 trades.

## 8. Files

See `docs/FUND.md` for the folder map and the daily rhythm.
