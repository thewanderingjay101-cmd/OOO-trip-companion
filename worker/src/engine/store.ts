// The API engine's tables (task 34, migration 0006): the model table, runs and the cost log. Queries go through
// prepare().bind() only.

/** A row of engine_models: which model a job uses. */
export interface ModelRow {
  job: string;
  slot: string;
  provider: string;
  model: string;
  effort: string;
  max_tokens: number;
  max_usd: number;
  share: number;
  in_per_m: number;
  out_per_m: number;
  cache_write_per_m: number;
  cache_read_per_m: number;
  on_off: string;
}

export type RunStatus = 'queued' | 'running' | 'done' | 'failed';

/** A row of engine_runs. */
export interface RunRow {
  id: string;
  job: string;
  trip: string;
  asked_by: string;
  ref: string;
  status: RunStatus;
  runner: string;
  slot: string;
  provider: string;
  model: string;
  input: string;
  output: string;
  error: string;
  steps: number;
  input_tokens: number;
  output_tokens: number;
  cache_write: number;
  cache_read: number;
  cost_usd: number;
  credits_held: number;
  created_at: string;
  started_at: string;
  finished_at: string;
  collected_at: string;
}

/** Token counts of one call. */
export interface Usage {
  input_tokens: number;
  output_tokens: number;
  cache_write: number;
  cache_read: number;
}

/** One row of the cost log. */
export interface CallLog extends Usage {
  run_id: string;
  step: string;
  provider: string;
  model: string;
  status: 'ok' | 'error';
  cost_usd: number;
  ms: number;
  gateway_log: string;
  error: string;
}

export function nowIso(): string {
  return new Date().toISOString();
}

/** What a call cost at the model row's list prices, in US$. */
export function costOf(m: Pick<ModelRow, 'in_per_m' | 'out_per_m' | 'cache_write_per_m' | 'cache_read_per_m'>, u: Usage): number {
  const usd = (u.input_tokens * m.in_per_m + u.output_tokens * m.out_per_m + u.cache_write * m.cache_write_per_m + u.cache_read * m.cache_read_per_m) / 1e6;
  return Math.round(usd * 1e6) / 1e6;
}

/**
 * The model for a job: the 'main' row, or the 'b' row for its share of runs (an A/B test). Rows turned off are left
 * out. Returns null when the job has no row on. rand is for tests.
 */
export async function pickModel(db: D1Database, job: string, rand: number = Math.random()): Promise<ModelRow | null> {
  const { results } = await db.prepare("SELECT * FROM engine_models WHERE job = ?1 AND on_off = 'on'").bind(job).all<ModelRow>();
  const main = results.find((r) => r.slot === 'main') || null;
  const b = results.find((r) => r.slot === 'b');
  if (b && rand < Math.max(0, Math.min(1, Number(b.share) || 0))) return b;
  return main || b || null;
}

export async function createRun(db: D1Database, run: { id: string; job: string; trip: string; asked_by: string; ref: string; input: unknown; credits_held: number }): Promise<void> {
  await db.prepare('INSERT INTO engine_runs (id, job, trip, asked_by, ref, input, credits_held, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)')
    .bind(run.id, run.job, run.trip, run.asked_by, run.ref, JSON.stringify(run.input ?? null), run.credits_held, nowIso()).run();
}

export async function getRun(db: D1Database, id: string): Promise<RunRow | null> {
  return db.prepare('SELECT * FROM engine_runs WHERE id = ?1').bind(id).first<RunRow>();
}

/** Marks a run started with its model. Only a queued run (or one already running, on a retried step) is changed. */
export async function startRun(db: D1Database, id: string, runner: string, m: ModelRow): Promise<void> {
  await db.prepare("UPDATE engine_runs SET status = 'running', runner = ?2, slot = ?3, provider = ?4, model = ?5, started_at = CASE WHEN started_at = '' THEN ?6 ELSE started_at END WHERE id = ?1 AND status IN ('queued', 'running')")
    .bind(id, runner, m.slot, m.provider, m.model, nowIso()).run();
}

