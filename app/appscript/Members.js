/**
 * The app's own data sheet ("Just Follow Members"), session helpers and the error log.
 *
 * The script creates the spreadsheet itself the first time it is needed (like the trip inboxes) and moves
 * it into the folder that holds the Trips sheet ("00 Just Follow/01 Build Project"), so it stays private.
 * The script only writes to sheets it made; trip docs and expense sheets are only read.
 * Its id is kept in script property MEMBERS_SHEET. The test backend (APP_ENV = test) makes its own
 * "TEST Just Follow Members", so testing never touches the live one.
 *
 * Nothing here runs while a trip opens: openTrip, refreshTrip and the inbox calls don't read this sheet.
 * Later tasks (sign-in, organiser tools, votes, profiles) build on these helpers.
 *
 * Tabs and columns are matched by name. New tabs are only ever added; existing tabs, columns and rows
 * are never moved, cleared or rebuilt. The one exception: pruneSessions_ deletes Sessions rows that ended
 * more than a week ago.
 */
var MEMBERS_TABS = {
  'People': ['Email', 'Name', 'Created', 'Last seen', 'Status'],
  'Members': ['Trip', 'Email', 'Role', 'Name', 'Added', 'Added by', 'Status'],
  'Sessions': ['Token hash', 'Email', 'Created', 'Expires', 'Device'],
  'Trip settings': ['Trip', 'Setting', 'Value', 'Updated', 'Updated by'],
  'Join requests': ['Time', 'Trip', 'Email', 'Name', 'Message', 'Status', 'Decided by', 'Decided at'],
  'Votes': ['Vote', 'Trip', 'Question', 'Options', 'Created by', 'Created', 'Closes', 'Status', 'Result'],
  'Ballots': ['Vote', 'Email', 'Choice', 'Time'],
  'Notification settings': ['Email', 'Trip', 'Setting', 'Value', 'Updated'],
  'Profiles': ['Email', 'Answers', 'Type', 'Updated'],
  'Error log': ['Time', 'Ref', 'Function', 'Trip', 'Person', 'Message', 'Detail'],
  // added 22 Nov 2026 (beta gate): emails sent (task 35), help requests (task 17), trips set up in the app (task 24)
  'Email log': ['Time', 'To', 'Kind', 'Trip', 'Provider', 'Status', 'Id', 'Count today', 'Body'],
  'Support': ['Time', 'Ref', 'Kind', 'Trip', 'Name', 'Email', 'Message', 'Details', 'Sent to', 'Status'],
  'Trips': ['Key', 'Name', 'Start', 'End', 'Doc', 'Sheet', 'PIN', 'Time zone', 'Place', 'Organiser email', 'Folder', 'Created', 'Status'],
  // added 22 Nov 2026: credits, the wallet and Apply now (Credits.js, tasks 19 to 21)
  'Credit log': ['Time', 'Email', 'Change', 'Source', 'Reference', 'Trip', 'Lapses on', 'Note', 'By'],
  'Prices': ['Id', 'Name', 'Credits', 'Price', 'Currency', 'Kind', 'On sale', 'From', 'For'],
  // usage columns (26 Nov 2026) are filled by the daily usage collector task, never by the app
  'Runs': ['Time', 'Run', 'Trip', 'Email', 'Rows', 'Credits', 'Status', 'Session', 'Note', 'Model', 'Steps', 'Input tokens', 'Cache write', 'Cache read', 'Output tokens', 'Cost (US$)', 'Duration (s)', 'Collected at'],
  // added 23 Nov 2026: questions answered by Claude (Ask.js, task 12)
  'Questions': ['Time', 'Ask', 'Trip', 'Email', 'Name', 'Row', 'Credits', 'Status', 'Session', 'Note', 'Model', 'Steps', 'Input tokens', 'Cache write', 'Cache read', 'Output tokens', 'Cost (US$)', 'Duration (s)', 'Collected at'],
  // added 26 Nov 2026: "Not right?" flags on finished requests (Feedback.js)
  'Feedback': ['Time', 'Ref', 'Trip', 'Email', 'Name', 'Row', 'Kind', 'Request', 'Reply', 'Status', 'Run', 'Session', 'Note'],
  // added 26 Nov 2026: bookings forwarded by email (Bookings.js, task 41)
  'Bookings': ['Time', 'Ref', 'Trip', 'From', 'Email', 'Subject', 'Files', 'Text', 'Row', 'Visibility', 'Status', 'Removed'],
  // added 30 Nov 2026: other addresses a person forwards bookings from ("This was me" on a saved booking, Bookings.js)
  'Other emails': ['Email', 'Also', 'Added', 'Trip', 'Status'],
  // added 1 Dec 2026: each person's own saved places and food, kept across trips (Saves.js, task 43 part 2)
  'Saves': ['Email', 'Trip', 'Trip name', 'Trip start', 'Kind', 'Name', 'City', 'Country', 'Area', 'Maps', 'From', 'Status', 'Marked', 'Added', 'Updated'],
  // added 9 Dec 2026: sign in with Face ID or fingerprint (Passkeys.js). Only public keys: nothing about a face or finger
  'Passkeys': ['Email', 'Credential', 'Public key', 'Alg', 'Count', 'User', 'Label', 'Added', 'Last used', 'Status', 'Removed']
};
var MEMBERS_TABS_VERSION = 'v9';  // bump when a tab is added above, so existing sheets get it on first use
var SESSION_DAYS = 60;            // how long a sign-in lasts (60 days, plan 22 Nov 2026)
var SESSION_CACHE_SECONDS = 600;  // a checked session is trusted from the cache for 10 minutes

