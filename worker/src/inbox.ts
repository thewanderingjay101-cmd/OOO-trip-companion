// The trip inbox, its files and the Claude tasks' passes in D1 and R2 (task 63, backend move 4, 12 Dec 2026).
//
// Apps Script still runs the inbox logic (postInbox, Apply now, questions, uploads, booking emails, votes). With script
// property DATA_STORE_INBOX = d1 it keeps each trip's inbox in the inbox table instead of a spreadsheet, through these
// bridge ops (bridge.ts hands every op it doesn't know to inboxOp):
//
//   inboxRows    {trip}                     the trip's rows, shaped like inboxRows_ in Code.js
//   inboxAppend  {trip, rows}               new rows; each gets the next row number on that trip; answers {rows}
//   inboxSet     {trip, row, values, onlyIf} changes some cells of one row (onlyIf: only while its Status is one of these)
//   inboxImport  {trip, rows, first, replace, confirm}  the one-time copy from the inbox sheet, keeping its row numbers
//   inboxCounts  {}                         rows per trip (checkD1Copy)
//   filePut      {trip, kind, name, mime, data, drive}  one file into R2 (base64, at most 5 MB); answers {id}
//   fileGet      {trip, id}                 {name, mime, data}
//   fileList     {trip}                     the trip's files (the clean-ups)
//   fileRemove   {trip, ids}                deletes the objects, keeps the rows marked removed
//   taskPass     {trip, kind, run, rows}    a pass for one Claude task run (task.ts); answers {pass}
//   draftRows    {trip}                     a first draft's plan rows (Draft.js writeDraftPlan_)
//   draftClear   {trip}                     empties them before a new attempt

import type { Stage } from './env.ts';

export class InboxError extends Error {
  code: string;
  status: number;
  constructor(code: string, status = 400) { super(code); this.code = code; this.status = status; }
}

/** One inbox row as Apps Script's inboxRows_ gives it (Code.js). */
export interface InboxRow {
  row: number;
  time: string;
  from: string;
  text: string;
  status: string;
  reply: string;
  done: string;
  re: number;
  file: string;
}

/** The values an inbox row can be given, by Apps Script's names. */
const SET_COLS: Record<string, string> = {
  time: 'time', from: 'from_name', text: 'message', status: 'status', reply: 'reply', done: 'done_at', re: 're', file: 'attachment',
  person: 'person_id', change: 'change_kind', reason: 'reason', reasonText: 'reason_text'
};

export const FILE_MAX_BYTES = 5 * 1024 * 1024;
const FILE_TYPES: Record<string, 1> = { 'application/pdf': 1, 'image/jpeg': 1, 'image/png': 1, 'image/webp': 1, 'image/heic': 1, 'text/plain': 1 };
const FILE_KINDS: Record<string, 1> = { upload: 1, booking: 1 };
export const PASS_KINDS: Record<string, 1> = { apply: 1, expense: 1, ask: 1, draft: 1 };
export const PASS_MS = 6 * 3600e3;
const MAX_ROWS = 500;

function text(v: unknown, max = 50000): string { return v == null ? '' : String(v).slice(0, max); }

export function tripKey(v: unknown): string {
  const k = String(v ?? '').trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(k)) throw new InboxError('badtrip');
  return k;
}

function rowNo(v: unknown): number {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 2 || n > 1e6) throw new InboxError('badrow');
  return n;
}

export function toInboxRow(r: Record<string, unknown>): InboxRow {
  return {
    row: Number(r.row_no), time: text(r.time), from: text(r.from_name), text: text(r.message), status: text(r.status) || 'Waiting',
    reply: text(r.reply), done: text(r.done_at), re: Number(r.re) || 0, file: text(r.attachment)
  };
}

