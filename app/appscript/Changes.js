/**
 * Changes since this morning (upgrade task 13).
 *
 * The first time a trip is read on a new day (in the trip's time zone), its parsed plan and expense rows are
 * kept as that morning's snapshot. Every later fresh read compares against it and lists what changed:
 * a stop moved to another time, added, removed, replaced at the same time, or edited, and expenses logged.
 * Small tweaks (a typo fixed in a stop's name or notes) are not listed, and expenses are one line with a count
 * ("3 expense records updated"), not one line per row (JY, 5 Dec 2026).
 * Each change carries the time it was first seen, so the page can tag the card "Changed 10:12".
 * The next day starts clean with a new snapshot.
 *
 * Storage: one script property per trip, SNAP_<key> = {date, days, exp, seen}. Only short fingerprints are
 * kept (a few KB for a 10-day trip), never the doc's text. It is written only when the day rolls over or a
 * new change is first seen, never on an ordinary read. Runs inside getTripData_ after a fresh read, so it
 * never slows down opening from the cache, and any error here is swallowed (the trip still opens).
 */
var SNAP_MAX = 8500;  // script property values are capped at 9 KB

/** FNV-1a, 32 bit, as 6 base-36 characters: enough to notice an edit, small enough to store. */
function snapHash_(s) {
  var h = 0x811c9dc5;
  s = String(s);
  for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = (h + ((h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24))) >>> 0; }
  return ('00000' + h.toString(36)).slice(-6);
}

/** What a stop looks like, without its time (a time change is reported as a move, not an edit). */
function snapItemHash_(it) {
  var c = {};
  Object.keys(it).forEach(function (k) { if (k !== 'time') c[k] = it[k]; });
  return snapHash_(JSON.stringify(c));
}

/** Every piece of text in a stop except its name and time (the name is compared on its own). */
function snapTexts_(v, key, out) {
  if (key === 'time' || key === 'name' && out.top) return out;
  if (typeof v === 'string') out.push(v);
  else if (typeof v === 'number' || typeof v === 'boolean') out.push(String(v));
  else if (v && typeof v === 'object') {
    var top = out.top; out.top = false;
    Object.keys(v).forEach(function (k) { snapTexts_(v[k], k, out); });
    out.top = top;
  }
  return out;
}

/**
 * What tells a real change from a small tweak: [facts hash, word count]. Facts are the numbers (times, prices,
 * booking codes), links, the kind and booking status, and how many notes, details and backups the stop has.
 * A typo fix keeps the facts and (near enough) the word count; anything else counts as an edit.
 */
function snapGist_(it) {
  var texts = snapTexts_(it, '', Object.assign([], { top: true }));
  var all = texts.join(' ');
  var facts = [it.kind || '', it.status || '', it.meal || '', (it.tags || []).join(','), !!it.optional,
    (it.notes || []).length, (it.details || []).length, (it.info || []).length,
    (it.backups || []).map(function (b) { return String(b.name || '').toLowerCase(); }).join(','),
    (all.match(/https?:\/\/\S+/g) || []).sort().join(' '),
    (all.replace(/https?:\/\/\S+/g, ' ').match(/\d+(?:[.,:]\d+)*/g) || []).join(' ')].join('|');
  var words = (all.replace(/https?:\/\/\S+/g, ' ').match(/[^\s\d]+/g) || []).length;
  return [snapHash_(facts), words];
}