function membersTitle_() {
  return (isTest_() ? 'TEST ' : '') + 'Just Follow Members';
}

/** The Members spreadsheet id, or null. create: make it (with every tab) if it doesn't exist yet. */
function membersId_(create) {
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty('MEMBERS_SHEET');
  if (id || !create) return id;
  var lock = scriptLock_(20000);
  try {
    id = props.getProperty('MEMBERS_SHEET');
    if (id) return id;
    var ss = Sheets.Spreadsheets.create({
      properties: { title: membersTitle_(), timeZone: Session.getScriptTimeZone() },
      sheets: Object.keys(MEMBERS_TABS).map(function (t) {
        return { properties: { title: t, gridProperties: { frozenRowCount: 1 } } };
      })
    });
    id = ss.spreadsheetId;
    Sheets.Spreadsheets.Values.batchUpdate({
      valueInputOption: 'RAW',
      data: Object.keys(MEMBERS_TABS).map(function (t) { return { range: "'" + t + "'!A1", values: [MEMBERS_TABS[t]] }; })
    }, id);
    props.setProperty('MEMBERS_SHEET', id);
    fileBeside_(id, props.getProperty('TRIPS_SHEET') || TRIPS_SHEET_ID);  // next to the private Trips sheet
    return id;
  } finally { lock.releaseLock(); }
}

/** Adds any tab that is missing (and its header row). Never changes a tab that is already there. */
function ensureMembersTabs_(id) {
  var have = Sheets.Spreadsheets.get(id, { fields: 'sheets.properties.title' }).sheets
    .map(function (s) { return s.properties.title; });
  var missing = Object.keys(MEMBERS_TABS).filter(function (t) { return have.indexOf(t) < 0; });
  if (!missing.length) return [];
  Sheets.Spreadsheets.batchUpdate({ requests: missing.map(function (t) {
    return { addSheet: { properties: { title: t, gridProperties: { frozenRowCount: 1 } } } };
  }) }, id);
  Sheets.Spreadsheets.Values.batchUpdate({
    valueInputOption: 'RAW',
    data: missing.map(function (t) { return { range: "'" + t + "'!A1", values: [MEMBERS_TABS[t]] }; })
  }, id);
  return missing;
}

/** Adds tabs that were introduced after the sheet was made, once per MEMBERS_TABS_VERSION (cached 6 h). */
function membersReady_(id) {
  var cache = CacheService.getScriptCache(), ck = 'members-tabs-' + MEMBERS_TABS_VERSION;
  if (cache.get(ck)) return;
  try { ensureMembersTabs_(id); cache.put(ck, '1', 21600); } catch (err) { console.error('ensureMembersTabs: ' + err.message); }
}

/**
 * Speed under load (7 Dec 2026): each tab is read from the sheet at most once per request. A request often needs the
 * same tab in several places (the wallet reads Credit log, Members and Trip settings more than once), and every Sheets
 * read is a round trip of a few hundred ms that counts toward the 60-reads-a-minute quota. The copy is dropped when
 * this request writes to the tab, and all of it when the request takes the script lock (scriptLock_), so code that
 * checks then writes under the lock always sees the sheet as it is now, never a copy read before it waited.
 */
