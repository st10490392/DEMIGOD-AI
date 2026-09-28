# DEMIGOD Security

Security review performed during the production build. Findings from the original prototype are in `docs/CODEBASE_AUDIT.md` §6; all of them are addressed below.

## Controls implemented

### Authentication & sessions
- Passwords hashed with **scrypt** (N=2¹⁵, r=8, p=1, 16-byte salt, parameters stored with the hash); NFKC-normalised; min length 10 (12 for staff via CLI).
- Login timing equalised for unknown accounts (dummy hash); generic `INVALID_CREDENTIALS` error; failures audited.
- Sessions are random 256-bit tokens stored **hashed (SHA-256)** server-side with expiry, revocation and last-seen tracking.
- Browser clients use an **HttpOnly, SameSite=Strict, Secure (prod)** cookie scoped to `/api`; the token is never exposed to JavaScript. Native wrappers can request a bearer token explicitly.
- Logout revokes the session; password change revokes all other sessions; disabling a user revokes all sessions.
- **Per-account lockout**: after `LOGIN_MAX_FAILURES` (default 5) failed password or MFA attempts the account is locked for `LOGIN_LOCKOUT_MINUTES` (default 15); audited as `auth.account_locked`; operators can clear it with `npm run cli -- unlock --email …`.
- **Email verification & password reset**: single-use 256-bit tokens delivered by email, stored as SHA-256 hashes, newest-token-only, 24 h (verify) / 30 min (reset) expiry. Reset requests return the same response whether or not the account exists; a reset revokes all sessions and clears lockout. Without an email provider the API reports `EMAIL_NOT_CONFIGURED` (never a silent no-op).
- **Licence binding proves email ownership**: a licence reserved for an email only binds to an account whose email is verified (whenever email is configured, or always with `REQUIRE_EMAIL_VERIFICATION=true`). Issuing by email auto-binds only to already-verified accounts (admin API and CLI). Operators can verify an email manually after an out-of-band identity check (`cli verify-email`, admin **Verify email**, audited).
- **MFA recovery codes**: 10 one-time codes issued at enrolment (shown once, stored as keyed HMACs), usable in place of a TOTP code; regenerating requires a TOTP code and invalidates the old set.
- **TOTP two-factor authentication** (RFC 6238, verified against the RFC test vectors) for any account; **required for staff** to use admin APIs when `REQUIRE_STAFF_MFA` is on (default on in production). Password login returns only a signed 5-minute challenge — no session exists until the code is verified. Codes are single-use (last accepted time step stored). Secrets are encrypted at rest with AES-256-GCM (key derived via HKDF from `SESSION_SECRET`). Recovery: `npm run cli -- reset-mfa --email …` (revokes all sessions, audited).

### Authorisation
- Server-side role → permission map (`backend/auth/permissions.ts`). The client's role display is cosmetic.
- Admin router requires a staff role, then per-route permissions. `FOUNDER`/`LIFETIME` issuance, staff-role assignment, feature flags, kill switch and strategy selection are `CODEPHANTOM_ADMIN`-only. Users cannot change their own role.
- Every user-owned resource query is scoped by `user_id` (signals, scans, positions, conversations, notifications, bridge tokens, activations).
- Licence entitlements enforced per request (`requireEntitlement`).

### CSRF / CORS
- State-changing cookie requests must carry `X-DEMIGOD-Client` (custom header ⇒ cross-origin forgery needs a CORS preflight, which is denied). SameSite=Strict as a second layer.
- CORS: same-origin by default; explicit allow-list via `CORS_ORIGINS`.

### Input validation & abuse limits
- Every body/query validated with strict zod schemas (unknown fields rejected — e.g. `role` on registration).
- JSON body limit 100 KB (7 MB only on the chart-upload route); images validated by declared MIME type **and** magic bytes, ≤ 5 MB; images are hashed, not stored.
- Rate limits (per instance, or shared across instances via Redis when `REDIS_URL` is set): 300 req/min/IP globally; auth 20/15 min/IP; licence activation 10/15 min/user; scans 30/min/user; AI 10–15/min/user; execution 30/min/user; bridge heartbeat 12/min/IP.
- Prototype-pollution guard in settings merge.

