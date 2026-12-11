// Tests for the Ops portal's writes (worker/src/ops.ts, task 67): owners, closing, replies, fixes and the Audit trail
// on the D1 tables of migration 0002. D1 is Node's built-in SQLite with the real migrations; Apps Script is a fake
// fetch that answers staffMe, opsToday, opsCase, opsReply and opsFix like Staff.js. No network.
// Run: node tests/ops_test.mjs
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import worker from '../worker/src/index.ts';

let fails = 0;
function check(ok, what) { console.log((ok ? 'ok   ' : 'FAIL ') + what); if (!ok) fails++; }

const migDir = new URL('../worker/migrations/', import.meta.url);
function fakeD1() {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TEXT)');
  for (const f of readdirSync(migDir).filter((x) => x.endsWith('.sql')).sort()) db.exec(readFileSync(new URL(f, migDir), 'utf8'));
  const stmt = (sql, args = []) => ({
    bind: (...a) => stmt(sql, a),
    first: async () => db.prepare(sql).get(...args) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...args), success: true }),
    run: async () => { const r = db.prepare(sql).run(...args); return { success: true, meta: { changes: Number(r.changes) } }; }
  });
  return { prepare: (sql) => stmt(sql), raw: db };
}

const TEST = 'https://script.google.com/macros/s/TEST/exec';
const STAFF = 'a'.repeat(64), OUTSIDER = 'b'.repeat(64);
const now = Date.now();
const items = [
  { ref: 'JF-AAA111', source: 'Help', kind: 'access', what: 'No code', trip: 'test-now', who: 'Mei', email: 'mei.t@example.com', time: now - 3600e3, due: now, status: '' },
  { ref: 'JF-BBB222', source: 'Flag', kind: 'wrong', what: 'Dinner moved', trip: 'test-now', who: 'Org', email: 'org@example.com', time: now - 600e3, due: now + 3 * 3600e3, status: '' },
  { ref: 'LOCK_pin-fails-test-now', source: 'Lockout', kind: 'trip', what: 'PIN entry paused', trip: 'test-now', who: '', email: '', time: now, due: now + 6e5, until: now + 6e5, status: '' }
];
const sent = [];
let failFix = '';
globalThis.fetch = async (url, init) => {
  const { fn, args } = JSON.parse(init.body);
  sent.push({ url: String(url), fn, args });
  const ok = (r) => new Response(JSON.stringify({ ok: true, result: JSON.stringify(r) }), { headers: { 'Content-Type': 'application/json' } });
  const no = (e) => new Response(JSON.stringify({ ok: false, error: e }), { headers: { 'Content-Type': 'application/json' } });
  if (args[0] !== STAFF) return no(args[0] === OUTSIDER ? 'notstaff' : 'signin');
  const me = { email: 'jy@example.com', name: 'JY', role: 'Owner' };
  switch (fn) {
    case 'staffMe': return ok({ ...me, env: 'test' });
    case 'opsToday': return ok({ me, now, days: 7, items, trips: {}, onRoad: [], env: 'test', tiles: {} });
    case 'opsCase': return args[1] === 'JF-AAA111' ? ok({ me, now, case: items[0], records: [], invites: [], codeTimes: [] }) : no('nothing');
    case 'opsReply': return ok({ to: 'mei.t@example.com', provider: 'outbox', by: me.email, role: 'Owner' });
    case 'opsFix': return failFix ? no(failFix) : ok({ done: true, note: 'Code limit cleared', by: me.email, role: 'Owner' });
    default: return no('badcall');
  }
};

const env = { ASSETS: { fetch: async () => new Response('') }, DB: fakeD1(), DB_TEST: fakeD1(), LIVE_API: 'https://script.google.com/macros/s/LIVE/exec', TEST_API: TEST, LIVE_HOSTS: 'justfollow.app' };
async function api(fn, ...args) {
  const res = await worker.fetch(new Request('https://pr-1-justfollow.jaywhyleeong.workers.dev/beta/api', { method: 'POST', body: JSON.stringify({ fn, args }) }), env);
  const j = await res.json();
  return j.ok ? JSON.parse(j.result) : { error: j.error, ref: j.ref };
}
const audit = () => env.DB_TEST.raw.prepare('SELECT * FROM audit ORDER BY id').all();
const help = { key: 'JF-AAA111', source: 'Help', kind: 'access', trip: 'test-now', email: 'mei.t@example.com' };

// 1. Only staff: a refused session gets Apps Script's code and nothing is written
{
  for (const [fn, args] of [['opsToday', []], ['opsCase', ['JF-AAA111']], ['opsAssign', [help, '']], ['opsClose', [help, 'Fixed', '']], ['opsReply', [help, 'hi', false]], ['opsFix', [help, 'clearLimit', '']], ['opsAudit', [{}]]]) {
    const r = await api(fn, OUTSIDER, ...args);
    check(r.error === 'notstaff', `${fn}: someone who isn't staff is refused (notstaff)`);
  }
  check((await api('opsToday', 'not-a-token')).error === 'signin', 'a malformed session token is signin, before Apps Script is asked');
  check(audit().length === 0 && env.DB_TEST.raw.prepare('SELECT COUNT(*) n FROM cases').get().n === 0, 'refused calls write no case and no Audit line');
}

// 2. Today: every item open and unassigned to start with; each has its case key (a lockout's includes its end)
{
  const t = await api('opsToday', STAFF);
  check(t.items.length === 3 && t.closed.length === 0 && t.items.every((i) => i.state === null), 'opsToday: all items open, no case rows yet');
  check(t.items[2].key === `LOCK_pin-fails-test-now@${items[2].until}`, 'a lockout\'s case key includes when it ends, so a new lock is a new case');
}

