/**
 * Organiser Manage (upgrade task 8): who is on the trip, invites by email, resend, remove, sign out of every phone,
 * linking each "Who are you?" name to an email, and moving a PIN trip to sign-in.
 *
 * Every call is checked on the server: a signed-in session whose Members row for that trip has Role "Organiser".
 * Anyone else gets 'notorganiser' (getPeople is the exception: any signed-in member sees the joined list, without
 * emails). Members rows are only ever added or changed in place (Status, Name, Joined); nothing is deleted, so a
 * removed person's past expenses and votes stay exactly as they were.
 *
 * Roles (Members Role, JY 23 Nov 2026): Organiser; Can edit and View only (travellers, tagged with their label in Name);
 * Viewer (not travelling: no label, not on the expense sheet, sees the plan only). View only travellers can vote but
 * can't send requests or expenses; viewers can do neither (writeAs_ in Auth.js).
 */
var INVITES_PER_DAY = 60;  // per trip

function organiserAccess_(key, cred) {
  var trip = checkAccess_(key, cred);
  if (!ACCESS || ACCESS.kind !== 'session' || ACCESS.role !== 'Organiser') throw new Error('notorganiser');
  return trip;
}

/** The web app link people open (script property APP_URL wins; the test backend points at /beta/). */
function appUrl_() {
  var p = PropertiesService.getScriptProperties().getProperty('APP_URL');
  return p || (LAUNCHER_URL + (isTest_() ? 'beta/' : ''));
}

/** Counts invites against the trip's daily limit; throws 'toomany' past it. */
function inviteCount_(trip, k) {
  var cache = CacheService.getScriptCache(), rk = 'invites-' + trip.key, n = Number(cache.get(rk) || 0);
  if (n + k > INVITES_PER_DAY) throw new Error('toomany');
  cache.put(rk, String(n + k), 86400);
}

function tripRows_(tripKey) {
  return membersRows_('Members').filter(function (m) { return m.Trip === tripKey; });
}

/** A person's display name for emails: their linked name on the trip, else the part before @. */
function displayName_(email, rows) {
  var r = (rows || []).filter(function (m) { return normEmail_(m.Email) === email && m.Name; })[0];
  return r ? String(r.Name) : String(email).split('@')[0];
}

function tripDates_(trip) {
  function d(s) { var p = s.split('-'); return Number(p[2]) + ' ' + ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(p[1]) - 1]; }
  return d(trip.start) + ' – ' + d(trip.end) + ' ' + trip.end.slice(0, 4);
}

function sendInvite_(trip, email, fromName) {
  var link = appUrl_() + '?signin=' + encodeURIComponent(email) + '&trip=' + encodeURIComponent(trip.key);
  sendEmail_({ to: email, kind: 'invite', trip: trip.key,
    subject: fromName + ' invited you to ' + trip.name + ' on Just Follow',
    text: 'You\'re on the ' + trip.name + ' trip (' + tripDates_(trip) + ').\n\n' + fromName +
      ' added you. The plan, hotels, bookings and shared expenses are all in one place.\n\n' +
      'You\'ll sign in with this email address (' + email + '). No password or app download needed.\n\n' +
      'Not expecting this? You can ignore it.',
    button: { label: 'Open the trip', url: link } });
}

/** Live sessions per email (phones signed in). */
function phoneCounts_() {
  var now = Date.now(), out = {};
  membersRows_('Sessions').forEach(function (r) {
    if (new Date(r.Expires).getTime() > now) { var e = normEmail_(r.Email); out[e] = (out[e] || 0) + 1; }
  });
  return out;
}

/** API: the trip's people. Organisers get emails, phones and every status; other members see who has joined. */
function getPeople(key, cred) {
  var trip = checkAccess_(key, cred);
  if (!ACCESS || ACCESS.kind !== 'session') throw new Error('signin');
  var org = ACCESS.role === 'Organiser';
  var rows = tripRows_(trip.key);
  var seen = {};
  membersRows_('People').forEach(function (p) { seen[normEmail_(p.Email)] = String(p['Last seen'] || ''); });
  var phones = org ? phoneCounts_() : {};
  var people = rows.filter(function (m) { return org || String(m.Status || 'Active') === 'Active'; }).map(function (m) {
    var e = normEmail_(m.Email);
    var p = { name: String(m.Name || ''), role: String(m.Role || 'Can edit'), status: String(m.Status || 'Active'), me: e === ACCESS.email,
      display: String(m['Display name'] || '') };
    if (org) { p.email = e; p.invited = String(m.Added || ''); p.joined = String(m.Joined || ''); p.seen = seen[e] || ''; p.phones = phones[e] || 0; }
    return p;
  });
  return JSON.stringify({ organiser: org, me: { email: ACCESS.email, name: ACCESS.name, role: ACCESS.role },
    access: pinOpen_(trip) ? 'pin' : 'signin', hasPin: !!String(trip.pin || '').trim(), people: people, icon: tripIcons_()[trip.key] || '',
    // app-made trips (25a): the people list the organiser edits; the expense sheet follows it
    travellers: org ? peopleFor_(trip) : null,
    limits: org ? layoutLimits_(sheetLayout_(trip.sheet)) : null,  // 7 and 3 on a classic sheet, none on an open one
    // organisers see the PIN so they can share it; nobody else gets it from here
    pin: org && pinOpen_(trip) ? String(trip.pin).trim() : '' });
}

