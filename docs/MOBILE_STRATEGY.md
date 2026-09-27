# DEMIGOD Mobile Strategy

**Decision: one maintainable codebase — the React web app delivered as an installable PWA, with native store packaging as a thin wrapper when needed.** A Flutter/React Native rewrite is not justified: the product is data-and-forms UI, all logic lives on the server, and the PWA covers desktop, Android and iOS today.

## Current readiness

| Platform | Status |
|---|---|
| Desktop (Chrome, Edge, Safari, Firefox) | Works in browser; installable in Chrome/Edge (standalone window). |
| Android (Chrome) | Installable ("Add to Home screen"/install prompt), standalone display, maskable icon, Web Push supported. |
| iOS / iPadOS (Safari 16.4+) | "Share → Add to Home Screen" gives a standalone app with apple-touch-icon; Web Push works **only** for home-screen apps and after the user grants permission. |

Implemented:
- `public/manifest.webmanifest` — name, icons (192, 512, maskable 512), standalone, theme colours, shortcuts (Scanner, Signals).
- `public/icons/*` generated from the DEMIGOD mark (`npm run icons`); `apple-touch-icon.png`; `favicon.svg`.
- `public/sw.js` — caches only the static shell (HTML, hashed assets, icons). **`/api/*` is never cached** — no signals, prices, licences or account data are stored by the service worker. Navigation is network-first with an offline shell fallback.
- Update handling: each build stamps a new `BUILD_ID` into `sw.js`; the app shows "A new version of DEMIGOD is available — Update now" and reloads on activation.
- Push: `push` + `notificationclick` handlers; subscription UI in Settings; server-side VAPID sending.
- Responsive UI: mobile bottom navigation, slide-in drawer, 44px touch targets, 16px inputs (no iOS zoom), safe-area insets, `viewport-fit=cover`, reduced-motion support.

Security notes: the session is an HttpOnly, SameSite=Strict cookie scoped to `/api`; nothing sensitive is kept in `localStorage` except the random installation ID.

## Store packaging options (future, requires owner accounts)

### Google Play — Trusted Web Activity (recommended first)
- Wrap the production HTTPS URL with Bubblewrap (`@bubblewrap/cli`) or PWABuilder.
- Needs: Google Play developer account, app signing key (Play App Signing), `/.well-known/assetlinks.json` served by the DEMIGOD domain containing the signing-key SHA-256.
- Same codebase, auto-updates with each web deploy.

### Apple App Store — Capacitor wrapper
- Apple rejects thin website wrappers without native value, so use Capacitor (`@capacitor/core`, `@capacitor/ios`) embedding the built client, with native push (APNs via `@capacitor/push-notifications`) and biometric unlock as native features.
- Needs: Apple Developer Program account, signing certificates/provisioning profiles, APNs key, App Store Connect listing, privacy nutrition labels (account email, device installation ID, usage data).
- API calls go to the production domain; set `CORS_ORIGINS` to include `capacitor://localhost` and use `tokenMode: 'bearer'` login (already supported) since cookies are unreliable in WKWebView across origins. Store the bearer token in the iOS Keychain (Capacitor secure-storage plugin), not localStorage.

### Financial-app review considerations
- Present DEMIGOD as analysis/education; keep the risk disclosure visible (About, login).
- Real-money execution in-app would trigger stricter review and possibly licensing obligations in some jurisdictions — out of scope until approved.

## Steps remaining for store release (owner/CodePhantom)
1. Production HTTPS domain live (`docs/DEPLOYMENT.md`).
2. Play: create developer account → Bubblewrap init with the manifest URL → publish `assetlinks.json` → upload AAB.
3. iOS: add Capacitor project (`npx cap add ios`), configure APNs and bearer-token storage, build in Xcode, submit.
4. Store listings, screenshots, privacy policy URL, support URL.
