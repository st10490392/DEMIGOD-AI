# DEMIGOD Development

## Setup

```bash
node -v            # 22+
npm install
cp .env.example .env
npm run dev:server # API :8787, SQLite ./data/demigod.db, migrations auto-run
npm run dev        # Vite :5173, proxies /api → :8787
```

Seed an admin and licence with the CLI (see README). For email flows locally, set `EMAIL_PROVIDER=log`: emails (with their links) are printed to the server console. The service worker is only registered in production builds (`npm run build && npm start`).

## Tests

```bash
npm test                                   # all suites, in-memory SQLite
TEST_DATABASE_URL=postgres://postgres@localhost:5432/demigod_test npm test   # same suites on PostgreSQL
```

Redis rate-limit test: `TEST_REDIS_URL=redis://localhost:6379/15 npm test` (flushes that Redis database).

The PostgreSQL run drops and recreates the `public` schema of that database — use a throwaway database. Files run serially when `TEST_DATABASE_URL` is set.

Test harness (`tests/helpers.ts`) builds the real Express app with injected fakes:
- `FixtureMarketDataProvider` — deterministic candles (**test-only**, never wired into production),
- `FakeAIProvider` — scripted replies,
- `makeTestStrategy` — emits a BUY for pipeline tests (**contains no trading rules**).

Backend suites (`tests/`): `risk`, `strategy`, `ai-validation`, `auth`, `security` (lockout, TOTP/MFA, audit immutability), `account-recovery` (email verification, password reset, recovery codes, licence email ownership, email notifications), `monitor` (paper SL/TP closes, signal invalidation), `hybrid` (advisory AI review), `instruments` (position sizing), `rate-limit` (in-memory and shared Redis limits; the Redis case runs when `TEST_REDIS_URL` is set), `operations` (`.env.example` completeness, migration rollback/re-apply, the operator CLI incl. the Founder licence procedure, Web Push delivery, session expiry), `licensing`, `admin`, `scanner`, `execution`, `demi-history-notifications`, `platform`.

Frontend suite (`src/__tests__/`, jsdom + Testing Library): installation identity, API client headers and typed errors, distinct failure states, sign-in, two-factor step and unauthenticated recovery routes.

## Type checking, lint & builds

```bash
npm run typecheck   # tsc -b: tsconfig.app.json (client+shared) and tsconfig.server.json (backend+shared+tests)
npm run lint        # ESLint (typescript-eslint + react-hooks)
npm run build       # typecheck + vite build (dist/client) + esbuild server bundle (dist/server)
npm run check       # typecheck + lint + tests + build
```

CI (`.github/workflows/ci.yml`) runs typecheck, lint, tests on SQLite (with Redis) and PostgreSQL, and the build.

## Conventions

- Shared logic (types, schemas, risk engine, error codes) lives in `shared/` and is imported by both sides; the server is authoritative.
- New API errors: add the code to `shared/errors.ts` (and its HTTP status in `backend/errors.ts`, and a failure category in `failureKindFor`).
- New tables/columns: add a new migration file in `backend/db/migrations/` and register it in `MIGRATIONS` (`backend/db/database.ts`); keep types portable (text ids/timestamps, integer booleans, `double precision` prices). Update `backend/db/schema.ts`.
- Inside a Kysely transaction, pass the transaction object to any service that writes (e.g. `audit.record(…, trx)`); SQLite uses a single connection.
- Strategies: see `docs/STRATEGY_ENGINE.md`. Never register a strategy that is not signed off by the strategy owner.
- Do not log secrets; the logger redacts common secret keys but prefer not to pass them at all.

## Useful endpoints

| Area | Endpoints |
|---|---|
| Health | `GET /api/health`, `GET /api/system/public`, `GET /api/system/status` |
| Auth | `POST /api/auth/{register,login,logout,change-password}`, `POST /api/auth/mfa/{verify,setup,enable,disable,recovery-codes}`, `POST /api/auth/password/{forgot,reset}`, `POST /api/auth/email/{verify,resend}`, `GET /api/auth/me` |
| Licence | `GET /api/licence/status`, `POST /api/licence/activate`, `POST /api/licence/activations/:id/deactivate` |
| Analysis | `GET /api/market/symbols`, `GET /api/market/candles`, `POST /api/scanner/scan`, `POST /api/scanner/chart`, `GET /api/scans[/:id]`, `POST /api/risk/assess` |
| Signals | `GET /api/signals[/:id]`, `GET /api/signals/stats`, `POST /api/signals/manual`, `POST /api/signals/:id/{approve,reject,cancel,outcome}`, `GET/POST /api/signals/:id/reviews` |
| Execution | `POST /api/execution`, `GET /api/positions`, `GET /api/execution/requests` |
| DEMI | `GET/DELETE /api/demi/conversations[/:id]`, `POST /api/demi/messages` |
| User | `GET/PUT /api/settings`, `GET /api/notifications`, `POST /api/notifications/read`, `POST /api/push/{subscribe,unsubscribe}` |
| Bridge | `GET/POST /api/bridge/tokens`, `POST /api/bridge/tokens/:id/revoke`, `POST /api/bridge/heartbeat` (bearer `dgb_…`) |
| Admin | `/api/admin/{overview,users,licences,activations,flags,execution/kill-switch,strategies,scanner/run,audit}` |