/**
 * API: invites up to 20 emails (comma, space or newline separated) as Can edit, and emails each one.
 * names (optional, JY 23 Nov 2026): {email: traveller} tags who's who as they're invited, so nobody has to pick or be guessed.
 * Each name must be a traveller on the expense sheet that no other member has.
 */
function invitePeople(key, cred, emails, names) {
  var trip = organiserAccess_(key, cred);
  var list = String(emails || '').split(/[\s,;]+/).map(normEmail_).filter(Boolean);
  var tags = {};
  Object.keys(names && typeof names === 'object' ? names : {}).forEach(function (k) {
    var e = normEmail_(k), n = cleanName_(names[k]);
    if (e && n) { tags[e] = n; list.push(e); }
  });
  list = list.filter(function (e, i) { return list.indexOf(e) === i; }).slice(0, 20);
  if (!list.length) throw new Error('bademail');
  var tagged = Object.keys(tags);
  if (tagged.length) {
    var travellers = travellerNames_(trip);
    var others = tripRows_(trip.key).filter(function (m) { return String(m.Status) !== 'Removed' && m.Name; });
    var used = [];
    tagged.forEach(function (e) {
      var n = tags[e];
      if (travellers.indexOf(n) < 0) throw new Error('empty');
      if (used.indexOf(n) > -1 || others.some(function (m) { return m.Name === n && normEmail_(m.Email) !== e; })) throw new Error('taken');
      used.push(n);
    });
  }
  inviteCount_(trip, list.length);
  var rows = tripRows_(trip.key), fromName = displayName_(ACCESS.email, rows);
  var sent = [], already = [];
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    list.forEach(function (e) {
      var r = rows.filter(function (m) { return normEmail_(m.Email) === e; })[0];
      if (r && String(r.Status || 'Active') === 'Active') {
        if (tags[e] && r.Name !== tags[e]) membersUpdate_('Members', r._row, { 'Name': tags[e] });
        if (tags[e]) memberCacheClear_(trip.key, e);
        already.push(e); return;
      }
      var vals = { 'Status': 'Invited', 'Role': 'Can edit', 'Added': nowText_(), 'Added by': ACCESS.email };
      if (tags[e]) vals.Name = tags[e];
      if (r) membersUpdate_('Members', r._row, vals);
      else membersAppend_('Members', Object.assign({ 'Trip': trip.key, 'Email': e }, vals));
      memberCacheClear_(trip.key, e);
      sent.push(e);
    });
  } finally { lock.releaseLock(); }
  var failed = [];
  sent.forEach(function (e) { try { sendInvite_(trip, e, fromName); } catch (err) { failed.push(e); if (err.message !== 'mailcap') logError_(err, { fn: 'invitePeople', trip: trip.key, person: e }); } });
  var out = JSON.parse(getPeople(key, cred));
  out.sent = sent.length - failed.length; out.already = already; out.failed = failed;
  return JSON.stringify(out);
}

/** API: invites a viewer who isn't travelling (organiser). viewer is JSON {name, email}. They see the plan only. */
function addViewer(key, cred, viewerJson) {
  var trip = organiserAccess_(key, cred);
  var v = parseJson_(viewerJson), email = normEmail_(v.email);
  var name = String(v.name || '').replace(/\s+/g, ' ').trim().slice(0, 30);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('bademail');
  var r = tripRows_(trip.key).filter(function (m) { return normEmail_(m.Email) === email; })[0];
  if (r && String(r.Status || 'Active') !== 'Removed') throw new Error('onalready');
  inviteCount_(trip, 1);
  membersEnsureCols_('Members', ['Display name']);
  var vals = { 'Status': 'Invited', 'Role': 'Viewer', 'Name': '', 'Display name': name, 'Added': nowText_(), 'Added by': ACCESS.email };
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    if (r) membersUpdate_('Members', r._row, vals);
    else membersAppend_('Members', Object.assign({ 'Trip': trip.key, 'Email': email }, vals));
    memberCacheClear_(trip.key, email);
  } finally { lock.releaseLock(); }
  sendInvite_(trip, email, displayName_(ACCESS.email, tripRows_(trip.key)));
  return getPeople(key, cred);
}

