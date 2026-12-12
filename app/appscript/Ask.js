/**
 * Questions answered by Claude in 2 to 5 minutes (upgrade task 12, built 23 Nov 2026 on JY's Claude plan).
 *
 * JY, 23 Nov 2026: answers come from a Claude scheduled task started through its API trigger, not an API key.
 * A question is an inbox row with Status "Asking" (the Apply now run only takes
 * "Waiting" rows, so a question never costs an Apply). askQuestion adds the row and starts the question task
 * at once (script properties ASK_FIRE_URL and ASK_FIRE_TOKEN). The task only reads the itinerary doc and
 * expense sheet, writes its answer into the row's Reply, sets Status Done and Done at, and never edits the plan.
 *
 * Cost: the first ASK_FREE questions a person asks each day (UTC day) are free, then ASK_COST credit each, paid
 * by the asker (Credits.js). With credits off (live until CREDITS = on) every question is free. People who
 * opened the trip with its PIN have no wallet: they get the free questions only ('askfree' after that).
 *
 * Starting the task: one start per trip covers every question sent in the next ASK_BATCH_MS (the task picks up
 * all Asking rows, and keeps going while new ones arrive). If it can't start (no trigger set, limit hit), the
 * row stays Asking, any credit is refunded, and the next getInbox on the trip after ASK_RETRY_MS starts it
 * again, free. Each task can be started 30 times an hour and the account 100 times an hour.
 *
 * Storage: the Members sheet's Questions tab (Time, Ask, Trip, Email, Name, Row, Credits, Status, Session, Note).
 */
var ASK_FREE = 3, ASK_COST = 1, ASK_DAILY_MAX = 30;
var ASK_STARTS_PER_HOUR = 6;   // question task starts per trip an hour (credit abuse review, JY 26 Nov 2026)
var ASK_BATCH_MS = 60e3;       // a question within a minute of the last start rides on that run
var ASK_RETRY_MS = 8 * 60e3;   // an Asking row older than this gets the task started again (no charge)
var ASK_ENGINE_STARTS_PER_HOUR = 30;  // on the API engine (Engine.js) each question is its own run of a few seconds

/** True when questions can be answered: the question task is set up (both script properties), or the API engine is on. */
function askOn_() {
  return askTaskOn_() || askEngineOn_();
}

/** True when the question routine itself is set up (photos and files to read still need it). */
function askTaskOn_() {
  var p = PropertiesService.getScriptProperties();
  return !!(String(p.getProperty('ASK_FIRE_URL') || '').trim() && String(p.getProperty('ASK_FIRE_TOKEN') || '').trim());
}

function askRows_(rows) {
  return rows.filter(function (m) { return String(m.status).trim().toLowerCase() === 'asking'; }).map(function (m) { return m.row; });
}

/**
 * Starts the question task for the trip's Asking rows. Returns the session link or ''. Throws on failure.
 * all: the inbox rows (inboxRows_). With ASK_ENGINE = on, the Asking rows in rows go to the API engine instead
 * (Engine.js; returns "engine:<run id>"), and the task is started only for photos and files to read.
 */
function fireAsk_(trip, inbox, rows, reading, all) {
  reading = reading || [];
  if (askEngineOn_() && all) {
    var want = {};
    rows.forEach(function (n) { want[n] = true; });
    var run = engineAsk_(trip, all.filter(function (m) { return want[m.row]; }));
    if (!reading.length) { claimAskFire_(trip); return run; }
    rows = [];
    fireAskTask_(trip, inbox, rows, reading);
    return run;
  }
  return fireAskTask_(trip, inbox, rows, reading);
}

function fireAskTask_(trip, inbox, rows, reading) {
  var out = fireTask_('ASK_FIRE_URL', 'ASK_FIRE_TOKEN', 'Questions from the Just Follow app (' + (isTest_() ? 'TEST backend' : 'live') + '). ' +
    'Trip: ' + trip.name + ' (key ' + trip.key + ', time zone ' + trip.tz + '). Inbox spreadsheet id: ' + inbox + '. Itinerary doc id: ' + (trip.doc || '') +
    '. Expense sheet id: ' + (trip.sheet || '') + '. Asking rows: ' + (rows.length ? rows.join(', ') : 'none') + '. ' +
    (reading.length ? 'Reading rows (a photo or file to read, Status Reading, its Drive link in column H): ' + reading.join(', ') + '. ' +
      'For each Reading row: open the file, write what it says that matters for the trip into Reply as one short request of at most 400 characters ' +
      '(for a booking: what, where, dates and times, booking ref; for a receipt: what, amount, currency, who paid; for a place: its name and what the ' +
      'sender\'s note asks, or where it could fit in the plan), then set Status to Read. ' +
      'A Reading row whose Message starts "Receipt:" is a receipt to log: write Reply as one expense line, "Here\'s what I read: <what> at <place>, ' +
      '<amount> <currency>, paid by <payer>, <date YYYY-MM-DD>", with the payer the sender (From) unless their note or the receipt names another traveller, ' +
      'and any split from their note. Only change rows still Reading. Never change the plan or the expense sheet. ' : '') +
    'Answer them now, whatever the time.');
  claimAskFire_(trip);
  return out;
}

