-- Migration 0001 (task 60, 10 Dec 2026): locks with an expiry.
-- Apps Script has one lock for every write, and a stuck one had to be lifted by deleting the LOCK_ script property.
-- In D1 a lock is a row that ends by itself at expires_at (milliseconds since 1970), so a crashed call can't leave one.
-- Lifting one by hand (rare): DELETE FROM locks WHERE name = '<name>';
-- Each later move (tasks 61 to 63) adds its own tables in its own numbered file. Never edit a file once it has merged.
CREATE TABLE IF NOT EXISTS locks (
  name TEXT PRIMARY KEY,
  owner TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
