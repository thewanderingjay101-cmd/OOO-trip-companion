// The D1 bridge for Apps Script (task 61, backend move 2, 11 Dec 2026).
//
// Sign-in, trips, members and people now live in D1 (migration 0003), but the logic that uses them (sign-in codes,
// openTrip, Manage, people, passkeys, setup) is still Apps Script until later moves. So Apps Script reads and writes
// these tables through this route instead of the Members sheet tabs (task 62 added credits, questions, votes, saves,
// feedback and the PIN lockouts, migration 0004), with the same row shape it always had: an object
// keyed by the sheet's header names, plus _row (here the D1 row id). Every call is checked against a secret.
//
//   POST /beta/api/bridge  test D1 (DB_TEST), secret BRIDGE_SECRET_TEST: the "Just Follow test" Apps Script project
//   POST /api/bridge       live D1 (DB), secret BRIDGE_SECRET_LIVE, on the live hosts only (never a PR preview)
//
// Apps Script sends {op, ...} as JSON with "Authorization: Bearer <secret>" and gets {ok: true, ...} or
// {ok: false, error}. Ops: rows, many, append, update, remove, import, sync, counts (see bridgeOp).
//
// PINs: a PIN is never stored in plain text. On the way in it becomes pin_hash (HMAC) and pin_box (AES-GCM, so the
// organiser can still see it in Manage); on the way out to Apps Script, the only reader, it is decrypted again. A
// Trip settings row whose Setting is PIN is stored the same way. The key is the Worker secret PIN_KEY_TEST/_LIVE.

import type { Env, Stage } from './env.ts';
import { InboxError, inboxOp } from './inbox.ts';

/** How a Members sheet tab maps onto its D1 table. cols: header name → column. */
interface TabSpec {
  table: string;
  cols: Record<string, string>;
  /** trips only: which kind of trip row this tab holds */
  source?: 'sheet' | 'app';
  /** rows may be deleted (old sessions, used codes, ended lockouts); every other table only ever gains or changes rows */
  removable?: boolean;
  /** rows are only ever added, never changed or deleted (the credit ledger: a correction is a new row) */
  appendOnly?: boolean;
}

/** The usage columns the daily usage collector fills on Runs and Questions (never the app). */
const USAGE_COLS: Record<string, string> = {
  'Model': 'model', 'Steps': 'steps', 'Input tokens': 'input_tokens', 'Cache write': 'cache_write', 'Cache read': 'cache_read',
  'Output tokens': 'output_tokens', 'Cost (US$)': 'cost_usd', 'Duration (s)': 'duration_s', 'Collected at': 'collected_at'
};

const TRIP_COLS: Record<string, string> = {
  'Key': 'trip_key', 'Name': 'name', 'Start': 'trip_start', 'End': 'trip_end', 'Doc': 'doc', 'Sheet': 'sheet',
  'PIN': 'pin', 'Time zone': 'tz', 'Place': 'place', 'Organiser email': 'organiser', 'Folder': 'folder',
  'Created': 'created', 'Status': 'status', 'Notes': 'notes'
};

