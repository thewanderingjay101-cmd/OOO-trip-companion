/**
 * Email code sign-in and Your trips (upgrade task 7).
 *
 * A person types their email, gets a 6-digit code (valid 10 minutes, 5 tries), and the phone gets a session token
 * (60 days, see Members.js). Codes are only sent to emails that are on at least one trip (a Members row that isn't
 * Removed): anyone else is told "No trips for this email yet", so the app never emails strangers.
 *
 * A session opens a trip with the credential "s:<token>" in place of a PIN, through the same checkAccess_ as before,
 * so every existing call (openTrip, refreshTrip, inbox, votes) works signed in with no change. Each call checks:
 * the session (cached 10 minutes), then that the email is a member of that trip (cached 10 minutes; removing someone
 * clears it at once). The PIN path keeps working for trips that still have a PIN and haven't moved to sign-in.
 *
 * ACCESS describes who made the current call: {kind: 'pin' | 'key' | 'session' | 'demo', email, role, name}.
 * Apps Script runs every request on its own, so it never leaks between calls.
 */
var CODE_SECONDS = 600;       // a code works for 10 minutes
var CODE_TRIES = 5;           // wrong codes allowed before the code is thrown away
var CODES_PER_HOUR = 5;       // codes one email can ask for in an hour
var CODES_ALL_PER_HOUR = 300; // codes everyone together can ask for in an hour
var NEW_CODES_PER_DAY = 40;    // codes for emails on no trip yet (new sign-ups), all together, a day (credit abuse review, JY 26 Nov 2026)
var MEMBER_CACHE_SECONDS = 600;
var ACCESS = null;

function emailHash_(email) { return tokenHash_('email|' + normEmail_(email)).slice(0, 24); }
function codeKey_(email) { return 'code-' + emailHash_(email); }
function codeHash_(email, code) { return tokenHash_('code|' + normEmail_(email) + '|' + String(code).replace(/\D/g, '')); }

function sixDigits_() {
  var hex = Utilities.getUuid().replace(/-/g, '').slice(0, 12);
  return ('000000' + (parseInt(hex, 16) % 1000000)).slice(-6);
}

/**
 * Bumps a counter in the cache and throws `code` once it reaches max within the window. The window is fixed from
 * the first call (stored as "count|ends at"), so each new call doesn't push the reset further away.
 */
function rateLimit_(key, max, seconds, code) {
  var cache = CacheService.getScriptCache(), v = String(cache.get(key) || '').split('|');
  var n = Number(v[0]) || 0, until = Number(v[1]) || 0, now = Date.now();
  if (!(until > now)) { n = 0; until = now + seconds * 1000; }
  if (n >= max) throw new Error(code || 'toomany');
  cache.put(key, (n + 1) + '|' + until, Math.max(1, Math.ceil((until - now) / 1000)));
}

/** The person's Members rows (any trip), newest status per trip; Removed rows are left out. */
function memberRowsFor_(email) {
  email = normEmail_(email);
  if (!email || !membersId_(false)) return [];
  return membersRows_('Members').filter(function (m) {
    return normEmail_(m.Email) === email && String(m.Status || 'Active') !== 'Removed';
  });
}

/** {role, name, status} if email is on the trip (Active or Invited), else null. Cached 10 minutes. */
function memberOf_(tripKey, email) {
  email = normEmail_(email);
  if (!email) return null;
  var cache = CacheService.getScriptCache(), ck = 'mem-' + tripKey + '-' + emailHash_(email);
  var hit = cache.get(ck);
  if (hit === 'none') return null;
  if (hit) { try { return JSON.parse(hit); } catch (err) { /* read again */ } }
  var row = memberRowsFor_(email).filter(function (m) { return m.Trip === tripKey; })[0];
  var m = row ? { role: String(row.Role || 'Can edit'), name: String(row.Name || ''), status: String(row.Status || 'Active') } : null;
  cache.put(ck, m ? JSON.stringify(m) : 'none', MEMBER_CACHE_SECONDS);
  return m;
}

function memberCacheClear_(tripKey, email) {
  CacheService.getScriptCache().remove('mem-' + tripKey + '-' + emailHash_(email));
}

/** Throws unless cred ("s:<token>") is a live session of a member of the trip. Sets ACCESS. */
function sessionAccess_(trip, cred) {
  var s = checkSession_(String(cred).slice(2));
  if (!s) throw new Error('signin');
  var m = memberOf_(trip.key, s.email);
  if (!m) throw new Error('nomember');
  ACCESS = { kind: 'session', email: s.email, role: m.role, name: m.name, trip: trip.key };
  return trip;
}

