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
}

/** Which backend a request belongs to: live (/api) or test (/beta/api). */
export type Stage = 'live' | 'test';
