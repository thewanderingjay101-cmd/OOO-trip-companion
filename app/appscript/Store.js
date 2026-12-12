/**
 * Where sign-in, trips, members and people are kept (backend move 2, task 61, 11 Dec 2026), and since backend move 3
 * (task 62, 11 Dec 2026) credits, questions, votes, saves, feedback and the PIN lockouts.
 *
 * With script property DATA_STORE = d1, the Members sheet tabs in D1_TABS and the trip list are read and written in
 * Cloudflare D1, through the Worker's bridge (worker/src/bridge.ts), instead of the sheets. Everything else in this
 * backend is unchanged: membersRows_, membersAppendRows_ and membersUpdate_ (Members.js) send those tabs here, with
 * the same row objects (header names, _row), so sign-in, openTrip, Manage, people and passkeys don't know the
 * difference. Without DATA_STORE = d1 nothing here runs and the sheets are used as before.
 *
 * Script properties (set by hand, per project):
 *   DATA_STORE     d1 to use D1 (only after copyToD1 and checkD1Copy have run on that project)
 *   DATA_STORE_CREDITS  d1 to keep the D1_CREDIT_TABS in D1 too (task 62; only with DATA_STORE = d1, and only after
 *                  copyToD1 and checkD1Copy have run for them)
 *   DATA_STORE_INBOX  d1 to keep each trip's inbox, the Bookings and Other emails tabs and the inbox files in D1 and R2
 *                  too (task 63; only with DATA_STORE_CREDITS = d1, and only after copyToD1 and checkD1Copy have run for it)
 *   BRIDGE_SECRET  the same value as the Worker secret BRIDGE_SECRET_TEST (test project) or BRIDGE_SECRET_LIVE (live)
 *   BRIDGE_URL     optional: another bridge address, e.g. a PR's preview (https://pr-<n>-justfollow…/beta/api/bridge)
 *
 * JY's private Trips sheet stays where JY adds and edits trips by hand: each time the trip list is read (at most once a
 * minute) its rows are copied into D1 (sync), and the trips are then read from D1. PINs are stored in D1 sealed, never
 * in plain text. The sheets themselves are left as they were, as a read-only backup.
 */
var D1_TABS = ['People', 'Members', 'Sessions', 'Trip settings', 'Join requests', 'Trips', 'Passkeys', 'Codes'];
var D1_COPY_TABS = ['People', 'Members', 'Sessions', 'Trip settings', 'Join requests', 'Trips', 'Passkeys'];
// task 62 (backend move 3): credits, questions, votes, saves, feedback and the PIN lockouts, behind DATA_STORE_CREDITS
var D1_CREDIT_TABS = ['Credit log', 'Prices', 'Runs', 'Questions', 'Feedback', 'Votes', 'Ballots', 'Saves', 'Profiles', 'Lockouts'];
var D1_CREDIT_COPY_TABS = ['Credit log', 'Prices', 'Runs', 'Questions', 'Feedback', 'Votes', 'Ballots', 'Saves', 'Profiles'];
// task 63 (backend move 4): the trip inboxes (their own ops), booking emails and other addresses, behind DATA_STORE_INBOX
var D1_INBOX_TABS = ['Bookings', 'Other emails'];
var D1_CHUNK = 200;
var D1_CHUNK_BYTES = 1000000;
var D1_ON_ = null;
var D1_CREDITS_ON_ = null;
var D1_INBOX_ON_ = null;

/** Whether this project keeps sign-in, trips and members in D1 (DATA_STORE = d1). Read once per request. */
function d1On_() {
  if (D1_ON_ === null) D1_ON_ = String(PropertiesService.getScriptProperties().getProperty('DATA_STORE') || '').trim().toLowerCase() === 'd1';
  return D1_ON_;
}

/**
 * Whether this project also keeps credits, questions, votes, saves, feedback and the PIN lockouts in D1 (task 62):
 * DATA_STORE_CREDITS = d1, and only together with DATA_STORE = d1 (the sign-in move comes first). Read once per request.
 */
function d1CreditsOn_() {
  if (D1_CREDITS_ON_ === null) D1_CREDITS_ON_ = d1On_() && String(PropertiesService.getScriptProperties().getProperty('DATA_STORE_CREDITS') || '').trim().toLowerCase() === 'd1';
  return D1_CREDITS_ON_;
}