function lastAskFire_(trip) { return Number(CacheService.getScriptCache().get('askfire-' + trip.key) || 0); }

/**
 * When the question task was last started on this trip: the later of the cache mark and the newest Started or
 * Retried row on the Questions tab. The cache alone isn't enough: on 23 Nov 2026 three starts within a second
 * (Retried, Started, Retried) each missed the others' cache mark. Call it while holding the script lock, after
 * which the Questions tab is the source of truth, because every start writes its row before the lock is released.
 */
function lastAskStart_(trip, qrows) {
  var t = lastAskFire_(trip);
  (qrows || membersRows_('Questions')).forEach(function (r) {
    if (r.Trip !== trip.key || (r.Status !== 'Started' && r.Status !== 'Retried')) return;
    var ms = new Date(r.Time).getTime();
    if (ms > t) t = ms;
  });
  return t;
}
/**
 * Questions are private to the asker (JY, 26 Nov 2026): every inbox list the server sends leaves out other
 * people's questions and their answers. A question is a row listed on the Questions tab for this trip (Row can
 * be a comma list on Retried rows) or a row still Asking. Each kept row gets q: true when it is a question.
 * me is the viewer: a signed-in member's own name always wins over the name the page sends.
 */
function inboxFor_(trip, rows, me, qrows) {
  var who = ACCESS && ACCESS.kind === 'session' ? String(ACCESS.name || '') : String(me || '').trim();
  var qs = {}, frows = null;
  if (!qrows) { var both = membersRowsMany_(['Questions', 'Feedback']); qrows = both.Questions; frows = both.Feedback; }  // one read, not two
  qrows.forEach(function (r) {
    if (r.Trip !== trip.key) return;
    String(r.Row || '').split(',').forEach(function (n) { n = Math.floor(Number(n) || 0); if (n) qs[n] = true; });
  });
  var flagged = flaggedRows_(trip, frows);  // "Not right?" flags (Feedback.js)
  return rows.filter(function (m) {
    // a photo or file being read, read or dropped (Upload.js) stays private to its sender until they send it
    var st = String(m.status).trim().toLowerCase();
    var q = !!qs[m.row] || st === 'asking' || st === 'reading' || st === 'read' || st === 'cancelled' || st === 'drafting';
    if (q) m.q = true;
    if (flagged[m.row]) m.flagged = true;
    return !q || (who && m.from === who);
  }).slice(-150);
}
/** How many times the question task was started (or started again) on this trip in the last hour. */
function askStartsHour_(trip, qrows) {
  var since = Date.now() - 3600e3;
  return (qrows || membersRows_('Questions')).filter(function (r) {
    return r.Trip === trip.key && (r.Status === 'Started' || r.Status === 'Retried') && new Date(r.Time).getTime() > since;
  }).length;
}

/** Marks the task as started on this trip now (before the call, so a second caller doesn't start it too). */
function claimAskFire_(trip) { CacheService.getScriptCache().put('askfire-' + trip.key, String(Date.now()), 900); }

/**
 * API: ask Claude a question about the trip. Adds an Asking row and starts the question task.
 * Returns { inbox, free (free questions left today, or null when unlimited), charged, status }.
 */