/**
 * Links a signed-in member with no name to a traveller on the expense sheet when only one fits, so they don't have to
 * pick (JY, 23 Nov 2026). In order: the name they have on their other trips; the name before @ (or a part of it) matching
 * one free traveller; the last free traveller when they are the last member without one. Free means no other member of
 * this trip has it. Returns the name, or '' (then they pick it in Me, or the organiser links it in Manage).
 */
var AUTONAME_MISS_SECONDS = 600;
function autoName_(trip, email, names) {
  var cache = CacheService.getScriptCache(), mk = 'autoname-' + trip.key + '-' + emailHash_(email);
  if (!names || !names.length || cache.get(mk)) return '';
  var lock = scriptLock_(10000);
  try {
    var rows = membersRows_('Members').filter(function (m) { return String(m.Status || 'Active') !== 'Removed'; });
    var here = rows.filter(function (m) { return m.Trip === trip.key && String(m.Role) !== 'Viewer'; });
    var mine = here.filter(function (m) { return normEmail_(m.Email) === email; })[0];
    if (!mine) return '';
    if (mine.Name) return String(mine.Name);
    var taken = here.filter(function (m) { return m.Name && normEmail_(m.Email) !== email; }).map(function (m) { return String(m.Name); });
    var free = names.filter(function (n, i) { return n && names.indexOf(n) === i && taken.indexOf(n) < 0; });
    var key = function (s) { return String(s).toLowerCase().replace(/[^a-z]/g, ''); };
    var one = function (list) { return list.length === 1 ? list[0] : ''; };
    var elsewhere = rows.filter(function (m) { return m.Trip !== trip.key && normEmail_(m.Email) === email && m.Name; })
      .map(function (m) { return String(m.Name); });
    var pick = one(free.filter(function (n) { return elsewhere.indexOf(n) > -1; }));
    if (!pick) {
      var local = email.split('@')[0], parts = local.split(/[^a-z]+/i).map(key).filter(Boolean);
      pick = one(free.filter(function (n) { var k = key(n); return k && (k === key(local) || parts.indexOf(k) > -1); }));
    }
    if (!pick && free.length === 1 && here.filter(function (m) { return !m.Name; }).length === 1) pick = free[0];
    if (!pick) { cache.put(mk, '1', AUTONAME_MISS_SECONDS); return ''; }
    membersUpdate_('Members', mine._row, { 'Name': pick });
    memberCacheClear_(trip.key, email);
    return pick;
  } finally { lock.releaseLock(); }
}

/** The trips an email is on, for Your trips: [{key, name, start, end, role}], soonest first. */
function myTripsFor_(email, noIcons) {
  var rows = memberRowsFor_(email), trips = getTrips_();
  // noIcons: openTrip only needs the keys, and the pictures are the biggest read on the Members sheet
  var out = [], icons = rows.length && !noIcons ? tripIcons_() : {};
  trips.forEach(function (t) {
    var r = rows.filter(function (m) { return m.Trip === t.key; })[0];
    // a private first draft (Draft.js) isn't listed for anyone but its organiser until it is shared
    if (r && t.draft === 'private' && String(r.Role) !== 'Organiser') return;
    if (r) out.push({ key: t.key, name: t.name, start: t.start, end: t.end, tz: t.tz, place: t.place || '', icon: icons[t.key] || '',
      role: String(r.Role || 'Can edit') });
  });
  return out;
}

/** Turns this email's invites into joined members (Status Active, Joined time). */
function joinInvites_(email) {
  var rows = memberRowsFor_(email).filter(function (m) { return String(m.Status) === 'Invited'; });
  if (!rows.length) return 0;
  membersEnsureCols_('Members', ['Joined']);
  rows.forEach(function (m) {
    membersUpdate_('Members', m._row, { 'Status': 'Active', 'Joined': nowText_() });
    memberCacheClear_(m.Trip, email);
  });
  return rows.length;
}

/** Adds the person to People, or updates Last seen. */
function touchPerson_(email) {
  var row = membersRows_('People').filter(function (p) { return normEmail_(p.Email) === email; })[0];
  if (row) membersUpdate_('People', row._row, { 'Last seen': nowText_() });
  else membersAppend_('People', { 'Email': email, 'Created': nowText_(), 'Last seen': nowText_(), 'Status': 'Active' });
}

/**
 * Whether this email may set up new trips. Anyone signed in on the test backend (JY, 23 Nov 2026), and on live once
 * script property TRIP_CREATE = open; otherwise only the emails on TRIP_CREATORS (comma-separated).
 * Open creation also means a sign-in code goes to any email, so new people can sign up.
 */
