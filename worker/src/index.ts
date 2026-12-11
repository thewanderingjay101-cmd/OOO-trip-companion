// Cloudflare Worker "justfollow" (task 41, 26 Nov 2026; TypeScript and the API since task 60, 10 Dec 2026).
//
// fetch: the site is static files (wrangler.jsonc "assets"); Cloudflare serves them before this code runs, so a request
//        only reaches here when no file matches. Then:
//          POST /api, /beta/api  the Worker API (api.ts): calls moved to D1 are answered here, the rest go to Apps Script
//          POST /passkey/check   the passkey signature check (passkey.ts)
//          anything else         handed back to the assets (the same 404 as before)
// email: booking emails (email.ts).
//
// Settings: wrangler.jsonc (vars, D1 bindings) and the dashboard (Workers > justfollow > Settings > Variables and
// Secrets: BOOKING_SECRET). See README "Worker API and D1".

import type { Env } from './env.ts';
import { apiRoute, apiStage } from './api.ts';
import { bookingEmail } from './email.ts';
import { passkeyRoute } from './passkey.ts';

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const stage = apiStage(url.pathname);
    if (stage) return apiRoute(request, env, stage);
    if (url.pathname === '/passkey/check') return passkeyRoute(request);
    return env.ASSETS ? env.ASSETS.fetch(request) : new Response('Not found', { status: 404 });
  },

  async email(message, env) {
    await bookingEmail(message, env);
  }
} satisfies ExportedHandler<Env>;