/**
 * Whether this project keeps the trip inboxes, booking emails and inbox files in D1 and R2 (task 63):
 * DATA_STORE_INBOX = d1, only together with the credits move. Read once per request.
 */
function d1InboxOn_() {
  if (D1_INBOX_ON_ === null) D1_INBOX_ON_ = d1CreditsOn_() && String(PropertiesService.getScriptProperties().getProperty('DATA_STORE_INBOX') || '').trim().toLowerCase() === 'd1';
  return D1_INBOX_ON_;
}

/**
 * The moves, in order: which switch turns each on, which tabs then live in D1, and which of them the one-time copy
 * takes from the Members sheet. copyToD1, copyToD1Again and checkD1Copy work on the moves not switched on yet.
 */
function d1Moves_() {
  return [
    { name: 'sign-in', prop: 'DATA_STORE', on: d1On_(), copy: D1_COPY_TABS, tripsSheet: true },
    { name: 'credits', prop: 'DATA_STORE_CREDITS', on: d1CreditsOn_(), copy: D1_CREDIT_COPY_TABS, lockouts: true },
    { name: 'inbox', prop: 'DATA_STORE_INBOX', on: d1InboxOn_(), copy: D1_INBOX_TABS, inboxes: true }
  ];
}

/** Whether a Members sheet tab lives in D1 on this project. */
function d1Tab_(tab) {
  return (d1On_() && D1_TABS.indexOf(tab) > -1) || (d1CreditsOn_() && D1_CREDIT_TABS.indexOf(tab) > -1) ||
    (d1InboxOn_() && D1_INBOX_TABS.indexOf(tab) > -1);
}

/** The bridge address: BRIDGE_URL if set (only justfollow.app or the Worker's own workers.dev addresses), else the stage's own. */
function bridgeUrl_() {
  var u = String(PropertiesService.getScriptProperties().getProperty('BRIDGE_URL') || '').trim();
  if (u) {
    // the secret goes with every call, so it is only ever sent to the Worker
    if (!/^https:\/\/(justfollow\.app|(pr-\d+-)?justfollow\.jaywhyleeong\.workers\.dev)\/(beta\/)?api\/bridge$/.test(u)) throw new Error('bridgeurl');
    return u;
  }
  return 'https://justfollow.app/' + (isTest_() ? 'beta/' : '') + 'api/bridge';
}

/** One bridge call: {op, ...body} → the answer's fields. Throws 'd1 <error>' when D1 says no; one retry if it can't be reached. */
function bridge_(op, body) {
  var secret = String(PropertiesService.getScriptProperties().getProperty('BRIDGE_SECRET') || '');
  if (secret.length < 32) throw new Error('d1 nosecret');
  var url = bridgeUrl_(), payload = JSON.stringify(Object.assign({ op: op }, body || {}));
  // only reads are tried again: a write that timed out may already be in D1, and sending it twice would add it twice
  var tries = /^(rows|many|counts|inboxRows|inboxCounts|fileGet|fileList|draftRows)$/.test(op) ? 2 : 1;
  var res = null, code = 0;
  for (var i = 0; i < tries; i++) {
    if (i) Utilities.sleep(300);
    try {
      res = UrlFetchApp.fetch(url, { method: 'post', contentType: 'application/json', payload: payload,
        headers: { Authorization: 'Bearer ' + secret }, muteHttpExceptions: true, followRedirects: false });
      code = res.getResponseCode();
      if (code < 500) break;
    } catch (err) {
      if (i === tries - 1) throw new Error('d1 unreachable: ' + err.message);
    }
  }
  var j = null;
  try { j = JSON.parse(res.getContentText()); } catch (err) { j = null; }
  if (!j || j.ok !== true) throw new Error('d1 ' + (j && j.error || ('http ' + code)) + (j && j.ref ? ' ' + j.ref : ''));
  return j;
}

/** Rows of a D1 tab, shaped like membersRows_ gives them. where: {Header: value} to read only matching rows. */
function d1Rows_(tab, where) {
  return bridge_('rows', where ? { tab: tab, where: where } : { tab: tab }).rows || [];
}

