# DEMIGOD Execution Architecture

**Current state: paper/demo execution works. Live (real-money) and AUTO execution are hard-disabled.**

## Modes

| Mode | Status | Behaviour |
|---|---|---|
| ANALYSIS | Active (default) | Signals + notifications; user trades manually. |
| CONFIRM-TO-TRADE | Active, PAPER only | User presses **APPROVE & OPEN PAPER TRADE** → authenticated request → ExecutionService → PaperExecutionAdapter. |
| AUTO | Hard-disabled | Code path exists (`ExecutionService.autoExecute`), gated by `AUTO_MODE_ENABLED` at execution time, PAPER venue only. Users cannot select AUTO while the flag is off. |

## Flow

```
DEMIGOD client ── POST /api/execution { idempotencyKey, command, venue, signalId|positionId, … , requestedAt }
      │  session auth · CSRF header · licence entitlement paper_execution · rate limit
      ▼
ExecutionService
  1. idempotency (unique user+key; replay returns stored result; different payload ⇒ CONFLICT)
  2. global kill switch (env EXECUTION_HALTED OR admin console)      ⇒ EXECUTION_HALTED
  3. venue gate: LIVE requires LIVE_EXECUTION_ENABLED (env AND db)   ⇒ LIVE_EXECUTION_DISABLED
                 PAPER requires PAPER_EXECUTION_ENABLED
                 AUTO trigger requires AUTO_MODE_ENABLED              ⇒ AUTO_MODE_DISABLED
  4. request freshness (±5 min of server time)                       ⇒ EXECUTION_REJECTED
  5. ownership + signal state (PENDING_REVIEW/APPROVED, not NO_TRADE) ⇒ NOT_FOUND / SIGNAL_NOT_EXECUTABLE
  6. staleness: signal expiry + MAX_SIGNAL_AGE_MINUTES               ⇒ SIGNAL_EXPIRED
  7. LIVE venue: only STRATEGY/HYBRID signals are ever eligible
  8. duplicate order (existing position for signal; DB unique index) ⇒ DUPLICATE_ORDER
  9. MAX_OPEN_POSITIONS                                              ⇒ POSITION_LIMIT_REACHED
 10. requested risk ≤ MAX_RISK_PER_TRADE_PERCENT                      ⇒ RISK_LIMIT_EXCEEDED
 11. SL/TP geometry; fill not already beyond the stop
      ▼
ExecutionAdapter (venue)
  PAPER → PaperExecutionAdapter   (fill at live quote if market data configured, else at signal entry
                                   labelled SIGNAL_ENTRY_SIMULATED)
  LIVE  → Mt5BridgeAdapter        (every method throws LIVE_EXECUTION_DISABLED)
      ▼
positions + execution_requests + signal lifecycle (APPROVED → ACTIVE → COMPLETED) + audit + notification
```

Every request is persisted in `execution_requests` (ACCEPTED / REJECTED / FAILED with code and reason) and audited (`execution.requested`, `execution.accepted`, `execution.rejected`).

## Commands

| Command | Paper behaviour |
|---|---|
| `OPEN_TRADE` | MARKET orders only; creates a position for the signal |
| `CLOSE_TRADE` | Exit at a user-entered price or live quote; computes realised R (against the **initial** stop); records the signal outcome as `PAPER_POSITION` |

**Market monitor** (`backend/monitor/service.ts`, runs in the scheduler tick): with market data configured, open paper positions are closed at the stop loss or take profit when a closed candle after the fill reaches it (stop assumed first if one candle touches both — candles do not reveal intrabar order); open signals whose stop is traded through before execution are marked `INVALIDATED`. Without market data it does nothing — outcomes are never inferred.
| `MODIFY_STOP` / `MODIFY_TARGET` | Validated against fill price and side; available in the UI (**Paper Trading → Edit SL/TP**). Realised R stays measured against the initial stop |
| `CANCEL_PENDING` | Rejected — paper mode has no pending orders |

Request fields: user (from session), `signalId`, symbol/side (from the signal — never trusted from the client), `orderType`, `stopLoss`/`takeProfit` overrides, `requestedRiskPercent`, `requestedAt`, `idempotencyKey`.

## Kill switch & flags

- Effective flag = **environment ceiling AND database value**. `LIVE_EXECUTION_ENABLED` and `AUTO_MODE_ENABLED` default to `false` in both layers; the admin console cannot enable a flag whose environment ceiling is off (`403`).
- Kill switch = `EXECUTION_HALTED` (env) **OR** admin toggle. An environment halt cannot be released from the console.
- Even with both live-flag layers on, `Mt5BridgeAdapter` refuses. Enabling real money requires replacing that class with a reviewed implementation — a deliberate code change, not configuration.

## MetaTrader bridge — current reality

The original EAs only printed a message. The replacements (`public/DEMIGOD_Bridge_MT5.mq5`, `.mq4`) are **heartbeat-only**:
- authenticate with a per-terminal bearer token (`dgb_…`, created in the app, stored as SHA-256, revocable);
- `POST /api/bridge/heartbeat` every 60 s with platform, build, account server, account mode (DEMO/REAL), EA version — no account number, no password;
- the response always contains `"commands": []` while live execution is disabled.
They were not compiled in CI (no MetaEditor available); compile and test on a demo account.

## Future live bridge (design for approval)

```
DEMIGOD API ──(command queue: execution_commands, signed)──►  VPS: MT5 terminal + DEMIGOD EA
     ▲                                                              │
     └──────── fills / rejects / positions (authenticated) ◄────────┘
```

Requirements before any real-money activation:
1. **Authentication**: per-terminal token (exists) + HMAC request signing with timestamp and nonce; mutual TLS if the VPS supports it; IP allow-list optional (never the sole control).
2. **Pull model**: the EA polls `GET /api/bridge/commands` (long-poll) — no inbound ports on the VPS.
3. **Command integrity**: each command carries id, idempotency key, expiry, and an HMAC; the EA rejects expired/duplicate/unsigned commands; the server rejects fills for unknown commands.
4. **Account binding**: the bridge token is bound to one broker account (server + login hash) and one DEMIGOD user; mismatches halt.
5. **Broker-side limits** duplicated in the EA (max lots, max positions, symbol whitelist) as a second line of defence.
6. **Reconciliation**: periodic position snapshots; divergence halts execution and alerts CodePhantom.
7. **Kill switch propagation**: heartbeat response carries `executionHalted`; the EA stops and optionally flattens on halt.
8. **Credentials**: broker passwords stay in the terminal on the VPS; never sent to or stored by DEMIGOD.
9. **Sign-off**: code review, demo-account soak test, written owner approval, then `LIVE_EXECUTION_ENABLED=true` in the environment **and** in the console.
