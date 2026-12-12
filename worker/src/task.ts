// The Claude tasks' door to one trip's inbox and files (task 63, backend move 4, 12 Dec 2026).
//
// Apply now, the expense run, questions and photo reading, and first drafts still run as Claude routines (until the
// API engine takes them over). Once a project keeps its inboxes in D1 (DATA_STORE_INBOX = d1) there is no inbox
// spreadsheet for them to open, so Apps Script gives each run a pass (bridge op taskPass) and the task's start message
// says to use this route with it:
//
//   GET  /beta/api/task?op=inbox            the trip's inbox rows, each with its files listed
//   GET  /beta/api/task?op=file&row=N&n=K   one file of a row (the bytes, with its type); Drive links are opened as before
//   POST /beta/api/task {op: 'set', row, status, reply, done, change, reason, reasonText}
//   POST /beta/api/task {op: 'booking', row, kind, supplier, channel, code, bookedAt, forDate, partySize, amount, currency, amountSgd, status, source, cancelRule}
//   POST /beta/api/task {op: 'draft', rows: [{day, time, type, name, info, notes, for}]}   (draft passes only)
//
// The pass goes in "Authorization: Bearer <pass>" (or ?pass=). /api/task is live and answers only on the live hosts.
// A pass reaches one trip and nothing else, lasts 6 hours and 500 calls, and its kind limits which Status changes it may
// make, so a message that talks a task into misbehaving can't reach another trip, the ledger or anyone's details.

import type { Env, Stage } from './env.ts';
import { InboxError, fileBytes, fileRow, inboxRows, inboxSet, sha256 } from './inbox.ts';

export function taskStage(pathname: string): Stage | null {
  if (pathname === '/api/task') return 'live';
  if (pathname === '/beta/api/task') return 'test';
  return null;
}

const HEADERS = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };
const MAX_USES = 500;
const MAX_BODY = 512 * 1024;

function reply(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: HEADERS });
}

/** Which Status changes each kind of task may make: from (what the row says now) → to. */
export const MOVES: Record<string, { from: string[]; to: string[] }> = {
  apply: { from: ['waiting', 'pending', 'needs jy'], to: ['done', 'pending', 'skipped', 'waiting'] },
  expense: { from: ['waiting', 'pending', 'needs jy'], to: ['done', 'pending', 'skipped', 'waiting'] },
  ask: { from: ['asking', 'reading'], to: ['done', 'pending', 'read'] },
  draft: { from: ['drafting'], to: ['plan ready', 'drafting'] }
};

/** The reason codes Apply now gives for each change (Agency data foundation, stop_events.reason). */
export const REASONS = ['closed', 'sold_out', 'weather', 'queue', 'tired', 'price', 'too_far', 'group_vote', 'better_find', 'asked', 'booking', 'expense', 'other'];
export const CHANGES = ['added', 'moved', 'swapped', 'removed', 'booked', 'cancelled', 'expense', 'answer', 'saved', 'none'];
const BOOKING_KINDS = ['flight', 'hotel', 'car', 'restaurant', 'experience', 'transfer', 'ticket'];
const BOOKING_STATUS = ['to_book', 'requested', 'confirmed', 'cancelled', 'no_show', 'used'];

interface Pass { pass_hash: string; trip: string; kind: string; run: string; rows: string; expires: number; uses: number }

function liveHost(env: Env, host: string): boolean {
  return String(env.LIVE_HOSTS || '').split(',').map((h) => h.trim().toLowerCase()).filter(Boolean).includes(host.toLowerCase());
}

function short(v: unknown, max: number): string { return v == null ? '' : String(v).replace(/[\u0000-\u0008\u000b-\u001f]/g, ' ').slice(0, max); }
function oneOf(v: unknown, list: string[]): string | null {
  const s = String(v ?? '').trim().toLowerCase();
  return s && list.includes(s) ? s : null;
}