var MEMBERS_MEMO_ = {};
function membersMemoClear_(tab) {
  if (tab) delete MEMBERS_MEMO_[tab]; else { MEMBERS_MEMO_ = {}; D1_ON_ = null; D1_CREDITS_ON_ = null; D1_INBOX_ON_ = null; LOCKOUT_MEMO_ = {}; }
}

/** Values from the sheet (header row first) as objects keyed by header name, each with its sheet row number in _row. */
function rowsFromValues_(values) {
  var rows = values || [];
  var head = (rows[0] || []).map(String);
  return rows.slice(1).map(function (r, i) {
    var o = { _row: i + 2 };
    head.forEach(function (h, j) { o[h] = r[j] == null ? '' : r[j]; });
    return o;
  });
}

/** Fresh copies, so a caller that changes a row object never changes the request's copy of the tab. */
function memoRows_(tab) {
  return MEMBERS_MEMO_[tab].map(function (o) { return Object.assign({}, o); });
}

/** Rows of a tab as objects keyed by header name, each with its sheet row number in _row. */
function membersRows_(tab) {
  // sign-in, trips, members and people in D1 when DATA_STORE = d1; credits, questions, votes, saves and feedback too
  // when DATA_STORE_CREDITS = d1 (Store.js)
  if (!MEMBERS_MEMO_.hasOwnProperty(tab) && d1Tab_(tab)) MEMBERS_MEMO_[tab] = d1Rows_(tab);
  if (!MEMBERS_MEMO_.hasOwnProperty(tab)) {
    var id = membersId_(true);
    membersReady_(id);
    var res = Sheets.Spreadsheets.Values.get(id, "'" + tab + "'!A1:Z", { valueRenderOption: 'UNFORMATTED_VALUE' });
    MEMBERS_MEMO_[tab] = rowsFromValues_(res.values);
  }
  return memoRows_(tab);
}

/**
 * Rows of several tabs in one Sheets call (speed, JY 5 Dec 2026): {tab: rows}, each row as membersRows_ gives it.
 * Every Sheets call costs a round trip of a few hundred ms, so reads that always go together share one.
 */
function membersRowsMany_(tabs) {
  var need = tabs.filter(function (t) { return !MEMBERS_MEMO_.hasOwnProperty(t); });
  var inD1 = need.filter(d1Tab_);
  if (inD1.length) {
    var got = d1Many_(inD1);
    inD1.forEach(function (t) { MEMBERS_MEMO_[t] = got[t] || []; });
    need = need.filter(function (t) { return inD1.indexOf(t) < 0; });
  }
  if (need.length) {
    var id = membersId_(true);
    membersReady_(id);
    var res = Sheets.Spreadsheets.Values.batchGet(id, {
      ranges: need.map(function (t) { return "'" + t + "'!A1:Z"; }), valueRenderOption: 'UNFORMATTED_VALUE' });
    need.forEach(function (t, k) { MEMBERS_MEMO_[t] = rowsFromValues_(((res.valueRanges || [])[k] || {}).values); });
  }
  var out = {};
  tabs.forEach(function (t) { out[t] = memoRows_(t); });
  return out;
}

/** One trip's row of a setting on the Trip settings tab (name matched without case), or null. */
function tripSettingRow_(tripKey, name) {
  name = String(name).toLowerCase();
  return membersRows_('Trip settings').filter(function (r) { return r.Trip === tripKey && String(r.Setting).toLowerCase() === name; })[0] || null;
}

/** A tab's header row (column names), read fresh. */
function membersHead_(id, tab) {
  return ((Sheets.Spreadsheets.Values.get(id, "'" + tab + "'!1:1").values || [[]])[0] || []).map(String);
}

/** Appends one row to a tab, placing values by header name (columns it doesn't know stay empty). */
function membersAppend_(tab, obj) {
  membersAppendRows_(tab, [obj]);
}

/** Appends several rows to a tab in one call, placing values by header name. */
function membersAppendRows_(tab, objs) {
  if (!objs.length) return;
  if (d1Tab_(tab)) { membersMemoClear_(tab); d1Append_(tab, objs); return; }
  var id = membersId_(true);
  membersReady_(id);
  var head = membersHead_(id, tab);
  membersMemoClear_(tab);
  Sheets.Spreadsheets.Values.append({ values: objs.map(function (o) { return head.map(function (h) { return o[h] == null ? '' : o[h]; }); }) },
    id, "'" + tab + "'!A:A", { valueInputOption: 'RAW', insertDataOption: 'INSERT_ROWS' });
}