function askQuestion(key, cred, from, text) {
  var trip = checkAccess_(key, cred);
  if (!askOn_()) throw new Error('askoff');
  from = String(writeAs_(from) || '').replace(/\s+/g, ' ').trim().slice(0, 40);
  text = String(text || '').trim();
  if (!from || !text) throw new Error('empty');
  if (text.length > MSG_MAX) throw new Error('toolong');
  var cache = CacheService.getScriptCache(), rk = 'inbox-rate-' + trip.key;
  var n = Number(cache.get(rk) || 0);
  if (n >= 60) throw new Error('busy');
  cache.put(rk, String(n + 1), 600);
  var signed = !!(ACCESS && ACCESS.kind === 'session'), email = signed ? ACCESS.email : '';
  var lock = scriptLock_(20000);
  try {
    var today = isoDay_(new Date());
    var asked = membersRows_('Questions');
    var mine = asked.filter(function (r) {
      if (String(r.Time || '').slice(0, 10) !== today) return false;
      // trip-PIN phones share one allowance per trip: the name is whatever the phone sends, so it can't count alone
      return signed ? normEmail_(r.Email) === email : (r.Trip === trip.key && !r.Email);
    });
    if (mine.length >= ASK_DAILY_MAX) throw new Error('toomany');
    // a question that would start the task again: refused once the trip has had ASK_STARTS_PER_HOUR starts this hour
    // on the API engine every question is its own short run, so nothing joins a run and the hourly limit is higher
    var engine = askEngineOn_();
    if (engine ? askStartsHour_(trip, asked) >= ASK_ENGINE_STARTS_PER_HOUR
      : (Date.now() - lastAskStart_(trip, asked) >= ASK_BATCH_MS && askStartsHour_(trip, asked) >= ASK_STARTS_PER_HOUR)) throw new Error('askbusy');
    var freeUsed = mine.filter(function (r) { return !Number(r.Credits) && r.Status !== 'Failed'; }).length;
    var credits = creditsOn_(), pay = credits && freeUsed >= ASK_FREE;
    if (pay && !signed) throw new Error('askfree');
    var ref = newRef_('ASK'), parts = null;
    if (pay) {
      if (signed) ensureWelcome_(email, creditState_(email, today));
      parts = creditTake_(creditState_(email, today), ASK_COST);
      creditRow_({ email: email, change: -ASK_COST, source: 'Question', ref: ref, trip: trip.key, by: email, note: 'Question: ' + text.slice(0, 60) });
    }
    var id = inboxId_(trip, true);
    var now = Utilities.formatDate(new Date(), trip.tz, 'yyyy-MM-dd HH:mm');
    Sheets.Spreadsheets.Values.append({ values: [[now, from, text, 'Asking', '', '', '']] }, id, 'Inbox!A:G',
      { valueInputOption: 'RAW', insertDataOption: 'INSERT_ROWS' });
    var rows = inboxRows_(id), status = 'Started', session = '', note = '';
    var row = rows.length ? rows[rows.length - 1].row : '';
    if (!engine && Date.now() - lastAskStart_(trip, asked) < ASK_BATCH_MS) { status = 'Joined'; note = 'Picked up by the run started just before'; }
    else {
      claimAskFire_(trip);
      try { session = fireAsk_(trip, id, engine ? [row] : askRows_(rows), readRows_(rows), rows); }
      catch (err) {
        status = 'Failed'; note = String(err && err.message || err).slice(0, 300);
        CacheService.getScriptCache().remove('askfire-' + trip.key);  // nothing is running, so don't make others wait for it
        logError_(err, { fn: 'askQuestion', trip: trip.key, detail: note });
      }
    }
    if (status === 'Failed' && parts) {
      parts.forEach(function (pt) {
        creditRow_({ email: email, change: pt.n, source: 'Refund', ref: ref, trip: trip.key, lapses: pt.lapses, note: 'Question couldn\'t start', by: pt.free ? 'Just Follow' : '' });
      });
    }
    membersAppend_('Questions', { 'Time': isoNow_(), 'Ask': ref, 'Trip': trip.key, 'Email': email, 'Name': from, 'Row': row,
      'Credits': pay && status !== 'Failed' ? ASK_COST : 0, 'Status': status, 'Session': session === 'started' ? '' : session, 'Note': note });
    var left = credits ? Math.max(0, ASK_FREE - freeUsed - (pay || status === 'Failed' ? 0 : 1)) : null;
    return JSON.stringify({ inbox: inboxFor_(trip, rows, from, asked), free: left, charged: !!(pay && status !== 'Failed'), status: status });
  } finally { lock.releaseLock(); }
}

/**
 * Called when the inbox is read: if a question has been Asking for more than ASK_RETRY_MS and the task hasn't
 * been started for that long, start it again (free). Never throws.
 */
