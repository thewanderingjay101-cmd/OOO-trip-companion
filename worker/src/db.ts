// Typed D1 helpers (task 60). Every table gets a row interface here, next to the migration that makes it
// (worker/migrations). Queries go through prepare().bind() only: values are never pasted into SQL.

/** A row of the locks table (migration 0001). */
export interface LockRow {
  name: string;
  owner: string;
  /** Milliseconds since 1970; the lock is free from then on. */
  expires_at: number;
}

/** Longest a lock may be held: a call that dies holding one frees it by then. */
export const LOCK_MAX_MS = 30000;

/**
 * Takes the lock `name` for `ms` milliseconds if it is free (or has run out). One statement, so two callers can't
 * both get it. Returns the owner token to release it with, or null if someone else holds it.
 */
export async function takeLock(db: D1Database, name: string, ms: number, now: number = Date.now()): Promise<string | null> {
  const owner = crypto.randomUUID();
  const until = now + Math.max(1, Math.min(ms, LOCK_MAX_MS));
  const row = await db.prepare(
    'INSERT INTO locks (name, owner, expires_at) VALUES (?1, ?2, ?3) ' +
    'ON CONFLICT(name) DO UPDATE SET owner = excluded.owner, expires_at = excluded.expires_at WHERE locks.expires_at <= ?4 ' +
    'RETURNING owner'
  ).bind(name, owner, until, now).first<Pick<LockRow, 'owner'>>();
  return row && row.owner === owner ? owner : null;
}

/** Lets go of a lock, only if `owner` still holds it (it may have run out and been taken by someone else). */
export async function releaseLock(db: D1Database, name: string, owner: string): Promise<void> {
  await db.prepare('DELETE FROM locks WHERE name = ?1 AND owner = ?2').bind(name, owner).run();
}

/** How many migrations D1 has applied (wrangler keeps them in d1_migrations); 0 if none have run yet. */
export async function migrationCount(db: D1Database): Promise<number> {
  try {
    const row = await db.prepare('SELECT COUNT(*) AS n FROM d1_migrations').first<{ n: number }>();
    return row ? Number(row.n) : 0;
  } catch (err) {
    // no d1_migrations table: wrangler hasn't applied any yet. Any other error (D1 down, no binding) is a real fault.
    if (/no such table/i.test(err instanceof Error ? err.message : String(err))) return 0;
    throw err;
  }
}
