# DEMIGOD AI

**AI chart scanner & trading-assistant platform.**
Produced & Licensed by **CodePhantom Technologies**.

DEMIGOD analyses markets and produces structured setups — BUY / SELL / NO TRADE with entry, stop loss, targets, risk and reasons — for the user to review. Execution is optional, explicit and (today) paper-only.

```
Market data → Scanner → Strategy Engine (versioned) → Validation → Risk Engine
           → Signal → History · Notifications · DEMI → User review → optional Paper execution
```

## What is in this repository

| Area | State |
|---|---|
| Web/mobile client (React 19 + Vite, installable PWA) | Working |
| Backend API (Express 5, TypeScript) | Working |
| Database (Kysely: SQLite dev / PostgreSQL prod) + migrations | Working |
| Accounts, sessions, roles (USER / ADMIN / CODEPHANTOM_ADMIN), login lockout, TOTP two-factor (required for staff in production) | Working |
| Server-side licensing, device activation, founder lifetime licence | Working |
| CodePhantom admin console & API | Working |
| Market-data abstraction (Twelve Data adapter) | Working — needs owner API key |
| Deterministic scanner + Strategy Engine contract | Working with a **placeholder** strategy (always NO TRADE) |
| DEMIGOD-SDCRT-v1.0 strategy (Supply & Demand + CRT) | **Not implemented** — awaiting owner's rules |
| DEMIGOD-LSDF-v1.0 strategy (Liquidity Sweep → Displacement → FVG) | Implemented from the owner's rules, registered, **not the default**; unvalidated on real data |
| Fund system: Shield, backtester, 7 gates, journal, agent prompts | Working, paper only — see [`docs/FUND.md`](docs/FUND.md) |
| AI chart scanner (validated structured output) | Working — needs AI provider key |
| DEMI assistant (grounded, persisted conversations) | Working — needs AI provider key |
| Risk engine | Working |
| Signals, history, outcomes | Working |
| Notifications (in-app + Web Push) | Working — push needs VAPID keys |
| Paper execution with safety controls & kill switch | Working |
| Live (real-money) / AUTO execution | **Hard-disabled** by design |
| MetaTrader bridge | Heartbeat-only reference EAs; no trading |

See [`docs/CODEBASE_AUDIT.md`](docs/CODEBASE_AUDIT.md) for the state of the original prototype.

## Quick start (development)

Requirements: Node.js 22+.

```bash
npm install
cp .env.example .env          # defaults work for local development
npm run dev:server            # API on http://localhost:8787 (SQLite at ./data/demigod.db)
npm run dev                   # client on http://localhost:5173 (proxies /api)
```

Create the first CodePhantom administrator and a licence:

```bash
DEMIGOD_ADMIN_PASSWORD='choose-a-long-password' npm run cli -- create-admin --email ops@codephantom.example --name "CodePhantom Ops"
npm run cli -- issue-licence --type STANDARD --email you@example.com
```

Register in the app with that email, open **Licence**, paste the key.

## Scripts

| Command | Purpose |
|---|---|
| `npm run dev` / `npm run dev:server` | Client / API in watch mode |
| `npm test` | Test suite (SQLite in-memory) |
| `npm run test:pg` | Test suite against PostgreSQL (`TEST_DATABASE_URL`) |
| `npm run typecheck` | TypeScript project references (client + server + tests) |
| `npm run build` | Typecheck, build client (`dist/client`) and server bundle (`dist/server`) |
| `npm start` | Run the production bundle (serves API + client) |
| `npm run cli -- <cmd>` | Operator CLI: `migrate`, `create-admin`, `issue-licence`, `list-licences`, `reset-mfa`, `unlock` |
| `npm run fund -- <cmd>` | Fund CLI: `check-data`, `backtest`, `gates`, `weekly`, `shield-check` |
| `npm run vapid:generate` | Generate Web Push keys |
| `npm run icons` | Regenerate PWA icons |

## Documentation

- [Architecture](docs/ARCHITECTURE.md)
- [Strategy Engine — where DEMIGOD-SDCRT-v1.0 plugs in](docs/STRATEGY_ENGINE.md)
- [DEMIGOD Fund — LSDF strategy, Shield, 7 gates, agent team](docs/FUND.md)
- [AI architecture (chart scanner, DEMI, hybrid)](docs/AI_ARCHITECTURE.md)
- [Licensing & founder licence](docs/LICENSING.md)
- [Execution architecture & safety](docs/EXECUTION_ARCHITECTURE.md)
- [Mobile strategy (PWA, Play Store, App Store)](docs/MOBILE_STRATEGY.md)
- [Security](docs/SECURITY.md)
- [Deployment](docs/DEPLOYMENT.md)
- [Development](docs/DEVELOPMENT.md)

## Risk disclosure

Trading on margin carries a high risk of loss. DEMIGOD provides analysis tools, not financial advice, and makes no guarantee of profit.

---

DEMIGOD AI · Produced & Licensed by CodePhantom Technologies · Product owner: Omarger Baloyi

---

## Project status update — 13 October 2026

Private delivery branch `feature/demigod-production-build` was reported at commit `949027e`, with PWA, backend, licensing and admin handoff. The final SDCRT strategy still requires the owner's rules and backtesting; placeholder NO TRADE is not a production strategy. No live trading or public commercialization is claimed.