function retryAsks_(trip, id, rows) {
  var lock = null;
  try {
    collectEngineAnswers_(trip, id, rows);  // answers the API engine has finished go in first (Engine.js; never throws)
    if (!askOn_()) return;
    var waiting = rows.filter(function (m) { var st = String(m.status).trim().toLowerCase(); return st === 'asking' || st === 'reading'; });
    if (!waiting.length || Date.now() - lastAskFire_(trip) < ASK_RETRY_MS) return;
    var cutoff = Utilities.formatDate(new Date(Date.now() - ASK_RETRY_MS), trip.tz, 'yyyy-MM-dd HH:mm');
    if (!waiting.some(function (m) { return String(m.time) <= cutoff; })) return;
    // only one caller starts it: skip if askQuestion or another read holds the lock, and claim the start first
    lock = tryScriptLock_(100);
    if (!lock) return;
    var qrows = membersRows_('Questions');
    if (Date.now() - lastAskStart_(trip, qrows) < ASK_RETRY_MS) return;  // the sheet, not just the cache (see lastAskStart_)
    if (askStartsHour_(trip, qrows) >= (askEngineOn_() ? ASK_ENGINE_STARTS_PER_HOUR : ASK_STARTS_PER_HOUR)) return;  // hourly limit: tried again on a later read
    claimAskFire_(trip);
    var session = fireAsk_(trip, id, askRows_(rows), readRows_(rows), rows);
    membersAppend_('Questions', { 'Time': isoNow_(), 'Ask': newRef_('ASK'), 'Trip': trip.key, 'Row': askRows_(rows).join(','),
      'Credits': 0, 'Status': 'Retried', 'Session': session === 'started' ? '' : session,
      'Note': 'Started again for questions or files still waiting' + (readRows_(rows).length ? ' (reading inbox rows ' + readRows_(rows).join(',') + ')' : '') });
  } catch (err) { logError_(err, { fn: 'retryAsks', trip: trip.key }); }
  finally { if (lock) lock.releaseLock(); }
}

/** The GRANT_SPEC script property as {credits, ref, note, trips, emails}, or null when unset. Throws if it's wrong. */
function grantSpec_() {
  var raw = String(PropertiesService.getScriptProperties().getProperty('GRANT_SPEC') || '').trim();
  if (!raw) return null;
  var spec = JSON.parse(raw);
  var n = Math.floor(Number(spec.credits) || 0);
  if (n < 1 || n > 500) throw new Error('GRANT_SPEC: credits must be 1 to 500');
  var emails = {};
  (spec.emails || []).forEach(function (e) { if (normEmail_(e)) emails[normEmail_(e)] = true; });
  return { credits: n, ref: String(spec.ref || ('GRANT-' + n)).replace(/[^A-Za-z0-9-]/g, '').slice(0, 40),
    note: String(spec.note || 'Gift from Just Follow').slice(0, 80), trips: (spec.trips || []).map(String), emails: emails };
}

/** True when the spec covers this email: listed, or on one of its trips (Members row not Removed). */
function grantCovers_(spec, email, members) {
  email = normEmail_(email);
  if (!email) return false;
  if (spec.emails[email]) return true;
  if (!spec.trips.length) return false;
  return (members || membersRows_('Members')).some(function (r) {
    return spec.trips.indexOf(String(r.Trip)) >= 0 && String(r.Status) !== 'Removed' && normEmail_(r.Email) === email;
  });
}

/**
 * Editor runner: gives free credits to a list of people, once. Script property GRANT_SPEC holds JSON:
 *   {"credits": 50, "trips": ["<trip key>", ...], "emails": ["a@b.com", ...], "ref": "FRIENDS-50", "note": "Gift from Just Follow"}
 * Everyone on the named trips (Members rows not Removed, joined or invited) plus the listed emails gets the
 * credits as a Gift row that lapses in 18 months. An email that already has a row with this ref is skipped.
 * Since 25 Nov 2026 nobody has to run this again for people who join later: while GRANT_SPEC is set and credits
 * are on, anyone it covers gets the gift the first time their wallet is read (ensureWelcome_ in Credits.js).
 * Running it still gives everyone covered theirs at once. Logs who got what. Works the same on test and live.
 */
function grantCredits() {
  var spec = grantSpec_();
  if (!spec) throw new Error('GRANT_SPEC: set the script property first');
  var members = membersRows_('Members'), want = {};
  Object.keys(spec.emails).forEach(function (e) { want[e] = true; });
  members.forEach(function (r) { var e = normEmail_(r.Email); if (e && grantCovers_(spec, e, members)) want[e] = true; });
  var have = {};
  membersRows_('Credit log').forEach(function (r) { if (String(r.Reference) === spec.ref) have[normEmail_(r.Email)] = true; });
  var lapses = isoDay_(addMonths_(new Date(), FREE_MONTHS)), given = [], skipped = [];
  Object.keys(want).forEach(function (e) {
    if (have[e]) { skipped.push(e); return; }
    creditRow_({ email: e, change: spec.credits, source: 'Gift', ref: spec.ref, lapses: lapses, note: spec.note, by: 'Just Follow' });
    given.push(e);
  });
  Logger.log('%s: gave %s credits to %s people: %s', spec.ref, spec.credits, given.length, given.join(', ') || '(nobody new)');
  if (skipped.length) Logger.log('Already had them: %s', skipped.join(', '));
  return { ref: spec.ref, given: given, skipped: skipped };
}