export async function inboxRows(db: D1Database, trip: string): Promise<InboxRow[]> {
  const res = await db.prepare('SELECT * FROM inbox WHERE trip = ?1 ORDER BY row_no').bind(trip).all<Record<string, unknown>>();
  // an empty message is skipped, as the sheet reader did
  return (res.results || []).map(toInboxRow).filter((m) => m.text);
}

/** The column values for a set of Apps Script names; unknown names are refused. */
function setColumns(values: unknown): Record<string, string | number> {
  if (!values || typeof values !== 'object' || Array.isArray(values)) throw new InboxError('badrow');
  const out: Record<string, string | number> = {};
  for (const [k, v] of Object.entries(values as Record<string, unknown>)) {
    const c = SET_COLS[k];
    if (!c) throw new InboxError('badcol');
    out[c] = k === 're' || k === 'person' ? (Number(v) || '') : text(v, k === 'text' || k === 'reply' ? 5000 : 2000);
  }
  return out;
}

/** Adds rows to a trip's inbox, each with the next row number (2 for the first, as on a sheet with a header row). */
export async function inboxAppend(db: D1Database, trip: string, rows: unknown[]): Promise<number[]> {
  const out: number[] = [];
  for (const r of rows) {
    const cols = setColumns(r);
    const names = Object.keys(cols);
    // one statement, so two writers can't take the same number; the unique index refuses it if they ever did
    const sql = 'INSERT INTO inbox (trip, row_no, created_at' + names.map((n) => ', ' + n).join('') + ') VALUES (?1, ' +
      '(SELECT COALESCE(MAX(row_no), 1) + 1 FROM inbox WHERE trip = ?1), ?2' + names.map((_, i) => ', ?' + (i + 3)).join('') + ') RETURNING row_no';
    let got: { row_no: number } | null = null;
    for (let tries = 0; tries < 3 && !got; tries++) {
      try { got = await db.prepare(sql).bind(trip, Date.now(), ...names.map((n) => cols[n]!)).first<{ row_no: number }>(); }
      catch (err) { if (tries === 2 || !/UNIQUE/i.test(String(err))) throw err; }
    }
    out.push(Number(got && got.row_no));
  }
  return out;
}

/** Changes some cells of one row. onlyIf: statuses (any case) the row must have now, or nothing changes. */
export async function inboxSet(db: D1Database, trip: string, row: number, values: unknown, onlyIf?: unknown, by = ''): Promise<number> {
  const cols = setColumns(values);
  if (by) { cols.changed_by = by; cols.changed_at = Date.now(); }
  const names = Object.keys(cols);
  if (!names.length) return 0;
  let cond = ' WHERE trip = ? AND row_no = ?';
  const args: (string | number)[] = [trip, row];
  if (Array.isArray(onlyIf)) {
    const sts = onlyIf.map((s) => String(s).trim().toLowerCase()).slice(0, 12);
    if (!sts.length) return 0;
    // an empty Status reads as Waiting, as on the sheet
    cond += " AND LOWER(TRIM(COALESCE(NULLIF(status, ''), 'Waiting'))) IN (" + sts.map(() => '?').join(', ') + ')';
    args.push(...sts);
  }
  const res = await db.prepare('UPDATE inbox SET ' + names.map((n) => n + ' = ?').join(', ') + cond).bind(...names.map((n) => cols[n]!), ...args).run();
  return Number(res.meta?.changes ?? 0);
}

/* ---------- files in R2 ---------- */

function unb64(s: string): Uint8Array {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/').replace(/\s+/g, ''));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
export function b64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + 0x8000)));
  return btoa(s);
}

/** The R2 key of a file: stage and trip first, so a bucket listing reads by trip. */
export function fileKey(stage: Stage, trip: string, id: string): string { return stage + '/' + trip + '/' + id; }

export interface FileRow { id: string; trip: string; kind: string; name: string; mime: string; size: number; created: number; removed: number | null; drive_id: string | null }

