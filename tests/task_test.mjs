// Tests for backend move 4 (task 63): the trip inbox, files in R2 and passes through the bridge (worker/src/inbox.ts),
// the Claude tasks' route (worker/src/task.ts) and logSignal (worker/src/signals.ts). D1 is Node's SQLite with the
// real migrations, R2 a Map. No network. Run: node tests/task_test.mjs
import worker from '../worker/src/index.ts';
import { fakeD1 } from './helpers/fake_d1.mjs';
import { fakeR2 } from './helpers/fake_r2.mjs';

let fails = 0;
function check(ok, what) { console.log((ok ? 'ok   ' : 'FAIL ') + what); if (!ok) fails++; }

const SECRET_T = 't'.repeat(40), SECRET_L = 'l'.repeat(40);
const env = {
  ASSETS: { fetch: async () => new Response('') }, DB: fakeD1(), DB_TEST: fakeD1(), FILES: fakeR2(), FILES_TEST: fakeR2(),
  LIVE_API: 'https://script.google.com/macros/s/LIVE/exec', TEST_API: 'https://script.google.com/macros/s/TEST/exec',
  LIVE_HOSTS: 'justfollow.app', BRIDGE_SECRET_TEST: SECRET_T, BRIDGE_SECRET_LIVE: SECRET_L,
  PIN_KEY_TEST: 'k'.repeat(64), PIN_KEY_LIVE: 'm'.repeat(64)
};
async function bridge(body, { host = 'justfollow.app', path = '/beta/api/bridge', secret = SECRET_T } = {}) {
  const res = await worker.fetch(new Request('https://' + host + path, {
    method: 'POST', headers: { Authorization: 'Bearer ' + secret, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }), env);
  return { status: res.status, ...(await res.json()) };
}
async function task(pass, { method = 'GET', query = '', body, host = 'justfollow.app', path = '/beta/api/task' } = {}) {
  const res = await worker.fetch(new Request('https://' + host + path + query, {
    method, headers: pass ? { Authorization: 'Bearer ' + pass, 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined }), env);
  const type = res.headers.get('Content-Type') || '';
  return type.startsWith('application/json') ? { status: res.status, ...(await res.json()) } : { status: res.status, type, bytes: new Uint8Array(await res.arrayBuffer()) };
}
async function api(fn, args, { host = 'justfollow.app', path = '/beta/api' } = {}) {
  const res = await worker.fetch(new Request('https://' + host + path, { method: 'POST', body: JSON.stringify({ fn, args }) }), env);
  return res.json();
}
const raw = (sql, db = env.DB_TEST) => db.raw.prepare(sql).all();
const b64 = (s) => Buffer.from(s).toString('base64');

// 1. the inbox through the bridge: rows numbered per trip from 2, like a sheet with a header row
{
  const a = await bridge({ op: 'inboxAppend', trip: 't-one', rows: [{ time: '2026-12-12 10:00', from: 'KA', text: 'Move lunch to 1pm', status: 'Waiting' }] });
  const b = await bridge({ op: 'inboxAppend', trip: 't-one', rows: [{ time: '2026-12-12 10:01', from: 'MW', text: 'Dinner 4,000 yen paid by MW', status: 'Waiting' },
    { time: '2026-12-12 10:02', from: 'MW', text: 'What time is checkout?', status: 'Asking' }] });
  const c = await bridge({ op: 'inboxAppend', trip: 't-two', rows: [{ time: '2026-12-12 10:03', from: 'JY', text: 'Hello', status: '' }] });
  check(a.rows[0] === 2 && b.rows.join() === '3,4' && c.rows[0] === 2, 'each trip numbers its own rows from 2');
  const rows = (await bridge({ op: 'inboxRows', trip: 't-one' })).rows;
  check(rows.length === 3 && rows[0].row === 2 && rows[0].from === 'KA' && rows[0].text === 'Move lunch to 1pm' && rows[0].re === 0 && rows[0].file === '',
    'inboxRows gives the shape inboxRows_ gave from the sheet');
  check((await bridge({ op: 'inboxRows', trip: 't-two' })).rows[0].status === 'Waiting', 'an empty Status reads as Waiting');
  const s1 = await bridge({ op: 'inboxSet', trip: 't-one', row: 3, values: { status: 'Cancelled' }, onlyIf: ['voting'] });
  const s2 = await bridge({ op: 'inboxSet', trip: 't-one', row: 3, values: { status: 'Done', reply: 'Logged', done: '2026-12-12 10:05' }, onlyIf: ['Waiting'] });
  check(s1.changes === 0 && s2.changes === 1 && raw("SELECT status FROM inbox WHERE trip = 't-one' AND row_no = 3")[0].status === 'Done', 'inboxSet writes only while the row still has the status asked for');
  check((await bridge({ op: 'inboxSet', trip: 't-one', row: 2, values: { message: 'x' } })).error === 'badcol', 'only known inbox columns can be written');
  check((await bridge({ op: 'inboxRows', trip: "t'; DROP TABLE inbox; --" })).error === 'badtrip', 'a trip key is checked');
  // the copy keeps the sheet's row numbers, and refuses to land on rows already there
  const imp = await bridge({ op: 'inboxImport', trip: 't-old', first: true, rows: [{ row: 2, time: 't', from: 'KA', text: 'one', status: 'Done' }, { row: 5, time: 't', from: 'KA', text: 'two', status: 'Waiting', re: 2 }] });
  check(imp.added === 2 && (await bridge({ op: 'inboxAppend', trip: 't-old', rows: [{ text: 'three' }] })).rows[0] === 6, 'the copy keeps row numbers; the next row follows the last');
  check((await bridge({ op: 'inboxImport', trip: 't-old', first: true, rows: [] })).error === 'notempty', 'a second copy of an inbox is refused');
  check((await bridge({ op: 'inboxImport', trip: 't-old', first: true, replace: true, rows: [] })).ok, 'and can be redone on test');
  check((await bridge({ op: 'inboxCounts' })).counts['t-one'] === 3, 'inboxCounts counts rows per trip');
}

// 2. files in R2: stored under stage and trip, read back, removed for good (the row stays)
{
  const put = await bridge({ op: 'filePut', trip: 't-one', kind: 'upload', name: 'receipt.jpg', mime: 'image/jpeg', data: b64('JPEGDATA') });
  check(put.ok && /^[a-f0-9]{32}$/.test(put.id) && env.FILES_TEST.objects.has('test/t-one/' + put.id) && !env.FILES.objects.size, 'filePut stores the file in the test bucket only');
  const got = await bridge({ op: 'fileGet', trip: 't-one', id: put.id });
  check(Buffer.from(got.data, 'base64').toString() === 'JPEGDATA' && got.mime === 'image/jpeg', 'fileGet gives the bytes back');
  check((await bridge({ op: 'fileGet', trip: 't-two', id: put.id })).error === 'nothing', 'another trip cannot read it');
  check((await bridge({ op: 'filePut', trip: 't-one', kind: 'upload', name: 'x.exe', mime: 'application/x-msdownload', data: b64('MZ') })).error === 'badfile', 'only photos, PDFs and text are kept');
  check((await bridge({ op: 'filePut', trip: 't-one', kind: 'upload', name: 'big.pdf', mime: 'application/pdf', data: Buffer.alloc(5 * 1024 * 1024 + 1).toString('base64') })).error === 'toobig', 'at most 5 MB');
  const d1 = await bridge({ op: 'filePut', trip: 't-one', kind: 'booking', name: 'a.pdf', mime: 'application/pdf', data: b64('PDF'), drive: 'DRIVEID1234567890123456' });
  const d2 = await bridge({ op: 'filePut', trip: 't-one', kind: 'booking', name: 'a.pdf', mime: 'application/pdf', data: b64('PDF'), drive: 'DRIVEID1234567890123456' });
  check(d1.id === d2.id && d2.again, 'a Drive file is only copied once');
  const rm = await bridge({ op: 'fileRemove', trip: 't-one', ids: [put.id] });
  check(rm.removed === 1 && !env.FILES_TEST.objects.has('test/t-one/' + put.id) && raw('SELECT removed FROM files WHERE id = ?1'.replace('?1', "'" + put.id + "'"))[0].removed > 0,
    'fileRemove deletes the object and marks the row');
  check((await bridge({ op: 'fileGet', trip: 't-one', id: put.id })).error === 'gone', 'a removed file is gone');
  const saved = env.FILES_TEST; delete env.FILES_TEST;
  check((await bridge({ op: 'filePut', trip: 't-one', kind: 'upload', name: 'a.jpg', mime: 'image/jpeg', data: b64('x') })).error === 'nofiles', 'no bucket bound: nofiles, nothing written');
  env.FILES_TEST = saved;
}

// 3. the Claude tasks' route: one trip, one kind of change, 6 hours
let pass;
{
  check((await task('')).error === 'nopass' && (await task('a'.repeat(48))).error === 'nopass', 'no pass or an unknown pass is refused');
  check((await bridge({ op: 'taskPass', trip: 't-one', kind: 'admin', run: 'RUN-1' })).error === 'badkind', 'a pass is for apply, expense, ask or draft only');
  pass = (await bridge({ op: 'taskPass', trip: 't-one', kind: 'apply', run: 'RUN-1', rows: [2] })).pass;
  check(/^[a-f0-9]{48}$/.test(pass) && !JSON.stringify(raw('SELECT * FROM task_passes')).includes(pass), 'a pass is made, and only its hash is kept');
  const file = await bridge({ op: 'filePut', trip: 't-one', kind: 'booking', name: 'Booking.pdf', mime: 'application/pdf', data: b64('%PDF-1.4 booking') });
  await bridge({ op: 'inboxAppend', trip: 't-one', rows: [{ time: 't', from: 'Booking email', text: 'Add this booking to the plan: "Hotel"', status: 'Waiting',
    file: 'r2:' + file.id + '\nhttps://drive.google.com/file/d/OLDDRIVEFILE0000000000/view' }] });
  const ib = await task(pass, { query: '?op=inbox' });
  const bk = ib.rows.find((r) => r.row === 5);
  check(ib.ok && ib.trip === 't-one' && ib.only.join() === '2' && ib.rows.length === 4 && bk.files[0].name === 'Booking.pdf' && bk.files[1].drive, 'GET op=inbox: the trip\'s rows with their files');
  const f = await task(pass, { query: '?op=file&row=5&n=0' });
  check(f.status === 200 && f.type === 'application/pdf' && Buffer.from(f.bytes).toString() === '%PDF-1.4 booking', 'GET op=file: the file itself');
  check((await task(pass, { query: '?op=file&row=5&n=1' })).error === 'drive', 'a Drive link is opened in Drive, as before');
  check((await task(null, { query: '?op=inbox&pass=' + pass })).ok, 'the pass also works as ?pass=');
  const set = await task(pass, { method: 'POST', body: { op: 'set', row: 2, status: 'Done', done: '2026-12-12 11:00', change: 'moved', reason: 'asked', reasonText: 'They asked for a later lunch' } });
  const r2 = raw("SELECT status, done_at, change_kind, reason, reason_text, changed_by FROM inbox WHERE trip = 't-one' AND row_no = 2")[0];
  check(set.ok && r2.status === 'Done' && r2.change_kind === 'moved' && r2.reason === 'asked' && r2.changed_by === 'apply:RUN-1', 'POST set: Status, Done at and the reason code for the change');
  check((await task(pass, { method: 'POST', body: { op: 'set', row: 2, status: 'Waiting' } })).error === 'notyours', 'a row already Done is not the task\'s any more');
  check((await task(pass, { method: 'POST', body: { op: 'set', row: 4, status: 'Done', reply: 'Noon' } })).error === 'notyours', 'Apply now cannot answer a question (Asking rows are the question task\'s)');
  check((await task(pass, { method: 'POST', body: { op: 'set', row: 5, status: 'Cancelled' } })).error === 'badstatus', 'only the statuses a task may set');
  check((await task(pass, { method: 'POST', body: { op: 'set', row: 5, reason: 'because' } })).error === 'badreason', 'reason codes come from the list');
  const bkg = await task(pass, { method: 'POST', body: { op: 'booking', row: 5, kind: 'hotel', supplier: 'Oakwood', channel: 'Agoda', code: 'AG-123', forDate: '2027-01-16', amount: 33403, currency: 'sgd', source: 'email' } });
  const b = raw('SELECT * FROM bookings')[0];
  check(bkg.ok && b.kind === 'hotel' && b.amount_minor === 33403 && b.currency === 'SGD' && b.channel === 'agoda' && b.status === 'confirmed' && b.run === 'RUN-1', 'POST booking records what was booked, money in minor units');
  check((await task(pass, { method: 'POST', body: { op: 'booking', kind: 'hotel', amount: 12.5 } })).error === 'badamount', 'amounts are whole minor units');
  check((await task(pass, { method: 'POST', body: { op: 'draft', rows: [] } })).error === 'badkind', 'only a draft pass writes draft rows');
  // another trip's pass can't reach t-one, and the question task only answers questions and readings
  const other = (await bridge({ op: 'taskPass', trip: 't-two', kind: 'apply', run: 'RUN-2' })).pass;
  check((await task(other, { query: '?op=inbox' })).rows.every((r) => r.from === 'JY'), 'a pass sees its own trip only');
  check((await task(other, { query: '?op=file&row=5&n=0' })).error === 'nothing', 'and none of another trip\'s files');
  const ask = (await bridge({ op: 'taskPass', trip: 't-one', kind: 'ask', run: 'ASK-1' })).pass;
  check((await task(ask, { method: 'POST', body: { op: 'set', row: 4, status: 'Done', reply: 'Checkout is 11am.', done: '2026-12-12 11:02' } })).ok, 'the question task answers an Asking row');
  check((await task(ask, { method: 'POST', body: { op: 'set', row: 5, status: 'Done' } })).error === 'notyours', 'but cannot apply a Waiting request');
  const draft = (await bridge({ op: 'taskPass', trip: 't-one', kind: 'draft', run: 'DRAFT-1' })).pass;
  const dr = await task(draft, { method: 'POST', body: { op: 'draft', replace: true, rows: [{ day: '2027-01-16', time: '0900hr', type: 'Lunch', name: 'Bánh mì Phượng [Added]', info: '', notes: '- crispy', for: '' }] } });
  check(dr.ok && (await bridge({ op: 'draftRows', trip: 't-one' })).rows[0][3] === 'Bánh mì Phượng [Added]', 'a draft pass writes plan rows; draftRows reads them as the tab did');
  check((await bridge({ op: 'draftClear', trip: 't-one' })).removed === 1, 'draftClear empties them');
  // live: only on the live hosts, never a preview, and its pass is the live database's
  check((await task(pass, { path: '/api/task', host: 'pr-9-justfollow.jaywhyleeong.workers.dev' })).error === 'nolive', 'the live task route never answers on a PR preview');
  check((await task(pass, { path: '/api/task' })).error === 'nopass', 'a test pass does not open the live route');
  // a pass ends after 6 hours
  env.DB_TEST.raw.prepare('UPDATE task_passes SET expires = 1').run();
  check((await task(pass, { query: '?op=inbox' })).error === 'nopass', 'an old pass is refused');
}

// 4. logSignal: signed-in members of the trip only, as a person id
{
  const tokenHash = async (t) => Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode('jf-session|' + t))).toString('base64url');
  const tok = 'tok_' + 'a'.repeat(30), exp = new Date(Date.now() + 86400e3).toISOString();
  env.DB_TEST.raw.prepare("INSERT INTO people (email, name, status) VALUES ('ev@example.com', 'Ev', 'Active')").run();
  env.DB_TEST.raw.prepare("INSERT INTO members (trip, email, role, name, status) VALUES ('t-one', 'ev@example.com', 'Can edit', 'KA', 'Active')").run();
  env.DB_TEST.raw.prepare('INSERT INTO sessions (token_hash, email, created, expires) VALUES (?, ?, ?, ?)').run(await tokenHash(tok), 'ev@example.com', 'now', exp);
  const ok = await api('logSignal', ['t-one', 's:' + tok, 'maps_tap', 'https://www.google.com/maps/search/?api=1&query=Ramen']);
  const row = raw('SELECT * FROM signals')[0];
  check(ok.ok && JSON.parse(ok.result).logged && row.kind === 'maps_tap' && row.person_id === 1 && !JSON.stringify(row).includes('@'), 'a member\'s tap is logged with their person id, no email');
  check(!JSON.parse((await api('logSignal', ['t-two', 's:' + tok, 'maps_tap', ''])).result).logged, 'not on that trip: not logged');
  check(!JSON.parse((await api('logSignal', ['t-one', '1111', 'maps_tap', ''])).result).logged, 'a trip-PIN phone: not logged');
  check(!JSON.parse((await api('logSignal', ['t-one', 's:' + tok, 'sell_data', ''])).result).logged, 'an unknown kind: not logged');
  check(raw('SELECT COUNT(*) AS n FROM signals')[0].n === 1, 'only the one tap is in the table');
}

console.log(fails ? '\n' + fails + ' FAILED' : '\nall task tests passed');
process.exit(fails ? 1 : 0);