export const TABS: Record<string, TabSpec> = {
  'People': { table: 'people', cols: { 'Email': 'email', 'Name': 'name', 'Created': 'created', 'Last seen': 'last_seen', 'Status': 'status' } },
  'Members': { table: 'members', cols: { 'Trip': 'trip', 'Email': 'email', 'Role': 'role', 'Name': 'name', 'Added': 'added',
    'Added by': 'added_by', 'Status': 'status', 'Joined': 'joined', 'Display name': 'display_name', 'Removed': 'removed' } },
  'Sessions': { table: 'sessions', removable: true, cols: { 'Token hash': 'token_hash', 'Email': 'email', 'Created': 'created',
    'Expires': 'expires', 'Device': 'device' } },
  'Trip settings': { table: 'trip_settings', cols: { 'Trip': 'trip', 'Setting': 'setting', 'Value': 'value', 'Updated': 'updated',
    'Updated by': 'updated_by' } },
  'Join requests': { table: 'join_requests', cols: { 'Time': 'time', 'Trip': 'trip', 'Email': 'email', 'Name': 'name',
    'Message': 'message', 'Status': 'status', 'Decided by': 'decided_by', 'Decided at': 'decided_at' } },
  // trips set up in the app (the Members sheet's own Trips tab)
  'Trips': { table: 'trips', source: 'app', cols: TRIP_COLS },
  // JY's private Trips sheet: copied in once, then kept in step by Apps Script (op sync)
  'Trips sheet': { table: 'trips', source: 'sheet', cols: TRIP_COLS },
  'Passkeys': { table: 'passkeys', cols: { 'Email': 'email', 'Credential': 'credential', 'Public key': 'public_key', 'Alg': 'alg',
    'Count': 'count', 'User': 'user', 'Label': 'label', 'Added': 'added', 'Last used': 'last_used', 'Status': 'status', 'Removed': 'removed' } },
  'Codes': { table: 'codes', removable: true, cols: { 'Email hash': 'email_hash', 'Code hash': 'code_hash', 'Tries': 'tries', 'Expires': 'expires' } },
  // task 62 (migration 0004): credits, questions, votes, saves and feedback, behind DATA_STORE_CREDITS = d1 in Apps Script
  'Credit log': { table: 'credit_log', appendOnly: true, cols: { 'Time': 'time', 'Email': 'email', 'Change': 'change', 'Source': 'source',
    'Reference': 'reference', 'Trip': 'trip', 'Lapses on': 'lapses_on', 'Note': 'note', 'By': 'given_by' } },
  'Prices': { table: 'prices', cols: { 'Id': 'pack_id', 'Name': 'name', 'Credits': 'credits', 'Price': 'price', 'Currency': 'currency',
    'Kind': 'kind', 'On sale': 'on_sale', 'From': 'from_day', 'For': 'for_who' } },
  'Runs': { table: 'runs', cols: { 'Time': 'time', 'Run': 'run', 'Trip': 'trip', 'Email': 'email', 'Rows': 'row_list', 'Credits': 'credits',
    'Status': 'status', 'Session': 'session', 'Note': 'note', ...USAGE_COLS } },
  'Questions': { table: 'questions', cols: { 'Time': 'time', 'Ask': 'ask', 'Trip': 'trip', 'Email': 'email', 'Name': 'name', 'Row': 'inbox_row',
    'Credits': 'credits', 'Status': 'status', 'Session': 'session', 'Note': 'note', ...USAGE_COLS } },
  'Feedback': { table: 'feedback', cols: { 'Time': 'time', 'Ref': 'ref', 'Trip': 'trip', 'Email': 'email', 'Name': 'name', 'Row': 'inbox_row',
    'Kind': 'kind', 'Request': 'request', 'Reply': 'reply', 'Status': 'status', 'Run': 'run', 'Session': 'session', 'Note': 'note' } },
  'Votes': { table: 'votes', cols: { 'Vote': 'vote', 'Trip': 'trip', 'Question': 'question', 'Options': 'options', 'Created by': 'created_by',
    'Created': 'created', 'Closes': 'closes', 'Status': 'status', 'Result': 'result', 'Inbox row': 'inbox_row' } },
  'Ballots': { table: 'ballots', cols: { 'Vote': 'vote', 'Email': 'email', 'Choice': 'choice', 'Time': 'time', 'Name': 'name' } },
  'Saves': { table: 'saves', cols: { 'Email': 'email', 'Trip': 'trip', 'Trip name': 'trip_name', 'Trip start': 'trip_start', 'Kind': 'kind',
    'Name': 'name', 'City': 'city', 'Country': 'country', 'Area': 'area', 'Maps': 'maps', 'From': 'from_where', 'Status': 'status',
    'Marked': 'marked', 'Added': 'added', 'Updated': 'updated' } },
  'Profiles': { table: 'profiles', cols: { 'Email': 'email', 'Answers': 'answers', 'Type': 'type', 'Updated': 'updated' } },
  // long PIN-entry pauses (were LOCK_<key> script properties); ended ones are deleted when read
  'Lockouts': { table: 'lockouts', removable: true, cols: { 'Key': 'lock_key', 'Until': 'until_ms', 'Created': 'created' } },
  // task 63 (migration 0005): booking emails and the other addresses people send them from, behind DATA_STORE_INBOX = d1.
  // The trip inboxes, files and task passes have their own ops (inbox.ts).
  'Bookings': { table: 'booking_emails', cols: { 'Time': 'time', 'Ref': 'ref', 'Trip': 'trip', 'From': 'from_name', 'Email': 'email',
    'Subject': 'subject', 'Files': 'files', 'Text': 'text', 'Row': 'inbox_row', 'Visibility': 'visibility', 'Status': 'status', 'Removed': 'removed' } },
  'Other emails': { table: 'other_emails', cols: { 'Email': 'email', 'Also': 'also', 'Added': 'added', 'Trip': 'trip', 'Status': 'status' } }
};

