// The typed list of server calls (task 60, 10 Dec 2026): one place that says, for each call the Worker answers itself,
// what goes in and what comes back. The Worker (worker/src/api.ts) is checked against it, and the React page (task 71)
// will import it too, so if one side changes a call the other fails to build.
//
// On the wire nothing changes from the Apps Script API: the page POSTs {fn, args} as text/plain and gets back
// {ok: true, result} or {ok: false, error, ref?}. As with Apps Script, `result` is a JSON string the page parses
// itself (callServer hands it on as it is), so the page can't tell which backend answered.
//
// Calls not in WorkerCalls are passed through to Apps Script unchanged. A call moves by adding it here and to the
// handlers in worker/src/calls.ts, in the same PR as its D1 tables (tasks 61 to 63).

/** apiHealth: is the Worker API up, which stage is this, and has D1 got its tables? Used by tests and Beta QA. */
export interface HealthResult {
  stage: 'live' | 'test';
  db: boolean;
  /** How many D1 migrations have been applied (worker/migrations). */
  migrations: number;
}

export interface WorkerCalls {
  apiHealth: { args: []; result: HealthResult };
}

export type WorkerCallName = keyof WorkerCalls;

/** What the page sends. */
export interface ApiRequest {
  fn: string;
  args: unknown[];
}

/** What comes back, from the Worker or from Apps Script. */
export type ApiAnswer =
  | { ok: true; result: string }
  | { ok: false; error: string; ref?: string };
