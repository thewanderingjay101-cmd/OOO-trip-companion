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
}

/** Which backend a request belongs to: live (/api) or test (/beta/api). */
export type Stage = 'live' | 'test';