/** A cell value as Apps Script has it: text or a number (blank is ''). */
type Cell = string | number;
type Row = Record<string, Cell>;

class BridgeError extends Error {
  code: string;
  status: number;
  constructor(code: string, status = 400) { super(code); this.code = code; this.status = status; }
}

const HEADERS = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };
// a 5 MB file as base64 (filePut, task 63) is about 6.7 MB
const MAX_BODY = 8 * 1024 * 1024;
/** Most rows one append, import or sync may carry (Apps Script sends the copy in chunks). */
const MAX_ROWS = 500;

export function bridgeStage(pathname: string): Stage | null {
  if (pathname === '/api/bridge') return 'live';
  if (pathname === '/beta/api/bridge') return 'test';
  return null;
}

function reply(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: HEADERS });
}

function liveHost(env: Env, host: string): boolean {
  return String(env.LIVE_HOSTS || '').split(',').map((h) => h.trim().toLowerCase()).filter(Boolean).includes(host.toLowerCase());
}

/** Compares two strings in time that doesn't depend on where they differ. */
function sameSecret(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a), y = new TextEncoder().encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

export async function bridgeRoute(request: Request, env: Env, stage: Stage): Promise<Response> {
  if (request.method !== 'POST') return reply({ ok: false, error: 'post' }, 405);
  if (stage === 'live' && !liveHost(env, new URL(request.url).hostname)) return reply({ ok: false, error: 'nolive' }, 403);
  const secret = stage === 'live' ? env.BRIDGE_SECRET_LIVE : env.BRIDGE_SECRET_TEST;
  // a short or missing secret means the bridge is off for this stage
  if (!secret || secret.length < 32) return reply({ ok: false, error: 'nobridge' }, 503);
  const auth = request.headers.get('Authorization') || '';
  if (!sameSecret(auth, 'Bearer ' + secret)) return reply({ ok: false, error: 'denied' }, 401);
  const text = await request.text();
  if (text.length > MAX_BODY) return reply({ ok: false, error: 'big' }, 413);
  let body: Record<string, unknown>;
  try {
    const j: unknown = JSON.parse(text);
    if (!j || typeof j !== 'object' || Array.isArray(j)) throw new Error('shape');
    body = j as Record<string, unknown>;
  } catch { return reply({ ok: false, error: 'badcall' }, 400); }
  const db = stage === 'live' ? env.DB : env.DB_TEST;
  const pinKey = stage === 'live' ? env.PIN_KEY_LIVE : env.PIN_KEY_TEST;
  try {
    const out = await bridgeOp(db, pinKey, stage, body, stage === 'live' ? env.FILES : env.FILES_TEST);
    return reply({ ok: true, ...out });
  } catch (err) {
    if (err instanceof BridgeError || err instanceof InboxError) return reply({ ok: false, error: err.code }, err.status);
    const ref = 'JF-' + crypto.randomUUID().slice(0, 6).toUpperCase();
    console.error(ref, 'bridge', String(body.op), err instanceof Error ? err.stack || err.message : String(err));
    return reply({ ok: false, error: 'error', ref }, 500);
  }
}

/* ---------- PINs ---------- */

const keyCache = new Map<string, Promise<{ aes: CryptoKey; mac: CryptoKey }>>();

