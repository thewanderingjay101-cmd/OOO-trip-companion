// What the Ops portal's server calls send back (app/appscript/Staff.js and Spend.js; opsToday and opsCase come
// through the Worker, worker/src/ops.ts, which adds each case's owner, status and Audit lines from D1). Times are ms since 1970.
import type { AuditEntry, CaseState } from '../../shared/ops.ts';
export type { AuditEntry, CaseState };
// These calls are still answered by Apps Script (the Worker passes them through). When they move to the Worker with
// their D1 tables (tasks 61 and 62), these shapes move into shared/calls.ts (WorkerCalls), the single call list.

export type Role = 'Owner' | 'Support' | 'Trip designer' | 'Ops and finance';

export interface StaffMe {
  email: string;
  name: string;
  role: Role;
  env: 'live' | 'test';
}

export type Source = 'Help' | 'Flag' | 'Cost alert' | 'Lockout';

export interface QueueItem {
  ref: string;
  source: Source;
  kind: string;
  what: string;
  note?: string;
  trip: string;
  who: string;
  email: string;
  time: number;
  due: number;
  until?: number;
  status: string;
  run?: string;
  /** The case key (shared/ops.ts caseKey) and what staff have set on it; null until someone acts. */
  key: string;
  state: CaseState | null;
}

export interface TripInfo {
  name: string;
  start: string;
  end: string;
  tz: string;
  place: string;
}

export interface OnRoad {
  key: string;
  name: string;
  place: string;
  day: number;
  days: number;
  people: number;
  open: number;
}

export interface TodayData {
  me: { email: string; role: Role };
  now: number;
  days: number;
  items: QueueItem[];
  trips: Record<string, TripInfo>;
  onRoad: OnRoad[];
  env: 'live' | 'test';
  tiles: { failed24: number; emailsToday: number; emailCap: number; emailReserve: number };
  /** Closed in the last week (they leave the queue). */
  closed: QueueItem[];
  /** Staff emails to names. */
  staff: Record<string, string>;
}

export interface CaseRecord {
  time: number;
  where: 'Email log' | 'Error log' | 'Members' | 'Support' | 'Feedback';
  what: string;
  status: string;
  email?: string;
  ref?: string;
}

export interface CaseData {
  me: { email: string; role: Role };
  now: number;
  case: {
    ref: string;
    source: 'Help' | 'Flag';
    kind: string;
    message: string;
    details: string;
    trip: string;
    name: string;
    email: string;
    time: number;
    sentTo?: string;
    status: string;
    run?: string;
  };
  trip: TripInfo | null;
  records: CaseRecord[];
  invites: string[];
  codeTimes: number[];
  state: CaseState | null;
  history: AuditEntry[];
  staff: Record<string, string>;
}

export interface PersonData {
  me: { email: string; role: Role };
  now: number;
  email: string;
  person: { name: string; created: number; lastSeen: number; status: string } | null;
  trips: { trip: string; name: string; start: string; end: string; role: string; nameOnTrip: string; status: string; added: number }[];
  sessions: { created: number; device: string }[];
  credits: { balance: number; real: number; unlimited: boolean; rows: { time: number; change: number; source: string; ref: string; trip: string; note: string; by: string }[] };
  emails: { time: number; kind: string; trip: string; status: string }[];
  errors: { time: number; ref: string; fn: string; message: string }[];
  help: { time: number; ref: string; kind: string; message: string; trip: string }[];
  runs: number;
  questions: number;
  duckType: string;
}

export interface SearchResult {
  kind: 'trip' | 'person' | 'case' | 'error';
  id: string;
  label: string;
  sub: string;
}

/** One Runs or Questions row, as getSpend sends it (app/appscript/Spend.js spendRow_). */
export interface SpendRun {
  kind: 'apply' | 'question';
  /** The Run (Apply now) or Ask (question) id. */
  id: string;
  time: string;
  trip: string;
  status: string;
  email: string;
  name: string;
  credits: number;
  rows: number;
  session: string;
  note: string;
  model: string;
  steps: number | null;
  input: number | null;
  cacheWrite: number | null;
  cacheRead: number | null;
  output: number | null;
  cost: number | null;
  secs: number | null;
  collected: boolean;
}

export interface SpendData {
  email: string;
  now: string;
  days: number;
  env: 'live' | 'test';
  runs: SpendRun[];
  questions: SpendRun[];
  trips: Record<string, string>;
  people: Record<string, string>;
  packs: { name: string; credits: number; price: number; currency: string }[];
  quality: {
    trips: Record<string, { done: number; redone: number; followups: number }>;
    flags: { time: string; trip: string; email: string; name: string; kind: string; request: string; status: string; session: string }[];
  };
}