/** Writes some named cells of one existing row (only those cells). */
function membersUpdate_(tab, rowNum, obj) {
  if (d1Tab_(tab)) { membersMemoClear_(tab); d1Update_(tab, rowNum, obj); return; }
  var id = membersId_(true);
  var head = membersHead_(id, tab);
  membersMemoClear_(tab);
  var data = [];
  Object.keys(obj).forEach(function (k) {
    var j = head.indexOf(k);
    if (j < 0) return;
    var col = String.fromCharCode(65 + j);
    data.push({ range: "'" + tab + "'!" + col + rowNum, values: [[obj[k]]] });
  });
  if (data.length) Sheets.Spreadsheets.Values.batchUpdate({ valueInputOption: 'RAW', data: data }, id);
}

function nowText_() {
  return Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm:ss');
}

function normEmail_(e) {
  var s = String(e || '').trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s) ? s : '';
}

/**
 * The inbox an email really lands in, for limits only (credit abuse review, JY 26 Nov 2026): drops a +tag
 * (name+trip@x.com is name@x.com), and for Gmail also the dots (n.a.m.e@gmail.com) and googlemail.com.
 * Sign-in, members and the credit log keep the email as typed; this only decides who counts as the same person
 * for welcome credits, sign-in code limits and trips a day.
 */
function canonEmail_(e) {
  var s = normEmail_(e);
  if (!s) return '';
  var at = s.lastIndexOf('@'), local = s.slice(0, at), domain = s.slice(at + 1);
  local = local.split('+')[0] || local;
  if (domain === 'googlemail.com') domain = 'gmail.com';
  if (domain === 'gmail.com') local = local.replace(/\./g, '') || local;
  return local + '@' + domain;
}

/**
 * Makes sure each trip's organiser (Trips sheet column "Organiser email") is a People row and an
 * organiser Members row for that trip. Only adds rows; never changes or removes one. Returns how many it added.
 */
function seedOrganisers_() {
  var trips = getTrips_(true).filter(function (t) { return t.organiser; });
  if (!trips.length) return 0;
  var people = membersRows_('People'), members = membersRows_('Members'), added = 0;
  trips.forEach(function (t) {
    if (!people.some(function (p) { return normEmail_(p.Email) === t.organiser; })) {
      membersAppend_('People', { 'Email': t.organiser, 'Created': nowText_(), 'Status': 'Active' });
      people.push({ Email: t.organiser });
      added++;
    }
    if (!members.some(function (m) { return m.Trip === t.key && normEmail_(m.Email) === t.organiser; })) {
      membersAppend_('Members', { 'Trip': t.key, 'Email': t.organiser, 'Role': 'Organiser',
        'Added': nowText_(), 'Added by': 'Trips sheet', 'Status': 'Active' });
      members.push({ Trip: t.key, Email: t.organiser });
      added++;
    }
  });
  return added;
}

/* ---------- Sessions ----------
 * A session is a random token the page keeps; the sheet stores only its SHA-256 hash.
 * A checked session is cached for 10 minutes, so checking one on every call costs a cache read, not a sheet read.
 */
function tokenHash_(token) {
  return Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256,
    'jf-session|' + String(token))).replace(/=+$/, '');
}

/** Starts a session for an email. Returns the token (shown to the page once, never stored). */
function newSession_(email, device) {
  email = normEmail_(email);
  if (!email) throw new Error('bademail');
  var token = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '');
  var expires = new Date(Date.now() + SESSION_DAYS * 86400000).toISOString();
  membersAppend_('Sessions', { 'Token hash': tokenHash_(token), 'Email': email, 'Created': nowText_(),
    'Expires': expires, 'Device': String(device || '').slice(0, 80) });
  CacheService.getScriptCache().put('sess-' + tokenHash_(token), JSON.stringify({ email: email, expires: expires }),
    SESSION_CACHE_SECONDS);
  return token;
}

