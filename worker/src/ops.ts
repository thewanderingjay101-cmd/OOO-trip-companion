// The Ops portal's writes (task 67, 11 Dec 2026): owners, closing, replies, fixes and the Audit trail, on the D1
// tables of migration 0002 (staff, cases, audit).
//
// Sign-in and the records a case is made from are still in Apps Script until tasks 61 and 62, so each call here asks
// the stage's Apps Script first: staffMe (or opsReply / opsFix, which check the staff role themselves) proves the
// session is a staff member's, and opsToday / opsCase bring the queue and the case. Only then does the Worker read or
// write D1. A call that Apps Script refuses (signin, notstaff) never reaches D1.

import type { AuditEntry, CaseState, OpsItem } from '../../shared/ops.ts';
import { CLOSE_REASONS, FIXES } from '../../shared/ops.ts';
import type { CallContext } from './calls.ts';

/** An error the page should see as its code (like Apps Script's own codes), not as a JF- reference. */
export class CallError extends Error {
  code: string;
  ref?: string;
  constructor(code: string, ref?: string) {
    super(code);
    this.code = code;
    this.ref = ref;
  }
}

/** Calls the stage's Apps Script and returns its parsed result, or throws its error as a CallError. */
export async function appsScript<T>(ctx: CallContext, fn: string, args: unknown[]): Promise<T> {
  const api = ctx.stage === 'live' ? ctx.env.LIVE_API : ctx.env.TEST_API;
  if (!api) throw new CallError('noserver');
  let res: Response;
  try {
    res = await fetch(api, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ fn, args }), redirect: 'follow' });
  } catch {
    throw new CallError('http 502');
  }
  let j: { ok?: boolean; result?: string; error?: string; ref?: string };
  try { j = (await res.json()) as typeof j; } catch { throw new CallError('http ' + res.status); }
  if (!j.ok) throw new CallError(String(j.error || 'error'), j.ref);
  return JSON.parse(String(j.result)) as T;
}

// ---- arguments: the page's values are checked here, never trusted

function str(v: unknown, max: number): string {
  return typeof v === 'string' ? v.trim().slice(0, max) : '';
}
function email(v: unknown): string {
  const e = str(v, 200).toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) ? e : '';
}
function token(v: unknown): string {
  const t = str(v, 100);
  if (!/^[a-f0-9]{64}$/.test(t)) throw new CallError('signin');
  return t;
}
export function opsItem(v: unknown): OpsItem {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  const key = str(o.key, 120);
  if (!key) throw new CallError('nothing');
  return { key, source: str(o.source, 20) || 'Help', kind: str(o.kind, 30), trip: str(o.trip, 64), email: email(o.email) };
}

// ---- D1

interface StaffMe { email: string; name: string; role: string }
interface CaseRow {
  ref: string; source: string; kind: string; trip: string; email: string; owner: string; status: string;
  opened_at: number; closed_at: number | null; closed_reason: string; last_reply_at: number | null; updated_at: number;
}
interface AuditRow {
  id: number; at: number; staff: string; action: string; case_ref: string; trip: string; person: string; detail: string; reason: string; result: string;
}

/** Adds or refreshes the staff row (name and role from the backend's staff check). */
async function seenStaff(db: D1Database, me: StaffMe, now: number): Promise<void> {
  await db.prepare(
    'INSERT INTO staff (email, name, role, active, added_at, seen_at) VALUES (?1, ?2, ?3, 1, ?4, ?4) ' +
    "ON CONFLICT(email) DO UPDATE SET name = CASE WHEN excluded.name = '' THEN staff.name ELSE excluded.name END, role = excluded.role, seen_at = excluded.seen_at"
  ).bind(me.email, me.name || '', me.role || 'Owner', now).run();
}

async function staffNames(db: D1Database): Promise<Record<string, string>> {
  const r = await db.prepare('SELECT email, name FROM staff').all<{ email: string; name: string }>();
  const out: Record<string, string> = {};
  for (const s of r.results) out[s.email] = s.name || s.email.split('@')[0]!;
  return out;
}