export async function fileRow(db: D1Database, trip: string, id: string): Promise<FileRow | null> {
  return db.prepare('SELECT * FROM files WHERE id = ?1 AND trip = ?2').bind(id, trip).first<FileRow>();
}

/** The file's bytes, or null when it is gone (removed, or never stored). */
export async function fileBytes(bucket: R2Bucket | undefined, stage: Stage, f: FileRow): Promise<Uint8Array | null> {
  if (!bucket) throw new InboxError('nofiles', 503);
  if (f.removed) return null;
  const obj = await bucket.get(fileKey(stage, f.trip, f.id));
  return obj ? new Uint8Array(await obj.arrayBuffer()) : null;
}

/** Runs one of the inbox ops for the bridge (bridge.ts). Throws InboxError('badop') for an op it doesn't know. */
export async function inboxOp(db: D1Database, bucket: R2Bucket | undefined, stage: Stage, body: Record<string, unknown>): Promise<Record<string, unknown>> {
  switch (body.op) {
    case 'inboxRows':
      return { rows: await inboxRows(db, tripKey(body.trip)) };
    case 'inboxAppend': {
      if (!Array.isArray(body.rows) || !body.rows.length || body.rows.length > 20) throw new InboxError('badrows');
      return { rows: await inboxAppend(db, tripKey(body.trip), body.rows) };
    }
    case 'inboxSet':
      return { changes: await inboxSet(db, tripKey(body.trip), rowNo(body.row), body.values, body.onlyIf) };
    case 'inboxImport': {
      // the copy from a trip's inbox sheet (copyToD1 in Store.js), keeping each row's number
      const trip = tripKey(body.trip);
      if (!Array.isArray(body.rows) || body.rows.length > MAX_ROWS) throw new InboxError('badrows');
      if (body.first === true) {
        const n = await db.prepare('SELECT COUNT(*) AS n FROM inbox WHERE trip = ?1').bind(trip).first<{ n: number }>();
        if (n && n.n > 0) {
          if (body.replace !== true) throw new InboxError('notempty', 409);
          if (stage !== 'test' && body.confirm !== 'replace before switch') throw new InboxError('notempty', 409);
          await db.prepare('DELETE FROM inbox WHERE trip = ?1').bind(trip).run();
        }
      }
      const stmts: D1PreparedStatement[] = [];
      for (const r of body.rows as Record<string, unknown>[]) {
        const row = rowNo(r && r.row);
        const v = { ...(r as Record<string, unknown>) };
        delete v.row;
        const cols = setColumns(v);
        const names = Object.keys(cols);
        stmts.push(db.prepare('INSERT INTO inbox (trip, row_no, created_at' + names.map((x) => ', ' + x).join('') + ') VALUES (?1, ?2, ?3' +
          names.map((_, i) => ', ?' + (i + 4)).join('') + ')').bind(trip, row, Date.now(), ...names.map((x) => cols[x]!)));
      }
      if (stmts.length) await db.batch(stmts);
      return { added: stmts.length };
    }
    case 'inboxCounts': {
      const res = await db.prepare('SELECT trip, COUNT(*) AS n FROM inbox GROUP BY trip').all<{ trip: string; n: number }>();
      const counts: Record<string, number> = {};
      for (const r of res.results || []) counts[r.trip] = Number(r.n);
      return { counts };
    }
    case 'filePut': {
      if (!bucket) throw new InboxError('nofiles', 503);
      const trip = tripKey(body.trip), kind = String(body.kind || ''), mime = String(body.mime || '').toLowerCase();
      if (!FILE_KINDS[kind]) throw new InboxError('badkind');
      if (!FILE_TYPES[mime]) throw new InboxError('badfile');
      const name = text(body.name, 120).replace(/[\\/\u0000-\u001f]+/g, ' ').trim() || 'file';
      let bytes: Uint8Array;
      try { bytes = unb64(String(body.data || '')); } catch { throw new InboxError('badfile'); }
      if (!bytes.length) throw new InboxError('badfile');
      if (bytes.length > FILE_MAX_BYTES) throw new InboxError('toobig');
      const drive = body.drive ? text(body.drive, 100) : null;
      if (drive) {
        // the copy from Drive is never done twice for one file
        const had = await db.prepare('SELECT id FROM files WHERE drive_id = ?1 AND trip = ?2').bind(drive, trip).first<{ id: string }>();
        if (had) return { id: had.id, again: true };
      }
      const id = crypto.randomUUID().replace(/-/g, '');
      await bucket.put(fileKey(stage, trip, id), bytes, { httpMetadata: { contentType: mime } });
      await db.prepare('INSERT INTO files (id, trip, kind, name, mime, size, created, drive_id) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)')
        .bind(id, trip, kind, name, mime, bytes.length, Date.now(), drive).run();
      return { id };
    }
    case 'fileGet': {
      const trip = tripKey(body.trip);
      const f = await fileRow(db, trip, String(body.id || ''));
      if (!f) throw new InboxError('nothing', 404);
      const bytes = await fileBytes(bucket, stage, f);
      if (!bytes) throw new InboxError('gone', 404);
      return { name: f.name, mime: f.mime, data: b64(bytes) };
    }
    case 'fileList': {
      const res = await db.prepare('SELECT id, kind, name, mime, size, created, removed FROM files WHERE trip = ?1 ORDER BY created')
        .bind(tripKey(body.trip)).all();
      return { files: res.results || [] };
    }
    case 'fileRemove': {
      if (!bucket) throw new InboxError('nofiles', 503);
      const trip = tripKey(body.trip);
      if (!Array.isArray(body.ids) || body.ids.length > MAX_ROWS) throw new InboxError('badrows');
      let removed = 0;
      for (const raw of body.ids) {
        const f = await fileRow(db, trip, String(raw));
        if (!f || f.removed) continue;
        await bucket.delete(fileKey(stage, trip, f.id));
        await db.prepare('UPDATE files SET removed = ?1 WHERE id = ?2').bind(Date.now(), f.id).run();
        removed++;
      }
      return { removed };
    }
    case 'taskPass': {
      const trip = tripKey(body.trip), kind = String(body.kind || '');
      if (!PASS_KINDS[kind]) throw new InboxError('badkind');
      const pass = Array.from(crypto.getRandomValues(new Uint8Array(24)), (b) => b.toString(16).padStart(2, '0')).join('');
      const now = Date.now();
      const rows = Array.isArray(body.rows) ? body.rows.map(Number).filter((n) => Number.isInteger(n) && n >= 2).slice(0, 200).join(',') : '';
      // passes that ended go when a new one is made
      await db.batch([
        db.prepare('DELETE FROM task_passes WHERE expires < ?1').bind(now),
        db.prepare('INSERT INTO task_passes (pass_hash, trip, kind, run, rows, created, expires) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)')
          .bind(await sha256(pass), trip, kind, text(body.run, 60), rows, now, now + PASS_MS)
      ]);
      return { pass };
    }
    case 'draftRows': {
      const res = await db.prepare('SELECT day, time, type, name, info, notes, for_text FROM draft_rows WHERE trip = ?1 ORDER BY id').bind(tripKey(body.trip)).all<Record<string, unknown>>();
      return { rows: (res.results || []).map((r) => [text(r.day), text(r.time), text(r.type), text(r.name), text(r.info), text(r.notes), text(r.for_text)]) };
    }
    case 'draftClear': {
      const res = await db.prepare('DELETE FROM draft_rows WHERE trip = ?1').bind(tripKey(body.trip)).run();
      return { removed: Number(res.meta?.changes ?? 0) };
    }
    default:
      throw new InboxError('badop');
  }
}

export async function sha256(s: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
  return Array.from(d, (b) => b.toString(16).padStart(2, '0')).join('');
}
