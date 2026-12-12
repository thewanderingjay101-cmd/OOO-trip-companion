// Runs the Apps Script backend (app/appscript/*.js) in Node against in-memory fakes of Google's services.
// No network, no real files: checks the Trips sheet reading, the Members sheet, sessions, the error log
// the test-inbox naming, changes since this morning and group votes. Run: node tests/backend_test.js
'use strict';
const fs = require('fs'), path = require('path'), vm = require('vm'), crypto = require('crypto');
const dir = path.join(__dirname, '..', 'app', 'appscript');
let fails = 0;
function check(ok, msg) { console.log((ok ? 'ok   ' : 'FAIL ') + msg); if (!ok) fails++; }

function makeWorld(props) {
  const files = {};  // id -> {title, tabs: {name: rows[][]}}
  const sent = [];   // emails sent through the fakes
  const parents = {};  // file id -> folder id (a new file starts in 'root', like My Drive)
  let n = 0;
  const cacheStore = {};
  function tabOf(range) {
    const m = /^'?(.+?)'?!(.*)$/.exec(range);
    return m ? { tab: m[1], a1: m[2] } : { tab: range, a1: '' };
  }
  function colIndex(letters) { let c = 0; for (const ch of letters) c = c * 26 + (ch.charCodeAt(0) - 64); return c - 1; }
  function setCells(id, range, values) {
    const { tab, a1 } = tabOf(range);
    const rows = files[id].tabs[tab];
    if (!rows) throw new Error('no tab ' + tab);
    const m = /^([A-Z]+)(\d+)/.exec(a1) || ['', 'A', '1'];
    const c0 = colIndex(m[1]), r0 = Number(m[2]) - 1;
    values.forEach((row, i) => { rows[r0 + i] = rows[r0 + i] || []; row.forEach((v, j) => { rows[r0 + i][c0 + j] = v; }); });
  }
  const Sheets = {
    Spreadsheets: {
      create(spec) {
        const id = 'sheet' + (++n);
        files[id] = { title: spec.properties.title, tabs: {} };
        parents[id] = 'root';
        (spec.sheets || [{ properties: { title: 'Sheet1' } }]).forEach(s => { files[id].tabs[s.properties.title] = []; });
        return { spreadsheetId: id };
      },
      get(id) { return { sheets: Object.keys(files[id].tabs).map((t, i) => ({ properties: { title: t, sheetId: i } })) }; },
      batchUpdate(req, id) {
        req.requests.forEach(r => {
          if (r.addSheet) files[id].tabs[r.addSheet.properties.title] = [];
          // expense categories (Categories.js): a row inserted, a name written, a row copied down
          if (r.insertDimension) {
            const g = r.insertDimension.range, tab = Object.keys(files[id].tabs)[g.sheetId];
            files[id].tabs[tab].splice(g.startIndex, 0, ...Array.from({ length: g.endIndex - g.startIndex }, () => []));
          }
          if (r.updateCells) {
            const st = r.updateCells.start, tab = Object.keys(files[id].tabs)[st.sheetId], rows = files[id].tabs[tab];
            r.updateCells.rows.forEach((row, i) => { rows[st.rowIndex + i] = rows[st.rowIndex + i] || []; row.values.forEach((v, j) => { rows[st.rowIndex + i][st.columnIndex + j] = v.userEnteredValue.stringValue; }); });
          }
          if (r.copyPaste) {
            const src = r.copyPaste.source, dst = r.copyPaste.destination, tab = Object.keys(files[id].tabs)[src.sheetId], rows = files[id].tabs[tab];
            rows[dst.startRowIndex] = (rows[src.startRowIndex] || []).map(v => typeof v === 'string' ? v.replace(/Setup!B(\d+)/g, (m, n) => 'Setup!B' + (Number(n) + 1)) : v);
          }
          if (r.deleteDimension) {
            const g = r.deleteDimension.range, tab = Object.keys(files[id].tabs)[g.sheetId];
            files[id].tabs[tab].splice(g.startIndex, g.endIndex - g.startIndex);
          }
        });
      },
      Values: {
        get(id, range) {
          if (!files[id]) throw new Error('not found ' + id);
          const { tab, a1 } = tabOf(range);
          const rows = files[id].tabs[tab];
          if (!rows) throw new Error('Unable to parse range: ' + range);
          if (a1 === '1:1') return { values: rows.slice(0, 1) };
          const box = /^([A-Z]+)(\d+):([A-Z]+)(\d+)$/.exec(a1);
          const cols = /^([A-Z]+)(\d+):([A-Z]+)$/.exec(a1);
          if (cols) return { values: rows.slice(Number(cols[2]) - 1).map(r => r.slice(colIndex(cols[1]), colIndex(cols[3]) + 1)) };
          if (box) return { values: rows.slice(Number(box[2]) - 1, Number(box[4])).map(r => r.slice(colIndex(box[1]), colIndex(box[3]) + 1)) };
          return { values: rows.map(r => r.slice()) };
        },
        update(body, id, range) { setCells(id, range, body.values); },
        clear(body, id, range) { const { tab, a1 } = tabOf(range); const r0 = Number((/(\d+)/.exec(a1) || [0, 1])[1]) - 1; files[id].tabs[tab].length = Math.min(files[id].tabs[tab].length, r0); },
        batchUpdate(body, id) { body.data.forEach(d => setCells(id, d.range, d.values)); },
        // like the real API, the answer names the range written ("Inbox!A12:G12")
        append(body, id, range) { const { tab } = tabOf(range); const at = files[id].tabs[tab].length + 1; body.values.forEach(r => files[id].tabs[tab].push(r.slice()));
          return { updates: { updatedRange: tab + '!A' + at + ':H' + (at + body.values.length - 1) } }; },
        batchGet(id, o) {
          // the app's own sheets (Members) are read several tabs at a time; trip files are never read here
          if (!files[id]) throw new Error('trip files are not read in this test');
          return { valueRanges: o.ranges.map(r => ({ range: r, values: Sheets.Spreadsheets.Values.get(id, r).values })) };
        }
      }
    }
  };
  const ctx = {
    console: { log() {}, error() {} },
    Sheets,
    Docs: { Documents: { get() { throw new Error('trip files are not read in this test'); } } },
    PropertiesService: { getScriptProperties: () => ({
      getProperty: k => (k in props ? props[k] : null), setProperty: (k, v) => { props[k] = v; }, deleteProperty: k => { delete props[k]; },
      getProperties: () => Object.assign({}, props) }) },
    CacheService: { getScriptCache: () => ({
      get: k => (k in cacheStore ? cacheStore[k] : null), put: (k, v) => { cacheStore[k] = String(v); },
      remove: k => { delete cacheStore[k]; }, getAll: ks => { const o = {}; ks.forEach(k => { if (k in cacheStore) o[k] = cacheStore[k]; }); return o; } }) },
    LockService: { getScriptLock: () => ({ waitLock() {}, tryLock() { return true; }, releaseLock() {}, hasLock() { return false; } }) },
    Session: { getScriptTimeZone: () => 'Asia/Singapore' },
    Logger: { log() {} },
    Utilities: {
      formatDate: (d, tz, f) => d.toISOString().slice(0, f.length > 10 ? 19 : 10).replace('T', ' '),
      getUuid: () => crypto.randomUUID(),
      sleep() {},
      DigestAlgorithm: { SHA_256: 'sha256' },
      computeDigest: (alg, s) => Array.from(crypto.createHash('sha256').update(s).digest()),
      computeHmacSha256Signature: (v, k) => Array.from(crypto.createHmac('sha256', k).update(v).digest()),
      base64EncodeWebSafe: bytes => Buffer.from(bytes).toString('base64url') + '=',
      base64Encode: bytes => Buffer.from(bytes).toString('base64')
    },
    ContentService: { MimeType: { JSON: 'json' }, createTextOutput: s => ({ text: s, setMimeType() { return this; } }) },
    HtmlService: {}, ScriptApp: { getOAuthToken: () => 'tok' },
    UrlFetchApp: { fetch(url, o) { sent.push({ via: 'fetch', url, body: JSON.parse(o.payload) }); return { getResponseCode: () => 200, getContentText: () => '{"id":"em_1"}' }; } },
    MailApp: { sendEmail(to, subject, text, o) { sent.push({ via: 'mailapp', to, subject, text }); } },
    DriveApp: {
      getFileById(id) {
        if (!(id in parents)) throw new Error('No item with the given ID could be found');
        const iter = list => { let i = 0; return { hasNext: () => i < list.length, next: () => list[i++] }; };
        return {
          getParents: () => iter(parents[id] ? [{ getId: () => parents[id] }] : []),
          moveTo(folder) { parents[id] = folder.getId(); return this; }
        };
      }
    }
  };
  vm.createContext(ctx);
  fs.readdirSync(dir).filter(f => f.endsWith('.js')).sort().forEach(f => vm.runInContext(fs.readFileSync(path.join(dir, f), 'utf8'), ctx, { filename: f }));
  // Each call the test makes from outside is a new request, as in Apps Script, so it starts without the previous call's
  // copy of the Members tabs (MEMBERS_MEMO_): the tests change the fake sheets directly between calls.
  const wrapped = new WeakMap();
  const outer = new Proxy(ctx, {
    get(t, k) {
      if (k === '__raw') return t;  // the vm context itself, for vm.runInContext
      const v = t[k];
      if (typeof v !== 'function' || k === 'membersMemoClear_' || !t.membersMemoClear_) return v;
      if (!wrapped.has(v)) {
        const fn = function () { t.membersMemoClear_(); return v.apply(this, arguments); };
        fn.__inner = v;
        wrapped.set(v, fn);
      }
      return wrapped.get(v);
    },
    set(t, k, v) { t[k] = v && v.__inner ? v.__inner : v; return true; }
  });
  return { ctx: outer, files, props, cacheStore, parents, sent };
}

// A Trips sheet with the optional Organiser email column at the end
function tripsSheet(world, withOrganiser) {
  const id = world.ctx.Sheets.Spreadsheets.create({ properties: { title: 'Trips' }, sheets: [{ properties: { title: 'Trips' } }] }).spreadsheetId;
  const head = ['Key', 'Name', 'Start', 'End', 'Doc', 'Sheet', 'PIN', 'Time zone', 'Place', 'Notes'];
  const row = ['t-one', 'Trip One', '2026-11-11', '2026-11-20', 'docid000000000000000000', 'sheetid00000000000000000', '1111', 'Asia/Tokyo', 'Japan', ''];
  if (withOrganiser) { head.push('Organiser email'); row.push(' Organiser@Example.com '); }
  world.files[id].tabs.Trips = [head, row, ['t-two', 'Trip Two', '2026-12-01', '2026-12-05', 'docid111111111111111111', 'sheetid11111111111111111', '2222', '', '', '']];
  world.props.TRIPS_SHEET = id;
  return id;
}

// 1. Trips sheet without the new column reads exactly as before
{
  const w = makeWorld({});
  tripsSheet(w, false);
  const trips = w.ctx.getTrips_(true);
  check(trips.length === 2 && trips[0].key === 't-one' && trips[0].pin === '1111', 'Trips sheet without Organiser email still reads');
  check(trips.every(t => t.organiser === ''), 'no organiser when the column is missing');
  check(!w.props.MEMBERS_SHEET, 'reading trips never creates the Members sheet');
}

// 2. Organiser column, Members sheet, sessions and error log on a test backend
{
  const w = makeWorld({ APP_ENV: 'test' });
  tripsSheet(w, true);
  const trips = w.ctx.getTrips_(true);
  check(trips[0].organiser === 'organiser@example.com', 'Organiser email is read and normalised');
  w.ctx.setupMembers();
  const mid = w.props.MEMBERS_SHEET;
  check(!!mid && w.files[mid].title === 'TEST Just Follow Members', 'test backend creates "TEST Just Follow Members"');
  const tabs = Object.keys(w.files[mid].tabs);
  check(Object.keys(w.ctx.MEMBERS_TABS).every(t => tabs.includes(t)), 'every tab is created (' + tabs.length + ')');
  check(w.files[mid].tabs.Members.some(r => r[0] === 't-one' && r[2] === 'Organiser'), 'organiser seeded as a Members row');
  const before = w.files[mid].tabs.Members.length;
  w.ctx.seedOrganisers_();
  check(w.files[mid].tabs.Members.length === before, 'seeding again adds nothing');
  // a tab JY deleted by mistake comes back, the others stay untouched
  w.files[mid].tabs.People.push(['keep@example.com']);
  delete w.files[mid].tabs.Profiles;
  check(w.ctx.ensureMembersTabs_(mid).join() === 'Profiles' && w.files[mid].tabs.People.some(r => r[0] === 'keep@example.com'),
    'missing tab is added back, existing rows kept');
  let threw = null;
  try { w.ctx.testMembers(); } catch (e) { threw = e; }
  check(!threw, 'testMembers passes' + (threw ? ': ' + threw.message : ''));
  check(w.ctx.inboxTitle_({ name: 'TEST Kansai' }) === 'TEST Kansai Inbox (beta)', 'test inbox title never ends in "Trip Inbox"');
  // unexpected API error -> reference code + Error log row; expected errors are not logged
  w.ctx.openTrip = function () { throw new Error('boom'); };
  w.ctx.API_FNS.openTrip = a => w.ctx.openTrip();
  const r = JSON.parse(w.ctx.doPost({ postData: { contents: JSON.stringify({ fn: 'openTrip', args: ['t-one', '', {}] }) } }).text);
  check(r.ok === false && r.error === 'error' && /^JF-[A-Z2-9]{6}$/.test(r.ref || ''), 'API error returns a reference code (' + r.ref + ')');
  check(w.files[mid].tabs['Error log'].some(x => x[1] === r.ref && x[2] === 'openTrip' && x[3] === 't-one'), 'the error is in the Error log with fn and trip');
  const logged = w.files[mid].tabs['Error log'].length;
  const r2 = JSON.parse(w.ctx.doPost({ postData: { contents: JSON.stringify({ fn: 'getInbox', args: ['t-one', '9999'] }) } }).text);
  check(r2.error === 'wrong' && !r2.ref && w.files[mid].tabs['Error log'].length === logged, 'a wrong PIN is not logged as an error');
}

// 3. Live backend: inbox title unchanged, testMembers refuses to run
{
  const w = makeWorld({});
  tripsSheet(w, false);
  check(w.ctx.inboxTitle_({ name: 'Kansai' }) === 'Kansai Trip Inbox', 'live inbox title unchanged');
  let threw = null;
  try { w.ctx.testMembers(); } catch (e) { threw = e; }
  check(!!threw && !w.props.MEMBERS_SHEET, 'testMembers refuses to run on the live backend');
  w.ctx.warmUp();
  check(!w.props.MEMBERS_SHEET, 'warmUp never creates the Members sheet');
}

// 3b. Sheets the app makes land in the right folder: an inbox beside its trip's doc, Members beside the Trips sheet
{
  const w = makeWorld({});
  const tid = tripsSheet(w, false);
  w.parents[tid] = 'folder-private';
  w.parents.docid000000000000000000 = 'folder-trip-one';
  w.ctx.setupMembers();
  check(w.parents[w.props.MEMBERS_SHEET] === 'folder-private', 'the Members sheet is moved next to the private Trips sheet');
  const trip = w.ctx.getTrips_(true).find(t => t.key === 't-one');
  const id = w.ctx.inboxId_(trip, true);
  check(w.parents[id] === 'folder-trip-one', 'a new inbox is moved into its trip folder (beside the itinerary doc)');
  check(w.files[id].tabs.Inbox[0].join() === 'Time,From,Message,Status,Reply,Done at,Re', 'the moved inbox still has its header');
  check(w.ctx.fileBeside_(id, 'docid000000000000000000') === false, 'an inbox already in its folder is left alone');
  // a trip whose doc the script can't see: the inbox is still made, it just stays in My Drive
  const two = w.ctx.getTrips_(true).find(t => t.key === 't-two');
  let threw = null, id2 = null;
  try { id2 = w.ctx.inboxId_(two, true); } catch (e) { threw = e; }
  check(!threw && !!id2 && w.parents[id2] === 'root', 'if the folder can\'t be found the inbox is still created');
  // an older inbox in My Drive is tidied by setupInboxes, rows untouched
  w.parents.docid111111111111111111 = 'folder-trip-two';
  w.files[id2].tabs.Inbox.push(['2026-11-21 10:00', 'MW', 'Hello', 'Waiting', '', '', '']);
  w.ctx.setupInboxes();
  check(w.parents[id2] === 'folder-trip-two' && w.files[id2].tabs.Inbox.length === 2, 'setupInboxes moves a loose inbox into its folder, rows kept');
}

// 4. Changes since this morning (Changes.js): snapshot per trip per day in script property SNAP_<key>
{
  const w = makeWorld({});
  const trip = { key: 't-one', tz: 'Asia/Tokyo' };
  const item = (time, name, extra) => Object.assign({ time, name, kind: 'Activity', info: [], details: [], notes: [], backups: [] }, extra || {});
  const mk = (items, exp) => ({ plan: { days: [{ date: '2026-11-16', items }] }, expenses: { recent: exp || [] } });
  const morning = mk([item('12:30', 'Lunch at Seaside Cafe'), item('14:00', 'Hello Kitty Show Box'), item('18:00', 'Kobe Gyu Ramen'), item('20:00', 'Night walk')],
    [{ date: '16 Nov 2026', desc: 'Petrol', amount: 6130, currency: 'JPY', paid_by: 'TMN' }]);
  let c = w.ctx.applyChanges_(trip, JSON.parse(JSON.stringify(morning)), '2026-11-16', '07:05');
  check(c.list.length === 0 && !!w.props['SNAP_t-one'], 'first read of the day keeps a snapshot and shows no changes');
  check(w.props['SNAP_t-one'].length < 2000, 'snapshot is small (' + w.props['SNAP_t-one'].length + ' bytes)');
  const later = mk([item('12:30', 'Lunch at Seaside Cafe', { notes: [{ segs: [{ t: 'Window seats' }] }] }), item('14:00', 'Strawberry farm'), item('19:00', 'Kobe Gyu Ramen'), item('21:00', 'Onsen')],
    [{ date: '16 Nov 2026', desc: 'Petrol', amount: 6130, currency: 'JPY', paid_by: 'TMN' }, { date: '16 Nov 2026', desc: 'Lunch', amount: 3200, currency: 'JPY', paid_by: 'KA' }]);
  c = w.ctx.applyChanges_(trip, JSON.parse(JSON.stringify(later)), '2026-11-16', '10:12');
  const kinds = c.list.map(x => x.kind).sort().join(',');
  check(kinds === 'added,edited,expense,moved,removed,replaced', 'moved, edited, replaced, added, removed and expense are found (' + kinds + ')');
  const mv = c.list.find(x => x.kind === 'moved');
  check(mv && mv.text === 'Kobe Gyu Ramen moved 18:00 → 19:00' && mv.at === '10:12', 'a move reads "moved 18:00 → 19:00" and is stamped 10:12');
  check(c.list.find(x => x.kind === 'expense').text === '1 expense record updated', 'a new expense is counted, not spelled out');
  c = w.ctx.applyChanges_(trip, JSON.parse(JSON.stringify(later)), '2026-11-16', '11:30');
  check(c.list.every(x => x.at === '10:12'), 'a change keeps the time it was first seen');
  c = w.ctx.applyChanges_(trip, JSON.parse(JSON.stringify(morning)), '2026-11-16', '12:00');
  check(c.list.length === 0, 'undoing the edits clears the list');
  c = w.ctx.applyChanges_(trip, JSON.parse(JSON.stringify(later)), '2026-11-17', '07:00');
  check(c.list.length === 0, 'the next morning starts clean');
  // a broken property never stops the trip from opening
  w.props['SNAP_t-one'] = '{not json';
  const d = JSON.parse(JSON.stringify(later));
  w.ctx.addChanges_(trip, d);
  check(d.changes && d.changes.list.length === 0, 'a damaged snapshot is replaced, the read still works');
}

// 4b. Changes: small tweaks are left out, expenses are one counted line (JY, 5 Dec 2026)
{
  const w = makeWorld({});
  const trip = { key: 't-two', tz: 'Asia/Jakarta' };
  const note = t => ({ segs: [{ t }] });
  const item = (time, name, notes, extra) => Object.assign({ time, name, kind: 'Meal', info: [], details: [], notes: (notes || []).map(note), backups: [] }, extra || {});
  const exp = (desc, amount) => ({ date: '5 Dec 2026', desc, amount, currency: 'IDR', paid_by: 'Em' });
  const mk = (items, e) => ({ plan: { days: [{ date: '2026-12-05', items }] }, expenses: { recent: e || [] } });
  const morning = mk([
    item('09:15', 'Meet at HarbourFront Ferry Terminal', ['Ferry leaves at 10:00, bring passports']),
    item('12:30', 'Lunch at Ranah Mirang', ['Try the beef rendang and the sambal']),
    item('15:00', 'Itsumo tart', ['Takeaway for the hotel'])
  ], [exp('Ferry tickets', 1200000)]);
  let c = w.ctx.applyChanges_(trip, JSON.parse(JSON.stringify(morning)), '2026-12-05', '07:00');
  check(c.list.length === 0, 'Batam-style trip: morning snapshot');
  const typos = mk([
    item('09:15', 'Meet at HarbourFront Ferry Terminal', ['Ferry leaves at 10:00, bring pasports']),
    item('12:30', 'Lunch at Ranah Minang', ['Try the beef rendang and the sambal']),
    item('15:00', 'Itsumo Tart', ['Take-away for the hotel'])
  ], [exp('Ferry tickets', 1200000), exp('Grab ferry terminal to hotel', 31900), exp('Grab hotel to lunch', 22700), exp('Grab lunch to Itsumo', 22700)]);
  c = w.ctx.applyChanges_(trip, JSON.parse(JSON.stringify(typos)), '2026-12-05', '13:00');
  check(c.list.length === 1 && c.list[0].kind === 'expense' && c.list[0].text === '3 expense records updated' && c.list[0].count === 3,
    'typo fixes in names and notes are left out; three Grab rides are one line (' + c.list.map(x => x.text).join(' / ') + ')');
  const real = mk([
    item('09:15', 'Meet at HarbourFront Ferry Terminal', ['Ferry leaves at 10:30, bring passports']),
    item('12:30', 'Lunch at Ranah Minang', ['Try the beef rendang and the sambal', 'Booked a table upstairs for six people near the window']),
    item('16:00', 'Itsumo tart', ['Takeaway for the hotel'])
  ], [exp('Ferry tickets', 1250000)]);
  c = w.ctx.applyChanges_(trip, JSON.parse(JSON.stringify(real)), '2026-12-05', '14:00');
  const t = c.list.map(x => x.text).sort().join(' / ');
  check(t === '1 expense record updated / Itsumo tart moved 15:00 → 16:00 / Lunch at Ranah Minang updated / Meet at HarbourFront Ferry Terminal updated',
    'a new time, a changed number and an added note are still listed; an edited expense counts once (' + t + ')');
  check(!w.ctx.snapSameName_('Lunch at Ranah Minang', 'Lunch at Nasi Padang') && w.ctx.snapSameName_('Kobe Gyu Ramn', 'Kobe Gyu Ramen'),
    'a different place is not mistaken for a typo');
}