/** Makes sure the case row exists (opened now if new), then applies `set`. */
async function upsertCase(db: D1Database, it: OpsItem, now: number, set: Partial<Pick<CaseRow, 'owner' | 'status' | 'closed_at' | 'closed_reason' | 'last_reply_at'>>): Promise<CaseRow> {
  await db.prepare(
    'INSERT INTO cases (ref, source, kind, trip, email, opened_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6) ON CONFLICT(ref) DO NOTHING'
  ).bind(it.key, it.source, it.kind || '', it.trip || '', it.email || '', now).run();
  const cols = Object.keys(set) as (keyof typeof set)[];
  if (cols.length) {
    await db.prepare(`UPDATE cases SET ${cols.map((c, i) => `${c} = ?${i + 2}`).join(', ')}, updated_at = ?${cols.length + 2} WHERE ref = ?1`)
      .bind(it.key, ...cols.map(c => set[c] ?? null), now).run();
  }
  return (await db.prepare('SELECT * FROM cases WHERE ref = ?1').bind(it.key).first<CaseRow>())!;
}

async function audit(db: D1Database, a: Omit<AuditRow, 'id'>): Promise<void> {
  await db.prepare('INSERT INTO audit (at, staff, action, case_ref, trip, person, detail, reason, result) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)')
    .bind(a.at, a.staff, a.action, a.case_ref, a.trip, a.person, a.detail.slice(0, 500), a.reason.slice(0, 300), a.result.slice(0, 120)).run();
}

function stateOf(r: CaseRow, names: Record<string, string>): CaseState {
  return {
    key: r.ref, owner: r.owner, ownerName: r.owner ? names[r.owner] || r.owner.split('@')[0]! : '', status: r.status === 'closed' ? 'closed' : 'open',
    closedAt: r.closed_at, closedReason: r.closed_reason, lastReplyAt: r.last_reply_at, updatedAt: r.updated_at
  };
}

function entryOf(r: AuditRow, names: Record<string, string>): AuditEntry {
  return { id: r.id, at: r.at, staff: r.staff, staffName: names[r.staff] || r.staff.split('@')[0]!, action: r.action, caseRef: r.case_ref, trip: r.trip, person: r.person, detail: r.detail, reason: r.reason, result: r.result };
}

/** Errors that mean "not staff": nothing is written, not even an Audit line. */
const REFUSED = new Set(['signin', 'notstaff', 'badcall', 'noserver']);

/** What opsReply and opsFix (Apps Script) add to every answer: who did it, from their own staff check. */
interface ByStaff { by: string; role: string }

/**
 * Runs an Apps Script action and writes its Audit line, whether it worked or not. `line` gets the action's answer
 * (null when it failed) and gives the line. A refusal (not signed in, not staff) writes nothing.
 */
async function act<T extends ByStaff>(ctx: CallContext, tok: string, fn: string, args: unknown[], line: (r: T | null) => Omit<AuditRow, 'id' | 'at' | 'staff' | 'result'>): Promise<{ me: string; result: T }> {
  const now = Date.now();
  let result: T;
  try {
    result = await appsScript<T>(ctx, fn, args);
  } catch (err) {
    const code = err instanceof CallError ? err.code : 'error';
    if (!REFUSED.has(code)) {
      try {
        const me = await appsScript<StaffMe>(ctx, 'staffMe', [tok]);
        await audit(ctx.db, { ...line(null), at: now, staff: me.email, result: 'failed: ' + code });
      } catch { /* not staff after all: no line */ }
    }
    throw err;
  }
  const me = email(result.by);
  if (!me) throw new CallError('notstaff');
  await seenStaff(ctx.db, { email: me, name: '', role: result.role || 'Owner' }, now);
  await audit(ctx.db, { ...line(result), at: now, staff: me, result: 'ok' });
  return { me, result };
}

// ---- the calls

type Item = Record<string, unknown> & { ref: string; source: string; due?: number; until?: number };

