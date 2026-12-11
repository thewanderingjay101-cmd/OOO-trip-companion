/**
 * Ops portal staff check (task 67, shell, 10 Dec 2026). The portal (portal/, served at /beta/ops/) calls staffMe
 * once it has the app's sign-in, and shows nothing until this answers. The repo is public, so the page hiding things
 * is never the guard: every admin call checks the role here, on the server, the same way getSpend does.
 *
 * Until the Staff table arrives with the D1 backend (task 60 onward), staff are the emails in ADMIN_EMAILS
 * (or ADMIN_EMAIL when that is unset), the same list as the spend page, and all of them are Owner. The shell shows
 * sample data only, so this call reads nothing but the session and the name on the Members tab.
 */
var STAFF_ROLES = ['Owner', 'Support', 'Trip designer', 'Ops and finance'];

/** The staff role for an email, or '' when the email isn't staff. */
function staffRole_(email) {
  email = normEmail_(email);
  if (!email) return '';
  return adminEmails_().indexOf(email) >= 0 ? 'Owner' : '';
}

/** API: who is signed in to the Ops portal. Throws 'signin' (no valid session) or 'notstaff'. */
function staffMe(token) {
  var s = checkSession_(token);
  if (!s) throw new Error('signin');
  var role = staffRole_(s.email);
  if (!role) throw new Error('notstaff');
  var name = '';
  membersRows_('Members').some(function (m) { if (normEmail_(m.Email) === s.email && m.Name) { name = String(m.Name); return true; } return false; });
  return JSON.stringify({ email: s.email, name: name, role: role, env: isTest_() ? 'test' : 'live' });
}

/*
 * Read-only Ops portal calls (task 67, 10 Dec 2026, JY: "there's quite a lot of real data already"). Today, Case,
 * Person and search read the Members sheet tabs that already exist (Support, Feedback, Runs, Error log, Email log,
 * Credit log, Members, People, Sessions, Profiles) and the LOCK_ script properties. They never write: assigning,
 * closing, replies, fixes and the Audit trail come with the Staff, Cases and Audit tables on D1. Each one checks the
 * staff role first. The Email log's Body column (which holds sign-in codes in the test outbox) is never sent.
 * When these tabs move to D1 (tasks 61 and 62), the same calls move into the Worker and the portal doesn't change.
 */
var OPS_DAYS = 7;          // how far back Today looks (there is no case status to close items with yet)
var OPS_PERSON_DAYS = 30;  // how far back a person's email and error rows go

function staffCheck_(token) {
  var s = checkSession_(token);
  if (!s) throw new Error('signin');
  var role = staffRole_(s.email);
  if (!role) throw new Error('notstaff');
  return { email: s.email, role: role };
}

function opsMs_(v) {
  if (v instanceof Date) return v.getTime();
  var t = new Date(String(v || '').replace(' ', 'T')).getTime();
  return isFinite(t) ? t : 0;
}
function opsCut_(v, n) { return String(v == null ? '' : v).slice(0, n); }
function opsTripNames_() {
  var out = {};
  getTrips_().forEach(function (t) { out[t.key] = { name: t.name, start: String(t.start || ''), end: String(t.end || ''), tz: String(t.tz || ''), place: String(t.place || '') }; });
  return out;
}
/** Active LOCK_ script properties: [{key, trip, until}]. */
function opsLocks_() {
  var props = PropertiesService.getScriptProperties().getProperties(), now = Date.now(), out = [];
  Object.keys(props).forEach(function (k) {
    var m = /^LOCK_(.+)$/.exec(k);
    if (!m) return;
    var until = Number(props[k]) || 0;
    if (until > now) out.push({ key: m[1], trip: (/^pin-fails-(.+)$/.exec(m[1]) || [])[1] || '', until: until });
  });
  return out;
}
function opsRunKind_(tab) { return tab === 'Questions' ? 'question' : 'apply'; }
function opsDay_(ms, tz) { return Utilities.formatDate(new Date(ms), tz || Session.getScriptTimeZone(), 'yyyy-MM-dd'); }

