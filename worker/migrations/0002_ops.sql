-- Migration 0002 (task 67, Ops portal, 11 Dec 2026): the Staff, Cases and Audit tables.
-- The things a case is made from (Support and Feedback rows, cost alerts, lockouts) still live in the Members sheet
-- and script properties until tasks 61 and 62 move them. These tables only hold what staff add on top: who owns a
-- case, whether it is closed and why, and a line for every staff action. A case row is made the first time someone
-- acts on it, so nothing old is copied. Times are milliseconds since 1970.

-- Staff. Until sign-in moves to D1 (task 61) the staff check is still ADMIN_EMAILS on the backend (role Owner);
-- a row is added or refreshed here when a staff member first acts, so owners and Audit lines have a name.
CREATE TABLE IF NOT EXISTS staff (
  email TEXT PRIMARY KEY,
  name TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT 'Owner',
  active INTEGER NOT NULL DEFAULT 1,
  on_call_until INTEGER,
  added_at INTEGER NOT NULL,
  seen_at INTEGER NOT NULL
);

-- Cases: one row per queue item that staff have touched. ref is the item's reference (JF-… for help and flags,
-- the run id for a cost alert, LOCK_… for a lockout).
CREATE TABLE IF NOT EXISTS cases (
  ref TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT '',
  trip TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  owner TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'open',
  opened_at INTEGER NOT NULL,
  closed_at INTEGER,
  closed_reason TEXT NOT NULL DEFAULT '',
  last_reply_at INTEGER,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS cases_status ON cases (status, updated_at);
CREATE INDEX IF NOT EXISTS cases_email ON cases (email);

-- Audit: every staff action, never edited or deleted. detail is JSON (what was sent, what changed).
CREATE TABLE IF NOT EXISTS audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  staff TEXT NOT NULL,
  action TEXT NOT NULL,
  case_ref TEXT NOT NULL DEFAULT '',
  trip TEXT NOT NULL DEFAULT '',
  person TEXT NOT NULL DEFAULT '',
  detail TEXT NOT NULL DEFAULT '',
  reason TEXT NOT NULL DEFAULT '',
  result TEXT NOT NULL DEFAULT 'ok'
);
CREATE INDEX IF NOT EXISTS audit_case ON audit (case_ref, at);
CREATE INDEX IF NOT EXISTS audit_person ON audit (person, at);
CREATE INDEX IF NOT EXISTS audit_at ON audit (at);