export const opsHandlers = {
  /** The Today queue from Apps Script, with each item's owner and status from D1. Closed items come back in `closed`. */
  async opsToday(ctx: CallContext, tokIn: unknown) {
    const tok = token(tokIn);
    const r = await appsScript<Record<string, unknown> & { items: Item[]; me: StaffMe }>(ctx, 'opsToday', [tok]);
    const names = await staffNames(ctx.db);
    const keyOf = (i: Item) => (i.source === 'Lockout' ? `${i.ref}@${i.until ?? i.due ?? 0}` : i.ref);
    // the queue's own keys, however long ago the case was touched (D1 takes at most 100 bound values a statement)
    const keys = [...new Set(r.items.map(keyOf))];
    const byKey = new Map<string, CaseRow>();
    for (let k = 0; k < keys.length; k += 90) {
      const part = keys.slice(k, k + 90);
      const rows = await ctx.db.prepare(`SELECT * FROM cases WHERE ref IN (${part.map((_, i) => '?' + (i + 1)).join(', ')})`).bind(...part).all<CaseRow>();
      for (const c of rows.results) byKey.set(c.ref, c);
    }
    const open: Item[] = [], closed: Item[] = [];
    for (const i of r.items) {
      const key = keyOf(i);
      const c = byKey.get(key);
      const it = { ...i, key, state: c ? stateOf(c, names) : null };
      (c && c.status === 'closed' ? closed : open).push(it);
    }
    return { ...r, items: open, closed, staff: names };
  },

  /** One case from Apps Script, with its owner, status and Audit lines from D1. */
  async opsCase(ctx: CallContext, tokIn: unknown, refIn: unknown) {
    const tok = token(tokIn), ref = str(refIn, 120);
    const r = await appsScript<Record<string, unknown>>(ctx, 'opsCase', [tok, ref]);
    const names = await staffNames(ctx.db);
    const c = await ctx.db.prepare('SELECT * FROM cases WHERE ref = ?1').bind(ref).first<CaseRow>();
    const h = await ctx.db.prepare('SELECT * FROM audit WHERE case_ref = ?1 ORDER BY at, id LIMIT 200').bind(ref).all<AuditRow>();
    return { ...r, state: c ? stateOf(c, names) : null, history: h.results.map(a => entryOf(a, names)), staff: names };
  },

  /** Sets the owner ('' for nobody). Only a staff member can be the owner. */
  async opsAssign(ctx: CallContext, tokIn: unknown, itemIn: unknown, ownerIn: unknown) {
    const tok = token(tokIn), it = opsItem(itemIn), now = Date.now();
    const me = await appsScript<StaffMe>(ctx, 'staffMe', [tok]);
    await seenStaff(ctx.db, me, now);
    const owner = ownerIn === '' ? '' : email(ownerIn);
    if (ownerIn !== '' && !owner) throw new CallError('bademail');
    if (owner && owner !== me.email && !(await ctx.db.prepare('SELECT 1 AS y FROM staff WHERE email = ?1 AND active = 1').bind(owner).first())) throw new CallError('notstaff');
    const before = await ctx.db.prepare('SELECT owner FROM cases WHERE ref = ?1').bind(it.key).first<{ owner: string }>();
    const row = await upsertCase(ctx.db, it, now, { owner });
    await audit(ctx.db, { at: now, staff: me.email, action: 'assign', case_ref: it.key, trip: it.trip || '', person: it.email || '',
      detail: `${before?.owner || 'nobody'} → ${owner || 'nobody'}`, reason: '', result: 'ok' });
    return { state: stateOf(row, await staffNames(ctx.db)) };
  },

  async opsClose(ctx: CallContext, tokIn: unknown, itemIn: unknown, reasonIn: unknown, noteIn: unknown) {
    const tok = token(tokIn), it = opsItem(itemIn), now = Date.now();
    const reason = str(reasonIn, 30);
    if (!(CLOSE_REASONS as readonly string[]).includes(reason)) throw new CallError('badvalue');
    const note = str(noteIn, 300);
    const me = await appsScript<StaffMe>(ctx, 'staffMe', [tok]);
    await seenStaff(ctx.db, me, now);
    const row = await upsertCase(ctx.db, it, now, { status: 'closed', closed_at: now, closed_reason: reason });
    await audit(ctx.db, { at: now, staff: me.email, action: 'close', case_ref: it.key, trip: it.trip || '', person: it.email || '', detail: reason, reason: note, result: 'ok' });
    return { state: stateOf(row, await staffNames(ctx.db)) };
  },

  async opsReopen(ctx: CallContext, tokIn: unknown, itemIn: unknown) {
    const tok = token(tokIn), it = opsItem(itemIn), now = Date.now();
    const me = await appsScript<StaffMe>(ctx, 'staffMe', [tok]);
    await seenStaff(ctx.db, me, now);
    const row = await upsertCase(ctx.db, it, now, { status: 'open', closed_at: null, closed_reason: '' });
    await audit(ctx.db, { at: now, staff: me.email, action: 'reopen', case_ref: it.key, trip: it.trip || '', person: it.email || '', detail: '', reason: '', result: 'ok' });
    return { state: stateOf(row, await staffNames(ctx.db)) };
  },

  /** Emails the reply (Apps Script, from hello@), logs it, and closes the case as Answered when `close` is true. */
  async opsReply(ctx: CallContext, tokIn: unknown, itemIn: unknown, textIn: unknown, closeIn: unknown) {
    const tok = token(tokIn), it = opsItem(itemIn);
    const text = str(textIn, 2000);
    if (!text) throw new CallError('empty');
    const { me, result } = await act<ByStaff & { to: string; provider: string }>(ctx, tok, 'opsReply', [tok, it.key, text],
      (r) => ({ action: 'reply', case_ref: it.key, trip: it.trip || '', person: r?.to || it.email || '', detail: text.slice(0, 500), reason: '' }));
    const now = Date.now();
    const close = closeIn === true;
    const row = await upsertCase(ctx.db, it, now, close ? { last_reply_at: now, status: 'closed', closed_at: now, closed_reason: 'Answered' } : { last_reply_at: now });
    if (close) {
      await audit(ctx.db, { at: now, staff: me, action: 'close', case_ref: it.key, trip: it.trip || '', person: it.email || '', detail: 'Answered', reason: 'Sent and closed', result: 'ok' });
    }
    return { to: result.to, provider: result.provider, state: stateOf(row, await staffNames(ctx.db)) };
  },

  /** One fix (Apps Script opsFix), logged on the case (or on the person when there is no case). */
  async opsFix(ctx: CallContext, tokIn: unknown, itemIn: unknown, fixIn: unknown, targetIn: unknown) {
    const tok = token(tokIn), it = opsItem(itemIn);
    const fix = str(fixIn, 30);
    if (!(FIXES as readonly string[]).includes(fix)) throw new CallError('badvalue');
    const target = email(targetIn) || it.email || '';
    if (!target) throw new CallError('bademail');
    const caseRef = it.source === 'Person' ? '' : it.key;
    const { result } = await act<ByStaff & { done: boolean; note: string }>(ctx, tok, 'opsFix', [tok, fix, target, it.trip || ''],
      (r) => ({ action: fix, case_ref: caseRef, trip: it.trip || '', person: target, detail: r?.note || '', reason: '' }));
    const state = caseRef ? stateOf(await upsertCase(ctx.db, it, Date.now(), {}), await staffNames(ctx.db)) : null;
    return { note: result.note, state };
  },

  /** The Audit trail, newest first: everything, one case, or one person. At most 200 lines. */
  async opsAudit(ctx: CallContext, tokIn: unknown, filterIn: unknown) {
    const tok = token(tokIn);
    await appsScript<StaffMe>(ctx, 'staffMe', [tok]);
    const f = (filterIn && typeof filterIn === 'object' ? filterIn : {}) as Record<string, unknown>;
    const ref = str(f.ref, 120), person = email(f.person);
    const sql = 'SELECT * FROM audit' + (ref ? ' WHERE case_ref = ?1' : person ? ' WHERE person = ?1' : '') + ' ORDER BY at DESC, id DESC LIMIT 200';
    const q = ctx.db.prepare(sql);
    const r = await (ref || person ? q.bind(ref || person) : q).all<AuditRow>();
    const names = await staffNames(ctx.db);
    return { now: Date.now(), entries: r.results.map(a => entryOf(a, names)) };
  }
};
