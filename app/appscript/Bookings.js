/**
 * Bookings by email, Show booking and the booking settings (upgrade task 41, 26 Nov 2026; JY chose option C).
 *
 *   1. Each trip has a private forwarding address, "<trip name>-<8 letters and digits>@justfollow.app" ("test-" in front on the
 *      test backend), made the first time someone opens Bookings. It is stored in the Members sheet's Trip settings
 *      (Setting "Booking address"). The organiser can swap it for a new one in Manage (the old one stops working).
 *   2. Cloudflare Email Routing sends every other address on justfollow.app to the Email Worker (worker/index.mjs),
 *      which reads the email and posts it here (receiveBooking) with the shared secret BOOKING_SECRET. Any sender works:
 *      the address is the key. Unknown addresses are rejected by the Worker, so nothing is saved and nothing is sent.
 *   3. receiveBooking saves the email as a PDF, and its PDF or photo attachments as they are, in a "Bookings" folder
 *      inside the trip's folder; adds a Waiting inbox request with the files' links in column H (applied with the next
 *      Apply now, like any request); records the booking on the Members sheet's Bookings tab; and emails the sender
 *      "Saved to <trip>" from hello@.
 *   4. Show booking: listBookings tells the page which saved bookings this person may see (and which of the plan's
 *      booking codes each one mentions, so the Tonight and Next flight cards can offer it). getBooking sends one file
 *      through the backend. Files are never shared and never get a Drive link anyone can open.
 *   5. Who sees a booking: Everyone on the trip (travellers, not viewers), or Only me (the sender and the organiser).
 *      New bookings follow the organiser's setting (Trip settings "Bookings who": everyone, the default, or sender);
 *      the sender or the organiser can switch one either way.
 *   6. Keep files: 30, 90 (default) or 365 days after the trip ends (Trip settings "Bookings keep"). cleanBookings, a
 *      daily trigger, emails the organiser a week before and then moves the files to Drive's bin (Status Removed).
 *
 * Saving and showing use no Claude, so they are free. Putting a booking into the plan is the normal Apply now.
 */
var BOOKING_DAILY_MAX = 30;      // emails a trip can receive a day
// "Saved to <trip>" replies to whoever sent a booking (code review, JY 7 Dec 2026): anyone can email a booking address,
// and every reply counts toward the app's daily email allowance, so they are capped: per sender address and for all
// trips together. Past either, the booking is still saved, just without the reply.
var BOOKING_REPLIES_PER_SENDER = 3;  // a day
var BOOKING_REPLIES_PER_DAY = 20;    // a day, all trips together
var BOOKING_FILES_MAX = 4;       // attachments kept from one email
var BOOKING_TEXT_MAX = 20000;    // characters of email text kept (the PDF and the search text)
var BOOKING_KEEP = [30, 90, 365];
var BOOKING_FOLDER = 'Bookings';
var BOOKING_DOMAIN = 'justfollow.app';

function bookingSetting_(trip, name) {
  var r = tripSettingRow_(trip.key, name);
  return r || null;
}

function setBookingSetting_(trip, name, value) {
  var row = bookingSetting_(trip, name);
  var vals = { 'Value': value, 'Updated': nowText_(), 'Updated by': ACCESS && ACCESS.email || '' };
  if (row) membersUpdate_('Trip settings', row._row, vals);
  else membersAppend_('Trip settings', Object.assign({ 'Trip': trip.key, 'Setting': name }, vals));
}

/** The trip's settings: {who: 'everyone'|'sender', keep: days}. */
function bookingPrefs_(trip) {
  var w = bookingSetting_(trip, 'Bookings who'), k = bookingSetting_(trip, 'Bookings keep');
  var keep = Number(k && k.Value);
  return { who: w && String(w.Value).toLowerCase() === 'sender' ? 'sender' : 'everyone', keep: BOOKING_KEEP.indexOf(keep) > -1 ? keep : 90 };
}