### HTTP hardening
- Helmet: strict CSP (`default-src 'self'`, no inline scripts, `frame-ancestors 'none'`, `object-src 'none'`), HSTS in production, nosniff, COOP/CORP, no `X-Powered-By`.
- `Cache-Control: no-store` on all API responses; service worker never caches `/api/*`.
- Safe error bodies (`{ error: { code, message } }`), no stack traces in production; unhandled errors logged server-side only.

### Secrets
- Secrets only in environment variables, validated at startup; production refuses to start without `SESSION_SECRET` and `LICENCE_KEY_PEPPER` (≥ 32 chars).
- No AI keys, database credentials, broker credentials, VAPID private key or licence pepper are ever sent to the client. `/api/system/status` exposes only booleans, provider names and the VAPID **public** key.
- Logger redacts keys matching password/secret/token/key/cookie/authorization; audit metadata is redacted the same way.
- Licence keys stored as HMAC-SHA256 digests; installation IDs stored as HMAC digests; bridge tokens and session tokens stored as SHA-256.
- Secret scan of the repository: no credentials found. `.env` is git-ignored; `.env.example` has no values.

### Database
- Parameterised queries throughout (Kysely); CHECK constraints on enumerations; unique constraints for de-duplication, idempotency and one-position-per-signal; foreign keys with cascades.

### Execution safety
- See `docs/EXECUTION_ARCHITECTURE.md`: idempotency, duplicate prevention, risk/position limits, stale-signal and stale-request rejection, environment-ceiling feature flags, global kill switch, live adapter that refuses by construction, full audit trail.

### Audit logging
Recorded events include: `auth.register/login/login_failed/logout/password_changed`, `licence.issued/issued_founder/activation_rejected/device_activated/device_deactivated/revoked/suspended/reinstated/activations_reset/updated`, `admin.user_role_changed/user_status_changed/staff_created/scanner_run`, `flag.changed/dangerous_changed`, `execution.kill_switch_engaged/released`, `execution.requested/accepted/rejected`, `strategy.version_changed`, `signal.*`, `bridge.token_created/revoked`, `settings.updated`.

### Dependencies
`npm audit`: 0 known vulnerabilities at the time of this build.

## Remaining concerns / recommendations

| # | Item | Recommendation |
|---|---|---|
| R1 | ~~Rate limiting is per instance~~ — **resolved**: set `REDIS_URL` for shared counters. During a Redis outage limits fail open (logged) and `/api/health` returns 503 with `redis: false`. | Monitor Redis; alert on the health check. |
| R2 | ~~No per-account lockout~~ — **resolved** (lockout after repeated failures). Locked accounts return `ACCOUNT_LOCKED`, which reveals that the email exists. | Add bot protection at the edge (e.g. Cloudflare Turnstile) for public launch. |
| R3 | ~~No email verification or password reset~~ — **implemented**; needs an SMTP provider configured by the owner. Until then, reset is unavailable (support-assisted) and email-reserved licences can be claimed by whoever registers that email first — **issue licences to existing, identity-checked accounts** or configure email before issuing by email. | Configure `EMAIL_PROVIDER=smtp`; consider `REQUIRE_EMAIL_VERIFICATION=true`. |
| R4 | ~~No MFA for staff~~ — **resolved** (TOTP, enforced for staff in production). Recovery codes implemented; operator CLI reset remains the last resort. Rotating `SESSION_SECRET` invalidates enrolled MFA secrets. | Consider a dedicated `MFA_ENCRYPTION_KEY`. |
| R5 | `TRUST_PROXY` must be set correctly behind a proxy, otherwise rate limits and audit IPs see the proxy address. | Configure per `docs/DEPLOYMENT.md`. |
| R6 | CSP is `style-src 'self'` (no inline styles). | Keep it that way: any UI library that injects inline styles would need a nonce/hash strategy. |
| R7 | DEMI includes user-authored text (manual setup notes) in its context. | Impact is limited to the user's own session; keep DEMI without tools/actions. |
| R8 | ~~Concurrent activations on PostgreSQL could exceed the device limit~~ — **resolved** (`SELECT … FOR UPDATE` on the licence row). | — |
| R9 | MQL EAs are uncompiled reference code. | Compile/test on demo; implement signing per the live-bridge design before any command channel. |
| R10 | ~~Audit log append-only by convention~~ — **resolved**: triggers reject UPDATE/DELETE on `audit_events` (PostgreSQL and SQLite). A database superuser can still drop the trigger. | Also revoke UPDATE/DELETE from the app role and ship logs to external storage. |
