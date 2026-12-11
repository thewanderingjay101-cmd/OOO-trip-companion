// The Worker API (task 60, 10 Dec 2026): POST /api (live) and POST /beta/api (test).
//
// The page sends the same {fn, args} it used to send to Apps Script. A call the Worker has taken over (calls.ts) is
// answered here from D1; every other call is passed to that stage's Apps Script /exec link as it is, and its answer is
// handed back unchanged. So calls can move to D1 one at a time, and the page can't tell which backend answered.
//
// Stages never mix: /beta/api uses the test D1 database and the TEST Apps Script, /api the live ones. The live /api
// answers only on the live hosts (LIVE_HOSTS), never on a PR preview, so code that hasn't merged can't touch live data.

import type { ApiAnswer, ApiRequest } from '../../shared/calls.ts';
import type { Env, Stage } from './env.ts';
import { handlers, isWorkerCall } from './calls.ts';
import { CallError } from './ops.ts';

/** Biggest request passed on: a 5 MB upload as base64 is about 7 MB, plus the rest of the call. */
export const API_MAX_BYTES = 12 * 1024 * 1024;

/** The stage for an /api path, or null if the path isn't the API. */
export function apiStage(pathname: string): Stage | null {
  if (pathname === '/api' || pathname === '/api/') return 'live';
  if (pathname === '/beta/api' || pathname === '/beta/api/') return 'test';
  return null;
}

// Any site may call the API, as with Apps Script (it sends Access-Control-Allow-Origin: *): no cookies are used, and
// every call carries its own trip key or session. Needed for a beta Home Screen icon still on the old github.io address.
const HEADERS = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' };

function answer(body: ApiAnswer, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: HEADERS });
}

function liveHost(env: Env, host: string): boolean {
  return String(env.LIVE_HOSTS || '').split(',').map((h) => h.trim().toLowerCase()).filter(Boolean).includes(host.toLowerCase());
}

export async function apiRoute(request: Request, env: Env, stage: Stage): Promise<Response> {
  if (request.method !== 'POST') return answer({ ok: false, error: 'post' }, 405);
  const host = new URL(request.url).hostname;
  if (stage === 'live' && !liveHost(env, host)) return answer({ ok: false, error: 'nolive' }, 403);
  const len = Number(request.headers.get('Content-Length') || 0);
  if (len > API_MAX_BYTES) return answer({ ok: false, error: 'big' }, 413);
  // Kept as bytes: a photo upload (about 7 MB) is passed on without being decoded or parsed, which would cost more
  // CPU time than a request may use. Only the call's name is read, from the start of the body.
  const body = await request.arrayBuffer();
  if (body.byteLength > API_MAX_BYTES) return answer({ ok: false, error: 'big' }, 413);
  const fn = callName(body);
  if (fn === null) return answer({ ok: false, error: 'badcall' }, 400);

  if (isWorkerCall(fn)) {
    // a moved call: small, so it is read in full
    let req: ApiRequest;
    try { req = parseCall(new TextDecoder().decode(body)); } catch { return answer({ ok: false, error: 'badcall' }, 400); }
    const db = stage === 'live' ? env.DB : env.DB_TEST;
    try {
      // each handler checks its own arguments (req.args come from the page, so they are never trusted)
      const run = handlers[fn] as (ctx: { env: Env; stage: Stage; db: D1Database }, ...args: unknown[]) => Promise<unknown>;
      const result = await run({ env, stage, db }, ...req.args.slice(0, 8));
      return answer({ ok: true, result: JSON.stringify(result) });
    } catch (err) {
      // a known code (signin, notstaff, nothing, …), often Apps Script's own, reaches the page as it is
      if (err instanceof CallError) return answer(err.ref ? { ok: false, error: err.code, ref: err.ref } : { ok: false, error: err.code });
      const ref = 'JF-' + crypto.randomUUID().slice(0, 6).toUpperCase();
      console.error(ref, req.fn, err instanceof Error ? err.stack || err.message : String(err));
      return answer({ ok: false, error: 'error', ref });
    }
  }
  return passToAppsScript(stage === 'live' ? env.LIVE_API : env.TEST_API, body);
}

/** Largest body read in full just to find the call's name, when it isn't at the start. */
const PEEK_FULL_MAX = 256 * 1024;

/**
 * The call's name. The page always sends JSON.stringify({fn, args}), so "fn" comes first and the first bytes are
 * enough. Anything else that is small is parsed in full; a big body without "fn" first, or no call at all, is null.
 */
export function callName(body: ArrayBuffer): string | null {
  const head = new TextDecoder().decode(body.slice(0, 200));
  const m = /^\s*\{\s*"fn"\s*:\s*"([A-Za-z0-9_]{1,64})"/.exec(head);
  if (m) return m[1]!;
  if (body.byteLength > PEEK_FULL_MAX) return null;
  try { return parseCall(new TextDecoder().decode(body)).fn; } catch { return null; }
}

function parseCall(text: string): ApiRequest {
  const j: unknown = JSON.parse(text || '{}');
  if (!j || typeof j !== 'object' || typeof (j as ApiRequest).fn !== 'string') throw new Error('shape');
  const args = (j as ApiRequest).args;
  return { fn: (j as ApiRequest).fn, args: Array.isArray(args) ? args : [] };
}

/**
 * Sends the call to Apps Script exactly as the page would have, and hands back what it says. Apps Script answers a
 * POST with a redirect to googleusercontent.com; fetch follows it (as a GET, which is what Apps Script expects).
 */
export async function passToAppsScript(api: string, body: ArrayBuffer | string): Promise<Response> {
  if (!api) return answer({ ok: false, error: 'noserver' }, 503);
  let res: Response;
  try {
    res = await fetch(api, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body, redirect: 'follow' });
  } catch (err) {
    console.error('Apps Script unreachable', err instanceof Error ? err.message : String(err));
    return answer({ ok: false, error: 'http 502' }, 502);
  }
  return new Response(res.body, {
    status: res.status,
    headers: { ...HEADERS, 'Content-Type': res.headers.get('Content-Type') || HEADERS['Content-Type'] }
  });
}