function pinKeys(secret: string | undefined): Promise<{ aes: CryptoKey; mac: CryptoKey }> {
  if (!secret || secret.length < 32) throw new BridgeError('nopinkey', 503);
  let p = keyCache.get(secret);
  if (!p) {
    p = (async () => {
      const raw = async (label: string) => crypto.subtle.digest('SHA-256', new TextEncoder().encode(label + '|' + secret));
      const aes = await crypto.subtle.importKey('raw', await raw('jf-pin-aes'), 'AES-GCM', false, ['encrypt', 'decrypt']);
      const mac = await crypto.subtle.importKey('raw', await raw('jf-pin-mac'), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
      return { aes, mac };
    })();
    keyCache.set(secret, p);
  }
  return p;
}

function b64(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}
function unb64(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** The PIN's HMAC (hex), for "is this the PIN" and "PIN taken" checks without decrypting. '' for no PIN. */
export async function pinHash(secret: string | undefined, pin: string): Promise<string> {
  if (!pin) return '';
  const { mac } = await pinKeys(secret);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', mac, new TextEncoder().encode('pin|' + pin)));
  return Array.from(sig, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** 'v1:' + base64(iv + AES-GCM ciphertext). '' for no PIN. */
export async function pinSeal(secret: string | undefined, pin: string): Promise<string> {
  if (!pin) return '';
  const { aes } = await pinKeys(secret);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, aes, new TextEncoder().encode(pin)));
  const all = new Uint8Array(iv.length + ct.length);
  all.set(iv);
  all.set(ct, iv.length);
  return 'v1:' + b64(all);
}

export async function pinOpen(secret: string | undefined, box: unknown): Promise<string> {
  const s = String(box ?? '');
  if (!s) return '';
  if (!s.startsWith('v1:')) throw new Error('pin box');
  const { aes } = await pinKeys(secret);
  const all = unb64(s.slice(3));
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: all.slice(0, 12) }, aes, all.slice(12));
  return new TextDecoder().decode(pt);
}

function isPinSetting(setting: unknown): boolean {
  return String(setting ?? '').trim().toLowerCase() === 'pin';
}

/* ---------- rows ---------- */

/** A header as the Trips sheet reader matches it: lower case, letters only ('Time zone' → 'timezone'). */
function norm(h: string): string { return h.toLowerCase().replace(/[^a-z]/g, ''); }

/** The column for a header: exact, else (trips only, whose sheet headers are typed by hand) ignoring case and punctuation. */
function colFor(s: TabSpec, h: string): string | undefined {
  const c = s.cols[h];
  if (c || !s.source) return c;
  const n = norm(h);
  for (const [k, v] of Object.entries(s.cols)) if (norm(k) === n) return v;
  return undefined;
}

function spec(tab: unknown): TabSpec {
  const s = typeof tab === 'string' && Object.prototype.hasOwnProperty.call(TABS, tab) ? TABS[tab] : undefined;
  if (!s) throw new BridgeError('badtab');
  return s;
}

/** A value as it may be stored: text or a number; anything else (null, true, objects) becomes text or ''. */
function cell(v: unknown): Cell {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  if (v == null) return '';
  return String(v).slice(0, 50000);
}

function rowObject(v: unknown): Row {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new BridgeError('badrow');
  const out: Row = {};
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    if (k === '_row' || k.length > 80) continue;
    out[k] = cell(x);
  }
  return out;
}

/** The D1 columns and values for a row object (header names), with unknown headers in extra and PINs sealed. */
async function toColumns(s: TabSpec, row: Row, pinKey: string | undefined, extraBefore = ''): Promise<Record<string, Cell>> {
  const cols: Record<string, Cell> = {};
  let extra: Record<string, Cell> = {};
  try { extra = extraBefore ? JSON.parse(extraBefore) as Record<string, Cell> : {}; } catch { extra = {}; }
  let extraTouched = false;
  for (const [h, v] of Object.entries(row)) {
    const c = colFor(s, h);
    if (!c) { extra[h] = v; extraTouched = true; continue; }
    if (c === 'pin') {
      const pin = String(v).trim();
      cols.pin_hash = await pinHash(pinKey, pin);
      cols.pin_box = await pinSeal(pinKey, pin);
      continue;
    }
    cols[c] = v;
  }
  if (s.table === 'trip_settings' && 'value' in cols) {
    // a PIN setting's value is sealed; the setting name may be in this write or already on the row (checked by caller)
    if (isPinSetting(row['Setting'])) cols.value = await pinSeal(pinKey, String(cols.value).trim());
  }
  if (extraTouched) cols.extra = JSON.stringify(extra);
  return cols;
}