function canCreateTrips_(email) {
  if (email && (isTest_() || String(PropertiesService.getScriptProperties().getProperty('TRIP_CREATE') || '').toLowerCase() === 'open')) return true;
  var list = String(PropertiesService.getScriptProperties().getProperty('TRIP_CREATORS') || '').split(/[\s,;]+/).map(normEmail_);
  return !!email && list.indexOf(normEmail_(email)) > -1;
}

/** API: emails a sign-in code. Returns {sent: true} or {sent: false, reason: 'notrips'}. */
function requestCode(email, device) {
  email = normEmail_(email);
  if (!email) throw new Error('bademail');
  rateLimit_('code-rate-' + emailHash_(email), CODES_PER_HOUR, 3600, 'codelimit');
  // name+1@, name+2@ … share one limit: they all land in the same inbox
  if (canonEmail_(email) !== email) rateLimit_('code-rate-' + emailHash_(canonEmail_(email)), CODES_PER_HOUR, 3600, 'codelimit');
  rateLimit_('code-rate-all', CODES_ALL_PER_HOUR, 3600, 'busy');
  var member = memberRowsFor_(email).length > 0;
  if (!member && !canCreateTrips_(email)) return JSON.stringify({ sent: false, reason: 'notrips' });
  // new sign-ups get their own daily share of codes, so a burst of them can't use up the day's emails for members
  if (!member) rateLimit_('code-rate-new', NEW_CODES_PER_DAY, 86400, 'signupbusy');
  var code = sixDigits_();
  CacheService.getScriptCache().put(codeKey_(email), JSON.stringify({ h: codeHash_(email, code), tries: 0, exp: Date.now() + CODE_SECONDS * 1000 }), CODE_SECONDS);
  sendEmail_({ to: email, kind: 'code', subject: code + ' is your Just Follow code',
    text: code + ' is your Just Follow sign-in code. It works for 10 minutes.\n\nIf you didn\'t ask for it, you can ignore this email. Nobody can sign in without the code.' });
  return JSON.stringify({ sent: true });
}

/** API: checks the code and starts a session. Returns {token, email, trips, canCreate}. */
function verifyCode(email, code, device) {
  email = normEmail_(email);
  if (!email) throw new Error('bademail');
  var cache = CacheService.getScriptCache(), ck = codeKey_(email);
  // each try is counted before the code is checked, under the script lock, so guesses sent at the same moment can't
  // all get in before the count reaches CODE_TRIES (code review, JY 7 Dec 2026)
  var c = null, lock = scriptLock_(10000);
  try {
    try { c = JSON.parse(cache.get(ck) || 'null'); } catch (err) { c = null; }
    if (!c || !(c.exp > Date.now())) throw new Error('codeexpired');
    if (c.tries >= CODE_TRIES) { cache.remove(ck); throw new Error('toomany'); }
    var right = codeHash_(email, code) === c.h;
    c.tries++;
    // a right code is used up at once; a wrong one uses a try, and the last wrong try throws the code away
    if (right || c.tries >= CODE_TRIES) cache.remove(ck);
    else cache.put(ck, JSON.stringify(c), Math.max(1, Math.floor((c.exp - Date.now()) / 1000)));
  } finally { lock.releaseLock(); }
  if (!right) {
    Utilities.sleep(500);
    throw new Error(c.tries >= CODE_TRIES ? 'toomany' : 'badcode');
  }
  return signedIn_(email, device);
}

/** Starts the session after a right code or passkey (Passkeys.js). Returns {token, email, trips, canCreate}. */
function signedIn_(email, device) {
  var token = newSession_(email, device);
  joinInvites_(email);
  try { touchPerson_(email); } catch (err) { console.error('touchPerson: ' + err.message); }
  var cc = canCreateTrips_(email);
  return JSON.stringify({ token: token, email: email, trips: myTripsFor_(email), canCreate: cc, limits: cc ? setupLimits_() : null, draft: cc && draftOn_(), suggest: cc && suggestOn_(), me: cc ? myNameFor_(email) : null });
}

/**
 * The person's own name and label from their latest trip (JY 10 Dec 2026: Start a trip asked a signed-in organiser for
 * their name again). Their Members row on a trip holds their label (Name); the trip's people list has the full name for
 * that label. {name, label} or null for someone on no trip yet. Never throws.
 */
