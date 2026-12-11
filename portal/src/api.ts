// Calls to the backend. The portal is served at /ops/ (live) and /beta/ops/ (test). Each copy uses its own stage's
// sign-in (the app keeps it in localStorage: "jf-session" on live, "jfbeta:jf-session" on the beta) and the Worker on
// the same site (/api or /beta/api; calls not moved to D1 yet are passed to that stage's Apps Script). The live /api
// only answers on justfollow.app, never on a PR preview. Every call is checked on the server: staffMe, the ops* calls
// and getSpend all refuse anyone who isn't staff, whatever this page does.
// One build serves both stages (task 67): justfollow.app/ops/ is live (/api, the app's own sign-in) and
// /beta/ops/ is test (/beta/api, the beta's sign-in). The stage comes from the page's own path, so a page can never
// call the other stage's backend. `npm run dev` with ?sample=live shows the live look on made-up rows.
const devLive = import.meta.env.DEV && new URLSearchParams(location.search).get('sample') === 'live';
export const STAGE: 'live' | 'test' = devLive || !location.pathname.startsWith('/beta/') ? 'live' : 'test';
export const API = STAGE === 'live' ? '/api' : '/beta/api';
export const SESSION_KEY = STAGE === 'live' ? 'jf-session' : 'jfbeta:jf-session';
export const APP_HOME = STAGE === 'live' ? '/' : '/beta/';
export const PORTAL_HOME = STAGE === 'live' ? '/ops/' : '/beta/ops/';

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
  // the Worker answers a refusal (such as nolive on a PR preview's /ops/) with an error status and a JSON body
  let j: { ok: true; result: string } | { ok: false; error: string; ref?: string };
  try { j = (await res.json()) as typeof j; } catch { throw new ApiError('http' + res.status); }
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
