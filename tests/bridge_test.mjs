// Tests for the D1 bridge (worker/src/bridge.ts, task 61): Apps Script's rows for sign-in, trips, members and people
// in D1. D1 is Node's built-in SQLite with the real migrations. No network.
// Run: node tests/bridge_test.mjs
import worker from '../worker/src/index.ts';
import { fakeD1 } from './helpers/fake_d1.mjs';

let fails = 0;
function check(ok, what) { console.log((ok ? 'ok   ' : 'FAIL ') + what); if (!ok) fails++; }

const SECRET_T = 't'.repeat(40), SECRET_L = 'l'.repeat(40);
const env = {
  ASSETS: { fetch: async () => new Response('') }, DB: fakeD1(), DB_TEST: fakeD1(),
  LIVE_API: 'https://script.google.com/macros/s/LIVE/exec', TEST_API: 'https://script.google.com/macros/s/TEST/exec',
  LIVE_HOSTS: 'justfollow.app', BRIDGE_SECRET_TEST: SECRET_T, BRIDGE_SECRET_LIVE: SECRET_L,
  PIN_KEY_TEST: 'k'.repeat(64), PIN_KEY_LIVE: 'm'.repeat(64)
};
async function call(body, { host = 'justfollow.app', path = '/beta/api/bridge', secret = SECRET_T } = {}) {
  const res = await worker.fetch(new Request('https://' + host + path, {
    method: 'POST', headers: { Authorization: 'Bearer ' + secret, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }), env);
  const j = await res.json();
  return { status: res.status, ...j };
}
const raw = (sql, db = env.DB_TEST) => db.raw.prepare(sql).all();

// 1. who may call it
{
  check((await call({ op: 'counts' }, { secret: 'x'.repeat(40) })).error === 'denied', 'a wrong secret is refused');
  check((await call({ op: 'counts' }, { path: '/api/bridge', host: 'pr-3-justfollow.jaywhyleeong.workers.dev', secret: SECRET_L })).error === 'nolive',
    'the live bridge never answers on a PR preview');
  check((await call({ op: 'counts' }, { path: '/api/bridge', secret: SECRET_T })).error === 'denied', 'the test secret does not open the live bridge');
  const saved = env.BRIDGE_SECRET_TEST; env.BRIDGE_SECRET_TEST = '';
  check((await call({ op: 'counts' })).error === 'nobridge', 'no secret set: the bridge is off');
  env.BRIDGE_SECRET_TEST = saved;
  const r = await call({ op: 'counts' });
  check(r.ok && r.counts.Members === 0 && 'Trips sheet' in r.counts, 'counts answers for every tab');
  check((await call({ op: 'rows', tab: 'Error log' })).error === 'badtab', 'a tab that has not moved is refused');
  check((await call({ op: 'rows', tab: 'Members', where: { 'Trip; DROP TABLE members': 'x' } })).error === 'badwhere', 'an unknown where column is refused');
}

// 2. rows keep the sheet's shape: header names, _row, values as sent, unknown columns kept
{
  const a = await call({ op: 'append', tab: 'Members', rows: [
    { Trip: 't-one', Email: 'a@example.com', Role: 'Organiser', Name: 'JY', Added: '2026-12-11 10:00:00', 'Added by': 'Trips sheet', Status: 'Active' },
    { Trip: 't-one', Email: 'b@example.com', Role: 'Can edit', Name: '', Status: 'Invited', Note: 'kept', Count: 7 }
  ] });
  check(a.ok && a.ids.length === 2 && a.ids[1] > a.ids[0], 'append gives row ids in order');
  const rows = (await call({ op: 'rows', tab: 'Members' })).rows;
  check(rows.length === 2 && rows[0]._row === a.ids[0] && rows[0]['Added by'] === 'Trips sheet', 'rows come back keyed by header with _row');
  check(rows[1].Note === 'kept' && rows[1].Count === 7, 'a column the table lacks is kept (in extra), numbers stay numbers');
  const u = await call({ op: 'update', tab: 'Members', row: a.ids[1], values: { Status: 'Active', Joined: '2026-12-11 11:00:00', Note: 'changed' } });
  const after = (await call({ op: 'rows', tab: 'Members', where: { Email: 'b@example.com' } })).rows;
  check(u.changes === 1 && after.length === 1 && after[0].Status === 'Active' && after[0].Joined && after[0].Note === 'changed' && after[0].Count === 7,
    'update changes only the named cells; where filters');
  check((await call({ op: 'remove', tab: 'Members', rows: [a.ids[0]] })).error === 'readonly', 'members are never deleted');
  const s = await call({ op: 'append', tab: 'Sessions', rows: [{ 'Token hash': 'h1', Email: 'a@example.com', Expires: '2026-01-01T00:00:00.000Z' }] });
  check((await call({ op: 'remove', tab: 'Sessions', rows: s.ids })).removed === 1, 'old sessions can be deleted');
  const z = await call({ op: 'append', tab: 'Codes', rows: [{ 'Email hash': 'e1', 'Code hash': 'c1', Tries: 0, Expires: 123 }, { 'Email hash': 'e2', 'Code hash': '0123', Tries: 0, Expires: 1 }] });
  const codes = (await call({ op: 'rows', tab: 'Codes', where: { 'Email hash': 'e2' } })).rows;
  check(z.ok && codes.length === 1 && codes[0]['Code hash'] === '0123', "text like '0123' keeps its 0");
  const many = await call({ op: 'many', tabs: ['Members', 'Codes'] });
  check(many.tabs.Members.length === 2 && many.tabs.Codes.length === 2, 'many reads several tabs at once');
}

// 3. PINs are sealed at rest and opened for Apps Script
{
  const a = await call({ op: 'append', tab: 'Trips', rows: [{ Key: 'app-1', Name: 'App trip', Start: '2027-01-16', End: '2027-01-20', PIN: '4826', Status: '' }] });
  check(a.ok, 'an app trip is added');
  const dbRow = raw("SELECT * FROM trips WHERE trip_key = 'app-1'")[0];
  check(!JSON.stringify(dbRow).includes('4826') && /^v1:/.test(dbRow.pin_box) && /^[0-9a-f]{64}$/.test(dbRow.pin_hash),
    'the PIN is not in D1 in plain text (hash and sealed box only)');
  const back = (await call({ op: 'rows', tab: 'Trips' })).rows[0];
  check(back.PIN === '4826' && back.Key === 'app-1' && back.Start === '2027-01-16', 'Apps Script gets the PIN back');
  await call({ op: 'append', tab: 'Trip settings', rows: [{ Trip: 'app-1', Setting: 'PIN', Value: '7391', Updated: 'x' }, { Trip: 'app-1', Setting: 'Access', Value: 'pin' }] });
  check(!JSON.stringify(raw('SELECT * FROM trip_settings')).includes('7391'), 'a PIN changed in Manage is sealed too');
  const st = (await call({ op: 'rows', tab: 'Trip settings' })).rows;
  check(st[0].Value === '7391' && st[1].Value === 'pin', 'and comes back as the PIN');
  await call({ op: 'update', tab: 'Trip settings', row: st[0]._row, values: { Value: '5550' } });
  check(!JSON.stringify(raw('SELECT * FROM trip_settings')).includes('5550') &&
    (await call({ op: 'rows', tab: 'Trip settings', where: { Setting: 'PIN' } })).rows[0].Value === '5550', 'an updated PIN setting stays sealed');
  await call({ op: 'update', tab: 'Trip settings', row: st[0]._row, values: { Setting: 'Note' } });
  const moved = (await call({ op: 'rows', tab: 'Trip settings' })).rows[0];
  check(moved.Setting === 'Note' && moved.Value === '5550', 'a setting that stops being the PIN keeps a readable value');
  await call({ op: 'update', tab: 'Trip settings', row: st[0]._row, values: { Setting: 'PIN' } });
  check(!JSON.stringify(raw('SELECT * FROM trip_settings')).includes('5550') &&
    (await call({ op: 'rows', tab: 'Trip settings' })).rows[0].Value === '5550', 'and one that becomes the PIN is sealed');
  const saved = env.PIN_KEY_TEST; env.PIN_KEY_TEST = '';
  check((await call({ op: 'append', tab: 'Trips', rows: [{ Key: 'x', PIN: '1' }] })).error === 'nopinkey', 'no PIN key: a PIN is never stored');
  env.PIN_KEY_TEST = saved;
  check((await call({ op: 'append', tab: 'Trips', rows: [{ Name: 'no key' }] })).error === 'nokey', 'a trip needs a key');
}

// 4. JY's Trips sheet: kept in step by sync
{
  const sheet = (pin2) => [
    { Key: 'kansai', Name: 'Kansai', Start: 46337, End: 46346, Doc: 'd1', Sheet: 's1', PIN: 1111, 'Time zone': 'Asia/Tokyo', Place: 'Japan', Notes: '' },
    { Key: 'danang', Name: 'Danang', Start: '2027-01-16', End: '2027-01-20', Doc: 'd2', Sheet: 's2', PIN: pin2, 'Time zone': '', Place: '', Notes: 'n' }
  ];
  check((await call({ op: 'append', tab: 'Trips sheet', rows: sheet('2222') })).error === 'readonly', "JY's sheet trips are only added through sync");
  let r = await call({ op: 'sync', tab: 'Trips sheet', rows: sheet('2222') });
  check(r.added === 2 && r.changed === 0, 'sync adds the sheet trips');
  const first = raw("SELECT pin_box FROM trips WHERE trip_key = 'danang'")[0].pin_box;
  r = await call({ op: 'sync', tab: 'Trips sheet', rows: sheet('2222') });
  check(r.added === 0 && r.changed === 0 && raw("SELECT pin_box FROM trips WHERE trip_key = 'danang'")[0].pin_box === first, 'nothing changed: nothing written');
  r = await call({ op: 'sync', tab: 'Trips sheet', rows: sheet('3333') });
  const rows = (await call({ op: 'rows', tab: 'Trips sheet' })).rows;
  check(r.changed === 1 && rows.find((x) => x.Key === 'danang').PIN === '3333', 'a changed PIN on the sheet is picked up');
  check(rows.find((x) => x.Key === 'kansai').Start === 46337 && rows.find((x) => x.Key === 'kansai').PIN === '1111', 'sheet values come back as the sheet gave them');
  r = await call({ op: 'sync', tab: 'Trips sheet', rows: sheet('3333').slice(0, 1) });
  check(r.removed === 1 && (await call({ op: 'rows', tab: 'Trips sheet' })).rows.find((x) => x.Key === 'danang').Status === 'Removed', 'a row taken off the sheet is marked Removed, not deleted');
  r = await call({ op: 'sync', tab: 'Trips sheet', rows: [] });
  check(r.removed === 0, 'an empty read never removes every trip');
  r = await call({ op: 'sync', tab: 'Trips sheet', rows: sheet('3333') });
  check(r.changed === 1 && (await call({ op: 'rows', tab: 'Trips sheet' })).rows.find((x) => x.Key === 'danang').Status === '', 'a row put back comes back');
  check((await call({ op: 'rows', tab: 'Trips' })).rows.every((x) => x.Key !== 'kansai'), 'app trips and sheet trips stay apart');
  r = await call({ op: 'sync', tab: 'Trips sheet', rows: [{ Key: 'pinhead', Name: 'P', Pin: '6060' }] .concat(sheet('3333')) });
  check(!JSON.stringify(raw("SELECT * FROM trips WHERE trip_key = 'pinhead'")).includes('6060') &&
    (await call({ op: 'rows', tab: 'Trips sheet' })).rows.find((x) => x.Key === 'pinhead').PIN === '6060', 'a "Pin" header is still the PIN, sealed');
  r = await call({ op: 'sync', tab: 'Trips sheet', rows: [{ Key: 'dup', Name: 'first', PIN: '1' }, { Key: 'dup', Name: 'last', PIN: '2' }].concat(sheet('3333')) });
  check((await call({ op: 'rows', tab: 'Trips sheet' })).rows.find((x) => x.Key === 'dup').Name === 'last', 'a key sent twice: the last row wins');
  const both = await Promise.all([1, 2].map(() => call({ op: 'sync', tab: 'Trips sheet', rows: [{ Key: 'race', Name: 'R', PIN: '9' }].concat(sheet('3333')) })));
  check(both.every((x) => x.ok) && raw("SELECT COUNT(*) AS n FROM trips WHERE trip_key = 'race'")[0].n === 1, 'two syncs adding the same trip at once both answer, one row kept');
  check((await call({ op: 'sync', tab: 'Trips sheet', rows: Array.from({ length: 600 }, (_, i) => ({ Key: 'k' + i, Name: 'n' })) })).ok, 'a Trips sheet of 600 rows syncs in one call');
}

// 5. the one-time copy
{
  const ppl = [{ Email: 'a@example.com', Created: '2026-11-21' }, { Email: 'b@example.com' }];
  let r = await call({ op: 'import', tab: 'People', rows: ppl, first: true });
  check(r.ok && r.ids.length === 2, 'import copies rows into an empty table');
  r = await call({ op: 'import', tab: 'People', rows: ppl, first: true });
  check(r.error === 'notempty', 'a second copy is refused while the table has rows');
  r = await call({ op: 'import', tab: 'People', rows: ppl.slice(0, 1), first: true, replace: true });
  check(r.ok && (await call({ op: 'rows', tab: 'People' })).rows.length === 1, 'on test, a dry run can be redone (replace)');
  await call({ op: 'import', tab: 'People', rows: ppl, first: true }, { path: '/api/bridge', secret: SECRET_L });
  r = await call({ op: 'import', tab: 'People', rows: ppl, first: true, replace: true }, { path: '/api/bridge', secret: SECRET_L });
  check(r.error === 'notempty' && raw('SELECT COUNT(*) AS n FROM people', env.DB)[0].n === 2, 'on live, replace needs the copy\'s confirm');
  r = await call({ op: 'import', tab: 'People', rows: ppl.slice(0, 1), first: true, replace: true, confirm: 'replace before switch' }, { path: '/api/bridge', secret: SECRET_L });
  check(r.ok && raw('SELECT COUNT(*) AS n FROM people', env.DB)[0].n === 1, 'a live copy that stopped halfway can be redone before the switch');
  check(raw('SELECT COUNT(*) AS n FROM people', env.DB_TEST)[0].n === 1, 'live and test databases never mix');
  check((await call({ op: 'import', tab: 'People', rows: Array.from({ length: 501 }, () => ({})), first: false })).error === 'toomanyrows', 'chunks are capped at 500 rows');
}

// 6. task 62: credits, questions, votes, saves, feedback and lockouts
{
  const c = await call({ op: 'counts' });
  check(['Credit log', 'Prices', 'Runs', 'Questions', 'Feedback', 'Votes', 'Ballots', 'Saves', 'Profiles', 'Lockouts'].every((t) => c.counts[t] === 0),
    'the task 62 tabs are in D1 (migration 0004)');
  const a = await call({ op: 'append', tab: 'Credit log', rows: [
    { Time: '2026-12-11T10:00:00.000Z', Email: 'a@example.com', Change: '+3', Source: 'Welcome', Reference: 'W-1', Trip: '', 'Lapses on': '2028-06-11', Note: 'Welcome', By: 'Just Follow' },
    { Time: '2026-12-11T10:05:00.000Z', Email: 'a@example.com', Change: -1, Source: 'Run', Reference: 'RUN-1', Trip: 't-one', 'Lapses on': '', Note: '', By: 'a@example.com' }
  ] });
  const log = (await call({ op: 'rows', tab: 'Credit log', where: { Email: 'a@example.com' } })).rows;
  check(a.ok && log.length === 2 && log[0].Change === '+3' && log[1].Change === -1 && log[0].By === 'Just Follow' && log[0]['Lapses on'] === '2028-06-11',
    'Credit log rows keep their columns ("By" in given_by) and values');
  check(raw("SELECT given_by FROM credit_log WHERE reference = 'W-1'")[0].given_by === 'Just Follow', 'stored in typed columns for D1 queries');
  check((await call({ op: 'update', tab: 'Credit log', row: a.ids[0], values: { Change: '+300' } })).error === 'readonly' &&
    (await call({ op: 'remove', tab: 'Credit log', rows: a.ids })).error === 'readonly' &&
    raw("SELECT change FROM credit_log WHERE reference = 'W-1'")[0].change === '+3', 'the credit ledger is append-only: no update, no delete');
  const r = await call({ op: 'append', tab: 'Runs', rows: [{ Time: 't', Run: 'RUN-1', Trip: 't-one', Email: 'a@example.com', Rows: '4,5', Credits: 1, Status: 'Started', Session: 'https://claude.ai/code/cse_1' }] });
  await call({ op: 'update', tab: 'Runs', row: r.ids[0], values: { Model: 'claude-sonnet-5-5', 'Cost (US$)': 0.4123, 'Collected at': '2026-12-12 02:44' } });
  const run = (await call({ op: 'rows', tab: 'Runs' })).rows[0];
  check(run.Rows === '4,5' && run['Cost (US$)'] === 0.4123 && run.Model === 'claude-sonnet-5-5' && raw('SELECT cost_usd FROM runs')[0].cost_usd === 0.4123,
    'Runs keep the usage columns the collector fills');
  const v = await call({ op: 'append', tab: 'Votes', rows: [{ Vote: 'V1', Trip: 't-one', Question: 'Q', Options: '["Yes, do it","No, keep the plan"]', Status: 'Open', 'Inbox row': 7 }] });
  await call({ op: 'update', tab: 'Votes', row: v.ids[0], values: { Status: 'Decided', Result: 'Yes, do it' } });
  await call({ op: 'append', tab: 'Ballots', rows: [{ Vote: 'V1', Name: 'MW', Choice: 'Yes, do it', Time: 't' }] });
  const vote = (await call({ op: 'many', tabs: ['Votes', 'Ballots'] })).tabs;
  check(vote.Votes[0]['Inbox row'] === 7 && vote.Votes[0].Status === 'Decided' && vote.Ballots[0].Name === 'MW', 'votes and ballots, with the columns added later');
  await call({ op: 'append', tab: 'Prices', rows: [{ Id: 'pass', Name: 'Trip Pass', Credits: 15, Price: 12, Currency: 'SGD', Kind: 'trip', 'On sale': 'yes', From: '2027-03-01', For: 'founders' }] });
  const pr = (await call({ op: 'rows', tab: 'Prices' })).rows[0];
  check(pr.Id === 'pass' && pr.From === '2027-03-01' && pr.For === 'founders' && pr['On sale'] === 'yes', 'Prices keep From and For');
  await call({ op: 'append', tab: 'Saves', rows: [{ Email: 'a@example.com', Trip: 't-one', Kind: 'food', Name: 'Ramen', From: 'Plan', Marked: '' }] });
  check((await call({ op: 'rows', tab: 'Saves', where: { Email: 'a@example.com' } })).rows[0].From === 'Plan', 'Saves');
  await call({ op: 'append', tab: 'Credit log', rows: [{ Email: 'b@example.com', Change: '+5', Reference: 'L-1' }] }, { path: '/api/bridge', secret: SECRET_L });
  const wipe = await call({ op: 'import', tab: 'Credit log', rows: [], first: true, replace: true, confirm: 'replace before switch' }, { path: '/api/bridge', secret: SECRET_L });
  check(wipe.error === 'notempty' && raw('SELECT COUNT(*) AS n FROM credit_log', env.DB)[0].n === 1, 'on live, not even a copy redone can wipe the credit ledger');
  const l = await call({ op: 'append', tab: 'Lockouts', rows: [{ Key: 'pin-fails-t-one', Until: Date.now() + 3600e3, Created: 'now' }] });
  check((await call({ op: 'rows', tab: 'Lockouts', where: { Key: 'pin-fails-t-one' } })).rows.length === 1 &&
    (await call({ op: 'remove', tab: 'Lockouts', rows: l.ids })).removed === 1, 'a PIN-entry pause can be read and lifted');
}

console.log(fails ? `\n${fails} FAILED` : '\nall bridge tests passed');
process.exit(fails ? 1 : 0);
