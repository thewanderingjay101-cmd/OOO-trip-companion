// Made-up rows for `npm run dev` with ?sample (local development and screenshots only; never in the build).
import { useTransport, SESSION_KEY, STAGE } from '../api.ts';
import type { AuditEntry, CaseData, CaseState, PersonData, QueueItem, SpendData, SpendRun, StaffMe, TodayData } from '../types.ts';
import { caseKey, type OpsItem } from '../../../shared/ops.ts';

const now = Date.now(), min = 60e3, hr = 3600e3, day = 864e5;
const trips = {
  'dn-26': { name: 'Danang & Hoi An', start: '2027-01-16', end: '2027-01-20', tz: 'Asia/Ho_Chi_Minh', place: 'Da Nang' },
  'bt-12': { name: 'Batam', start: '2026-12-08', end: '2026-12-11', tz: 'Asia/Jakarta', place: 'Batam' },
  'tk-now': { name: STAGE === 'live' ? 'Kansai reunion' : 'TEST Kansai Now', start: '2026-12-03', end: '2026-12-12', tz: 'Asia/Tokyo', place: 'Kyoto' }
};
const me: StaffMe = { email: 'owner@example.com', name: 'JY', role: 'Owner', env: STAGE };

type Raw = Omit<QueueItem, 'key' | 'state'>;
const rawItems: Raw[] = [
    { ref: 'JF-7KQ2MX', source: 'Help', kind: 'access', what: 'I never got the sign-in code', trip: 'dn-26', who: 'Mei T.', email: 'mei.t@example.com', time: now - 2 * hr, due: now - hr, status: 'Emailed' },
    { ref: 'JF-F1182A', source: 'Flag', kind: 'request', what: 'Dinner moved to the wrong day', trip: 'bt-12', who: 'Organiser', email: 'org@example.com', time: now - 3 * hr - 20 * min, due: now + 40 * min, status: 'Flagged', run: 'R-1182' },
    { ref: 'R-1182', source: 'Cost alert', kind: 'apply', what: 'Apply now cost US$1.84', note: 'Over the US$1.50 alert · 14 requests · claude-opus', trip: 'bt-12', who: '', email: '', time: now - 5 * hr, due: now + 19 * hr, status: '' },
    { ref: 'LOCK_pin-fails-tk-now', source: 'Lockout', kind: 'trip', what: 'PIN entry paused', trip: 'tk-now', who: '', email: '', time: now, due: now + 20 * hr, until: now + 20 * hr, status: '' },
    { ref: 'JF-9PL3QS', source: 'Help', kind: 'bug', what: 'Expenses tab is blank on my phone', trip: 'bt-12', who: 'Sam', email: 'sam@example.com', time: now - 26 * hr, due: now - 2 * hr, status: 'Emailed' }
];
const today: Omit<TodayData, 'items' | 'closed' | 'staff'> = {
  me, now, days: 7, trips, env: STAGE,
  onRoad: [
    { key: 'bt-12', name: 'Batam', place: 'Batam', day: 3, days: 4, people: 6, open: 2 },
    { key: 'tk-now', name: STAGE === 'live' ? 'Kansai reunion' : 'TEST Kansai Now', place: 'Kyoto', day: 8, days: 10, people: 4, open: 1 }
  ],
  tiles: { failed24: 1, emailsToday: 38, emailCap: 100, emailReserve: 30 }
};

