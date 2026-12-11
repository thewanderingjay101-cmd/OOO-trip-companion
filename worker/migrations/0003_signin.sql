-- Migration 0003 (task 61, backend move 2, 11 Dec 2026): sign-in, trips, members and people in D1.
--
-- One table per Members sheet tab, keeping the same columns (Notion "Backend move: Cloudflare Workers + D1"), plus
-- the trip list and the sign-in codes. Apps Script still runs the logic: with script property DATA_STORE = d1 it
-- reads and writes these tables through the Worker's bridge (worker/src/bridge.ts) instead of the sheet tabs.
-- The header-to-column map is in bridge.ts (TABS); a column the sheet has but the map doesn't is kept in `extra`
-- (JSON), so nothing is lost.
--
-- The value columns have no declared type on purpose: SQLite then stores exactly what was sent (text stays text, so a
-- PIN or a code like '0123' keeps its 0; numbers stay numbers), the way the sheet gave it to Apps Script.
-- id is the row's number for updates (Apps Script's _row). Rows come back in id order, the sheet's order.

CREATE TABLE IF NOT EXISTS people (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email, name, created, last_seen, status,
  extra TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS people_email ON people (email);

CREATE TABLE IF NOT EXISTS members (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  trip, email, role, name, added, added_by, status, joined, display_name, removed,
  extra TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS members_trip ON members (trip);
CREATE INDEX IF NOT EXISTS members_email ON members (email);

-- only the SHA-256 hash of a session token is kept, never the token
CREATE TABLE IF NOT EXISTS sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  token_hash, email, created, expires, device,
  extra TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS sessions_token ON sessions (token_hash);

-- per-trip settings (People list, Access, PIN, Draft, Booking address, …). A PIN value is stored encrypted.
CREATE TABLE IF NOT EXISTS trip_settings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  trip, setting, value, updated, updated_by,
  extra TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS trip_settings_trip ON trip_settings (trip);

CREATE TABLE IF NOT EXISTS join_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  time, trip, email, name, message, status, decided_by, decided_at,
  extra TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS join_requests_trip ON join_requests (trip);

-- Every trip. source 'sheet': JY's private Trips sheet (copied in, then kept in step by Apps Script); source 'app':
-- trips set up in the app (the Members sheet's Trips tab). PINs are never stored in plain text: pin_hash is an HMAC
-- (for checks and "PIN taken"), pin_box the PIN encrypted (AES-GCM) so the organiser can still see it in Manage.
-- Both use the Worker secret PIN_KEY_TEST / PIN_KEY_LIVE.
CREATE TABLE IF NOT EXISTS trips (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source TEXT NOT NULL,
  trip_key TEXT NOT NULL,
  name, trip_start, trip_end, doc, sheet, pin_hash, pin_box, tz, place, organiser, folder, created, status, notes,
  extra TEXT NOT NULL DEFAULT '',
  updated_at INTEGER
);
CREATE UNIQUE INDEX IF NOT EXISTS trips_source_key ON trips (source, trip_key);

-- sign in with Face ID or fingerprint: public keys only
CREATE TABLE IF NOT EXISTS passkeys (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email, credential, public_key, alg, count, user, label, added, last_used, status, removed,
  extra TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS passkeys_email ON passkeys (email);
CREATE INDEX IF NOT EXISTS passkeys_credential ON passkeys (credential);

-- email sign-in codes (they were in Apps Script's cache): the code's hash, tries used, and when it ends (ms)
CREATE TABLE IF NOT EXISTS codes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email_hash, code_hash, tries, expires,
  extra TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS codes_email ON codes (email_hash);