/** {tab: rows} for several D1 tabs in one call. */
function d1Many_(tabs) {
  return tabs.length ? bridge_('many', { tabs: tabs }).tabs || {} : {};
}

function d1Append_(tab, objs) {
  return objs.length ? bridge_('append', { tab: tab, rows: objs }).ids || [] : [];
}

function d1Update_(tab, rowId, obj) {
  bridge_('update', { tab: tab, row: rowId, values: obj });
}

/** Deletes rows of a removable tab (Sessions, Codes) by their _row. */
function d1Remove_(tab, rowIds) {
  var n = 0;
  for (var i = 0; i < rowIds.length; i += 500) n += bridge_('remove', { tab: tab, rows: rowIds.slice(i, i + 500) }).removed || 0;
  return n;
}

/**
 * Rows of tab whose columns equal where's values: in D1 only those rows are read; on the sheet, the whole tab is read
 * and filtered (as before). Used where one row is wanted from a tab that grows, like Sessions.
 */
function membersFind_(tab, where) {
  if (d1Tab_(tab)) return d1Rows_(tab, where);
  return membersRows_(tab).filter(function (r) {
    return Object.keys(where).every(function (k) { return String(r[k]) === String(where[k]); });
  });
}

/* ---------- the trip list ---------- */

/** Sheet values (header row first) → one object per row keyed by header, as the bridge takes them. */
function valuesToObjects_(values) {
  return rowsFromValues_(values).map(function (o) { delete o._row; return o; });
}

/** Objects keyed by header → sheet-like values (header row first), so tripsFromValues_ reads them like a sheet. */
function objectsToValues_(objs) {
  var head = [];
  objs.forEach(function (o) { Object.keys(o).forEach(function (k) { if (k !== '_row' && head.indexOf(k) < 0) head.push(k); }); });
  return [head].concat(objs.map(function (o) { return head.map(function (h) { return o[h] == null ? '' : o[h]; }); }));
}

/**
 * The Trips sheet's rows as sync sends them: every row with its key filled in the way tripsFromValues_ makes one
 * (start + name) when the Key cell is blank. Rows that can't have a key are left out.
 */
var TRIP_HEADERS_ = { key: 'Key', name: 'Name', trip: 'Name', start: 'Start', end: 'End', doc: 'Doc', itinerary: 'Doc',
  sheet: 'Sheet', expenses: 'Sheet', pin: 'PIN', tz: 'Time zone', timezone: 'Time zone', place: 'Place',
  organiseremail: 'Organiser email', organizeremail: 'Organiser email', organiser: 'Organiser email', organizer: 'Organiser email',
  status: 'Status', folder: 'Folder', notes: 'Notes', created: 'Created' };
function sheetTripRows_(values) {
  values = values || [];
  var head = (values[0] || []).map(String);
  // headers renamed to the names D1 knows, matched like tripsFromValues_ does (a "Pin" header is still the PIN, sealed)
  var names = head.map(function (h, i) {
    var c = TRIP_HEADERS_[h.toLowerCase().replace(/[^a-z]/g, '')];
    return c && head.slice(0, i).every(function (x) { return TRIP_HEADERS_[x.toLowerCase().replace(/[^a-z]/g, '')] !== c; }) ? c : h;
  });
  var byKey = {}, order = [];
  values.slice(1).forEach(function (r) {
    var o = {};
    names.forEach(function (h, j) { if (h !== '') o[h] = r[j] == null ? '' : r[j]; });
    var k = String(o.Key == null ? '' : o.Key).trim(), n = String(o.Name == null ? '' : o.Name).trim(), s = cellDate_(o.Start == null ? '' : o.Start);
    if (!k && n && s) k = s.slice(2, 7) + '-' + n.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    if (!k) return;
    o.Key = k;
    // a key on several rows: the last one the app can open wins, as when getTrips_ read the sheet itself
    var ok = tripsFromValues_([names, names.map(function (h) { return o[h]; })], false).length > 0;
    if (!byKey[k]) order.push(k);
    if (!byKey[k] || ok || !byKey[k].ok) byKey[k] = { row: o, ok: ok };
  });
  return order.map(function (k) { return byKey[k].row; });
}