/** API: the Today queue, tiles and trips on the road. */
function opsToday(token) {
  var me = staffCheck_(token), now = Date.now(), since = now - OPS_DAYS * 864e5, trips = opsTripNames_();
  var alertRun = alertLimits_().run;
  var items = [];
  membersRows_('Support').forEach(function (r) {
    var t = opsMs_(r.Time);
    if (t < since) return;
    var kind = String(r.Kind || '');
    items.push({ ref: String(r.Ref || ''), source: 'Help', kind: kind, what: opsCut_(r.Message, 160), trip: String(r.Trip || ''),
      who: opsCut_(r.Name, 40), email: normEmail_(r.Email), time: t, due: t + (kind === 'access' ? 3600e3 : 864e5), status: opsCut_(r.Status, 40) });
  });
  membersRows_('Feedback').forEach(function (r) {
    var t = opsMs_(r.Time);
    if (t < since) return;
    items.push({ ref: String(r.Ref || ''), source: 'Flag', kind: String(r.Kind || ''), what: opsCut_(r.Request || r.Note, 160), trip: String(r.Trip || ''),
      who: opsCut_(r.Name, 40), email: normEmail_(r.Email), time: t, due: t + 4 * 3600e3, status: opsCut_(r.Status, 40), run: String(r.Run || '') });
  });
  var failed24 = 0;
  ['Runs', 'Questions'].forEach(function (tab) {
    membersRows_(tab).forEach(function (r) {
      var t = opsMs_(r.Time);
      if (t < since) return;
      if (/fail/i.test(String(r.Status || '')) && t > now - 864e5) failed24++;
      var cost = Number(r['Cost (US$)']);
      if (r['Cost (US$)'] !== '' && isFinite(cost) && cost > alertRun) {
        items.push({ ref: String(r.Run || r.Ask || ''), source: 'Cost alert', kind: opsRunKind_(tab), what: (tab === 'Runs' ? 'Apply now' : 'Question') + ' cost US$' + cost.toFixed(2),
          note: 'Over the US$' + alertRun.toFixed(2) + ' alert · ' + (String(r.Rows || r.Row || '').split(',').filter(String).length) + ' requests · ' + opsCut_(r.Model, 30),
          trip: String(r.Trip || ''), who: opsCut_(r.Name, 40), email: normEmail_(r.Email), time: t, due: t + 864e5, status: '' });
      }
    });
  });
  opsLocks_().forEach(function (l) {
    items.push({ ref: 'LOCK_' + l.key, source: 'Lockout', kind: l.trip ? 'trip' : 'any', what: 'PIN entry paused', trip: l.trip, who: '', email: '',
      time: now, due: l.until, until: l.until, status: '' });
  });
  items.sort(function (a, b) { return a.due - b.due; });
  // trips on the road: today (in the trip's time zone) is between its start and end
  var onRoad = [], open = {};
  items.forEach(function (i) { if (i.trip) open[i.trip] = (open[i.trip] || 0) + 1; });
  var people = {};
  membersRows_('Members').forEach(function (m) { if (String(m.Status || 'Active') === 'Active') people[m.Trip] = (people[m.Trip] || 0) + 1; });
  Object.keys(trips).forEach(function (k) {
    var t = trips[k], day = opsDay_(now, t.tz);
    if (t.start && t.end && t.start <= day && day <= t.end) {
      var d = Math.round((new Date(day).getTime() - new Date(t.start).getTime()) / 864e5) + 1;
      var n = Math.round((new Date(t.end).getTime() - new Date(t.start).getTime()) / 864e5) + 1;
      onRoad.push({ key: k, name: t.name, place: t.place, day: d, days: n, people: people[k] || 0, open: open[k] || 0 });
    }
  });
  var cfg = emailConfig_();
  return JSON.stringify({ me: me, now: now, days: OPS_DAYS, items: items.slice(0, 200), trips: trips, onRoad: onRoad, env: isTest_() ? 'test' : 'live',
    tiles: { failed24: failed24, emailsToday: emailCount_(0), emailCap: cfg.cap, emailReserve: cfg.cap - emailLimit_(cfg.cap, 'help') } });
}

