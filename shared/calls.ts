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

import type { AuditEntry, CaseState, CloseReason, FixName, OpsItem } from './ops.ts';

/** apiHealth: is the Worker API up, which stage is this, and has D1 got its tables? Used by tests and Beta QA. */
export interface HealthResult {
  stage: 'live' | 'test';
  db: boolean;
  /** How many D1 migrations have been applied (worker/migrations). */
  migrations: number;
}

/**
 * The Ops portal's calls (task 67, 11 Dec 2026; worker/src/ops.ts). The first argument is always the session token.
 * opsToday and opsCase still get their records from Apps Script and add the D1 case state; their full shapes are in
 * portal/src/types.ts until those records move to D1 too.
 */
type Json = Record<string, unknown>;
interface WithState { state: CaseState | null }

/** The taps logSignal records (Agency data foundation, signals.kind). */
export type SignalKind = 'book_this_tap' | 'maps_tap' | 'call_tap' | 'save_added' | 'switch_shown' | 'switch_accepted' | 'option_requested' | 'place_question';

export interface WorkerCalls {
  apiHealth: { args: []; result: HealthResult };
  /** A tap on a button that already exists, for the agency data (task 63). Only signed-in members are recorded. */
  logSignal: { args: [key: string, cred: string, kind: SignalKind, value: string]; result: { logged: boolean } };
  opsToday: { args: [token: string]; result: Json & { items: Json[]; closed: Json[]; staff: Record<string, string> } };
  opsCase: { args: [token: string, ref: string]; result: Json & WithState & { history: AuditEntry[]; staff: Record<string, string> } };
  opsAssign: { args: [token: string, item: OpsItem, owner: string]; result: { state: CaseState } };
  opsClose: { args: [token: string, item: OpsItem, reason: CloseReason, note: string]; result: { state: CaseState } };
  opsReopen: { args: [token: string, item: OpsItem]; result: { state: CaseState } };
  opsReply: { args: [token: string, item: OpsItem, text: string, close: boolean]; result: { to: string; provider: string; state: CaseState } };
  opsFix: { args: [token: string, item: OpsItem, fix: FixName, target: string]; result: WithState & { note: string } };
  opsAudit: { args: [token: string, filter: { ref?: string; person?: string }]; result: { now: number; entries: AuditEntry[] } };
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