const kase: Omit<CaseData, 'state' | 'history' | 'staff'> = {
  me, now,
  case: { ref: 'JF-7KQ2MX', source: 'Help', kind: 'access', message: 'Hi, I tried 5 times and no code arrives. My friend added me to the Danang trip. Is it because I use my work email?',
    details: JSON.stringify({ trip: 'dn-26', signedIn: 'PIN', phone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 Version/18.1 Mobile/15E148 Safari/604.1', version: '2026-12-08', lastRef: 'JF-2HD9QA' }),
    trip: 'dn-26', name: 'Mei T.', email: 'mei.t@example.com', time: now - 2 * hr, sentTo: 'organiser', status: 'Emailed' },
  trip: trips['dn-26'],
  records: [
    { time: 8 * day > 0 ? now - 8 * day : 0, where: 'Members', what: 'On the trip as mei.tan@example.com (Can edit) by org@example.com', status: 'Invited', email: 'mei.tan@example.com' },
    { time: now - 2 * hr - 29 * min, where: 'Email log', what: 'code to mei.t@example.com', status: 'Failed: mailbox does not exist', email: 'mei.t@example.com' },
    { time: now - 2 * hr - 27 * min, where: 'Error log', what: 'JF-2HD9QA · requestCode · codelimit', status: '', ref: 'JF-2HD9QA' },
    { time: now - 2 * hr, where: 'Support', what: 'This request, emailed to organiser', status: 'Emailed' }
  ],
  invites: ['org@example.com', 'mei.tan@example.com', 'sam@example.com'],
  codeTimes: [now - 2.6 * hr, now - 2.55 * hr, now - 2.5 * hr, now - 2.47 * hr, now - 2.45 * hr]
};

const person: PersonData = {
  me, now, email: 'mei.t@example.com',
  person: { name: 'Mei T.', created: now - 8 * day, lastSeen: now - 2 * hr, status: 'Active' },
  trips: [
    { trip: 'dn-26', name: 'Danang & Hoi An', start: '2027-01-16', end: '2027-01-20', role: 'Can edit', nameOnTrip: 'Mei', status: 'Invited', added: now - 8 * day },
    { trip: 'demo', name: 'Demo trip', start: '', end: '', role: 'Viewer', nameOnTrip: '', status: 'Active', added: now - 8 * day }
  ],
  sessions: [{ created: now - 8 * day, device: 'iPhone' }],
  credits: { balance: 3, real: 3, unlimited: false, rows: [{ time: now - 8 * day, change: 3, source: 'Welcome', ref: '', trip: '', note: 'First sign-in', by: 'Just Follow' }] },
  emails: [
    { time: now - 2 * hr - 29 * min, kind: 'code', trip: '', status: 'Failed: mailbox does not exist' },
    { time: now - 2.5 * hr, kind: 'code', trip: '', status: 'Sent' },
    { time: now - 8 * day, kind: 'invite', trip: 'dn-26', status: 'Sent' }
  ],
  errors: [{ time: now - 2 * hr - 27 * min, ref: 'JF-2HD9QA', fn: 'requestCode', message: 'codelimit' }],
  help: [{ time: now - 2 * hr, ref: 'JF-7KQ2MX', kind: 'access', message: 'I never got the sign-in code', trip: 'dn-26' }],
  runs: 0, questions: 0, duckType: 'Duck quiz done'
};

function run(i: number, o: Partial<SpendRun>): SpendRun {
  return { kind: 'apply', id: 'R-' + (1100 + i), time: new Date(now - (i % 30) * day - (i % 7) * hr).toISOString(), trip: 'bt-12', status: 'Started', email: 'org@example.com', name: '', credits: 1, rows: 4,
    session: 'https://claude.ai/code/session_example', note: '', model: 'claude-sonnet', steps: 18, input: 2000, cacheWrite: 30000, cacheRead: 60000, output: 6000, cost: 0.3, secs: 180, collected: true, ...o };
}
const runs: SpendRun[] = [];
for (let i = 1; i < 60; i++) runs.push(run(i, { cost: 0.18 + ((i * 37) % 23) / 100, rows: i % 3 === 0 ? 1 : 3 + (i % 5), trip: i % 2 ? 'bt-12' : 'tk-now', cacheRead: i % 4 ? 70000 : 20000 }));
runs.push(run(0, { id: 'R-1182', time: new Date(now - 5 * hr).toISOString(), cost: 1.84, steps: 38, rows: 14, model: 'claude-opus', input: 18000, cacheWrite: 22000, cacheRead: 41000, output: 19000, secs: 252 }));
const questions: SpendRun[] = [];
for (let i = 1; i < 25; i++) questions.push(run(i, { kind: 'question', id: 'ASK-' + i, cost: 0.05 + (i % 4) / 50, rows: 1, credits: 0, input: 9000, cacheWrite: 8000, cacheRead: 1500, output: 900, trip: 'dn-26' }));
const spend: SpendData = {
  email: me.email, now: new Date(now).toISOString(), days: 120, env: STAGE, runs, questions,
  trips: Object.fromEntries(Object.entries(trips).map(([k, t]) => [k, t.name])), people: { 'org@example.com': 'Organiser' },
  packs: [{ name: 'Trip Pass', credits: 10, price: 19, currency: 'SGD' }],
  quality: { trips: { 'bt-12': { done: 40, redone: 3, followups: 2 }, 'tk-now': { done: 12, redone: 4, followups: 0 } }, flags: [{ time: new Date(now - 3 * hr).toISOString(), trip: 'bt-12', email: 'org@example.com', name: 'Organiser', kind: 'request', request: 'Dinner moved to the wrong day', status: 'Flagged', session: '' }] }
};

// A stand-in for the Cases and Audit tables, so the buttons work in dev (worker/src/ops.ts does this on D1)
const staff: Record<string, string> = { 'owner@example.com': 'JY', 'sam.ops@example.com': 'Sam' };
const cases = new Map<string, CaseState>();
const audit: AuditEntry[] = [];
function seed(key: string, owner: string, status: 'open' | 'closed', reason = '', at = now - 30 * min) {
  cases.set(key, { key, owner, ownerName: staff[owner] || '', status, closedAt: status === 'closed' ? at : null, closedReason: reason, lastReplyAt: null, updatedAt: at });
}
seed('JF-F1182A', 'sam.ops@example.com', 'open');
seed('JF-9PL3QS', '', 'closed', 'Fixed', now - 40 * min);
audit.push({ id: 1, at: now - 50 * min, staff: 'owner@example.com', staffName: 'JY', action: 'assign', caseRef: 'JF-F1182A', trip: 'bt-12', person: 'org@example.com', detail: 'nobody → sam.ops@example.com', reason: '', result: 'ok' });
audit.push({ id: 2, at: now - 45 * min, staff: 'owner@example.com', staffName: 'JY', action: 'reply', caseRef: 'JF-9PL3QS', trip: 'bt-12', person: 'sam@example.com', detail: 'Hi Sam, pull down on Expenses to refresh, it should show again.', reason: '', result: 'ok' });
audit.push({ id: 3, at: now - 40 * min, staff: 'owner@example.com', staffName: 'JY', action: 'close', caseRef: 'JF-9PL3QS', trip: 'bt-12', person: 'sam@example.com', detail: 'Fixed', reason: 'refresh fixed it', result: 'ok' });
function act(it: OpsItem, action: string, set: Partial<CaseState>, detail = '', reason = '', person = it.email || ''): CaseState {
  const t = Date.now();
  const c = cases.get(it.key) || { key: it.key, owner: '', ownerName: '', status: 'open', closedAt: null, closedReason: '', lastReplyAt: null, updatedAt: t };
  const n: CaseState = { ...c, ...set, updatedAt: t };
  n.ownerName = staff[n.owner] || '';
  if (it.source !== 'Person') cases.set(it.key, n);
  audit.push({ id: audit.length + 1, at: t, staff: me.email, staffName: 'JY', action, caseRef: it.source === 'Person' ? '' : it.key, trip: it.trip || '', person, detail, reason, result: 'ok' });
  return n;
}
const FIX_NOTE: Record<string, (t: string) => string> = { clearLimit: () => 'Code limit cleared', sendCode: () => 'Sign-in code sent', resendInvite: t => 'Invite sent to ' + t, askOrganiser: t => 'Organiser asked to add ' + t, signOutAll: () => '1 phone signed out' };
function answer(fn: string, a: unknown[]): unknown {
  const it = a[0] as OpsItem;
  switch (fn) {
    case 'opsToday': {
      const all = rawItems.map(i => ({ ...i, key: caseKey(i), state: cases.get(caseKey(i)) || null }));
      return { ...today, now: Date.now(), items: all.filter(i => i.state?.status !== 'closed'), closed: all.filter(i => i.state?.status === 'closed'), staff };
    }
    case 'opsCase': return { ...kase, now: Date.now(), state: cases.get('JF-7KQ2MX') || null, history: audit.filter(x => x.caseRef === 'JF-7KQ2MX'), staff };
    case 'opsAssign': return { state: act(it, 'assign', { owner: String(a[1]) }, `${cases.get(it.key)?.owner || 'nobody'} → ${a[1] || 'nobody'}`) };
    case 'opsClose': return { state: act(it, 'close', { status: 'closed', closedAt: Date.now(), closedReason: String(a[1]) }, String(a[1]), String(a[2] || '')) };
    case 'opsReopen': return { state: act(it, 'reopen', { status: 'open', closedAt: null, closedReason: '' }) };
    case 'opsReply': {
      act(it, 'reply', { lastReplyAt: Date.now() }, String(a[1]));
      const state = a[2] ? act(it, 'close', { status: 'closed', closedAt: Date.now(), closedReason: 'Answered' }, 'Answered', 'Sent and closed') : cases.get(it.key)!;
      return { to: it.email, provider: 'outbox', state };
    }
    case 'opsFix': { const t = String(a[2] || it.email); const note = FIX_NOTE[String(a[1])]!(t); act(it, String(a[1]), {}, note, '', t); return { note, state: cases.get(it.key) || null }; }
    case 'opsAudit': { const f = (a[0] || {}) as { person?: string }; return { now: Date.now(), entries: audit.filter(x => !f.person || x.person === f.person).slice().reverse() }; }
    default: return undefined;
  }
}

export function installSample() {
  try { localStorage.setItem(SESSION_KEY, 'a'.repeat(64)); } catch { /* ok */ }
  const answers: Record<string, unknown> = { staffMe: me, opsToday: today, opsCase: kase, opsPerson: person, getSpend: spend,
    opsSearch: { results: [{ kind: 'person', id: 'mei.t@example.com', label: 'Mei T.', sub: 'mei.t@example.com' }, { kind: 'case', id: 'JF-7KQ2MX', label: 'JF-7KQ2MX', sub: 'I never got the sign-in code' }] } };
  useTransport(async (fn, args) => { await new Promise(r => setTimeout(r, 150)); return JSON.stringify(answer(fn, args.slice(1)) ?? answers[fn] ?? {}); });
}