/** API: one case by its reference (a Support or Feedback Ref, or a Run), with the records that match it. */
function opsCase(token, ref) {
  var me = staffCheck_(token);
  ref = String(ref || '').trim();
  if (!ref || ref.length > 60) throw new Error('nothing');
  var trips = opsTripNames_(), c = null;
  membersRows_('Support').some(function (r) {
    if (String(r.Ref) !== ref) return false;
    c = { ref: ref, source: 'Help', kind: String(r.Kind || ''), message: opsCut_(r.Message, 2000), details: opsCut_(r.Details, 2000), trip: String(r.Trip || ''),
      name: opsCut_(r.Name, 60), email: normEmail_(r.Email), time: opsMs_(r.Time), sentTo: String(r['Sent to'] || ''), status: opsCut_(r.Status, 60) };
    return true;
  });
  if (!c) membersRows_('Feedback').some(function (r) {
    if (String(r.Ref) !== ref) return false;
    c = { ref: ref, source: 'Flag', kind: String(r.Kind || ''), message: opsCut_(r.Request, 2000), details: opsCut_(r.Reply, 2000) + (r.Note ? '\n' + opsCut_(r.Note, 500) : ''),
      trip: String(r.Trip || ''), name: opsCut_(r.Name, 60), email: normEmail_(r.Email), time: opsMs_(r.Time), status: opsCut_(r.Status, 60), run: String(r.Run || '') };
    return true;
  });
  if (!c) throw new Error('nothing');
  var t0 = c.time - 24 * 3600e3, t1 = c.time + 2 * 3600e3, inWin = function (t) { return t >= t0 && t <= t1; };
  var records = [];
  membersRows_('Email log').forEach(function (r) {
    var t = opsMs_(r.Time), to = normEmail_(r.To);
    if (!inWin(t) || !(to === c.email || (c.trip && String(r.Trip) === c.trip && /code|invite/.test(String(r.Kind))))) return;
    records.push({ time: t, where: 'Email log', what: opsCut_(r.Kind, 30) + ' to ' + to, status: opsCut_(r.Status, 160), email: to });  // never the Body
  });
  membersRows_('Error log').forEach(function (r) {
    var t = opsMs_(r.Time);
    if (!inWin(t) || !(normEmail_(r.Person) === c.email || (c.trip && String(r.Trip) === c.trip))) return;
    records.push({ time: t, where: 'Error log', what: [r.Ref, r.Function, opsCut_(r.Message, 160)].filter(String).join(' · '), status: '', ref: String(r.Ref || '') });
  });
  var invites = [];
  if (c.trip) membersRows_('Members').forEach(function (m) {
    if (String(m.Trip) !== c.trip) return;
    var e = normEmail_(m.Email);
    invites.push({ email: e, role: String(m.Role || ''), name: opsCut_(m.Name, 40), status: String(m.Status || ''), added: opsMs_(m.Added), by: normEmail_(m['Added by']) });
  });
  invites.filter(function (i) { return i.email === c.email || (c.email && i.email.split('@')[1] === c.email.split('@')[1]); }).forEach(function (i) {
    records.push({ time: i.added, where: 'Members', what: 'On the trip as ' + i.email + ' (' + (i.role || 'member') + ')' + (i.by ? ' by ' + i.by : ''), status: i.status, email: i.email });
  });
  records.push({ time: c.time, where: c.source === 'Help' ? 'Support' : 'Feedback', what: c.source === 'Help' ? 'This request' + (c.sentTo ? ', emailed to ' + c.sentTo : '') : 'This flag', status: c.status });
  records.sort(function (a, b) { return a.time - b.time; });
  var codes = membersRows_('Email log').filter(function (r) { return normEmail_(r.To) === c.email && String(r.Kind) === 'code'; }).map(function (r) { return opsMs_(r.Time); });
  return JSON.stringify({ me: me, now: Date.now(), case: c, trip: trips[c.trip] || null, records: records.slice(-60), invites: invites.map(function (i) { return i.email; }), codeTimes: codes.slice(-20) });
}

