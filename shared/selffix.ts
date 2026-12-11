// Sign-in self-fixes (Ops portal phase 1, task 67; concept page section 8, "instant rule-based checks").
//
// When signing in goes wrong, the app should say what happened and what to do, with no model call and no person:
// a bounced code says "did you mean …", the code limit and the locks say when they end. These are the rules, as
// pure functions with no I/O, so the app (task 71), the Worker and the Ops portal's Case screen all give the same
// answer, and tests/selffix_test.ts checks them. Nothing calls them yet: the app wiring comes with its own screens.
//
// Guardrails (concept page section 8): a suggestion only ever names an address that is already on an invite for
// this person's trips, or the typed address with a common domain typo fixed. It never shows other people's
// emails, PINs or codes.

/** Limits the backend uses today (app/appscript/Auth.js and Code.js). Kept here so messages match. */
export const CODES_PER_HOUR = 5;
export const PIN_LOCK_MINUTES = 10;
export const LONG_LOCK_HOURS = 24;
export const ANY_LONG_LOCK_HOURS = 6;

/** Mail domains people mistype most, and what they meant. */
const COMMON_DOMAINS = [
  'gmail.com', 'googlemail.com', 'yahoo.com', 'yahoo.com.sg', 'hotmail.com', 'outlook.com', 'live.com', 'icloud.com',
  'me.com', 'aol.com', 'protonmail.com', 'proton.me', 'singnet.com.sg'
];

/** Real providers that sit one letter from a common one: never "fixed". */
const REAL_DOMAINS = ['mail.com', 'email.com', 'ymail.com', 'gmx.com', 'live.co.uk', 'hotmail.co.uk', 'me.com', 'mac.com', 'qq.com'];

/** Edit distance (insert, delete, swap a letter, or swap two neighbours), small strings only. */
export function editDistance(a: string, b: string): number {
  const m = a.length, n = b.length;
  const d: number[][] = Array.from({ length: m + 1 }, (_, i) => Array.from({ length: n + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)));
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const row = d[i]!, prev = d[i - 1]!;
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      row[j] = Math.min(prev[j]! + 1, row[j - 1]! + 1, prev[j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) row[j] = Math.min(row[j]!, d[i - 2]![j - 2]! + 1);
    }
  }
  return d[m]![n]!;
}

export function normEmail(e: string): string {
  return String(e || '').trim().toLowerCase();
}

function split(e: string): [string, string] {
  const at = e.lastIndexOf('@');
  return at < 0 ? [e, ''] : [e.slice(0, at), e.slice(at + 1)];
}

/** The typed address with a common domain typo fixed ("gmial.com" to "gmail.com"), or '' when nothing fits. */
export function fixDomainTypo(typed: string): string {
  const [local, domain] = split(normEmail(typed));
  if (!local || !domain || COMMON_DOMAINS.includes(domain) || REAL_DOMAINS.includes(domain)) return '';
  let best = '', bestD = 3;
  for (const c of COMMON_DOMAINS) {
    const dist = editDistance(domain, c);
    if (dist < bestD) { best = c; bestD = dist; }
  }
  // one slip for short domains, two for longer ones; never a different provider that is merely close
  return best && bestD <= (best.length > 9 ? 2 : 1) ? local + '@' + best : '';
}

/**
 * The invited address the person most likely meant, from the invites on the trip they are trying to join.
 * Same domain, and the typed name is a shortened form of the invited one ("mei.t" for "mei.tan") or one or two
 * slips from it. '' when none is close enough, or when two are equally close (never guess between people).
 */
export function closestInvite(typed: string, invited: readonly string[]): string {
  const t = normEmail(typed);
  const [tl, td] = split(t);
  if (!tl || !td) return '';
  let best = '', bestD = Infinity, tie = false;
  for (const raw of invited) {
    const e = normEmail(raw);
    if (!e || e === t) continue;
    const [l, d] = split(e);
    if (d !== td) continue;
    const prefix = tl.length >= 3 && l.startsWith(tl);
    const dist = prefix ? 0.5 : editDistance(tl, l);
    if (dist > 2 || (!prefix && dist > Math.floor(l.length / 3))) continue;
    if (dist < bestD) { best = e; bestD = dist; tie = false; } else if (dist === bestD) tie = true;
  }
  return tie ? '' : best;
}

/** What went wrong, as the backend sees it. Times are milliseconds since 1970. */
export type SignInProblem =
  | { kind: 'bounced'; typed: string; invited: readonly string[] }
  | { kind: 'codelimit'; requestedAt: readonly number[]; now: number }
  | { kind: 'locked'; until: number; now: number; tz: string }
  | { kind: 'lockedlong'; until: number; now: number; tz: string; trip: boolean };

export interface SelfFix {
  /** What the person reads, in the app's plain voice. */
  message: string;
  /** A one-tap fix to offer, if any. */
  action?: { kind: 'useEmail'; email: string } | { kind: 'waitUntil'; at: number };
  /** Hand to a person (a Case) instead of only explaining. */
  handOver: boolean;
}

/** "8:14 PM" in the person's time zone (the trip's, else the phone's). */
export function clock(ms: number, tz: string): string {
  return new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZone: tz || 'UTC' }).format(new Date(ms));
}

/** When the next code can be asked for: the oldest request in the last hour, plus an hour. */
export function codeLimitEnds(requestedAt: readonly number[], now: number, perHour = CODES_PER_HOUR): number | null {
  const hour = 3600e3;
  const recent = requestedAt.filter(t => t > now - hour && t <= now).sort((a, b) => a - b);
  if (recent.length < perHour) return null;
  return recent[recent.length - perHour]! + hour;
}

/** The rule for each problem. Never throws; an unknown or stale problem hands over with a plain message. */
export function selfFix(p: SignInProblem, tz = 'Asia/Singapore'): SelfFix {
  switch (p.kind) {
    case 'bounced': {
      const invite = closestInvite(p.typed, p.invited);
      if (invite) return { message: `We couldn't deliver to ${normEmail(p.typed)}. Your invite went to ${invite}. Did you mean that one?`, action: { kind: 'useEmail', email: invite }, handOver: false };
      const fixed = fixDomainTypo(p.typed);
      if (fixed) return { message: `We couldn't deliver to ${normEmail(p.typed)}. Did you mean ${fixed}?`, action: { kind: 'useEmail', email: fixed }, handOver: false };
      return { message: `We couldn't deliver to ${normEmail(p.typed)}. Check the address, or ask your organiser which email they invited.`, handOver: true };
    }
    case 'codelimit': {
      const at = codeLimitEnds(p.requestedAt, p.now);
      if (at == null) return { message: 'You can ask for a new code now.', handOver: false };
      return { message: `That's ${CODES_PER_HOUR} codes in an hour, the most we send. You can ask for a new one at ${clock(at, tz)}. Your last code still works for 10 minutes after it was sent.`, action: { kind: 'waitUntil', at }, handOver: false };
    }
    case 'locked':
    case 'lockedlong': {
      const tzName = p.tz || tz;
      if (!(p.until > p.now)) return { message: 'The pause has ended. You can try again now.', handOver: false };
      const long = p.kind === 'lockedlong';
      const who = long && p.trip ? ' The organiser has been told.' : '';
      return {
        message: `Typing a PIN is paused after too many wrong tries. You can try again at ${clock(p.until, tzName)}.${who} Signing in with your email works now.`,
        action: { kind: 'waitUntil', at: p.until },
        // a short lock ends by itself; a long one stops a whole trip's PIN entry, so staff should see it
        handOver: long
      };
    }
  }
}