/** Adds one call to the cost log and to its run's totals. */
export async function logCall(db: D1Database, c: CallLog): Promise<void> {
  await db.batch([
    db.prepare('INSERT INTO engine_calls (run_id, step, provider, model, status, input_tokens, output_tokens, cache_write, cache_read, cost_usd, ms, gateway_log, error, at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)')
      .bind(c.run_id, c.step, c.provider, c.model, c.status, c.input_tokens, c.output_tokens, c.cache_write, c.cache_read, c.cost_usd, c.ms, c.gateway_log, c.error.slice(0, 500), nowIso()),
    db.prepare('UPDATE engine_runs SET steps = steps + 1, input_tokens = input_tokens + ?2, output_tokens = output_tokens + ?3, cache_write = cache_write + ?4, cache_read = cache_read + ?5, cost_usd = cost_usd + ?6 WHERE id = ?1')
      .bind(c.run_id, c.input_tokens, c.output_tokens, c.cache_write, c.cache_read, c.cost_usd)
  ]);
}

export async function finishRun(db: D1Database, id: string, output: unknown): Promise<void> {
  await db.prepare("UPDATE engine_runs SET status = 'done', output = ?2, error = '', finished_at = ?3 WHERE id = ?1 AND status IN ('queued', 'running')")
    .bind(id, JSON.stringify(output ?? null), nowIso()).run();
}

export async function failRun(db: D1Database, id: string, error: string): Promise<void> {
  await db.prepare("UPDATE engine_runs SET status = 'failed', error = ?2, finished_at = ?3 WHERE id = ?1 AND status IN ('queued', 'running')")
    .bind(id, error.slice(0, 500), nowIso()).run();
}

/** Finished runs (done or failed) of a job on a trip that the caller hasn't picked up yet, oldest first. */
export async function uncollected(db: D1Database, trip: string, job: string): Promise<RunRow[]> {
  const { results } = await db.prepare("SELECT * FROM engine_runs WHERE trip = ?1 AND job = ?2 AND status IN ('done', 'failed') AND collected_at = '' ORDER BY created_at LIMIT 50")
    .bind(trip, job).all<RunRow>();
  return results;
}

/** Marks runs as picked up. Returns how many changed. */
export async function markCollected(db: D1Database, ids: string[]): Promise<number> {
  let n = 0;
  for (const id of ids.slice(0, 50)) {
    const r = await db.prepare("UPDATE engine_runs SET collected_at = ?2 WHERE id = ?1 AND collected_at = '' AND status IN ('done', 'failed')").bind(id, nowIso()).run();
    n += Number(r.meta?.changes || 0);
  }
  return n;
}

/** What the engine has spent this calendar month (UTC), in US$, from the cost log. */
export async function monthSpend(db: D1Database, now: Date = new Date()): Promise<number> {
  const start = now.toISOString().slice(0, 7) + '-01';
  const row = await db.prepare('SELECT COALESCE(SUM(cost_usd), 0) AS usd FROM engine_calls WHERE at >= ?1').bind(start).first<{ usd: number }>();
  return row ? Number(row.usd) : 0;
}

/** Runs and spend for the Ops portal and checks: per job and model, over the last `days` days. */
export async function spendSummary(db: D1Database, days: number): Promise<{ job: string; model: string; runs: number; failed: number; cost_usd: number; avg_ms: number }[]> {
  const since = new Date(Date.now() - days * 864e5).toISOString();
  const { results } = await db.prepare(
    "SELECT r.job AS job, r.model AS model, COUNT(*) AS runs, SUM(CASE WHEN r.status = 'failed' THEN 1 ELSE 0 END) AS failed, " +
    'COALESCE(SUM(r.cost_usd), 0) AS cost_usd, ' +
    "COALESCE(AVG(CASE WHEN r.finished_at != '' AND r.started_at != '' THEN (julianday(r.finished_at) - julianday(r.started_at)) * 86400000 END), 0) AS avg_ms " +
    'FROM engine_runs r WHERE r.created_at >= ?1 GROUP BY r.job, r.model ORDER BY r.job, r.model'
  ).bind(since).all<{ job: string; model: string; runs: number; failed: number; cost_usd: number; avg_ms: number }>();
  return results.map((r) => ({ ...r, cost_usd: Math.round(Number(r.cost_usd) * 1e6) / 1e6, avg_ms: Math.round(Number(r.avg_ms)) }));
}