// 3. Assign to me, then to nobody; each writes an Audit line
{
  const a = await api('opsAssign', STAFF, help, 'jy@example.com');
  check(a.state.owner === 'jy@example.com' && a.state.ownerName === 'JY' && a.state.status === 'open', 'opsAssign: owner set, the staff name comes from staffMe');
  const t = await api('opsToday', STAFF);
  check(t.items[0].state?.owner === 'jy@example.com', 'opsToday shows the owner');
  check((await api('opsAssign', STAFF, help, 'stranger@example.com')).error === 'notstaff', 'opsAssign: only a staff member can own a case');
  const b = await api('opsAssign', STAFF, help, '');
  check(b.state.owner === '', 'opsAssign with "" unassigns');
  const lines = audit();
  check(lines.length === 2 && lines[0].action === 'assign' && lines[0].staff === 'jy@example.com' && lines[1].detail === 'jy@example.com → nobody', 'each assign is an Audit line with before and after');
}

// 4. Close with a reason: off Today, into closed; reopen brings it back
{
  check((await api('opsClose', STAFF, help, 'Because', '')).error === 'badvalue', 'opsClose: only the listed reasons');
  const c = await api('opsClose', STAFF, help, 'Fixed', 'cleared limit');
  check(c.state.status === 'closed' && c.state.closedReason === 'Fixed', 'opsClose: closed with its reason');
  let t = await api('opsToday', STAFF);
  check(t.items.length === 2 && t.closed.length === 1 && t.closed[0].ref === 'JF-AAA111', 'a closed case leaves Today and is listed under closed');
  await api('opsReopen', STAFF, help);
  t = await api('opsToday', STAFF);
  check(t.items.length === 3 && t.items[0].state.status === 'open', 'opsReopen puts it back on Today');
}

// 5. Reply: sent through Apps Script opsReply with the case ref, logged, and Send and close closes it as Answered
{
  sent.length = 0;
  const r = await api('opsReply', STAFF, help, 'Hi Mei, try mei.tan@.', true);
  check(sent.some((s) => s.fn === 'opsReply' && s.args[1] === 'JF-AAA111' && s.args[2] === 'Hi Mei, try mei.tan@.'), 'opsReply: the text goes to Apps Script with the case ref (it finds the address itself)');
  check(r.to === 'mei.t@example.com' && r.state.status === 'closed' && r.state.closedReason === 'Answered' && r.state.lastReplyAt > 0, 'Send and close: replied and closed as Answered');
  const lines = audit().slice(-2);
  check(lines[0].action === 'reply' && /Hi Mei/.test(lines[0].detail) && lines[1].action === 'close' && lines[1].detail === 'Answered', 'the reply and the close each leave an Audit line');
  check((await api('opsReply', STAFF, help, '   ', false)).error === 'empty', 'an empty reply is refused');
}

// 6. Fixes: logged with what happened; a failure is logged too, and its code reaches the page
{
  check((await api('opsFix', STAFF, help, 'dropTable', '')).error === 'badvalue', 'opsFix: only the listed fixes');
  const f = await api('opsFix', STAFF, help, 'clearLimit', '');
  check(f.note === 'Code limit cleared' && sent.at(-1).fn === 'opsFix' && sent.at(-1).args[2] === 'mei.t@example.com', 'opsFix: clearLimit on the case\'s email');
  check(audit().at(-1).action === 'clearLimit' && audit().at(-1).detail === 'Code limit cleared' && audit().at(-1).result === 'ok', 'the fix is an Audit line with its outcome');
  failFix = 'toomany';
  const g = await api('opsFix', STAFF, help, 'resendInvite', 'mei.tan@example.com');
  failFix = '';
  check(g.error === 'toomany', 'a fix Apps Script refuses comes back with its code');
  check(audit().at(-1).action === 'resendInvite' && audit().at(-1).result === 'failed: toomany' && audit().at(-1).person === 'mei.tan@example.com', 'and is still logged, as failed');
  const p = await api('opsFix', STAFF, { key: 'person', source: 'Person', email: 'mei.t@example.com' }, 'signOutAll', '');
  check(p.state === null && audit().at(-1).case_ref === '', 'a fix from the Person screen is logged on the person, not a case');
}

// 7. Case and Audit views
{
  const c = await api('opsCase', STAFF, 'JF-AAA111');
  check(c.case.ref === 'JF-AAA111' && c.state.status === 'closed' && c.history.length >= 6 && c.history[0].action === 'assign', 'opsCase: the case with its state and its Audit lines, oldest first');
  check((await api('opsCase', STAFF, 'JF-NOPE')).error === 'nothing', 'opsCase: an unknown ref is nothing');
  const all = await api('opsAudit', STAFF, {});
  check(all.entries.length === audit().length && all.entries[0].id > all.entries.at(-1).id, 'opsAudit: every line, newest first');
  const per = await api('opsAudit', STAFF, { person: 'mei.tan@example.com' });
  check(per.entries.length === 1 && per.entries[0].action === 'resendInvite', 'opsAudit: one person\'s lines');
  check(env.DB.raw.prepare('SELECT COUNT(*) n FROM audit').get().n === 0, 'nothing was written to the live database');
  check(sent.every((s) => s.url === TEST), 'every Apps Script call went to the TEST backend');
}

console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