/** A new random address for the trip: name, dash, 8 letters and digits (no 0/o, 1/l). Unique across trips. */
var BOOKING_LOCAL_RANDOM = 8;
function newBookingLocal_(trip, taken) {
  var base = String(trip.name || trip.key).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 16).replace(/-+$/, '') || 'trip';
  // 8 random characters (about a trillion choices; 4 before 7 Dec 2026, about a million), from Utilities.getUuid rather
  // than Math.random, so a trip's address can't be guessed. Addresses made before keep working until swapped in Manage.
  var abc = 'abcdefghijkmnpqrstuvwxyz23456789', local;
  do {
    var s = '', hex = Utilities.getUuid().replace(/-/g, '');
    for (var i = 0; i < BOOKING_LOCAL_RANDOM; i++) s += abc.charAt(parseInt(hex.substr(i * 2, 2), 16) % abc.length);
    local = (isTest_() ? 'test-' : '') + base + '-' + s;
  } while (taken[local]);
  return local;
}

function bookingLocals_() {
  var taken = {};
  membersRows_('Trip settings').forEach(function (r) {
    if (String(r.Setting).toLowerCase() === 'booking address' && r.Value) taken[String(r.Value).toLowerCase()] = r.Trip;
  });
  return taken;
}

/** The trip's forwarding address (local part), made on first use. Call with the script lock held when creating. */
function bookingLocal_(trip, create) {
  var row = bookingSetting_(trip, 'Booking address');
  if (row && row.Value) return String(row.Value).toLowerCase();
  if (!create) return '';
  var local = newBookingLocal_(trip, bookingLocals_());
  setBookingSetting_(trip, 'Booking address', local);
  return local;
}

/** The trip's "Bookings" folder, inside the folder that holds its itinerary doc (or expense sheet). */
function bookingFolder_(trip) {
  var beside = trip.doc || trip.sheet;
  if (!beside) throw new Error('setup');
  var parents = DriveApp.getFileById(beside).getParents();
  if (!parents.hasNext()) throw new Error('setup');
  var folder = parents.next(), found = folder.getFoldersByName(BOOKING_FOLDER);
  return found.hasNext() ? found.next() : folder.createFolder(BOOKING_FOLDER);
}

