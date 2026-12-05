/**
 * How good are the answers? (JY, 26 Nov 2026). Two signals the spend page (admin/) shows beside the cost:
 *
 * 1. "Not right?" flags. On My requests, a person can flag one of their own finished requests or questions (Done or
 *    Not done) with an optional note. flagRequest saves a row on the Members sheet's Feedback tab with the request,
 *    the reply it got, and the run that handled it (from the Runs or Questions tab), so the session can be opened.
 *    One flag per request. Flagged rows come back to the page with flagged: true (inboxFor_, Ask.js).
 * 2. Likely redos, worked out when the spend page loads (redoStats_): the same person sends a request on the same
 *    trip within 24 hours after one was finished, and the two share most of their words, or the new one is a reply
 *    to it (the Re column). Answers to "Question for you" (Pending) rows are counted apart, as follow-ups.
 */
var REDO_HOURS = 24, REDO_SIMILAR = 0.4;

/** Row numbers of the trip's questions (Questions tab Row, which can be a comma list). */
function questionRows_(trip, qrows) {
  var qs = {};
  (qrows || membersRows_('Questions')).forEach(function (r) {
    if (r.Trip !== trip.key) return;
    String(r.Row || '').split(',').forEach(function (n) { n = Math.floor(Number(n) || 0); if (n) qs[n] = true; });
  });
  return qs;
}

/** The run that handled inbox row n: the newest Runs (or Questions) row on the trip that lists it. */
function runForRow_(trip, n, kind) {
  var rows = membersRows_(kind === 'question' ? 'Questions' : 'Runs').filter(function (r) {
    return r.Trip === trip.key && String(r[kind === 'question' ? 'Row' : 'Rows'] || '').split(',').some(function (x) { return Math.floor(Number(x) || 0) === n; });
  });
  return rows.length ? rows[rows.length - 1] : null;
}

/** API: flag one of my finished requests as not right. me: the name a PIN phone sends under (a signed-in name wins). */
function flagRequest(key, cred, me, row, note) {
  var trip = checkAccess_(key, cred);
  var who = String(writeAs_(me, true) || '').replace(/\s+/g, ' ').trim().slice(0, 40);
  row = Math.floor(Number(row) || 0);
  note = String(note || '').replace(/\s+/g, ' ').trim().slice(0, 500);
  if (!who || row < 2) throw new Error('empty');
  var id = inboxId_(trip, false);
  if (!id) throw new Error('nothing');
  var m = inboxRows_(id).filter(function (r) { return r.row === row; })[0];
  var st = m ? String(m.status).trim().toLowerCase() : '';
  if (!m || m.from !== who || ['done', 'skipped', 'not done'].indexOf(st) < 0) throw new Error('nothing');
  var cache = CacheService.getScriptCache(), rk = 'flag-rate-' + trip.key;
  var n = Number(cache.get(rk) || 0);
  if (n >= 30) throw new Error('busy');
  cache.put(rk, String(n + 1), 3600);
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var fb = membersRows_('Feedback');
    if (fb.some(function (r) { return r.Trip === trip.key && Number(r.Row) === row; })) throw new Error('onalready');
    var qrows = membersRows_('Questions'), kind = questionRows_(trip, qrows)[row] ? 'question' : 'request';
    var run = runForRow_(trip, row, kind);
    membersAppend_('Feedback', { 'Time': isoNow_(), 'Ref': newRef_('FB'), 'Trip': trip.key,
      'Email': ACCESS && ACCESS.kind === 'session' ? ACCESS.email : '', 'Name': who, 'Row': row, 'Kind': kind,
      'Request': String(m.text).slice(0, 500), 'Reply': String(m.reply || '').slice(0, 500), 'Status': m.status,
      'Run': run ? String(run.Run || run.Ask || '') : '', 'Session': run ? String(run.Session || '') : '', 'Note': note });
    return JSON.stringify(inboxFor_(trip, inboxRows_(id), who, qrows));
  } finally { lock.releaseLock(); }
}

/** Inbox row numbers flagged on this trip. */
function flaggedRows_(trip, frows) {
  var f = {};
  (frows || membersRows_('Feedback')).forEach(function (r) { if (r.Trip === trip.key) f[Number(r.Row)] = true; });
  return f;
}

function redoWords_(t) {
  var stop = { the: 1, and: 1, for: 1, with: 1, our: 1, can: 1, please: 1, from: 1, this: 1, that: 1, are: 1, was: 1, you: 1, all: 1, but: 1, not: 1 };
  var w = {};
  String(t || '').toLowerCase().replace(/^urgent:\s*/, '').split(/[^a-z0-9À-￿]+/).forEach(function (x) { if (x.length > 2 && !stop[x]) w[x] = 1; });
  return w;
}
function redoSimilar_(a, b) {
  var wa = redoWords_(a), wb = redoWords_(b), ka = Object.keys(wa), kb = Object.keys(wb);
  if (!ka.length || !kb.length) return 0;
  var both = ka.filter(function (k) { return wb[k]; }).length;
  return both / (ka.length + kb.length - both);
}
function redoTime_(s) { var t = new Date(String(s || '').replace(' ', 'T')).getTime(); return isFinite(t) ? t : null; }

/**
 * Likely redos per trip, for the spend page. trips: trip objects; since: ms. Never throws (a trip whose inbox
 * can't be read is skipped). Returns { trips: {key: {done, redone, followups}}, redos: [...] } (newest 50 redos).
 */
function redoStats_(trips, since, qrows) {
  var out = { trips: {}, redos: [] };
  trips.forEach(function (trip) {
    try {
      var id = inboxId_(trip, false);
      if (!id) return;
      var qs = questionRows_(trip, qrows);
      var rows = inboxRows_(id).filter(function (m) { var t = redoTime_(m.time); return !qs[m.row] && t != null && t >= since; });
      var o = out.trips[trip.key] = { done: 0, redone: 0, followups: 0 };
      var pending = {};
      rows.forEach(function (m) { if (/^(pending|needs jy)$/i.test(String(m.status).trim())) pending[m.row] = true; });
      rows.forEach(function (m, i) {
        if (m.re && pending[m.re]) o.followups++;
        if (!/^(done|skipped|not done)$/i.test(String(m.status).trim())) return;
        o.done++;
        var t0 = redoTime_(m.done) || redoTime_(m.time);
        var again = rows.slice(i + 1).filter(function (n) {
          var t = redoTime_(n.time);
          if (n.from !== m.from || t == null || t < t0 || t - t0 > REDO_HOURS * 3600e3) return false;
          return n.re === m.row || redoSimilar_(m.text, n.text) >= REDO_SIMILAR;
        })[0];
        if (!again) return;
        o.redone++;
        out.redos.push({ trip: trip.key, from: m.from, time: m.time, first: String(m.text).slice(0, 200), reply: String(m.reply || '').slice(0, 200),
          status: m.status, again: String(again.text).slice(0, 200), againTime: again.time });
      });
    } catch (err) { console.error('redoStats ' + trip.key + ': ' + err.message); }
  });
  out.redos = out.redos.slice(-50);
  return out;
}