export async function taskRoute(request: Request, env: Env, stage: Stage): Promise<Response> {
  const url = new URL(request.url);
  if (stage === 'live' && !liveHost(env, url.hostname)) return reply({ ok: false, error: 'nolive' }, 403);
  const auth = request.headers.get('Authorization') || '';
  const given = /^Bearer\s+([a-f0-9]{48})$/i.exec(auth)?.[1] || /^[a-f0-9]{48}$/i.exec(url.searchParams.get('pass') || '')?.[0] || '';
  if (!given) return reply({ ok: false, error: 'nopass' }, 401);
  const db = stage === 'live' ? env.DB : env.DB_TEST;
  const bucket = stage === 'live' ? env.FILES : env.FILES_TEST;
  const p = await db.prepare('SELECT * FROM task_passes WHERE pass_hash = ?1').bind(await sha256(given.toLowerCase())).first<Pass>();
  if (!p || p.expires < Date.now()) return reply({ ok: false, error: 'nopass' }, 401);
  if (p.uses >= MAX_USES) return reply({ ok: false, error: 'cap' }, 429);
  await db.prepare('UPDATE task_passes SET uses = uses + 1 WHERE pass_hash = ?1').bind(p.pass_hash).run();
  try {
    if (request.method === 'GET') return await taskGet(db, bucket, stage, p, url);
    if (request.method !== 'POST') return reply({ ok: false, error: 'method' }, 405);
    const raw = await request.text();
    if (raw.length > MAX_BODY) return reply({ ok: false, error: 'big' }, 413);
    let body: Record<string, unknown>;
    try { body = JSON.parse(raw) as Record<string, unknown>; } catch { return reply({ ok: false, error: 'badcall' }, 400); }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return reply({ ok: false, error: 'badcall' }, 400);
    return reply({ ok: true, ...(await taskPost(db, p, body)) });
  } catch (err) {
    if (err instanceof InboxError) return reply({ ok: false, error: err.code }, err.status);
    const ref = 'JF-' + crypto.randomUUID().slice(0, 6).toUpperCase();
    console.error(ref, 'task', err instanceof Error ? err.stack || err.message : String(err));
    return reply({ ok: false, error: 'error', ref }, 500);
  }
}

/** A row's files as the task sees them: R2 files by number, Drive links as they are. */
function filesOf(attachment: string): { n: number; r2?: string; link?: string }[] {
  return String(attachment || '').split(/\n+/).map((s) => s.trim()).filter(Boolean).map((s, n) =>
    /^r2:[a-f0-9]{32}$/.test(s) ? { n, r2: s.slice(3) } : { n, link: s });
}

async function taskGet(db: D1Database, bucket: R2Bucket | undefined, stage: Stage, p: Pass, url: URL): Promise<Response> {
  const op = url.searchParams.get('op') || 'inbox';
  const rows = await inboxRows(db, p.trip);
  if (op === 'inbox') {
    const out = [];
    for (const m of rows) {
      const files = [];
      for (const f of filesOf(m.file)) {
        if (f.link) { files.push({ n: f.n, drive: f.link }); continue; }
        const fr = await fileRow(db, p.trip, f.r2!);
        files.push({ n: f.n, name: fr ? fr.name : 'file', mime: fr ? fr.mime : '', gone: !fr || !!fr.removed });
      }
      out.push({ row: m.row, time: m.time, from: m.from, message: m.text, status: m.status, reply: m.reply, done: m.done, re: m.re || '', files });
    }
    return reply({ ok: true, trip: p.trip, kind: p.kind, run: p.run, rows: out, only: p.rows ? p.rows.split(',').map(Number) : [] });
  }
  if (op === 'file') {
    const m = rows.find((r) => r.row === Number(url.searchParams.get('row')));
    const f = m ? filesOf(m.file)[Number(url.searchParams.get('n')) || 0] : undefined;
    if (!f) return reply({ ok: false, error: 'nothing' }, 404);
    if (f.link) return reply({ ok: false, error: 'drive', link: f.link }, 404);
    const fr = await fileRow(db, p.trip, f.r2!);
    const bytes = fr ? await fileBytes(bucket, stage, fr) : null;
    if (!fr || !bytes) return reply({ ok: false, error: 'gone' }, 404);
    return new Response(bytes, { headers: { 'Content-Type': fr.mime, 'Cache-Control': 'no-store',
      'Content-Disposition': 'inline; filename="' + fr.name.replace(/[^\w .()-]+/g, '_') + '"' } });
  }
  return reply({ ok: false, error: 'badop' }, 400);
}