/** The session's {email, expires}, or null if the token is unknown, ended or expired. */
function checkSession_(token) {
  if (!/^[a-f0-9]{64}$/.test(String(token || ''))) return null;
  var h = tokenHash_(token), cache = CacheService.getScriptCache();
  var hit = cache.get('sess-' + h);
  var s = null;
  if (hit === 'none') return null;
  if (hit) { try { s = JSON.parse(hit); } catch (err) { s = null; } }
  if (!s) {
    var row = membersFind_('Sessions', { 'Token hash': h })[0];
    s = row ? { email: normEmail_(row.Email), expires: String(row.Expires) } : null;
    cache.put('sess-' + h, s ? JSON.stringify(s) : 'none', SESSION_CACHE_SECONDS);
  }
  if (!s || !s.email || !(new Date(s.expires).getTime() > Date.now())) return null;
  return s;
}

/** Ends a session now (sign out). Under the script lock, so pruneSessions_ can't move the row between read and write. */
function endSession_(token) {
  var h = tokenHash_(token);
  withScriptLock_(function () {
    membersFind_('Sessions', { 'Token hash': h }).forEach(function (r) {
      membersUpdate_('Sessions', r._row, { 'Expires': new Date().toISOString() });
    });
  });
  CacheService.getScriptCache().put('sess-' + h, 'none', SESSION_CACHE_SECONDS);
}

/** Runs fn under the script lock, taking it only if this run doesn't already hold it. */
function withScriptLock_(fn) {
  var lock = LockService.getScriptLock();
  if (lock.hasLock && lock.hasLock()) return fn();
  lock = scriptLock_(20000);
  try { return fn(); } finally { lock.releaseLock(); }
}

/**
 * The one script lock, taken through these two only (tidy-up, 7 Dec 2026), because taking it also drops the request's
 * copy of the Members tabs (see MEMBERS_MEMO_): what was read before the wait may have changed by the time it is held.
 * scriptLock_ waits up to ms and throws 'busy' if it can't get it; tryScriptLock_ returns null instead.
 * Keep the work under the lock short and free of slow calls (Drive files, Claude, email), since every write waits on it.
 */
function scriptLock_(ms) {
  var lock = tryScriptLock_(ms);
  if (!lock) throw new Error('busy');
  return lock;
}
function tryScriptLock_(ms) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(ms)) return null;
  membersMemoClear_();
  return lock;
}

/**
 * Deletes Sessions rows that ended more than SESSION_PRUNE_DAYS ago (code review part 3, 7 Dec 2026), so the tab
 * read on every uncached session check stays small. The one place rows are ever deleted from the Members sheet:
 * only these old rows, newest last, under the script lock; everything that writes a Sessions row by number
 * (endSession_, endAllSessions_) takes the same lock. Run by the daily cleanBookings trigger. Returns rows deleted.
 */
var SESSION_PRUNE_DAYS = 7;
var SESSION_PRUNE_MAX = 2000;
function pruneSessions_() {
  var cutoff = Date.now() - SESSION_PRUNE_DAYS * 864e5;
  return withScriptLock_(function () {
    var rows = membersRows_('Sessions').filter(function (r) {
      var t = new Date(r.Expires).getTime();
      return r['Token hash'] && isFinite(t) && t < cutoff;
    }).map(function (r) { return r._row; }).slice(0, SESSION_PRUNE_MAX);
    if (!rows.length) return 0;
    if (d1Tab_('Sessions')) {
      membersMemoClear_('Sessions');
      // sign-in codes nobody typed (D1 keeps them; the cache used to drop them after 10 minutes)
      try {
        var old = d1Rows_('Codes').filter(function (c) { return !(Number(c.Expires) > Date.now()); }).map(function (c) { return c._row; });
        if (old.length) d1Remove_('Codes', old);
      } catch (err) { console.error('prune codes: ' + err.message); }
      return d1Remove_('Sessions', rows);
    }
    var id = membersId_(true);
    var tab = (Sheets.Spreadsheets.get(id, { fields: 'sheets.properties' }).sheets || [])
      .filter(function (s) { return s.properties.title === 'Sessions'; })[0];
    if (!tab) return 0;
    // runs of neighbouring rows, last run first, so earlier row numbers stay right while deleting
    rows.sort(function (a, b) { return a - b; });
    var runs = [];
    rows.forEach(function (r) {
      var last = runs[runs.length - 1];
      if (last && last.end === r - 1) last.end = r; else runs.push({ start: r, end: r });
    });
    runs.reverse();
    Sheets.Spreadsheets.batchUpdate({ requests: runs.map(function (x) {
      return { deleteDimension: { range: { sheetId: tab.properties.sheetId, dimension: 'ROWS', startIndex: x.start - 1, endIndex: x.end } } };
    }) }, id);
    membersMemoClear_('Sessions');
    return rows.length;
  });
}

