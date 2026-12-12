// The engine's door for Apps Script (task 34): POST /beta/api/engine (test D1) and POST /api/engine (live D1, live
// hosts only, and only once ENGINE_LIVE = on). Same secret as the bridge: "Authorization: Bearer <BRIDGE_SECRET>",
// the Worker secret BRIDGE_SECRET_TEST / _LIVE (Apps Script's script property BRIDGE_SECRET). Body {op, ...}:
//   start      {job, trip, by, ref, credits, input}  -> {id, runner}   creates a run row and starts it
//   results    {trip, job}                             -> {runs}         finished runs not picked up yet
//   collected  {ids}                                   -> {changed}      marks runs as picked up
//   run        {id}                                    -> {run}          one run (status, model, cost), without its input
//   summary    {days}                                  -> {jobs, month_usd, cap_usd, gateway}  runs and spend
// Answers {ok: true, ...} or {ok: false, error}.

import type { Env, Stage } from '../env.ts';
import { gatewayReady } from './models.ts';
import { JOBS, dbFor, inlineSteps, monthCap, runJob } from './runner.ts';
import { createRun, getRun, markCollected, monthSpend, spendSummary, uncollected } from './store.ts';

/** The stage for an engine path, or null. */
export function engineStage(pathname: string): Stage | null {
  if (pathname === '/api/engine') return 'live';
  if (pathname === '/beta/api/engine') return 'test';
  return null;
}

const HEADERS = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };

function reply(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: HEADERS });
}

/** Compares two strings in time that doesn't depend on where they differ. */
function sameSecret(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a), y = new TextEncoder().encode(b);
  let d = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) d |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return d === 0;
}

function liveHost(env: Env, host: string): boolean {
  return String(env.LIVE_HOSTS || '').split(',').map((h) => h.trim().toLowerCase()).filter(Boolean).includes(host.toLowerCase());
}

/** Largest body taken: a long trip's data plus the questions. */
const ENGINE_MAX_BYTES = 2 * 1024 * 1024;

export async function engineRoute(request: Request, env: Env, stage: Stage, ctx?: ExecutionContext): Promise<Response> {
  if (request.method !== 'POST') return reply({ ok: false, error: 'post' }, 405);
  if (stage === 'live' && !liveHost(env, new URL(request.url).hostname)) return reply({ ok: false, error: 'nolive' }, 403);
  const secret = stage === 'live' ? env.BRIDGE_SECRET_LIVE : env.BRIDGE_SECRET_TEST;
  if (!secret || secret.length < 32) return reply({ ok: false, error: 'nobridge' }, 503);
  if (!sameSecret(request.headers.get('Authorization') || '', 'Bearer ' + secret)) return reply({ ok: false, error: 'denied' }, 401);
  const text = await request.text();
  if (text.length > ENGINE_MAX_BYTES) return reply({ ok: false, error: 'big' }, 413);
  let body: Record<string, unknown>;
  try { body = JSON.parse(text); } catch { return reply({ ok: false, error: 'badjson' }, 400); }
  if (!body || typeof body !== 'object') return reply({ ok: false, error: 'badjson' }, 400);
  try {
    return reply({ ok: true, ...(await engineOp(env, stage, body, ctx)) });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    // short codes (badinput, nojob, monthcap, …) go back as they are; anything else gets a reference
    if (/^[a-z]{3,20}( [\w-]{1,40})?$/.test(msg)) return reply({ ok: false, error: msg }, 400);
    const ref = 'JF-' + crypto.randomUUID().slice(0, 6).toUpperCase();
    console.error(ref, 'engine', String(body.op), err instanceof Error ? err.stack || msg : msg);
    return reply({ ok: false, error: 'error', ref }, 500);
  }
}

function str(v: unknown, max: number): string {
  return String(v ?? '').slice(0, max);
}

export async function engineOp(env: Env, stage: Stage, body: Record<string, unknown>, ctx?: ExecutionContext): Promise<Record<string, unknown>> {
  const db = dbFor(env, stage);
  switch (body.op) {
    case 'start': {
      if (stage === 'live' && env.ENGINE_LIVE !== 'on') throw new Error('engineoff');
      const jobName = str(body.job, 32);
      const job = JOBS[jobName];
      if (!job) throw new Error('nojob');
      const trip = str(body.trip, 64);
      if (!trip) throw new Error('notrip');
      job.check(body.input);  // refuse a bad input now, not in the run
      if (gatewayReady(env) && env.ENGINE_MOCK !== 'on' && await monthSpend(db) >= monthCap(env)) throw new Error('monthcap');
      const id = 'ENG-' + crypto.randomUUID().replace(/-/g, '').slice(0, 12).toUpperCase();
      await createRun(db, { id, job: jobName, trip, asked_by: str(body.by, 120), ref: str(body.ref, 64),
        input: body.input, credits_held: Math.max(0, Math.floor(Number(body.credits) || 0)) });
      const runner = await launch(env, stage, id, ctx);
      return { id, runner };
    }
    case 'results': {
      const runs = await uncollected(db, str(body.trip, 64), str(body.job, 32));
      return {
        runs: runs.map((r) => ({
          id: r.id, ref: r.ref, status: r.status, error: r.error, model: r.model, provider: r.provider, runner: r.runner,
          steps: r.steps, input_tokens: r.input_tokens, output_tokens: r.output_tokens, cache_write: r.cache_write,
          cache_read: r.cache_read, cost_usd: r.cost_usd, credits_held: r.credits_held,
          duration_s: r.started_at && r.finished_at ? Math.round((Date.parse(r.finished_at) - Date.parse(r.started_at)) / 100) / 10 : 0,
          output: r.output ? JSON.parse(r.output) : null
        }))
      };
    }
    case 'collected': {
      const ids = Array.isArray(body.ids) ? body.ids.map((x) => str(x, 40)) : [];
      return { changed: await markCollected(db, ids) };
    }
    case 'run': {
      const r = await getRun(db, str(body.id, 40));
      if (!r) throw new Error('norun');
      const { input: _input, ...rest } = r;
      return { run: { ...rest, output: r.output ? JSON.parse(r.output) : null } };
    }
    case 'summary': {
      const days = Math.max(1, Math.min(120, Math.floor(Number(body.days) || 30)));
      return { jobs: await spendSummary(db, days), month_usd: await monthSpend(db), cap_usd: monthCap(env), gateway: gatewayReady(env) && env.ENGINE_MOCK !== 'on' };
    }
    default:
      throw new Error('badop');
  }
}

/**
 * Starts a run: as a Workflow instance when the Worker has one (justfollow.app), otherwise inline after the answer is
 * sent (PR previews, or if the Workflow can't be started). Without a ctx (the tests) the run finishes before this returns.
 */
async function launch(env: Env, stage: Stage, id: string, ctx?: ExecutionContext): Promise<string> {
  if (env.ENGINE_FLOW) {
    try {
      await env.ENGINE_FLOW.create({ id, params: { runId: id, stage } });
      return 'workflow';
    } catch (err) {
      console.error('engine: Workflow not started, running inline', id, err instanceof Error ? err.message : String(err));
    }
  }
  const run = runJob(env, stage, id, inlineSteps(), 'inline').catch((err) => console.error('engine inline run', id, err));
  if (ctx) ctx.waitUntil(run);
  else await run;
  return 'inline';
}