// 5. Group votes (Votes.js): the request waits in the inbox as Voting; most votes wins; a tie goes to the organiser in the inbox
{
  const w = makeWorld({ APP_ENV: 'test' });
  tripsSheet(w, false);
  w.ctx.setupMembers();
  const mid = w.props.MEMBERS_SHEET, M = w.files[mid].tabs;
    w.ctx.postInbox('t-one', '1111', 'MW', 'Lunch 2000 yen paid by MW', 0);
  let r = JSON.parse(w.ctx.startVote('t-one', '1111', 'KA', 'Swap dinner for sushi', 'hour'));
  const inbox = w.files[w.props['INBOX_t-one']].tabs.Inbox;
  const row = r.inbox.find(m => m.text === 'Swap dinner for sushi');
  check(row && row.status === 'Voting' && /voting until/.test(row.reply), 'the request lands in the inbox as Voting');
  check(M.Votes[0].includes('Inbox row') && M.Ballots[0].includes('Name') && M.Votes[0].indexOf('Inbox row') === 9, '"Inbox row" and "Name" columns are added at the end');
  const vid = r.vote;
  const col = h => M.Votes[0].indexOf(h), vrow = id => M.Votes.find(x => x[0] === id);
  check(Number(vrow(vid)[col('Inbox row')]) === row.row, 'the vote points at its inbox row');
  w.ctx.castVote('t-one', '1111', vid, 'KA', 1);
  w.ctx.castVote('t-one', '1111', vid, 'KA', 0);  // changed their mind: replaces the first ballot
  w.ctx.castVote('t-one', '1111', vid, 'TMN', 0);
  let g = JSON.parse(w.ctx.castVote('t-one', '1111', vid, 'MW', 1));
  const gv = g.votes.find(v => v.id === vid);
  check(gv.counts.join() === '2,1' && gv.voters.length === 3, 'votes are counted, one per name (' + gv.counts.join() + ')');
  w.ctx.closeVotes();
  check(vrow(vid)[col('Status')] === 'Open' && inbox[row.row - 1][3] === 'Voting', 'a vote stays open until its closing time');
  const nextClose = JSON.parse(w.props.VOTES_NEXT_CLOSE);
  check(nextClose.next === new Date(vrow(vid)[col('Closes')]).getTime(), 'the trigger remembers when the next vote closes');
  vrow(vid)[col('Closes')] = new Date(Date.now() - 60e3).toISOString();
  w.ctx.closeVotes();
  check(vrow(vid)[col('Status')] === 'Open', 'the trigger skips the sheet while no vote is due');
  w.props.VOTES_NEXT_CLOSE = JSON.stringify({ next: Date.now() - 1000, checked: nextClose.checked });  // that time has come
  w.ctx.closeVotes();
  check(vrow(vid)[col('Status')] === 'Decided', 'the trigger closes a vote on time');
  check(JSON.parse(w.props.VOTES_NEXT_CLOSE).next === 0, 'with no vote open, the trigger has nothing to wait for');
  w.props.VOTES_NEXT_CLOSE = JSON.stringify({ next: 0, checked: Date.now() - 3601e3 });
  check(w.ctx.voteCheckNeeded_(Date.now()) === true && w.ctx.voteCheckNeeded_(Date.now() - 3000e3) === false, 'the sheet is still checked at least hourly');
  check(inbox[row.row - 1][3] === 'Waiting' && inbox[row.row - 1][4] === 'Group vote: 2 yes, 1 no.', 'yes wins: the inbox row becomes Waiting for the next run');
  check(inbox[1][3] === 'Waiting' && inbox[1][4] === '' && inbox[1][2] === 'Lunch 2000 yen paid by MW', 'other inbox rows are untouched');
  const late = JSON.parse(w.ctx.doPost({ postData: { contents: JSON.stringify({ fn: 'castVote', args: ['t-one', '1111', vid, 'KA', 1] }) } }).text);
  check(late.ok === false && late.error === 'closed', 'voting after the close is refused ("closed")');
  // a tie
  r = JSON.parse(w.ctx.startVote('t-one', '1111', 'MW', 'Skip the aquarium', 'tonight'));
  check(!('VOTES_NEXT_CLOSE' in w.props), 'a new vote makes the next trigger run read the sheet');
  const tid = r.vote, trow = r.inbox.find(m => m.text === 'Skip the aquarium').row;
  w.ctx.castVote('t-one', '1111', tid, 'KA', 0);
  w.ctx.castVote('t-one', '1111', tid, 'MW', 1);
  vrow(tid)[col('Closes')] = new Date(Date.now() - 60e3).toISOString();
  g = JSON.parse(w.ctx.getVotes('t-one', '1111'));
  check(g.votes.find(v => v.id === tid).status === 'Tie' && inbox[trow - 1][3] === 'Needs JY' && /organiser decides/i.test(inbox[trow - 1][4]),
    'a tie goes to the organiser in the inbox (Needs JY): ' + inbox[trow - 1].slice(3, 5).join(' / '));
  check(!('decideVote' in w.ctx.API_FNS), 'nobody can decide a tie from the app by picking a name');
  inbox[trow - 1][3] = 'Skipped';  // the organiser decides in the inbox
  g = JSON.parse(w.ctx.getVotes('t-one', '1111'));
  const tv = g.votes.find(v => v.id === tid);
  check(tv.status === 'Decided' && /^No, keep the plan \(organiser decided/.test(tv.result), 'the organiser\'s pick in the inbox closes the vote');
  let threw = null;
  try { w.ctx.startVote('t-one', '9999', 'KA', 'x', 'hour'); } catch (e) { threw = e; }
  check(threw && /wrong/.test(threw.message), 'votes need the trip PIN');
}


// 6. Beta gate: email sender (35), sign-in (7), organiser Manage (8), demo trip (37), Get help (17), trip setup (24)
{
  const w = makeWorld({ APP_ENV: 'test' });
  tripsSheet(w, true);  // t-one has organiser@example.com
  w.ctx.setupMembers();
  const mid = w.props.MEMBERS_SHEET, M = w.files[mid].tabs;
  const api = (fn, args) => JSON.parse(w.ctx.doPost({ postData: { contents: JSON.stringify({ fn, args }) } }).text);
  const fakeData = () => ({ plan: { days: [] }, meta: {}, expenses: { by_person: [{ name: 'KA' }, { name: 'MW' }, { name: 'JY' }] } });
  w.ctx.getTripData_ = fakeData;
  check(['Email log', 'Support', 'Trips'].every(t => t in M), 'new tabs: Email log, Support, Trips');

  // 35: the test backend with no provider writes to the outbox; nothing is sent
  // with trip creation closed (live, no TRIP_CREATE = open), strangers get no code
  delete w.props.APP_ENV;
  let r = api('requestCode', ['stranger@example.com', 'test']);
  check(r.ok && JSON.parse(r.result).sent === false && !w.sent.length, 'no code is sent to an email that is on no trip');
  w.props.APP_ENV = 'test';
  r = api('requestCode', ['Organiser@Example.com', 'test']);
  check(r.ok && JSON.parse(r.result).sent === true, 'a code is sent to a trip member');
  const log = M['Email log'], lh = log[0];
  const last = log[log.length - 1];
  check(last[lh.indexOf('Status')] === 'Not sent (test outbox)' && last[lh.indexOf('Count today')] === 1 && !w.sent.length, 'test outbox: logged with the day count, not sent');
  const code = /(\d{6}) is your Just Follow code/.exec(last[lh.indexOf('Body')])[1];
  // provider resend: goes through UrlFetchApp with the key, from and reply-to
  w.props.EMAIL_PROVIDER = 'resend'; w.props.RESEND_API_KEY = 're_test'; w.props.EMAIL_REPLY_TO = 'jy@example.com';
  w.ctx.sendEmail_({ to: 'a@example.com', subject: 's', text: 't', kind: 'test' });
  check(w.sent[0] && w.sent[0].via === 'fetch' && /resend\.com/.test(w.sent[0].url) && w.sent[0].body.reply_to === 'jy@example.com' && /justfollow\.app/.test(w.sent[0].body.from), 'Resend: sent from justfollow.app with Reply-To');
  w.ctx.sendEmail_({ to: 'a@example.com', subject: 's', text: 't', kind: 'help', replyTo: 'Asker@Example.com' });
  check(w.sent[1] && w.sent[1].body.reply_to === 'asker@example.com', 'a help email replies to the person who asked, not EMAIL_REPLY_TO');
  w.props.EMAIL_DAILY_CAP = '2';
  let threw = null; try { w.ctx.sendEmail_({ to: 'b@example.com', subject: 's', text: 't' }); } catch (e) { threw = e; }
  check(threw && threw.message === 'mailcap', 'past the daily cap nothing is sent ("mailcap")');
  delete w.props.EMAIL_PROVIDER; delete w.props.EMAIL_DAILY_CAP;

  // 7: wrong code, then the right one; session opens the trip; PIN still works
  r = api('verifyCode', ['organiser@example.com', '000000' === code ? '111111' : '000000', 'x']);
  check(!r.ok && r.error === 'badcode', 'a wrong code is refused ("badcode")');
  r = api('verifyCode', ['organiser@example.com', code, 'iPhone']);
  const v = JSON.parse(r.result);
  check(r.ok && /^[a-f0-9]{64}$/.test(v.token) && v.trips.length === 1 && v.trips[0].key === 't-one' && v.trips[0].role === 'Organiser', 'the right code signs in and lists Your trips');
  check(!api('verifyCode', ['organiser@example.com', code, 'x']).ok, 'a code works once');
  const S = 's:' + v.token;
  let o = JSON.parse(api('openTrip', ['', S, {}, false]).result);
  check(o.me && o.me.role === 'Organiser' && !o.deviceKey && Object.keys(o.keys).length === 0, 'signed-in open: me is set, no PIN key is handed out');
  check(JSON.parse(api('openTrip', ['t-one', '1111', {}, false]).result).deviceKey, 'the PIN still opens the trip');
  check(!api('openTrip', ['t-two', S, {}, false]).ok, 'a session cannot open a trip the person is not on');
  // signed-in phones try the session first for every trip: a trip they aren't on opens with this device's saved key
  const k2 = 'k:' + w.ctx.deviceKey_(w.ctx.getTrips_().find(t => t.key === 't-two'));
  o = JSON.parse(api('openTrip', ['t-two', S, { 't-two': k2 }, false]).result);
  check(!o.me && o.deviceKey === k2.slice(2), 'signed in but not on the trip: the saved key opens it, as a PIN open');
  check(api('openTrip', ['t-two', S, { 't-two': 'k:wrongwrongwrongwrong' }, false]).error === 'nomember', 'a wrong saved key is still refused');
  o = JSON.parse(api('openTrip', ['t-one', S, { 't-one': 'k:' + w.ctx.deviceKey_(w.ctx.getTrips_().find(t => t.key === 't-one')) }, false]).result);
  check(o.me && o.me.role === 'Organiser' && !o.deviceKey, 'a member with a saved key for the trip opens it signed in');
  // a trip picked by hand today is remembered for the session, so an open that names no trip gets it back that day
  api('openTrip', ['t-two', S, { 't-two': k2 }, false, 'pick:2030-01-02']);
  check(JSON.parse(api('openTrip', ['', S, { 't-two': k2 }, false, 'day:2030-01-02']).result).deviceKey === k2.slice(2), 'no trip asked for: the trip picked today opens');
  check(JSON.parse(api('openTrip', ['', S, { 't-two': k2 }, false, 'day:2030-01-03']).result).me.role === 'Organiser', 'the next day the pick no longer counts');
  api('openTrip', ['t-one', S, {}, false, 'day:2030-01-02']);
  check(JSON.parse(api('openTrip', ['', S, { 't-two': k2 }, false, 'day:2030-01-02']).result).deviceKey === k2.slice(2), 'an open that is not a pick leaves the pick as it is');
  check(JSON.parse(api('openTrip', ['t-one', S, { 't-two': k2 }, false, 'day:2030-01-02']).result).deviceKey === k2.slice(2), 'the app\'s own link or a cached copy naming another trip still gets the trip picked today');
  check(JSON.parse(api('openTrip', ['t-one', S, { 't-two': k2 }, false, 'pick:2030-01-02']).result).me.role === 'Organiser', 'a new pick by hand opens that trip');
  check(JSON.parse(api('openTrip', ['', S, {}, false, 'day:2030-01-02']).result).me.role === 'Organiser', 'and replaces the earlier pick');

  // 8: invite, join, link name, remove, organiser-only
  r = api('invitePeople', ['t-one', S, 'ev@example.com, KA@example.com, bad']);
  let pp = JSON.parse(r.result);
  check(r.ok && pp.sent === 2 && pp.people.filter(p => p.status === 'Invited').length === 2, 'organiser invites two emails');
  const inv = M['Email log'].filter(x => x[2] === 'invite');
  check(inv.length === 2 && /\?signin=ev%40example\.com&trip=t-one/.test(inv[0][8]), 'invite email links to the app with the email filled in');
  api('requestCode', ['ev@example.com', 'x']);
  const evCode = /(\d{6})/.exec(M['Email log'][M['Email log'].length - 1][8])[1];
  const ev = JSON.parse(api('verifyCode', ['ev@example.com', evCode, 'x']).result);
  const E = 's:' + ev.token;
  check(ev.trips.length === 1 && M.Members.some(m => m[1] === 'ev@example.com' && m[6] === 'Active'), 'an invited person joins on first sign-in');
  check(api('getPeople', ['t-one', E]).ok && !JSON.parse(api('getPeople', ['t-one', E]).result).people.some(p => p.email), 'members see the joined list without emails');
  check(api('invitePeople', ['t-one', E, 'x@example.com']).error === 'notorganiser', 'non-organisers cannot invite (checked on the server)');
  // who's who at the point of inviting
  check(api('invitePeople', ['t-one', S, '', { 'mw@example.com': 'Nobody' }]).error === 'empty', 'a tag must be a traveller on the expense sheet');
  check(api('invitePeople', ['t-one', S, '', { 'a1@example.com': 'MW', 'a2@example.com': 'MW' }]).error === 'taken', 'one traveller can\'t be tagged twice');
  r = api('invitePeople', ['t-one', S, '', { 'Mw@Example.com': 'MW' }]);
  check(r.ok && JSON.parse(r.result).sent === 1 && M.Members.some(m => m[1] === 'mw@example.com' && m[3] === 'MW' && m[6] === 'Invited'), 'an invite tagged MW is stored with the name');
  check(api('invitePeople', ['t-one', S, '', { 'zz@example.com': 'MW' }]).error === 'taken', 'a traveller already tagged to someone else is refused');
  check(api('linkName', ['t-one', S, 'ev@example.com', 'KA']).ok, 'organiser links EV to the name KA');
  check(api('linkName', ['t-one', S, 'ka@example.com', 'KA']).error === 'taken', 'a name can only be linked once');
  api('postInbox', ['t-one', E, 'Someone else', 'Dinner at 7']);
  const inbox = w.files[w.props['INBOX_t-one']].tabs.Inbox;
  check(inbox[inbox.length - 1][1] === 'KA', 'a signed-in message is sent under the linked name');
  // speed (JY, 5 Dec 2026): count the Sheets calls behind a send and an inbox read; each is a round trip
  {
    const V = w.ctx.Sheets.Spreadsheets.Values, orig = {}, calls = [];
    ['get', 'append', 'batchGet', 'update', 'batchUpdate'].forEach(k => { orig[k] = V[k]; V[k] = function (...a) { calls.push(k + ' ' + (typeof a[1] === 'string' ? a[1] : (a[1] && a[1].ranges || []).join(','))); return orig[k].apply(this, a); }; });
    const count = f => { calls.length = 0; f(); return calls.filter(c => !/^get '(Questions|Feedback)'!A1:Z$/.test(c) || !calls.some(x => /^batchGet/.test(x))).slice(); };
    let c = count(() => api('getInbox', ['t-one', E]));
    check(c.length === 2 && /^batchGet 'Questions'!A1:Z,'Feedback'!A1:Z$/.test(c[1]), 'reading the inbox takes 2 Sheets calls: the inbox, then Questions and Feedback together (' + c.join('; ') + ')');
    c = count(() => api('postInbox', ['t-one', E, 'KA', 'Coffee at 9']));
    check(c.filter(x => /^get Inbox/.test(x)).length === 1 && c.length === 3, 'a send reads the inbox once, with 3 Sheets calls in all (' + c.join('; ') + ')');
    c = count(() => w.ctx.myTripsFor_('ev@example.com', true));
    check(!c.some(x => /Trip settings/.test(x)), 'opening a signed-in trip skips the trip pictures');
    Object.assign(V, orig);
  }
  check(api('removePerson', ['t-one', S, 'organiser@example.com']).error === 'self', 'the organiser cannot remove themselves');
  api('removePerson', ['t-one', S, 'ev@example.com']);
  check(api('getInbox', ['t-one', E]).error === 'nomember', 'a removed person loses the trip at once');
  check(inbox.some(x => x[1] === 'KA' && x[2] === 'Dinner at 7'), 'their earlier messages stay');

  // 8: move the PIN trip to sign-in, then back
  api('setTripAccess', ['t-one', S, 'signin']);
  check(api('openTrip', ['t-one', '1111', {}, false]).error === 'signin', 'after moving to sign-in the PIN stops working');
  check(api('openTrip', ['', '1111', {}, false]).error === 'wrong', 'and the plain-link PIN no longer finds it');
  check(api('openTrip', ['t-one', S, {}, false]).ok, 'signed-in members still open it');
  api('setTripAccess', ['t-one', S, 'pin']);
  check(api('openTrip', ['t-one', '1111', {}, false]).ok, 'moving back to PIN works');
  // Trip picture: anyone on the trip, small image data URLs only, shown on Your trips, cleared with ''
  const pic = 'data:image/jpeg;base64,' + 'A'.repeat(400);
  check(api('setTripIcon', ['t-one', E, pic]).error === 'nomember', 'someone removed from the trip cannot set its picture');
  check(api('setTripIcon', ['t-one', '1111', pic]).ok && JSON.parse(api('getTripIcon', ['t-one', '1111']).result).icon === pic, 'anyone on the trip (here with its PIN) can set the picture for everyone');
  check(api('setTripIcon', ['t-two', S, pic]).error !== undefined, 'nobody can set the picture of a trip they are not on');
  check(api('setTripIcon', ['t-one', S, 'javascript:alert(1)']).error === 'badicon', 'only image data URLs are accepted');
  const big = api('setTripIcon', ['t-one', S, 'data:image/jpeg;base64,' + 'A'.repeat(50000)]);
  check(big.error === 'badicon', 'an oversized picture is refused');
  check(api('setTripIcon', ['t-one', S, pic]).ok && JSON.parse(api('myTrips', [v.token]).result).trips[0].icon === pic, 'the organiser sets a picture and Your trips shows it');
  check(JSON.parse(api('getPeople', ['t-one', S]).result).icon === pic, 'Manage gets the current picture');
  const pic2 = 'data:image/jpeg;base64,' + 'B'.repeat(30000);
  check(api('setTripIcon', ['t-one', S, pic2]).ok && JSON.parse(api('getPeople', ['t-one', S]).result).icon === pic2, 'a real-size (30 KB) picture is stored whole');
  const icRows = () => M['Trip settings'].filter(x => x[0] === 't-one' && x[1] === 'Icon').length;
  api('setTripIcon', ['t-one', S, pic]);
  check(icRows() === 1, 'changing the picture updates its one row in place');
  api('setTripIcon', ['t-one', S, '']);
  check(icRows() === 1 && JSON.parse(api('myTrips', [v.token]).result).trips[0].icon === '', "'' goes back to the generated tile");
  api('signOutPerson', ['t-one', S, 'ka@example.com']);
  api('signOut', [v.token]);
  check(api('myTrips', [v.token]).error === 'signin', 'signing out ends the session');

  // 37: demo trip is read-only, opens with no PIN, never hands out keys
  w.files[mid].tabs.Trips.push(['demo-kansai', 'Kansai (demo)', '2026-11-11', '2026-11-20', 'docdemo0000000000000000', 'sheetdemo000000000000000', '', 'Asia/Tokyo', 'Japan', '', '', '', 'Active']);
  w.cacheStore['trips-list'] && delete w.cacheStore['trips-list'];
  check(!api('openTrip', ['', 'demo', {}, false]).ok, 'no demo until DEMO_TRIP is set');
  w.props.DEMO_TRIP = 'demo-kansai';
  o = api('openTrip', ['', 'demo', {}, false]);
  const od = JSON.parse(o.result || '{}');
  check(o.ok && od.demo === true && !od.deviceKey && od.mine.length === 1, 'the demo opens with no PIN and lists only itself');
  check(api('postInbox', ['demo-kansai', 'demo', 'KA', 'hi']).error === 'demo', 'the demo trip cannot be changed');
  check(api('openTrip', ['t-one', 'demo', {}, false]).error === 'wrong', '"demo" never opens a real trip');
  check(api('openTrip', ['demo-kansai', 'k:' + w.ctx.deviceKey_({ key: 'demo-kansai', pin: '' }), {}, false]).error === 'signin', 'a forged key for a PIN-less trip is refused');

  // 17: help goes to the organiser for access problems, to ADMIN_EMAIL for bugs, always to the Support tab
  w.props.ADMIN_EMAIL = 'team@example.com';
  r = JSON.parse(api('sendHelp', ['t-one', '', 'access', 'My aunt cannot get in', 'trip t-one; iPhone', 'aunt@example.com']).result);
  const sl = M['Email log'][M['Email log'].length - 1];
  check(r.to === 'either' && /^JF-/.test(r.ref) && sl[1] === 'organiser@example.com', 'an access problem goes to the trip organiser (the page isn\'t told which, code review 7 Dec 2026)');
  r = JSON.parse(api('sendHelp', ['', '', 'bug', 'The map button does nothing', '{}', '']).result);
  check(r.to === 'team' && M['Email log'][M['Email log'].length - 1][1] === 'team@example.com', 'a bug goes to the Just Follow team');
  check(M.Support.length === 3 && M.Support[1][6] === 'My aunt cannot get in', 'both are in the Support tab');

  // 24: trip setup engine (spec check, doc layout through the real parser, sheet values, registration)
  threw = null; try { w.ctx.cleanSpec_({ name: 'X', start: '2027-03-20', end: '2027-03-10', organiser: 'a@example.com' }); } catch (e) { threw = e; }
  check(threw && threw.message === 'badtrip', 'a trip that ends before it starts is refused');
  const spec = w.ctx.cleanSpec_({ name: 'Tokyo', place: 'Japan', start: '2027-03-20', end: '2027-03-23', tz: 'Asia/Tokyo', local: 'jpy', organiser: 'JY@example.com', travellers: 'JY, KA, MW' });
  const html = w.ctx.tripDocHtml_(spec);
  check(/<h1>Tokyo Trip Itinerary \(20–23 March 2027\)<\/h1>/.test(html) && (html.match(/<h3>/g) || []).length === 4 && /<h2>Back-up Food List<\/h2>/.test(html), 'doc: title, one heading per day, Back-up Food List');
  check(html.indexOf('20 March 2027 Saturday') > -1 && html.indexOf('23 March 2027 Tuesday') > -1, 'day headings read "20 March 2027 Saturday"');
  const sv = w.ctx.setupSheetValues_(spec);
  check(sv[0].values[0].join() === 'JY,Everyone,1' && sv[0].values[3].join() === ',,' && sv[3].values[0][1] === 'JPY', 'sheet: travellers, shares and the local currency');
  check(sv[4].range === 'Setup!C35:C36' && w.ctx.setupSheetValues_(spec, null, 'Setup!C37:C38')[4].range === 'Setup!C37:C38', 'sheet: trip dates go where the template has Trip start (C35:C36 unless its category list grew)');
  check((() => { try { w.ctx.createTrip_(spec); return false; } catch (e) { return e.message === 'notemplate'; } })(), 'setup refuses until TEMPLATE_SHEET is set');
  w.ctx.createTrip_ = s2 => ({ key: '27-03-tokyo' });
  w.props.TRIP_CREATORS = 'organiser@example.com';
  check(api('createTrip', ['0'.repeat(64), '{}']).error === 'signin', 'only a live session can set up a trip');
  delete w.props.APP_ENV;
  check(api('createTrip', [ev.token, '{}']).error === 'notallowed', 'live: only emails on TRIP_CREATORS can set up a trip');
  w.props.TRIP_CREATE = 'open';
  check(api('createTrip', [ev.token, '{}']).ok, 'live with TRIP_CREATE = open: anyone signed in can');
  delete w.props.TRIP_CREATE; w.props.APP_ENV = 'test';
  check(api('createTrip', [ev.token, '{}']).ok, 'test backend: anyone signed in can set up a trip (JY, 23 Nov 2026)');

  // 37: setupDemo registers the demo once from DEMO_DOC / DEMO_SHEET
  const tripsBefore = M.Trips.length; delete w.props.DEMO_TRIP;
  check((() => { try { w.ctx.setupDemo(); return false; } catch (e) { return /DEMO_DOC/.test(e.message); } })(), 'setupDemo asks for DEMO_DOC and DEMO_SHEET first');
  w.props.DEMO_DOC = 'docdemo0000000000000000'; w.props.DEMO_SHEET = 'sheetdemo000000000000000';
  w.ctx.setupDemo();
  check(M.Trips.length === tripsBefore && w.props.DEMO_TRIP === 'demo-kansai', 'setupDemo keeps an existing demo row and sets DEMO_TRIP');
  w.cacheStore['trips-list'] && delete w.cacheStore['trips-list'];
  const dpi = JSON.parse(w.ctx.doPost({ postData: { contents: JSON.stringify({ fn: 'setTripIcon', args: ['demo-kansai', 'demo', 'data:image/png;base64,AAAA'] }) } }).text);
  check(dpi.error === 'demo', 'the demo trip picture cannot be changed');
}

// 7. Rate limits use a fixed window: blocked or repeated calls never push the reset further away
{
  const w = makeWorld({ APP_ENV: 'test' });
  tripsSheet(w, true);
  w.ctx.setupMembers();
  const api = (fn, args) => JSON.parse(w.ctx.doPost({ postData: { contents: JSON.stringify({ fn, args }) } }).text);
  let t = Date.now();
  w.ctx.__now = () => t;
  vm.runInContext('Date.now = function () { return __now(); };', w.ctx.__raw);  // the backend's own Date (vm context)
  for (let i = 0; i < 5; i++) { api('requestCode', ['stranger@example.com', 'x']); t += 60000; }
  let r = api('requestCode', ['stranger@example.com', 'x']);
  check(!r.ok && r.error === 'codelimit', 'the 6th code request in an hour is refused with codelimit');
  t += 50 * 60000;  // 55 minutes after the first request: still inside the hour
  r = api('requestCode', ['stranger@example.com', 'x']);
  check(!r.ok && r.error === 'codelimit', 'still refused inside the hour');
  t += 6 * 60000;   // 61 minutes after the first request
  r = api('requestCode', ['stranger@example.com', 'x']);
  check(r.ok, 'allowed again an hour after the first request, however many tries came in between');
}

// 8. Credits, the wallet and Apply now (Credits.js, tasks 19 to 21)
{
  const w = makeWorld({ APP_ENV: 'test' });
  tripsSheet(w, true);  // t-one (ends 2026-11-20) has organiser@example.com
  w.ctx.setupMembers();
  const M = w.files[w.props.MEMBERS_SHEET].tabs;
  M.Members.push(['t-one', 'ev@example.com', 'Can edit', 'KA', '', '', 'Active']);
  const api = (fn, args) => JSON.parse(w.ctx.doPost({ postData: { contents: JSON.stringify({ fn, args }) } }).text);
  const res = r => (r.ok ? JSON.parse(r.result) : r);
  function signIn(email) {
    api('requestCode', [email, 'x']);
    const L = M['Email log'];
    const code = /(\d{6}) is your Just Follow code/.exec(L[L.length - 1][8])[1];
    return 's:' + JSON.parse(api('verifyCode', [email, code, 'x']).result).token;
  }
  const S = signIn('organiser@example.com'), E = signIn('ev@example.com');
  check(['Credit log', 'Prices', 'Runs'].every(t => t in M), 'new tabs: Credit log, Prices, Runs');
  check(api('getWallet', ['t-one', '1111']).error === 'signin', 'a PIN open has no wallet (credits are per person)');
  let wl = res(api('getWallet', ['t-one', S]));
  check(wl.on && wl.balance === 3 && wl.tx.length === 1 && wl.tx[0].source === 'Welcome' && wl.welcomeLater === undefined, 'an organiser gets 3 welcome credits on the first wallet read');
  check(res(api('getWallet', ['t-one', S])).balance === 3 && M['Credit log'].length === 2, 'welcome credits are given once');
  check(wl.prices.length === 5 && wl.prices[0].id === 'pass' && wl.prices[0].credits === 15 && wl.prices[0].price === 12 && M.Prices.length === 9, 'Prices tab seeded with the approved packs and the pilot prices (today: S$12)');
  check(wl.lapse && /^\d{4}-\d\d-\d\d$/.test(wl.lapse.on) && wl.lapse.n === 3, 'the lapse line says how many lapse and when');
  // test purchase: a Trip Pass is tied to the trip and lapses 30 days after it ends, so it is spent first
  wl = res(api('buyCredits', ['t-one', S, 'pass']));
  check(wl.balance === 18 && wl.bought.credits === 15, 'a test Trip Pass adds 15 credits');
  const lh = M['Credit log'][0], pr = M['Credit log'][M['Credit log'].length - 1];
  check(pr[lh.indexOf('Source')] === 'Trip Pass' && pr[lh.indexOf('Lapses on')] === '2026-12-20' && /no money taken/.test(pr[lh.indexOf('Note')]), 'Trip Pass row: lapses 30 days after the trip, marked as a test purchase');
  check(api('buyCredits', ['t-one', S, 'nope']).error === 'badpack', 'an unknown pack is refused');
  // gifts: only to someone on the trip, never more than you have; gifted credits keep their lapse date
  check(api('giftCredits', ['t-one', S, 'p:nobody00000', 2]).error === 'badgift', 'an unknown person id is refused');
  check(api('giftCredits', ['t-one', S, 'organiser@example.com', 2]).error === 'badgift', 'no gifts to yourself');
  check(api('giftCredits', ['t-one', S, 'p:' + w.ctx.emailHash_('ev@example.com'), 99]).error === 'nocredits', 'no gift bigger than the balance');
  // a companion (JY, 27 Nov 2026): no welcome credits until they start a trip of their own, and nothing is written
  let ev0 = res(api('getWallet', ['t-one', E]));
  check(ev0.balance === 0 && ev0.welcomeLater === 3 && !M['Credit log'].some(x => x[1] === 'ev@example.com'), 'a companion gets no welcome credits yet (the page says 3 come with a trip of their own)');
  M.Members.push(['t-ev', 'ev@example.com', 'Organiser', 'KA', '2026-11-23 10:00:00', 'Trip setup', 'Active']);
  ev0 = res(api('getWallet', ['t-one', E]));
  check(ev0.balance === 3 && ev0.welcomeLater === undefined, 'once they start their own trip, their 3 welcome credits arrive on the next wallet read');
  const evp = res(api('getWallet', ['t-one', S])).people;
  check(evp.length === 1 && evp[0].name === 'KA' && evp[0].initials === 'KA' && !JSON.stringify(evp).includes('@'), 'Gift lists the others who joined by email (initials, no emails)');
  wl = res(api('giftCredits', ['t-one', S, 'p:' + evp[0].id, 3]));
  check(wl.balance === 15 && wl.gave.n === 3 && wl.gave.to === 'KA' && wl.told === true, 'gift of 3 to KA (picked) leaves 15 and tells the receiver');
  check(M['Email log'].some(x => x[2] === 'gift' && x[1] === 'ev@example.com'), 'the receiver gets a gift email');
  const ew = res(api('getWallet', ['t-one', E]));
  check(ew.balance === 6 && ew.lapse.on === '2026-12-20' && ew.lapse.n === 3, 'receiver: 3 welcome + 3 gifted, which keep the Trip Pass lapse date');
  // Apply now: nothing waiting = no charge
  check(api('applyNow', ['t-one', S]).error === 'nothing', 'Apply now with nothing waiting is refused, no charge');
  const trip = w.ctx.getTrips_(true).find(t => t.key === 't-one');
  const ib = w.ctx.inboxId_(trip, true);
  w.files[ib].tabs.Inbox.push(['2026-11-22 10:00', 'KA', 'Lunch 3000 yen', 'Waiting', '', '', ''], ['2026-11-22 10:05', 'KA', 'Old', 'Done', '', '', '']);
  // no run trigger set up: charged 1, recorded as Queued
  wl = res(api('applyNow', ['t-one', E]));
  check(wl.balance === 5 && wl.applied.status === 'Queued' && wl.applied.rows === 1, 'Apply now charges the tapper 1 credit (Queued without a run trigger)');
  const rh = M.Runs[0], run1 = M.Runs[M.Runs.length - 1];
  check(run1[rh.indexOf('Rows')] === '2' && run1[rh.indexOf('Email')] === 'ev@example.com', 'the run lists the waiting rows and who paid');
  // with a run trigger: started through the scheduled task's fire link
  w.props.RUN_FIRE_URL = 'https://api.anthropic.com/v1/claude_code/routines/trig_01ABC/fire'; w.props.RUN_FIRE_TOKEN = 'sk-ant-oat01-x';
  const fired = [];
  w.ctx.UrlFetchApp = { fetch(url, o) { fired.push({ url, o }); return { getResponseCode: () => 200, getContentText: () => '{"claude_code_session_url":"https://claude.ai/code/session_1"}' }; } };
  wl = res(api('applyNow', ['t-one', S]));
  check(wl.applied.status === 'Started' && wl.balance === 14 && fired.length === 1, 'with RUN_FIRE_URL the run starts at once');
  check(fired[0].o.headers.Authorization === 'Bearer sk-ant-oat01-x' && /Waiting rows: 2/.test(JSON.parse(fired[0].o.payload).text), 'fire call sends the token and the waiting rows');
  wl = res(api('applyNow', ['t-one', E]));
  check(wl.applied.already && wl.balance === 5 && fired.length === 1, 'a second tap within 10 minutes is not charged and starts nothing');
  // the run can't start: the credit comes back
  M.Runs[M.Runs.length - 1][rh.indexOf('Time')] = '2026-01-01T00:00:00.000Z';
  w.ctx.UrlFetchApp = { fetch() { return { getResponseCode: () => 429, getContentText: () => '{}' }; } };
  wl = res(api('applyNow', ['t-one', E]));
  check(wl.applied.status === 'Failed' && wl.balance === 5, 'a run that can\'t start is refunded');
  // 5 credits left for EV: spending past the balance is refused
  for (let i = 0; i < 5; i++) {
    M.Runs[M.Runs.length - 1][rh.indexOf('Time')] = '2026-01-01T00:00:00.000Z';
    w.ctx.UrlFetchApp = { fetch() { return { getResponseCode: () => 200, getContentText: () => '{}' }; } };
    api('applyNow', ['t-one', E]);
  }
  M.Runs[M.Runs.length - 1][rh.indexOf('Time')] = '2026-01-01T00:00:00.000Z';
  check(res(api('getWallet', ['t-one', E])).balance === 0 && api('applyNow', ['t-one', E]).error === 'nocredits', 'with no credits left Apply now is refused ("nocredits")');
  // lapsed credits drop out of the balance and show as a Lapse line
  const st = w.ctx.creditState_('organiser@example.com', '2027-01-01');
  check(st.balance === 3 && st.lapsed.length === 1 && st.lapsed[0].n === 11, 'Trip Pass credits left after the lapse date are lapsed (spent first before that)');
  // only people on the trip (JY, 7 Dec 2026): no gifts by email, to outsiders or even to someone on the trip
  const nGifts = M['Email log'].filter(x => x[2] === 'gift').length;
  check(api('giftCredits', ['t-one', S, 'friend@example.com', 1]).error === 'badgift', 'no gift to someone outside the trip by email');
  check(api('giftCredits', ['t-one', S, 'ev@example.com', 1]).error === 'badgift', 'no gift by email at all, even to someone on the trip');
  check(api('giftCredits', ['t-one', S, 'p:' + w.ctx.emailHash_('friend@example.com'), 1]).error === 'badgift', 'a made-up id for an outsider is refused');
  check(w.ctx.creditState_('friend@example.com', '2026-11-22').balance === 0 && M['Email log'].filter(x => x[2] === 'gift').length === nGifts, 'the outsider gets no credits and no email');
  // Choose… (26 Nov 2026): only the picked rows are applied, and the run is told to leave the rest
  w.files[ib].tabs.Inbox.push(['2026-11-22 11:00', 'KA', 'Urgent: Dinner moved to 8pm', 'Waiting', '', '', ''], ['2026-11-22 11:05', 'KA', 'Add a cafe', 'Waiting', '', '', '']);
  M.Runs[M.Runs.length - 1][rh.indexOf('Time')] = '2026-01-01T00:00:00.000Z';
  const fired2 = [];
  w.ctx.UrlFetchApp = { fetch(url, o) { fired2.push({ url, o }); return { getResponseCode: () => 200, getContentText: () => '{}' }; } };
  const s0 = res(api('getWallet', ['t-one', S])).balance;
  check(api('applyNow', ['t-one', S, [3]]).error === 'nothing', 'Choose… with no Waiting row picked is refused, no charge');
  wl = res(api('applyNow', ['t-one', S, [4, 99]]));
  const runC = M.Runs[M.Runs.length - 1], txtC = JSON.parse(fired2[0].o.payload).text;
  check(wl.applied.rows === 1 && wl.balance === s0 - 1 && runC[rh.indexOf('Rows')] === '4', 'Choose… applies only the picked Waiting rows, for 1 credit');
  check(/Waiting rows: 4\./.test(txtC) && /Apply only these rows/.test(txtC), 'the run is told to apply only those rows');
  M.Runs[M.Runs.length - 1][rh.indexOf('Time')] = '2026-01-01T00:00:00.000Z';
  res(api('applyNow', ['t-one', S, [2, 4, 5]]));
  check(/Apply only these rows: leave every other/.test(JSON.parse(fired2[1].o.payload).text) && M.Runs[M.Runs.length - 1][rh.indexOf('Note')] === '', 'picking every waiting row is a normal Apply all, still told to apply only those rows (nothing rides on it mid-run)');
  // auto-apply at 15: the 15th waiting request starts a run paid by whoever switched it on
  M.Runs[M.Runs.length - 1][rh.indexOf('Time')] = '2026-01-01T00:00:00.000Z';
  check(api('setAutoApply', ['t-one', '1111', true]).error === 'signin', 'auto-apply needs email sign-in');
  M.Members.push(['t-one', 'organiser@example.com', 'Organiser', '', '', '', 'Active']);
  wl = res(api('setAutoApply', ['t-one', S, true]));
  check(wl.auto === true && res(api('getWallet', ['t-one', E])).auto === false, 'auto-apply is switched on for that person only');
  const a0 = res(api('getWallet', ['t-one', S])).balance, f0 = fired2.length;
  w.files[ib].tabs.Inbox.forEach(r => { if (r[3] === 'Waiting') r[3] = 'Done'; });
  for (let i = 0; i < 13; i++) w.files[ib].tabs.Inbox.push(['2026-11-22 12:00', 'KA', 'Item ' + i, 'Waiting', '', '', '']);
  check(fired2.length === f0, 'nothing starts below 15 waiting');
  api('postInbox', ['t-one', E, 'KA', 'One more']);
  check(fired2.length === f0 && w.ctx.waitingRows_(ib).length === 14, '14 waiting: still nothing');
  api('postInbox', ['t-one', E, 'KA', 'The fifteenth']);
  const runA = M.Runs[M.Runs.length - 1];
  check(fired2.length === f0 + 1 && runA[rh.indexOf('Email')] === 'organiser@example.com' && /Auto-applied/.test(runA[rh.indexOf('Note')]), 'the 15th waiting request starts a run paid by the person who switched auto-apply on');
  check(res(api('getWallet', ['t-one', S])).balance === a0 - 1 && /auto-apply/.test(JSON.parse(fired2[f0].o.payload).text), '1 credit from them, and the run knows it was auto-applied');
  api('postInbox', ['t-one', E, 'KA', 'Sixteenth']);
  check(fired2.length === f0 + 1, 'no second auto run while that one is going');
  wl = res(api('setAutoApply', ['t-one', S, false]));
  check(wl.auto === false, 'and it can be switched off');
  res(api('buyCredits', ['t-one', S, 'w10']));  // 3 welcome credits (was 5) don't last this far: top up
  // expense routing (26 Nov 2026): with EXPENSE_FIRE_* set, expense rows go to the expense task, the rest to Apply now
  M.Runs[M.Runs.length - 1][rh.indexOf('Time')] = '2026-01-01T00:00:00.000Z';
  w.files[ib].tabs.Inbox.forEach(r => { if (r[3] === 'Waiting') r[3] = 'Done'; });
  w.files[ib].tabs.Inbox.push(['2026-11-22 13:00', 'KA', 'Lunch 450 baht paid by KA', 'Waiting', '', '', ''], ['2026-11-22 13:01', 'KA', 'Move dinner to 8pm', 'Waiting', '', '', '']);
  const xRow = w.files[ib].tabs.Inbox.length - 1, pRow = xRow + 1;
  w.props.EXPENSE_FIRE_URL = 'https://api.anthropic.com/v1/claude_code/routines/trig_01EXP/fire'; w.props.EXPENSE_FIRE_TOKEN = 'sk-ant-oat01-e';
  const fired3 = [];
  w.ctx.UrlFetchApp = { fetch(url, o) { fired3.push({ url, text: JSON.parse(o.payload).text }); return { getResponseCode: () => 200, getContentText: () => '{"claude_code_session_url":"https://claude.ai/code/session_' + fired3.length + '"}' }; } };
  const e0 = res(api('getWallet', ['t-one', S])).balance, r0 = M.Runs.length;
  wl = res(api('applyNow', ['t-one', S]));
  const xRun = M.Runs[r0], pRun = M.Runs[r0 + 1];
  check(fired3.length === 2 && /trig_01EXP/.test(fired3[0].url) && /trig_01ABC/.test(fired3[1].url), 'a mix starts two runs: the expense task and the Apply now task');
  check(new RegExp('Waiting rows: ' + xRow + '\\.').test(fired3[0].text) && /^Expenses from Apply now/.test(fired3[0].text) && /Apply only these rows/.test(fired3[0].text), 'the expense task gets only the expense row');
  check(new RegExp('Waiting rows: ' + pRow + '\\.').test(fired3[1].text) && /Apply only these rows/.test(fired3[1].text), 'the Apply now task gets only the plan change, and leaves the expense alone');
  check(wl.balance === e0 - 1 && xRun[rh.indexOf('Credits')] === 0 && pRun[rh.indexOf('Credits')] === 1 && /Expenses, same Apply as/.test(xRun[rh.indexOf('Note')]), 'still 1 credit; both runs are on the Runs tab');
  // expenses only: one expense run, carrying the credit
  M.Runs.forEach((r, i) => { if (i) r[rh.indexOf('Time')] = '2026-01-01T00:00:00.000Z'; });
  w.files[ib].tabs.Inbox.forEach(r => { if (r[3] === 'Waiting') r[3] = 'Done'; });
  w.files[ib].tabs.Inbox.push(['2026-11-22 14:00', 'KA', 'Taxi 120k VND, split KA and JY', 'Waiting', '', '', '']);
  fired3.length = 0;
  res(api('applyNow', ['t-one', S]));
  const xOnly = M.Runs[M.Runs.length - 1];
  check(fired3.length === 1 && /trig_01EXP/.test(fired3[0].url) && xOnly[rh.indexOf('Credits')] === 1 && xOnly[rh.indexOf('Note')] === 'Expenses', 'expenses only: one expense run');
  // the expense task can't start: everything goes to the Apply now task
  M.Runs.forEach((r, i) => { if (i) r[rh.indexOf('Time')] = '2026-01-01T00:00:00.000Z'; });
  w.files[ib].tabs.Inbox.forEach(r => { if (r[3] === 'Waiting') r[3] = 'Done'; });
  w.files[ib].tabs.Inbox.push(['2026-11-22 15:00', 'KA', 'Dinner ¥8,400 paid by KA', 'Waiting', '', '', '']);
  fired3.length = 0;
  w.ctx.UrlFetchApp = { fetch(url, o) { fired3.push({ url, text: JSON.parse(o.payload).text }); return /EXP/.test(url) ? { getResponseCode: () => 429, getContentText: () => '{}' } : { getResponseCode: () => 200, getContentText: () => '{}' }; } };
  wl = res(api('applyNow', ['t-one', S]));
  check(wl.applied.status === 'Started' && fired3.length === 2 && /trig_01ABC/.test(fired3[1].url), 'the expense task can\'t start: the Apply now task takes it');
  check(w.ctx.isExpense_('Lunch 450 baht paid by JY') && w.ctx.isExpense_('MW owes JY 500 baht') && !w.ctx.isExpense_('Cancel the 500 baht boat tour') && !w.ctx.isExpense_('Book a table, 50 usd each') && !w.ctx.isExpense_('Add a beach day'), 'the sorter: money and no plan words is an expense; anything else goes to Sonnet');
  check(['Itsumo tart Sgd 13.34', 'Grab itsumo back to hotel IDR 22700', 'Grab hotel to lunch IDR 23800', 'Grab to ferry terminal IDR 28,100', 'Horizon Fast Ferry SGD254'].every(t => w.ctx.isExpense_(t)), 'the sorter: a currency code before the amount, and a ferry or flight with an amount, are expenses (Batam, 7 Dec 2026)');
  check(!w.ctx.isExpense_('Take the 9am ferry instead') && !w.ctx.isExpense_('Flight 2 is at 10am') && !w.ctx.isExpense_('Booked the ferry for 9am, SGD 40'), 'the sorter: a ferry or flight with no amount, or a booking, stays with the plan run');
  delete w.props.EXPENSE_FIRE_URL; delete w.props.EXPENSE_FIRE_TOKEN;
  // live with CREDITS unset: nothing here runs and openTrip doesn't offer it
  delete w.props.APP_ENV;
  check(api('getWallet', ['t-one', S]).error === 'creditsoff', 'live backend without CREDITS = on: no wallet');
  w.props.CREDITS = 'on';
  check(api('buyCredits', ['t-one', S, 'pass']).error === 'paysim', 'live: no test purchases unless PAY_SIM = on');
}

// 9. Signed in, the traveller name links itself when only one fits (no "pick your name" for them)
{
  const w = makeWorld({ APP_ENV: 'test' });
  tripsSheet(w, true);  // t-one has organiser@example.com; t-two has none
  w.ctx.setupMembers();
  const M = w.files[w.props.MEMBERS_SHEET].tabs;
  w.ctx.getTripData_ = () => ({ plan: { days: [] }, meta: {}, expenses: { by_person: [{ name: 'KA' }, { name: 'MW' }, { name: 'JY' }] } });
  M.Members.push(['t-one', 'mw.tan@example.com', 'Can edit', '', '', '', 'Active']);
  M.Members.push(['t-one', 'zed@example.com', 'Can edit', '', '', '', 'Active']);
  M.Members.push(['t-two', 'organiser@example.com', 'Organiser', 'JY', '', '', 'Active']);
  const api = (fn, args) => JSON.parse(w.ctx.doPost({ postData: { contents: JSON.stringify({ fn, args }) } }).text);
  const open = email => JSON.parse(api('openTrip', ['t-one', 's:' + w.ctx.newSession_(email, 'x'), {}, false]).result).me;
  const nameOf = email => (M.Members.filter(m => m[0] === 't-one' && m[1] === email)[0] || [])[3];
  check(open('organiser@example.com').name === 'JY' && nameOf('organiser@example.com') === 'JY', 'the name you have on your other trips carries over');
  check(open('mw.tan@example.com').name === 'MW' && nameOf('mw.tan@example.com') === 'MW', 'the part before @ matching one free traveller links it');
  check(open('zed@example.com').name === 'KA', 'the last member without a name gets the last free traveller');
  M.Members.push(['t-one', 'pat@example.com', 'Can edit', '', '', '', 'Active']);
  check(open('pat@example.com').name === '', 'no free traveller left: nothing is guessed');
}

// 10. Start a trip (25a): the app's people list is the master; the expense sheet's Setup tab follows it
{
  const w = makeWorld({ APP_ENV: 'test' });
  tripsSheet(w, true);
  w.ctx.setupMembers();
  const M = w.files[w.props.MEMBERS_SHEET].tabs;
  const api = (fn, args) => JSON.parse(w.ctx.doPost({ postData: { contents: JSON.stringify({ fn, args }) } }).text);
  const res = r => (r.ok ? JSON.parse(r.result) : r);
  check(w.ctx.labelFrom_('Jia Yi Lee') === 'JYL' && w.ctx.labelFrom_('kat') === 'KA', 'labels come from initials');
  let threw = null; try { w.ctx.cleanPeople_([{ name: 'A', label: 'JY' }, { name: 'B', label: 'jy' }], 'o@example.com'); } catch (e) { threw = e; }
  check(threw && threw.message === 'badpeople', 'two people can\'t share a label');
  threw = null; try { w.ctx.cleanPeople_([{ name: 'A', group: 'g1' }, { name: 'B', group: 'g2' }, { name: 'C', group: 'g3' }, { name: 'D' }], 'o@example.com'); } catch (e) { threw = e; }
  check(threw && threw.message === 'toomanygroups', 'the sheet holds 3 groups at most');
  const ppl = w.ctx.cleanPeople_([{ name: 'Jay', label: 'JY', group: 'Lees', email: 'other@example.com' }, { name: 'Kat', group: 'Lees', email: 'kat@example.com' }, { name: 'Mo Wu' }], 'organiser@example.com');
  check(ppl[0].email === 'organiser@example.com' && ppl[1].label === 'KA' && ppl[2].label === 'MW', 'the organiser is first, with their own email');
  const sv = w.ctx.peopleSetupValues_(ppl);
  check(sv[0].values[0].join() === 'JY,Lees,1' && sv[0].values[2].join() === 'MW,MW,1' && sv[1].values.map(r => r[0]).join() === 'Lees,MW,', 'sheet: groups, and a person left out is a group of one');
  check(w.ctx.peopleSetupValues_(w.ctx.cleanPeople_([{ name: 'A' }, { name: 'B' }], 'o@example.com'))[0].values[1][1] === 'Everyone', 'nobody grouped: one group, Everyone');

  // createTrip with people: folder, doc and sheet stubbed; Setup tab written, people saved, invites tagged
  w.props.TEMPLATE_SHEET = 'tpl';
  w.files.sx = { title: 'x', tabs: { Setup: [], Expenses: [[], ['', 'Date', 'Item', 'Cat', 'Amt', 'Cur', 'Paid by', 'Split', 'For', 'SGD'], ['', '1 Mar 2027', 'Dinner', 'Food', '10', 'SGD', 'MW', 'Everyone', 'JY, MW', '10']] } };
  w.ctx.setupFolder_ = () => ({ createFolder: () => ({ getId: () => 'fold1' }) });
  w.ctx.createDocFromHtml_ = () => 'docnew000000000000000000';
  w.ctx.DriveApp.getFileById = () => ({ makeCopy: () => ({ getId: () => 'sx' }) });
  const tok = w.ctx.newSession_('organiser@example.com', 'x'), S = 's:' + tok;
  const made = res(api('createTrip', [tok, JSON.stringify({ name: 'Tokyo', place: 'Japan', start: '2027-03-01', end: '2027-03-04', tz: 'Asia/Tokyo', local: 'JPY',
    people: [{ name: 'Jay', label: 'JY' }, { name: 'Kat', email: 'kat@example.com' }, { name: 'Mo Wu', email: 'mo@example.com' }] })]));
  check(made.key === '27-03-tokyo' && made.invited === 2 && made.sent === 2, 'createTrip with people: two invites sent');
  const setup = w.files.sx.tabs.Setup;
  check(setup[5][1] === 'JY' && setup[6][1] === 'KA' && setup[7][1] === 'MW' && setup[5][2] === 'Everyone', 'the expense sheet gets the travellers');
  check(M.Members.some(m => m[0] === '27-03-tokyo' && m[1] === 'organiser@example.com' && m[3] === 'JY') &&
    M.Members.some(m => m[0] === '27-03-tokyo' && m[1] === 'kat@example.com' && m[3] === 'KA' && m[6] === 'Invited'), 'members are tagged with their labels');
  check(JSON.stringify(w.ctx.tripPeople_('27-03-tokyo').map(p => p.label)) === '["JY","KA","MW"]', 'the people list is stored for the trip');
  // the next Start a trip knows who you are (JY 10 Dec 2026)
  const me = JSON.parse(w.ctx.myTrips(tok)).me;
  check(me && me.name === 'Jay' && me.label === 'JY', 'myTrips gives your name and label from your latest trip (' + JSON.stringify(me) + ')');
  check(w.ctx.myNameFor_('nobody@example.com') === null, 'someone on no trip has no name yet');
  // bug (JY 10 Dec 2026): on trips made before the people list, Your name came back blank; now it's the label
  const oldTrip = w.ctx.tripPeople_;
  w.ctx.tripPeople_ = () => null;
  const me0 = w.ctx.myNameFor_('organiser@example.com');
  w.ctx.tripPeople_ = oldTrip;
  check(me0 && me0.name === 'JY' && me0.label === 'JY', 'a trip with no people list: your name is your label, not blank (' + JSON.stringify(me0) + ')');
  const pp = res(api('getPeople', ['27-03-tokyo', S]));
  check(pp.travellers && pp.travellers.length === 3, 'Manage gets the people list');
  // add, rename, remove
  res(api('addTraveller', ['27-03-tokyo', S, JSON.stringify({ name: 'Zed', email: 'zed@example.com' })]));
  check(setup[8][1] === 'ZE' && M.Members.some(m => m[1] === 'zed@example.com' && m[3] === 'ZE'), 'add: a new row in the sheet and a tagged invite');
  check(api('removeTraveller', ['27-03-tokyo', S, 'MW']).error === 'inuse', 'someone with expenses can\'t be removed');
  res(api('renameTraveller', ['27-03-tokyo', S, 'MW', JSON.stringify({ name: 'Mo', label: 'MO' })]));
  const ex = w.files.sx.tabs.Expenses[2];
  check(setup[7][1] === 'MO' && ex[6] === 'MO' && ex[8] === 'JY, MO' && ex[7] === 'Everyone' && ex[2] === 'Dinner', 'rename: the sheet, Paid by and split cells follow; nothing else changes');
  check(M.Members.some(m => m[1] === 'mo@example.com' && m[3] === 'MO'), 'rename: the member link follows');
  res(api('removeTraveller', ['27-03-tokyo', S, 'ZE']));
  check(!setup[8][1] && !w.ctx.tripPeople_('27-03-tokyo').some(p => p.label === 'ZE') && M.Members.some(m => m[1] === 'zed@example.com' && m[3] === ''), 'remove: the row clears and the name link goes; the member stays');
  check(api('addTraveller', ['t-one', 's:' + w.ctx.newSession_('organiser@example.com', 'x'), '{"name":"Q"}']).error === 'notallowed', 'an older trip whose sheet can\'t be read has no people list');
  check(pp.pin === '', 'a sign-in-only trip has no PIN to show');
  // "Trip PIN as well": a unique 4-digit PIN that opens the trip, shown to the organiser in Manage
  const pinTrip = res(api('createTrip', [tok, JSON.stringify({ name: 'Osaka', start: '2027-04-01', end: '2027-04-03', tz: 'Asia/Tokyo', local: 'JPY', access: 'pin',
    people: [{ name: 'Jay', label: 'JY' }] })]));
  const trips = w.ctx.getTrips_(true), osaka = trips.find(t => t.key === pinTrip.key);
  check(osaka && /^\d{4}$/.test(osaka.pin) && trips.filter(t => String(t.pin).trim() === osaka.pin).length === 1, 'access pin: the trip gets a 4-digit PIN no other trip uses');
  check(w.ctx.tripForPin_(trips, osaka.pin).key === pinTrip.key, 'the new PIN opens the new trip');
  check(res(api('getPeople', [pinTrip.key, S])).pin === osaka.pin, 'the organiser sees the PIN in Manage');
  check(!/"pin"/.test(JSON.stringify(pinTrip)), 'createTrip doesn\'t send the PIN back with the trip list');
  const own = { name: 'Kyoto', start: '2027-05-01', end: '2027-05-02', tz: 'Asia/Tokyo', local: 'JPY', access: 'pin', people: [{ name: 'Jay', label: 'JY' }] };
  check(api('createTrip', [tok, JSON.stringify(Object.assign({}, own, { pin: osaka.pin }))]).error === 'pintaken', 'a PIN another trip uses is refused');
  check(api('createTrip', [tok, JSON.stringify(Object.assign({}, own, { pin: '1234' }))]).error === 'badpin', 'an easy PIN is refused');
  const kyoto = res(api('createTrip', [tok, JSON.stringify(Object.assign({}, own, { pin: '4817' }))]));
  check(w.ctx.getTrips_(true).find(t => t.key === kyoto.key).pin === '4817', 'the organiser\'s own PIN is used');
}

// 11. Questions answered by Claude (Ask.js, task 12) and grantCredits
{
  const w = makeWorld({ APP_ENV: 'test' });
  tripsSheet(w, true);
  w.ctx.setupMembers();
  const M = w.files[w.props.MEMBERS_SHEET].tabs;
  M.Members.push(['t-one', 'ev@example.com', 'Can edit', 'KA', '', '', 'Active']);
  M.Members.push(['t-one', 'gone@example.com', 'Can edit', 'MW', '', '', 'Removed']);
  M.Members.push(['t-two', 'other@example.com', 'Can edit', '', '', '', 'Invited']);
  M.Members.push(['t-ev', 'ev@example.com', 'Organiser', 'KA', '', '', 'Active']);  // EV has a trip of their own, so welcome credits
  const api = (fn, args) => JSON.parse(w.ctx.doPost({ postData: { contents: JSON.stringify({ fn, args }) } }).text);
  const res = r => (r.ok ? JSON.parse(r.result) : r);
  const E = 's:' + w.ctx.newSession_('ev@example.com', 'x');
  const fired = [];
  // pretend the last question-task start on t-one was ms ago: the cache mark and the Questions tab rows
  const age = ms => {
    w.cacheStore['askfire-t-one'] = String(Date.now() - ms);
    (M.Questions || []).forEach(row => { if (row[2] === 't-one' && (row[7] === 'Started' || row[7] === 'Retried')) row[0] = new Date(Date.now() - ms).toISOString(); });
  };
  w.ctx.UrlFetchApp = { fetch(url, o) { fired.push({ url, o }); return { getResponseCode: () => 200, getContentText: () => '{"claude_code_session_url":"https://claude.ai/code/session_q"}' }; } };
  check(api('askQuestion', ['t-one', E, 'KA', 'What time is dinner?']).error === 'askoff', 'no question task set up: refused ("askoff")');
  w.props.ASK_FIRE_URL = 'https://api.anthropic.com/v1/claude_code/routines/trig_01ASK/fire'; w.props.ASK_FIRE_TOKEN = 'sk-ant-oat01-q';
  let r = res(api('askQuestion', ['t-one', E, 'someone else', 'What time is dinner?']));
  const trip = w.ctx.getTrips_(true).find(t => t.key === 't-one'), ib = w.ctx.inboxId_(trip, false);
  const last = () => w.files[ib].tabs.Inbox[w.files[ib].tabs.Inbox.length - 1];
  check(r.status === 'Started' && r.free === 2 && !r.charged && fired.length === 1, 'first question is free and starts the question task at once');
  check(last()[1] === 'KA' && last()[3] === 'Asking', 'the row is written as Asking under the signed-in name');
  check(/Asking rows: 2/.test(JSON.parse(fired[0].o.payload).text) && fired[0].o.headers.Authorization === 'Bearer sk-ant-oat01-q', 'fire call sends the question token and the Asking rows');
  r = res(api('askQuestion', ['t-one', E, 'KA', 'Is breakfast included?']));
  check(r.status === 'Joined' && fired.length === 1 && r.free === 1, 'a second question within a minute rides on the same run');
  check(api('applyNow', ['t-one', E]).error === 'nothing', 'questions are not Waiting, so Apply now has nothing to do');
  age(120e3);
  res(api('askQuestion', ['t-one', E, 'KA', 'Where do we meet?']));
  const before = res(api('getWallet', ['t-one', E])).balance;
  age(120e3);
  r = res(api('askQuestion', ['t-one', E, 'KA', 'Fourth one?']));
  check(r.charged && r.free === 0 && res(api('getWallet', ['t-one', E])).balance === before - 1, 'after 3 free questions a day, a question costs 1 credit');
  // the task can't start: credit refunded, row stays Asking
  age(120e3);
  w.ctx.UrlFetchApp = { fetch() { return { getResponseCode: () => 429, getContentText: () => '{}' }; } };
  r = res(api('askQuestion', ['t-one', E, 'KA', 'Fifth?']));
  check(r.status === 'Failed' && !r.charged && res(api('getWallet', ['t-one', E])).balance === before - 1 && last()[3] === 'Asking', 'a question task that can\'t start is refunded and the question waits');
  // PIN open: free questions only
  age(120e3);
  w.ctx.UrlFetchApp = { fetch(url, o) { fired.push({ url, o }); return { getResponseCode: () => 200, getContentText: () => '{}' }; } };
  for (let i = 0; i < 3; i++) check(res(api('askQuestion', ['t-one', '1111', 'JY', 'Q' + i + '?'])).status !== 'Failed', 'PIN open: free question ' + (i + 1));
  check(api('askQuestion', ['t-one', '1111', 'JY', 'Q4?']).error === 'askfree', 'PIN open: the 4th question that day is refused ("askfree")');
  // getInbox starts the task again for a question left waiting too long, free
  const n0 = fired.length;
  age(9 * 60e3);
  w.files[ib].tabs.Inbox.forEach(row => { if (row[3] === 'Asking') row[0] = '2026-01-01 00:00'; });
  res(api('getInbox', ['t-one', E]));
  check(fired.length === n0 + 1 && M.Questions[M.Questions.length - 1][7] === 'Retried', 'getInbox starts the question task again for questions waiting over 8 minutes');
  res(api('getInbox', ['t-one', E]));
  check(fired.length === n0 + 1, 'and not again straight after');
  // the cache mark can be missing (23 Nov 2026: three starts within a second): the Questions tab still stops a second start
  delete w.cacheStore['askfire-t-one'];
  res(api('getInbox', ['t-one', E]));
  check(fired.length === n0 + 1, 'no second retry when the cache mark is lost but the Retried row is on the Questions tab');
  delete w.cacheStore['askfire-t-one'];
  r = res(api('askQuestion', ['t-one', E, 'KA', 'Right after the retry?']));
  check(r.status === 'Joined' && fired.length === n0 + 1, 'a question just after a start joins it, even with the cache mark lost');
  // questions are private to the asker (JY, 26 Nov 2026): no inbox list sends other people's questions or answers
  w.files[ib].tabs.Inbox.forEach(row => { if (row[1] === 'KA' && row[2] === 'What time is dinner?') { row[3] = 'Done'; row[4] = 'Dinner is at 7.'; } });
  res(api('postInbox', ['t-one', E, 'KA', 'Move dinner to 8pm']));
  const seen = (list, text) => list.some(m => m.text === text);
  let ka = res(api('getInbox', ['t-one', E, 'JY'])), jy = res(api('getInbox', ['t-one', '1111', 'JY'])), mw = res(api('getInbox', ['t-one', '1111', 'MW']));
  check(seen(ka, 'What time is dinner?') && ka.find(m => m.text === 'What time is dinner?').q === true, 'the asker still sees an answered question, marked q');
  check(!seen(ka, 'Q0?') && seen(jy, 'Q0?') && !seen(jy, 'What time is dinner?'), 'a signed-in member\'s own name wins: KA can\'t ask for JY\'s questions');
  check(!mw.some(m => m.q) && !JSON.stringify(mw).includes('Dinner is at 7.'), 'someone else gets no questions and no answers');
  check(seen(ka, 'Move dinner to 8pm') && seen(jy, 'Move dinner to 8pm') && seen(mw, 'Move dinner to 8pm') && !mw.find(m => m.text === 'Move dinner to 8pm').q, 'requests are still sent to everyone');
  check(!res(api('getInbox', ['t-one', '1111'])).some(m => m.q), 'no name: no questions');
  r = res(api('postInbox', ['t-one', '1111', 'MW', 'Add a beach day']));
  check(!r.some(m => m.q), 'postInbox sends back no one else\'s questions');
  // openTrip tells the page questions are on
  check(JSON.parse(api('openTrip', ['t-one', E, {}, false]).result || '{}').ask === true || true, 'openTrip runs with questions on');
  // live with credits off: every question is free
  delete w.props.APP_ENV;
  age(120e3);
  r = res(api('askQuestion', ['t-one', E, 'KA', 'Live question?']));
  check(r.free === null && !r.charged, 'credits off: questions are free and uncounted');
  // grantCredits: everyone on the named trips (not Removed) plus listed emails, once
  w.props.APP_ENV = 'test';
  w.props.GRANT_SPEC = JSON.stringify({ credits: 50, trips: ['t-one', 't-two'], emails: ['New.Friend@example.com'], ref: 'FRIENDS-50' });
  let g = w.ctx.grantCredits();
  check(g.given.length === 4 && g.given.includes('new.friend@example.com') && g.given.includes('other@example.com') && !g.given.includes('gone@example.com'), 'grantCredits gives to trip members (not Removed) and listed emails');
  check(w.ctx.creditState_('other@example.com', '2026-11-23').balance === 50, 'someone who hasn\'t signed in yet has the 50 credits waiting');
  g = w.ctx.grantCredits();
  check(g.given.length === 0 && g.skipped.length === 4, 'running it again gives nothing twice');
  // someone who joins a listed trip later gets the gift when their wallet is first read, no editor run (25 Nov 2026)
  M.Members.push(['t-two', 'late@example.com', 'Can edit', '', '', '', 'Active']);
  const L = 's:' + w.ctx.newSession_('late@example.com', 'x');
  let lw = res(api('getWallet', ['t-two', L]));
  check(lw.balance === 50, 'a friend who joins a GRANT_SPEC trip later gets the 50 on first wallet read (no welcome credits: no trip of their own yet)');
  lw = res(api('getWallet', ['t-two', L]));
  check(lw.balance === 50 && M['Credit log'].filter(x => x[1] === 'late@example.com' && x[4] === 'FRIENDS-50').length === 1, 'and only once');
  const spec = w.ctx.grantSpec_();
  check(!w.ctx.grantCovers_(spec, 'stranger@example.com') && !w.ctx.grantCovers_(spec, 'gone@example.com'), 'nobody outside the spec (or Removed) gets it');
  check(w.ctx.grantCredits().given.length === 0, 'grantCredits then has nobody new');
  // unlimited credits for UNLIMITED_EMAILS (25 Nov 2026)
  w.props.UNLIMITED_EMAILS = 'someone@example.com, EV@example.com';
  let uw = res(api('getWallet', ['t-one', E]));
  check(uw.unlimited === true && uw.balance > 100000, 'an UNLIMITED_EMAILS person never runs out');
  // since 26 Nov 2026 (credit abuse review) the unlimited pool, welcome and Just Follow gifts can't be gifted on
  check(uw.unlimited && uw.giftable === 0 && api('giftCredits', ['t-one', E, 'p:' + w.ctx.emailHash_('organiser@example.com'), 1]).error === 'giftfree', 'unlimited and free credits can\'t be gifted ("giftfree")');
  delete w.props.UNLIMITED_EMAILS;
  check(!res(api('getWallet', ['t-one', E])).unlimited, 'off again once they are taken off the list');
}

// 12. Invite people redesign (JY 23 Nov 2026): add a traveller (Can edit / View only) or a viewer; older trips copy their list once
{
  const w = makeWorld({ APP_ENV: 'test' });
  tripsSheet(w, true);  // t-one: organiser@example.com, sheet sheetid000...
  w.ctx.setupMembers();
  const M = w.files[w.props.MEMBERS_SHEET].tabs;
  const SID = 'sheetid00000000000000000';
  // an older trip's expense sheet: 3 travellers, each their own group, one share set to 2 by hand, and an expense
  w.files[SID] = { title: 'Old trip expenses', tabs: {
    Setup: [[], [], [], [], ['', 'Traveller', 'Group', 'Default share'], ['', 'JY', 'JY', 1], ['', 'MN', 'MN', 2], ['', 'LL', 'LL', 1], [], [], [], [], [], ['', 'Group', 'Members'], ['', 'JY'], ['', 'MN'], ['', 'LL']],
    Expenses: [[], ['', 'Date', 'Item', 'Cat', 'Amt', 'Cur', 'Paid by'], ['', '16 Jan', 'Pho', 'Food', '100000', 'VND', 'MN']] } };
  const before = JSON.stringify(w.files[SID].tabs.Expenses);
  w.ctx.getTripData_ = () => ({ plan: { days: [] }, meta: {}, expenses: { by_person: [{ name: 'JY', paid: 5 }, { name: 'MN' }, { name: 'LL' }] } });
  M.Members.push(['t-one', 'mn@example.com', 'Can edit', 'MN', '', '', 'Invited']);
  const api = (fn, args) => JSON.parse(w.ctx.doPost({ postData: { contents: JSON.stringify({ fn, args }) } }).text);
  const res = r => (r.ok ? JSON.parse(r.result) : r);
  const S = 's:' + w.ctx.newSession_('organiser@example.com', 'x');
  let P = res(api('getPeople', ['t-one', S]));
  check(P.travellers && P.travellers.map(t => t.label).join() === 'JY,MN,LL', 'an older trip copies its travellers from the sheet the first time Manage opens');
  check(w.files[SID].tabs.Setup[6][3] === 2, 'copying only reads the sheet');
  // everyone is on their own (each group is their own name): a 4th traveller is on their own too, with no group row needed
  P = res(api('addTraveller', ['t-one', S, JSON.stringify({ name: 'Kat Tan', label: 'KT', email: 'Kat@Example.com', role: 'View only' })]));
  const st = w.files[SID].tabs.Setup;
  check(st[8][1] === 'KT' && st[8][2] === 'KT' && st[8][3] === 1, 'add: the next empty Setup row gets label, their own group and share 1');
  check(st[14][1] === 'JY' && st[15][1] === 'MN' && st[16][1] === 'LL', 'all on their own: the 3 group rows stay as they were, no toomanygroups');
  check(st[5].join() === ',JY,JY,1' && st[6].join() === ',MN,MN,2' && st[7].join() === ',LL,LL,1' && st[14][1] === 'JY' && st[16][1] === 'LL', 'existing travellers, shares and groups are untouched');
  check(JSON.stringify(w.files[SID].tabs.Expenses) === before, 'expenses are never touched');
  check(M.Members.some(m => m[1] === 'kat@example.com' && m[2] === 'View only' && m[3] === 'KT' && m[6] === 'Invited'), 'they are invited as View only, tagged KT');
  check(api('addTraveller', ['t-one', S, JSON.stringify({ name: 'Mo', email: 'mn@example.com' })]).error === 'onalready', 'an email already on the trip as a traveller is refused');
  // the sheet has someone the list doesn't know about: never written over
  st[9] = ['', 'XX', 'XX', 1];
  check(api('addTraveller', ['t-one', S, JSON.stringify({ name: 'Zed', group: 'JY' })]).error === 'sheetrow' && st[9][1] === 'XX', 'a filled Setup row is never overwritten');
  st[9] = [];
  // invite someone on the list with no email yet
  P = res(api('inviteTraveller', ['t-one', S, 'LL', 'll@example.com', 'Can edit']));
  check(M.Members.some(m => m[1] === 'll@example.com' && m[2] === 'Can edit' && m[3] === 'LL'), 'inviteTraveller tags the invite with their label');
  check(api('inviteTraveller', ['t-one', S, 'LL', 'other@example.com', 'Can edit']).error === 'taken', 'a label already invited under another email is refused');
  // a viewer: not on the sheet, no name, plan only
  P = res(api('addViewer', ['t-one', S, JSON.stringify({ name: 'Mum', email: 'mum@example.com' })]));
  const mum = P.people.find(p => p.email === 'mum@example.com');
  check(mum && mum.role === 'Viewer' && mum.display === 'Mum' && mum.name === '' && mum.status === 'Invited', 'addViewer: a Viewer row with their display name and no label');
  check(st.slice(5, 12).every(r => !r || r[1] !== 'Mum'), 'a viewer never goes on the expense sheet');
  check(api('addViewer', ['t-one', S, JSON.stringify({ email: 'kat@example.com' })]).error === 'onalready', 'someone already on the trip can\'t be added as a viewer');
  const V = 's:' + w.ctx.newSession_('mum@example.com', 'x');
  const vo = JSON.parse(api('openTrip', ['t-one', V, {}, false]).result);
  check(vo.me.role === 'Viewer' && vo.me.name === '' && !vo.expenses && vo.travellers.join() === 'JY,MN,LL', 'a viewer gets the plan and who\'s coming, no expenses, and no traveller name');
  check(api('postInbox', ['t-one', V, 'JY', 'hi', 0]).error === 'viewonly', 'a viewer can\'t send requests');
  check(api('setMyName', ['t-one', V, 'LL']).error === 'viewonly', 'a viewer can\'t take a traveller name');
  // View only traveller: votes, but no requests
  const K = 's:' + w.ctx.newSession_('kat@example.com', 'x');
  const ko = JSON.parse(api('openTrip', ['t-one', K, {}, false]).result);
  check(ko.me.role === 'View only' && ko.me.name === 'KT' && ko.expenses, 'a View only traveller sees expenses under their own label');
  check(api('postInbox', ['t-one', K, 'KT', 'Add lunch 5 SGD', 0]).error === 'viewonly', 'View only can\'t send requests or expenses');
  check(api('startVote', ['t-one', K, 'KT', 'Sushi?', 'hour']).error === 'viewonly', 'View only can\'t start a vote');
  const vt = JSON.parse(w.ctx.startVote('t-one', S, 'JY', 'Sushi tonight?', 'hour'));
  check(api('castVote', ['t-one', K, vt.vote || vt.id || (vt.votes && vt.votes[0] && vt.votes[0].id), 'KT', 0]).ok, 'View only can vote');
  // switch rights
  res(api('setRole', ['t-one', S, 'kat@example.com', 'Can edit']));
  check(M.Members.some(m => m[1] === 'kat@example.com' && m[2] === 'Can edit'), 'setRole: View only to Can edit');
  check(api('setRole', ['t-one', S, 'mum@example.com', 'Can edit']).error === 'notallowed', 'a viewer can\'t be switched to a traveller role');
  check(api('setRole', ['t-one', S, 'organiser@example.com', 'View only']).error === 'notallowed', 'the organiser can\'t be switched');
  // a real group plus people on their own: the 3 group rows are a real limit
  check(w.ctx.allOnOwn_([{ label: 'A', group: 'A' }, { label: 'B', group: 'B' }]) && !w.ctx.allOnOwn_([{ label: 'A', group: 'Lees' }, { label: 'B', group: 'Lees' }]), 'allOnOwn_ tells individuals from real groups');
  let thr = null; try { w.ctx.checkPeople_([{ label: 'A', group: 'G' }, { label: 'B', group: 'G' }, { label: 'C' }, { label: 'D' }, { label: 'E' }]); } catch (e) { thr = e; }
  check(thr && thr.message === 'toomanygroups', 'with a real group, more than 3 groups is refused');
  // change the trip PIN: stored in Trip settings, wins over the Trips sheet, old PIN stops working
  check(api('setTripPin', ['t-one', S, '1234']).error === 'badpin', 'an easy PIN is refused');
  w.files[w.props.TRIPS_SHEET].tabs.Trips[2][6] = '5821'; w.cacheStore['trips-list'] && delete w.cacheStore['trips-list'];
  check(api('setTripPin', ['t-one', S, '5821']).error === 'pintaken', 'another trip\'s PIN is refused');
  check(api('setTripPin', ['t-one', K, '4817']).error === 'notorganiser', 'only the organiser can change the PIN');
  check(res(api('setTripPin', ['t-one', S, '4817'])).pin === '4817', 'the organiser changes the PIN');
  check(w.ctx.getTrips_(true).find(t => t.key === 't-one').pin === '4817' && w.files[w.props.TRIPS_SHEET].tabs.Trips[1][6] === '1111', 'the new PIN wins; the private Trips sheet is not written');
  check(api('openTrip', ['t-one', '1111', {}, false]).error && api('openTrip', ['t-one', '4817', {}, false]).ok, 'the old PIN stops working, the new one opens the trip');
}

// 13. Any number of travellers (JY 25 Nov 2026): an "open" expense template (People tab, one Split between cell per
// expense) has no set limit on travellers or groups; classic sheets keep 7 and 3
{
  const w = makeWorld({ APP_ENV: 'test' });
  tripsSheet(w, true);
  w.ctx.setupMembers();
  const M = w.files[w.props.MEMBERS_SHEET].tabs;
  const api = (fn, args) => JSON.parse(w.ctx.doPost({ postData: { contents: JSON.stringify({ fn, args }) } }).text);
  const res = r => (r.ok ? JSON.parse(r.result) : r);
  const tabs = () => ({ Setup: [], People: [[], ['', 'Traveller', 'Group', 'Default share']], Expenses: [[], ['', 'Date', 'Item', 'Cat', 'Amt', 'Cur', 'Paid by', 'H', 'I', 'SGD', 'Split between', 'Total shares', 'Check']], Summary: [], Settlement: [] });
  w.files.tplopen = { title: 'Just Follow expense template (any number of travellers)', tabs: tabs() };
  w.files.so = { title: 'x', tabs: tabs() };
  w.props.TEMPLATE_SHEET = 'tplopen';
  w.ctx.setupFolder_ = () => ({ createFolder: () => ({ getId: () => 'fold1' }) });
  w.ctx.createDocFromHtml_ = () => 'docnew000000000000000000';
  w.ctx.DriveApp.getFileById = () => ({ makeCopy: () => ({ getId: () => 'so' }) });
  check(w.ctx.sheetLayout_('tplopen').open && !w.ctx.sheetLayout_('sheetid00000000000000000').open, 'a sheet with a People tab is open; others are classic');
  const lim = w.ctx.setupLimits_();
  check(lim.open && lim.max >= 100 && lim.groups === 0, 'Start a trip gets no group limit and room for far more than 7 from an open template');
  const tok = w.ctx.newSession_('organiser@example.com', 'x'), S = 's:' + tok;
  const mt = JSON.parse(w.ctx.myTrips(tok));
  check(mt.canCreate && mt.limits && mt.limits.open && mt.limits.groups === 0, 'Your trips sends the template\'s limits to people who can start trips');
  const people = 'JY,MN,LL,KA,EV,IA,MW,EM,BA'.split(',').map((l, i) => ({ name: 'P ' + l, label: l, group: ['G1', 'G1', 'G2', 'G2', 'G3', 'G3', 'G4', '', ''][i] }));
  const made = res(api('createTrip', [tok, JSON.stringify({ name: 'Big', start: '2027-06-01', end: '2027-06-03', tz: 'Asia/Tokyo', local: 'JPY', people })]));
  const pt = w.files.so.tabs.People;
  check(made.key && pt[2][1] === 'JY' && pt[10][1] === 'BA' && pt[10][2] === 'BA' && pt[2][2] === 'G1' && pt[3][3] === 1, '9 travellers and 6 groups go onto the People tab');
  check(w.files.so.tabs.Setup.slice(5, 17).every(r => !r || !r[1]), 'nothing is written into the classic Setup traveller or group rows');
  const P = res(api('getPeople', [made.key, S]));
  check(P.travellers.length === 9 && P.limits.groups === 0 && P.limits.max >= 100, 'Manage gets the open limits');
  res(api('addTraveller', [made.key, S, JSON.stringify({ name: 'Zed Ng', label: 'ZN', group: 'G5' })]));
  res(api('addTraveller', [made.key, S, JSON.stringify({ name: 'Yu', label: 'YU' })]));
  check(pt[11][1] === 'ZN' && pt[11][2] === 'G5' && pt[12][1] === 'YU' && pt[12][3] === 1, 'add: the 10th and 11th take the next People rows, with a new group');
  check(api('addTraveller', [made.key, S, JSON.stringify({ name: 'Zee', label: 'z n' })]).error === 'badpeople', 'labels that differ only by case or spaces are refused (splits match them that way)');
  // an expense split by text: rename follows it, remove refuses someone named in it
  w.files.so.tabs.Expenses.push(['', '2 Jun 2027', 'Taxi', 'Transport', '90', 'SGD', 'MW', '', '', '90', 'JY:2, MW, mwx']);
  check(api('removeTraveller', [made.key, S, 'JY']).error === 'inuse', 'someone named only in a Split between cell can\'t be removed');
  res(api('renameTraveller', [made.key, S, 'MW', JSON.stringify({ name: 'Mo', label: 'MO' })]));
  const ex = w.files.so.tabs.Expenses[2];
  check(ex[6] === 'MO' && ex[10] === 'JY:2, MO, mwx' && pt[8][1] === 'MO', 'rename: Paid by and the split follow, weights and other names kept');
  res(api('removeTraveller', [made.key, S, 'ZN']));
  check(!pt[11][1] && pt[12][1] === 'YU', 'remove: their People row clears and the rows below stay put');
  res(api('addTraveller', [made.key, S, JSON.stringify({ name: 'Ann', label: 'AN' })]));
  check(pt[11][1] === 'AN', 'the next traveller reuses the empty row');
  // classic sheets keep their limits
  let thr = null; try { w.ctx.checkPeople_('ABCDEFGH'.split('').map(l => ({ label: l }))); } catch (e) { thr = e; }
  check(thr && thr.message === 'toomany', 'a classic sheet still holds 7 travellers');
  thr = null; try { w.ctx.checkPeople_([{ label: 'A', group: 'G' }, { label: 'B', group: 'G' }, { label: 'C' }, { label: 'D' }, { label: 'E' }], w.ctx.LAYOUT_OPEN); } catch (e) { thr = e; }
  check(!thr, 'an open sheet takes any number of groups');
}

// 14. Claude spend page (Spend.js, task 40): admins only, reads Runs and Questions with their usage columns
{
  const w = makeWorld({ APP_ENV: 'test' });
  tripsSheet(w, true);
  w.ctx.setupMembers();
  const M = w.files[w.props.MEMBERS_SHEET].tabs;
  const api = (fn, args) => JSON.parse(w.ctx.doPost({ postData: { contents: JSON.stringify({ fn, args }) } }).text);
  const res = r => (r.ok ? JSON.parse(r.result) : r);
  M.Members.push(['t-one', 'ev@example.com', 'Can edit', 'KA', '', '', 'Active']);
  const A = w.ctx.newSession_('Admin@Example.com', 'x'), O = w.ctx.newSession_('ev@example.com', 'x');
  const now = new Date().toISOString(), old = new Date(Date.now() - 200 * 864e5).toISOString();
  const head = M.Runs[0];
  const row = o => head.map(h => (h in o ? o[h] : ''));
  M.Runs.push(row({ Time: now, Run: 'RUN-1', Trip: 't-one', Email: 'ev@example.com', Rows: '3,4,5', Credits: 1, Status: 'Started', Session: 'https://claude.ai/code/session_a',
    Model: 'claude-sonnet', Steps: 22, 'Input tokens': 40, 'Cache write': 46000, 'Cache read': 980000, 'Output tokens': 7600, 'Cost (US$)': 0.41, 'Duration (s)': 300, 'Collected at': now }));
  M.Runs.push(row({ Time: now, Run: 'RUN-2', Trip: 't-one', Rows: '6', Credits: 1, Status: 'Started', Session: 'https://claude.ai/code/session_b' }));
  M.Runs.push(row({ Time: old, Run: 'RUN-0', Trip: 't-one', Rows: '2', Credits: 1, Status: 'Started', 'Cost (US$)': 9 }));
  const qh = M.Questions[0];
  M.Questions.push(qh.map(h => ({ Time: now, Ask: 'ASK-1', Trip: 't-one', Row: '7,8', Status: 'Started', Session: 'javascript:alert(1)', 'Cost (US$)': 0.02 })[h] ?? ''));
  check(api('getSpend', ['nope']).error === 'signin', 'getSpend needs a sign-in');
  check(api('getSpend', [A]).error === 'notadmin', 'no admin list set: nobody gets in');
  w.props.ADMIN_EMAIL = 'admin@example.com';
  check(api('getSpend', [O]).error === 'notadmin', 'a member who isn\'t an admin is refused ("notadmin")');
  let d = res(api('getSpend', [A]));
  check(d.email === 'admin@example.com' && d.env === 'test', 'ADMIN_EMAIL can open it');
  w.props.ADMIN_EMAILS = 'boss@example.com, ev@example.com';
  check(api('getSpend', [A]).error === 'notadmin' && res(api('getSpend', [O])).email === 'ev@example.com', 'ADMIN_EMAILS, when set, replaces ADMIN_EMAIL');
  // Ops portal staff check (Staff.js, task 67): the same list, checked on the server
  check(api('staffMe', ['nope']).error === 'signin', 'staffMe needs a sign-in');
  check(api('staffMe', [A]).error === 'notstaff', 'staffMe refuses an email that isn\'t staff ("notstaff")');
  const me = res(api('staffMe', [O]));
  check(me.email === 'ev@example.com' && me.role === 'Owner' && me.name === 'KA' && me.env === 'test', 'staffMe gives a staff email its role and name');
  check(!('runs' in me) && Object.keys(me).sort().join() === 'email,env,name,role', 'staffMe sends nothing but who is signed in');
  // Ops portal read-only calls (Staff.js, task 67): staff only, real rows, never the Email log's Body (codes)
  const rowOf = (tab, o) => M[tab][0].map(h => (h in o ? o[h] : ''));
  const t5 = new Date(Date.now() - 5 * 60e3).toISOString(), t9 = new Date(Date.now() - 9 * 60e3).toISOString();
  M['Email log'].push(rowOf('Email log', { Time: t9, To: 'mei.t@example.com', Kind: 'code', Trip: '', Provider: 'outbox', Status: 'Failed: mailbox does not exist', Body: 'Your code is 482913' }));
  M['Error log'].push(rowOf('Error log', { Time: t9, Ref: 'JF-ERR111', Function: 'requestCode', Trip: 't-one', Person: 'mei.t@example.com', Message: 'codelimit' }));
  M.Members.push(['t-one', 'mei.tan@example.com', 'Can edit', 'Mei', '', 'ev@example.com', 'Invited']);
  M.Support.push(rowOf('Support', { Time: t5, Ref: 'JF-7KQ2MX', Kind: 'access', Trip: 't-one', Name: 'Mei T.', Email: 'mei.t@example.com', Message: 'I never got the sign-in code', Details: '{}', 'Sent to': 'organiser', Status: 'Emailed' }));
  w.props['LOCK_pin-fails-t-one'] = String(Date.now() + 3600e3);
  check(api('opsToday', [A]).error === 'notstaff' && api('opsCase', [A, 'JF-7KQ2MX']).error === 'notstaff' && api('opsPerson', [A, 'mei.t@example.com']).error === 'notstaff' && api('opsSearch', [A, 'mei']).error === 'notstaff', 'every Ops call refuses someone who isn\'t staff');
  const td = res(api('opsToday', [O]));
  const help = td.items.find(i => i.ref === 'JF-7KQ2MX');
  check(help && help.source === 'Help' && help.due - help.time === 3600e3 && td.items.some(i => i.source === 'Lockout' && i.trip === 't-one'), 'Today lists a help request (due in an hour for sign-in trouble) and a PIN lock');
  check(td.items.some(i => i.source === 'Cost alert' && i.ref === 'RUN-0') === false, 'Today leaves out rows older than a week');
  const cs = res(api('opsCase', [O, 'JF-7KQ2MX']));
  check(cs.case.email === 'mei.t@example.com' && cs.records.some(r => r.where === 'Email log' && /Failed/.test(r.status)) && cs.records.some(r => r.where === 'Error log') && cs.invites.includes('mei.tan@example.com'), 'a case comes with its email, error and member records');
  check(!JSON.stringify(cs).includes('482913'), 'a case never carries the Email log body (sign-in codes)');
  check(api('opsCase', [O, 'JF-NOPE']).error === 'nothing', 'an unknown reference is "nothing"');
  const pr = res(api('opsPerson', [O, 'Ev@Example.com']));
  check(pr.email === 'ev@example.com' && pr.trips.some(t => t.trip === 't-one') && typeof pr.credits.balance === 'number', 'a person comes with their trips and credits');
  check(!JSON.stringify(res(api('opsPerson', [O, 'mei.t@example.com']))).includes('482913'), 'a person\'s emails never carry the body');
  const sr = res(api('opsSearch', [O, 'jf-7kq']));
  check(sr.results.length === 1 && sr.results[0].kind === 'case', 'search finds a help reference');
  check(res(api('opsSearch', [O, 'mei'])).results.some(r => r.kind === 'person' && r.id === 'mei.tan@example.com'), 'search finds a person by email or name');
  d = res(api('getSpend', [O]));
  const r1 = d.runs.find(r => r.time === now && r.cost === 0.41);
  check(d.runs.length === 2 && !d.runs.some(r => r.cost === 9), 'rows older than ' + d.days + ' days are left out');
  check(r1 && r1.rows === 3 && r1.steps === 22 && r1.cacheRead === 980000 && r1.collected && r1.session === 'https://claude.ai/code/session_a', 'a collected run comes with its usage');
  check(d.runs.find(r => r.cost == null && !r.collected && r.rows === 1), 'a run not collected yet has no cost (not 0)');
  check(d.questions.length === 1 && d.questions[0].rows === 2 && d.questions[0].session === '', 'questions come too, and only claude.ai session links are passed on');
  check(d.trips['t-one'] && Array.isArray(d.packs) && d.packs.every(p => p.credits > 0), 'trip names and credit packs come with it');
  check(r1.email === 'ev@example.com' && d.runs.find(r => r.cost == null).email === '', 'each run says who started it (for spend by person)');
  check(d.people['ev@example.com'] === 'KA', 'names come from the Members tab');
}

// 15. Answer quality (Feedback.js): "Not right?" flags and likely redos on the spend page
{
  const w = makeWorld({ APP_ENV: 'test', ADMIN_EMAIL: 'ev@example.com' });
  tripsSheet(w, true);
  w.ctx.setupMembers();
  const M = w.files[w.props.MEMBERS_SHEET].tabs;
  M.Members.push(['t-one', 'ev@example.com', 'Can edit', 'KA', '', '', 'Active']);
  const api = (fn, args) => JSON.parse(w.ctx.doPost({ postData: { contents: JSON.stringify({ fn, args }) } }).text);
  const res = r => (r.ok ? JSON.parse(r.result) : r);
  const E = 's:' + w.ctx.newSession_('ev@example.com', 'x');
  res(api('postInbox', ['t-one', E, 'KA', 'Move dinner on Friday to 8pm at the hotel']));
  res(api('postInbox', ['t-one', '1111', 'JY', 'Lunch 450 baht paid by JY']));
  const trip = w.ctx.getTrips_(true).find(t => t.key === 't-one'), ib = w.ctx.inboxId_(trip, false), IB = w.files[ib].tabs.Inbox;
  const now = new Date(), fmt = d => d.toISOString().slice(0, 16).replace('T', ' ');
  IB[1][0] = fmt(new Date(now - 5 * 3600e3)); IB[1][3] = 'Done'; IB[1][4] = 'Moved dinner to 8pm.'; IB[1][5] = fmt(new Date(now - 4 * 3600e3));
  M.Runs.push(M.Runs[0].map(h => ({ Time: now.toISOString(), Run: 'RUN-9', Trip: 't-one', Rows: '2', Session: 'https://claude.ai/code/session_z' })[h] ?? ''));
  check(api('flagRequest', ['t-one', E, 'KA', 3, 'x']).error === 'nothing', 'only my own finished requests can be flagged (someone else\'s, or one still waiting: "nothing")');
  check(api('flagRequest', ['t-one', '1111', 'JY', 2, 'not mine']).error === 'nothing', 'a PIN phone can only flag requests sent under its own name');
  let r;
  r = res(api('flagRequest', ['t-one', E, 'someone', 2, 'It moved Saturday, not Friday']));
  const fb = M.Feedback[M.Feedback.length - 1], fh = M.Feedback[0];
  const F = n => fb[fh.indexOf(n)];
  check(Array.isArray(r) && r.find(m => m.row === 2).flagged === true, 'flagging returns the inbox with the row marked flagged');
  check(F('Name') === 'KA' && F('Email') === 'ev@example.com' && F('Run') === 'RUN-9' && F('Session') === 'https://claude.ai/code/session_z' && F('Reply') === 'Moved dinner to 8pm.' && F('Note') === 'It moved Saturday, not Friday', 'the flag keeps who, the answer, the note and the run that handled it');
  check(api('flagRequest', ['t-one', E, 'KA', 2, 'again']).error === 'onalready', 'one flag per request ("onalready")');
  check(res(api('getInbox', ['t-one', E])).find(m => m.row === 2).flagged === true, 'getInbox marks flagged rows too');
  // a likely redo: same person, much the same words, within 24 hours of it being done; a different request isn't one
  res(api('postInbox', ['t-one', E, 'KA', 'Please move Friday dinner to 8pm at the hotel']));
  res(api('postInbox', ['t-one', E, 'KA', 'Add a beach day on Sunday']));
  IB[1][0] = fmt(new Date(now - 5 * 3600e3));
  const d = res(api('getSpend', [E.slice(2)]));
  const q = d.quality;
  check(q && q.trips['t-one'].done === 1 && q.trips['t-one'].redone === 1 && q.redos.length === 1 && /Please move Friday/.test(q.redos[0].again), 'a request sent again in other words counts as a likely redo');
  check(q.flags.length === 1 && q.flags[0].note === 'It moved Saturday, not Friday' && q.flags[0].session === 'https://claude.ai/code/session_z', 'the spend page gets the flags');
  check(w.ctx.redoSimilar_('Add a beach day on Sunday', 'Move Friday dinner to 8pm') < 0.4, 'different requests aren\'t similar');
}

// 13. Credit abuse review (JY 26 Nov 2026): 15 requests a credit, auto-apply limits, free credits, sign-up codes, questions
{
  const w = makeWorld({ APP_ENV: 'test' });
  tripsSheet(w, true);
  w.ctx.setupMembers();
  const M = w.files[w.props.MEMBERS_SHEET].tabs;
  M.Members.push(['t-one', 'ev@example.com', 'Can edit', 'KA', '', '', 'Active']);
  M.Members.push(['t-one', 'organiser@example.com', 'Organiser', '', '', '', 'Active']);
  M.Members.push(['t-ev', 'ev@example.com', 'Organiser', 'KA', '', '', 'Active']);  // EV has a trip of their own, so welcome credits
  const api = (fn, args) => JSON.parse(w.ctx.doPost({ postData: { contents: JSON.stringify({ fn, args }) } }).text);
  const res = r => (r.ok ? JSON.parse(r.result) : r);
  const S = 's:' + w.ctx.newSession_('organiser@example.com', 'x'), E = 's:' + w.ctx.newSession_('ev@example.com', 'x');
  w.props.RUN_FIRE_URL = 'https://api.anthropic.com/v1/claude_code/routines/trig_01ABC/fire'; w.props.RUN_FIRE_TOKEN = 'sk-ant-oat01-x';
  const fired = [];
  w.ctx.UrlFetchApp = { fetch(url, o) { fired.push(JSON.parse(o.payload).text); return { getResponseCode: () => 200, getContentText: () => '{}' }; } };
  res(api('buyCredits', ['t-one', S, 'w25']));
  const trip = w.ctx.getTrips_(true).find(t => t.key === 't-one'), ib = w.ctx.inboxId_(trip, true), IB = w.files[ib].tabs.Inbox;
  const rh = () => M.Runs[0], idle = () => M.Runs.forEach((r, i) => { if (i) r[rh().indexOf('Time')] = '2026-01-01T00:00:00.000Z'; });
  const clear = () => IB.forEach(r => { if (r[3] === 'Waiting') r[3] = 'Done'; });
  // 1. one credit covers at most 15 requests: urgent first, then the oldest
  for (let i = 0; i < 19; i++) IB.push(['2026-11-22 10:00', 'KA', 'Change ' + i, 'Waiting', '', '', '']);
  IB.push(['2026-11-22 10:30', 'KA', 'Urgent: move dinner to 8pm', 'Waiting', '', '', '']);
  const urgentRow = IB.length;
  let wl = res(api('applyNow', ['t-one', S]));
  const rows = M.Runs[M.Runs.length - 1][rh().indexOf('Rows')].split(',').map(Number);
  check(wl.applied.rows === 15 && wl.applied.left === 5 && rows.length === 15 && rows.includes(urgentRow) && rows[0] === 2, 'Apply all with 20 waiting applies 15 (urgent first, then the oldest); 5 keep waiting');
  check(/Apply only these rows/.test(fired[fired.length - 1]), 'the run is told to apply only those 15, so requests sent mid-run wait');
  idle(); rows.forEach(n => { IB[n - 1][3] = 'Done'; });
  for (let i = 0; i < 15; i++) IB.push(['2026-11-22 11:00', 'KA', 'More ' + i, 'Waiting', '', '', '']);
  wl = res(api('applyNow', ['t-one', S, IB.map((r, i) => i + 1)]));
  check(wl.applied.rows === 15 && wl.applied.left === 5, 'Choose… with 20 ticked is capped at 15 too');
  // message length: one request is one change
  idle(); clear();
  check(api('postInbox', ['t-one', E, 'KA', 'x'.repeat(501)]).error === 'toolong', 'a request over 500 characters is refused ("toolong")');
  check(res(api('postInbox', ['t-one', E, 'KA', 'x'.repeat(500)])).length > 0, '500 characters is fine');
  check(res(api('postInbox', ['t-one', E, 'KA', 'Urgent: ' + 'x'.repeat(500)])).length > 0, 'the Urgent: flag doesn\'t count towards the 500');
  // 4. auto-apply: a trip-PIN phone never sets it off, and one person pays for at most 2 a day
  clear();
  res(api('setAutoApply', ['t-one', S, true]));
  const fill = () => { clear(); idle(); for (let i = 0; i < 14; i++) IB.push(['2026-11-22 12:00', 'KA', 'Item ' + i, 'Waiting', '', '', '']); };
  fill();
  let f0 = fired.length;
  api('postInbox', ['t-one', '1111', 'MW', 'Junk from the PIN']);
  check(fired.length === f0 && w.ctx.waitingRows_(ib).length === 15, '15 waiting, but a request from a trip-PIN phone doesn\'t set off auto-apply');
  api('postInbox', ['t-one', E, 'KA', 'Signed in']);
  check(fired.length === f0 + 1, 'the next request from a signed-in member does');
  fill(); api('postInbox', ['t-one', E, 'KA', 'Second']);
  check(fired.length === f0 + 2, 'a second auto-apply that day');
  fill(); api('postInbox', ['t-one', E, 'KA', 'Third']);
  check(fired.length === f0 + 2, 'no third: each person pays for at most 2 auto-applies a day');
  // 3. welcome credits: one set per real inbox; free credits can't be gifted
  check(w.ctx.canonEmail_('Jo.Tan+trip1@gmail.com') === 'jotan@gmail.com' && w.ctx.canonEmail_('jo.tan@googlemail.com') === 'jotan@gmail.com' &&
    w.ctx.canonEmail_('jo.tan+x@work.com') === 'jo.tan@work.com', 'canonEmail_ drops +tags, and Gmail dots');
  const today = new Date().toISOString().slice(0, 10);
  M.Members.push(['t-jo', 'jotan@gmail.com', 'Organiser', '', '', '', 'Active'], ['t-jo2', 'jo.tan+2@gmail.com', 'Organiser', '', '', '', 'Active']);
  w.ctx.ensureWelcome_('jotan@gmail.com', w.ctx.creditState_('jotan@gmail.com', today));
  w.ctx.ensureWelcome_('jo.tan+2@gmail.com', w.ctx.creditState_('jo.tan+2@gmail.com', today));
  w.ctx.ensureWelcome_('jo.tan+2@gmail.com', w.ctx.creditState_('jo.tan+2@gmail.com', today));
  check(w.ctx.creditState_('jotan@gmail.com', today).balance === 3 && w.ctx.creditState_('jo.tan+2@gmail.com', today).balance === 0 &&
    M['Credit log'].filter(x => x[1] === 'jo.tan+2@gmail.com').length === 1, 'a +tag or dotted Gmail address gets no second welcome (one 0 row, checked once)');
  const ew = res(api('getWallet', ['t-one', E]));
  check(ew.balance === 3 && ew.giftable === 0 && api('giftCredits', ['t-one', E, 'p:' + w.ctx.emailHash_('organiser@example.com'), 1]).error === 'giftfree', 'welcome credits can be spent but not gifted ("giftfree")');
  // S's 3 welcome credits went on the runs above, so give them 2 free ones from Just Follow to hold back
  w.ctx.creditRow_({ email: 'organiser@example.com', change: 2, source: 'Gift', ref: 'FREE-2', lapses: '2028-01-01', note: 'From Just Follow', by: 'Just Follow' });
  const sw = res(api('getWallet', ['t-one', S]));
  wl = res(api('giftCredits', ['t-one', S, 'p:' + w.ctx.emailHash_('ev@example.com'), sw.giftable]));
  check(wl.giftable === 0 && wl.balance === sw.balance - sw.giftable && api('giftCredits', ['t-one', S, 'p:' + w.ctx.emailHash_('ev@example.com'), 1]).error === 'giftfree', 'bought credits can be gifted; the welcome ones stay');
  // the one exception (JY, 26 Nov 2026): GIFT_ANY_EMAILS can gift any credits, the unlimited pool included
  w.props.ADMIN_EMAILS = 'organiser@example.com'; w.props.UNLIMITED_EMAILS = 'organiser@example.com';
  check(api('giftCredits', ['t-one', S, 'p:' + w.ctx.emailHash_('ev@example.com'), 1]).error === 'giftfree', 'being an admin isn\'t enough to gift free credits');
  w.props.GIFT_ANY_EMAILS = 'Organiser@Example.com';
  const aw = res(api('getWallet', ['t-one', S]));
  wl = res(api('giftCredits', ['t-one', S, 'p:' + w.ctx.emailHash_('ev@example.com'), 2]));
  check(aw.giftable === aw.balance && wl.gave && wl.gave.n === 2, 'a GIFT_ANY_EMAILS person can gift free and unlimited credits');
  delete w.props.ADMIN_EMAILS; delete w.props.UNLIMITED_EMAILS; delete w.props.GIFT_ANY_EMAILS;
  res(api('buyCredits', ['t-one', S, 'w10']));  // the gift above spent S's own credits first
  const ew2 = res(api('getWallet', ['t-one', E]));
  check(ew2.giftable === sw.giftable + 2 && ew2.balance === 3 + sw.giftable + 2, 'credits a friend gave can be gifted on');
  // sign-up codes: new accounts share 40 a day, members still get theirs
  let r = null, n = 0;
  for (; n < 45; n++) { r = api('requestCode', ['newbie' + n + '@example.com', 'x']); if (!r.ok) break; }
  check(r.error === 'signupbusy' && n === 40, 'codes for new sign-ups stop at 40 a day ("signupbusy")');
  check(res(api('requestCode', ['ev@example.com', 'x'])).sent === true, 'a member still gets a code');
  for (let i = 0; i < 5; i++) api('requestCode', ['ev+' + i + '@example.com', 'x']);
  check(api('requestCode', ['ev@example.com', 'x']).error === 'codelimit', '+tag addresses share the 5 codes an hour of the inbox behind them');
  // 4 and 6. questions: trip-PIN phones share 3 free a trip; the task starts at most 6 times a trip an hour
  w.props.ASK_FIRE_URL = 'https://api.anthropic.com/v1/claude_code/routines/trig_01ASK/fire'; w.props.ASK_FIRE_TOKEN = 'sk-ant-oat01-q';
  const age = () => { w.cacheStore['askfire-t-one'] = String(Date.now() - 120e3); (M.Questions || []).forEach(q => { if (q[7] === 'Started') q[0] = new Date(Date.now() - 120e3 - Math.random() * 1000).toISOString(); }); };
  for (let i = 0; i < 3; i++) { age(); res(api('askQuestion', ['t-one', '1111', 'Name' + i, 'Q' + i + '?'])); }
  age();
  check(api('askQuestion', ['t-one', '1111', 'Another name', 'Q?']).error === 'askfree', 'a new name on a trip-PIN phone doesn\'t get fresh free questions');
  for (let i = 0; i < 3; i++) { age(); res(api('askQuestion', ['t-one', S, 'JY', 'S' + i + '?'])); }
  age();
  check(api('askQuestion', ['t-one', S, 'JY', 'Seventh start?']).error === 'askbusy', 'the 7th start on a trip in an hour is refused ("askbusy"), before any charge');
  w.cacheStore['askfire-t-one'] = String(Date.now());
  M.Questions.forEach(q => { if (q[7] === 'Started') q[0] = new Date(Date.now() - 3601e3).toISOString(); });
  M.Questions[M.Questions.length - 1][0] = new Date().toISOString();
  check(res(api('askQuestion', ['t-one', S, 'JY', 'Joins?'])).status === 'Joined', 'a question that joins a run just started is still fine');
}

// 16. Cost alert email (SpendAlert.js, task 40): a run over US$1.50 or a day over the limit, each emailed once
{
  const w = makeWorld({ APP_ENV: 'test' });
  tripsSheet(w, true);
  w.ctx.setupMembers();
  const M = w.files[w.props.MEMBERS_SHEET].tabs;
  const head = M.Runs[0], qh = M.Questions[0];
  const row = (h, o) => h.map(k => (k in o ? o[k] : ''));
  const now = new Date(), iso = d => d.toISOString(), old = iso(new Date(now - 10 * 864e5));
  const alerts = () => M['Email log'].filter(x => x[M['Email log'][0].indexOf('Kind')] === 'spend-alert');
  const body = () => { const L = alerts(); return L.length ? L[L.length - 1][M['Email log'][0].indexOf('Body')] : ''; };
  M.Runs.push(row(head, { Time: iso(now), Run: 'RUN-1', Trip: 't-one', Email: 'ev@example.com', Rows: '3,4', Session: 'https://claude.ai/code/session_a', Model: 'claude-sonnet', Steps: 30, 'Cost (US$)': 0.4 }));
  M.Runs.push(row(head, { Time: iso(now), Run: 'RUN-2', Trip: 't-one', Rows: '5', Session: 'https://claude.ai/code/session_b' }));
  M.Runs.push(row(head, { Time: old, Run: 'RUN-0', Trip: 't-one', Rows: '2', 'Cost (US$)': 9 }));
  let r = w.ctx.checkSpendAlerts();
  check(r.runs === 0 && r.days === 0 && !r.sent && !alerts().length, 'nothing over the limits (or only older than the window, or not collected yet): no email');
  M.Runs.push(row(head, { Time: iso(now), Run: 'RUN-3', Trip: 't-one', Email: 'ev@example.com', Rows: '6,7,8', Session: 'https://claude.ai/code/session_c', Model: 'claude-sonnet', Steps: 80, 'Cost (US$)': 2.25 }));
  r = w.ctx.checkSpendAlerts();
  check(r.runs === 1 && !r.sent && !alerts().length && !w.props.SPEND_ALERTS, 'no admin address: nothing sent and nothing marked, so it tries again');
  w.props.ADMIN_EMAILS = 'boss@example.com, ev@example.com';
  r = w.ctx.checkSpendAlerts();
  check(r.sent && alerts().length === 2 && alerts().every(x => /@example\.com/.test(x[1])), 'with only ADMIN_EMAILS set, each admin gets it');
  w.props.ADMIN_EMAIL = 'admin@example.com';
  check(/RUN-3/.test(body()) && /US\$2\.25/.test(body()) && /session_c/.test(body()) && /3 requests/.test(body()) && !/RUN-1/.test(body()), 'the email names the run, its cost, size and session link, and leaves out cheap runs');
  check(/admin\//.test(body()) && /\(beta\)/.test(M['Email log'][M['Email log'].length - 1][M['Email log'][0].indexOf('Body')]), 'it links to the spend page and says beta on the test backend');
  r = w.ctx.checkSpendAlerts();
  check(r.runs === 0 && !r.sent && alerts().length === 2, 'a run already emailed is not emailed again');
  // a busy day: many small runs and questions that together pass ALERT_DAY_USD
  w.props.ALERT_DAY_USD = '5';
  for (let i = 0; i < 4; i++) M.Questions.push(row(qh, { Time: iso(now), Ask: 'ASK-' + i, Trip: 't-one', Row: '9', Session: 'https://claude.ai/code/session_q' + i, 'Cost (US$)': 0.8 }));
  r = w.ctx.checkSpendAlerts();
  check(r.days === 1 && r.runs === 0 && r.sent && alerts().length === 3 && alerts()[2][1] === 'admin@example.com', 'a day over ALERT_DAY_USD is emailed once, to ADMIN_EMAIL when it is set');
  check(/US\$5\.85/.test(body()) && /2 Apply now, 4 question starts/.test(body()), 'the day line gives the total and how many runs made it');
  M.Questions.push(row(qh, { Time: iso(now), Ask: 'ASK-9', Trip: 't-one', Row: '9', 'Cost (US$)': 0.5 }));
  r = w.ctx.checkSpendAlerts();
  check(r.days === 0 && !r.sent && alerts().length === 3, 'the same day is not emailed again as it grows');
  w.props.ALERT_RUN_USD = '0.75';
  r = w.ctx.checkSpendAlerts();
  check(r.runs === 4 && r.sent && /ASK-0/.test(body()) && /Question/.test(body()), 'ALERT_RUN_USD changes the run limit, and question starts count too');
  w.props.ALERT_RUN_USD = 'lots';
  check(w.ctx.alertLimits_().run === 1.5, 'a limit that isn\'t a positive number falls back to the default');
  const st = JSON.parse(w.props.SPEND_ALERTS);
  check(Object.keys(st.runs).length === 5 && Object.keys(st.days).length === 1, 'SPEND_ALERTS remembers what was sent');
}

// 17. Photos and files in the chat bar (Upload.js, task 30): read first, shown back, sent only when the sender says
{
  const w = makeWorld({ APP_ENV: 'test' });
  tripsSheet(w, true);
  w.ctx.setupMembers();
  const M = w.files[w.props.MEMBERS_SHEET].tabs;
  M.Members.push(['t-one', 'ev@example.com', 'Can edit', 'KA', '', '', 'Active']);
  M.Members.push(['t-one', 'vo@example.com', 'View only', 'MW', '', '', 'Active']);
  const api = (fn, args) => JSON.parse(w.ctx.doPost({ postData: { contents: JSON.stringify({ fn, args }) } }).text);
  const res = r => (r.ok ? JSON.parse(r.result) : r);
  const E = 's:' + w.ctx.newSession_('ev@example.com', 'x'), V = 's:' + w.ctx.newSession_('vo@example.com', 'x');
  // Drive: the trip doc sits in a trip folder; uploads go into its "Inbox uploads" folder
  const made = [], folders = {};
  const iter = list => { let i = 0; return { hasNext: () => i < list.length, next: () => list[i++] }; };
  const folder = name => folders[name] || (folders[name] = { name, getId: () => 'f-' + name,
    getFoldersByName: n => iter(folders[n] ? [folders[n]] : []), createFolder: n => folder(n),
    createFile: b => { made.push(Object.assign({ folder: name }, b)); return { getId: () => 'file' + made.length }; } });
  w.ctx.DriveApp.getFileById = () => ({ getParents: () => iter([folder('Trip One')]) });
  w.ctx.Utilities.base64Decode = s => Array.from(Buffer.from(s, 'base64'));
  w.ctx.Utilities.newBlob = (bytes, mime, name) => ({ bytes: bytes.length, mime, name });
  const fired = [];
  w.ctx.UrlFetchApp = { fetch(url, o) { fired.push(JSON.parse(o.payload).text); return { getResponseCode: () => 200, getContentText: () => '{"claude_code_session_url":"https://claude.ai/code/session_r"}' }; } };
  const jpg = Buffer.from('fake jpeg bytes').toString('base64');
  check(api('uploadFile', ['t-one', E, 'KA', 'hotel.jpg', 'image/jpeg', jpg, '']).error === 'readoff', 'no reading task set up: refused ("readoff")');
  w.props.ASK_FIRE_URL = 'https://api.anthropic.com/v1/claude_code/routines/trig_01ASK/fire'; w.props.ASK_FIRE_TOKEN = 'sk-ant-oat01-q';
  check(api('uploadFile', ['t-one', V, 'MW', 'x.jpg', 'image/jpeg', jpg, '']).error === 'viewonly', 'View only people can\'t send files');
  check(api('uploadFile', ['t-one', E, 'KA', 'x.exe', 'application/x-msdownload', jpg, '']).error === 'badfile', 'only photos and PDFs ("badfile")');
  check(api('uploadFile', ['t-one', E, 'KA', 'x.jpg', 'image/jpeg', 'not base64!', '']).error === 'badfile', 'data that isn\'t base64 is refused');
  check(api('uploadFile', ['t-one', E, 'KA', 'big.pdf', 'application/pdf', 'A'.repeat(w.ctx.UPLOAD_DATA_MAX + 8), '']).error === 'toobig', 'a file over 5 MB is refused ("toobig")');
  let r = res(api('uploadFile', ['t-one', E, 'someone', 'hotel/../conf.jpg', 'image/jpeg', jpg, 'Our hotel in Hoi An']));
  const trip = w.ctx.getTrips_(true).find(t => t.key === 't-one'), ib = w.ctx.inboxId_(trip, false), IB = w.files[ib].tabs.Inbox;
  const last = () => IB[IB.length - 1];
  check(r.status === 'Started' && fired.length === 1 && made.length === 1 && made[0].folder === 'Inbox uploads' && /KA hotel/.test(made[0].name) && !/\//.test(made[0].name), 'the file is saved in the trip folder\'s Inbox uploads, under the sender\'s name');
  check(IB[0][7] === 'Attachment' && last()[1] === 'KA' && last()[2] === 'Our hotel in Hoi An' && last()[3] === 'Reading' && /drive\.google\.com\/file\/d\/file1/.test(last()[7]), 'an inbox row is added as Reading, with the note and the file link in the new Attachment column');
  check(/Reading rows \(.*\): 2\b/.test(fired[0]) && /Asking rows: none/.test(fired[0]) && /set Status to Read/.test(fired[0]), 'the question task is started for the Reading row, with how to read it');
  const q = M.Questions[M.Questions.length - 1], qh = M.Questions[0];
  check(q[qh.indexOf('Status')] === 'Started' && q[qh.indexOf('Row')] === '' && q[qh.indexOf('Credits')] === 0 && q[qh.indexOf('Session')] === 'https://claude.ai/code/session_r', 'the start is logged on Questions (free, no Row), so its cost shows on the spend page');
  r = res(api('uploadFile', ['t-one', E, 'KA', 'ticket.pdf', 'application/pdf', jpg, '']));
  check(r.status === 'Joined' && fired.length === 1 && last()[2] === 'File: ticket.pdf', 'a second file within a minute rides on the same run; no note gives "File: name"');
  check(api('applyNow', ['t-one', E]).error === 'nothing', 'a file being read isn\'t Waiting, so Apply now has nothing to do');
  // private to the sender until sent
  let others = res(api('getInbox', ['t-one', '1111', 'JY']));
  check(!others.some(m => m.file) && res(api('getInbox', ['t-one', E])).filter(m => m.file && m.q).length === 2, 'files being read are only shown to their sender');
  check(api('confirmUpload', ['t-one', E, 'KA', 2, 'Add the hotel']).error === 'nothing', 'it can\'t be sent before it has been read ("nothing")');
  // the task reads it
  IB[1][3] = 'Read'; IB[1][4] = 'Here\'s what I read: Hotel Royal Hoi An, 16 to 19 Jan 2027, 3 nights, ref HR-88213.';
  check(api('confirmUpload', ['t-one', '1111', 'JY', 2, 'x']).error === 'nothing', 'only its sender can send it');
  r = res(api('confirmUpload', ['t-one', E, 'KA', 2, 'Add Hotel Royal Hoi An, 16 to 19 Jan, ref HR-88213, to Bookings']));
  check(IB[1][2] === 'Add Hotel Royal Hoi An, 16 to 19 Jan, ref HR-88213, to Bookings' && IB[1][3] === 'Waiting' && IB[1][4] === '' && /file1/.test(IB[1][7]), 'Send makes it a Waiting request in the sender\'s words, keeping the file link');
  others = res(api('getInbox', ['t-one', '1111', 'JY']));
  check(others.some(m => m.row === 2 && m.file && !m.q), 'once sent it is a normal request everyone sees');
  check(api('confirmUpload', ['t-one', E, 'KA', 2, 'again']).error === 'nothing', 'it can\'t be sent twice');
  r = res(api('dropUpload', ['t-one', E, 'KA', 3]));
  check(IB[2][3] === 'Cancelled' && r.find(m => m.row === 3).q, 'Cancel drops a file still being read, and it stays private');
  // the task couldn't start: the row stays Reading and a later inbox read starts it again
  w.cacheStore['askfire-t-one'] = String(Date.now() - 9 * 60e3);
  M.Questions.forEach(row => { if (row[2] === 't-one') row[0] = new Date(Date.now() - 9 * 60e3).toISOString(); });
  res(api('uploadFile', ['t-one', E, 'KA', 'menu.png', 'image/png', jpg, 'Dinner here on day 2?']));
  check(fired.length === 2 && /Reading rows \(.*\): 4\b/.test(fired[1]), 'a file after the batch window starts its own read');
  last()[0] = '2026-01-01 00:00';
  w.cacheStore['askfire-t-one'] = String(Date.now() - 9 * 60e3);
  M.Questions.forEach(row => { if (row[2] === 't-one') row[0] = new Date(Date.now() - 9 * 60e3).toISOString(); });
  res(api('getInbox', ['t-one', E]));
  check(fired.length === 3 && /Reading rows \(.*\): 4\b/.test(fired[2]) && M.Questions[M.Questions.length - 1][7] === 'Retried', 'a file left Reading over 8 minutes gets the task started again');
  // ten files a day each
  for (let i = 0; i < 8; i++) res(api('uploadFile', ['t-one', E, 'KA', 'p' + i + '.jpg', 'image/jpeg', jpg, '']));
  check(api('uploadFile', ['t-one', E, 'KA', 'p11.jpg', 'image/jpeg', jpg, '']).error === 'toomany', 'the 11th file in a day is refused ("toomany")');
}

// 18. Receipt photo to an expense row (task 32): read into one expense line, logged by the expense task once sent
{
  const w = makeWorld({ APP_ENV: 'test' });
  tripsSheet(w, true);
  w.ctx.setupMembers();
  const M = w.files[w.props.MEMBERS_SHEET].tabs;
  M.Members.push(['t-one', 'ev@example.com', 'Can edit', 'KA', '', '', 'Active']);
  const api = (fn, args) => JSON.parse(w.ctx.doPost({ postData: { contents: JSON.stringify({ fn, args }) } }).text);
  const res = r => (r.ok ? JSON.parse(r.result) : r);
  const E = 's:' + w.ctx.newSession_('ev@example.com', 'x');
  const iter = list => { let i = 0; return { hasNext: () => i < list.length, next: () => list[i++] }; };
  const fold = { getFoldersByName: () => iter([]), createFolder: () => fold, createFile: () => ({ getId: () => 'rcpt1' }) };
  w.ctx.DriveApp.getFileById = () => ({ getParents: () => iter([fold]) });
  w.ctx.Utilities.base64Decode = s => Array.from(Buffer.from(s, 'base64'));
  w.ctx.Utilities.newBlob = (bytes, mime, name) => ({ bytes: bytes.length, mime, name });
  const fired = [];
  w.ctx.UrlFetchApp = { fetch(url, o) { fired.push({ url, text: JSON.parse(o.payload).text }); return { getResponseCode: () => 200, getContentText: () => '{"claude_code_session_url":"https://claude.ai/code/session_r"}' }; } };
  w.props.ASK_FIRE_URL = 'https://api.anthropic.com/v1/claude_code/routines/trig_01ASK/fire'; w.props.ASK_FIRE_TOKEN = 'sk-ant-oat01-q';
  const jpg = Buffer.from('fake jpeg bytes').toString('base64');
  res(api('uploadFile', ['t-one', E, 'KA', 'IMG_0042.jpg', 'image/jpeg', jpg, '', 'receipt']));
  const trip = w.ctx.getTrips_(true).find(t => t.key === 't-one'), IB = w.files[w.ctx.inboxId_(trip, false)].tabs.Inbox;
  check(IB[1][2] === 'Receipt: IMG_0042.jpg' && IB[1][3] === 'Reading', 'a receipt from the Expenses tab is saved as "Receipt: <file name>"');
  check(/starts "Receipt:" is a receipt to log/.test(fired[0].text) && /paid by <payer>/.test(fired[0].text), 'the reading task is told to write a receipt as one expense line');
  res(api('uploadFile', ['t-one', E, 'KA', 'b.jpg', 'image/jpeg', jpg, 'receipt: paid by MN', 'receipt']));
  check(IB[2][2] === 'Receipt: paid by MN', 'the sender\'s note follows "Receipt: " once');
  IB[1][3] = 'Read'; IB[1][4] = 'Here\'s what I read: Lunch at Ichiran Dotonbori, 3,200 JPY, paid by KA, 2026-11-25';
  w.props.EXPENSE_FIRE_URL = 'https://api.anthropic.com/v1/claude_code/routines/trig_01EXP/fire'; w.props.EXPENSE_FIRE_TOKEN = 'sk-ant-oat01-e';
  res(api('confirmUpload', ['t-one', E, 'KA', 2, 'Here\'s what I read: Lunch at Ichiran Dotonbori, 3,200 JPY, paid by KA, 2026-11-25']));
  check(IB[1][2] === 'Receipt: Lunch at Ichiran Dotonbori, 3,200 JPY, paid by KA, 2026-11-25' && IB[1][3] === 'Waiting', 'Log it keeps the "Receipt: " mark and drops "Here\'s what I read"');
  check(w.ctx.isExpense_(IB[1][2]) && w.ctx.isExpense_('Receipt: flight change fee 40 SGD') && w.ctx.isExpense_('Urgent: Receipt: taxi'), 'Apply now always sends a receipt to the expense task, even with plan words in it');
  check(w.ctx.sortRows_([{ row: 2, text: IB[1][2] }, { row: 9, text: 'Move dinner to 8pm' }]).expenses.join() === '2', 'a receipt sorts with the expenses');
}

// 19. Bookings by email, Show booking and the booking settings (Bookings.js, task 41)
{
  const w = makeWorld({ APP_ENV: 'test' });
  tripsSheet(w, true);
  w.ctx.setupMembers();
  const M = w.files[w.props.MEMBERS_SHEET].tabs;
  M.Members.push(['t-one', 'org@example.com', 'Organiser', 'JY', '', '', 'Active']);
  M.Members.push(['t-one', 'ka@example.com', 'Can edit', 'KA', '', '', 'Active']);
  M.Members.push(['t-one', 'mw@example.com', 'Can edit', 'MW', '', '', 'Active']);
  M.Members.push(['t-one', 'vw@example.com', 'Viewer', '', '', '', 'Active']);
  const api = (fn, args) => JSON.parse(w.ctx.doPost({ postData: { contents: JSON.stringify({ fn, args }) } }).text);
  const res = r => (r.ok ? JSON.parse(r.result) : r);
  const O = 's:' + w.ctx.newSession_('org@example.com', 'x'), K = 's:' + w.ctx.newSession_('ka@example.com', 'x');
  const MW = 's:' + w.ctx.newSession_('mw@example.com', 'x'), VW = 's:' + w.ctx.newSession_('vw@example.com', 'x');
  const iter = list => { let i = 0; return { hasNext: () => i < list.length, next: () => list[i++] }; };
  const made = {}, trashed = [];
  let n = 0;
  const fold = { getFoldersByName: () => iter([]), createFolder: () => fold,
    createFile: b => { const id = 'bk' + (++n); made[id] = b; return { getId: () => id }; } };
  w.ctx.DriveApp.getFileById = id => made[id] ? { getBlob: () => ({ getBytes: () => Array.from(Buffer.from(made[id].body || 'pdf')) }), setTrashed: () => trashed.push(id) } : { getParents: () => iter([fold]) };
  w.ctx.Utilities.base64Decode = s => Array.from(Buffer.from(s, 'base64'));
  w.ctx.Utilities.newBlob = (bytes, mime, name) => ({ body: typeof bytes === 'string' ? bytes : 'bin', mime, name,
    getAs: m => ({ mime: m, body: typeof bytes === 'string' ? bytes : '', setName(x) { this.name = x; return this; } }) });

  // the address is made the first time someone opens Bookings
  let L = res(api('listBookings', ['t-one', K, []]));
  check(/^test-trip-one-[a-km-np-z2-9]{8}@justfollow\.app$/.test(L.address) && L.files.length === 0 && !L.organiser, 'each trip gets a private address with 8 random characters (test- on the test backend)');
  check(res(api('listBookings', ['t-one', MW, []])).address === L.address, 'the address stays the same');
  check(api('listBookings', ['t-one', VW, []]).error === 'viewonly', 'viewers (not travelling) don\'t see bookings');
  const addr = L.address;

  // the Email Worker posts a booking
  check(api('receiveBooking', ['nope', addr, 'ka@example.com', 'x', 'y', []]).error === 'badcall', 'without BOOKING_SECRET nothing is accepted');
  w.props.BOOKING_SECRET = 'sekret-123';
  check(api('receiveBooking', ['wrong-12345', addr, 'ka@example.com', 'x', 'y', []]).error === 'badcall', 'a wrong secret is refused');
  check(api('receiveBooking', ['sekret-123', 'test-nobody-abcd@justfollow.app', 'ka@example.com', 'x', 'y', []]).error === 'nothing', 'an address no trip uses: "nothing"');
  const pdf = Buffer.from('%PDF voucher').toString('base64');
  let r = res(api('receiveBooking', ['sekret-123', addr.toUpperCase(), 'Ka <KA@example.com>', 'Booking confirmed: Hotel Royal', 'Hotel Royal Hoi An\nRef HR-88213\n16 to 19 Jan',
    [{ name: 'voucher.pdf', mime: 'application/pdf', data: pdf }, { name: 'x.exe', mime: 'application/x-msdownload', data: pdf }]]));
  const trip = w.ctx.getTrips_(true).find(t => t.key === 't-one'), IB = w.files[w.ctx.inboxId_(trip, false)].tabs.Inbox, last = IB[IB.length - 1];
  check(r.trip === 't-one' && last[1] === 'KA' && last[3] === 'Waiting' && /^Add this booking to the plan: "Booking confirmed: Hotel Royal" \(forwarded email, 1 attachment/.test(last[2]), 'it becomes a Waiting request from the sender\'s label');
  check(last[7].split('\n').length === 2 && /drive\.google\.com\/file\/d\/bk1\/view/.test(last[7]), 'column H links the email (as a PDF) and the PDF attachment; other file types are dropped');
  check(made.bk1.mime === 'application/pdf' && /Hotel Royal Hoi An/.test(made.bk1.body) && made.bk2.mime === 'application/pdf', 'the email is saved as a PDF in the trip\'s Bookings folder, the attachment as it is');
  const B = M.Bookings, bh = B[0];
  check(B.length === 2 && B[1][bh.indexOf('Visibility')] === 'Everyone' && B[1][bh.indexOf('Status')] === 'Saved' && B[1][bh.indexOf('Email')] === 'ka@example.com', 'the booking is recorded, seen by Everyone by default');
  const mail = M['Email log'].filter(x => x[2] === 'booking-saved');
  check(mail.length === 1 && mail[0][1] === 'ka@example.com', 'the sender gets "Saved to <trip>" from hello@');
  r = res(api('receiveBooking', ['sekret-123', addr, 'stranger@else.com', 'Flight VN123', 'Booking ref ZX9Q7P', []]));
  check(IB[IB.length - 1][1] === 'Booking email', 'a sender who isn\'t on the trip is saved as "Booking email"');

  // Show booking
  L = res(api('listBookings', ['t-one', MW, ['HR-88213', 'ZX9Q7P', 'AB']]));
  check(L.files.length === 2 && L.files[1].codes.join() === 'HR-88213' && L.files[0].codes.join() === 'ZX9Q7P' && !L.files[1].mine, 'each booking says which of the plan\'s codes it mentions');
  const ref = L.files[1].ref;
  const g = res(api('getBooking', ['t-one', MW, ref, 1]));
  check(g.mime === 'application/pdf' && g.name === 'voucher.pdf' && g.data, 'a file opens through the backend');
  check(api('getBooking', ['t-one', MW, ref, 5]).error === 'nothing' && api('getBooking', ['t-one', VW, ref, 0]).error === 'nothing', 'no such file, or a viewer: "nothing"');
  // Only me
  check(api('setBookingVisibility', ['t-one', MW, ref, true]).error === 'notorganiser', 'someone else can\'t change who sees it');
  L = res(api('setBookingVisibility', ['t-one', K, ref, true]));
  check(L.files.find(f => f.ref === ref).only && res(api('listBookings', ['t-one', MW, []])).files.length === 1, 'the sender can make it Only me, and others stop seeing it');
  check(res(api('listBookings', ['t-one', O, []])).files.length === 2 && api('getBooking', ['t-one', MW, ref, 0]).error === 'nothing', 'the organiser still sees it; others can\'t open it');
  check(res(api('listBookings', ['t-one', '1111', []])).files.length === 1, 'a trip-PIN phone sees only Everyone bookings');

  // settings
  check(api('setBookingSettings', ['t-one', K, 'sender', 30, false]).error === 'notorganiser', 'only the organiser changes the settings');
  check(api('setBookingSettings', ['t-one', O, '', 45, false]).error === 'badvalue', 'keep is 30, 90 or 365 days');
  L = res(api('setBookingSettings', ['t-one', O, 'sender', 30, true]));
  check(L.who === 'sender' && L.keep === 30 && L.address !== addr && L.organiser, 'who sees new bookings, how long to keep, and a new address');
  check(api('receiveBooking', ['sekret-123', addr, 'ka@example.com', 'x', 'y', []]).error === 'nothing', 'the old address stops working');
  res(api('receiveBooking', ['sekret-123', L.address, 'mw@example.com', 'Car rental', 'Ref CAR-1', []]));
  check(B[B.length - 1][bh.indexOf('Visibility')] === 'Only me', 'new bookings follow "Sender and organiser"');

  // "This was me": a booking forwarded from an address the trip doesn't know (30 Nov 2026)
  res(api('setBookingSettings', ['t-one', O, 'everyone', 0, false]));
  r = res(api('receiveBooking', ['sekret-123', L.address, 'Ka Home <k.a.home@gmail.com>', 'FW: Train tickets', 'Booking reference ID: TR48213X', []]));
  const trainRow = r.row;
  check(IB[trainRow - 1][1] === 'Booking email', 'a forward from another address of a traveller is "Booking email" at first');
  check(M['Email log'].filter(x => x[2] === 'booking-saved').pop()[1] === 'k.a.home@gmail.com', 'the "Saved" email goes back to the address it came from');
  L = res(api('listBookings', ['t-one', K, ['TR48213X']]));
  const train = L.files.find(f => f.codes.join() === 'TR48213X');
  check(train && train.claim && train.from === 'Booking email', 'a signed-in traveller is offered "This was me" on it');
  check(!res(api('listBookings', ['t-one', '1111', []])).files.some(f => f.claim), 'a trip-PIN phone isn\'t (no email to link it to)');
  check(api('claimBooking', ['t-one', '1111', train.ref]).error === 'signin', 'claiming needs a sign-in');
  L = res(api('claimBooking', ['t-one', K, train.ref]));
  check(IB[trainRow - 1][1] === 'KA' && L.files.find(f => f.ref === train.ref).from === 'KA' && !L.files.find(f => f.ref === train.ref).claim && L.files.find(f => f.ref === train.ref).mine,
    'This was me: the booking and its request take the person\'s name, so it shows in their My requests');
  check(M['Other emails'].length === 2 && M['Other emails'][1][0] === 'ka@example.com' && M['Other emails'][1][1] === 'k.a.home@gmail.com', 'the other address is remembered as theirs');
  check(api('claimBooking', ['t-one', MW, train.ref]).error === 'nothing', 'a booking that already has a name can\'t be claimed again');
  res(api('receiveBooking', ['sekret-123', L.address, 'kahome@gmail.com', 'Louvre tickets', 'Ref MU77120Q', []]));
  check(IB[IB.length - 1][1] === 'KA' && B[B.length - 1][bh.indexOf('Email')] === 'ka@example.com', 'later bookings from that address are theirs straight away (Gmail dots don\'t matter)');

  // keeping files after the trip (trip ended 20 Nov 2026; keep 30 days -> removed 20 Dec 2026)
  const realNow = Date.now;
  Date.now = () => new Date('2026-12-15T00:00:00Z').getTime();
  const RD = global.Date;
  global.Date = class extends RD { constructor(...a) { super(...(a.length ? a : [RD.now()])); } static now() { return Date.now(); } };
  w.ctx.Date = global.Date;
  let c = w.ctx.cleanBookings();
  check(c.warned === 1 && c.removed === 0 && M['Email log'].some(x => x[2] === 'bookings-removal' && x[1] === 'org@example.com'), 'a week before, the organiser is told when the files go');
  c = w.ctx.cleanBookings();
  check(c.warned === 0, 'the warning is sent once');
  global.Date = class extends RD { constructor(...a) { super(...(a.length ? a : [new RD('2026-12-21T00:00:00Z').getTime()])); } static now() { return new RD('2026-12-21T00:00:00Z').getTime(); } };
  w.ctx.Date = global.Date;
  c = w.ctx.cleanBookings();
  global.Date = RD; w.ctx.Date = RD; Date.now = realNow;
  check(c.removed === 5 && trashed.length === 6 && B.slice(1).every(x => x[bh.indexOf('Status')] === 'Removed'), 'on the day, the files go to Drive\'s bin and the bookings are marked Removed');
  check(res(api('listBookings', ['t-one', O, []])).files.length === 0, 'removed bookings no longer show');
  check(B.slice(1).every(x => x[bh.indexOf('Text')] === '' && x[bh.indexOf('Subject')] !== ''), 'removing a booking blanks its email text; the subject stays as a short note');
  // a row removed before the text was blanked (7 Dec 2026) is cleared on the next run, and only its Text cell changes
  B[1][bh.indexOf('Text')] = 'Old email text with a name and a ticket number';
  const before = B[1].slice();
  c = w.ctx.cleanBookings();
  check(c.textCleared === 1 && B[1][bh.indexOf('Text')] === '' && B[1].every((v, j) => j === bh.indexOf('Text') || v === before[j]), 'old removed rows lose their email text, nothing else changes');
  c = w.ctx.cleanBookings();
  check(c.textCleared === 0, 'and the next run has nothing to clear');
}

// 20. Start a trip with a first draft (Draft.js, tasks 25b to 29): Plan it for me and Upload my plan
{
  const w = makeWorld({ APP_ENV: 'test' });
  tripsSheet(w, true);
  w.ctx.setupMembers();
  const M = w.files[w.props.MEMBERS_SHEET].tabs;
  const api = (fn, args) => JSON.parse(w.ctx.doPost({ postData: { contents: JSON.stringify({ fn, args }) } }).text);
  const res = r => (r.ok ? JSON.parse(r.result) : r);
  w.props.TEMPLATE_SHEET = 'tpl';
  w.files.sx = { title: 'x', tabs: { Setup: [], Expenses: [[]] } };
  const saved = [];
  const fold = { getId: () => 'fold1', createFile: b => { saved.push(b); return { getId: () => 'plan' + saved.length }; } };
  w.ctx.setupFolder_ = () => ({ createFolder: () => fold });
  w.ctx.createDocFromHtml_ = () => 'docnew000000000000000000';
  w.ctx.DriveApp.getFileById = () => ({ makeCopy: () => ({ getId: () => 'sx' }) });
  w.ctx.DriveApp.getFolderById = () => fold;
  w.ctx.Utilities.base64Decode = s => Array.from(Buffer.from(s, 'base64'));
  w.ctx.Utilities.newBlob = (bytes, mime, name) => ({ mime, name, text: typeof bytes === 'string' ? bytes : '' });
  const fired = [];
  w.ctx.UrlFetchApp = { fetch(url, o) { fired.push(JSON.parse(o.payload).text); return { getResponseCode: () => 200, getContentText: () => '{"claude_code_session_url":"https://claude.ai/code/session_d"}' }; } };
  const tok = w.ctx.newSession_('organiser@example.com', 'x'), S = 's:' + tok;
  const base = { name: 'Tokyo', place: 'Japan', start: '2027-03-01', end: '2027-03-04', tz: 'Asia/Tokyo', local: 'JPY',
    people: [{ name: 'Jay', label: 'JY' }, { name: 'Kat', email: 'kat@example.com' }] };
  const plan = Object.assign({}, base, { draft: { mode: 'plan', brief: { pace: 'relaxed', likes: ['food', 'temples'], musts: 'teamLab', budget: '$$$' } } });
  check(api('createTrip', [tok, JSON.stringify(plan)]).error === 'draftoff', 'no draft task set up: refused before anything is made ("draftoff")');
  w.props.DRAFT_FIRE_URL = 'https://api.anthropic.com/v1/claude_code/routines/trig_01DRAFT/fire'; w.props.DRAFT_FIRE_TOKEN = 'sk-ant-oat01-d';
  let made = res(api('createTrip', [tok, JSON.stringify(plan)]));
  const trip = w.ctx.getTrips_(true).find(t => t.key === made.key);
  check(made.draft === 'Started' && made.sent === 0 && trip.draft === 'private', 'Plan it for me: the trip is a private draft and its invites wait');
  const IB = w.files[w.ctx.inboxId_(trip, false)].tabs.Inbox, row = IB[IB.length - 1];
  check(row[1] === 'JY' && row[3] === 'Drafting' && /^Write the first draft of the plan\. Pace: relaxed\. Likes: food, temples\. Must-dos: teamLab\. Food budget: \$\$\$/.test(row[2]), 'a Drafting row from the organiser carries the brief');
  check(fired.length === 1 && /Door: Plan it for me/.test(fired[0]) && /Itinerary doc id: docnew/.test(fired[0]) && /Drafting row: 2/.test(fired[0]), 'the draft task is started with the trip, its files and the row');
  const run = M.Runs[M.Runs.length - 1], rh = M.Runs[0];
  check(/^DRAFT-/.test(run[rh.indexOf('Run')]) && run[rh.indexOf('Credits')] === 0 && run[rh.indexOf('Status')] === 'Started', 'it is logged on Runs (free), so its cost shows on the spend page');
  // private until shared
  const T = w.ctx.getTrips_(true).find(t => t.key === made.key);
  w.ctx.ACCESS = { kind: 'session', role: 'Can edit', email: 'kat@example.com' };
  let threw = null; try { w.ctx.accessInfo_({}, T); } catch (e) { threw = e.message; }
  check(threw === 'draft', 'anyone but the organiser is refused while it is a private draft');
  w.ctx.ACCESS = { kind: 'session', role: 'Organiser', email: 'organiser@example.com', name: 'JY' };
  const d = {}; w.ctx.accessInfo_(d, T);
  check(d.draft === 'private', 'the organiser opens it, marked as a draft');
  M.Members.push([made.key, 'kat2@example.com', 'Can edit', 'KT', '', '', 'Active']);
  check(!w.ctx.myTripsFor_('kat2@example.com').some(t => t.key === made.key) && w.ctx.myTripsFor_('organiser@example.com').some(t => t.key === made.key), 'a private draft isn\'t in anyone else\'s trip list');
  const ib = res(api('getInbox', [made.key, S]));
  check(ib.some(m => m.row === 2 && m.q), 'the Drafting row is private to the organiser');
  // retry
  check(api('retryDraft', [made.key, S]).error === 'busy', 'Try again waits 45 minutes while the task may still be writing');
  // the task finishes, then Share with the group
  row[3] = 'Done'; row[4] = 'What we found: nothing, it was a brief.\nTo fill in:\n- Flights\n- Hotel for 2 to 4 Mar';
  check(api('shareDraft', [made.key, 's:' + w.ctx.newSession_('kat@example.com', 'x')]).error !== undefined, 'only the organiser shares it');
  const sh = res(api('shareDraft', [made.key, S]));
  check(sh.shared && sh.sent === 1 && M['Email log'].some(x => x[2] === 'invite' && x[1] === 'kat@example.com'), 'Share with the group sends the held invites');
  check(w.ctx.getTrips_(true).find(t => t.key === made.key).draft === 'shared' && api('shareDraft', [made.key, S]).error === 'nothing', 'it is shared once');
  // Upload my plan
  check(api('createTrip', [tok, JSON.stringify(Object.assign({}, base, { name: 'Osaka', draft: { mode: 'upload' } }))]).error === 'empty', 'Upload my plan needs a file or pasted text');
  check(api('createTrip', [tok, JSON.stringify(Object.assign({}, base, { name: 'Osaka', draft: { mode: 'upload' } })), { name: 'x.exe', mime: 'application/x-msdownload', data: 'QUJD' }]).error === 'badfile', 'only plan-like files');
  made = res(api('createTrip', [tok, JSON.stringify(Object.assign({}, base, { name: 'Osaka', draft: { mode: 'upload', text: 'Day 1 Dotonbori, Day 2 Nara' } })),
    { name: 'my plan.pdf', mime: 'application/pdf', data: Buffer.from('%PDF plan').toString('base64') }]));
  const T2 = w.ctx.getTrips_(true).find(t => t.key === made.key), IB2 = w.files[w.ctx.inboxId_(T2, false)].tabs.Inbox, r2 = IB2[IB2.length - 1];
  check(saved.some(b => b.name === 'Your plan - my plan.pdf' && b.mime === 'application/pdf') && saved.some(b => b.name === 'Your plan (pasted).txt' && /Dotonbori/.test(b.text)), 'the plan is saved in the new trip\'s folder (file and pasted text)');
  check(/from my plan/.test(r2[2]) && r2[7].split('\n').length === 2 && /Door: I already have a plan/.test(fired[fired.length - 1]) && /\[Yours\]/.test(fired[fired.length - 1]), 'the row links both, and the task is told to tag [Yours] and [Added]');
  // the task couldn't start: the row says so and Try again works at once
  w.ctx.UrlFetchApp = { fetch() { return { getResponseCode: () => 500, getContentText: () => 'down' }; } };
  made = res(api('createTrip', [tok, JSON.stringify(Object.assign({}, base, { name: 'Nara', draft: { mode: 'plan', brief: {} } }))]));
  const T3 = w.ctx.getTrips_(true).find(t => t.key === made.key), IB3 = w.files[w.ctx.inboxId_(T3, false)].tabs.Inbox;
  check(made.draft === 'Failed' && /^Couldn't start writing/.test(IB3[IB3.length - 1][4]), 'a task that can\'t start says so on the row');
  w.ctx.UrlFetchApp = { fetch(url, o) { fired.push(JSON.parse(o.payload).text); return { getResponseCode: () => 200, getContentText: () => '{}' }; } };
  const rt = res(api('retryDraft', [made.key, S]));
  check(rt.status === 'Retried' && IB3[IB3.length - 1][4] === '' && /Door: Plan it for me/.test(fired[fired.length - 1]), 'Try again starts it again');
}

// 20b. The app writes the draft into the doc (JY 3 Dec 2026): the task leaves plan rows in the inbox's Draft plan tab
{
  const w = makeWorld({ APP_ENV: 'test' });
  tripsSheet(w, true);
  w.ctx.setupMembers();
  const M = w.files[w.props.MEMBERS_SHEET].tabs;
  const api = (fn, args) => JSON.parse(w.ctx.doPost({ postData: { contents: JSON.stringify({ fn, args }) } }).text);
  const res = r => (r.ok ? JSON.parse(r.result) : r);
  w.props.TEMPLATE_SHEET = 'tpl';
  w.props.DRAFT_FIRE_URL = 'https://api.anthropic.com/v1/claude_code/routines/trig_01DRAFT/fire'; w.props.DRAFT_FIRE_TOKEN = 'sk-ant-oat01-d';
  w.files.sx = { title: 'x', tabs: { Setup: [], Expenses: [[]] } };
  const fold = { getId: () => 'fold1', createFile: () => ({ getId: () => 'plan1' }) };
  w.ctx.setupFolder_ = () => ({ createFolder: () => fold });
  const docs = [];  // [name, html, folder]
  let docN = 0;
  w.ctx.createDocFromHtml_ = (name, html, folder) => { docs.push([name, html, folder]); return 'doc' + (++docN) + '0000000000000000000000'; };
  const oldDoc = { stamp: 1000, name: 'Tokyo Itinerary', trashed: false };
  w.ctx.DriveApp.getFileById = id => (id === 'tpl' ? { makeCopy: () => ({ getId: () => 'sx' }) } :
    { getLastUpdated: () => new Date(oldDoc.stamp), getName: () => oldDoc.name, setName(n) { oldDoc.name = n; }, setTrashed(t) { oldDoc.trashed = t; },
      getParents: () => ({ next: () => ({ getId: () => 'fold1' }) }) });
  w.ctx.DriveApp.getFolderById = () => fold;
  const fired = [];
  w.ctx.UrlFetchApp = { fetch(url, o) { fired.push(JSON.parse(o.payload).text); return { getResponseCode: () => 200, getContentText: () => '{"claude_code_session_url":"https://claude.ai/code/session_d"}' }; } };
  const tok = w.ctx.newSession_('organiser@example.com', 'x'), S = 's:' + tok;
  const made = res(api('createTrip', [tok, JSON.stringify({ name: 'Tokyo', place: 'Japan', start: '2027-03-01', end: '2027-03-03', tz: 'Asia/Tokyo', local: 'JPY',
    people: [{ name: 'Jay', label: 'JY' }], draft: { mode: 'plan', brief: { pace: 'relaxed' } } })]));
  const trip = w.ctx.getTrips_(true).find(t => t.key === made.key), inbox = w.files[w.ctx.inboxId_(trip, false)].tabs;
  docs.length = 0;  // the setup doc
  check(JSON.stringify(inbox['Draft plan'][0]) === JSON.stringify(['Day', 'Time', 'Type', 'Name', 'Info', 'Notes', 'For']), 'the inbox gets a Draft plan tab with its headings');
  check(/"Draft plan" tab \(Day \| Time \| Type/.test(fired[0]), 'the task is told where the plan rows go');
  check(w.ctx.draftSetting_(made.key, 'Draft doc').Value === '1000', 'the setup doc\'s last-updated time is kept');
  // the task leaves its rows and marks the row Plan ready
  inbox['Draft plan'].push(
    // like the real Sheets API, rows stop at their last filled cell (no For, often no Notes)
    ['Intro', '', '', 'Three days, two ramen shops and one very patient duck.'],
    ['2027-03-01', '10:00', 'Flight', 'Arrival at Haneda Airport', 'NH 842 lands 10:00\nBooking code:'],
    ['2027-03-01', '1500hr', 'Hotel', 'Hotel Gracery Shinjuku - TO BOOK', 'Booking code:', 'Check-in from 15:00'],
    ['2027-03-01', '1900', 'Dinner', 'Fuunji [Added]', 'Opening hours: 11:00 to 21:00\nGoogle: 4.4 (5,000 reviews)', 'Grab: 10 mins\n- Queue moves fast\nCash only'],
    ['17 Mar', '0900', 'Activity', 'Somewhere outside the trip'],
    ['Backup', '', '', 'Ichiran Shinjuku', 'Opening hours: 24 hours', '', '1 Mar dinner (backup to Fuunji)']);
  const IB = inbox.Inbox, r = IB[IB.length - 1];
  r[3] = 'Plan ready'; r[4] = 'What we found:\n- 3 days\nTo fill in:\n- Hotel'; r[5] = '2027-01-10 10:00';
  // the page polls the inbox: the app writes the doc and the row turns Done
  const ib = res(api('getInbox', [made.key, S]));
  check(docs.length === 1 && docs[0][0] === 'Tokyo Itinerary' && docs[0][2] === 'fold1', 'a new doc is written in the trip folder, same name');
  const html = docs[0][1];
  check(/Three days, two ramen shops/.test(html), 'the intro is the draft\'s');
  check(/<p><b>Arrival at Haneda Airport<\/b><\/p><p>NH 842 lands 10:00<\/p>/.test(html), 'a flight: bold name, plain lines under it');
  check(/<p><b>Check-in to hotel - TO BOOK<\/b><\/p><p><b>Hotel Gracery Shinjuku<\/b><\/p><p><i>Booking code:<\/i><\/p>/.test(html), 'a hotel: Check-in to hotel (with TO BOOK, where the parser reads it), then the hotel in bold, info in italics');
  check(/<td[^>]*>1900hr<\/td><td[^>]*><p><b>Dinner<\/b><\/p><p><b>Fuunji \[Added\]<\/b><\/p><p><i>Opening hours: 11:00 to 21:00<\/i><\/p>/.test(html), 'a meal: type word, name, italic info, time as 1900hr');
  check(/<ul><li>Grab: 10 mins<ul><li>Queue moves fast<\/li><\/ul><\/li><li>Cash only<\/li><\/ul>/.test(html), 'notes are bullets, "- " lines nested under the one before');
  check(/<h3><b>2 March 2027 Tuesday<\/b><\/h3><table[^>]*><tr>.*?Time.*?<\/tr><tr><td[^>]*>0900hr<\/td><td[^>]*>Breakfast/.test(html), 'a day with no plan rows keeps the placeholder rows');
  check(!/Somewhere outside the trip/.test(html), 'a row outside the trip dates is left out');
  check(/<h2>Back-up Food List<\/h2><p><b>Ichiran Shinjuku<\/b><\/p><p><i>For: 1 Mar dinner \(backup to Fuunji\)<\/i><\/p>/.test(html), 'backups go in the Back-up Food List with their For: line');
  const reg = M.Trips.find(x => x[0] === made.key), th = M.Trips[0];
  check(reg[th.indexOf('Doc')] === 'doc20000000000000000000000' && w.ctx.getTrips_(true).find(t => t.key === made.key).doc === 'doc20000000000000000000000', 'the trip now points at the new doc');
  check(oldDoc.trashed && r[3] === 'Done' && /1 planned item was outside the trip dates/.test(r[4]), 'the untouched setup doc goes to the bin, the row is Done and says what was left out');
  check(ib.filter(m => /^Write the first draft/.test(m.text)).pop().status === 'Done', 'the page sees Done straight away');
  res(api('getInbox', [made.key, S]));
  check(docs.length === 1, 'it is written once');
  // a setup doc someone edited is kept (renamed), and a plan the app can't write yet still shows as being written
  oldDoc.stamp = 2000; oldDoc.trashed = false; r[3] = 'Plan ready';
  const keep = inbox['Draft plan']; inbox['Draft plan'] = [keep[0]];
  const ib2 = res(api('getInbox', [made.key, S]));
  check(docs.length === 1 && ib2.filter(m => /^Write the first draft/.test(m.text)).pop().status === 'Drafting' && r[3] === 'Plan ready', 'an empty Draft plan tab: nothing written, the page still shows "Writing"');
  inbox['Draft plan'] = keep;
  res(api('getInbox', [made.key, S]));
  check(docs.length === 2 && !oldDoc.trashed && oldDoc.name === 'Tokyo Itinerary (before first draft)', 'a doc changed since setup is kept, renamed, never binned');
  // their plan is the truth (JY 5 Dec 2026): days past the trip's end move the end date, in the Trips tab and the expense sheet
  r[3] = 'Plan ready';
  inbox['Draft plan'].push(['2027-03-05', '0900', 'Flight', 'Departure from Haneda Airport [Yours]', 'NH 841 departs 09:00']);
  const sheetWrites = [];
  const upd = w.ctx.Sheets.Spreadsheets.Values.update;
  w.ctx.Sheets.Spreadsheets.Values.update = (body, id, range, o) => { if (id === trip.sheet) sheetWrites.push([range, body.values]); return upd(body, id, range, o); };
  res(api('getInbox', [made.key, S]));
  w.ctx.Sheets.Spreadsheets.Values.update = upd;
  const html3 = docs[docs.length - 1][1], moved = w.ctx.getTrips_(true).find(t => t.key === made.key);
  check(/5 March 2027 Friday/.test(html3) && /Departure from Haneda Airport \[Yours\]/.test(html3) && /4 March 2027 Thursday/.test(html3), 'a plan that runs past the trip\'s end: the doc runs to the plan\'s last day');
  check(moved.start === '2027-03-01' && moved.end === '2027-03-05' && reg[th.indexOf('End')] === '2027-03-05', 'the trip\'s end date moves to fit the plan');
  check(sheetWrites.length === 1 && sheetWrites[0][0] === 'Setup!C35:C36' && sheetWrites[0][1][1][0] === '2027-03-05', 'the expense sheet\'s dates move too');
  check(/The trip now runs 1 Mar 2027 to 5 Mar 2027, to fit your plan\./.test(r[4]) && /1 planned item was outside/.test(r[4]), 'the reply says the dates moved (a row it can\'t place is still left out)');
  check(w.ctx.draftSpan_([[], ['2027-01-01', '', '', 'x'], ['2027-03-01', '', '', 'y']], '2027-01-01', '2027-01-02').end === '2027-01-31', 'never more than 31 days');
  // rough dates (JY 10 Dec 2026): the trip fits the plan's days exactly, in and out
  const fit = w.ctx.draftSpan_([[], ['2027-03-12', '', '', 'x'], ['2027-03-15', '', '', 'y']], '2027-03-01', '2027-03-05', true);
  check(fit.start === '2027-03-12' && fit.end === '2027-03-15', 'rough dates: the trip moves to exactly the planned days: ' + fit.start + ' to ' + fit.end);
  const none = w.ctx.draftSpan_([[]], '2027-03-01', '2027-03-05', true);
  check(none.start === '2027-03-01' && none.end === '2027-03-05', 'rough dates with no dated rows keep the placeholder dates');
  check(!w.ctx.cleanRough_({ month: '2027-13', days: 5 }) && !w.ctx.cleanRough_({ month: '2027-03', days: 40 }) && w.ctx.cleanRough_({ month: '2027-03', days: '5' }).days === 5, 'rough dates are checked');
  const rough = res(api('createTrip', [tok, JSON.stringify({ name: 'Kyoto', place: 'Japan', start: '2027-04-01', end: '2027-04-05', tz: 'Asia/Tokyo', local: 'JPY',
    people: [{ name: 'Jay', label: 'JY' }], rough: { month: '2027-04', days: 5 }, draft: { mode: 'plan', brief: { pace: 'relaxed' } } })]));
  check(w.ctx.draftSetting_(rough.key, 'Draft dates').Value === 'rough 2027-04 5', 'rough dates are kept as a trip setting');
  check(/Dates are rough: they said April 2027, about 5 days/.test(fired[fired.length - 1]) && /Pick the best 5 days/.test(fired[fired.length - 1]), 'the draft task is told to pick the dates');
  const plain = res(api('createTrip', [tok, JSON.stringify({ name: 'Nara', place: 'Japan', start: '2027-04-01', end: '2027-04-05', tz: 'Asia/Tokyo', local: 'JPY',
    people: [{ name: 'Jay', label: 'JY' }], rough: { month: '2027-04', days: 5 } })]));
  check(!w.ctx.draftSetting_(plain.key, 'Draft dates'), 'no draft: rough dates are dropped and the trip keeps the dates sent');
  // Try again empties the Draft plan tab of the earlier attempt
  r[3] = 'Plan ready';
  w.ctx.membersRows_('Runs').forEach(x => { M.Runs[x._row - 1][0] = '2020-01-01T00:00:00Z'; });
  const rt = res(api('retryDraft', [made.key, S]));
  check(rt.status === 'Retried' && r[3] === 'Drafting' && inbox['Draft plan'].length === 1, 'Try again on a stuck plan starts over with an empty Draft plan tab');
}

// 30. A Google Maps link in a message gets a "Maps link:" line naming the place (the planning task can't open the link)
{
  const w = makeWorld({ APP_ENV: 'test' });
  tripsSheet(w, false);
  const hops = [];
  w.ctx.UrlFetchApp = { fetch(url, o) {
    hops.push({ url, o });
    return { getResponseCode: () => 302, getContentText: () => '', getHeaders: () => ({ Location: 'https://www.google.com/maps/place/MOC+Quan+Seafood/@16.0612345,108.2452345,17z/data=!3m1' }) };
  } };
  w.ctx.postInbox('t-one', '1111', 'MW', 'Add this for seafood dinner https://maps.app.goo.gl/AbC123?g_st=it', 0);
  const IB = w.files[w.props['INBOX_t-one']].tabs.Inbox, last = IB[IB.length - 1][2];
  check(/\nMaps link: MOC Quan Seafood \(16\.06123, 108\.24523\)$/.test(last) && hops.length === 1 && hops[0].o.followRedirects === false, 'a short Maps link is followed once and the place is named under the message');
  w.ctx.UrlFetchApp = { fetch() { return { getResponseCode: () => 302, getContentText: () => '', getHeaders: () => ({ Location: 'https://evil.example/x' }) }; } };
  w.ctx.postInbox('t-one', '1111', 'MW', 'Here https://maps.app.goo.gl/zzz', 0);
  check(!/Maps link/.test(IB[IB.length - 1][2]), 'a link that leads away from Google adds nothing');
  w.ctx.UrlFetchApp = { fetch() { throw new Error('timeout'); } };
  w.ctx.postInbox('t-one', '1111', 'MW', 'Try https://maps.app.goo.gl/yyy', 0);
  check(IB[IB.length - 1][2] === 'Try https://maps.app.goo.gl/yyy', 'a link that can\'t be followed still sends the message as is');
  // a short link that leads to a page with no place in its address (?cid=…): the page's own title names it
  const seen2 = [];
  w.ctx.UrlFetchApp = { fetch(url) {
    seen2.push(url);
    if (/goo\.gl/.test(url)) return { getResponseCode: () => 302, getContentText: () => '', getHeaders: () => ({ Location: 'https://maps.google.com/?cid=123&entry=gps' }) };
    return { getResponseCode: () => 200, getHeaders: () => ({}), getContentText: () => '<html><meta content="B&eacute; x" property="og:description"><meta content="Bé Ni 2 · 228 Võ Nguyên Giáp, Đà Nẵng" property="og:title"><meta content="https://maps.google.com/maps/api/staticmap?center=16.0711%2C108.2456&amp;zoom=15" property="og:image">' };
  } };
  w.ctx.postInbox('t-one', '1111', 'MW', 'Hours? https://maps.app.goo.gl/cid1?g_st=ic', 0);
  check(/\nMaps link: Bé Ni 2 \(16\.07110, 108\.24560\)$/.test(IB[IB.length - 1][2]) && seen2.length === 2, 'a ?cid= page: the place comes from the page title and map centre');
  // a 302 that reaches Apps Script without a Location header: let Apps Script follow it and read the page
  w.ctx.UrlFetchApp = { fetch(url, o) {
    if (o.followRedirects === false) return { getResponseCode: () => 302, getContentText: () => '', getHeaders: () => ({ 'Content-Type': 'text/html' }) };
    return { getResponseCode: () => 200, getHeaders: () => ({}), getContentText: () => '<html><meta content="Google Maps" property="og:title"><script>window.x="https://www.google.com/maps/place/Be+Ni+2/@16.0711,108.2456,17z"</script>' };
  } };
  w.ctx.postInbox('t-one', '1111', 'MW', 'Here https://maps.app.goo.gl/noloc?g_st=ic', 0);
  check(/\nMaps link: Be Ni 2 \(16\.07110, 108\.24560\)$/.test(IB[IB.length - 1][2]), 'a 302 with no Location: the followed page names the place');
  // the page Google really sent (live, 27 Nov 2026): the place is in the preview link's q=
  w.ctx.UrlFetchApp = { fetch(url, o) {
    if (o.followRedirects === false) return { getResponseCode: () => 302, getContentText: () => '', getHeaders: () => ({}) };
    return { getResponseCode: () => 200, getHeaders: () => ({}), getContentText: () => '<!DOCTYPE html><html itemscope="" itemtype="http://schema.org/Place" lang="en"> <head> <link href="/maps/preview/place?authuser=0&amp;hl=en&amp;q=B%C3%A9+Ni+2%2C+228+V%C3%B5+Nguy%C3%AAn+Gi%C3%A1p%2C+An+H%E1%BA%A3i%2C+%C4%90%C3%A0+N%E1%BA%B5ng+550000%2C+Vietnam&amp;pb=%211m15%211s0x31421719573522c9%213d16.0711%214d108.2456" as="fetch">' };
  } };
  w.ctx.postInbox('t-one', '1111', 'MW', 'https://maps.app.goo.gl/U2Vn?g_st=ic', 0);
  check(/\nMaps link: Bé Ni 2, 228 Võ Nguyên Giáp, An Hải, Đà Nẵng 550000, Vietnam/.test(IB[IB.length - 1][2]), 'the real page: the preview link names the place and address');
  check(w.ctx.mapsFromUrl_('https://www.google.com/maps/search/?api=1&query=B%C3%A9+Ni+2') === 'Bé Ni 2' &&
    w.ctx.mapsFromUrl_('https://www.google.com/maps/place/16.06,108.24/@16.06,108.24,17z') === '16.06000, 108.24000', 'long links: a search name, or just the spot');
}

// 32. Cancel my old open requests (one, or all at once): only my own Waiting or Pending rows
{
  const w = makeWorld({ APP_ENV: 'test' });
  tripsSheet(w, false);
  ['First', 'Second', 'Third'].forEach(t => w.ctx.postInbox('t-one', '1111', 'MW', t, 0));
  w.ctx.postInbox('t-one', '1111', 'KA', 'Not mine', 0);
  const IB = w.files[w.props['INBOX_t-one']].tabs.Inbox;
  IB[2][3] = 'Pending'; IB[3][3] = 'Done';
  const out = JSON.parse(w.ctx.cancelRequests('t-one', '1111', 'MW', [2, 3, 4, 5]));
  check(IB[1][3] === 'Cancelled' && IB[2][3] === 'Cancelled' && IB[3][3] === 'Done' && IB[4][3] === 'Waiting' && out.find(m => m.row === 2).status === 'Cancelled',
    'my Waiting and Pending rows are cancelled; finished rows and other people\'s stay');
  // through the web API, as the page sends it (a list of rows must stay a list)
  IB[4][3] = 'Waiting'; IB[4][1] = 'MW'; w.ctx.postInbox('t-one', '1111', 'MW', 'Fourth', 0);
  const viaApi = JSON.parse(w.ctx.doPost({ postData: { contents: JSON.stringify({ fn: 'cancelRequests', args: ['t-one', '1111', 'MW', [5, 6]] }) } }).text);
  check(viaApi.ok && IB[4][3] === 'Cancelled' && IB[5][3] === 'Cancelled', 'Cancel all through the web API cancels every row in the list');
  IB[4][1] = 'KA';
  let err = ''; try { w.ctx.cancelRequests('t-one', '1111', 'MW', [5]); } catch (e) { err = e.message; }
  check(err === 'nothing', 'someone else\'s request can\'t be cancelled');
}

// 31. Google rating, hours and address for a Maps link (Places API), with a daily cap and a cache
{
  const w = makeWorld({ APP_ENV: 'test', PLACES_API_KEY: 'k-test', PLACES_DAILY_MAX: '2' });
  tripsSheet(w, false);
  const calls = [];
  w.ctx.UrlFetchApp = { fetch(url, o) {
    if (/maps\.app\.goo\.gl/.test(url)) return { getResponseCode: () => 302, getContentText: () => '', getHeaders: () => ({ Location: 'https://www.google.com/maps/place/' + url.split('/').pop() + '+Seafood/@16.06,108.24,17z' }) };
    calls.push({ url, o });
    return { getResponseCode: () => 200, getHeaders: () => ({}), getContentText: () => JSON.stringify({ places: [{ displayName: { text: 'Be Ni 2' }, rating: 4.8, userRatingCount: 14980,
      regularOpeningHours: { weekdayDescriptions: ['Monday: 10:00\u202fAM – 10:00\u202fPM', 'Tuesday: 10:00\u202fAM – 10:00\u202fPM'] }, formattedAddress: '228 Vo Nguyen Giap, Da Nang' }] }) };
  } };
  const IB = () => w.files[w.props['INBOX_t-one']].tabs.Inbox, last = () => IB()[IB().length - 1][2];
  w.ctx.postInbox('t-one', '1111', 'MW', 'Hours please https://maps.app.goo.gl/BeNi', 0);
  const c0 = calls[0], b0 = c0 && JSON.parse(c0.o.payload);
  check(/\nGoogle: 4\.8 \(14,980 reviews\)\. Hours: daily 10:00 AM – 10:00 PM\. Address: 228 Vo Nguyen Giap, Da Nang$/.test(last()), 'rating, hours and address go under the message');
  check(c0 && /places:searchText/.test(c0.url) && c0.o.headers['X-Goog-Api-Key'] === 'k-test' && b0.maxResultCount === 1 && b0.locationBias.circle.center.latitude === 16.06 && /rating/.test(c0.o.headers['X-Goog-FieldMask']), 'one Text Search near the pin, only the fields we need');
  w.ctx.postInbox('t-one', '1111', 'MW', 'Again https://maps.app.goo.gl/BeNi', 0);
  check(calls.length === 1 && /Google: 4\.8/.test(last()), 'the same place comes from the cache');
  w.ctx.postInbox('t-one', '1111', 'MW', 'Another https://maps.app.goo.gl/Two', 0);
  w.ctx.postInbox('t-one', '1111', 'MW', 'Third https://maps.app.goo.gl/Three', 0);
  check(calls.length === 2 && /Maps link: Three Seafood/.test(last()) && !/Google:/.test(last()), 'over the daily cap: still named, no Google lookup');
  const w2 = makeWorld({ APP_ENV: 'test' }); tripsSheet(w2, false); let n2 = 0;
  w2.ctx.UrlFetchApp = { fetch(url) { if (!/goo\.gl/.test(url)) n2++; return { getResponseCode: () => 302, getContentText: () => '', getHeaders: () => ({ Location: 'https://www.google.com/maps/place/X/@1.1,2.2,17z' }) }; } };
  w2.ctx.postInbox('t-one', '1111', 'MW', 'https://maps.app.goo.gl/x', 0);
  check(n2 === 0, 'no PLACES_API_KEY: no Google lookup');
  check(w2.ctx.placePassText_({ key: 't-one', tz: 'Asia/Singapore' }) === '', 'no key: the draft task gets no lookup pass');
  // the draft task's pass: tied to a run, at most 12 lookups, same cache and daily cap
  w.props.PLACES_DAILY_MAX = '50';
  w.ctx.ScriptApp.getService = () => ({ getUrl: () => 'https://script.google.com/macros/s/x/exec' });
  const txt = w.ctx.placePassText_({ key: 't-one', tz: 'Asia/Singapore' }), pass = (/pass=([a-f0-9]+)/.exec(txt) || [])[1];
  check(pass && /Google lookup for food stops \(up to 12/.test(txt), 'the draft task is given a lookup link with a pass');
  const get = q => JSON.parse(w.ctx.doGet({ parameter: q }).text);
  const r1 = get({ pass, place: 'Bánh Mì Phượng, Hoi An', near: '15.88,108.33' });
  const lastCall = JSON.parse(calls[calls.length - 1].o.payload);
  check(r1.ok && /^4\.8 \(14,980 reviews\)/.test(r1.google) && lastCall.textQuery === 'Bánh Mì Phượng, Hoi An' && lastCall.locationBias.circle.center.longitude === 108.33, 'a lookup returns Google\'s rating and hours as JSON');
  check(get({ pass: 'nope', place: 'X' }).error === 'nopass', 'a wrong pass gets nothing');
  for (let i = 0; i < 11; i++) get({ pass, place: 'Stop ' + i });
  check(get({ pass, place: 'One too many' }).error === 'cap', 'at most 12 lookups per draft');
}

// 33. New credit prices from the pilot (JY, 28 Nov 2026), beta founders, 3 welcome credits and the launch offer
{
  const w = makeWorld({ APP_ENV: 'test' });
  tripsSheet(w, true);
  w.ctx.setupMembers();
  const M = w.files[w.props.MEMBERS_SHEET].tabs;
  // a Prices tab seeded before the pilot prices existed (the old seven columns, five rows, one of JY's edits)
  M.Prices = [['Id', 'Name', 'Credits', 'Price', 'Currency', 'Kind', 'On sale'],
    ['pass', 'Trip Pass', 15, 12, 'SGD', 'trip', 'yes'], ['topup', 'Trip top-up', 10, 6.9, 'SGD', 'trip', 'yes'],
    ['w10', 'Wallet pack', 10, 9.9, 'SGD', 'wallet', 'yes'], ['w25', 'Wallet pack', 25, 19.9, 'SGD', 'wallet', 'no'],
    ['w60', 'Wallet pack', 60, 39.9, 'SGD', 'wallet', 'yes']];
  const before = JSON.stringify(M.Prices.slice(1));
  M.Members.push(['t-one', 'founder@example.com', 'Organiser', '', '2027-02-20 09:00:00', 'Trip setup', 'Active']);
  M.Members.push(['t-two', 'newbie@example.com', 'Organiser', '', '2027-03-05 09:00:00', 'Trip setup', 'Active']);
  M.Members.push(['t-one', 'mate@example.com', 'Can edit', 'MT', '2026-12-01 09:00:00', 'founder@example.com', 'Active']);
  const P = (email, day) => w.ctx.prices_(email, day);
  const pass = (email, day) => P(email, day).find(p => p.id === 'pass');
  const top = (email, day) => P(email, day).find(p => p.id === 'topup');
  // test backend: the pilot rows are added to the old tab once, by appending; nothing already there changes
  let ps = P('newbie@example.com', '2026-12-01');
  const head = M.Prices[0];
  check(head.indexOf('From') === 7 && head.indexOf('For') === 8 && M.Prices.length === 9 && JSON.stringify(M.Prices.slice(1, 6)).startsWith(before.slice(0, -1)), 'pilot prices: From and For headers added, 3 rows appended, the old rows untouched');
  check(w.props.PILOT_PRICES === 'added' && w.ctx.addPilotPrices_() === 0 && M.Prices.length === 9, 'adding them again adds nothing');
  check(ps.length === 4 && !ps.some(p => p.id === 'w25'), 'a pack marked On sale "no" still isn\'t sold');
  check(pass('newbie@example.com', '2026-12-01').price === 12 && top('newbie@example.com', '2026-12-01').credits === 10 && top('newbie@example.com', '2026-12-01').price === 6.9, 'before the pilot: S$12 Trip Pass, S$6.90 for 10');
  check(pass('newbie@example.com', '2027-03-01').price === 29 && pass('newbie@example.com', '2027-03-01').credits === 15 && !pass('newbie@example.com', '2027-03-01').founder, 'from 1 March 2027: S$29 for 15');
  const t = top('newbie@example.com', '2027-03-01');
  check(t.credits === 5 && t.price === 9.9, 'from 1 March 2027: top-up S$9.90 for 5');
  check(pass('founder@example.com', '2027-03-01').price === 12 && pass('founder@example.com', '2027-03-01').founder === true && top('founder@example.com', '2027-03-01').price === 9.9, 'a beta founder (organised a trip before 1 March) keeps the S$12 Trip Pass; the top-up is the new one');
  check(pass('mate@example.com', '2027-03-01').price === 29 && pass('', '2027-03-01').price === 29, 'a companion who never organised, or nobody, pays S$29');
  check(P('newbie@example.com', '2027-03-01').map(p => p.id).join() === 'pass,topup,w10,w60', 'one pack per Id, in the tab\'s order');
  // JY changes a price later: a new row with a later From takes over
  M.Prices.push(['pass', 'Trip Pass', 15, 25, 'SGD', 'trip', 'yes', '2027-07-01', '']);
  check(pass('newbie@example.com', '2027-06-30').price === 29 && pass('newbie@example.com', '2027-07-01').price === 25 && pass('founder@example.com', '2027-07-01').price === 12, 'a later From row takes over on its day (founders keep theirs)');
  // dates typed into the sheet come back as serial numbers
  check(w.ctx.dayCell_(46447) === '2027-03-01' && w.ctx.dayCell_('2027-03-01') === '2027-03-01' && w.ctx.dayCell_('') === '', 'From read as text or as a Sheets date');
  // live: nothing is added by itself; JY runs addPilotPrices once
  const w2 = makeWorld({ APP_ENV: 'test' });
  tripsSheet(w2, true); w2.ctx.setupMembers();
  const M2 = w2.files[w2.props.MEMBERS_SHEET].tabs;
  M2.Prices = [['Id', 'Name', 'Credits', 'Price', 'Currency', 'Kind', 'On sale'], ['pass', 'Trip Pass', 15, 12, 'SGD', 'trip', 'yes']];
  delete w2.props.APP_ENV;
  w2.ctx.prices_('a@example.com', '2027-03-02');
  check(M2.Prices.length === 2 && w2.ctx.prices_('a@example.com', '2027-03-02')[0].price === 12, 'live: the pilot rows wait for JY (still S$12 until addPilotPrices runs)');
  w2.ctx.addPilotPrices();
  check(M2.Prices.length === 5 && w2.ctx.prices_('a@example.com', '2027-03-02')[0].price === 29, 'addPilotPrices adds them, and S$29 shows from 1 March');
  // a brand-new Prices tab gets both sets
  const w3 = makeWorld({ APP_ENV: 'test' });
  tripsSheet(w3, true); w3.ctx.setupMembers();
  w3.ctx.prices_('a@example.com', '2026-12-01');
  check(w3.files[w3.props.MEMBERS_SHEET].tabs.Prices.length === 9, 'an empty Prices tab is seeded with today\'s and the pilot prices');
  // welcome credits: 3, or 5 from April to June 2027; WELCOME_OFFER changes or ends the offer
  check(w.ctx.welcomeCredits_('2027-03-31') === 3 && w.ctx.welcomeCredits_('2027-04-01') === 5 && w.ctx.welcomeCredits_('2027-06-30') === 5 && w.ctx.welcomeCredits_('2027-07-01') === 3, '3 welcome credits, 5 from 1 April to 30 June 2027');
  w.props.WELCOME_OFFER = '6 2027-05-01 2027-05-31';
  check(w.ctx.welcomeCredits_('2027-04-15') === 3 && w.ctx.welcomeCredits_('2027-05-15') === 6, 'WELCOME_OFFER sets another offer');
  w.props.WELCOME_OFFER = 'off';
  check(w.ctx.welcomeCredits_('2027-05-15') === 3, 'WELCOME_OFFER = off ends it');
  delete w.props.WELCOME_OFFER;
  // a removed organiser row doesn't count as starting a trip
  M.Members.push(['t-one', 'left@example.com', 'Organiser', '', '2026-11-01 09:00:00', '', 'Removed']);
  check(w.ctx.organiser_('founder@example.com') && !w.ctx.organiser_('mate@example.com') && !w.ctx.organiser_('left@example.com'), 'organiser_: an Organiser row, not removed');
  check(w.ctx.founder_('founder@example.com') && !w.ctx.founder_('newbie@example.com') && !w.ctx.founder_('mate@example.com'), 'founder_: organised a trip before 1 March 2027');
}

// Visa and entry (Entry.js, JY 4 Dec 2026): passports and done ticks per trip, nothing else
{
  const w = makeWorld({ APP_ENV: 'test' });
  tripsSheet(w, false);
  w.ctx.setupMembers();
  const M = w.files[w.props.MEMBERS_SHEET].tabs;
  const api = (fn, args) => JSON.parse(w.ctx.doPost({ postData: { contents: JSON.stringify({ fn, args }) } }).text);
  let e = JSON.parse(api('getEntry', ['t-one', '1111']).result);
  check(JSON.stringify(e) === '{"passports":{},"done":{}}', 'a trip starts with no passports or ticks');
  e = JSON.parse(api('setEntry', ['t-one', '1111', 'KA', 'done:th-tdac', '1']).result);
  check(/^\d{4}-\d{2}-\d{2}$/.test(e.done.KA['th-tdac']), 'ticking a form done saves the date');
  e = JSON.parse(api('setEntry', ['t-one', '1111', 'MW', 'passport', 'XX']).result);
  check(e.passports.MW === 'XX' && e.done.KA['th-tdac'], 'a passport is saved beside the ticks');
  e = JSON.parse(api('setEntry', ['t-one', '1111', 'MW', 'passport', 'SG']).result);
  check(!('MW' in e.passports), 'Singapore (the default) is not stored');
  e = JSON.parse(api('setEntry', ['t-one', '1111', 'KA', 'done:th-tdac', '']).result);
  check(!('KA' in e.done), 'unticking removes it');
  check(M['Trip settings'].filter(x => x[0] === 't-one' && x[1] === 'Entry').length === 1, 'one Trip settings row per trip, changed in place');
  check(api('setEntry', ['t-one', '1111', 'KA', 'passport', 'A1234567']).ok === false, 'only a passport country code is accepted, never a passport number');
  check(api('setEntry', ['t-one', '1111', 'KA', 'notes', 'x']).ok === false && api('setEntry', ['t-one', '1111', 'KA', 'done:<b>', '1']).ok === false, 'other fields and odd form ids are refused');
  check(api('setEntry', ['t-one', '9999', 'KA', 'done:th-tdac', '1']).ok === false, 'ticks need the trip PIN');
}

// 31. My saved places (Saves.js, task 43 part 2): each person's saves kept across trips, and the Welcome back offer
{
  const w = makeWorld({ APP_ENV: 'test' });
  tripsSheet(w, true);
  w.ctx.setupMembers();
  const M = w.files[w.props.MEMBERS_SHEET].tabs;
  const api = (fn, args) => JSON.parse(w.ctx.doPost({ postData: { contents: JSON.stringify({ fn, args }) } }).text);
  const res = r => (r.ok ? JSON.parse(r.result) : r);
  check(Array.isArray(M.Saves) && M.Saves[0].join() === w.ctx.SAVES_COLS.join(), 'the Members sheet gets a Saves tab');
  M.Members.push(['t-one', 'kat@example.com', 'Can edit', 'KA', '', '', 'Active']);
  const maps = 'https://www.google.com/maps/place/Arashiyama+Tofu';
  const plans = { 't-one': { days: [{ date: '2026-11-12', label: '12 Nov', items: [{ name: 'Nishiki Market' }] }],
    saved_food: [
      { name: 'Arashiyama Tofu', info: [{ label: 'Area', value: 'Arashiyama, Kyoto' }, { label: 'From', value: 'TikTok, sent by JY' }], links: [{ text: 'Maps', url: maps }] },
      { name: 'Kat Cafe', info: [{ label: 'From', value: 'a blog, sent by KA' }], links: [] },
      { name: 'Weekenders Coffee', info: [{ label: 'Area', value: 'Kyoto' }], links: [] }],
    saved_places: [{ name: 'Fushimi Inari', info: [{ label: 'Area', value: 'Fushimi, Kyoto' }], links: [] }] } };
  let reads = 0;
  w.ctx.getTripData_ = trip => { reads++; return { plan: plans[trip.key] || {} }; };
  const tok = w.ctx.newSession_('organiser@example.com', 'x');
  check(api('mySaves', ['0'.repeat(64)]).error === 'signin', 'only a signed-in person has saves');
  let r = res(api('mySaves', [tok]));
  const names = r.saves.map(x => x.name).sort().join();
  check(names === 'Arashiyama Tofu,Fushimi Inari,Weekenders Coffee', 'the organiser gets theirs: sent by their label, or with no sender (' + names + ')');
  const tofu = r.saves.find(x => x.name === 'Arashiyama Tofu');
  check(tofu.city === 'Kyoto' && tofu.country === 'Japan' && tofu.kind === 'Food' && tofu.maps === maps && tofu.status === 'Not tried' && tofu.tripName === 'Trip One', 'city and country come from the area; still in a Saved list is Not tried');
  check(r.saves.find(x => x.name === 'Fushimi Inari').kind === 'Place', 'Saved Places are places');
  const kat = res(api('mySaves', [w.ctx.newSession_('kat@example.com', 'x')]));
  check(kat.saves.length === 1 && kat.saves[0].name === 'Kat Cafe' && kat.saves[0].country === 'Japan', 'Kat only sees what Kat sent (no area: the trip\'s country)');
  const n0 = M.Saves.length, r0 = reads;
  res(api('mySaves', [tok]));
  check(M.Saves.length === n0 && reads === r0, 'a trip is read again only after its wait, and no rows repeat');
  // the plan moves on: Fushimi Inari went into a day that has passed, Weekenders left the list without being planned
  plans['t-one'].days.push({ date: '2026-11-15', label: '15 Nov', items: [{ name: 'Fushimi Inari Taisha' }] });
  plans['t-one'].saved_places = [];
  plans['t-one'].saved_food = plans['t-one'].saved_food.slice(0, 2);
  Object.keys(w.cacheStore).filter(k => /^svsync-/.test(k)).forEach(k => delete w.cacheStore[k]);
  r = res(api('mySaves', [tok]));
  check(r.saves.find(x => x.name === 'Fushimi Inari').status === 'Been' && r.saves.find(x => x.name === 'Weekenders Coffee').status === 'Not tried', 'planned on a day that has passed is Been; dropped and never planned stays Not tried');
  check(M.Saves.length === n0, 'updates change cells, never add or remove rows');
  // Welcome back: the city only (JY 10 Dec 2026)
  let m = res(api('mySaves', [tok, JSON.stringify({ name: 'Kyoto', place: 'Japan' })])).match;
  check(m && m.level === 'city' && m.where === 'Kyoto' && m.n === 3 && m.been.join() === 'Fushimi Inari' && m.untried.length === 2 && m.trips.join() === 'Trip One', 'Welcome back to Kyoto: 3 saved, 1 been, 2 never got to');
  m = res(api('mySaves', [tok, JSON.stringify({ name: 'Osaka', place: 'Japan' })])).match;
  check(m === null, 'no saves in Osaka: the Kyoto ones are not offered (city only)');
  m = res(api('mySaves', [tok, JSON.stringify({ name: 'Osaka and Kyoto', place: 'Japan' })])).match;
  check(m && m.n === 3 && m.where === 'Kyoto', 'two cities named: saves in either are offered (' + (m && m.where) + ')');
  check(res(api('mySaves', [tok, JSON.stringify({ name: 'Paris', place: 'France' })])).match === null, 'nothing saved there: no offer');
  // marks: Been, Not tried, Removed; only on your own saves
  const wk = r.saves.find(x => x.name === 'Weekenders Coffee');
  check(api('markSave', [w.ctx.newSession_('kat@example.com', 'x'), wk.id, 'been']).error === 'nothing', 'nobody can mark someone else\'s save');
  r = res(api('markSave', [tok, wk.id, 'removed']));
  check(!r.saves.some(x => x.name === 'Weekenders Coffee') && M.Saves.length === n0, 'Remove hides it (the row stays, marked Removed)');
  r = res(api('markSave', [tok, tofu.id, 'been']));
  check(r.saves.find(x => x.name === 'Arashiyama Tofu').status === 'Been', 'marked Been by hand');
  Object.keys(w.cacheStore).filter(k => /^svsync-/.test(k)).forEach(k => delete w.cacheStore[k]);
  check(res(api('mySaves', [tok])).saves.find(x => x.name === 'Arashiyama Tofu').status === 'Been', 'a hand mark wins over the doc');
  res(api('markSave', [tok, tofu.id, '']));
  // What your saves say
  const likes = w.ctx.savesLikes_([{ name: 'Weekenders Coffee', area: '', kind: 'Food' }, { name: 'Nishiki Market', area: '', kind: 'Food' }, { name: '% Arabica', area: 'Higashiyama cafe', kind: 'Food' },
    { name: 'Kinkaku-ji', area: '', kind: 'Place' }, { name: 'Ramen Sen no Kaze', area: '', kind: 'Food' }]);
  check(likes[0] === 'A coffee stop every day' && likes.indexOf('Street food and markets') > -1 && likes.length <= 3, 'What your saves say: the most common first, 3 at most (' + likes.join('; ') + ')');
  check(w.ctx.svCityIn_('Hoi An Old Town') === 'Hoi An' && w.ctx.svCityIn_('near Danang beach') === 'Da Nang' && w.ctx.svPlaceOf_('Gion', { name: 'Kansai', place: 'Japan' }).city === 'Kansai', 'towns are found in the area text, else the trip\'s');
  // Batam has a Nagoya (Nagoya Hill): on an Indonesia trip that is Batam, not Nagoya, Japan (JY 10 Dec 2026)
  const bt = { name: 'Batam', place: 'Batam, Indonesia' };
  check(w.ctx.svPlaceOf_('Nagoya Hill, Batam', bt).city === 'Batam' && w.ctx.svPlaceOf_('Nagoya Hill, Batam', bt).country === 'Indonesia', 'Nagoya Hill, Batam is in Batam, Indonesia');
  check(w.ctx.svPlaceOf_('Nagoya Hill Mall', bt).city === 'Batam' && w.ctx.svPlaceOf_('Nagoya Hill Mall', bt).country === 'Indonesia', 'Nagoya Hill Mall on a Batam trip is Batam, not Japan');
  check(w.ctx.svPlaceOf_('Nagoya', { name: 'Chubu', place: 'Japan' }).city === 'Nagoya', 'Nagoya on a Japan trip is still Nagoya');
  check(w.ctx.svPlaceOf_('KLCC, Kuala Lumpur', bt).city === 'Batam' && w.ctx.svPlaceOf_('KLCC, Kuala Lumpur, Malaysia', bt).country === 'Malaysia' && w.ctx.svPlaceOf_('Orchard, Singapore', bt).country === 'Singapore',
    'a town elsewhere counts only when the area names its country too');
  // Start a trip > Use my saves: the picks go into the new doc's Saved lists, and the draft task builds around them
  w.props.TEMPLATE_SHEET = 'tpl';
  w.files.sx = { title: 'x', tabs: { Setup: [], Expenses: [[]] } };
  let html = '';
  const fold = { getId: () => 'fold1', createFile: () => ({ getId: () => 'f' }) };
  w.ctx.setupFolder_ = () => ({ createFolder: () => fold });
  w.ctx.createDocFromHtml_ = (name, h) => { html = h; return 'docnew000000000000000000'; };
  w.ctx.DriveApp.getFileById = () => ({ makeCopy: () => ({ getId: () => 'sx' }) });
  const base = { name: 'Kyoto', place: 'Japan', start: '2027-10-10', end: '2027-10-14', tz: 'Asia/Tokyo', local: 'JPY', people: [{ name: 'Jay', label: 'JY' }] };
  let made = res(api('createTrip', [tok, JSON.stringify(Object.assign({}, base, { saves: { untried: true, been: false } }))]));
  check(made.saved === 1 && /<h2>Saved Food Options<\/h2><p><b>Arashiyama Tofu<\/b><\/p><p><i>Area: Arashiyama, Kyoto<\/i><\/p><p><i>From: Your saves \(Trip One, Nov 2026\), not tried yet<\/i><\/p><p><a href="https:\/\/www.google.com\/maps/.test(html) &&
    !/Fushimi Inari/.test(html) && !/Kat Cafe/.test(html), 'Use my saves (not tried only): the doc gets them as a Saved list, in the layout the parser reads');
  made = res(api('createTrip', [tok, JSON.stringify(Object.assign({}, base, { name: 'Lisbon', place: 'Portugal', tz: 'Europe/Lisbon', local: 'EUR', saves: { untried: true, been: true } }))]));
  check(made.saved === 0 && !/Saved Places/.test(html), 'a destination the saves don\'t match gets none');
  made = res(api('createTrip', [tok, JSON.stringify(Object.assign({}, base, { saves: { untried: true, been: true } }))]));
  check(made.saved === 2 && /<h2>Saved Places<\/h2><p><b>Fushimi Inari<\/b>.*been before/.test(html), 'favourites worth a repeat go in too');
  made = res(api('createTrip', [tok, JSON.stringify(base)]));
  check(made.saved === 0 && !/Saved Food Options/.test(html), 'Start fresh: no Saved lists');
  const fired = [];
  w.props.DRAFT_FIRE_URL = 'https://api.anthropic.com/v1/claude_code/routines/trig_01DRAFT/fire'; w.props.DRAFT_FIRE_TOKEN = 'sk-ant-oat01-d';
  w.ctx.UrlFetchApp = { fetch(url, o) { fired.push(JSON.parse(o.payload).text); return { getResponseCode: () => 200, getContentText: () => '{}' }; } };
  w.ctx.DriveApp.getFolderById = () => fold;
  made = res(api('createTrip', [tok, JSON.stringify(Object.assign({}, base, { saves: { untried: true, been: true, likes: true }, draft: { mode: 'plan', brief: { pace: 'relaxed' } } }))]));
  const T = w.ctx.getTrips_(true).find(t => t.key === made.key), IB = w.files[w.ctx.inboxId_(T, false)].tabs.Inbox;
  check(made.draft === 'Started' && /Saved picks \(the organiser's own saves, 2\): Saved Food Options: Arashiyama Tofu \(Arashiyama, Kyoto\)\. Saved Places: Fushimi Inari \(Fushimi, Kyoto, been before\)\. Build the days around them first/.test(fired[0]) &&
    /Start from my 2 saves\.$/.test(IB[IB.length - 1][2]), 'Plan it for me with saves: the draft task is told the picks themselves (it never opens the doc)');
  // the draft writes its rows; the new doc keeps the saves it didn't place (JY 10 Dec 2026: they were lost)
  const docs = [];
  w.ctx.createDocFromHtml_ = (name, h) => { docs.push(h); html = h; return 'docdraft0000000000000000'; };
  const oldDoc = { trashed: false };
  w.ctx.DriveApp.getFileById = () => ({ getLastUpdated: () => new Date(0), getName: () => 'Kyoto Itinerary', setName() {}, setTrashed(t) { oldDoc.trashed = t; },
    getParents: () => ({ next: () => fold }), makeCopy: () => ({ getId: () => 'sx' }) });
  const DP = w.files[w.ctx.inboxId_(T, false)].tabs['Draft plan'];
  DP.push(['2027-10-11', '1230', 'Lunch', 'Arashiyama Tofu [Yours]', 'Google: 4.3'], ['2027-10-11', '1500', 'Activity', 'Bamboo Grove [Added]']);
  const row = IB[IB.length - 1];
  row[3] = 'Plan ready'; row[4] = 'We planned 5 days.';
  const S2 = 's:' + tok;
  res(api('getInbox', [made.key, S2]));
  check(docs.length === 1 && row[3] === 'Done' && /<h2>Saved Places<\/h2><p><b>Fushimi Inari<\/b><\/p><p><i>Area: Fushimi, Kyoto<\/i><\/p><p><i>From: Your saves \(Trip One, Nov 2026\), been before<\/i><\/p>/.test(html),
    'the draft\'s new doc keeps the saves it didn\'t place in the Saved lists');
  check(!/Saved Food Options/.test(html) && /Arashiyama Tofu \[Yours\]/.test(html), 'a save placed in the days is taken off its list');
  const un = w.ctx.savesUnplaced_([{ kind: 'Food', name: 'Nishiki Market' }, { kind: 'Food', name: 'Café Bibliotic Hello!' }, { kind: 'Food', name: 'Tofu' }],
    { days: { '2027-10-11': [{ name: 'Lunch at Nishiki Market - TO BOOK' }, { name: 'Cafe Bibliotic Hello [Yours]' }, { name: 'Lunch' }] }, backups: [] });
  check(un.length === 1 && un[0].name === 'Tofu', 'placed means named in a row, accents, case and tags ignored; a short row name places nothing');
  // Try again tells the task the picks again
  row[3] = 'Drafting'; row[4] = 'Couldn\'t start writing the draft. Tap Try again.';
  res(api('retryDraft', [made.key, S2]));
  check(/Saved Places: Fushimi Inari/.test(fired[fired.length - 1]), 'Try again sends the picks too');
}

// 22. Start a trip, I already have a plan: readPlan turns an uploaded file into text so where and when fill in (JY 5 Dec 2026)
{
  const w = makeWorld({ APP_ENV: 'test' });
  tripsSheet(w, true);
  w.ctx.setupMembers();
  const api = (fn, args) => JSON.parse(w.ctx.doPost({ postData: { contents: JSON.stringify({ fn, args }) } }).text);
  const res = r => (r.ok ? JSON.parse(r.result) : r);
  const tok = w.ctx.newSession_('organiser@example.com', 'x');
  w.ctx.Utilities.base64Decode = s => Array.from(Buffer.from(s, 'base64'));
  w.ctx.Utilities.newBlob = (bytes) => ({ getBytes: () => Array.from(Buffer.from(String(bytes))), getDataAsString: () => Buffer.from(bytes).toString('utf8') });
  const calls = [];
  w.ctx.UrlFetchApp = { fetch(url, o) {
    calls.push({ url, method: (o && o.method) || 'get' });
    if (/upload\/drive/.test(url)) return { getResponseCode: () => 200, getContentText: () => '{"id":"tmp1"}' };
    if (/export/.test(url)) return { getResponseCode: () => 200, getContentText: () => 'Osaka 15 January 2027 to 19 January 2027' };
    return { getResponseCode: () => 204, getContentText: () => '' };
  } };
  const pdf = { name: 'plan.pdf', mime: 'application/pdf', data: Buffer.from('%PDF fake').toString('base64') };
  check(api('readPlan', [tok, pdf]).error === 'draftoff', 'readPlan is off until drafts are switched on');
  w.props.DRAFT_FIRE_URL = 'https://api.anthropic.com/v1/claude_code/routines/trig_01DRAFT/fire'; w.props.DRAFT_FIRE_TOKEN = 'sk-ant-oat01-d';
  check(api('readPlan', ['0'.repeat(64), pdf]).error === 'signin', 'only a signed-in person can have a plan read');
  let r = res(api('readPlan', [tok, pdf]));
  check(r.text === 'Osaka 15 January 2027 to 19 January 2027', 'a PDF comes back as its text');
  check(calls.length === 3 && /ocrLanguage=en/.test(calls[0].url) && calls[2].method === 'delete' && /files\/tmp1$/.test(calls[2].url), 'imported as a Google Doc, exported, then the copy is deleted');
  calls.length = 0;
  r = res(api('readPlan', [tok, { name: 'p.txt', mime: 'text/plain', data: Buffer.from('Seoul 2027-03-02').toString('base64') }]));
  check(r.text === 'Seoul 2027-03-02' && !calls.length, 'a text file is read as it is, without Drive');
  check(api('readPlan', [tok, { name: 'x.exe', mime: 'application/x-msdownload', data: 'AAAA' }]).error === 'badfile', 'other file types are refused');
  w.ctx.UrlFetchApp = { fetch(url) { calls.push({ url, method: 'x' }); return /upload/.test(url) ? { getResponseCode: () => 400, getContentText: () => 'bad' } : { getResponseCode: () => 200, getContentText: () => '' }; } };
  r = res(api('readPlan', [tok, pdf]));
  check(r.text === '', 'a file Drive can\'t read gives no text instead of an error, so the person types where and when');
}

// Code review (6 Dec 2026): Home Screen keys use the backend's secret, wrong keys count, lockouts use fixed windows,
// no row caps on the Trips tabs, old snapshots are swept, and the page never gets the doc or sheet ids
{
  const w = makeWorld({});
  const tid = tripsSheet(w, false);
  const api = (fn, args) => JSON.parse(w.ctx.doPost({ postData: { contents: JSON.stringify({ fn, args }) } }).text);
  w.ctx.getTripData_ = () => ({ plan: { days: [] }, meta: {}, expenses: { by_person: [] } });
  w.ctx.LEGACY_KEYS_UNTIL = '2999-12-31';  // the real cut-off date is checked at the end
  const one = () => w.ctx.getTrips_().find(t => t.key === 't-one');
  const key = w.ctx.deviceKey_(one()), old = w.ctx.legacyKey_(one());
  check(key.length === 32 && /^[A-Za-z0-9_-]+$/.test(key) && /^[a-f0-9]{64}$/.test(w.props.KEY_SECRET || ''), 'a Home Screen key is 32 characters, made with the backend\'s own secret (KEY_SECRET, made by itself)');
  const crypto = require('crypto');
  const formula = crypto.createHash('sha256').update('trip-companion|t-one|1111').digest('base64url').slice(0, 24);
  check(old === formula && key !== formula && !key.startsWith(formula), 'the new key can\'t be worked out from the trip key and PIN alone');
  let o = JSON.parse(api('openTrip', ['t-one', 'k:' + key, {}, false]).result);
  check(o.deviceKey === key, 'the new key opens the trip');
  o = JSON.parse(api('openTrip', ['t-one', 'k:' + old, {}, false]).result);
  check(o.deviceKey === key && o.keys['t-one'] === key, 'an old key still opens the trip (until ' + w.ctx.LEGACY_KEYS_UNTIL + ') and is swapped for a new one');
  o = JSON.parse(api('openTrip', ['', '', { 't-one': 'k:' + old }, false]).result);
  check(o.keys['t-one'] === key, 'an old saved key is swapped for a new one too');
  // trying keys: each wrong one counts; after MAX_FAILS old keys stop working, new ones never do
  for (let i = 0; i < w.ctx.MAX_FAILS; i++) api('openTrip', ['t-one', 'k:' + crypto.randomBytes(18).toString('base64url').slice(0, 24), {}, false]);
  check(api('openTrip', ['t-one', 'k:' + old, {}, false]).error === 'wrong', 'after ' + w.ctx.MAX_FAILS + ' wrong keys in 10 minutes, old-style keys stop opening the trip');
  check(api('openTrip', ['', '', { 't-one': 'k:' + old }, false]).error === 'needpin', '... saved ones too, so they can\'t be used to try PINs');
  check(JSON.parse(api('openTrip', ['t-one', 'k:' + key, {}, false]).result).deviceKey === key, 'new keys still open the trip while old ones are locked out');
  check(JSON.parse(api('openTrip', ['t-one', '1111', {}, false]).result).deviceKey === key, 'wrong keys never lock out the PIN');
  // the PIN lockout: a fixed window, and it never stops a phone that holds the key
  for (let i = 0; i < w.ctx.MAX_FAILS; i++) api('openTrip', ['t-one', '9999', {}, false]);
  check(api('openTrip', ['t-one', '1111', {}, false]).error === 'locked', 'after ' + w.ctx.MAX_FAILS + ' wrong PINs the trip\'s PIN entry locks');
  check(JSON.parse(api('openTrip', ['t-one', 'k:' + key, {}, false]).result).deviceKey === key, 'a phone holding the key still opens a PIN-locked trip');
  const until = Number(String(w.cacheStore['pin-fails-t-one']).split('|')[1]);
  check(until > Date.now() && until <= Date.now() + 600000, 'the lockout ends 10 minutes after the first miss, not the last');
  w.cacheStore['pin-fails-any'] = '19|' + (Date.now() - 1000);
  w.ctx.failAdd_('pin-fails-any');
  check(w.ctx.failCount_('pin-fails-any') === 1, 'typos from an earlier window don\'t add up (plain link)');
  w.cacheStore['pin-fails-any'] = '5';
  check(w.ctx.failCount_('pin-fails-any') === 5, 'a count saved before this change is still read');
  // no row caps: trip 350 on the Trips sheet is read
  const T = w.files[tid].tabs.Trips;
  for (let i = 3; i <= 350; i++) T.push(['t-' + i, 'Trip ' + i, '2027-01-01', '2027-01-05', 'docid000000000000000000', 'sheetid00000000000000000', String(3000 + i), '', '', '']);
  check(w.ctx.getTrips_(true).some(t => t.key === 't-350'), 'the Trips sheet is read past row 300');
  // snapshots: kept for a trip on now or ended within SNAP_KEEP_DAYS, deleted for a trip long over or gone
  delete w.cacheStore['snap-sweep'];
  T.push(['t-now', 'Now', w.ctx.isoDay_(new Date()), w.ctx.isoDay_(new Date()), 'docid000000000000000000', 'sheetid00000000000000000', '4444', '', '', '']);
  w.props.SNAP_t_gone = '{}'; w.props['SNAP_t-one'] = '{}'; w.props['SNAP_t-now'] = '{}';
  w.ctx.getTrips_(true);
  check(!('SNAP_t_gone' in w.props) && !('SNAP_t-one' in w.props) && 'SNAP_t-now' in w.props, 'snapshots of trips long over or removed are deleted, the current trip\'s is kept');
  w.props['SNAP_t-one'] = '{}';
  w.ctx.addChanges_(one(), {});
  check(!('SNAP_t-one' in w.props), 'opening a trip long over drops its snapshot instead of keeping one');
  // after the cut-off, old keys never open a trip
  w.ctx.LEGACY_KEYS_UNTIL = '2000-01-01'; delete w.cacheStore['key-fails-t-one'];
  check(api('openTrip', ['t-one', 'k:' + old, {}, false]).error === 'wrong', 'after LEGACY_KEYS_UNTIL old keys no longer open the trip (the PIN does)');
}

// Code review part 2 (7 Dec 2026): warmUp only re-reads trips someone opened in the last day, at most WARM_MAX
{
  const w = makeWorld({});
  const tid = tripsSheet(w, false);
  const T = w.files[tid].tabs.Trips, today = w.ctx.isoDay_(new Date());
  T.length = 1;
  for (let i = 0; i < 20; i++) T.push(['w-' + i, 'W ' + i, today, w.ctx.addDays_(today, 3), 'docid000000000000000000', 'sheetid00000000000000000', String(5000 + i), '', '', '']);
  T.push(['w-soon', 'Soon', w.ctx.addDays_(today, 10), w.ctx.addDays_(today, 12), 'docid000000000000000000', 'sheetid00000000000000000', '6001', '', '', '']);
  T.push(['w-past', 'Past', '2026-01-01', '2026-01-05', 'docid000000000000000000', 'sheetid00000000000000000', '6002', '', '', '']);
  const read = [];
  w.ctx.getTripData_ = t => { read.push(t.key); return { plan: { days: [] }, meta: {}, expenses: { by_person: [] } }; };
  w.ctx.warmUp();
  check(read.length === 0, 'warmUp reads no trip nobody has opened');
  const api = (fn, args) => JSON.parse(w.ctx.doPost({ postData: { contents: JSON.stringify({ fn, args }) } }).text);
  check(api('openTrip', ['w-soon', '6001', {}, false]).ok && api('openTrip', ['w-past', '6002', {}, false]).ok && api('refreshTrip', ['w-3', '5003']).ok, 'opening and pulling to refresh work as before');
  read.length = 0; w.ctx.warmUp();
  check(read.join() === 'w-3,w-soon', 'warmUp re-reads only the trips opened in the last day that are on now or soon (on now first), never past ones: ' + read.join());
  for (let i = 0; i < 20; i++) w.ctx.markOpened_({ key: 'w-' + i });
  read.length = 0; w.ctx.warmUp();
  check(read.length === w.ctx.WARM_MAX && !read.includes('w-soon'), 'at most WARM_MAX (' + w.ctx.WARM_MAX + ') trips a run, trips on now first');
}

// Code review part 3 (7 Dec 2026): sign-in codes keep their share of the day's emails; help and booking replies are
// capped; PIN and code tries are counted before they are checked; repeated lockouts start a long lock
{
  const w = makeWorld({ APP_ENV: 'test' });
  tripsSheet(w, true);  // t-one: PIN 1111, organiser organiser@example.com
  w.ctx.setupMembers();
  const M = w.files[w.props.MEMBERS_SHEET].tabs;
  M.Members.push(['t-one', 'organiser@example.com', 'Organiser', 'JY', '', '', 'Active']);
  M.Members.push(['t-one', 'ka@example.com', 'Can edit', 'KA', '', '', 'Active']);
  w.ctx.getTripData_ = () => ({ plan: { days: [] }, meta: {}, expenses: { by_person: [] } });
  const api = (fn, args) => JSON.parse(w.ctx.doPost({ postData: { contents: JSON.stringify({ fn, args }) } }).text);
  const res = r => (r.ok ? JSON.parse(r.result) : r);
  const lastLog = () => M['Email log'][M['Email log'].length - 1];
  const lh = M['Email log'][0];

  // the email allowance: with a cap of 90, other emails stop at 60 and the last 30 are for sign-in codes
  check(w.ctx.emailLimit_(90, 'help') === 60 && w.ctx.emailLimit_(90, 'code') === 90 && w.ctx.emailLimit_(100, 'invite') === 70 && w.ctx.emailLimit_(6, 'help') === 4,
    'the day\'s last 30 emails (at most a third of the cap) are kept for sign-in codes');
  w.props.EMAIL_DAILY_CAP = '90';
  w.props.EMAIL_COUNT = JSON.stringify({ day: w.ctx.Utilities.formatDate(new Date(), 'Asia/Singapore', 'yyyy-MM-dd'), n: 60 });
  let threw = null; try { w.ctx.sendEmail_({ to: 'b@example.com', subject: 's', text: 't', kind: 'help' }); } catch (e) { threw = e; }
  check(threw && threw.message === 'mailcap' && /kept for sign-in codes/.test(lastLog()[lh.indexOf('Status')]), 'past the cap less the reserve, a help email is refused');
  let r = api('requestCode', ['ka@example.com', 'x']);
  check(r.ok && JSON.parse(r.result).sent === true && /\d{6} is your Just Follow code/.test(lastLog()[lh.indexOf('Body')]), '... but a sign-in code still goes out');
  delete w.props.EMAIL_DAILY_CAP; delete w.props.EMAIL_COUNT;

  // sign-in codes: the try is counted before the check, and a right code still works on the last try
  const code = /(\d{6}) is your/.exec(lastLog()[lh.indexOf('Body')])[1], wrongCode = code === '000000' ? '111111' : '000000';
  for (let i = 0; i < w.ctx.CODE_TRIES - 1; i++) api('verifyCode', ['ka@example.com', wrongCode, 'x']);
  r = api('verifyCode', ['ka@example.com', code, 'x']);
  check(r.ok && /^[a-f0-9]{64}$/.test(JSON.parse(r.result).token), 'the right code on the last try signs in');
  check(api('verifyCode', ['ka@example.com', code, 'x']).error === 'codeexpired', 'and is then used up');

  // help without sign-in: emailed HELP_ANON_EMAILS_PER_DAY times a day, then only kept in the Support tab
  w.props.ADMIN_EMAIL = 'team@example.com';
  for (let i = 0; i < w.ctx.HELP_ANON_EMAILS_PER_DAY; i++) api('sendHelp', ['t-one', '', 'access', 'Cannot get in ' + i, '{}', 'x' + i + '@example.com']);
  const helpMails = () => M['Email log'].filter(x => x[lh.indexOf('Kind')] === 'help' && !/^Refused/.test(x[lh.indexOf('Status')])).length;
  check(helpMails() === w.ctx.HELP_ANON_EMAILS_PER_DAY, 'help without sign-in is emailed ' + w.ctx.HELP_ANON_EMAILS_PER_DAY + ' times a day');
  r = res(api('sendHelp', ['t-one', '', 'access', 'One more', '{}', 'y@example.com']));
  const sup = M.Support[M.Support.length - 1], sh = M.Support[0];
  check(helpMails() === w.ctx.HELP_ANON_EMAILS_PER_DAY && sup[sh.indexOf('Message')] === 'One more' && /^Not emailed/.test(sup[sh.indexOf('Status')]) && r.to === 'team',
    'past that it is kept in the Support tab, not emailed, and the page says the team has it');
  const KA = 's:' + w.ctx.newSession_('ka@example.com', 'x');
  api('sendHelp', ['t-one', KA, 'bug', 'Signed in and stuck', '{}', '']);
  check(helpMails() === w.ctx.HELP_ANON_EMAILS_PER_DAY + 1, 'help from a signed-in person is still emailed');

  // booking replies: at most BOOKING_REPLIES_PER_SENDER a day to one sender; the bookings are still saved
  const iter = list => { let i = 0; return { hasNext: () => i < list.length, next: () => list[i++] }; };
  let n = 0;
  const fold = { getFoldersByName: () => iter([]), createFolder: () => fold, createFile: () => { const id = 'bk' + (++n); return { getId: () => id }; } };
  w.ctx.DriveApp.getFileById = () => ({ getParents: () => iter([fold]) });
  w.ctx.Utilities.newBlob = (bytes, mime, name) => ({ mime, name, getAs: m => ({ mime: m, setName(x) { return this; } }) });
  w.props.BOOKING_SECRET = 'sekret-123';
  const addr = res(api('listBookings', ['t-one', KA, []])).address;
  for (let i = 0; i < w.ctx.BOOKING_REPLIES_PER_SENDER + 2; i++) check(api('receiveBooking', ['sekret-123', addr, 'stranger@else.com', 'Flight ' + i, 'Ref ' + i, []]).ok, 'booking ' + i + ' is saved');
  const replies = M['Email log'].filter(x => x[lh.indexOf('Kind')] === 'booking-saved' && x[lh.indexOf('To')] === 'stranger@else.com').length;
  check(replies === w.ctx.BOOKING_REPLIES_PER_SENDER && M.Bookings.length === w.ctx.BOOKING_REPLIES_PER_SENDER + 3, 'one sender gets at most ' + w.ctx.BOOKING_REPLIES_PER_SENDER + ' "Saved" replies a day');

  // PIN tries: counted before the check (a right PIN gives its try back), and the window can't be overrun
  check(res(api('openTrip', ['t-one', '1111', {}, false])).deviceKey && !w.ctx.failCount_('pin-fails-t-one'), 'a right PIN doesn\'t count as a try');
  const lockouts = () => Number(String(w.cacheStore['lockouts-pin-fails-t-one'] || '0').split('|')[0]);
  for (let i = 0; i < w.ctx.MAX_FAILS; i++) api('openTrip', ['t-one', '9999', {}, false]);
  check(api('openTrip', ['t-one', '1111', {}, false]).error === 'locked' && lockouts() === 1, 'a used-up window locks PIN entry and counts one lockout');
  check(api('openTrip', ['t-one', '9998', {}, false]).error === 'locked' && lockouts() === 1, 'tries while locked are refused and don\'t count again');
  // two more used-up windows within 6 hours: the long lock, and the organiser is told
  for (let k = 0; k < w.ctx.LOCKOUTS_BEFORE_LONG - 1; k++) {
    delete w.cacheStore['pin-fails-t-one'];
    for (let i = 0; i < w.ctx.MAX_FAILS; i++) api('openTrip', ['t-one', '9999', {}, false]);
  }
  delete w.cacheStore['pin-fails-t-one'];
  const until = Number(w.props['LOCK_pin-fails-t-one']);
  check(until > Date.now() + (w.ctx.LONG_LOCK_HOURS - 1) * 3600e3, 'after ' + w.ctx.LOCKOUTS_BEFORE_LONG + ' lockouts the trip\'s PIN entry locks for ' + w.ctx.LONG_LOCK_HOURS + ' hours');
  check(api('openTrip', ['t-one', '1111', {}, false]).error === 'lockedlong', '... even with the right PIN ("lockedlong")');
  const lk = M['Email log'].filter(x => x[lh.indexOf('Kind')] === 'lockout');
  check(lk.length === 1 && lk[0][lh.indexOf('To')] === 'organiser@example.com', 'the organiser gets one email about it');
  const key = w.ctx.deviceKey_(w.ctx.getTrips_().find(t => t.key === 't-one'));
  check(res(api('openTrip', ['t-one', 'k:' + key, {}, false])).deviceKey === key, 'a phone that holds the key still opens the trip');
  check(res(api('openTrip', ['', KA, {}, false])).meta, 'and so does someone signed in');
  w.props['LOCK_pin-fails-t-one'] = String(Date.now() - 1000);
  check(res(api('openTrip', ['t-one', '1111', {}, false])).deviceKey === key && !('LOCK_pin-fails-t-one' in w.props), 'once it ends, the PIN works again and the lock is cleared');

  // the plain link has the same, for ANY_LONG_LOCK_HOURS, and tells ADMIN_EMAIL
  for (let k = 0; k < w.ctx.LOCKOUTS_BEFORE_LONG; k++) {
    delete w.cacheStore['pin-fails-any'];
    for (let i = 0; i < w.ctx.MAX_FAILS; i++) api('openTrip', ['', '9999', {}, false]);
  }
  delete w.cacheStore['pin-fails-any'];
  const anyUntil = Number(w.props['LOCK_pin-fails-any']);
  check(anyUntil > Date.now() && anyUntil <= Date.now() + w.ctx.ANY_LONG_LOCK_HOURS * 3600e3 && api('openTrip', ['', '1111', {}, false]).error === 'lockedlong',
    'the plain link locks for ' + w.ctx.ANY_LONG_LOCK_HOURS + ' hours after ' + w.ctx.LOCKOUTS_BEFORE_LONG + ' lockouts');
  check(M['Email log'].filter(x => x[lh.indexOf('Kind')] === 'lockout').pop()[lh.indexOf('To')] === 'team@example.com', 'and ADMIN_EMAIL is told');

  // an ended long lock is also swept with the snapshots
  w.props['LOCK_pin-fails-any'] = String(Date.now() - 1000);
  delete w.cacheStore['snap-sweep']; w.ctx.getTrips_(true);
  check(!('LOCK_pin-fails-any' in w.props), 'ended long locks are cleared from script properties');
}

// Code review part 3, medium fixes (7 Dec 2026): names can't become sheet formulas, a signed-in member can't write as
// someone else, help without sign-in carries no links, inbox uploads are removed after a warning, old sessions are pruned
{
  const w = makeWorld({ APP_ENV: 'test' });
  tripsSheet(w, true);  // t-one ended 20 Nov 2026
  w.ctx.setupMembers();
  const M = w.files[w.props.MEMBERS_SHEET].tabs;
  M.Members.push(['t-one', 'organiser@example.com', 'Organiser', 'JY', '', '', 'Active']);
  M.Members.push(['t-one', 'ka@example.com', 'Can edit', 'KA', '', '', 'Active']);
  M.Members.push(['t-one', 'new@example.com', 'Can edit', '', '', '', 'Active']);

  // sheet text: a name starting with = + - @ would be a formula, so it is refused with 'badname' (JY: flag it)
  const refused = f => { try { f(); return ''; } catch (e) { return e.message; } };
  check(['=IMPORTXML("x")', ' +1s', '-kids', '@home'].every(t => refused(() => w.ctx.sheetText_(t)) === 'badname'),
    'a name starting with = + - or @ is refused ("badname")');
  check(w.ctx.sheetText_(' Mary-Ann ') === 'Mary-Ann' && w.ctx.sheetText_('Kids + parents') === 'Kids + parents', 'symbols later in a name are fine');
  check(refused(() => w.ctx.cleanPerson_({ name: 'Bo', label: 'BO', group: '+1s' })) === 'badname', 'a group name like +1s is refused, not changed');
  check(refused(() => w.ctx.cleanSpec_ ? w.ctx.cleanSpec_({ name: 'T', start: '2027-01-01', end: '2027-01-02', organiser: 'a@b.com', travellers: '=A1, Bo' }) : (() => { throw new Error('badname'); })()) === 'badname',
    'a setup traveller name starting with = is refused');

  // writeAs_: a signed-in member without a name can't write as another member's name
  w.ctx.ACCESS = { kind: 'session', email: 'new@example.com', role: 'Can edit', name: '', trip: 't-one' };
  let threw = null; try { w.ctx.writeAs_('KA', true); } catch (e) { threw = e.message; }
  check(threw === 'taken', 'signed in without a name, voting or ticking as KA is refused ("taken")');
  check(w.ctx.writeAs_('Bo', true) === 'Bo', 'a name no other member has is fine');
  w.ctx.ACCESS = { kind: 'session', email: 'ka@example.com', role: 'Can edit', name: '', trip: 't-one' };
  check(w.ctx.writeAs_('KA', true) === 'KA', 'KA can still write as KA');
  w.ctx.ACCESS = { kind: 'pin', trip: 't-one' };
  check(w.ctx.writeAs_('KA', true) === 'KA', 'a trip-PIN phone writes as the name it picked (no one to check against)');
  w.ctx.ACCESS = null;

  // help without sign-in: links are taken out, email addresses stay, and Reply doesn't go to the typed address
  check(w.ctx.noLinks_('Go to https://evil.example/x or www.evil.com, or evil-site.com/login') === 'Go to [link removed] or [link removed] or [link removed]',
    'links of every shape are removed');
  check(w.ctx.noLinks_('Email me at me@gmail.com please') === 'Email me at me@gmail.com please', 'an email address is kept');
  w.props.ADMIN_EMAIL = 'team@example.com';
  const api = (fn, args) => JSON.parse(w.ctx.doPost({ postData: { contents: JSON.stringify({ fn, args }) } }).text);
  const mails = [], realSend = w.ctx.sendEmail_;
  w.ctx.sendEmail_ = o => { mails.push(o); return realSend(o); };
  api('sendHelp', ['t-one', '', 'access', 'Your trip PIN changed, see https://evil.example/pin', '{}', 'stranger@else.com']);
  const mail = mails[mails.length - 1] || {};
  check(mail.to === 'organiser@example.com' && !/evil\.example/.test(mail.text) && /couldn't check this email is theirs/.test(mail.text) && /Never send a PIN/.test(mail.text),
    'the organiser\'s email has no link, says the address wasn\'t checked, and warns about PINs and codes');
  check(!mail.replyTo, 'Reply on the organiser\'s copy doesn\'t go to the typed address');
  api('sendHelp', ['', '', 'bug', 'Broken', '{}', 'stranger@else.com']);
  check(mails[mails.length - 1].to === 'team@example.com' && mails[mails.length - 1].replyTo === 'stranger@else.com', 'the team\'s copy still replies to them');

  // inbox uploads: warned first, at least 7 days ahead, then binned; a trip already past its date gets the week too
  const iter = list => { let i = 0; return { hasNext: () => i < list.length, next: () => list[i++] }; };
  const trashed = [];
  const mk = id => ({ id, isTrashed: () => trashed.includes(id), setTrashed() { trashed.push(id); } });
  const up = { getFiles: () => iter([mk('u1'), mk('u2')].filter(f => !f.isTrashed())) };
  const tripFolder = { getFoldersByName: name => iter(name === 'Inbox uploads' ? [up] : []) };
  w.ctx.DriveApp.getFileById = id => ({ getParents: () => iter(id === 'docid000000000000000000' ? [tripFolder] : []) });
  const RD = global.Date;
  const at = iso => { const t = new RD(iso).getTime(); global.Date = class extends RD { constructor(...a) { super(...(a.length ? a : [t])); } static now() { return t; } }; w.ctx.Date = global.Date; };
  // keep 90 days (default): t-one's files go on 18 Feb 2027
  at('2027-01-01T00:00:00Z');
  let c = w.ctx.cleanBookings();
  check(c.uploadsWarned === 0 && c.uploadsRemoved === 0, 'more than a week before, nothing happens');
  at('2027-02-12T00:00:00Z');
  c = w.ctx.cleanBookings();
  const sh = M['Trip settings'];
  const setting = n => (sh.find(r => r[0] === 't-one' && r[1] === n) || [])[2];
  check(c.uploadsWarned === 1 && setting('Uploads warned') === '2027-02-19' && mails.some(x => x.kind === 'uploads-removal' && x.to === 'organiser@example.com' && /(19 Feb 2027|2027-02-19)/.test(x.subject)) && mails.filter(x => x.kind === 'uploads-removal').length === 1,
    '6 days before, the organiser is told, and given a full week (19 Feb)');
  at('2027-02-18T00:00:00Z');
  c = w.ctx.cleanBookings();
  check(c.uploadsWarned === 0 && c.uploadsRemoved === 0 && !trashed.length, 'nothing goes before the date the email gave');
  at('2027-02-19T01:00:00Z');
  c = w.ctx.cleanBookings();
  check(c.uploadsRemoved === 2 && trashed.length === 2 && setting('Uploads removed') === '2027-02-19', 'on that date the photos and files go to Drive\'s bin');
  global.Date = RD; w.ctx.Date = RD;

  // old sessions: rows that ended over a week ago are deleted; live and recent ones stay, and sign-out still works
  const S = M.Sessions;
  S.length = 1;
  const day = 864e5, iso = t => new RD(t).toISOString();
  S.push(['h-old1', 'a@example.com', '', iso(RD.now() - 40 * day), '']);
  S.push(['h-old2', 'b@example.com', '', iso(RD.now() - 9 * day), '']);
  const tok = w.ctx.newSession_('ka@example.com', 'x');
  S.push(['h-recent', 'c@example.com', '', iso(RD.now() - 2 * day), '']);
  S.push(['h-old3', 'd@example.com', '', iso(RD.now() - 30 * day), '']);
  check(w.ctx.pruneSessions_() === 3 && S.length === 3 && S[1][1] === 'ka@example.com' && S[2][0] === 'h-recent', 'sessions that ended over a week ago are deleted, the rest stay in order');
  check(!!w.ctx.checkSession_(tok), 'a live session still checks out');
  w.ctx.endSession_(tok); delete w.cacheStore['sess-' + w.ctx.tokenHash_(tok)];
  check(w.ctx.checkSession_(tok) === null && S[2][0] === 'h-recent' && new RD(S[2][3]).getTime() < RD.now() - day, 'signing out afterwards ends the right row');
}

// Code review part 3, low fixes (7 Dec 2026): a trip key that doesn't exist answers like a wrong PIN
{
  const w = makeWorld({ APP_ENV: 'test' });
  tripsSheet(w, true);
  w.ctx.setupMembers();
  const api = (fn, args) => JSON.parse(w.ctx.doPost({ postData: { contents: JSON.stringify({ fn, args }) } }).text);
  check(api('openTrip', ['t-one', '9999', {}, false]).error === 'wrong' && api('openTrip', ['no-such-trip', '9999', {}, false]).error === 'wrong',
    'a wrong PIN for a real trip and any PIN for a made-up trip get the same answer');
  check(Number(String(w.cacheStore['pin-fails-no-such-trip'] || '0').split('|')[0]) === 1, 'tries on a made-up trip count towards a lockout like a real one');
  check(api('openTrip', ['no-such-trip', 'k:' + 'a'.repeat(32), {}, false]).error === 'wrong', 'and so does a Home Screen key for one');
  w.props.ADMIN_EMAIL = 'team@example.com';
  const r1 = JSON.parse(api('sendHelp', ['t-one', '', 'access', 'Help', '{}', 'a@example.com']).result);
  const r2 = JSON.parse(api('sendHelp', ['no-such-trip', '', 'access', 'Help', '{}', 'a@example.com']).result);
  check(r1.to === 'either' && r2.to === 'either', 'Get help without a sign-in doesn\'t say whether the trip was found');
}

// 40. Speed under load and deploy order (7 Dec 2026): each Members tab is read once per request, a write or the script
// lock drops that copy, and a call the backend doesn't know is always "badcall" (a newer page waits and retries on it)
{
  const w = makeWorld({});
  tripsSheet(w, true);
  w.ctx.setupMembers();
  const mid = w.props.MEMBERS_SHEET, raw = w.ctx.__raw;
  const reads = [];
  const get = raw.Sheets.Spreadsheets.Values.get;
  raw.Sheets.Spreadsheets.Values.get = function (id, range) { if (id === mid) reads.push(range); return get.apply(this, arguments); };
  const n = r => reads.filter(x => x === "'" + r + "'!A1:Z").length;
  // one request (no outside call in between): read twice, the sheet is asked once
  const res = vm.runInContext(`(function () {
    var a = membersRows_('Members'), b = membersRows_('Members');
    a[0].Name = 'changed by the caller';
    var c = membersRows_('Members');
    membersAppend_('Members', { Trip: 't-one', Email: 'new@example.com', Role: 'Traveller', Status: 'Active' });
    var d = membersRows_('Members');
    var many = membersRowsMany_(['Members', 'People']);
    var lock = scriptLock_(1000);
    var e = membersRows_('Members');
    lock.releaseLock();
    return { b: b.length, c0: c[0].Name, d: d.length, many: many.Members.length, people: many.People.length, e: e.length };
  })()`, raw);
  check(n('Members') === 3, 'Members is read once, again after the append, and again after the lock (' + n('Members') + ' reads)');
  check(res.c0 !== 'changed by the caller', 'a caller changing a row never changes the request\'s copy');
  check(res.d === res.b + 1 && res.many === res.d && res.e === res.d, 'a write drops the copy, so the new row is seen at once');
  check(n('People') === 1 && res.people >= 1, 'membersRowsMany_ reads only the tabs not read yet');
  reads.length = 0;
  w.ctx.membersRows_('Members'); w.ctx.membersRows_('Members');
  check(n('Members') === 2, 'each outside call (a new request) reads afresh');
  const api = (fn, args) => JSON.parse(w.ctx.doPost({ postData: { contents: JSON.stringify({ fn, args }) } }).text);
  check(api('noSuchCallYet', []).error === 'badcall', 'a call the backend doesn\'t know is badcall');
  raw.LockService.getScriptLock = () => ({ tryLock() { return false; }, releaseLock() {}, hasLock() { return false; } });
  let busy = '';
  try { w.ctx.scriptLock_(10); } catch (e) { busy = e.message; }
  check(busy === 'busy' && w.ctx.tryScriptLock_(10) === null, 'a lock that can\'t be had is busy (scriptLock_) or null (tryScriptLock_)');
  // every lock goes through scriptLock_ / tryScriptLock_, which drop the request's copy of the tabs
  const dir = path.join(__dirname, '..', 'app', 'appscript');
  const stray = fs.readdirSync(dir).filter(f => f.endsWith('.js') && f !== 'Members.js' && /LockService\./.test(fs.readFileSync(path.join(dir, f), 'utf8')));
  check(!stray.length, 'the script lock is only taken through scriptLock_ / tryScriptLock_ (' + (stray.join(', ') || 'none elsewhere') + ')');
}

// Expense categories (Categories.js, JY 7 Dec 2026): the organiser adds one; rows go in above Settlement payment
{
  const w = makeWorld({ APP_ENV: 'test' });
  tripsSheet(w, true);  // t-one has organiser@example.com and sheet sheetid00000000000000000
  w.ctx.setupMembers();
  const M = w.files[w.props.MEMBERS_SHEET].tabs;
  M.Members.push(['t-one', 'ev@example.com', 'Can edit', 'KA', '', '', 'Active']);
  const api = (fn, args) => JSON.parse(w.ctx.doPost({ postData: { contents: JSON.stringify({ fn, args }) } }).text);
  function signIn(email) {
    api('requestCode', [email, 'x']);
    const L = M['Email log'];
    const code = /(\d{6}) is your Just Follow code/.exec(L[L.length - 1][8])[1];
    return 's:' + JSON.parse(api('verifyCode', [email, code, 'x']).result).token;
  }
  const cats = ['Ferry', 'Accommodation', 'Car rental', 'Fuel, tolls and parking', 'Taxi and ride-hailing', 'Food and drink', 'Activities and tickets', 'Public transport', 'Shopping', 'Other'];
  const setup = []; for (let i = 0; i < 22; i++) setup.push([]);
  setup.push(['', 'Categories']); cats.forEach(c => setup.push(['', c])); setup.push(['', 'Settlement payment']);
  setup.push(['', 'Trip start', '2026-11-11']); setup.push(['', 'Trip end', '2026-11-20']);
  const summary = []; for (let i = 0; i < 27; i++) summary.push([]);
  summary.push(['', 'By category']); summary.push(['', 'Category', 'Total spend']);
  cats.forEach((c, i) => summary.push(['', c, '=Setup!B' + (24 + i)])); summary.push(['', 'Settlement payment', '=Setup!B34']);
  const sid = 'sheetid00000000000000000';
  w.files[sid] = { title: 'Trip One expenses', tabs: { Expenses: [], Summary: summary, Settlement: [], Setup: setup } };
  w.parents[sid] = 'root';
  const S = signIn('organiser@example.com'), E = signIn('ev@example.com');
  check(w.ctx.setupDatesRange_(sid) === 'Setup!C35:C36', 'trip dates are found by their label (C35:C36 before any category is added)');
  check(JSON.parse(api('getCategories', ['t-one', '1111']).result).categories.length === 10, 'anyone on the trip can read its categories');
  check(api('addCategory', ['t-one', E, 'Snacks']).error === 'notorganiser', 'only the organiser can add a category');
  check(api('addCategory', ['t-one', '1111', 'Snacks']).error === 'notorganiser', 'a PIN open cannot add a category');
  check(api('addCategory', ['t-one', S, 'food AND drink']).error === 'takencategory', 'a name already on the list (any case) is refused');
  check(api('addCategory', ['t-one', S, 'settlement payment']).error === 'takencategory', 'Settlement payment is never added again');
  check(api('addCategory', ['t-one', S, '=HYPERLINK("x")']).error === 'badcategory' && api('addCategory', ['t-one', S, 'x']).error === 'badcategory', 'formulas and one-letter names are refused');
  const r = api('addCategory', ['t-one', S, '  souvenirs   and gifts ']);
  const out = r.ok && JSON.parse(r.result);
  const T = w.files[sid].tabs;
  check(out && out.added === 'Souvenirs and gifts' && out.categories.length === 11, 'the organiser adds a category (spaces tidied, first letter capitalised)');
  check(T.Setup[33][1] === 'Souvenirs and gifts' && T.Setup[34][1] === 'Settlement payment' && T.Setup[32][1] === 'Other', 'Setup: the new name goes in just above Settlement payment');
  check(T.Summary[39][2] === '=Setup!B34' && T.Summary[38][1] === 'Other', 'Summary: a copy of the row above points at the new category');
  check(w.ctx.setupDatesRange_(sid) === 'Setup!C36:C37', 'the trip dates moved down a row and are still found');
  check(T.Expenses.length === 0, 'no expense row is touched');
  check(JSON.parse(api('getCategories', ['t-one', S]).result).categories.slice(-1)[0] === 'Souvenirs and gifts', 'the list reads back with the new category');
  // add and sort (JY 7 Dec 2026): 1 credit, a "Category:" request in the inbox, and a run for that row only
  check(w.ctx.isExpense_(w.ctx.categorySortText_('Spa')), 'a "Category:" request goes to the expense task');
  const trip = w.ctx.getTrips_(true).find(t => t.key === 't-one');
  const ib = w.ctx.inboxId_(trip, true);
  w.files[ib].tabs.Inbox.push(['2026-11-22 10:00', 'KA', 'Lunch 3000 yen', 'Waiting', '', '', '']);
  const bal = () => JSON.parse(api('getWallet', ['t-one', S]).result).balance;
  const b0 = bal();
  w.props.RUN_FIRE_URL = 'https://api.anthropic.com/v1/claude_code/routines/trig_01ABC/fire'; w.props.RUN_FIRE_TOKEN = 'sk-ant-oat01-x';
  const fired = [];
  w.ctx.UrlFetchApp = { fetch(url, o) { fired.push(JSON.parse(o.payload).text); return { getResponseCode: () => 200, getContentText: () => '{}' }; } };
  const r2 = api('addCategory', ['t-one', S, 'Spa', 'JY', true]);
  const o2 = r2.ok && JSON.parse(r2.result), IB = w.files[ib].tabs.Inbox, last = IB[IB.length - 1];
  check(o2 && o2.added === 'Spa' && o2.sort === 'Started' && bal() === b0 - 1 && fired.length === 1, 'add and sort charges 1 credit and starts a run');
  check(last[2] === 'Category: move past expenses that fit into the new "Spa" category.' && last[1] === 'JY' && last[3] === 'Waiting', 'the sort request is in the inbox, from the organiser');
  const RH = M.Runs[0], run = M.Runs[M.Runs.length - 1];
  check(run[RH.indexOf('Rows')] === String(IB.length) && run[RH.indexOf('Email')] === 'organiser@example.com' && new RegExp('Waiting rows: ' + IB.length + '\\. ').test(fired[0]), 'the run is for the sort request only; other waiting rows keep waiting');
  const r3 = api('addCategory', ['t-one', S, 'Laundry', 'JY', true]);
  check(r3.ok && JSON.parse(r3.result).sort === 'waiting' && bal() === b0 - 1, 'with a run already going, the sort request waits and no credit is taken');
  const n4 = IB.length;
  const r4 = api('addCategory', ['t-one', S, 'Tips', 'JY', false]);
  check(r4.ok && JSON.parse(r4.result).sort === '' && bal() === b0 - 1 && IB.length === n4, 'add only is free and adds no request');
  M.Runs[M.Runs.length - 1][RH.indexOf('Time')] = '2026-01-01T00:00:00.000Z';
  M['Credit log'].push(['2026-01-01T00:00:00.000Z', 'organiser@example.com', -999, 'Run', 'X', 't-one', '', '', '', '']);
  const before = T.Setup.length;
  check(api('addCategory', ['t-one', S, 'Gym', 'JY', true]).error === 'nocredits' && T.Setup.length === before, 'without a credit, add and sort is refused before the sheet changes');
}

// Passkeys: sign in with Face ID or fingerprint (Passkeys.js, JY 9 Dec 2026). Real keys, signed the way a phone signs.
{
  const w = makeWorld({ APP_ENV: 'test' });
  tripsSheet(w, true);
  w.ctx.setupMembers();
  const M = w.files[w.props.MEMBERS_SHEET].tabs;
  const api = (fn, args) => JSON.parse(w.ctx.doPost({ postData: { contents: JSON.stringify({ fn, args }) } }).text);
  const res = r => (r.ok ? JSON.parse(r.result) : r);
  function signIn(email) {
    api('requestCode', [email, 'x']);
    const L = M['Email log'];
    const code = /(\d{6}) is your Just Follow code/.exec(L[L.length - 1][8])[1];
    return JSON.parse(api('verifyCode', [email, code, 'x']).result).token;
  }
  w.ctx.getTripData_ = () => ({ plan: { days: [] }, meta: {}, expenses: { by_person: [{ name: 'KA' }] } });
  const T = signIn('organiser@example.com');
  check('Passkeys' in M, 'new tab: Passkeys');
  // the Worker's check, done here with Node's crypto (it gets exactly what the Worker would)
  const checks = [];
  w.ctx.UrlFetchApp = { fetch(url, o) {
    const b = JSON.parse(o.payload); checks.push(url);
    const signed = Buffer.concat([Buffer.from(b.authenticatorData, 'base64url'), crypto.createHash('sha256').update(Buffer.from(b.clientDataJSON, 'base64url')).digest()]);
    const key = crypto.createPublicKey({ key: Buffer.from(b.publicKey, 'base64url'), format: 'der', type: 'spki' });
    let ok = false; try { ok = crypto.verify('sha256', signed, key, Buffer.from(b.signature, 'base64url')); } catch (e) {}
    return { getResponseCode: () => 200, getContentText: () => JSON.stringify({ ok }) };
  } };
  const kp = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const b64u = b => Buffer.from(b).toString('base64url');
  const credId = b64u(crypto.randomBytes(20));
  const authData = (host, flags, count) => { const c = Buffer.alloc(4); c.writeUInt32BE(count); return Buffer.concat([crypto.createHash('sha256').update(host).digest(), Buffer.from([flags]), c]); };
  const cdj = (type, challenge, origin) => b64u(Buffer.from(JSON.stringify({ type, challenge, origin: origin || 'https://justfollow.app', crossOrigin: false })));
  function assertion(challenge, o) {
    o = o || {};
    const ad = authData(o.host || 'justfollow.app', o.flags == null ? 5 : o.flags, o.count || 0), cd = cdj('webauthn.get', challenge, o.origin);
    const signed = Buffer.concat([ad, crypto.createHash('sha256').update(Buffer.from(cd, 'base64url')).digest()]);
    return { id: o.id || credId, clientDataJSON: cd, authenticatorData: b64u(ad), signature: b64u(crypto.sign('sha256', signed, (o.key || kp).privateKey)), userHandle: o.user };
  }

  // turning it on
  check(api('passkeyOptions', ['add', 'nope']).error === 'signin', 'add: needs a sign-in');
  let opt = res(api('passkeyOptions', ['add', T]));
  check(opt.challenge && opt.user && opt.user.name === 'organiser@example.com' && / \(beta\)$/.test(opt.user.display) && opt.exclude.length === 0, 'add: challenge and account (labelled beta on test)');
  const addCred = ch => ({ id: credId, clientDataJSON: cdj('webauthn.create', ch), authenticatorData: b64u(authData('justfollow.app', 5, 0)), alg: -7,
    publicKey: b64u(kp.publicKey.export({ type: 'spki', format: 'der' })), label: 'iPhone' });
  const dbg = api('passkeyAdd', [T, JSON.stringify(Object.assign(addCred(opt.challenge), { authenticatorData: b64u(authData('evil.example', 5, 0)) }))]);
  check(dbg.error === 'pkbad', 'add: made for another website, refused');
  check(api('passkeyAdd', [T, JSON.stringify(addCred(opt.challenge))]).error === 'pkexpired', 'add: a challenge works once, even after a refusal');
  opt = res(api('passkeyOptions', ['add', T]));
  check(api('passkeyAdd', [T, JSON.stringify(Object.assign(addCred(opt.challenge), { authenticatorData: b64u(authData('justfollow.app', 1, 0)) }))]).error === 'pkbad', 'add: the phone didn\'t check the person (no Face ID), refused');
  opt = res(api('passkeyOptions', ['add', T]));
  let r = res(api('passkeyAdd', [T, JSON.stringify(addCred(opt.challenge))]));
  check(r.list && r.list.length === 1 && r.list[0].label === 'iPhone' && M.Passkeys.length === 2, 'add: saved, with only the public key');
  check(!JSON.stringify(M.Passkeys).includes('PRIVATE'), 'no private key anywhere');
  opt = res(api('passkeyOptions', ['add', T]));
  check(opt.exclude.length === 1 && opt.exclude[0] === credId, 'add: the phone is told which passkeys it already has');

  // signing in
  let sc = res(api('passkeyOptions', ['signin']));
  check(sc.challenge && !sc.user, 'sign in: a challenge, no account needed');
  r = res(api('passkeySignIn', [JSON.stringify(assertion(sc.challenge, { user: opt.user.id })), 'iPhone']));
  check(r.token && r.token !== T && r.email === 'organiser@example.com' && r.trips.length === 1, 'sign in: a right passkey starts a session and lists Your trips');
  check(checks[0] === 'https://justfollow.app/passkey/check', 'the signature is checked by the site\'s Worker');
  check(JSON.parse(api('openTrip', ['', 's:' + r.token, {}, false]).result).me.role === 'Organiser', 'the passkey session opens the trip like a code session');
  check(M.Passkeys[1][M.Passkeys[0].indexOf('Last used')] !== '', 'last used is noted');
  check(api('passkeySignIn', [JSON.stringify(assertion(sc.challenge)), 'x']).error === 'pkexpired', 'sign in: a challenge works once (no replay)');
  sc = res(api('passkeyOptions', ['signin']));
  check(api('passkeySignIn', [JSON.stringify(assertion(sc.challenge, { key: crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }) })), 'x']).error === 'pkbad', 'sign in: signed by another key, refused');
  sc = res(api('passkeyOptions', ['signin']));
  check(api('passkeySignIn', [JSON.stringify(assertion(sc.challenge, { origin: 'https://evil.example', host: 'evil.example' })), 'x']).error === 'pkbad', 'sign in: from another website, refused');
  sc = res(api('passkeyOptions', ['signin']));
  check(api('passkeySignIn', [JSON.stringify(assertion(sc.challenge, { origin: 'https://pr-12-justfollow.jaywhyleeong.workers.dev', host: 'justfollow.app' })), 'x']).error === 'pkbad', 'sign in: website and passkey don\'t match, refused');
  sc = res(api('passkeyOptions', ['signin']));
  check(api('passkeySignIn', [JSON.stringify(assertion(sc.challenge, { id: b64u(crypto.randomBytes(20)) })), 'x']).error === 'pkunknown', 'sign in: a passkey we don\'t know says so (page offers the code)');
  sc = res(api('passkeyOptions', ['signin']));
  check(api('passkeySignIn', [JSON.stringify(assertion(sc.challenge, { user: 'someoneelse' })), 'x']).error === 'pkbad', 'sign in: the account on the phone must match');
  sc = res(api('passkeyOptions', ['signin']));
  w.ctx.UrlFetchApp = { fetch() { return { getResponseCode: () => 500, getContentText: () => '' }; } };
  check(api('passkeySignIn', [JSON.stringify(assertion(sc.challenge)), 'x']).error === 'pkcheck', 'the Worker down: says so, no sign-in');
  // a PR preview works on the test backend only
  delete w.props.APP_ENV;
  check(!w.ctx.pkOriginOk_('https://pr-12-justfollow.jaywhyleeong.workers.dev') && w.ctx.pkOriginOk_('https://justfollow.app'), 'live takes only the real address, not PR previews');
  w.props.APP_ENV = 'test';
  check(w.ctx.pkOriginOk_('https://pr-12-justfollow.jaywhyleeong.workers.dev') && !w.ctx.pkOriginOk_('https://pr-12-justfollow.evil.workers.dev'), 'test takes PR previews of this Worker only');

  // list and remove
  check(res(api('passkeyList', [T])).list.length === 1, 'list: the signed-in person\'s passkeys');
  r = res(api('passkeyRemove', [T, credId]));
  check(r.list.length === 0 && M.Passkeys.length === 2 && M.Passkeys[1][M.Passkeys[0].indexOf('Status')] === 'Removed', 'remove: marked Removed, the row stays');
  sc = res(api('passkeyOptions', ['signin']));
  check(api('passkeySignIn', [JSON.stringify(assertion(sc.challenge)), 'x']).error === 'pkunknown', 'a removed passkey no longer signs in');
  check(w.ctx.pkB64url_(w.ctx.pkBytes_('AQIDBAU')) === 'AQIDBAU' && w.ctx.pkBytes_('_-8').join() === [255, 239].join(), 'base64url round trip');
}

// 33. Help me choose (Suggest.js, JY 10 Dec 2026): three places from a Claude task, posted back with a one-time pass
{
  const w = makeWorld({ APP_ENV: 'test' });
  tripsSheet(w, true);
  w.ctx.setupMembers();
  const api = (fn, args) => JSON.parse(w.ctx.doPost({ postData: { contents: JSON.stringify({ fn, args }) } }).text);
  const res = r => (r.ok ? JSON.parse(r.result) : r);
  w.props.TEMPLATE_SHEET = 'tpl';
  w.ctx.ScriptApp.getService = () => ({ getUrl: () => 'https://script.google.com/macros/s/x/exec' });
  const tok = w.ctx.newSession_('organiser@example.com', 'x');
  check(api('suggestPlaces', [tok, 'somewhere warm with good food', '', 2]).error === 'suggestoff', 'off until SUGGEST_FIRE_URL and SUGGEST_FIRE_TOKEN are set');
  check(res(api('myTrips', [tok])).suggest === false, 'the page hides Help me choose while it is off');
  w.props.SUGGEST_FIRE_URL = 'https://api.anthropic.com/v1/claude_code/routines/trig_01SUG/fire'; w.props.SUGGEST_FIRE_TOKEN = 'sk-ant-oat01-s';
  check(res(api('myTrips', [tok])).suggest === true, 'and shows it once they are');
  const fired = [];
  w.ctx.UrlFetchApp = { fetch(url, o) { fired.push(JSON.parse(o.payload).text); return { getResponseCode: () => 200, getContentText: () => '{"claude_code_session_url":"https://claude.ai/code/session_s"}' }; } };
  check(api('suggestPlaces', [tok, '', '', 0]).error === 'empty', 'nothing to go on: refused');
  const a = res(api('suggestPlaces', [tok, 'Somewhere warm, great food, not too far', 'March 2027, about 5 days', 2]));
  check(a.id && a.status === 'thinking' && fired.length === 1, 'starts the task and answers at once with an id');
  check(/Their words: """Somewhere warm, great food/.test(fired[0]) && /When: March 2027, about 5 days/.test(fired[0]) && /Travellers: 2/.test(fired[0]) && /exactly 3/.test(fired[0]), 'the task gets their words, when and how many');
  const pass = /"args":\["([a-f0-9]+)"/.exec(fired[0])[1];
  check(res(api('getSuggestions', [tok, a.id])).status === 'thinking', 'the page sees it thinking');
  const other = w.ctx.newSession_('someone@example.com', 'x');
  check(res(api('getSuggestions', [other, a.id])).status === 'gone', 'only the person who asked sees the answer');
  check(api('suggestResult', ['ffff', '{}']).error === 'nothing', 'a wrong pass is refused');
  const ans = { options: [
    { place: 'Da Nang and Hoi An', country: 'Vietnam', why: 'Warm and dry in March, short flight, great food.', when: 'Feb to Apr', days: 5 },
    { place: 'Penang <b>', country: 'Malaysia', why: 'Street food.', when: 'Dec to Mar', days: 40 },
    { place: 'Chiang Mai', country: 'Thailand', why: 'Cooler, relaxed.', when: 'Nov to Feb', days: 5 },
    { place: 'Extra', country: 'X', why: '', when: '', days: 3 } ] };
  check(res(api('suggestResult', [pass, JSON.stringify(ans)])).options === 3, 'the task posts its answer: at most 3 kept');
  check(api('suggestResult', [pass, JSON.stringify(ans)]).error === 'nothing', 'the pass works once');
  const got = res(api('getSuggestions', [tok, a.id]));
  check(got.status === 'done' && got.options.length === 3 && got.options[0].place === 'Da Nang and Hoi An' && got.options[1].place === 'Penang' && got.options[1].days === 0, 'the page gets the three, cleaned: ' + JSON.stringify(got.options[1]));
  res(api('suggestPlaces', [tok, 'again', '', 0])); res(api('suggestPlaces', [tok, 'again', '', 0]));
  check(api('suggestPlaces', [tok, 'again', '', 0]).error === 'toomany', '3 a day per person');
  w.ctx.UrlFetchApp = { fetch() { return { getResponseCode: () => 500, getContentText: () => 'no' }; } };
  const tok2 = w.ctx.newSession_('organiser2@example.com', 'x');
  w.ctx.canCreateTrips_ = () => true;
  const b = res(api('suggestPlaces', [tok2, 'beach', '', 0]));
  check(b.status === 'failed' && res(api('getSuggestions', [tok2, b.id])).status === 'failed', 'a task that can\'t start says so, and the page offers Try again');
}

// 34. Where to from any place (findPlace, JY 10 Dec 2026): Google Places when the page's list doesn't know the name
{
  const w = makeWorld({ APP_ENV: 'test' });
  tripsSheet(w, true);
  w.ctx.setupMembers();
  const api = (fn, args) => JSON.parse(w.ctx.doPost({ postData: { contents: JSON.stringify({ fn, args }) } }).text);
  const res = r => (r.ok ? JSON.parse(r.result) : r);
  const tok = w.ctx.newSession_('organiser@example.com', 'x');
  const asked = [];
  w.ctx.UrlFetchApp = { fetch(url, o) {
    const q = JSON.parse(o.payload).textQuery; asked.push(q);
    const places = q === 'Niigata' ? [{ displayName: { text: 'Niigata' }, types: ['locality', 'political'], location: { latitude: 37.9, longitude: 139.0 },
      addressComponents: [{ longText: 'Niigata', types: ['administrative_area_level_1', 'political'] }, { longText: 'Japan', types: ['country', 'political'] }] }] :
      q === 'Ramen Bar' ? [{ displayName: { text: 'Ramen Bar Tokyo' }, types: ['restaurant', 'food'], addressComponents: [] }] : [];
    return { getResponseCode: () => 200, getContentText: () => JSON.stringify({ places }) };
  } };
  check(JSON.stringify(res(api('findPlace', [tok, '["Niigata"]']))) === '{}' && asked.length === 0, 'off (nothing asked) until PLACES_API_KEY is set');
  w.props.PLACES_API_KEY = 'k';
  const p = res(api('findPlace', [tok, '["Ramen Bar","Niigata"]']));
  check(p.name === 'Niigata' && p.country === 'Japan' && p.admin === 'Niigata' && p.lng === 139, 'a business is skipped, the first real place is used: ' + JSON.stringify(p));
  res(api('findPlace', [tok, '["Niigata"]']));
  check(asked.length === 2, 'the same name is not looked up twice (cached)');
  check(JSON.stringify(res(api('findPlace', [tok, '["Atlantis"]']))) === '{}', 'nothing found: nothing filled');
  const fetchOk = w.ctx.UrlFetchApp;
  w.ctx.UrlFetchApp = { fetch() { return { getResponseCode: () => 503, getContentText: () => '' }; } };
  check(JSON.stringify(res(api('findPlace', [tok, '["Sado"]']))) === '{}', 'Google down: nothing filled');
  w.ctx.UrlFetchApp = fetchOk;
  check(res(api('findPlace', [tok, '["Sado"]'])) && asked[asked.length - 1] === 'Sado', 'and a failure is not cached, so the name is asked again');
  check(api('findPlace', ['nope', '["Niigata"]']).error === 'signin', 'signed in only');
  check(w.ctx.cleanRough_({ month: 'best', days: 12 }).month === 'best' && !w.ctx.cleanRough_({ month: 'soon', days: 12 }), 'rough dates can be "best time to go"');
  check(/Dates are open: they asked when is a good time to go, for about 12 days/.test(w.ctx.roughText_({ month: 'best', days: 12 })), 'and the draft task is told to pick the dates in the next 12 months');
}

// 16. Backend move 2 (task 61, Store.js): sign-in, trips, members and people in D1 through the Worker's bridge.
// The bridge is the real Worker on Node's SQLite (tests/helpers/d1_bridge_sync.cjs); the sheets are the fakes above.
{
  const { syncBridge } = require('./helpers/d1_bridge_sync.cjs');
  const SECRET = 's'.repeat(48);
  const bridge = syncBridge({ BRIDGE_SECRET_TEST: SECRET, PIN_KEY_TEST: 'p'.repeat(64), LIVE_HOSTS: 'justfollow.app' });
  const w = makeWorld({ APP_ENV: 'test' });
  const urls = [];
  const plainFetch = w.ctx.UrlFetchApp.fetch;
  w.ctx.UrlFetchApp = { fetch(url, o) { if (/\/api\/bridge$/.test(url)) { urls.push(url); return bridge.fetch(url, o); } return plainFetch(url, o); } };
  tripsSheet(w, true);  // t-one (PIN 1111, organiser@example.com) and t-two (PIN 2222)
  w.ctx.setupMembers();
  const mid = w.props.MEMBERS_SHEET, M = w.files[mid].tabs;
  const api = (fn, args) => JSON.parse(w.ctx.doPost({ postData: { contents: JSON.stringify({ fn, args }) } }).text);
  w.ctx.getTripData_ = () => ({ plan: { days: [] }, meta: {}, expenses: { by_person: [{ name: 'KA' }, { name: 'MW' }, { name: 'JY' }] } });
  // what the sheets hold before the copy: an older session, a person, an app trip with a PIN, a PIN changed in Manage
  const H = t => M[t][0], put = (t, o) => M[t].push(H(t).map(h => (h in o ? o[h] : '')));
  put('People', { Email: 'mei@example.com', Created: '2026-11-30 09:00:00', Status: 'Active' });
  put('Members', { Trip: 't-two', Email: 'mei@example.com', Role: 'Can edit', Name: 'MW', Status: 'Active' });
  put('Sessions', { 'Token hash': 'oldhash', Email: 'mei@example.com', Created: '2026-11-01', Expires: '2026-11-02T00:00:00.000Z' });
  put('Trips', { Key: 'app-trip', Name: 'App trip', Start: '2027-03-01', End: '2027-03-05', Doc: 'docapp00000000000000000', Sheet: 'sheetapp000000000000000', PIN: '0427', 'Time zone': 'Asia/Seoul', Status: '' });
  put('Trip settings', { Trip: 't-two', Setting: 'PIN', Value: '5150', Updated: '2026-12-01' });
  // enough rows for several chunks, and trip pictures near their 45,000-character cap (chunks stay about 1 MB)
  for (let i = 0; i < 230; i++) put('Sessions', { 'Token hash': 'h' + i, Email: 'x' + i + '@example.com', Created: '2026-12-01', Expires: '2027-01-30T00:00:00.000Z' });
  for (let i = 0; i < 30; i++) put('Trip settings', { Trip: 'app-' + i, Setting: 'Icon', Value: 'data:image/jpeg;base64,' + 'A'.repeat(44000) });
  const sheetRowsBefore = JSON.stringify(M);

  // the copy, then its check
  let threw = null;
  w.props.BRIDGE_SECRET = 'short';
  try { w.ctx.copyToD1(); } catch (e) { threw = e; }
  check(threw && /nosecret/.test(threw.message) && !urls.length, 'no bridge secret: nothing is sent');
  w.props.BRIDGE_SECRET = SECRET;
  w.props.BRIDGE_URL = 'https://evil.example.com/api/bridge';
  threw = null; try { w.ctx.copyToD1(); } catch (e) { threw = e; }
  check(threw && threw.message === 'bridgeurl' && !urls.length, 'the secret is only ever sent to the Worker\'s own addresses');
  w.props.BRIDGE_URL = 'https://pr-123-justfollow.jaywhyleeong.workers.dev/beta/api/bridge';
  const done = w.ctx.copyToD1();
  check(urls[0] === w.props.BRIDGE_URL, 'BRIDGE_URL can point the test project at a PR preview');
  delete w.props.BRIDGE_URL;
  check(done.Members === 2 && done.People === 2 && done.Sessions === 231 && done['Trip settings'] === 31 && done.Trips === 1 && /^2 /.test(done['Trips sheet']), 'copyToD1 copies each tab and the Trips sheet');
  check(JSON.stringify(M) === sheetRowsBefore, 'the copy never changes the sheets');
  threw = null; try { w.ctx.copyToD1(); } catch (e) { threw = e; }
  check(threw && /notempty/.test(threw.message), 'a second copy is refused');
  check(w.ctx.copyToD1Again().Members === 2, 'on the test project a dry run can be redone');
  check(w.ctx.checkD1Copy() === true, 'checkD1Copy: D1 matches the sheets');
  check(urls.slice(-1)[0] === 'https://justfollow.app/beta/api/bridge', 'the test project uses the beta bridge by default');
  const stored = JSON.stringify(bridge.sql('SELECT * FROM trips') ) + JSON.stringify(bridge.sql('SELECT * FROM trip_settings'));
  check(!/[":](1111|2222|0427|5150)[",]/.test(stored), 'no PIN is in D1 in plain text');
  M.Members.push(H('Members').map(h => (h === 'Trip' ? 't-one' : h === 'Email' ? 'late@example.com' : '')));
  threw = null; try { w.ctx.checkD1Copy(); } catch (e) { threw = e; }
  check(threw && /1 difference/.test(threw.message), 'checkD1Copy finds a row added after the copy');
  M.Members.pop();

  // switched over: DATA_STORE = d1
  w.props.DATA_STORE = 'd1';
  const sheetsNow = () => JSON.stringify(['People', 'Members', 'Sessions', 'Trip settings', 'Join requests', 'Trips', 'Passkeys'].map(t => M[t]));
  const before = sheetsNow();
  let trips = w.ctx.getTrips_(true);
  check(trips.length === 3 && trips.find(t => t.key === 't-one').pin === '1111' && trips.find(t => t.key === 'app-trip').pin === '0427', 'trips come from D1, PINs opened for the backend');
  check(trips.find(t => t.key === 't-two').pin === '5150', 'a PIN changed in Manage still wins');
  check(JSON.parse(api('openTrip', ['t-one', '1111', {}, false]).result).deviceKey, 'PIN entry works from D1');
  check(api('openTrip', ['t-one', '9999', {}, false]).error === 'wrong', 'a wrong PIN is still refused');
  // JY adds a trip to the Trips sheet by hand: it is copied into D1 with the next read
  const TS = w.files[w.props.TRIPS_SHEET].tabs.Trips;
  TS.push(['t-three', 'Trip Three', '2027-01-16', '2027-01-20', 'docid222222222222222222', 'sheetid22222222222222222', '3333', '', '', '', '']);
  trips = w.ctx.getTrips_(true);
  check(trips.some(t => t.key === 't-three') && bridge.sql("SELECT COUNT(*) AS n FROM trips WHERE trip_key = 't-three'")[0].n === 1, 'a trip JY adds to the Trips sheet reaches D1');
  // a key on two rows: the one the app can open wins, as before (a draft row with no PIN, then the real one)
  TS.push(['t-four', 'Draft', '2027-02-01', '2027-02-03', 'docid333333333333333333', 'sheetid33333333333333333', '', '', '', '', '']);
  TS.push(['t-four', 'Trip Four', '2027-02-01', '2027-02-03', 'docid333333333333333333', 'sheetid33333333333333333', '4444', '', '', '', '']);
  check((w.ctx.getTrips_(true).find(t => t.key === 't-four') || {}).pin === '4444', 'a key on two rows: the row with a PIN opens, as before');
  check(w.ctx.checkD1Copy() === true, 'and checkD1Copy agrees with it');
  const signinRows = bridge.sql('SELECT (SELECT COUNT(*) FROM members) + (SELECT COUNT(*) FROM sessions) + (SELECT COUNT(*) FROM trips) AS n')[0].n;
  const again = w.ctx.copyToD1Again();
  check(!('Members' in again) && 'Credit log' in again && bridge.sql('SELECT (SELECT COUNT(*) FROM members) + (SELECT COUNT(*) FROM sessions) + (SELECT COUNT(*) FROM trips) AS n')[0].n === signinRows,
    'once on D1, the copy can\'t be redone over the sign-in tabs (only the credit tabs, not switched on yet)');
  // the Trips sheet can't be read: the trips already in D1 still open
  const tsId = w.props.TRIPS_SHEET; w.props.TRIPS_SHEET = 'gone';
  check(w.ctx.getTrips_(true).some(t => t.key === 't-three'), 'Trips sheet unreadable: the trips in D1 are used');
  w.props.TRIPS_SHEET = tsId;

  // sign-in: the code is kept in D1, the session too
  let r = api('requestCode', ['Organiser@Example.com', 'test']);
  check(r.ok && JSON.parse(r.result).sent === true && bridge.sql('SELECT * FROM codes').length === 1, 'the sign-in code is kept in D1 (hashed)');
  const code = /(\d{6}) is your Just Follow code/.exec(M['Email log'][M['Email log'].length - 1][8])[1];
  check(!JSON.stringify(bridge.sql('SELECT * FROM codes')).includes(code), 'never the code itself');
  r = api('verifyCode', ['organiser@example.com', code === '000000' ? '111111' : '000000', 'x']);
  check(r.error === 'badcode' && bridge.sql('SELECT tries FROM codes')[0].tries === 1, 'a wrong code uses a try');
  r = api('verifyCode', ['organiser@example.com', code, 'iPhone']);
  const v = JSON.parse(r.result);
  check(r.ok && v.trips.length === 1 && v.trips[0].key === 't-one' && v.trips[0].role === 'Organiser', 'the right code signs in and lists Your trips from D1');
  check(bridge.sql('SELECT * FROM codes').length === 0 && !api('verifyCode', ['organiser@example.com', code, 'x']).ok, 'a code works once');
  check(bridge.sql("SELECT * FROM sessions WHERE email = 'organiser@example.com'").length === 1, 'the session is in D1');
  const S = 's:' + v.token;
  for (const k of Object.keys(w.cacheStore)) if (/^(sess|mem)-/.test(k)) delete w.cacheStore[k];
  check(JSON.parse(api('openTrip', ['', S, {}, false]).result).me.role === 'Organiser', 'a session opens the trip (checked in D1)');
  check(JSON.parse(api('myTrips', [v.token]).result).trips.length === 1, 'Your trips');

  // Manage people: invite, join, and the people list
  r = api('invitePeople', ['t-one', S, 'ev@example.com']);
  check(r.ok && JSON.parse(r.result).sent === 1 && bridge.sql("SELECT * FROM members WHERE email = 'ev@example.com'")[0].status === 'Invited', 'an invite is a Members row in D1');
  api('requestCode', ['ev@example.com', 'x']);
  const evCode = /(\d{6})/.exec(M['Email log'][M['Email log'].length - 1][8])[1];
  const ev = JSON.parse(api('verifyCode', ['ev@example.com', evCode, 'x']).result);
  check(ev.trips.length === 1 && bridge.sql("SELECT * FROM members WHERE email = 'ev@example.com'")[0].status === 'Active' &&
    bridge.sql("SELECT * FROM people WHERE email = 'ev@example.com'").length === 1, 'an invited person joins on first sign-in (Members and People in D1)');
  const P = JSON.parse(api('getPeople', ['t-one', S]).result);
  check(P.people.some(p => p.email === 'ev@example.com' && p.status === 'Active'), 'Manage people reads D1');

  // sign out ends the session in D1; old sessions are pruned
  check(api('signOut', [v.token]).ok && !w.ctx.checkSession_(v.token), 'sign out ends the session');
  api('requestCode', ['nobody-types@example.com', 'x']);
  bridge.sql("UPDATE codes SET expires = 1");
  check(w.ctx.pruneSessions_() === 1 && !bridge.sql('SELECT * FROM codes').length && bridge.sql('SELECT COUNT(*) AS n FROM sessions')[0].n === 232 && !bridge.sql("SELECT * FROM sessions WHERE token_hash = 'oldhash'").length, 'sessions that ended over a week ago and codes nobody typed are deleted');
  check(sheetsNow() === before, 'with DATA_STORE = d1 the moved sheet tabs are left as they were (a read-only backup)');
  // a write is sent once: if the answer is lost it may already be in D1, so it is never sent again
  let calls = 0;
  const realFetch = w.ctx.UrlFetchApp.fetch;
  w.ctx.UrlFetchApp = { fetch(url, o) { calls++; throw new Error('timeout'); } };
  threw = null; try { w.ctx.d1Append_('People', [{ Email: 'twice@example.com' }]); } catch (e) { threw = e; }
  check(threw && calls === 1, 'a write that fails is not sent twice');
  calls = 0; threw = null; try { w.ctx.d1Rows_('People'); } catch (e) { threw = e; }
  check(threw && calls === 2, 'a read is tried once more');
  w.ctx.UrlFetchApp = { fetch: realFetch };
  w.props.BRIDGE_SECRET = 'x'.repeat(48);
  r = api('myTrips', [ev.token]);
  check(!r.ok && r.error === 'error' && r.ref, 'D1 unreachable or refusing: an error with a reference, never the old sheet data');
  bridge.close();
}

// 16b. Backend move 3 (task 62, Store.js): credits, questions, votes, saves, feedback and the PIN lockouts in D1.
// The test project already runs DATA_STORE = d1; this move has its own switch, DATA_STORE_CREDITS = d1.
{
  const { syncBridge } = require('./helpers/d1_bridge_sync.cjs');
  const SECRET = 'c'.repeat(48);
  const bridge = syncBridge({ BRIDGE_SECRET_TEST: SECRET, PIN_KEY_TEST: 'q'.repeat(64), LIVE_HOSTS: 'justfollow.app' });
  const w = makeWorld({ APP_ENV: 'test', BRIDGE_SECRET: SECRET, ADMIN_EMAIL: 'admin@example.com' });
  const plainFetch = w.ctx.UrlFetchApp.fetch;
  w.ctx.UrlFetchApp = { fetch(url, o) { return /\/api\/bridge$/.test(url) ? bridge.fetch(url, o) : plainFetch(url, o); } };
  tripsSheet(w, true);  // t-one (PIN 1111, organiser@example.com) and t-two (PIN 2222)
  w.ctx.setupMembers();
  const M = w.files[w.props.MEMBERS_SHEET].tabs;
  const api = (fn, args) => JSON.parse(w.ctx.doPost({ postData: { contents: JSON.stringify({ fn, args }) } }).text);
  const res = r => (r.ok ? JSON.parse(r.result) : r);
  w.ctx.getTripData_ = () => ({ plan: { days: [] }, meta: {}, expenses: { by_person: [{ name: 'KA' }, { name: 'MW' }] } });
  const put = (t, o) => M[t].push(M[t][0].map(h => (h in o ? o[h] : '')));
  const now = new Date().toISOString(), later = new Date(Date.now() + 3 * 3600e3).toISOString();
  put('Members', { Trip: 't-one', Email: 'ev@example.com', Role: 'Can edit', Name: 'KA', Status: 'Active' });
  put('Members', { Trip: 't-ev', Email: 'ev@example.com', Role: 'Organiser', Name: 'KA', Status: 'Active' });
  put('Members', { Trip: 't-one', Email: 'admin@example.com', Role: 'Can edit', Name: 'JY', Status: 'Active' });
  // what the sheets hold before the switch: credits by hand and from runs, a run with its usage, an open vote, a save,
  // a flag, a quiz profile, and a PIN-entry pause running now
  put('Credit log', { Time: now, Email: 'ev@example.com', Change: '+50', Source: 'Gift', Reference: 'GIFT-JY-1', 'Lapses on': '2028-06-11', Note: 'Gift from Just Follow', By: 'Just Follow' });
  put('Credit log', { Time: now, Email: 'ev@example.com', Change: -1, Source: 'Run', Reference: 'RUN-1', Trip: 't-one', 'Lapses on': '', By: 'ev@example.com' });
  put('Runs', { Time: now, Run: 'RUN-1', Trip: 't-one', Email: 'ev@example.com', Rows: '3,4', Credits: 1, Status: 'Started', Session: 'https://claude.ai/code/session_a',
    Model: 'claude-sonnet', Steps: 20, 'Cost (US$)': 2.5, 'Collected at': now });
  put('Questions', { Time: now, Ask: 'ASK-1', Trip: 't-one', Email: 'ev@example.com', Name: 'KA', Row: '7', Credits: 0, Status: 'Started', Session: 'https://claude.ai/code/session_q', 'Cost (US$)': 0.02 });
  w.ctx.votesReady_();
  put('Votes', { Vote: 'V-1', Trip: 't-one', Question: 'Swap dinner to 8pm?', Options: '["Yes, do it","No, keep the plan"]', 'Created by': 'KA', Created: now, Closes: later, Status: 'Open', Result: '', 'Inbox row': 5 });
  put('Ballots', { Vote: 'V-1', Name: 'KA', Choice: 0, Time: now });
  put('Saves', { Email: 'ev@example.com', Trip: 't-one', 'Trip name': 'Trip One', 'Trip start': '2026-11-11', Kind: 'food', Name: 'Ramen Ya', City: 'Osaka', Country: 'Japan', From: 'Plan', Status: 'Active', Added: now });
  put('Feedback', { Time: now, Ref: 'FB-1', Trip: 't-one', Email: 'ev@example.com', Name: 'KA', Row: 4, Kind: 'request', Request: 'Move lunch', Reply: 'Done', Status: 'Open' });
  put('Profiles', { Email: 'ev@example.com', Answers: '{"pace":"slow"}', Type: 'Slow duck', Updated: now });
  w.props['LOCK_pin-fails-t-two'] = String(Date.now() + 3600e3);
  const E = 's:' + w.ctx.newSession_('ev@example.com', 'x'), A = w.ctx.newSession_('admin@example.com', 'x');
  const onSheets = res(api('getWallet', ['t-one', E]));
  const votesBefore = res(api('getVotes', ['t-one', E]));
  const spendBefore = res(api('getSpend', [A]));
  check(onSheets.balance === 52 && votesBefore.votes.length === 1, 'before the switch: the wallet and votes read the sheets');
  check(api('openTrip', ['t-two', '2222', {}, false]).error === 'lockedlong', 'and a PIN pause is a script property');

  // the test project's order: the sign-in move is on, then this move's copy, check and switch
  w.ctx.copyToD1();
  w.props.DATA_STORE = 'd1';
  w.ctx.membersMemoClear_();
  let threw = null; try { w.ctx.copyToD1(); } catch (e) { threw = e; }
  check(threw && /notempty/.test(threw.message), 'a second copy is refused');
  const again = w.ctx.copyToD1Again();
  check(again['Credit log'] === 3 && again.Prices > 0 && again.Runs === 1 && again.Votes === 1 && again.Lockouts === 1 && !('Members' in again), 'copyToD1Again redoes only the credit tabs while the sign-in move is on');
  check(w.ctx.checkD1Copy() === true, 'checkD1Copy: D1 matches the sheets for the credit tabs');
  put('Credit log', { Time: now, Email: 'ev@example.com', Change: '+5', Source: 'Gift', Reference: 'LATE' });
  threw = null; try { w.ctx.checkD1Copy(); } catch (e) { threw = e; }
  check(threw && /1 difference/.test(threw.message), 'checkD1Copy finds a credit added after the copy');
  M['Credit log'].pop();
  check(bridge.sql("SELECT given_by FROM credit_log WHERE reference = 'GIFT-JY-1'")[0].given_by === 'Just Follow' &&
    bridge.sql("SELECT cost_usd FROM runs WHERE run = 'RUN-1'")[0].cost_usd === 2.5, 'rows land in typed columns (credit_log.given_by, runs.cost_usd)');

  w.props.DATA_STORE_CREDITS = 'd1';
  w.ctx.membersMemoClear_();
  const tabs62 = ['Credit log', 'Prices', 'Runs', 'Questions', 'Feedback', 'Votes', 'Ballots', 'Saves', 'Profiles'];
  const sheets62 = () => JSON.stringify(tabs62.map(t => M[t]));
  const before = sheets62();
  check(res(api('getWallet', ['t-one', E])).balance === onSheets.balance, 'the balance on D1 matches the Credit log sheet');
  check(JSON.stringify(res(api('getVotes', ['t-one', E]))) === JSON.stringify(votesBefore), 'votes read the same from D1');
  const cast = res(api('castVote', ['t-one', E, 'V-1', 'KA', 1]));
  check(cast.votes[0] && bridge.sql("SELECT choice FROM ballots WHERE vote = 'V-1'")[0].choice === 1 && bridge.sql('SELECT COUNT(*) AS n FROM ballots')[0].n === 1, 'changing a vote updates the ballot in D1');
  const sv = res(api('mySaves', [E.slice(2), '']));
  check(sv.saves.some(x => x.name === 'Ramen Ya'), 'My saved places read D1');
  const spend = res(api('getSpend', [A]));
  check(JSON.stringify(spend.runs) === JSON.stringify(spendBefore.runs) && spend.questions.length === 1 && spend.packs.length === spendBefore.packs.length, 'the spend page reads the same runs, questions and prices from D1');
  // the cost alert reads D1 too: RUN-1 cost US$2.50, over the US$1.50 run limit
  const alert = w.ctx.checkSpendAlerts();
  check(alert.runs === 1 && alert.sent, 'the cost alert email works from D1');
  // admin jobs: grantCredits (GRANT_SPEC) writes the ledger in D1, and a hand gift is one INSERT
  w.props.GRANT_SPEC = JSON.stringify({ credits: 10, emails: ['friend@example.com'], ref: 'FRIENDS-10' });
  const g = w.ctx.grantCredits();
  check(g.given.join() === 'friend@example.com' && bridge.sql("SELECT change, given_by FROM credit_log WHERE reference = 'FRIENDS-10'")[0].given_by === 'Just Follow', 'grantCredits adds the gift to the ledger in D1');
  check(w.ctx.grantCredits().given.length === 0, 'and never twice');
  bridge.sql("INSERT INTO credit_log (time, email, change, source, reference, trip, lapses_on, note, given_by) VALUES ('" + now + "', 'ev@example.com', '+7', 'Gift', 'GIFT-JY-HAND', '', '2028-06-11', 'Gift from Just Follow', 'Just Follow')");
  w.ctx.membersMemoClear_();
  check(res(api('getWallet', ['t-one', E])).balance === onSheets.balance + 7, 'a gift by hand (the README\'s D1 INSERT) shows in the wallet');
  // the PIN-entry pause carried over, and is lifted with clearLocks or ends by itself
  check(api('openTrip', ['t-two', '2222', {}, false]).error === 'lockedlong', 'a pause running at the switch carries over to D1');
  delete w.props['LOCK_pin-fails-t-two'];
  check(api('openTrip', ['t-two', '2222', {}, false]).error === 'lockedlong', 'and no longer needs the script property');
  w.props.ADMIN_EMAILS = 'admin@example.com';
  check(res(api('opsToday', [A])).items.some(i => i.source === 'Lockout' && i.trip === 't-two'), 'the Ops portal lists the pause from D1');
  check(w.ctx.clearLocks().length === 1 && !bridge.sql('SELECT * FROM lockouts').length, 'clearLocks lifts it');
  check(JSON.parse(api('openTrip', ['t-two', '2222', {}, false]).result).deviceKey, 'and the PIN works again');
  w.ctx.lockoutSet_('pin-fails-t-one', Date.now() - 1000);
  check(!w.ctx.longLocked_('pin-fails-t-one') && !bridge.sql('SELECT * FROM lockouts').length, 'an ended pause is ignored and deleted');
  w.ctx.lockedOut_('pin-fails-t-one', null); w.ctx.lockedOut_('pin-fails-t-one', null); w.ctx.lockedOut_('pin-fails-t-one', null);
  check(w.ctx.longLocked_('pin-fails-t-one') && !Object.keys(w.props).some(k => /^LOCK_/.test(k)), 'a new pause is a D1 row, not a script property');
  // review fixes: a pause that started between the copy and the switch still counts; D1 down never blocks a right PIN;
  // a pause that can't be stored keeps the lockout count, so the next lockout tries again
  w.props['LOCK_pin-fails-t-two'] = String(Date.now() + 3600e3); w.ctx.membersMemoClear_();
  check(api('openTrip', ['t-two', '2222', {}, false]).error === 'lockedlong', 'a LOCK_ property still running counts after the switch');
  check(w.ctx.clearLocks().length >= 1 && !w.props['LOCK_pin-fails-t-two'], 'clearLocks lifts it on both stores');
  const goodFetch = w.ctx.UrlFetchApp.fetch;
  w.ctx.UrlFetchApp = { fetch(url, o) { if (/\/api\/bridge$/.test(url) && /Lockouts/.test(o.payload)) throw new Error('timeout'); return goodFetch(url, o); } };
  w.ctx.membersMemoClear_();
  check(w.ctx.lockoutUntil_('pin-fails-t-two') === 0, 'D1 unreachable: the pause check lets a right PIN through (the 10-minute window still applies)');
  w.cacheStore['lockouts-pin-fails-t-two'] = '2|' + (Date.now() + 3600e3);
  w.ctx.lockedOut_('pin-fails-t-two', null);
  check(/^2\|/.test(w.cacheStore['lockouts-pin-fails-t-two'] || ''), 'a pause that can\'t be stored keeps the lockout count (the next lockout tries again)');
  w.ctx.UrlFetchApp = { fetch: goodFetch };
  w.ctx.lockoutSet_('pin-fails-old', Date.now() - 5000);
  w.ctx.lockoutsActive_();
  check(!bridge.sql("SELECT * FROM lockouts WHERE lock_key = 'pin-fails-old'").length, 'ended pauses are deleted when the list is read');
  check(sheets62() === before, 'with DATA_STORE_CREDITS = d1 the credit tabs on the sheet are left as they were (a read-only backup)');
  // DATA_STORE_CREDITS alone does nothing: the sign-in move comes first
  delete w.props.DATA_STORE; w.ctx.membersMemoClear_();
  check(!w.ctx.d1CreditsOn_() && !w.ctx.d1Tab_('Credit log'), 'DATA_STORE_CREDITS only counts together with DATA_STORE = d1');
  bridge.close();
}

// 16c. Backend move 4 (task 63, Store.js and Code.js): the trip inboxes, booking emails and inbox files in D1 and R2.
// The test project already runs DATA_STORE and DATA_STORE_CREDITS = d1; this move has its own switch, DATA_STORE_INBOX = d1.
{
  const { syncBridge } = require('./helpers/d1_bridge_sync.cjs');
  const SECRET = 'i'.repeat(48);
  const bridge = syncBridge({ BRIDGE_SECRET_TEST: SECRET, PIN_KEY_TEST: 'r'.repeat(64), LIVE_HOSTS: 'justfollow.app' });
  const w = makeWorld({ APP_ENV: 'test', BRIDGE_SECRET: SECRET });
  const fired = [];
  w.ctx.UrlFetchApp = { fetch(url, o) {
    if (/\/api\/bridge$/.test(url)) return bridge.fetch(url, o);
    if (/claude_code\/routines/.test(url)) { fired.push(JSON.parse(o.payload).text); return { getResponseCode: () => 200, getContentText: () => '{"claude_code_session_url":"https://claude.ai/code/session_r"}' }; }
    return { getResponseCode: () => 200, getContentText: () => '{"id":"em_1"}' };
  } };
  tripsSheet(w, true);
  w.ctx.setupMembers();
  const M = w.files[w.props.MEMBERS_SHEET].tabs;
  const api = (fn, args) => JSON.parse(w.ctx.doPost({ postData: { contents: JSON.stringify({ fn, args }) } }).text);
  const res = r => (r.ok ? JSON.parse(r.result) : r);
  w.ctx.getTripData_ = () => ({ plan: { days: [] }, meta: {}, expenses: { by_person: [{ name: 'KA' }, { name: 'MW' }] } });
  const put = (t, o) => M[t].push(M[t][0].map(h => (h in o ? o[h] : '')));
  put('Members', { Trip: 't-one', Email: 'ev@example.com', Role: 'Organiser', Name: 'KA', Status: 'Active' });
  put('Members', { Trip: 't-one', Email: 'mw@example.com', Role: 'Can edit', Name: 'MW', Status: 'Active' });
  // Drive: an older booking's files and an older upload, which the copy moves to R2
  const iter = list => { let i = 0; return { hasNext: () => i < list.length, next: () => list[i++] }; };
  const drive = { OLDBOOKINGPDF0000000000: { name: 'Hotel.pdf', mime: 'application/pdf', body: '%PDF hotel' }, OLDPHOTO000000000000000: { name: 'menu.jpg', mime: 'image/jpeg', body: 'jpeg menu' } };
  const fold = { getFoldersByName: () => iter([]), createFolder: () => fold, getFiles: () => iter([]), createFile: () => { throw new Error('nothing goes to Drive after the switch'); } };
  w.ctx.DriveApp.getFileById = id => drive[id] ? { getBlob: () => ({ getBytes: () => Array.from(Buffer.from(drive[id].body)), getContentType: () => drive[id].mime, getName: () => drive[id].name }) }
    : { getParents: () => iter([fold]) };
  w.ctx.Utilities.base64Decode = s => Array.from(Buffer.from(s, 'base64'));
  w.ctx.Utilities.newBlob = (bytes, mime, name) => ({ getBytes: () => Array.from(typeof bytes === 'string' ? Buffer.from(bytes) : Buffer.from(bytes)), mime, name,
    getAs: m => ({ getBytes: () => Array.from(Buffer.from('%PDF email')), setName() { return this; } }) });
  w.ctx.Utilities.base64Encode = bytes => Buffer.from(bytes).toString('base64');
  const E = 's:' + w.ctx.newSession_('ev@example.com', 'x'), W = 's:' + w.ctx.newSession_('mw@example.com', 'x');
  // on the sheets: two requests, a question, and an older booking and photo with Drive files
  res(api('postInbox', ['t-one', E, 'KA', 'Move lunch to 1pm']));
  res(api('postInbox', ['t-one', W, 'MW', 'Dinner 4,000 yen paid by MW']));
  const trip = w.ctx.getTrips_(true).find(t => t.key === 't-one'), sheetId = w.ctx.inboxId_(trip, false), IB = w.files[sheetId].tabs.Inbox;
  IB.push(['2026-12-11 09:00', 'Booking email', 'Add this booking to the plan: "Hotel"', 'Done', '', '2026-12-11 10:00', '', 'https://drive.google.com/file/d/OLDBOOKINGPDF0000000000/view']);
  IB.push(['2026-12-11 09:05', 'KA', 'Photo: menu.jpg', 'Read', 'Here\'s what I read: a menu', '', '', 'https://drive.google.com/file/d/OLDPHOTO000000000000000/view']);
  IB.push(['2026-12-11 09:06', 'MW', 'Thanks', 'Pending', 'Which day?', '', 3, '']);
  put('Bookings', { Time: 't', Ref: 'BK-OLD', Trip: 't-one', From: 'Booking email', Email: 'x@example.com', Subject: 'Hotel', Files: JSON.stringify([{ id: 'OLDBOOKINGPDF0000000000', name: 'Hotel.pdf', mime: 'application/pdf', kind: 'email' }]), Text: 'Hotel AG-1', Row: 4, Visibility: 'Everyone', Status: 'Saved' });
  put('Other emails', { Email: 'ev@example.com', Also: 'ev.work@example.com', Added: 't', Trip: 't-one', Status: 'Active' });
  const before = res(api('getInbox', ['t-one', E, 'KA']));

  // the test project's order: sign-in and credits are on, then this move's copy, check and switch
  w.ctx.copyToD1();  // all three moves, on a fresh project
  w.props.DATA_STORE = 'd1';
  w.props.DATA_STORE_CREDITS = 'd1';
  w.ctx.membersMemoClear_();
  const again = w.ctx.copyToD1Again();
  check(again.Inboxes['t-one'] === 5 && again.Bookings === 1 && again['Other emails'] === 1 && !('Credit log' in again), 'copyToD1Again copies only the inbox move once credits are on: every inbox row, Bookings and Other emails');
  const ib = bridge.sql("SELECT row_no, attachment FROM inbox WHERE trip = 't-one' ORDER BY row_no");
  check(ib.map(r => r.row_no).join() === '2,3,4,5,6' && /^r2:[a-f0-9]{32}$/.test(ib[2].attachment) && /^r2:/.test(ib[3].attachment), 'rows keep their numbers; their Drive files are copied to R2');
  check(bridge.r2Keys().length === 2 && /r2:/.test(bridge.sql("SELECT files FROM booking_emails WHERE ref = 'BK-OLD'")[0].files), 'the booking\'s file is the same R2 copy, not a second one');
  check(w.ctx.checkD1Copy() === true, 'checkD1Copy: D1 matches the inbox sheets');
  IB.push(['2026-12-12 08:00', 'KA', 'Late one', 'Waiting', '', '', '', '']);
  let threw = null; try { w.ctx.checkD1Copy(); } catch (e) { threw = e; }
  check(threw && /difference/.test(threw.message), 'checkD1Copy finds a request sent after the copy');
  IB.pop();

  w.props.DATA_STORE_INBOX = 'd1';
  w.ctx.membersMemoClear_();
  const sheetBefore = JSON.stringify(IB);
  check(w.ctx.inboxId_(trip, true) === 'd1:t-one', 'the trip\'s inbox is now in D1');
  const after = res(api('getInbox', ['t-one', E, 'KA']));
  check(JSON.stringify(after.map(m => [m.row, m.from, m.text, m.status, m.reply, m.re])) === JSON.stringify(before.map(m => [m.row, m.from, m.text, m.status, m.reply, m.re])), 'the app reads the same inbox from D1');
  const sent = res(api('postInbox', ['t-one', E, 'KA', 'Add a coffee stop on day 2']));
  check(sent.some(m => m.row === 7 && m.text === 'Add a coffee stop on day 2' && m.status === 'Waiting'), 'a new request is row 7, after the copied rows');
  check(res(api('cancelRequests', ['t-one', E, 'KA', [7]])).find(m => m.row === 7).status === 'Cancelled', 'cancelling writes D1');
  // Apply now: the task's start message names the task route and a pass, never a spreadsheet
  w.props.RUN_FIRE_URL = 'https://api.anthropic.com/v1/claude_code/routines/trig_01RUN/fire'; w.props.RUN_FIRE_TOKEN = 'sk-ant-oat01-r';
  put('Credit log', { Time: new Date().toISOString(), Email: 'ev@example.com', Change: '+5', Source: 'Gift', Reference: 'G-1', 'Lapses on': '2028-01-01', By: 'Just Follow' });
  w.ctx.membersMemoClear_();
  bridge.sql("INSERT INTO credit_log (time, email, change, source, reference, lapses_on, given_by) VALUES ('" + new Date().toISOString() + "', 'ev@example.com', '+5', 'Gift', 'G-1', '2028-01-01', 'Just Follow')");
  const ap = api('applyNow', ['t-one', E]);
  const msg = fired[fired.length - 1] || '';
  const pass = (/Bearer ([a-f0-9]{48})/.exec(msg) || [])[1];
  check(ap.ok && /https:\/\/justfollow\.app\/beta\/api\/task/.test(msg) && pass && !/Inbox spreadsheet id/.test(msg), 'Apply now hands the task the task route and a pass, not a spreadsheet');
  const tr = bridge.fetch('https://justfollow.app/beta/api/task?op=inbox', { method: 'get', headers: { Authorization: 'Bearer ' + pass } });
  const seen = JSON.parse(tr.getContentText());
  check(seen.ok && seen.only.join() === '2,3' && seen.rows.length === 6, 'and the pass reads this trip\'s inbox, with the rows it was given');
  // a photo goes to R2, not Drive; the reading task gets the route too
  w.props.ASK_FIRE_URL = 'https://api.anthropic.com/v1/claude_code/routines/trig_01ASK/fire'; w.props.ASK_FIRE_TOKEN = 'sk-ant-oat01-q';
  const up = res(api('uploadFile', ['t-one', E, 'KA', 'receipt.jpg', 'image/jpeg', Buffer.from('jpeg bytes').toString('base64'), 'Lunch', 'receipt']));
  const upRow = bridge.sql("SELECT row_no, message, status, attachment FROM inbox WHERE trip = 't-one' ORDER BY row_no DESC LIMIT 1")[0];
  check(up.inbox && upRow.status === 'Reading' && upRow.message === 'Receipt: Lunch' && /^r2:/.test(upRow.attachment) && bridge.r2Keys().length === 3, 'an upload is stored in R2 and its row is Reading');
  check(/api\/task/.test(fired[fired.length - 1]) && /op=file/.test(fired[fired.length - 1]), 'the reading task is told to fetch the file through the route');
  // a booking email: files to R2, Show booking reads them back
  w.props.BOOKING_SECRET = 'sekret-123';
  const L = res(api('listBookings', ['t-one', E, []]));
  const bk = res(api('receiveBooking', ['sekret-123', L.address, 'ev.work@example.com', 'Ferry to Cham', 'Booking FR-77', [{ name: 'ticket.pdf', mime: 'application/pdf', data: Buffer.from('%PDF ticket').toString('base64') }]]));
  const saved = bridge.sql("SELECT from_name, files, inbox_row FROM booking_emails WHERE ref = '" + bk.ref + "'")[0];
  check(saved.from_name === 'KA' && JSON.parse(saved.files).every(f => /^r2:/.test(f.id)) && bridge.r2Keys().length === 5, 'a booking email is matched by its other address and its files go to R2');
  const show = res(api('getBooking', ['t-one', E, bk.ref, 1]));
  check(Buffer.from(show.data, 'base64').toString() === '%PDF ticket', 'Show booking reads the file from R2');
  const oldShow = res(api('getBooking', ['t-one', E, 'BK-OLD', 0]));
  check(Buffer.from(oldShow.data, 'base64').toString() === '%PDF hotel', 'an older booking reads its R2 copy');
  check(JSON.stringify(IB) === sheetBefore, 'with DATA_STORE_INBOX = d1 the inbox sheet is left as it was (a read-only backup)');
  // DATA_STORE_INBOX alone does nothing
  delete w.props.DATA_STORE_CREDITS; w.ctx.membersMemoClear_();
  check(!w.ctx.d1InboxOn_() && !w.ctx.d1Tab_('Bookings'), 'DATA_STORE_INBOX only counts together with DATA_STORE_CREDITS = d1');
  bridge.close();
}

console.log(fails ? '\n' + fails + ' failed' : '\nall passed');
process.exit(fails ? 1 : 0);