/** True when two names differ only by a typo or two (case, punctuation, a letter here or there). */
function snapSameName_(a, b) {
  a = String(a || '').toLowerCase().replace(/[^a-z0-9\u00c0-\uffff]+/g, '');
  b = String(b || '').toLowerCase().replace(/[^a-z0-9\u00c0-\uffff]+/g, '');
  if (a === b) return !!a;
  var lim = Math.max(1, Math.floor(Math.max(a.length, b.length) / 8));
  if (Math.abs(a.length - b.length) > lim || Math.min(a.length, b.length) < 4) return false;
  var prev = [], cur, i, j;
  for (j = 0; j <= b.length; j++) prev[j] = j;
  for (i = 1; i <= a.length; i++) {
    cur = [i];
    for (j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length] <= lim;
}

/** A stop's content changed by more than a small tweak. Old snapshots (no gist kept) count any change. */
function snapBigEdit_(b, it) {
  var g = snapGist_(it);
  if (b.g == null || b.w == null) return true;
  return b.g !== g[0] || Math.abs(b.w - g[1]) > Math.max(2, Math.round(b.w / 10));
}

function snapExpHash_(x) {
  return snapHash_([x.date, x.desc, x.amount, x.currency, x.paid_by].join('|'));
}

/** The compact fingerprint of a trip's data: per day, each stop's name, time and content hash; each expense row's hash. */
function snapOf_(data) {
  var days = {};
  ((data.plan && data.plan.days) || []).forEach(function (d) {
    days[d.date] = (d.items || []).map(function (it) {
      return [String(it.name || '').slice(0, 60), it.time || '', snapItemHash_(it)].concat(snapGist_(it));
    });
  });
  var exp = ((data.expenses && data.expenses.recent) || []).map(snapExpHash_);
  return { days: days, exp: exp };
}

/**
 * Compares the current data with the morning snapshot. Returns a list of
 * {date, name, kind: moved|added|removed|replaced|edited|expense, text, from?, to?, count?}.
 * A stop whose name or notes changed only by a typo is not listed. All expense rows added or changed since the
 * morning make one entry with a count.
 */
function diffSnap_(base, data) {
  var out = [];
  ((data.plan && data.plan.days) || []).forEach(function (d) {
    var before = (base.days[d.date] || []).map(function (b) { return { n: b[0], t: b[1], h: b[2], g: b[3], w: b[4], used: false }; });
    var free = [];
    (d.items || []).forEach(function (it) {
      var n = String(it.name || '').slice(0, 60), h = snapItemHash_(it);
      var m = before.filter(function (b) { return !b.used && b.n === n && b.t === (it.time || ''); })[0] ||
        before.filter(function (b) { return !b.used && b.n === n; })[0];
      if (!m) { free.push(it); return; }
      m.used = true;
      if (m.t !== (it.time || '')) out.push({ date: d.date, name: it.name, kind: 'moved', from: m.t, to: it.time || '',
        text: it.name + ' moved ' + (m.t || 'no time') + ' → ' + (it.time || 'no time') });
      else if (m.h !== h && snapBigEdit_(m, it)) out.push({ date: d.date, name: it.name, kind: 'edited', text: it.name + ' updated' });
    });
    var gone = before.filter(function (b) { return !b.used; });
    // a name with a typo fixed is the same stop: only a new time or a real edit is listed
    free = free.filter(function (it) {
      var t = it.time || '', near = gone.filter(function (b) { return !b.used && snapSameName_(b.n, it.name); });
      var m = near.filter(function (b) { return b.t === t; })[0] || near[0];
      if (!m) return true;
      m.used = true;
      if (m.t !== t) out.push({ date: d.date, name: it.name, kind: 'moved', from: m.t, to: t,
        text: it.name + ' moved ' + (m.t || 'no time') + ' → ' + (t || 'no time') });
      else if (snapBigEdit_(m, it)) out.push({ date: d.date, name: it.name, kind: 'edited', text: it.name + ' updated' });
      return false;
    });
    free.forEach(function (it) {
      // a new stop at the time an old one had: the old one was swapped for it
      var old = gone.filter(function (b) { return !b.used && b.t && b.t === (it.time || ''); })[0];
      if (old) { old.used = true; out.push({ date: d.date, name: it.name, kind: 'replaced', from: old.n, text: it.name + ' instead of ' + old.n }); }
      else out.push({ date: d.date, name: it.name, kind: 'added', text: it.name + ' added' + (it.time ? ' at ' + it.time : '') });
    });
    gone.filter(function (b) { return !b.used; }).forEach(function (b) {
      out.push({ date: d.date, name: b.n, kind: 'removed', text: b.n + ' removed' });
    });
  });
  if (base.exp) {
    // rows new since the morning, and morning rows no longer there: an edited row is one of each, so the
    // larger of the two is how many records changed
    var had = {}, added = 0, gone = 0;
    base.exp.forEach(function (h) { had[h] = (had[h] || 0) + 1; });
    ((data.expenses && data.expenses.recent) || []).forEach(function (x) {
      var h = snapExpHash_(x);
      if (had[h]) had[h]--; else added++;
    });
    Object.keys(had).forEach(function (h) { gone += had[h]; });
    var n = Math.max(added, gone);
    if (n) out.push({ date: null, name: 'Expenses', kind: 'expense', count: n,
      text: n + (n === 1 ? ' expense record' : ' expense records') + ' updated' });
  }
  return out;
}

function snapKey_(c) { return c.kind === 'expense' ? 'expense' : [c.kind, c.date || '', c.name, c.to || c.from || ''].join('|'); }

/**
 * Adds data.changes = {since, list} for the page. today: 'yyyy-MM-dd', now: 'HH:mm', both in the trip's time zone
 * (passed in so the test can fix them). Keeps or replaces the morning snapshot in script property SNAP_<key>.
 */
function applyChanges_(trip, data, today, now) {
  var props = PropertiesService.getScriptProperties(), pk = 'SNAP_' + trip.key;
  var snap = null;
  try { snap = JSON.parse(props.getProperty(pk) || 'null'); } catch (e) { snap = null; }
  if (!snap || snap.date !== today || !snap.days) {
    snap = snapOf_(data);
    snap.date = today; snap.seen = {};
    var js = JSON.stringify(snap);
    if (js.length > SNAP_MAX) { snap.exp = null; js = JSON.stringify(snap); }  // very long expense list: plan changes only
    if (js.length <= SNAP_MAX) props.setProperty(pk, js);
    data.changes = { since: today, list: [] };
    return data.changes;
  }
  var list = diffSnap_(snap, data), seen = {}, dirty = false;
  list.forEach(function (c) {
    var k = snapKey_(c);
    c.at = (snap.seen || {})[k] || now;
    seen[k] = c.at;
    if (!(snap.seen || {})[k]) dirty = true;
  });
  // a change that was undone drops out of the list (and out of seen)
  if (Object.keys(snap.seen || {}).some(function (k) { return !(k in seen); })) dirty = true;
  if (dirty) {
    snap.seen = seen;
    var s = JSON.stringify(snap);
    if (s.length <= SNAP_MAX) props.setProperty(pk, s);
  }
  data.changes = { since: today, list: list };
  return data.changes;
}

/** Wrapper used by getTripData_: the trip's own time zone, and never fails the read. */
function addChanges_(trip, data) {
  try {
    var tz = trip.tz || 'Asia/Singapore', d = new Date(), today = Utilities.formatDate(d, tz, 'yyyy-MM-dd');
    // a trip that ended over SNAP_KEEP_DAYS ago keeps no snapshot (script properties share one 500 KB limit)
    if (trip.end && today > addDays_(trip.end, SNAP_KEEP_DAYS)) {
      var props = PropertiesService.getScriptProperties();
      if (props.getProperty('SNAP_' + trip.key) != null) props.deleteProperty('SNAP_' + trip.key);
      return;
    }
    applyChanges_(trip, data, today, Utilities.formatDate(d, tz, 'HH:mm'));
  } catch (err) {
    console.error('Changes for ' + trip.key + ': ' + (err && err.message));
  }
}