/** API: one person across every trip. */
function opsPerson(token, email) {
  var me = staffCheck_(token);
  email = normEmail_(email);
  if (!email || email.indexOf('@') < 0) throw new Error('bademail');
  var now = Date.now(), since = now - OPS_PERSON_DAYS * 864e5, trips = opsTripNames_();
  var p = membersRows_('People').filter(function (r) { return normEmail_(r.Email) === email; })[0] || null;
  var onTrips = membersRows_('Members').filter(function (r) { return normEmail_(r.Email) === email; }).map(function (r) {
    var t = trips[r.Trip] || {};
    return { trip: String(r.Trip), name: t.name || String(r.Trip), start: t.start || '', end: t.end || '', role: String(r.Role || ''), nameOnTrip: opsCut_(r.Name, 40), status: String(r.Status || ''), added: opsMs_(r.Added) };
  });
  var sess = membersRows_('Sessions').filter(function (r) { return normEmail_(r.Email) === email && opsMs_(r.Expires) > now; })
    .map(function (r) { return { created: opsMs_(r.Created), device: opsCut_(r.Device, 60) }; });
  var cs = creditState_(email);
  var credits = cs.rows.map(function (r) { return { time: opsMs_(r.Time), change: Number(r.Change) || 0, source: String(r.Source || ''), ref: opsCut_(r.Reference, 40), trip: String(r.Trip || ''), note: opsCut_(r.Note, 120), by: opsCut_(r.By, 60) }; });
  var mails = membersRows_('Email log').filter(function (r) { return normEmail_(r.To) === email && opsMs_(r.Time) >= since; })
    .map(function (r) { return { time: opsMs_(r.Time), kind: opsCut_(r.Kind, 30), trip: String(r.Trip || ''), status: opsCut_(r.Status, 160) }; });
  var errors = membersRows_('Error log').filter(function (r) { return normEmail_(r.Person) === email && opsMs_(r.Time) >= since; })
    .map(function (r) { return { time: opsMs_(r.Time), ref: String(r.Ref || ''), fn: opsCut_(r.Function, 40), message: opsCut_(r.Message, 160) }; });
  var help = membersRows_('Support').filter(function (r) { return normEmail_(r.Email) === email; })
    .map(function (r) { return { time: opsMs_(r.Time), ref: String(r.Ref || ''), kind: String(r.Kind || ''), message: opsCut_(r.Message, 160), trip: String(r.Trip || '') }; });
  var runs = membersRows_('Runs').filter(function (r) { return normEmail_(r.Email) === email; }).length;
  var questions = membersRows_('Questions').filter(function (r) { return normEmail_(r.Email) === email; }).length;
  var prof = membersRows_('Profiles').filter(function (r) { return normEmail_(r.Email) === email; })[0];
  return JSON.stringify({ me: me, now: now, email: email,
    person: p ? { name: opsCut_(p.Name, 60), created: opsMs_(p.Created), lastSeen: opsMs_(p['Last seen']), status: String(p.Status || '') } : null,
    trips: onTrips, sessions: sess, credits: { balance: cs.balance, real: cs.real, unlimited: !!cs.unlimited, rows: credits.reverse() },
    emails: mails.reverse(), errors: errors.reverse(), help: help.reverse(), runs: runs, questions: questions, duckType: prof ? opsCut_(prof.Type, 40) : '' });
}

/** API: search people, trips and references. At most 20 matches. */
function opsSearch(token, q) {
  staffCheck_(token);
  q = String(q || '').trim().toLowerCase();
  if (q.length < 2 || q.length > 80) return JSON.stringify({ results: [] });
  var out = [], seen = {}, add = function (x) { var k = x.kind + '|' + x.id; if (!seen[k] && out.length < 20) { seen[k] = 1; out.push(x); } };
  var trips = opsTripNames_();
  Object.keys(trips).forEach(function (k) { if (k.toLowerCase().indexOf(q) > -1 || trips[k].name.toLowerCase().indexOf(q) > -1) add({ kind: 'trip', id: k, label: trips[k].name, sub: trips[k].start + ' to ' + trips[k].end }); });
  membersRows_('People').concat(membersRows_('Members')).forEach(function (r) {
    var e = normEmail_(r.Email), n = String(r.Name || '');
    if (e && (e.indexOf(q) > -1 || n.toLowerCase().indexOf(q) > -1)) add({ kind: 'person', id: e, label: n || e, sub: e });
  });
  ['Support', 'Feedback'].forEach(function (tab) {
    membersRows_(tab).forEach(function (r) { if (String(r.Ref || '').toLowerCase().indexOf(q) > -1) add({ kind: 'case', id: String(r.Ref), label: String(r.Ref), sub: opsCut_(r.Message || r.Request, 80) }); });
  });
  membersRows_('Error log').forEach(function (r) { if (String(r.Ref || '').toLowerCase() === q) add({ kind: 'error', id: String(r.Ref), label: String(r.Ref), sub: opsCut_(r.Function, 40) + ' · ' + opsCut_(r.Message, 80) }); });
  return JSON.stringify({ results: out });
}

/*
 * Ops portal actions (task 67, 11 Dec 2026): the reply and the fix buttons. The portal calls the Worker (opsReply,
 * opsFix in worker/src/ops.ts), which passes them here and then writes the case and Audit rows in D1. Each one checks
 * the staff role itself, so calling it directly does no more than the portal can. They only use the app's own safe
 * paths (sendEmail_, sendInvite_, endAllSessions_, the code limit's cache keys) and never touch a trip's doc or sheet.
 */
var OPS_REPLY_MAX = 2000;

