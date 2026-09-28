# DEMIGOD Deployment

Nothing has been deployed or purchased. This document lists what the owner/CodePhantom must provide and do.

## Topology (recommended)

```
Browser / PWA ──HTTPS──► Reverse proxy / platform TLS (Caddy, Nginx, Fly.io, Render, Railway …)
                              │
                              ▼
                     DEMIGOD container (API + static client, port 8787)
                              │
                              ▼
                     PostgreSQL 16 (managed)
```

A single container serves both the API and the built client (`SERVE_CLIENT=true`), so the app is same-origin (simplest CORS/cookie story). The client can also be hosted separately on a CDN; then set `CORS_ORIGINS` and keep `/api` on the same registrable domain for cookies.

## 1. Database

- Provision PostgreSQL 16 (managed service recommended; enable automated backups and point-in-time recovery).
- Create a dedicated database and role; set `DATABASE_URL=postgres://user:pass@host:5432/demigod` (use `?sslmode=require` if the provider needs it).
- Migrations run automatically at server start (`migrateToLatest`). To run them explicitly: `npm run cli:prod -- migrate`.
- SQLite (`sqlite:./data/demigod.db`) is fine for a single small VPS with a persistent volume, but PostgreSQL is recommended for production.

## 2. Build & run

```bash
docker build -t demigod-ai .
docker run --env-file .env -p 8787:8787 -v demigod-data:/app/data demigod-ai
# or: docker compose up -d   (includes PostgreSQL; set POSTGRES_PASSWORD in .env)
```

The image builds on `node:22-bookworm` (compiler toolchain for the native SQLite module) and runs on `node:22-bookworm-slim` as the unprivileged `node` user. `/app/data` is a volume owned by that user and holds the default SQLite database — mount it (as above) or data is lost when the container is replaced. With PostgreSQL (`DATABASE_URL=postgres://…`) the volume is unused.

Without Docker: `npm ci && npm run build && npm start` (Node 22+).

Health check: `GET /api/health` (checks the database, and Redis when `REDIS_URL` is set). The image also defines a Docker `HEALTHCHECK` against it.

## 3. Environment variables

All variables are documented in `.env.example`. Required for production:

| Variable | Notes |
|---|---|
| `NODE_ENV=production` | enables Secure cookies, HSTS, strict secret checks |
| `DATABASE_URL` | PostgreSQL URL |
| `SESSION_SECRET` | ≥ 32 random chars (`openssl rand -hex 32`) |
| `LICENCE_KEY_PEPPER` | ≥ 32 random chars; **back it up** — losing it invalidates all licence keys |
| `SERVE_CLIENT=true` | serve `dist/client` |
| `TRUST_PROXY` | `1` behind one proxy hop (or the platform's recommended value) |
| `PUBLIC_APP_URL` | public HTTPS origin |

Keep `LIVE_EXECUTION_ENABLED=false` and `AUTO_MODE_ENABLED=false`.

Store secrets in the platform's secret manager, never in the image or repository.

## 4. Domain & HTTPS

- Point the domain (e.g. `app.demigod.example`) at the platform/proxy; enable automatic TLS (Let's Encrypt).
- HTTPS is **mandatory**: Secure cookies, service workers, Web Push, installability and `WebRequest` from MetaTrader all require it.
- HSTS is sent automatically in production.

## 5. First-run administration

```bash
DEMIGOD_ADMIN_PASSWORD='<long random>' npm run cli:prod -- create-admin --email <ops email> --name "CodePhantom Ops"
npm run cli:prod -- issue-licence --type FOUNDER --email <owner email> --devices 5
```
(Inside Docker: `docker exec -it <container> node dist/server/cli.mjs …`.) See `docs/LICENSING.md`.

In production (`REQUIRE_STAFF_MFA` defaults to on), each staff member must sign in, open **Settings → Security**, enrol an authenticator app, and then use the admin console. The CLI works without MFA (it runs with server access). Lost authenticator: `cli reset-mfa --email …`; lockout: `cli unlock --email …`.

Set `REGISTRATION_ENABLED=false` if accounts should only be created for licensed customers.

## 6. PWA

No extra configuration: manifest, icons and service worker ship in `dist/client`. Serve `sw.js` with `Cache-Control: no-cache` (the server does this). After each deploy, installed apps show an update prompt.

## 7. Push notifications

1. `npm run vapid:generate` (locally) → set `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT=mailto:<support email>`.
2. Users enable push in **Settings** (iOS: after adding to Home Screen).
3. Keep the private key secret; rotating it invalidates existing subscriptions.

## 7b. Email (verification & password reset)

Set `EMAIL_PROVIDER=smtp`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASSWORD`, `EMAIL_FROM` (any transactional provider with SMTP: Postmark, SendGrid, Mailgun, Amazon SES, …). Configure SPF/DKIM/DMARC for the sending domain. `PUBLIC_APP_URL` must be the public HTTPS origin because it is used in emailed links. Optional: `REQUIRE_EMAIL_VERIFICATION=true` so every licence activation needs a verified email.

Without email, password reset and email verification report `EMAIL_NOT_CONFIGURED`; support can verify an email with `cli verify-email --email …` after checking identity.

## 8. AI provider

`AI_PROVIDER=anthropic`, `ANTHROPIC_API_KEY=<key>`, optionally `AI_MODEL` / `AI_EFFORT`. Usage is billed to the owner's Anthropic account; the per-user AI rate limits bound the cost exposure.

## 9. Market data

`MARKET_DATA_PROVIDER=twelvedata`, `TWELVEDATA_API_KEY=<key>`. Check the plan covers the required symbols and intervals (indices like NAS100/`NDX` may need a higher tier). Adjust mappings with `MARKET_DATA_SYMBOL_MAP`. Other providers: implement `MarketDataProvider` (`backend/market-data/types.ts`).

## 9b. Multiple instances

When running more than one app instance, set `REDIS_URL` so rate limits are shared (otherwise each instance counts separately), and enable the background scheduler on exactly one instance. `/api/health` includes Redis status when configured.

## 10. Background scanner

Enable on **exactly one** instance: `SCANNER_SCHEDULER_ENABLED=true`, `SCANNER_INTERVAL_SECONDS=300`. It scans each auto-scan user's default symbols/timeframes, creates signals and sends notifications without the client being open, and expires stale signals. Mind provider rate limits: calls ≈ users × symbols × timeframes per interval.

## 11. Future execution service

Not deployable yet. When a reviewed live bridge exists: dedicated Windows VPS near the broker, MT5 terminal + DEMIGOD EA, outbound HTTPS only, per-terminal token + request signing. See `docs/EXECUTION_ARCHITECTURE.md`.

## 12. Future providers

News AI requires a licensed news/economic-calendar API; none is integrated (the page reports NOT CONFIGURED).

## Checklist

- [ ] PostgreSQL provisioned with backups
- [ ] Secrets generated and stored in a secret manager (pepper backed up)
- [ ] Container deployed; `/api/health` green
- [ ] Domain + HTTPS
- [ ] CodePhantom admin created and two-factor authentication enrolled (Settings → Security; required for the admin console in production)
- [ ] Founder licence issued and delivered
- [ ] AI key, market-data key, VAPID keys configured (as available)
- [ ] Scheduler enabled on one instance (after market data)
- [ ] Log shipping / monitoring / uptime alerts