/**
 * The trip list from D1 (getTrips_ with DATA_STORE = d1): JY's Trips sheet is read and copied in first (sync), then
 * the sheet trips, the app's own trips and the Trip settings come from D1. {sheet: values, app: values, settings: rows,
 * sheetOk}. If the sheet can't be read, the trips already in D1 are used.
 */
function d1TripSources_(sheetId) {
  var sheetOk = true;
  if (sheetId) {
    try {
      var res = Sheets.Spreadsheets.Values.get(sheetId, 'Trips!A1:Z', { valueRenderOption: 'UNFORMATTED_VALUE', dateTimeRenderOption: 'SERIAL_NUMBER' });
      bridge_('sync', { tab: 'Trips sheet', rows: sheetTripRows_(res.values || []) });
    } catch (err) {
      if (/^d1 /.test(err.message)) throw err;
      sheetOk = false;
      console.error('Trips sheet unreadable (using the trips already in D1): ' + err.message);
    }
  }
  var got = d1Many_(['Trips sheet', 'Trips', 'Trip settings']);
  var sheetRows = (got['Trips sheet'] || []).filter(function (r) { return String(r.Status || '') !== 'Removed'; })
    .map(function (r) { var o = Object.assign({}, r); delete o.Status; return o; });
  return { sheet: objectsToValues_(sheetRows), app: objectsToValues_(got['Trips'] || []), settings: got['Trip settings'] || [], sheetOk: sheetOk };
}

/* ---------- sign-in codes ---------- */

/** The email's code {h, tries, exp, row} or null (D1 Codes tab, or the script cache without D1). */
function codeGet_(email) {
  if (!d1On_()) {
    try { return JSON.parse(CacheService.getScriptCache().get(codeKey_(email)) || 'null'); } catch (err) { return null; }
  }
  var rows = d1Rows_('Codes', { 'Email hash': emailHash_(email) });
  var r = rows[rows.length - 1];
  return r ? { h: String(r['Code hash']), tries: Number(r.Tries) || 0, exp: Number(r.Expires) || 0, row: r._row } : null;
}

/** Saves a new code for the email (any earlier one goes). */
function codePut_(email, c) {
  if (!d1On_()) {
    CacheService.getScriptCache().put(codeKey_(email), JSON.stringify({ h: c.h, tries: c.tries, exp: c.exp }), Math.max(1, Math.floor((c.exp - Date.now()) / 1000)));
    return;
  }
  var old = d1Rows_('Codes', { 'Email hash': emailHash_(email) }).map(function (r) { return r._row; });
  d1Append_('Codes', [{ 'Email hash': emailHash_(email), 'Code hash': c.h, 'Tries': c.tries, 'Expires': c.exp }]);
  if (old.length) d1Remove_('Codes', old);
}

/** Records one more try on the code. */
function codeTried_(email, c) {
  if (!d1On_()) { codePut_(email, c); return; }
  d1Update_('Codes', c.row, { 'Tries': c.tries });
}

/** Throws the email's code away (used, expired or out of tries). */
function codeDrop_(email) {
  if (!d1On_()) { CacheService.getScriptCache().remove(codeKey_(email)); return; }
  var old = d1Rows_('Codes', { 'Email hash': emailHash_(email) }).map(function (r) { return r._row; });
  if (old.length) d1Remove_('Codes', old);
}

/* ---------- the one-time copy (run from the editor) ---------- */

/** Rows of a Members sheet tab read from the sheet itself, whatever DATA_STORE says (for the copy and its check). */
function sheetTabRows_(tab) {
  var id = membersId_(false);
  if (!id) return [];
  try {
    return rowsFromValues_(Sheets.Spreadsheets.Values.get(id, "'" + tab + "'!A1:Z", { valueRenderOption: 'UNFORMATTED_VALUE' }).values);
  } catch (err) {
    if (/Unable to parse range/i.test(err.message)) return [];  // the tab was never made
    throw err;
  }
}

/** JY's Trips sheet rows, as sync sends them. */
function sheetTripsRowsForCopy_() {
  var sheetId = PropertiesService.getScriptProperties().getProperty('TRIPS_SHEET') || TRIPS_SHEET_ID;
  if (!sheetId) return [];
  var res = Sheets.Spreadsheets.Values.get(sheetId, 'Trips!A1:Z', { valueRenderOption: 'UNFORMATTED_VALUE', dateTimeRenderOption: 'SERIAL_NUMBER' });
  return sheetTripRows_(res.values || []);
}