/** A D1 row back to the object Apps Script expects: header names, _row, PINs opened. */
async function fromColumns(s: TabSpec, r: Record<string, unknown>, pinKey: string | undefined): Promise<Row> {
  const out: Row = { _row: Number(r.id) };
  for (const [h, c] of Object.entries(s.cols)) {
    if (c === 'pin') { out[h] = r.pin_box ? await pinOpen(pinKey, r.pin_box) : ''; continue; }
    if (!(c in r)) continue;
    out[h] = cell(r[c]);
  }
  if (s.table === 'trip_settings' && isPinSetting(r.setting) && String(r.value ?? '').startsWith('v1:')) {
    out['Value'] = await pinOpen(pinKey, r.value);
  }
  if (r.extra) {
    try { for (const [k, v] of Object.entries(JSON.parse(String(r.extra)) as Record<string, Cell>)) if (!(k in out)) out[k] = v; } catch { /* keep the rest */ }
  }
  return out;
}

async function readRows(db: D1Database, s: TabSpec, pinKey: string | undefined, where?: unknown): Promise<Row[]> {
  const conds: string[] = [];
  const args: Cell[] = [];
  if (s.source) { conds.push('source = ?'); args.push(s.source); }
  if (where != null) {
    if (typeof where !== 'object' || Array.isArray(where)) throw new BridgeError('badwhere');
    for (const [h, v] of Object.entries(where as Record<string, unknown>)) {
      const c = s.cols[h];
      if (!c || c === 'pin') throw new BridgeError('badwhere');
      conds.push(c + ' = ?');
      args.push(cell(v));
    }
  }
  const sql = 'SELECT * FROM ' + s.table + (conds.length ? ' WHERE ' + conds.join(' AND ') : '') + ' ORDER BY id';
  const res = await db.prepare(sql).bind(...args).all<Record<string, unknown>>();
  const out: Row[] = [];
  for (const r of res.results || []) out.push(await fromColumns(s, r, pinKey));
  return out;
}

function insertStatement(db: D1Database, s: TabSpec, cols: Record<string, Cell>, orNothing = false): D1PreparedStatement {
  const all: Record<string, Cell> = { ...cols };
  if (s.source) { all.source = s.source; all.updated_at = Date.now(); }
  const names = Object.keys(all);
  if (!names.length) return db.prepare('INSERT INTO ' + s.table + ' DEFAULT VALUES RETURNING id');
  return db.prepare('INSERT INTO ' + s.table + ' (' + names.join(', ') + ') VALUES (' + names.map((_, i) => '?' + (i + 1)).join(', ') + ')' +
    (orNothing ? ' ON CONFLICT DO NOTHING' : '') + ' RETURNING id')
    .bind(...names.map((n) => all[n]!));
}

/** Most rows a sync may carry: JY's whole Trips sheet, past trips included, in one call. */
const MAX_SYNC_ROWS = 5000;

function rowsArg(v: unknown, max = MAX_ROWS): Row[] {
  if (!Array.isArray(v)) throw new BridgeError('badrows');
  if (v.length > max) throw new BridgeError('toomanyrows');
  return v.map(rowObject);
}

async function countRows(db: D1Database, s: TabSpec): Promise<number> {
  const r = await db.prepare('SELECT COUNT(*) AS n FROM ' + s.table + (s.source ? ' WHERE source = ?1' : ''))
    .bind(...(s.source ? [s.source] : [])).first<{ n: number }>();
  return r ? Number(r.n) : 0;
}

async function insertRows(db: D1Database, s: TabSpec, rows: Row[], pinKey: string | undefined): Promise<number[]> {
  if (!rows.length) return [];
  if (s.source) for (const r of rows) if (!String(r['Key'] ?? '').trim()) throw new BridgeError('nokey');
  const stmts: D1PreparedStatement[] = [];
  for (const r of rows) stmts.push(insertStatement(db, s, await toColumns(s, r, pinKey)));
  const res = await db.batch<{ id: number }>(stmts);
  return res.map((x) => Number(x.results?.[0]?.id));
}

