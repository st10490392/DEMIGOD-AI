# DEMIGOD AI — Codebase Audit (baseline)

Audit of the supplied `DEMIGOD-AI-VSCode-Source.zip` package, performed before
any production changes. The baseline source is preserved verbatim in the first
commit of this repository (`Import original DEMIGOD AI prototype source
(baseline)`), so every later change is reviewable as a diff against it.

The supplied README itself states the package is "reconstructed from the
DEMIGOD AI project specification" and "not a byte-for-byte export" of the
hosted AppDeploy snapshot. This audit therefore covers only what was actually
supplied.

## 1. Inventory

| File | Size | Purpose |
|---|---|---|
| `package.json` | 0.6 KB | Vite + React 19 + Express 5 scripts/deps |
| `tsconfig.json` | 0.3 KB | Strict TS, `include: ["src"]` only (backend not type-checked) |
| `vite.config.ts` | 0.1 KB | React plugin, port 5173, **no `/api` proxy** |
| `index.html` | 0.3 KB | Root document, theme colour `#0B0F17` |
| `src/main.tsx` | 0.2 KB | React root |
| `src/App.tsx` | 6.8 KB | Entire UI in one minified file (10 "pages" via `useState`) |
| `src/index.css` | 4.2 KB | Entire stylesheet (dark theme, cyan accent) |
| `backend/index.ts` | 1.0 KB | Express server with 6 hard-coded endpoints |
| `public/DEMIGOD_Bridge_MT4.mq4` | 0.3 KB | MT4 EA stub |
| `public/DEMIGOD_Bridge_MT5.mq5` | 0.3 KB | MT5 EA stub |
| `tests/tests.txt` | 0.4 KB | Manual checklist (no automated tests) |
| `README.md` | 0.6 KB | Setup notes |

Total ≈ 15 KB of source.

## 2. Build baseline

```
$ npm install     # ok
$ npm run build   # FAILS
src/App.tsx(1,134): error TS2305: Module '"lucide-react"' has no exported member 'Risk'.
src/App.tsx(8,316): error TS2741: Property 'a' is missing in type '{ size: number; }' but required in type '{ a: A; }'.
```

The supplied prototype **does not compile**: it imports a non-existent `Risk`
icon and then declares a component also named `Risk`, which is rendered as a
nav icon without its required prop.

## 3. Functional classification

| Area | Status | Notes |
|---|---|---|
| Frontend architecture | PARTIAL | Single-file React app, state-based page switching, no router, no deep links, no code splitting. Visual identity is good and is preserved. |
| Visual identity / branding | WORKING | Dark `#0b0f17` base, cyan `#17d9ff` accent, "DEMIGOD — AI TRADING TERMINAL" wordmark with lightning-bolt mark, sidebar navigation, hero with orb. Kept. |
| Responsive layout | PARTIAL | Sidebar collapses into a drawer below 900px; no bottom navigation, small tap targets, no focus styles, no ARIA labels. |
| Build tooling | BROKEN | TypeScript errors above; backend excluded from type-checking; no production server build. |
| Backend architecture | MOCK | Single Express file, every endpoint returns a constant. `cors()` wide open, 12 MB JSON limit, no validation, no error handling. |
| APIs | MOCK | `/api/_healthcheck` (real), `/api/analyze-chart` (constant NO TRADE), `/api/demi-chat` (constant string), `/api/account-access` (constant FREE plan), `/api/news-intelligence` (empty list), `/api/bridge/status` (constant OFFLINE). |
| Frontend ↔ backend wiring | BROKEN | UI calls `/api/analyze-chart` but Vite has no proxy and the API listens on 8787, so requests 404 in dev. `scan()` has no `catch`, so a failure leaves stale state silently. |
| Chart scanner (AI) | MOCK | Image upload + preview work client-side. "Analysis" is a hard-coded NO TRADE from the server. Honest (does not invent prices) but not functional. |
| Deterministic scanner / strategy engine | NOT IMPLEMENTED | No market data, no strategy abstraction. |
| Market data | NOT IMPLEMENTED | — |
| DEMI assistant | MOCK | UI builds a canned sentence locally from the question text; the server `/api/demi-chat` is never called and is itself canned. |
| AI provider integration | NOT IMPLEMENTED | No provider, no keys, no prompts. |
| Risk engine | PARTIAL | Only `balance × risk% ÷ 100`, hard-coded currency "R". No stop distance, position sizing, geometry validation. |
| MetaTrader bridge | MOCK | Both EAs only `Print()` on init; `OnTick` is empty; no network calls; `BridgeToken` unused. Default `ApiBase` points at an old AppDeploy host. They do not bridge anything. |
| Authentication | NOT IMPLEMENTED | — |
| Roles / permissions | NOT IMPLEMENTED | — |
| Licensing / subscriptions | MOCK | `/api/account-access` returns a constant; nothing enforces it. Copying the app gives full access. |
| Persistence / database | NOT IMPLEMENTED | — |
| History | NOT IMPLEMENTED | Placeholder text only. |
| Notifications | NOT IMPLEMENTED | Placeholder text only. |
| Settings | NOT IMPLEMENTED | Placeholder text only. |
| News AI | NOT IMPLEMENTED | Placeholder text + empty endpoint. |
| About | PARTIAL | Static text with a hard-coded personal name. No licensor attribution. |
| PWA / installability | NOT IMPLEMENTED | No manifest, icons or service worker. |
| Tests | NOT IMPLEMENTED | Manual checklist only. |
| Deployment configuration | NOT IMPLEMENTED | No Dockerfile, env handling, or production static serving. |

