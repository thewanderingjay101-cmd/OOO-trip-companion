-- Migration 0004 (task 62, backend move 3, 11 Dec 2026): credits, questions, votes, saves and feedback in D1.
--
-- One table per Members sheet tab, keeping the same columns, like 0003: Credit log, Prices, Runs, Questions, Feedback,
-- Votes, Ballots, Saves and Profiles. Apps Script still runs the logic; with script property DATA_STORE_CREDITS = d1 it
-- reads and writes these tables through the Worker's bridge (worker/src/bridge.ts, TABS) instead of the sheet tabs.
-- Plus lockouts: the long PIN-entry pauses that were LOCK_<key> script properties.
--
-- As in 0003, value columns have no declared type (text stays text, numbers stay numbers), id is Apps Script's _row,
-- rows come back in id order (the sheet's order), and a column the map lacks is kept in extra (JSON).

-- The credit ledger. Append-only: the bridge refuses to update or delete a row (a correction is a new row).
-- The balance is never stored; Apps Script works it out from these rows (creditState_ in Credits.js).
CREATE TABLE IF NOT EXISTS credit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  time, email, change, source, reference, trip, lapses_on, note, given_by,
  extra TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS credit_log_email ON credit_log (email);
CREATE INDEX IF NOT EXISTS credit_log_reference ON credit_log (reference);

-- credit packs and their prices by date (Credits.js prices_)
CREATE TABLE IF NOT EXISTS prices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  pack_id, name, credits, price, currency, kind, on_sale, from_day, for_who,
  extra TEXT NOT NULL DEFAULT ''
);

-- Apply now runs; the usage columns are filled by the daily usage collector, never by the app
CREATE TABLE IF NOT EXISTS runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  time, run, trip, email, row_list, credits, status, session, note,
  model, steps, input_tokens, cache_write, cache_read, output_tokens, cost_usd, duration_s, collected_at,
  extra TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS runs_trip ON runs (trip);

-- questions answered by Claude (Ask.js): one row per start or skip
CREATE TABLE IF NOT EXISTS questions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  time, ask, trip, email, name, inbox_row, credits, status, session, note,
  model, steps, input_tokens, cache_write, cache_read, output_tokens, cost_usd, duration_s, collected_at,
  extra TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS questions_trip ON questions (trip);

-- "Not right?" flags (Feedback.js)
CREATE TABLE IF NOT EXISTS feedback (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  time, ref, trip, email, name, inbox_row, kind, request, reply, status, run, session, note,
  extra TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS feedback_trip ON feedback (trip);

-- group votes and their ballots (Votes.js)
CREATE TABLE IF NOT EXISTS votes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  vote, trip, question, options, created_by, created, closes, status, result, inbox_row,
  extra TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS votes_trip ON votes (trip);

CREATE TABLE IF NOT EXISTS ballots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  vote, email, choice, time, name,
  extra TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS ballots_vote ON ballots (vote);

-- each person's saved places and food, kept across trips (Saves.js)
CREATE TABLE IF NOT EXISTS saves (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email, trip, trip_name, trip_start, kind, name, city, country, area, maps, from_where, status, marked, added, updated,
  extra TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS saves_email ON saves (email);

-- traveller quiz answers
CREATE TABLE IF NOT EXISTS profiles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email, answers, type, updated,
  extra TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS profiles_email ON profiles (email);

-- Long PIN-entry pauses (Code.js lockedOut_): key is the wrong-try counter ('pin-fails-<trip>' or 'pin-fails-any'),
-- until the time it ends (ms). An ended row is ignored and deleted when next read. Lifting one by hand:
--   DELETE FROM lockouts WHERE lock_key = 'pin-fails-<trip key>';
CREATE TABLE IF NOT EXISTS lockouts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  lock_key, until_ms, created,
  extra TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS lockouts_key ON lockouts (lock_key);
