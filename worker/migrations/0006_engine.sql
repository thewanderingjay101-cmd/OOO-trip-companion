-- Migration 0006 (task 34, API engine base, 12 Dec 2026): the runs, models and cost log of the API engine.
--
-- The engine (worker/src/engine/) runs Claude jobs from the Worker through Cloudflare AI Gateway, instead of starting a
-- Claude routine on JY's plan. Three tables:
--   engine_models  which model each job uses (job -> provider, model, effort, limits, prices). Changed by hand in the
--                  D1 console (or later the Ops portal) with no deploy. A second row with slot 'b' and a share between
--                  0 and 1 sends that share of runs to another model (A/B test).
--   engine_runs    one row per run: trip, job, who asked, status, the model used, tokens, cost and the result.
--   engine_calls   the cost log: one row per model call (a run can make several), with tokens, cost, time taken and the
--                  AI Gateway log id, so a run's cost can be checked against the gateway's own log.
-- (0004's runs table is the Apply now runs of the routines; it stays as it is.) 0005 is the trip inbox (task 63).

CREATE TABLE IF NOT EXISTS engine_models (
  job TEXT NOT NULL,
  slot TEXT NOT NULL DEFAULT 'main',          -- 'main', or 'b' for an A/B test
  provider TEXT NOT NULL,                     -- 'anthropic', or 'mock' (a fixed test answer, no network, no cost)
  model TEXT NOT NULL,
  effort TEXT NOT NULL DEFAULT '',            -- output_config.effort; '' = the model's default
  max_tokens INTEGER NOT NULL DEFAULT 4096,   -- per call
  max_usd REAL NOT NULL DEFAULT 0.5,          -- a run stops once its calls have cost more than this
  share REAL NOT NULL DEFAULT 1,              -- slot 'b' only: the share of runs it gets (0 to 1)
  in_per_m REAL NOT NULL DEFAULT 0,           -- list prices, US$ per million tokens, for the cost log
  out_per_m REAL NOT NULL DEFAULT 0,
  cache_write_per_m REAL NOT NULL DEFAULT 0,
  cache_read_per_m REAL NOT NULL DEFAULT 0,
  on_off TEXT NOT NULL DEFAULT 'on',          -- 'off' turns a row off without deleting it
  note TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (job, slot)
);

-- Questions (Ask a question) on Claude Haiku 5.5: US$0.10 / 0.50 per million tokens in and out (prompts up to 100K
-- tokens), cache writes 1.25x and reads 0.1x the input price. A question run costs a fraction of a cent.
INSERT OR IGNORE INTO engine_models (job, slot, provider, model, effort, max_tokens, max_usd, share, in_per_m, out_per_m, cache_write_per_m, cache_read_per_m, note, updated_at)
VALUES ('ask', 'main', 'anthropic', 'claude-haiku-5-5', 'low', 4096, 0.05, 1, 0.10, 0.50, 0.125, 0.01, 'Ask a question (task 34)', '2026-12-12');

CREATE TABLE IF NOT EXISTS engine_runs (
  id TEXT PRIMARY KEY,                        -- 'ENG-' + random
  job TEXT NOT NULL,
  trip TEXT NOT NULL DEFAULT '',
  asked_by TEXT NOT NULL DEFAULT '',          -- the email, or the name a trip-PIN phone sent
  ref TEXT NOT NULL DEFAULT '',               -- the caller's own reference (e.g. the Questions tab's ASK- ref)
  status TEXT NOT NULL DEFAULT 'queued',      -- queued, running, done, failed
  runner TEXT NOT NULL DEFAULT '',            -- 'workflow' or 'inline'
  slot TEXT NOT NULL DEFAULT '',
  provider TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '',
  input TEXT NOT NULL DEFAULT '',             -- JSON: what the job was given
  output TEXT NOT NULL DEFAULT '',            -- JSON: what it produced
  error TEXT NOT NULL DEFAULT '',
  steps INTEGER NOT NULL DEFAULT 0,           -- model calls made
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  cache_write INTEGER NOT NULL DEFAULT 0,
  cache_read INTEGER NOT NULL DEFAULT 0,
  cost_usd REAL NOT NULL DEFAULT 0,
  credits_held INTEGER NOT NULL DEFAULT 0,    -- credits the caller charged for this run (refunded by the caller if it fails)
  created_at TEXT NOT NULL,
  started_at TEXT NOT NULL DEFAULT '',
  finished_at TEXT NOT NULL DEFAULT '',
  collected_at TEXT NOT NULL DEFAULT ''       -- when the caller picked up the result (Apps Script wrote the answers)
);
CREATE INDEX IF NOT EXISTS engine_runs_trip ON engine_runs (trip, job, status);
CREATE INDEX IF NOT EXISTS engine_runs_created ON engine_runs (created_at);

CREATE TABLE IF NOT EXISTS engine_calls (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL,
  step TEXT NOT NULL DEFAULT '',
  provider TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'ok',          -- ok, error
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  cache_write INTEGER NOT NULL DEFAULT 0,
  cache_read INTEGER NOT NULL DEFAULT 0,
  cost_usd REAL NOT NULL DEFAULT 0,
  ms INTEGER NOT NULL DEFAULT 0,
  gateway_log TEXT NOT NULL DEFAULT '',       -- AI Gateway's cf-aig-log-id for this call
  error TEXT NOT NULL DEFAULT '',
  at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS engine_calls_run ON engine_calls (run_id);
CREATE INDEX IF NOT EXISTS engine_calls_at ON engine_calls (at);