/**
 * Run from the editor, once per project, before switching a move on: copies the Members sheet tabs of every move that
 * isn't switched on yet (d1Moves_: the sign-in tabs and JY's Trips sheet before DATA_STORE = d1, the credit tabs and
 * any PIN-entry pause before DATA_STORE_CREDITS = d1) into D1. Only reads the sheets; never changes them. Refuses if D1
 * already has rows for a tab: copyToD1Again replaces them (a dry run again, or a copy that stopped halfway), and only
 * for moves not switched on yet. Then run checkD1Copy.
 */
function copyToD1() { return copyToD1_(false); }
function copyToD1Again() {
  // replaces what D1 has for these tabs: a dry run again on test, or a copy that stopped halfway before the live switch
  if (!d1Moves_().some(function (m) { return !m.on; })) throw new Error('copyToD1Again replaces what is in D1: only before DATA_STORE = d1 / DATA_STORE_CREDITS = d1 / DATA_STORE_INBOX = d1 (delete it first, and only if nothing has been written to D1 since)');
  return copyToD1_(true);
}
function copyToD1_(replace) {
  var moves = d1Moves_().filter(function (m) { return !m.on; });
  if (!moves.length) throw new Error('copyToD1: every move is already switched on (DATA_STORE, DATA_STORE_CREDITS and DATA_STORE_INBOX are d1); nothing to copy');
  var done = {};
  moves.forEach(function (m) {
    m.copy.forEach(function (tab) {
      var rows = sheetTabRows_(tab).map(function (r) { var o = Object.assign({}, r); delete o._row; delete o['']; return o; });
      // a blank row in the sheet (every cell empty) isn't copied
      rows = rows.filter(function (o) { return Object.keys(o).some(function (k) { return String(o[k]) !== ''; }); });
      if (tab === 'Trips') rows = rows.filter(function (o) { return String(o.Key || '').trim(); });
      // booking files are copied from Drive to R2 and the row points at the copies (Drive's own files stay as they are)
      if (tab === 'Bookings') rows.forEach(function (o) { o.Files = bookingFilesToR2_(o); });
      d1Import_(tab, rows, replace);
      done[tab] = rows.length;
    });
    if (m.tripsSheet) {
      var trips = sheetTripsRowsForCopy_();
      // a dry run again: the sheet trips are replaced first, then synced as usual
      if (replace) bridge_('import', { tab: 'Trips sheet', rows: [], first: true, replace: true, confirm: 'replace before switch' });
      var s = bridge_('sync', { tab: 'Trips sheet', rows: trips });
      done['Trips sheet'] = trips.length + ' (' + s.added + ' added, ' + s.changed + ' changed)';
    }
    if (m.inboxes) done.Inboxes = copyInboxes_(replace);
    if (m.lockouts) {
      // PIN-entry pauses running now (LOCK_<key> script properties) carry over, so a pause doesn't end at the switch
      var locks = propLockouts_().map(function (l) { return { 'Key': l.key, 'Until': l.until, 'Created': nowText_() }; });
      d1Import_('Lockouts', locks, replace);
      done.Lockouts = locks.length;
    }
  });
  Logger.log('Copied to D1: %s', JSON.stringify(done));
  return done;
}

/** Sends one tab's rows to D1 in chunks of at most D1_CHUNK rows and about 1 MB (Trip settings holds trip pictures). */
function d1Import_(tab, rows, replace) {
  var chunk = [], size = 0, first = true;
  var send = function () {
    bridge_('import', { tab: tab, rows: chunk, first: first, replace: replace, confirm: replace ? 'replace before switch' : '' });
    first = false; chunk = []; size = 0;
  };
  rows.forEach(function (o) {
    var n = JSON.stringify(o).length;
    if (chunk.length && (chunk.length >= D1_CHUNK || size + n > D1_CHUNK_BYTES)) send();
    chunk.push(o); size += n;
  });
  if (chunk.length || first) send();
}

/**
 * Run from the editor after copyToD1: reads every tab of the moves not switched on yet back from D1 and compares it,
 * row by row and cell by cell, with the sheet; JY's Trips sheet is always compared (it is kept in step by sync). Logs
 * each difference; throws if any. Safe to run any time: it only reads.
 */
