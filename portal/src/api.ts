// Calls to the backend. The portal is served at /beta/ops/ and uses the beta's sign-in (the app at /beta/ keeps it
// in localStorage) and the test backend through the Worker at /beta/api (same origin; calls not moved to D1 yet are
// passed to TEST Apps Script). Every call is checked on the server: staffMe, the ops* calls and getSpend all refuse
// anyone who isn't staff, whatever this page does.
export const API = '/beta/api';
export const SESSION_KEY = 'jfbeta:jf-session';
export const APP_HOME = '/beta/';

export class ApiError extends Error {
  code: string;
  ref?: string;
  constructor(code: string, ref?: string) {
    super(code);
    this.code = code;
    this.ref = ref;
  }
}

export function sessionToken(): string {
  try {
    const t = localStorage.getItem(SESSION_KEY) || '';
    return /^[a-f0-9]{64}$/.test(t) ? t : '';
  } catch {
    return '';
  }
}

type Transport = (fn: string, args: unknown[]) => Promise<string>;

async function viaFetch(fn: string, args: unknown[]): Promise<string> {
  const res = await fetch(API, {
    method: 'POST', redirect: 'follow', credentials: 'omit',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({ fn, args })
  });
  if (!res.ok) throw new ApiError('http' + res.status);
  const j = (await res.json()) as { ok: true; result: string } | { ok: false; error: string; ref?: string };
  if (!j.ok) throw new ApiError(j.error || 'error', j.ref);
  return j.result;
}

let transport: Transport = viaFetch;

/** Local development only (npm run dev with ?sample): answer from made-up rows instead of the backend. */
export function useTransport(t: Transport) {
  transport = t;
}

/** Calls fn with the session token as its first argument and parses the JSON it returns. */
export async function call<T>(fn: string, ...args: unknown[]): Promise<T> {
  const token = sessionToken();
  if (!token) throw new ApiError('signin');
  return JSON.parse(await transport(fn, [token, ...args])) as T;
}
