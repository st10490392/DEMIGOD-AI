# DEMIGOD AI — Architecture

One TypeScript codebase: a React PWA client, an Express API, and shared domain modules.

```
                       ┌──────────────────────────────┐
                       │  MARKET DATA PROVIDERS       │  Twelve Data (adapter) · future: broker/MT5 feed
                       └──────────────┬───────────────┘
                                      ▼
                       MarketDataService  (symbol map, closed-candle filter, stale detection,
                                      │    MARKET_DATA_NOT_CONFIGURED — never fabricated prices)
             ScannerScheduler ──►     ▼       ◄── POST /api/scanner/scan (user)
            (server-side, 1 instance) ScannerService
                                      ▼
                       StrategyRegistry → StrategyEngine.evaluate()   (versioned, pure)
                                      ▼
                       validateStrategyResult()  (identity, geometry, placeholder guard)
                                      ▼
                       Risk engine (shared/risk.ts)
                                      ▼
                       SignalService  (lifecycle, de-dup per candle, expiry)
                    ┌─────────────────┼──────────────────┐
                    ▼                 ▼                  ▼
                 History       NotificationService     DEMI (AI, grounded context)
                (scans/signals) (in-app + Web Push)
                                      ▼
                             Express API (/api/*)   ← auth · licence · RBAC · rate limit · CSRF
                                      ▼
                             DEMIGOD client (PWA)
                                      ▼  explicit APPROVE
                             ExecutionService → PaperExecutionAdapter   (LIVE: Mt5BridgeAdapter, refuses)
```

AI chart analysis (`/api/scanner/chart`) is a **separate path**: image → AIProvider → schema validation → geometry validation → optional `AI_CHART` signal. It never passes through, or substitutes for, the deterministic strategy.

## Repository layout

```
shared/            Domain types, error codes, zod schemas, risk engine, signal state machine (client + server)
backend/
  config.ts        Env parsing, secrets, flag ceilings
  context.ts       Composition root (wires every service; used by server, tests)
  app.ts           Express app: helmet/CSP, CORS allow-list, rate limit, parsers, auth, CSRF, routes, static client
  db/              Kysely factory, schema types, migrations
  auth/            Password hashing (scrypt), sessions, permissions, TOTP MFA, account recovery
  email/           Email sender abstraction (SMTP, dev log, not-configured)
  licensing/       Key generation/hashing, activation, entitlement checks
  flags/           Feature flags + global kill switch
  audit/           Append-only audit log
  market-data/     Provider interface, Twelve Data adapter, service
  strategy/        Contract, validation, registry, placeholder, SDCRT-v1 stub
  scanner/         Scanner service, background scheduler
  monitor/         Market monitor: paper SL/TP closes and signal invalidation from real candles
  signals/         Signal service
  ai/              Provider interface, Anthropic provider, chart analysis, hybrid signal review
  demi/            DEMI context builder + conversation service
  notifications/   Notification service, Web Push channel
  execution/       Execution service, paper + MT5 adapters
  bridge/          MetaTrader bridge tokens & heartbeat
  settings/        Per-user settings
  http/            Middleware and route modules
  cli.ts           Operator CLI
src/               React client (pages, components, PWA registration, auth state)
public/            Manifest, service worker, icons, MT4/MT5 reference EAs
tests/             Vitest + supertest suites
```

## Key design decisions

- **Composition root** (`createContext`) makes every external dependency (DB, market data, AI, strategies, clock) injectable, so the full HTTP stack is tested with fakes and no network.
- **Portable persistence**: UUID text keys, ISO-8601 text timestamps, integer booleans, JSON-as-text. The same migrations run on SQLite and PostgreSQL; the test suite runs on both.
- **Server authority**: roles, licences, flags, risk limits and execution rules are enforced in the API. The client only reflects state.
- **Explicit failure taxonomy** (`shared/errors.ts`): every failure has a code and a category; the UI renders categories distinctly and never as NO TRADE.
- **Versioning everywhere**: each signal stores `strategy_id` + `strategy_version` (or AI provider/model); every registered strategy version is recorded in `strategy_versions`.

## Data model (migrations `001`–`005`)

`users`, `sessions`, `licences`, `licence_activations`, `strategy_versions`, `scans`, `signals`, `notifications`, `push_subscriptions`, `user_settings`, `conversations`, `conversation_messages`, `positions`, `execution_requests`, `bridge_tokens`, `audit_events`, `feature_flags`, `app_config`.

Constraints worth knowing:
- `signals_dedupe_uq` — one signal per user × strategy version × symbol × timeframe × candle × direction.
- `positions_user_signal_uq` — one position per signal (duplicate-order prevention at DB level).
- `execution_requests_idempotency_uq` — idempotency key per user.
- `licence_activations_licence_installation_uq` — one activation row per licence × installation.
- CHECK constraints on enumerations (roles, statuses, directions, venues).
- `002_security_hardening` adds login-lockout and MFA columns on `users`, `mfa_verified` on `sessions`, and triggers that make `audit_events` append-only.
- `003_account_recovery` adds `users.email_verified_at`, `auth_tokens` (hashed single-use verification/reset tokens) and `mfa_recovery_codes`.
- `004_position_initial_stop` stores each position's stop at entry (realised R is measured against it).
- `005_signal_reviews` stores advisory AI reviews of signals.
