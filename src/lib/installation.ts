// Privacy-conscious installation identifier: a random UUID generated on first launch
// and stored only on this device. It is not derived from hardware, IMEI or IP address.
// The server stores only a keyed hash of it.
const KEY = 'demigod.installationId';

export function getInstallationId(): string {
  try {
    let id = localStorage.getItem(KEY);
    if (!id || !/^[0-9a-f-]{36}$/i.test(id)) {
      id = crypto.randomUUID();
      localStorage.setItem(KEY, id);
    }
    return id;
  } catch {
    // Storage blocked (private mode): fall back to a per-session id; activation will not persist.
    const w = window as unknown as { __dgInstallation?: string };
    w.__dgInstallation ??= crypto.randomUUID();
    return w.__dgInstallation;
  }
}