/** API: switches a traveller between Can edit and View only (organiser). Organisers and viewers can't be switched. */
function setRole(key, cred, email, role) {
  var trip = organiserAccess_(key, cred);
  var r = memberRow_(trip, email);
  if (String(r.Status) === 'Removed' || ['Can edit', 'View only'].indexOf(String(r.Role || 'Can edit')) < 0) throw new Error('notallowed');
  membersUpdate_('Members', r._row, { 'Role': cleanRole_(role) });
  memberCacheClear_(trip.key, email);
  return getPeople(key, cred);
}

function memberRow_(trip, email) {
  email = normEmail_(email);
  var r = tripRows_(trip.key).filter(function (m) { return normEmail_(m.Email) === email; })[0];
  if (!r) throw new Error('nomember');
  return r;
}

/** API: sends the invite (or a sign-in link, if they've joined) again. */
function resendInvite(key, cred, email) {
  var trip = organiserAccess_(key, cred);
  var r = memberRow_(trip, email);
  if (String(r.Status) === 'Removed') throw new Error('nomember');
  rateLimit_('resend-' + trip.key + '-' + emailHash_(email), 3, 3600, 'toomany');
  sendInvite_(trip, normEmail_(email), displayName_(ACCESS.email, tripRows_(trip.key)));
  return getPeople(key, cred);
}

/** API: removes someone from the trip. Their phones lose this trip at once; their past expenses and votes stay. */
function removePerson(key, cred, email) {
  var trip = organiserAccess_(key, cred);
  var r = memberRow_(trip, email);
  if (normEmail_(email) === ACCESS.email || String(r.Role) === 'Organiser') throw new Error('self');
  membersEnsureCols_('Members', ['Removed']);
  membersUpdate_('Members', r._row, { 'Status': 'Removed', 'Removed': nowText_() });
  CacheService.getScriptCache().put('mem-' + trip.key + '-' + emailHash_(email), 'none', MEMBER_CACHE_SECONDS);
  return getPeople(key, cred);
}

/** Ends every session of an email (all phones, all trips). They can sign back in with a new code. */
function endAllSessions_(email) {
  email = normEmail_(email);
  var cache = CacheService.getScriptCache(), now = Date.now(), n = 0;
  withScriptLock_(function () {  // rows are written by number, so pruneSessions_ must not run in between
    membersRows_('Sessions').forEach(function (r) {
      if (normEmail_(r.Email) !== email || !(new Date(r.Expires).getTime() > now)) return;
      membersUpdate_('Sessions', r._row, { 'Expires': new Date().toISOString() });
      cache.put('sess-' + r['Token hash'], 'none', SESSION_CACHE_SECONDS);
      n++;
    });
  });
  return n;
}

/** API: signs a member out of every phone. */
function signOutPerson(key, cred, email) {
  var trip = organiserAccess_(key, cred);
  memberRow_(trip, email);
  endAllSessions_(email);
  return getPeople(key, cred);
}

/**
 * API: links a "Who are you?" name (one of the expense sheet's travellers) to a member's email, so their expenses,
 * requests and votes stay under the same name after the trip moves to sign-in. '' unlinks.
 */
function linkName(key, cred, email, name) {
  var trip = organiserAccess_(key, cred);
  var r = memberRow_(trip, email);
  name = cleanName_(name);
  if (name) {
    var names = travellerNames_(trip);
    if (names.indexOf(name) < 0) throw new Error('empty');
    if (tripRows_(trip.key).some(function (m) { return m.Name === name && String(m.Status) !== 'Removed' && normEmail_(m.Email) !== normEmail_(email); })) throw new Error('taken');
  }
  membersUpdate_('Members', r._row, { 'Name': name });
  memberCacheClear_(trip.key, email);
  return getPeople(key, cred);
}

