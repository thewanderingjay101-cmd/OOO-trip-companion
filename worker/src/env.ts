// What the Worker "justfollow" is given (wrangler.jsonc and the dashboard). See README "Worker API and D1".

export interface Env {
  /** The static site (the repo root, minus .assetsignore). */
  ASSETS: Fetcher;
  /** The live D1 database "justfollow-live": only ever used on the live hosts (LIVE_HOSTS). */
  DB: D1Database;
  /** The test D1 database "justfollow-test": /beta/ and every PR preview. */
  DB_TEST: D1Database;
  /** The two Apps Script /exec links (already public in the pages). Calls not moved yet are passed to them. */
  LIVE_API: string;
  TEST_API: string;
  /** Comma-separated host names where the live /api may answer (never a PR preview). */
  LIVE_HOSTS: string;
  /** Shared secret for booking emails (a Worker secret, the same value as the script property). */
  BOOKING_SECRET?: string;
  /**
   * The D1 bridge for Apps Script (task 61, bridge.ts): Worker secrets, each the same value as the script property
   * BRIDGE_SECRET on that stage's Apps Script project. Unset (or under 32 characters) turns that stage's bridge off.
   */
  BRIDGE_SECRET_TEST?: string;
  BRIDGE_SECRET_LIVE?: string;
  /** The keys PINs are sealed and hashed with in D1 (task 61), one per stage; Worker secrets, set once and never changed. */
  PIN_KEY_TEST?: string;
  PIN_KEY_LIVE?: string;
  /**
   * The API engine (task 34, engine/): Claude calls go through Cloudflare AI Gateway. Worker secrets, set by JY:
   * AIG_ACCOUNT_ID (the Cloudflare account id), AIG_GATEWAY_ID (the gateway's name), AIG_TOKEN (only if the gateway is
   * Authenticated) and ANTHROPIC_API_KEY (the Console key paid by the Max plan's API credits; leave it unset if the
   * key is stored in the gateway as a provider key instead). Until the gateway is set, test runs use the mock model.
   */
  AIG_ACCOUNT_ID?: string;
  AIG_GATEWAY_ID?: string;
  AIG_TOKEN?: string;
  ANTHROPIC_API_KEY?: string;
  /** 'on' lets live (/api/engine) start runs. Unset: only the test stage runs the engine. */
  ENGINE_LIVE?: string;
  /** 'on' forces the mock model for every run on that Worker (a preview, or a check without spending). */
  ENGINE_MOCK?: string;
  /** Spend cap per calendar month (UTC) per stage, US$, across all engine runs; default 100 (the Max plan's credits). */
  ENGINE_MONTH_USD?: string;
  /** The engine's Cloudflare Workflow (wrangler.jsonc "workflows"). Missing on PR previews: runs go inline there. */
  ENGINE_FLOW?: Workflow<EngineParams>;
}

/** What an engine Workflow instance is started with. */
export interface EngineParams {
  runId: string;
  stage: Stage;
}

/** Which backend a request belongs to: live (/api) or test (/beta/api). */
export type Stage = 'live' | 'test';