/** The Support or Feedback row for a reference: {email, name, trip}, or throws 'nothing'. */
function opsCaseRow_(ref) {
  ref = String(ref || '').trim();
  var hit = null;
  ['Support', 'Feedback'].some(function (tab) {
    return membersRows_(tab).some(function (r) {
      if (!ref || String(r.Ref) !== ref) return false;
      hit = { email: normEmail_(r.Email), name: String(r.Name || ''), trip: String(r.Trip || '') };
      return true;
    });
  });
  if (!hit || !hit.email) throw new Error('nothing');
  return hit;
}

/** API: emails a reply to the person who opened the case, from hello@ (EMAIL_FROM). Returns {to, provider, by, role}. */
function opsReply(token, ref, text) {
  var me = staffCheck_(token);
  var c = opsCaseRow_(ref);
  text = String(text || '').replace(/\r\n/g, '\n').trim();
  if (!text) throw new Error('empty');
  if (text.length > OPS_REPLY_MAX) throw new Error('toolong');
  var sent = sendEmail_({ to: c.email, kind: 'reply', trip: c.trip, subject: 'Re: your Just Follow help request (' + ref + ')', text: text });
  return JSON.stringify({ to: c.email, provider: sent.provider, by: me.email, role: me.role });
}

/**
 * API: one fix from the Case or Person screen. fix and what it needs:
 * - clearLimit (email): lets them ask for a sign-in code again now (the 5-an-hour limit's counter is dropped).
 * - sendCode (email): sends a sign-in code, as if they had asked on the sign-in screen (same limits).
 * - resendInvite (email, trip): sends the trip's invite to an address already on that trip.
 * - askOrganiser (email, trip): emails the trip's organisers that this address asked for help getting in and isn't on
 *   the trip. Staff never add people to a trip themselves: that is the organiser's call (concept page section 8).
 * - signOutAll (email): ends every session of the email (all phones). They sign back in with a new code.
 * Returns {done, note, by, role} (by: the staff email, for the Audit line).
 */
function opsFix(token, fix, email, tripKey) {
  var me = staffCheck_(token), done = function (note) { return JSON.stringify({ done: true, note: note, by: me.email, role: me.role }); };
  email = normEmail_(email);
  if (!email || email.indexOf('@') < 0) throw new Error('bademail');
  var cache = CacheService.getScriptCache();
  if (fix === 'clearLimit') {
    cache.removeAll(['code-rate-' + emailHash_(email), 'code-rate-' + emailHash_(canonEmail_(email))]);
    return done('Code limit cleared');
  }
  if (fix === 'sendCode') {
    var r = JSON.parse(requestCode(email, 'Ops portal'));
    if (!r.sent) throw new Error(r.reason || 'notrips');
    return done('Sign-in code sent');
  }
  if (fix === 'signOutAll') {
    var n = endAllSessions_(email);
    return done(n + (n === 1 ? ' phone' : ' phones') + ' signed out');
  }
  var trip = findTrip_(String(tripKey || ''));
  if (!trip) throw new Error('badtrip');
  var rows = tripRows_(trip.key);
  if (fix === 'resendInvite') {
    var m = rows.filter(function (x) { return normEmail_(x.Email) === email && String(x.Status) !== 'Removed'; })[0];
    if (!m) throw new Error('nomember');
    rateLimit_('resend-' + trip.key + '-' + emailHash_(email), 3, 3600, 'toomany');
    sendInvite_(trip, email, 'The Just Follow team');
    return done('Invite sent to ' + email);
  }
  if (fix === 'askOrganiser') {
    if (rows.some(function (x) { return normEmail_(x.Email) === email && String(x.Status) !== 'Removed'; })) throw new Error('taken');
    var orgs = rows.filter(function (x) { return String(x.Role) === 'Organiser' && String(x.Status) !== 'Removed'; }).map(function (x) { return normEmail_(x.Email); }).filter(String);
    if (!orgs.length) throw new Error('nomember');
    rateLimit_('ask-org-' + trip.key + '-' + emailHash_(email), 2, 86400, 'toomany');
    orgs.slice(0, 3).forEach(function (o) {
      sendEmail_({ to: o, kind: 'ops', trip: trip.key, subject: 'Someone is trying to join ' + trip.name,
        text: 'Someone asked us for help getting into ' + trip.name + ' with ' + email + ', which isn\'t on the trip\'s people list.\n\n' +
          'If that\'s one of your group, add the address in Group > Manage people and they can sign in straight away. If you don\'t know it, you can ignore this email.\n\nThe Just Follow team',
        button: { label: 'Open the trip', url: appUrl_() + '?trip=' + encodeURIComponent(trip.key) } });
    });
    return done('Organiser asked to add ' + email);
  }
  throw new Error('badvalue');
}