/** API: 'signin' moves a PIN trip to sign-in only (the PIN and every Home Screen key stop working); 'pin' undoes it. */
function setTripAccess(key, cred, mode) {
  var trip = organiserAccess_(key, cred);
  mode = mode === 'pin' ? 'pin' : 'signin';
  if (mode === 'pin' && !String(trip.pin || '').trim()) throw new Error('notallowed');
  var row = membersRows_('Trip settings').filter(function (r) { return r.Trip === trip.key && String(r.Setting).toLowerCase() === 'access'; })[0];
  var vals = { 'Value': mode, 'Updated': nowText_(), 'Updated by': ACCESS.email };
  if (row) membersUpdate_('Trip settings', row._row, vals);
  else membersAppend_('Trip settings', Object.assign({ 'Trip': trip.key, 'Setting': 'Access' }, vals));
  CacheService.getScriptCache().remove('trips-list');
  getTrips_(true);
  return JSON.stringify({ access: mode });
}

/**
 * API: changes the trip's PIN (organiser, PIN trips only). 4 digits, not an easy one (badpin), not one another trip
 * uses (pintaken). Stored in the Members sheet's Trip settings tab (Setting "PIN"), which wins over the PIN the trip
 * was set up with, so the private Trips sheet is never written. The old PIN and every Home Screen icon made with it
 * stop working; signed-in people are not affected.
 */
function setTripPin(key, cred, pin) {
  var trip = organiserAccess_(key, cred);
  if (!pinOpen_(trip)) throw new Error('notallowed');
  pin = String(pin || '').trim();
  if (!/^\d{4}$/.test(pin) || weakPin_(pin)) throw new Error('badpin');
  if (pin === String(trip.pin || '').trim()) return JSON.stringify({ pin: pin });
  if (getTrips_(true).some(function (t) { return t.key !== trip.key && String(t.pin || '').trim() === pin; })) throw new Error('pintaken');
  var row = membersRows_('Trip settings').filter(function (r) { return r.Trip === trip.key && String(r.Setting).toLowerCase() === 'pin'; })[0];
  var vals = { 'Value': pin, 'Updated': nowText_(), 'Updated by': ACCESS.email };
  if (row) membersUpdate_('Trip settings', row._row, vals);
  else membersAppend_('Trip settings', Object.assign({ 'Trip': trip.key, 'Setting': 'PIN' }, vals));
  CacheService.getScriptCache().remove('trips-list');
  getTrips_(true);
  return JSON.stringify({ pin: pin });
}

/* ---------- Trip picture ----------
 * Anyone on the trip can replace the generated tile on Your trips with a photo, for everyone on the trip. The page crops and shrinks it to a
 * 192px JPEG first, so it is stored as a small data URL in the Trip settings tab (Setting "Icon"), one row per trip,
 * changed in place. An empty value goes back to the generated tile.
 */
var TRIP_ICON_MAX = 45000;  // characters; a Sheets cell holds 50,000

function cleanIcon_(url) {
  url = String(url || '').trim();
  if (!url) return '';
  if (url.length > TRIP_ICON_MAX || !/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+\/=]+$/.test(url)) throw new Error('badicon');
  return url;
}

/** {tripKey: dataUrl} for every trip with its own picture. */
function tripIcons_() {
  var out = {};
  try {
    membersRows_('Trip settings').forEach(function (r) {
      if (String(r.Setting || '').trim().toLowerCase() === 'icon' && String(r.Value || '')) out[String(r.Trip)] = String(r.Value);
    });
  } catch (err) { console.error('Trip icons unreadable: ' + err.message); }
  return out;
}

/** API: the trip's own picture ('' = the generated tile). Anyone who can open the trip. */
function getTripIcon(key, cred) {
  var trip = checkAccess_(key, cred);
  return JSON.stringify({ icon: tripIcons_()[trip.key] || '' });
}

/** API: sets ('' clears) the trip's picture for everyone on it. Anyone who can open the trip; the demo is read-only. */
function setTripIcon(key, cred, url) {
  var trip = checkAccess_(key, cred);
  writeAs_('');
  url = cleanIcon_(url);
  var row = membersRows_('Trip settings').filter(function (r) { return r.Trip === trip.key && String(r.Setting).toLowerCase() === 'icon'; })[0];
  var vals = { 'Value': url, 'Updated': nowText_(), 'Updated by': ACCESS.email || ('trip ' + ACCESS.kind) };
  if (row) membersUpdate_('Trip settings', row._row, vals);
  else if (url) membersAppend_('Trip settings', Object.assign({ 'Trip': trip.key, 'Setting': 'Icon' }, vals));
  return JSON.stringify({ icon: url });
}