## 4. Mocks, placeholders and hard-coded responses

* `backend/index.ts` — every route except the health check is a constant.
* `App.tsx › Demi` — canned answer templated from the user's own question.
* `App.tsx › Simple` pages — History, Notifications, Settings, News AI, MetaTrader are text-only placeholders.
* `/api/account-access` — constant `FREE / ACTIVE / canScan: true`.
* "● SYSTEM ONLINE" badge — static; not connected to any health signal.
* "AI READY" orb — static.

## 5. Dead / broken code

* `Risk` imported from `lucide-react` (does not exist) and shadowed by the `Risk` component.
* `/api/demi-chat`, `/api/account-access`, `/api/news-intelligence`, `/api/bridge/status` are never called by the UI.
* `tests/tests.txt` is not executable.

## 6. Security findings

| # | Finding | Severity |
|---|---|---|
| S1 | `cors()` with no origin allow-list | Medium |
| S2 | No authentication or authorisation on any endpoint | High (for a trading product) |
| S3 | No input validation; 12 MB JSON body accepted from anyone | Medium (DoS surface) |
| S4 | No rate limiting | Medium |
| S5 | No security headers (CSP, HSTS, frame-ancestors, etc.) | Low–Medium |
| S6 | Licence/plan "enforcement" exists only as a constant response | High (business) |
| S7 | Personal name hard-coded into the client bundle (sidebar + About) | Low (privacy) |
| S8 | MT EAs default to a third-party hosting URL; `BridgeToken` defined but unused (no transport auth) | Low (nothing is sent today) |
| S9 | No exposed secrets / API keys were found in the supplied source | — (good) |

## 7. What is worth keeping

* The visual language: palette, typography scale, sidebar, hero, stat tiles,
  scanner split layout, BUY/SELL/NO TRADE colour coding (`#26e0a1`,
  `#ff6685`, `#ffbf55`).
* The honesty principle already in the prototype: the fallback scanner "does
  not fabricate chart data". This is kept and made systematic (explicit
  failure states instead of silent NO TRADE).
* The page set (Dashboard, Chart Scanner, News AI, DEMI AI, Risk Engine,
  History, MetaTrader, Notifications, Settings, About).
* React 19 + Vite + Express 5 + TypeScript stack — viable, retained.

## 8. Resulting plan (implemented in this branch)

1. Fix the build; split the UI into routed pages; keep the design system.
2. Add a real backend: config, database + migrations, auth, roles, licensing,
   audit log, feature flags, safe error handling, security middleware.
3. Add the analysis pipeline: market-data abstraction → scanner → versioned
   strategy engine (placeholder only) → validation → risk engine → signals →
   history + notifications.
4. Add the AI layer: provider abstraction, validated chart analysis, DEMI
   assistant with persisted conversations and grounded context.
5. Add paper execution with idempotency, limits and a server-side kill switch;
   keep live and auto execution hard-disabled.
6. PWA, admin console, tests, documentation, deployment files.

See the final state of each area in the other documents under `docs/`.

## 9. State after the production build (this branch)

| Area | Before | After |
|---|---|---|
| Build | BROKEN | WORKING (`npm run build`, typecheck clean) |
| Frontend | PARTIAL | WORKING — routed PWA, responsive/mobile, same visual identity |
| Backend / APIs | MOCK | WORKING — validated, authenticated, rate-limited |
| Persistence | NOT IMPLEMENTED | WORKING — SQLite/PostgreSQL + migrations |
| Authentication / roles | NOT IMPLEMENTED | WORKING |
| Licensing | MOCK | WORKING — server-side, device activation, founder licence |
| Admin | NOT IMPLEMENTED | WORKING — console + API |
| Market data | NOT IMPLEMENTED | WORKING abstraction; Twelve Data adapter needs owner key |
| Deterministic scanner | NOT IMPLEMENTED | WORKING pipeline with PLACEHOLDER strategy (no rules) |
| AI chart scanner | MOCK | WORKING with validation; needs AI key |
| DEMI | MOCK | WORKING architecture; needs AI key; no canned answers |
| Risk engine | PARTIAL | WORKING |
| History / notifications / settings | NOT IMPLEMENTED | WORKING (push needs VAPID keys) |
| Paper execution | NOT IMPLEMENTED | WORKING with safety controls |
| Live / AUTO execution | NOT IMPLEMENTED | HARD-DISABLED by design |
| MetaTrader | MOCK | Heartbeat-only reference EAs (uncompiled here); no trading |
| News AI | NOT IMPLEMENTED | NOT IMPLEMENTED — reports NOT CONFIGURED honestly |
| Tests | NOT IMPLEMENTED | 135 automated tests (SQLite + PostgreSQL, Redis) |