function checkD1Copy() {
  var problems = [];
  function same(a, b) { return String(a == null ? '' : a) === String(b == null ? '' : b); }
  function compare(tab, sheetRows, d1rows) {
    if (sheetRows.length !== d1rows.length) problems.push(tab + ': ' + sheetRows.length + ' rows on the sheet, ' + d1rows.length + ' in D1');
    sheetRows.slice(0, d1rows.length).forEach(function (r, i) {
      Object.keys(r).forEach(function (h) {
        if (h === '_row' || h === '') return;
        if (tab === 'Bookings' && h === 'Files') return;  // the copy points them at R2 (task 63)
        if (!same(r[h], d1rows[i][h])) problems.push(tab + ' row ' + (i + 2) + ' ' + h + ': sheet "' + String(r[h]).slice(0, 40) + '", D1 "' + String(d1rows[i][h]).slice(0, 40) + '"');
      });
    });
  }
  d1Moves_().filter(function (m) { return !m.on; }).forEach(function (m) {
    m.copy.forEach(function (tab) {
      var rows = sheetTabRows_(tab).filter(function (o) { return Object.keys(o).some(function (k) { return k !== '_row' && String(o[k]) !== ''; }); });
      if (tab === 'Trips') rows = rows.filter(function (o) { return String(o.Key || '').trim(); });
      compare(tab, rows, d1Rows_(tab));
    });
    if (m.inboxes) checkInboxes_(problems);
    if (m.lockouts) {
      var have = {};
      d1Rows_('Lockouts').forEach(function (r) { have[String(r.Key)] = Number(r.Until) || 0; });
      propLockouts_().forEach(function (l) { if (have[l.key] !== l.until) problems.push('Lockouts: ' + l.key + ' is paused until ' + l.until + ', D1 has ' + (have[l.key] || 'nothing')); });
    }
  });
  var trips = sheetTripsRowsForCopy_();
  var d1trips = d1Rows_('Trips sheet').filter(function (r) { return String(r.Status || '') !== 'Removed'; });
  var byKey = {};
  d1trips.forEach(function (r) { byKey[r.Key] = r; });
  compare('Trips sheet', trips, trips.map(function (o) { return byKey[o.Key] || {}; }));
  if (d1trips.length !== trips.length) problems.push('Trips sheet: ' + trips.length + ' trips on the sheet, ' + d1trips.length + ' in D1');
  problems.slice(0, 50).forEach(function (p) { Logger.log('DIFFERENT %s', p); });
  Logger.log(problems.length ? '%s difference(s): fix them before switching on' : 'D1 matches the sheets (%s)', problems.length || JSON.stringify(bridge_('counts').counts));
  if (problems.length) throw new Error('checkD1Copy: ' + problems.length + ' difference(s)');
  return true;
}

/* ---------- PIN-entry pauses (task 62) ---------- */

/** The pauses kept as LOCK_<key> script properties (before DATA_STORE_CREDITS = d1) that haven't ended: [{key, until}]. */
function propLockouts_() {
  var props = PropertiesService.getScriptProperties().getProperties(), now = Date.now(), out = [];
  Object.keys(props).forEach(function (k) {
    var m = /^LOCK_(.+)$/.exec(k), until = Number(props[k]) || 0;
    if (m && until > now) out.push({ key: m[1], until: until });
  });
  return out;
}

/**
 * When the long pause on a wrong-try counter ends (ms), or 0. An ended one is cleared. D1 Lockouts with
 * DATA_STORE_CREDITS = d1, else LOCK_<key>; a LOCK_ property still running counts in D1 mode too (a pause that started
 * between copyToD1 and the switch). If D1 can't be read, only the property and the 10-minute window apply: a bridge
 * hiccup never stops a right PIN from working.
 */