/* ---------- Error log ----------
 * Every unexpected server error is saved with a short reference code (e.g. JF-7KQ2MX) that the page
 * can show, so a traveller can quote it and we can find the row. Logging never throws.
 */
function errorRef_() {
  var abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789', s = '';
  for (var i = 0; i < 6; i++) s += abc.charAt(Math.floor(Math.random() * abc.length));
  return 'JF-' + s;
}

/** Saves an error and returns its reference code. ctx: {fn, trip, person, detail}. */
function logError_(err, ctx) {
  var ref = errorRef_();
  ctx = ctx || {};
  var msg = String(err && err.message || err).slice(0, 500);
  console.error(ref + ' ' + (ctx.fn || '') + ': ' + msg);
  try {
    membersAppend_('Error log', { 'Time': nowText_(), 'Ref': ref, 'Function': String(ctx.fn || '').slice(0, 40),
      'Trip': String(ctx.trip || '').slice(0, 64), 'Person': String(ctx.person || '').slice(0, 80), 'Message': msg,
      'Detail': String(ctx.detail || (err && err.stack) || '').slice(0, 1500) });
  } catch (e2) { console.error('Error log unavailable: ' + e2.message); }
  return ref;
}

/** Run from the editor: creates the Members sheet if needed, adds missing tabs, seeds organisers, logs the link. */
function setupMembers() {
  var id = membersId_(true);
  var added = ensureMembersTabs_(id);
  var moved = fileBeside_(id, PropertiesService.getScriptProperties().getProperty('TRIPS_SHEET') || TRIPS_SHEET_ID);
  Logger.log('Members sheet: https://docs.google.com/spreadsheets/d/%s/edit%s%s', id,
    added.length ? ' (added tabs: ' + added.join(', ') + ')' : '', moved ? ' (moved next to the Trips sheet)' : '');
  Logger.log('Organiser rows added: %s', seedOrganisers_());
}

/**
 * Run from the editor ON THE TEST BACKEND ONLY: checks the sheet, sessions and the error log end to end.
 * It writes a test session and an error row, so it refuses to run unless APP_ENV is test.
 */
function testMembers() {
  if (!isTest_()) throw new Error('testMembers writes test rows: run it on the test backend (APP_ENV = test) only');
  var ok = true;
  function check(cond, what) { Logger.log('%s %s', cond ? 'ok  ' : 'FAIL', what); if (!cond) ok = false; }
  var id = membersId_(true);
  check(!!id, 'Members sheet exists: https://docs.google.com/spreadsheets/d/' + id + '/edit');
  ensureMembersTabs_(id);
  var have = Sheets.Spreadsheets.get(id, { fields: 'sheets.properties.title' }).sheets.map(function (s) { return s.properties.title; });
  Object.keys(MEMBERS_TABS).forEach(function (t) { check(have.indexOf(t) > -1, 'tab ' + t); });
  check(seedOrganisers_() >= 0, 'organisers seeded');
  var token = newSession_('test-traveller@example.com', 'testMembers');
  CacheService.getScriptCache().remove('sess-' + tokenHash_(token));
  var s = checkSession_(token);
  check(s && s.email === 'test-traveller@example.com', 'new session checks out (from the sheet)');
  var t0 = Date.now(); checkSession_(token);
  check(Date.now() - t0 < 300, 'cached session check is fast (' + (Date.now() - t0) + ' ms)');
  check(checkSession_('0'.repeat(64)) === null, 'unknown token is refused');
  endSession_(token);
  check(checkSession_(token) === null, 'ended session is refused');
  var ref = logError_(new Error('testMembers check'), { fn: 'testMembers', trip: 'test' });
  check(/^JF-[A-Z2-9]{6}$/.test(ref), 'error logged with reference ' + ref);
  check(membersRows_('Error log').some(function (r) { return r.Ref === ref; }), 'error row is in the Error log tab');
  Logger.log(ok ? 'testMembers passed' : 'testMembers FAILED');
  if (!ok) throw new Error('testMembers failed');
}
