-- Migration 0005 (task 63, backend move 4, 12 Dec 2026): the trip inbox and Apply now queue in D1, files in R2, and the
-- first data-capture tables from Notion "Agency data foundation: what we capture and how (12 Dec 2026)".
--
-- Apps Script still runs the logic. With script property DATA_STORE_INBOX = d1 it keeps each trip's inbox here instead
-- of a "<Trip> Trip Inbox" spreadsheet, the Members sheet's Bookings and Other emails tabs here instead of the sheet,
-- and photos, files and booking emails in R2 instead of Drive. The Claude tasks (Apply now, expenses, questions and
-- reading, first drafts) read and write their trip's rows through the Worker's task route (worker/src/task.ts) with a
-- pass that lasts one run, never with SQL.
--
-- As in 0003 and 0004, value columns copied from a sheet have no declared type (text stays text, numbers stay numbers).

-- Each trip's inbox: one row per message, in the same columns as the inbox sheet (Time, From, Message, Status, Reply,
-- Done at, Re, Attachment). row_no is the row's number on the trip's inbox, as before: the sheet's own row number for
-- rows copied in (so Re, Runs.row_list, Votes.inbox_row, Questions.inbox_row and Feedback.inbox_row still point at the
-- right message), then the next number up. Rows are never deleted.
-- attachment: one entry per line, either a Drive link (rows from before the move) or "r2:<file id>" (files table).
-- Data capture (Agency data foundation, task 63): what kind of change Apply now made for the message and why
-- (change_kind, reason, reason_text, set by the task through the task route), and who sent it as a person id
-- (people.id), never an email.
CREATE TABLE IF NOT EXISTS inbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  trip TEXT NOT NULL,
  row_no INTEGER NOT NULL,
  time, from_name, message, status, reply, done_at, re, attachment,
  person_id, change_kind, reason, reason_text, changed_by, changed_at,
  created_at INTEGER,
  extra TEXT NOT NULL DEFAULT ''
);
CREATE UNIQUE INDEX IF NOT EXISTS inbox_trip_row ON inbox (trip, row_no);
CREATE INDEX IF NOT EXISTS inbox_trip_status ON inbox (trip, status);

-- Booking emails saved for a trip (the Members sheet's Bookings tab, same columns). files is the JSON list of the saved
-- files: {id, name, mime, kind} with id a Drive file id (before the move) or "r2:<file id>".
CREATE TABLE IF NOT EXISTS booking_emails (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  time, ref, trip, from_name, email, subject, files, text, inbox_row, visibility, status, removed,
  booking_id,
  extra TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS booking_emails_trip ON booking_emails (trip);
CREATE INDEX IF NOT EXISTS booking_emails_ref ON booking_emails (ref);

-- Other addresses people forward bookings from ("This was me", the Members sheet's Other emails tab)
CREATE TABLE IF NOT EXISTS other_emails (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email, also, added, trip, status,
  extra TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS other_emails_also ON other_emails (also);

-- Files kept in R2 (private bucket; FILES on live, FILES_TEST on test). id is the R2 object key's last part and what
-- "r2:<id>" points at. kind: upload (a photo or file sent in the chat bar), booking (a booking email and its
-- attachments). drive_id: the Drive file it was copied from (copyToD1), so the copy is never done twice. A removed
-- file's object is deleted from R2 and the row kept with removed set.
CREATE TABLE IF NOT EXISTS files (
  id TEXT PRIMARY KEY,
  trip TEXT NOT NULL,
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  created INTEGER NOT NULL,
  removed INTEGER,
  drive_id TEXT
);
CREATE INDEX IF NOT EXISTS files_trip ON files (trip);
CREATE INDEX IF NOT EXISTS files_drive ON files (drive_id);

-- One pass per Claude task run (task route): only its SHA-256 is kept. A pass reaches one trip's inbox and files and
-- nothing else, ends after 6 hours, and kind limits what it can do (apply, expense, ask, draft).
CREATE TABLE IF NOT EXISTS task_passes (
  pass_hash TEXT PRIMARY KEY,
  trip TEXT NOT NULL,
  kind TEXT NOT NULL,
  run TEXT NOT NULL,
  rows TEXT NOT NULL DEFAULT '',
  created INTEGER NOT NULL,
  expires INTEGER NOT NULL,
  uses INTEGER NOT NULL DEFAULT 0
);

-- A first draft's plan rows (was the inbox spreadsheet's "Draft plan" tab), written by the draft task through the task
-- route, read by Apps Script to write the doc (writeDraftPlan_). Same columns: Day | Time | Type | Name | Info | Notes | For.
CREATE TABLE IF NOT EXISTS draft_rows (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  trip TEXT NOT NULL,
  day, time, type, name, info, notes, for_text
);
CREATE INDEX IF NOT EXISTS draft_rows_trip ON draft_rows (trip);

-- Data capture: everything booked for a trip (Agency data foundation, section C). Apply now records a row for each
-- booking it puts into the plan (from a booking email, a photo or a chat message), through the task route. Money is
-- exact: amount_minor in the currency's smallest unit (cents, yen), plus the SGD amount at that day's rate when known.
-- stop_id and place_id stay empty until plans move into the app (task 64).
CREATE TABLE IF NOT EXISTS bookings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  trip TEXT NOT NULL,
  inbox_row INTEGER,
  stop_id INTEGER,
  place_id INTEGER,
  kind TEXT,          -- flight, hotel, car, restaurant, experience, transfer, ticket
  supplier TEXT,
  channel TEXT,       -- direct, klook, kkday, agoda, booking.com, airline, walk-in, concierge, other
  code TEXT,
  booked_at TEXT,
  for_date TEXT,
  party_size INTEGER,
  amount_minor INTEGER,
  currency TEXT,
  amount_sgd REAL,
  status TEXT,        -- to_book, requested, confirmed, cancelled, no_show, used
  source TEXT,        -- email, photo, chat, manual
  cancel_rule TEXT,
  created INTEGER NOT NULL,
  run TEXT
);
CREATE INDEX IF NOT EXISTS bookings_trip ON bookings (trip);

-- Data capture: taps and intents, append-only (Agency data foundation, section E). Written by the logSignal call the
-- page sends on buttons that already exist; never shown to anyone. person_id is people.id (signed-in only), never an email.
CREATE TABLE IF NOT EXISTS signals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  trip TEXT NOT NULL,
  person_id INTEGER,
  kind TEXT NOT NULL,  -- book_this_tap, maps_tap, call_tap, save_added, switch_shown, switch_accepted, option_requested, place_question
  place_id INTEGER,
  stop_id INTEGER,
  value TEXT
);
CREATE INDEX IF NOT EXISTS signals_trip ON signals (trip, kind);
