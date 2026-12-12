// logSignal (task 63, Agency data foundation, 12 Dec 2026): taps on buttons that already exist (Find it, Maps, Call,
// Switch?), recorded append-only in the signals table as the demand signal for later. Nothing is shown to anyone and
// the page never waits for it. Only signed-in members of the trip are recorded, as people.id, never an email; anything
// else (a trip-PIN phone, an unknown session, a full day's quota) answers {logged: false} without an error.

import type { SignalKind } from '../../shared/calls.ts';
import type { CallContext } from './calls.ts';

const KINDS: SignalKind[] = ['book_this_tap', 'maps_tap', 'call_tap', 'save_added', 'switch_shown', 'switch_accepted', 'option_requested', 'place_question'];
/** Most signals one person may add in a day (a stuck button can't fill the table). */
export const SIGNALS_PER_DAY = 300;

/** Apps Script's tokenHash_ (Members.js): base64url SHA-256 of 'jf-session|' + token, without padding. */
async function tokenHash(token: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode('jf-session|' + token)));
  let s = '';
  for (const b of d) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function logSignal(ctx: CallContext, key: string, cred: string, kind: SignalKind, value: string): Promise<{ logged: boolean }> {
  const no = { logged: false };
  const trip = String(key ?? '').trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(trip) || !KINDS.includes(kind)) return no;
  const c = String(cred ?? '');
  if (!/^s:[A-Za-z0-9_-]{16,200}$/.test(c)) return no;  // signed-in sessions only
  const db = ctx.db;
  const s = await db.prepare('SELECT email, expires FROM sessions WHERE token_hash = ?1 ORDER BY id DESC LIMIT 1').bind(await tokenHash(c.slice(2))).first<{ email: string; expires: string }>();
  if (!s || !(new Date(String(s.expires)).getTime() > Date.now())) return no;
  const email = String(s.email || '').trim().toLowerCase();
  const m = await db.prepare("SELECT id FROM members WHERE trip = ?1 AND LOWER(email) = ?2 AND COALESCE(status, '') != 'Removed' LIMIT 1").bind(trip, email).first();
  if (!m) return no;
  const person = await db.prepare('SELECT id FROM people WHERE LOWER(email) = ?1 ORDER BY id LIMIT 1').bind(email).first<{ id: number }>();
  if (!person) return no;
  const since = Date.now() - 86400e3;
  const n = await db.prepare('SELECT COUNT(*) AS n FROM signals WHERE person_id = ?1 AND at > ?2').bind(person.id, since).first<{ n: number }>();
  if (n && n.n >= SIGNALS_PER_DAY) return no;
  await db.prepare('INSERT INTO signals (at, trip, person_id, kind, value) VALUES (?1, ?2, ?3, ?4, ?5)')
    .bind(Date.now(), trip, Number(person.id), kind, String(value ?? '').replace(/[\u0000-\u001f]+/g, ' ').slice(0, 300)).run();
  return { logged: true };
}