var LOCKOUT_MEMO_ = {};
function lockoutUntil_(key) {
  var now = Date.now(), props = PropertiesService.getScriptProperties(), prop = Number(props.getProperty('LOCK_' + key) || 0);
  if (prop && !(prop > now)) { try { props.deleteProperty('LOCK_' + key); } catch (err) { /* cleared next time */ } prop = 0; }
  if (!d1CreditsOn_()) return prop;
  if (LOCKOUT_MEMO_.hasOwnProperty(key)) return Math.max(prop, LOCKOUT_MEMO_[key]);
  var best = 0, ended = [];
  try {
    d1Rows_('Lockouts', { 'Key': key }).forEach(function (r) { var u = Number(r.Until) || 0; if (u > now) best = Math.max(best, u); else ended.push(r._row); });
  } catch (err) {
    console.error('lockoutUntil: ' + err.message);
    return prop;
  }
  if (ended.length) { try { d1Remove_('Lockouts', ended); } catch (err) { /* cleared next time */ } }
  LOCKOUT_MEMO_[key] = best;
  return Math.max(prop, best);
}

/** Starts a long pause on a wrong-try counter until the given time (ms). Throws if it can't be stored. */
function lockoutSet_(key, until) {
  delete LOCKOUT_MEMO_[key];
  if (!d1CreditsOn_()) { PropertiesService.getScriptProperties().setProperty('LOCK_' + key, String(until)); return; }
  d1Append_('Lockouts', [{ 'Key': key, 'Until': until, 'Created': nowText_() }]);
}

/** Every pause running now: [{key, until}] (for the Ops portal and clearLocks). Ended D1 rows are deleted here. */
function lockoutsActive_() {
  var best = {};
  propLockouts_().forEach(function (l) { best[l.key] = l.until; });
  if (d1CreditsOn_()) {
    var now = Date.now(), ended = [];
    d1Rows_('Lockouts').forEach(function (r) {
      var u = Number(r.Until) || 0, k = String(r.Key);
      if (u > now) { if (!(best[k] >= u)) best[k] = u; } else ended.push(r._row);
    });
    if (ended.length) { try { d1Remove_('Lockouts', ended); } catch (err) { /* cleared next time */ } }
  }
  return Object.keys(best).map(function (k) { return { key: k, until: best[k] }; });
}

/**
 * Editor runner (admin job, task 62): lifts every PIN-entry pause running now, on whichever store this project uses,
 * and logs which. Pauses end by themselves (24 hours for a trip, 6 for the plain link); this is for the rare case
 * someone shouldn't wait. One pause by hand instead: D1 console, DELETE FROM lockouts WHERE lock_key = 'pin-fails-<trip key>';
 */
function clearLocks() {
  var gone = lockoutsActive_(), props = PropertiesService.getScriptProperties();
  if (d1CreditsOn_()) {
    var ids = d1Rows_('Lockouts').map(function (r) { return r._row; });
    if (ids.length) d1Remove_('Lockouts', ids);
  }
  // LOCK_ properties go too, on either store, so a roll-back of the switch can't bring a lifted pause back
  propLockouts_().forEach(function (l) { props.deleteProperty('LOCK_' + l.key); });
  LOCKOUT_MEMO_ = {};
  Logger.log(gone.length ? 'Lifted: %s' : 'No PIN-entry pause was running%s', gone.map(function (l) { return l.key + ' (until ' + new Date(l.until).toISOString() + ')'; }).join(', '));
  return gone;
}

/* ---------- the trip inboxes and their files (task 63) ---------- */

/** Every trip that has an inbox spreadsheet (script property INBOX_<key>): [{key, id, trip}]. */
function sheetInboxes_() {
  var props = PropertiesService.getScriptProperties().getProperties(), trips = {};
  getTrips_(true).forEach(function (t) { trips[t.key] = t; });
  return Object.keys(props).filter(function (k) { return /^INBOX_/.test(k) && props[k]; }).sort().map(function (k) {
    var key = k.slice(6);
    return { key: key, id: props[k], trip: trips[key] || { key: key } };
  });
}

/** The Drive file id in a Drive link or a bare id, or ''. */
function driveIdOf_(s) {
  s = String(s || '').trim();
  var m = /\/d\/([A-Za-z0-9_-]{20,})/.exec(s) || /[?&]id=([A-Za-z0-9_-]{20,})/.exec(s) || /^([A-Za-z0-9_-]{20,})$/.exec(s);
  return m ? m[1] : '';
}

/**
 * Copies one Drive file to R2 for the trip and returns "r2:<id>", or '' when it can't (gone, too big, a kind R2 doesn't
 * keep, such as a Word file). The same Drive file is only ever copied once (the bridge remembers its id).
 */