function bookingEsc_(s) {
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** The email itself as a PDF: subject, sender, date and the text, so Apply now and Show booking can read it. */
function bookingPdf_(subject, from, when, text, name) {
  var html = '<html><head><meta charset="utf-8"><style>body{font:12px/1.45 Arial,sans-serif;color:#222;margin:28px}' +
    'h1{font-size:16px;margin:0 0 6px}.m{color:#666;margin:0 0 16px}pre{white-space:pre-wrap;word-wrap:break-word;font:12px/1.45 Arial,sans-serif}</style></head><body>' +
    '<h1>' + bookingEsc_(subject || 'Booking') + '</h1><p class="m">From ' + bookingEsc_(from) + ' · ' + bookingEsc_(when) + '</p>' +
    '<pre>' + bookingEsc_(text) + '</pre></body></html>';
  return Utilities.newBlob(html, 'text/html', name + '.html').getAs('application/pdf').setName(name + '.pdf');
}

/** Constant-time-ish string compare, so the secret can't be guessed a character at a time. */
function sameSecret_(a, b) {
  a = String(a || ''); b = String(b || '');
  if (!a || !b || a.length !== b.length) return false;
  var d = 0;
  for (var i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

/**
 * The trip member an address belongs to: their sign-in email, or another address they said was theirs ("This was me",
 * the Members sheet's Other emails tab). Gmail dots and +tags don't matter (canonEmail_). Viewers and removed people: null.
 */
function bookingMember_(tripKey, addr) {
  var c = canonEmail_(addr);
  if (!c) return null;
  var rows = tripRows_(tripKey).filter(function (m) { return String(m.Status) !== 'Removed' && m.Role !== 'Viewer'; });
  var m = rows.filter(function (x) { return canonEmail_(x.Email) === c; })[0];
  if (m) return m;
  var owners = membersRows_('Other emails').filter(function (o) { return String(o.Status) !== 'Removed' && canonEmail_(o.Also) === c; })
    .map(function (o) { return canonEmail_(o.Email); });
  return rows.filter(function (x) { return owners.indexOf(canonEmail_(x.Email)) > -1; })[0] || null;
}

/**
 * API, for the Email Worker only: a booking email sent to a trip's address. files: up to 4 {name, mime, data (base64)}.
 * Returns {trip, row}. Errors: badcall (wrong or missing secret), nothing (no trip uses that address),
 * toomany (the trip's 30 a day), badfile.
 */
function receiveBooking(secret, to, from, subject, text, files) {
  var want = PropertiesService.getScriptProperties().getProperty('BOOKING_SECRET');
  if (!sameSecret_(secret, want)) { Utilities.sleep(500); throw new Error('badcall'); }
  var local = String(to || '').toLowerCase().trim().replace(/@.*$/, '');
  if (!/^[a-z0-9-]{3,40}$/.test(local)) throw new Error('nothing');
  var key = bookingLocals_()[local];
  var trip = key ? findTrip_(key) : null;
  if (!trip) throw new Error('nothing');
  ACCESS = null;
  var fromAddr = normEmail_(String(from || '').replace(/^.*<([^>]+)>.*$/, '$1')) || '';
  subject = String(subject || '').replace(/\s+/g, ' ').trim().slice(0, 200) || 'Booking';
  text = String(text || '').replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, BOOKING_TEXT_MAX);
  var list = (Array.isArray(files) ? files : []).slice(0, BOOKING_FILES_MAX).map(function (f) {
    f = f || {};
    var mime = String(f.mime || '').toLowerCase().trim(), data = String(f.data || '').replace(/\s+/g, '');
    if (!UPLOAD_TYPES[mime] || !data || data.length > UPLOAD_DATA_MAX || /[^A-Za-z0-9+/=_-]/.test(data)) return null;
    var bytes = Utilities.base64Decode(data.replace(/-/g, '+').replace(/_/g, '/'));
    if (!bytes.length || bytes.length > UPLOAD_MAX_BYTES) return null;
    var name = String(f.name || '').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'attachment.' + UPLOAD_TYPES[mime];
    return { name: name, mime: mime, bytes: bytes };
  }).filter(Boolean);
  if (!text && !list.length) throw new Error('badfile');

  var cache = CacheService.getScriptCache(), rk = 'booking-day-' + trip.key + '-' + Utilities.formatDate(new Date(), trip.tz, 'yyyyMMdd');
  var n = Number(cache.get(rk) || 0);
  if (n >= BOOKING_DAILY_MAX) throw new Error('toomany');
  cache.put(rk, String(n + 1), 86400);

  // the sender, if they are on the trip (by their sign-in email, or another address they said was theirs with
  // "This was me"): their label goes in the inbox's From, and the booking is "theirs"
  var member = fromAddr ? bookingMember_(trip.key, fromAddr) : null;
  var label = member && member.Name ? String(member.Name).slice(0, 40) : 'Booking email';
  var prefs = bookingPrefs_(trip);
  var id = inboxId_(trip, true);
  // the slow part (the email as a PDF, the files saved to Drive) runs outside the script lock, which every write in the
  // app shares (speed under load, 7 Dec 2026); only finding or making the Bookings folder, and the rows, are under it
  var row = '', ref = '', lock, folder = null, r2 = !!inboxD1Trip_(id);
  // files: in R2 once inboxes are in D1 (task 63), else in the trip folder's "Bookings"
  if (!r2) { lock = scriptLock_(20000); try { folder = bookingFolder_(trip); } finally { lock.releaseLock(); } }
  var stamp = Utilities.formatDate(new Date(), trip.tz, 'yyyy-MM-dd HHmm'), when = Utilities.formatDate(new Date(), trip.tz, 'd MMM yyyy, HH:mm');
  var saved = [];
  var pdf = bookingPdf_(subject, label === 'Booking email' ? 'a forwarded email' : label, when, text || '(No text. See the attachments.)',
    stamp + ' ' + subject.replace(/[\\/:*?"<>|]+/g, ' ').slice(0, 80));
  var keep = function (blob, name, mime) {
    return r2 ? fileToR2_(trip, 'booking', name, mime, Utilities.base64Encode(blob.getBytes())) : folder.createFile(blob).getId();
  };
  saved.push({ id: keep(pdf, subject + '.pdf', 'application/pdf'), name: subject + '.pdf', mime: 'application/pdf', kind: 'email' });
  list.forEach(function (f) {
    saved.push({ id: keep(Utilities.newBlob(f.bytes, f.mime, stamp + ' ' + f.name), f.name, f.mime), name: f.name, mime: f.mime, kind: 'attachment' });
  });
  lock = scriptLock_(20000);
  try {
    var links = saved.map(function (s) { return r2Id_(s.id) ? s.id : 'https://drive.google.com/file/d/' + s.id + '/view'; }).join('\n');
    var now = Utilities.formatDate(new Date(), trip.tz, 'yyyy-MM-dd HH:mm');
    var msg = ('Add this booking to the plan: "' + subject + '" (forwarded email' + (list.length ? ', ' + list.length + ' attachment' + (list.length === 1 ? '' : 's') : '') +
      '; the details are in the files).').slice(0, MSG_MAX);
    row = inboxAppend_(id, { time: now, from: label, text: msg, status: 'Waiting', file: links });
    ref = newRef_('BK');
    membersAppend_('Bookings', { 'Time': isoNow_(), 'Ref': ref, 'Trip': trip.key, 'From': label,
      'Email': member && label !== 'Booking email' ? normEmail_(member.Email) || fromAddr : fromAddr, 'Subject': subject,
      'Files': JSON.stringify(saved), 'Text': (subject + '\n' + text + '\n' + list.map(function (f) { return f.name; }).join('\n')).slice(0, 5000),
      'Row': row, 'Visibility': prefs.who === 'sender' ? 'Only me' : 'Everyone', 'Status': 'Saved', 'Removed': '' });
  } finally { lock.releaseLock(); }

  if (fromAddr) {
    try {
      rateLimit_('booking-reply-' + emailHash_(canonEmail_(fromAddr)), BOOKING_REPLIES_PER_SENDER, 86400, 'toomany');
      rateLimit_('booking-reply-all', BOOKING_REPLIES_PER_DAY, 86400, 'toomany');
      sendEmail_({ to: fromAddr, kind: 'booking-saved', trip: trip.key, subject: 'Saved to ' + trip.name + ': ' + subject.slice(0, 80),
        text: 'We saved "' + subject + '" to ' + trip.name + '.\n\nOpen the app and tap Apply now to add it to the plan. ' +
          (label === 'Booking email'
            ? 'We don\'t know this email address yet, so it isn\'t under your name. In the app, open Bookings, find it under Saved emails and tap This was me: ' +
              'it then shows in your My requests, and bookings you send from this address later are yours straight away.'
            : 'Until then it waits in My requests.') + ' You can open the original any time from Bookings.',
        button: { label: 'Open ' + trip.name, url: appUrl_() } });
    } catch (err) { console.error('Booking reply to sender failed: ' + err.message); }
  }
  return JSON.stringify({ trip: trip.key, row: row, ref: ref });
}

/** Whether this person may see a booking row. Viewers (not travelling) see none; a trip-PIN phone sees Everyone ones. */
function canSeeBooking_(b) {
  if (String(b.Status) !== 'Saved') return false;
  if (ACCESS && ACCESS.kind === 'demo') return false;
  if (ACCESS && ACCESS.kind === 'session') {
    if (ACCESS.role === 'Organiser') return true;
    if (ACCESS.role === 'Viewer') return false;
    if (normEmail_(b.Email) && normEmail_(b.Email) === normEmail_(ACCESS.email)) return true;
  }
  return String(b.Visibility) !== 'Only me';
}

function bookingMine_(b) {
  return !!(ACCESS && ACCESS.kind === 'session' && (ACCESS.role === 'Organiser' || (normEmail_(b.Email) && normEmail_(b.Email) === normEmail_(ACCESS.email))));
}

/**
 * API: the trip's forwarding address and the saved bookings this person may see. codes: the booking codes the page
 * shows (hotels, flights, car); each booking says which of them its email mentions, for Show booking on the cards.
 */
function listBookings(key, cred, codes) {
  var trip = checkAccess_(key, cred);
  if (ACCESS && ACCESS.kind === 'session' && ACCESS.role === 'Viewer') throw new Error('viewonly');
  var demo = ACCESS && ACCESS.kind === 'demo';
  var local = '';
  if (!demo) {
    local = bookingLocal_(trip, false);
    if (!local) {
      var lock = scriptLock_(20000);
      try { local = bookingLocal_(trip, true); } finally { lock.releaseLock(); }
    }
  }
  var canClaim = !!(ACCESS && ACCESS.kind === 'session' && ACCESS.role !== 'Viewer' && ACCESS.role !== 'View only');
  var want = (Array.isArray(codes) ? codes : String(codes || '').split(',')).map(function (c) { return String(c || '').trim(); })
    .filter(function (c) { return c.length >= 4 && c.length <= 40; }).slice(0, 80);
  var files = membersRows_('Bookings').filter(function (b) { return b.Trip === trip.key && canSeeBooking_(b); }).map(function (b) {
    var txt = String(b.Text || '').toUpperCase().replace(/\s+/g, ' '), fl = [];
    try { fl = JSON.parse(b.Files || '[]'); } catch (err) { fl = []; }
    return { ref: b.Ref, time: String(b.Time).slice(0, 10), from: b.From, subject: b.Subject, only: String(b.Visibility) === 'Only me', mine: bookingMine_(b),
      claim: canClaim && String(b.From) === 'Booking email' && !!normEmail_(b.Email),
      files: fl.map(function (f, i) { return { n: i, name: f.name, mime: f.mime }; }),
      codes: want.filter(function (c) { return txt.indexOf(c.toUpperCase()) > -1; }) };
  }).reverse();
  var p = bookingPrefs_(trip);
  return JSON.stringify({ address: local ? local + '@' + BOOKING_DOMAIN : '', files: files, who: p.who, keep: p.keep,
    organiser: !!(ACCESS && ACCESS.kind === 'session' && ACCESS.role === 'Organiser'), canSend: !demo && !(ACCESS && ACCESS.role === 'View only') });
}

function bookingRow_(trip, ref) {
  ref = String(ref || '').trim();
  var b = membersRows_('Bookings').filter(function (x) { return x.Trip === trip.key && x.Ref === ref; })[0];
  if (!b || !canSeeBooking_(b)) throw new Error('nothing');
  return b;
}

/** API: one saved file of a booking, through the backend: {name, mime, data (base64)}. */
function getBooking(key, cred, ref, n) {
  var trip = checkAccess_(key, cred);
  var b = bookingRow_(trip, ref), fl = [];
  try { fl = JSON.parse(b.Files || '[]'); } catch (err) { fl = []; }
  var f = fl[Math.floor(Number(n) || 0)];
  if (!f || !f.id) throw new Error('nothing');
  if (r2Id_(f.id)) {
    // in R2 (task 63): through the bridge, the bytes as base64 as before
    var got = bridge_('fileGet', { trip: trip.key, id: r2Id_(f.id) });
    return JSON.stringify({ name: f.name, mime: f.mime, data: got.data });
  }
  var blob = DriveApp.getFileById(f.id).getBlob();
  return JSON.stringify({ name: f.name, mime: f.mime, data: Utilities.base64Encode(blob.getBytes()) });
}

/**
 * API, signed in: "This was me" on a saved booking the app couldn't put a name to (its sender's address isn't on the
 * trip, so From is "Booking email"). Remembers that address as this person's (Other emails tab), and gives every saved
 * booking of this trip from it, and its inbox request, this person's name: it then shows in their My requests, and
 * later bookings from that address are theirs straight away. Only From (column B) of those inbox rows is written, and
 * only while it still says "Booking email". Returns listBookings.
 */
function claimBooking(key, cred, ref) {
  var trip = checkAccess_(key, cred);
  if (!ACCESS || ACCESS.kind !== 'session') throw new Error('signin');
  var name = writeAs_('');
  var b = bookingRow_(trip, ref), also = normEmail_(b.Email), me = normEmail_(ACCESS.email);
  if (String(b.From) !== 'Booking email' || !also || !me) throw new Error('nothing');
  var label = String(name || me.split('@')[0]).slice(0, 40);
  var lock = scriptLock_(20000);
  try {
    var known = membersRows_('Other emails').some(function (o) {
      return String(o.Status) !== 'Removed' && canonEmail_(o.Email) === canonEmail_(me) && canonEmail_(o.Also) === canonEmail_(also);
    });
    if (!known && canonEmail_(also) !== canonEmail_(me)) membersAppend_('Other emails', { 'Email': me, 'Also': also, 'Added': nowText_(), 'Trip': trip.key, 'Status': 'Active' });
    var id = inboxId_(trip, false);
    membersRows_('Bookings').filter(function (x) {
      return x.Trip === trip.key && String(x.From) === 'Booking email' && canonEmail_(x.Email) === canonEmail_(also);
    }).forEach(function (x) {
      membersUpdate_('Bookings', x._row, { 'From': label, 'Email': me });
      var row = Number(x.Row);
      if (!id || !(row > 1)) return;
      var cur = inboxRows_(id).filter(function (m) { return m.row === row; })[0];
      if (cur && String(cur.from || '') === 'Booking email') inboxSet_(id, row, { from: label });
    });
  } finally { lock.releaseLock(); }
  return listBookings(key, cred, []);
}

/** API: the sender or the organiser shows a booking to everyone on the trip, or to only the sender and the organiser. */
function setBookingVisibility(key, cred, ref, only) {
  var trip = checkAccess_(key, cred);
  writeAs_('');
  var b = bookingRow_(trip, ref);
  if (!bookingMine_(b)) throw new Error('notorganiser');
  membersUpdate_('Bookings', b._row, { 'Visibility': only === true || only === 'true' ? 'Only me' : 'Everyone' });
  return listBookings(key, cred, []);
}

/** API, organiser: who sees new bookings, how long files are kept after the trip, and a new forwarding address. */
function setBookingSettings(key, cred, who, keep, newAddress) {
  var trip = organiserAccess_(key, cred);
  writeAs_('');
  if (who === 'everyone' || who === 'sender') setBookingSetting_(trip, 'Bookings who', who);
  keep = Number(keep);
  if (keep) {
    if (BOOKING_KEEP.indexOf(keep) < 0) throw new Error('badvalue');  // not badcall: the page waits and retries on badcall (deploy order)
    setBookingSetting_(trip, 'Bookings keep', String(keep));
  }
  if (newAddress === true || newAddress === 'true') {
    var lock = scriptLock_(20000);
    try { setBookingSetting_(trip, 'Booking address', newBookingLocal_(trip, bookingLocals_())); } finally { lock.releaseLock(); }
  }
  return listBookings(key, cred, []);
}

/**
 * Daily time-driven trigger (JY adds it once in each Apps Script project: Triggers > Add Trigger > cleanBookings >
 * Time-driven > Day timer). Three daily clean-ups, each kept apart so one failing doesn't stop the others:
 * booking files (below), photos and files sent to the inbox (cleanUploads_) and old sign-ins (pruneSessions_).
 * Returns {warned, removed, textCleared, uploadsWarned, uploadsRemoved, sessions}.
 */
function cleanBookings() {
  var out = { warned: 0, removed: 0, textCleared: 0, uploadsWarned: 0, uploadsRemoved: 0, sessions: 0 };
  try { cleanBookingFiles_(out); } catch (err) { console.error('cleanBookings: ' + err.message); }
  try { cleanUploads_(out); } catch (err) { console.error('cleanUploads: ' + err.message); }
  try { out.sessions = pruneSessions_(); } catch (err) { console.error('pruneSessions: ' + err.message); }
  return out;
}

/** The trip's organisers' emails (the Trips sheet's Organiser email if it has none in the Members sheet). */
function organiserEmails_(trip) {
  var to = tripRows_(trip.key).filter(function (m) { return m.Role === 'Organiser' && String(m.Status) !== 'Removed'; })
    .map(function (m) { return normEmail_(m.Email); }).filter(function (e, i, all) { return e && all.indexOf(e) === i; });
  if (!to.length && trip.organiser) to = [trip.organiser];
  return to;
}

/**
 * Booking files: a week before a trip's files are due to go, emails its organiser; on the day, moves them
 * to Drive's bin (recoverable for 30 days), blanks the email text kept on the Bookings row and marks the rows
 * Removed. The subject stays as a short note of the booking (policy promises, JY 7 Dec 2026).
 */
function cleanBookingFiles_(out) {
  var today = new Date();
  var all = membersRows_('Bookings');
  // Rows removed before 7 Dec 2026 still hold their email text: blank it (only the Text cell changes).
  all.forEach(function (b) {
    if (String(b.Status) === 'Removed' && String(b.Text || '') !== '') { membersUpdate_('Bookings', b._row, { 'Text': '' }); out.textCleared++; }
  });
  var rows = all.filter(function (b) { return String(b.Status) === 'Saved'; });
  if (!rows.length) return out;
  var byTrip = {};
  rows.forEach(function (b) { (byTrip[b.Trip] = byTrip[b.Trip] || []).push(b); });
  Object.keys(byTrip).forEach(function (key) {
    var trip = findTrip_(key);
    if (!trip) return;
    var keep = bookingPrefs_(trip).keep;
    var goes = new Date(trip.end + 'T12:00:00Z'); goes.setUTCDate(goes.getUTCDate() + keep);
    var goesText = Utilities.formatDate(goes, 'UTC', 'd MMM yyyy'), goesIso = Utilities.formatDate(goes, 'UTC', 'yyyy-MM-dd');
    var left = Math.round((goes.getTime() - today.getTime()) / 864e5);
    if (left <= 0) {
      byTrip[key].forEach(function (b) {
        var fl = [];
        try { fl = JSON.parse(b.Files || '[]'); } catch (err) { fl = []; }
        fl.forEach(function (f) {
          try {
            if (r2Id_(f.id)) bridge_('fileRemove', { trip: key, ids: [r2Id_(f.id)] });  // R2 (task 63): deleted for good
            else DriveApp.getFileById(f.id).setTrashed(true);
          } catch (err) { console.error('cleanBookings: ' + err.message); }
        });
        membersUpdate_('Bookings', b._row, { 'Status': 'Removed', 'Removed': nowText_(), 'Text': '' });
        out.removed++;
      });
      return;
    }
    var warned = bookingSetting_(trip, 'Bookings warned');
    if (left <= 7 && !(warned && String(warned.Value) === goesIso)) {
      var to = organiserEmails_(trip);
      var sent = false;
      to.forEach(function (addr) {
        try {
          sendEmail_({ to: addr, kind: 'bookings-removal', trip: key, subject: trip.name + ': booking files are removed on ' + goesText,
            text: 'The ' + byTrip[key].length + ' booking file' + (byTrip[key].length === 1 ? '' : 's') + ' saved for ' + trip.name + ' will be removed on ' + goesText +
              ', ' + keep + ' days after the trip. To keep any, open Bookings in the app, tap Show and save a copy. ' +
              'To keep them longer, change "Keep files after the trip" in Manage people, or reply to ask us.',
            button: { label: 'Open ' + trip.name, url: appUrl_() } });
          sent = true;
        } catch (err) { console.error('cleanBookings warning to ' + addr + ': ' + err.message); }
      });
      if (sent) { setBookingSetting_(trip, 'Bookings warned', goesIso); out.warned++; }
    }
  });
  return out;
}

/** The trip's "Inbox uploads" folder if it has one (never makes it). */
function findUploadFolder_(trip) {
  var beside = trip.doc || trip.sheet;
  if (!beside) return null;
  var parents = DriveApp.getFileById(beside).getParents();
  if (!parents.hasNext()) return null;
  var found = parents.next().getFoldersByName(UPLOAD_FOLDER);
  return found.hasNext() ? found.next() : null;
}

/**
 * Photos and files sent to the trip inbox (code review part 3, 7 Dec 2026): kept as long as the trip's booking
 * files ("Keep files after the trip": 30, 90 or 365 days, 90 if never set). Nothing goes without a warning: the
 * organiser is emailed first, and the files go on the date that email gave, at least 7 days later (so trips that
 * are already past their date get a week too). Files move to Drive's bin, recoverable for 30 days. The inbox
 * keeps its rows; only the file links stop working. Trip settings rows: "Uploads warned" (the date given) and
 * "Uploads removed".
 */
function cleanUploads_(out) {
  var now = new Date(), todayIso = Utilities.formatDate(now, 'UTC', 'yyyy-MM-dd');
  getTrips_(true).forEach(function (trip) {
    try {
      if (!trip.end || !(trip.doc || trip.sheet)) return;
      var keep = bookingPrefs_(trip).keep;
      var goes = new Date(trip.end + 'T12:00:00Z'); goes.setUTCDate(goes.getUTCDate() + keep);
      if (!(goes.getTime() - now.getTime() <= 7 * 864e5)) return;  // not within a week of its date yet
      var goesIso = Utilities.formatDate(goes, 'UTC', 'yyyy-MM-dd');
      var w = bookingSetting_(trip, 'Uploads warned'), warned = w ? String(w.Value) : '';
      // Drive's "Inbox uploads" folder (files sent before the move), and the trip's uploads in R2 (task 63)
      var folder = findUploadFolder_(trip);
      var files = [];
      if (folder) { var it = folder.getFiles(); while (it.hasNext()) { var f = it.next(); if (!f.isTrashed()) files.push(f); } }
      if (d1InboxOn_()) {
        (bridge_('fileList', { trip: trip.key }).files || []).forEach(function (x) {
          if (x.kind === 'upload' && !x.removed) files.push({ r2: x.id, setTrashed: function () { bridge_('fileRemove', { trip: trip.key, ids: [x.id] }); } });
        });
      }
      if (!files.length) return;
      if (warned && warned >= goesIso) {
        if (warned > todayIso) return;  // warned; the date given hasn't come yet
        files.forEach(function (f) { try { f.setTrashed(true); } catch (err) { console.error('cleanUploads: ' + err.message); } });
        setBookingSetting_(trip, 'Uploads removed', todayIso);
        out.uploadsRemoved += files.length;
        return;
      }
      // not warned for this date yet: tell the organiser, and give them at least a week
      var due = new Date(Math.max(goes.getTime(), now.getTime() + 7 * 864e5));
      var dueIso = Utilities.formatDate(due, 'UTC', 'yyyy-MM-dd'), dueText = Utilities.formatDate(due, 'UTC', 'd MMM yyyy');
      var sent = false;
      organiserEmails_(trip).forEach(function (addr) {
        try {
          sendEmail_({ to: addr, kind: 'uploads-removal', trip: trip.key, subject: trip.name + ': photos and files sent to the trip are removed on ' + dueText,
            text: 'The ' + files.length + ' photo' + (files.length === 1 ? ' or file' : 's and files') + ' sent to ' + trip.name + "'s inbox (receipts, screenshots and the like) will be removed on " + dueText +
              '. What the app read from them stays in the trip. To keep a copy, open the trip folder in Google Drive and save the "' + UPLOAD_FOLDER + '" folder before then. ' +
              'To keep them longer, change "Keep files after the trip" in Manage people, or reply to ask us.',
            button: { label: 'Open ' + trip.name, url: appUrl_() } });
          sent = true;
        } catch (err) { console.error('cleanUploads warning to ' + addr + ': ' + err.message); }
      });
      if (sent) { setBookingSetting_(trip, 'Uploads warned', dueIso); out.uploadsWarned++; }
    } catch (err) { console.error('cleanUploads ' + trip.key + ': ' + err.message); }
  });
  return out;
}