async function taskPost(db: D1Database, p: Pass, body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const by = p.kind + ':' + p.run;
  switch (body.op) {
    case 'set': {
      const row = Number(body.row);
      if (!Number.isInteger(row) || row < 2) throw new InboxError('badrow');
      const moves = MOVES[p.kind]!;
      const values: Record<string, unknown> = {};
      if (body.status != null) {
        const to = oneOf(body.status, moves.to);
        if (!to) throw new InboxError('badstatus');
        values.status = to === 'plan ready' ? 'Plan ready' : to.charAt(0).toUpperCase() + to.slice(1);
      }
      if (body.reply != null) values.reply = short(body.reply, 1000);
      if (body.done != null) {
        const d = short(body.done, 20).trim();
        if (d && !/^\d{4}-\d{2}-\d{2}( \d{2}:\d{2})?$/.test(d)) throw new InboxError('baddone');
        values.done = d;
      }
      if (body.change != null) { const c = oneOf(body.change, CHANGES); if (!c) throw new InboxError('badchange'); values.change = c; }
      if (body.reason != null) { const r = oneOf(body.reason, REASONS); if (!r) throw new InboxError('badreason'); values.reason = r; }
      if (body.reasonText != null) values.reasonText = short(body.reasonText, 300);
      if (!Object.keys(values).length) throw new InboxError('empty');
      // only rows in a state this kind of task works on; a row the app changed meanwhile (cancelled, voting) is left alone
      const n = await inboxSet(db, p.trip, row, values, moves.from, by);
      if (!n) throw new InboxError('notyours', 409);
      return { changed: n };
    }
    case 'booking': {
      if (p.kind !== 'apply' && p.kind !== 'expense') throw new InboxError('badkind', 403);
      const kind = oneOf(body.kind, BOOKING_KINDS);
      if (!kind) throw new InboxError('badkind');
      const amount = body.amount == null || body.amount === '' ? null : Number(body.amount);
      if (amount != null && !(Number.isInteger(amount) && amount >= 0 && amount < 1e12)) throw new InboxError('badamount');
      const sgd = body.amountSgd == null || body.amountSgd === '' ? null : Number(body.amountSgd);
      const party = body.partySize == null || body.partySize === '' ? null : Math.floor(Number(body.partySize)) || null;
      const row = Number(body.row);
      const res = await db.prepare('INSERT INTO bookings (trip, inbox_row, kind, supplier, channel, code, booked_at, for_date, party_size, ' +
        'amount_minor, currency, amount_sgd, status, source, cancel_rule, created, run) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17) RETURNING id')
        .bind(p.trip, Number.isInteger(row) && row >= 2 ? row : null, kind, short(body.supplier, 120) || null, short(body.channel, 40).toLowerCase() || null,
          short(body.code, 60) || null, short(body.bookedAt, 25) || null, short(body.forDate, 25) || null, party, amount,
          short(body.currency, 3).toUpperCase() || null, sgd != null && Number.isFinite(sgd) ? sgd : null, oneOf(body.status, BOOKING_STATUS) || 'confirmed',
          oneOf(body.source, ['email', 'photo', 'chat', 'manual']) || 'chat', short(body.cancelRule, 300) || null, Date.now(), short(p.run, 60))
        .first<{ id: number }>();
      return { id: res ? Number(res.id) : 0 };
    }
    case 'draft': {
      if (p.kind !== 'draft') throw new InboxError('badkind', 403);
      if (!Array.isArray(body.rows) || body.rows.length > 400) throw new InboxError('badrows');
      const stmts = (body.rows as Record<string, unknown>[]).map((r) => db.prepare('INSERT INTO draft_rows (trip, day, time, type, name, info, notes, for_text) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)')
        .bind(p.trip, short(r.day, 20), short(r.time, 20), short(r.type, 30), short(r.name, 300), short(r.info, 2000), short(r.notes, 4000), short(r.for, 200)));
      if (body.replace === true) stmts.unshift(db.prepare('DELETE FROM draft_rows WHERE trip = ?1').bind(p.trip));
      if (stmts.length) await db.batch(stmts);
      return { added: (body.rows as unknown[]).length };
    }
    default:
      throw new InboxError('badop');
  }
}