function myNameFor_(email) {
  try {
    var rows = memberRowsFor_(email).filter(function (m) { return String(m.Name || '').trim() && String(m.Status || 'Active') !== 'Removed'; });
    if (!rows.length) return null;
    var starts = {};
    getTrips_().forEach(function (t) { starts[t.key] = t.start || ''; });
    rows.sort(function (a, b) { return (starts[b.Trip] || '') < (starts[a.Trip] || '') ? -1 : (starts[b.Trip] || '') > (starts[a.Trip] || '') ? 1 : 0; });
    var label = String(rows[0].Name).trim().toUpperCase();
    for (var i = 0; i < rows.length; i++) {
      var l = String(rows[i].Name).trim().toUpperCase();
      var p = (tripPeople_(rows[i].Trip) || []).filter(function (x) { return String(x.label || '').toUpperCase() === l && x.name; })[0];
      if (p) return { name: String(p.name).slice(0, 30), label: l.slice(0, 12) };
    }
    // trips made before the people list (Kansai, Danang, Batam) know only the label: use a display name, else the label
    // itself, rather than leave Your name blank (JY 10 Dec 2026). Their next trip saves the name they type.
    // only a name on a trip they organised: on someone else's trip it's what that organiser typed when inviting them
    var dn = rows.filter(function (m) { return String(m.Role) === 'Organiser'; }).map(function (m) { return String(m['Display name'] || '').trim(); }).filter(Boolean)[0];
    return { name: (dn || label).slice(0, 30), label: label.slice(0, 12) };
  } catch (err) { console.error('myNameFor: ' + err.message); return null; }
}

/** API: the signed-in person's trips. */
function myTrips(token) {
  var s = checkSession_(token);
  if (!s) throw new Error('signin');
  var cc = canCreateTrips_(s.email);
  return JSON.stringify({ email: s.email, trips: myTripsFor_(s.email), canCreate: cc, limits: cc ? setupLimits_() : null, draft: cc && draftOn_(), suggest: cc && suggestOn_(), me: cc ? myNameFor_(s.email) : null });
}

/** API: signs this phone out. */
function signOut(token) {
  if (checkSession_(token)) endSession_(token);
  return JSON.stringify({ ok: true });
}

/** API: a signed-in member picks their "Who are you?" name once (one of the expense sheet's travellers, not taken). */
function setMyName(key, cred, name) {
  var trip = checkAccess_(key, cred);
  if (!ACCESS || ACCESS.kind !== 'session') throw new Error('signin');
  name = cleanName_(name);
  if (ACCESS.role === 'Viewer') throw new Error('viewonly');
  if (ACCESS.name) return JSON.stringify({ name: ACCESS.name });
  var names = travellerNames_(trip);
  if (names.indexOf(name) < 0) throw new Error('empty');
  var rows = membersRows_('Members').filter(function (m) { return m.Trip === trip.key && String(m.Status) !== 'Removed'; });
  if (rows.some(function (m) { return m.Name === name && normEmail_(m.Email) !== ACCESS.email; })) throw new Error('taken');
  var mine = rows.filter(function (m) { return normEmail_(m.Email) === ACCESS.email; })[0];
  if (mine) membersUpdate_('Members', mine._row, { 'Name': name });
  memberCacheClear_(trip.key, ACCESS.email);
  return JSON.stringify({ name: name });
}

/** The demo trip's key (script property DEMO_TRIP), or ''. */
function demoKey_() {
  return String(PropertiesService.getScriptProperties().getProperty('DEMO_TRIP') || '').trim();
}

/** Call before any write: the demo trip is read-only. Returns the "from" name to record (a signed-in member's own name wins). */
function writeAs_(from, vote) {
  if (ACCESS && ACCESS.kind === 'demo') throw new Error('demo');
  // View only travellers can vote but not send requests or expenses; viewers (not travelling) can do neither
  if (ACCESS && ACCESS.kind === 'session' && (ACCESS.role === 'Viewer' || (ACCESS.role === 'View only' && !vote))) throw new Error('viewonly');
  if (ACCESS && ACCESS.kind === 'session' && ACCESS.name) return ACCESS.name;
  // signed in but no "Who are you?" name yet: the page sends the name to write as, so it must not be a name another
  // member of the trip already has, or they could vote, tick or send as that person (code review, JY 7 Dec 2026).
  // Trip-PIN phones have no one to check against: the PIN is shared, and the name is the only "who" there is.
  if (ACCESS && ACCESS.kind === 'session' && ACCESS.trip) {
    var want = String(from == null ? '' : from).replace(/\s+/g, ' ').trim();
    if (want && tripRows_(ACCESS.trip).some(function (m) {
      return String(m.Status) !== 'Removed' && String(m.Name || '') === want && normEmail_(m.Email) !== ACCESS.email;
    })) throw new Error('taken');
  }
  return from;
}
