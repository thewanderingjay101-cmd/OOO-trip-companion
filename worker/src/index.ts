// Cloudflare Worker "justfollow" (task 41, 26 Nov 2026; TypeScript and the API since task 60, 10 Dec 2026).
//
// fetch: the site is static files (wrangler.jsonc "assets"); Cloudflare serves them before this code runs, so a request
//        only reaches here when no file matches. Then:
//          POST /api, /beta/api  the Worker API (api.ts): calls moved to D1 are answered here, the rest go to Apps Script
//          POST /api/bridge, /beta/api/bridge  the D1 bridge Apps Script uses for sign-in, trips and members (bridge.ts)
//          POST /api/engine, /beta/api/engine  the API engine's door for Apps Script (engine/route.ts, task 34)
//          POST /passkey/check   the passkey signature check (passkey.ts)
//          anything else         handed back to the assets (the same 404 as before)
// email: booking emails (email.ts).
//
// Settings: wrangler.jsonc (vars, D1 bindings) and the dashboard (Workers > justfollow > Settings > Variables and
// Secrets: BOOKING_SECRET, and for the D1 bridge BRIDGE_SECRET_TEST/_LIVE and PIN_KEY_TEST/_LIVE). See README "Worker API and D1".

import type { Env } from './env.ts';
import { apiRoute, apiStage } from './api.ts';
import { bridgeRoute, bridgeStage } from './bridge.ts';
import { bookingEmail } from './email.ts';
import { engineRoute, engineStage } from './engine/route.ts';
import { passkeyRoute } from './passkey.ts';

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const stage = apiStage(url.pathname);
    if (stage) return apiRoute(request, env, stage);
    const bridge = bridgeStage(url.pathname);
    if (bridge) return bridgeRoute(request, env, bridge);
    const engine = engineStage(url.pathname);
    if (engine) return engineRoute(request, env, engine, ctx);
    if (url.pathname === '/passkey/check') return passkeyRoute(request);
    return env.ASSETS ? env.ASSETS.fetch(request) : new Response('Not found', { status: 404 });
  },

  async email(message, env) {
    await bookingEmail(message, env);
  }
} satisfies ExportedHandler<Env>;
