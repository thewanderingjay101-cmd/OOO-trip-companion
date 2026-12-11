// D1 as Node's built-in SQLite with the real migrations (worker/migrations), for the tests. No network.
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const migDir = new URL('../../worker/migrations/', import.meta.url);

export function fakeD1() {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TEXT)');
  for (const f of readdirSync(migDir).filter((x) => x.endsWith('.sql')).sort()) db.exec(readFileSync(new URL(f, migDir), 'utf8'));
  const stmt = (sql, args = []) => ({
    bind: (...a) => stmt(sql, a),
    first: async () => db.prepare(sql).get(...args) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...args), success: true }),
    run: async () => { const r = db.prepare(sql).run(...args); return { success: true, meta: { changes: Number(r.changes) } }; },
    _exec: () => {
      if (/\bRETURNING\b/i.test(sql)) return { results: db.prepare(sql).all(...args), success: true, meta: { changes: 1 } };
      const r = db.prepare(sql).run(...args); return { results: [], success: true, meta: { changes: Number(r.changes) } };
    }
  });
  // D1's batch runs every statement in one transaction
  const batch = async (stmts) => {
    db.exec('BEGIN');
    try { const out = stmts.map((s) => s._exec()); db.exec('COMMIT'); return out; } catch (e) { db.exec('ROLLBACK'); throw e; }
  };
  return { prepare: (sql) => stmt(sql), batch, raw: db };
}
