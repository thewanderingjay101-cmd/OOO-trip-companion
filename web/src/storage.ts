// Device storage (task 71). The key names are the ones phones already hold, so saved trips, sign-in and Night mode
// carry over: never rename them. On the beta page the build defines window.__jfls, which keeps every key under a
// "jfbeta:" prefix (app/build_appscript.py BETA_SHIM), so trying beta never changes the live app on the same phone.

/** The storage keys the shell reads or writes. Trip keys are per trip: trip-<key>-pin and trip-<key>-<setting>. */
export const KEYS = {
  session: 'jf-session',
  theme: 'jf-theme',
  lastTrip: 'ooo-last',
  tripPin: (tripKey: string) => `trip-${tripKey}-pin`
} as const;

export interface Store {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

declare global {
  interface Window { __jfls?: Store }
}

function backing(): Store | null {
  if (window.__jfls) return window.__jfls;
  try { return window.localStorage; } catch { return null; }
}

/** Reads a key; null when it isn't set or storage is blocked (private mode, full). */
export function read(key: string): string | null {
  try { return backing()?.getItem(key) ?? null; } catch { return null; }
}

/** Writes a key, or removes it when value is null. Never throws: a full or blocked storage just doesn't save. */
export function write(key: string, value: string | null): void {
  try {
    const s = backing();
    if (!s) return;
    if (value === null) s.removeItem(key); else s.setItem(key, value);
  } catch { /* storage full or blocked */ }
}