function driveToR2_(tripKey, kind, driveId, name) {
  try {
    var blob = DriveApp.getFileById(driveId).getBlob(), mime = String(blob.getContentType() || '').toLowerCase();
    if (!UPLOAD_TYPES[mime] && mime !== 'text/plain') return '';
    var bytes = blob.getBytes();
    if (!bytes.length || bytes.length > UPLOAD_MAX_BYTES) return '';
    var r = bridge_('filePut', { trip: tripKey, kind: kind, name: String(name || blob.getName() || 'file').slice(0, 120), mime: mime,
      data: Utilities.base64Encode(bytes), drive: driveId });
    return 'r2:' + r.id;
  } catch (err) {
    console.error('copy file ' + driveId + ' to R2: ' + err.message);
    return '';
  }
}

/** A Bookings row's Files JSON with each Drive file copied to R2 (a file that can't be copied keeps its Drive id). */
function bookingFilesToR2_(o) {
  var fl = [];
  try { fl = JSON.parse(o.Files || '[]'); } catch (err) { return o.Files; }
  if (!Array.isArray(fl) || !fl.length || String(o.Status) === 'Removed') return o.Files;
  return JSON.stringify(fl.map(function (f) {
    if (!f || !f.id || r2Id_(f.id)) return f;
    var ref = driveToR2_(String(o.Trip), 'booking', f.id, f.name);
    return ref ? Object.assign({}, f, { id: ref }) : f;
  }));
}

/** One inbox sheet's rows as the copy sends them, keeping each row's number, with Drive files copied to R2. */
function inboxCopyRows_(ib) {
  return inboxRows_(ib.id).map(function (m) {
    var file = String(m.file || '').split(/\n+/).filter(Boolean).map(function (line) {
      var d = driveIdOf_(line), st = String(m.status).trim().toLowerCase();
      // a first draft's own plan files stay in Drive (the draft task reads them there; plans move with task 64)
      if (!d || st === 'drafting' || DRAFT_ROW_RE.test(m.text)) return line;
      return driveToR2_(ib.key, /^add this booking/i.test(m.text) ? 'booking' : 'upload', d, '') || line;
    }).join('\n');
    return { row: m.row, time: m.time, from: m.from, text: m.text, status: m.status, reply: m.reply, done: m.done, re: m.re || '', file: file };
  });
}

/** copyToD1's part for the inboxes: every trip's inbox sheet, in chunks. Returns {trip key: rows}. */
function copyInboxes_(replace) {
  var done = {};
  sheetInboxes_().forEach(function (ib) {
    var rows = inboxCopyRows_(ib);
    for (var i = 0, first = true; first || i < rows.length; i += D1_CHUNK, first = false) {
      bridge_('inboxImport', { trip: ib.key, rows: rows.slice(i, i + D1_CHUNK), first: first, replace: replace, confirm: replace ? 'replace before switch' : '' });
    }
    done[ib.key] = rows.length;
  });
  return done;
}

/** checkD1Copy's part for the inboxes: every row and cell (but the files, which point at R2 now) of every inbox. */
function checkInboxes_(problems) {
  var keys = ['row', 'time', 'from', 'text', 'status', 'reply', 'done', 're'];
  sheetInboxes_().forEach(function (ib) {
    var sheet = inboxRows_(ib.id), d1 = bridge_('inboxRows', { trip: ib.key }).rows || [], byRow = {};
    d1.forEach(function (m) { byRow[m.row] = m; });
    if (sheet.length !== d1.length) problems.push('Inbox ' + ib.key + ': ' + sheet.length + ' rows on the sheet, ' + d1.length + ' in D1');
    sheet.forEach(function (m) {
      var o = byRow[m.row];
      if (!o) { problems.push('Inbox ' + ib.key + ' row ' + m.row + ': not in D1'); return; }
      keys.forEach(function (k) {
        if (String(m[k] == null ? '' : m[k]) !== String(o[k] == null ? '' : o[k])) problems.push('Inbox ' + ib.key + ' row ' + m.row + ' ' + k + ': sheet "' + String(m[k]).slice(0, 40) + '", D1 "' + String(o[k]).slice(0, 40) + '"');
      });
    });
  });
}