/** Trip columns compared by sync (everything the sheet can hold). */
const SYNC_COLS = ['name', 'trip_start', 'trip_end', 'doc', 'sheet', 'pin_hash', 'tz', 'place', 'organiser', 'folder', 'created', 'notes', 'extra'];

/**
 * Runs one bridge operation. Exported for the tests. Every table name and column comes from TABS, never from the
 * request; values are always bound.
 */
export async function bridgeOp(db: D1Database, pinKey: string | undefined, stage: Stage, body: Record<string, unknown>,
  files?: R2Bucket): Promise<Record<string, unknown>> {
  switch (body.op) {
    case 'rows': {
      const s = spec(body.tab);
      return { rows: await readRows(db, s, pinKey, body.where) };
    }
    case 'many': {
      if (!Array.isArray(body.tabs) || body.tabs.length > 20) throw new BridgeError('badtab');
      const tabs: Record<string, Row[]> = {};
      for (const t of body.tabs) tabs[String(t)] = await readRows(db, spec(t), pinKey);
      return { tabs };
    }
    case 'append': {
      const s = spec(body.tab);
      if (s.source === 'sheet') throw new BridgeError('readonly');  // JY's sheet trips only come in through sync
      return { ids: await insertRows(db, s, rowsArg(body.rows), pinKey) };
    }
    case 'update': {
      const s = spec(body.tab);
      if (s.appendOnly) throw new BridgeError('readonly');  // the credit ledger: a correction is a new row
      const id = Number(body.row);
      if (!Number.isInteger(id) || id < 1) throw new BridgeError('badrow');
      const values = rowObject(body.values);
      const cond = ' WHERE id = ?' + (s.source ? ' AND source = ?' : '');
      const condArgs: Cell[] = s.source ? [id, s.source] : [id];
      const cur = await db.prepare('SELECT * FROM ' + s.table + cond).bind(...condArgs).first<Record<string, unknown>>();
      if (!cur) throw new BridgeError('norow');
      // a Trip settings value is sealed when the row's Setting (new or as it was) is PIN
      if (s.table === 'trip_settings') {
        const wasPin = isPinSetting(cur.setting), willPin = 'Setting' in values ? isPinSetting(values['Setting']) : wasPin;
        if (!('Setting' in values) && wasPin) values['Setting'] = String(cur.setting);
        // the setting stops or starts being the PIN without a new value: the value is opened or sealed to match
        if (!('Value' in values) && wasPin !== willPin) values['Value'] = wasPin && String(cur.value ?? '').startsWith('v1:') ? await pinOpen(pinKey, cur.value) : cell(cur.value);
      }
      const cols = await toColumns(s, values, pinKey, String(cur.extra ?? ''));
      if (s.source) cols.updated_at = Date.now();
      const names = Object.keys(cols);
      if (!names.length) return { changes: 0 };
      const res = await db.prepare('UPDATE ' + s.table + ' SET ' + names.map((n) => n + ' = ?').join(', ') + cond)
        .bind(...names.map((n) => cols[n]!), ...condArgs).run();
      return { changes: Number(res.meta?.changes ?? 0) };
    }
    case 'remove': {
      // only old sessions and used codes are ever deleted
      const s = spec(body.tab);
      if (!s.removable) throw new BridgeError('readonly');
      if (!Array.isArray(body.rows) || body.rows.length > MAX_ROWS) throw new BridgeError('badrows');
      const ids = body.rows.map(Number).filter((n) => Number.isInteger(n) && n > 0);
      if (!ids.length) return { removed: 0 };
      const res = await db.batch(ids.map((id) => db.prepare('DELETE FROM ' + s.table + ' WHERE id = ?1').bind(id)));
      return { removed: res.reduce((n, r) => n + Number(r.meta?.changes ?? 0), 0) };
    }
    case 'counts': {
      const counts: Record<string, number> = {};
      for (const t of Object.keys(TABS)) counts[t] = await countRows(db, TABS[t]!);
      return { counts };
    }
    case 'import': {
      // the one-time copy from the sheets (copyToD1 in Store.js), in chunks; the first chunk checks the table is empty
      const s = spec(body.tab);
      const rows = rowsArg(body.rows);
      if (body.first === true) {
        const n = await countRows(db, s);
        if (n > 0 && body.replace !== true) throw new BridgeError('notempty', 409);
        // on live, replacing what is there (a copy that stopped halfway, before the switch) needs the copy's own confirm;
        // Apps Script sends it only while that project's DATA_STORE isn't d1 yet (copyToD1Again in Store.js)
        if (n > 0 && stage !== 'test' && body.confirm !== 'replace before switch') throw new BridgeError('notempty', 409);
        // the credit ledger is never wiped on live, not even by a copy redone: rows written in D1 after a switch (and a
        // roll-back) exist nowhere else. A live ledger copy that stopped halfway is emptied by hand in the D1 console.
        if (n > 0 && stage !== 'test' && s.appendOnly) throw new BridgeError('notempty', 409);
        if (n > 0) await db.prepare('DELETE FROM ' + s.table + (s.source ? ' WHERE source = ?1' : '')).bind(...(s.source ? [s.source] : [])).run();
      }
      return { ids: await insertRows(db, s, rows, pinKey) };
    }
    case 'sync': {
      // JY's private Trips sheet → its trips in D1 (Apps Script sends every row it read, keys filled in). New keys are
      // added, changed rows updated, and a key no longer on the sheet is marked Removed (kept, never deleted).
      const s = spec(body.tab);
      if (s.source !== 'sheet') throw new BridgeError('badtab');
      const rows = rowsArg(body.rows, MAX_SYNC_ROWS);
      const have = new Map<string, Record<string, unknown>>();
      const cur = await db.prepare('SELECT * FROM trips WHERE source = ?1').bind('sheet').all<Record<string, unknown>>();
      for (const r of cur.results || []) have.set(String(r.trip_key), r);
      // Apps Script sends one row per key (the one getTrips_ would use); if a key still comes twice, the last one wins
      const byKey = new Map<string, Row>();
      for (const row of rows) {
        const key = String(row['Key'] ?? '').trim();
        if (key) { row['Key'] = key; byKey.set(key, row); }
      }
      const seen = new Set<string>();
      const stmts: D1PreparedStatement[] = [];
      let added = 0, changed = 0, removed = 0;
      for (const [key, row] of byKey) {
        seen.add(key);
        const old = have.get(key);
        const cols = await toColumns(s, row, pinKey);
        if (!('extra' in cols)) cols.extra = '';
        for (const c of SYNC_COLS) if (!(c in cols) && c !== 'extra') cols[c] = '';
        // two syncs at the same moment may both add a new trip: the second one's insert does nothing
        if (!old) { stmts.push(insertStatement(db, s, { ...cols, status: '' }, true)); added++; continue; }
        const diff = SYNC_COLS.filter((c) => String(cols[c] ?? '') !== String(old[c] ?? ''));
        // the PIN box is new each time it is sealed, so the PIN is compared by its hash and only re-sealed on change
        if (!diff.includes('pin_hash')) delete cols.pin_box;
        else if (!('pin_box' in cols)) cols.pin_box = '';
        if (diff.length || String(old.status ?? '') === 'Removed') {
          const set = { ...cols, status: '', updated_at: Date.now() } as Record<string, Cell>;
          delete set.trip_key;
          const names = Object.keys(set);
          stmts.push(db.prepare('UPDATE trips SET ' + names.map((n) => n + ' = ?').join(', ') + ' WHERE id = ?')
            .bind(...names.map((n) => set[n]!), Number(old.id)));
          changed++;
        }
      }
      // an empty read is more likely a hiccup than JY deleting every trip: nothing is marked Removed then
      if (rows.length) {
        for (const [key, old] of have) {
          if (seen.has(key) || String(old.status ?? '') === 'Removed') continue;
          stmts.push(db.prepare("UPDATE trips SET status = 'Removed', updated_at = ?1 WHERE id = ?2").bind(Date.now(), Number(old.id)));
          removed++;
        }
      }
      if (stmts.length) await db.batch(stmts);
      return { added, changed, removed };
    }
    default:
      // the trip inbox, its files, the task passes and first drafts (task 63)
      return inboxOp(db, files, stage, body);
  }
}
