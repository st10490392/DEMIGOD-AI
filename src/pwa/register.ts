// Registers the service worker and surfaces "update available" to the UI.
type Listener = (reg: ServiceWorkerRegistration) => void;
let onUpdate: Listener | null = null;
let waiting: ServiceWorkerRegistration | null = null;
/** Set only when the user chose "Update now"; the page never reloads on its own otherwise. */
let updateRequested = false;

export function onUpdateAvailable(fn: Listener) {
  onUpdate = fn;
  if (waiting) fn(waiting);
}

export function registerServiceWorker() {
  if (!('serviceWorker' in navigator) || !import.meta.env.PROD) return;
  window.addEventListener('load', async () => {
    try {
      const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
      const notify = () => {
        waiting = reg;
        onUpdate?.(reg);
      };
      if (reg.waiting && navigator.serviceWorker.controller) notify();
      reg.addEventListener('updatefound', () => {
        const sw = reg.installing;
        sw?.addEventListener('statechange', () => {
          if (sw.state === 'installed' && navigator.serviceWorker.controller) notify();
        });
      });
      // Check for a new version periodically and when the app regains focus.
      setInterval(() => void reg.update(), 60 * 60 * 1000);
      document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && void reg.update());
      // On a first visit the new worker claims the page (controllerchange) — that must NOT reload,
      // or users lose whatever they were typing. Reload only after an explicit "Update now".
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (!updateRequested) return;
        updateRequested = false;
        window.location.reload();
      });
    } catch {
      /* SW is progressive enhancement; the app works without it. */
    }
  });
}

export function applyUpdate(reg: ServiceWorkerRegistration) {
  updateRequested = true;
  reg.waiting?.postMessage({ type: 'SKIP_WAITING' });
}
