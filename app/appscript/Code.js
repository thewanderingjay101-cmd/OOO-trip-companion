/**
 * Trip Companion: one phone-friendly web app for every trip. Each trip is an
 * itinerary doc plus an expense sheet. It only reads those files; it never writes to them.
 * The sheets it makes itself (each trip's inbox, the Members sheet) are moved into the right folder
 * when they are created (fileBeside_).
 *
 * Trips come from the private "Trip Companion Trips" Google Sheet (tab Trips), one row per trip:
 *   Key | Name | Start | End | Doc | Sheet | PIN | Time zone | Place | Notes | Organiser email
 * (Organiser email is optional; it seeds the organiser's row in the app's Members sheet, see Members.js.)
 * Its id is script property TRIPS_SHEET (Project Settings > Script properties). TRIPS_SHEET_ID below
 * is only a fallback and stays blank in the repo, which is public. Adding a row there adds
 * a trip: no editor step, no redeploy. A row without a PIN is ignored there; trips set up in the app live in the Members
 * sheet's Trips tab instead and may be sign-in only (no PIN).
 *
 * Trips can also still be added in Project Settings > Script properties (the sheet wins on the same key):
 *   Property  TRIP_<key>            e.g. TRIP_26-11-kansai
 *   Value     name=Kansai; start=2026-11-11; end=2026-11-20; doc=<doc id>; sheet=<sheet id>;
 *             pin=<PIN>; tz=Asia/Tokyo; place=Japan
 * (tz and place are optional; they default to Asia/Singapore and blank.)
 *
 * Nobody sees a trip, not even its name, until they enter that trip's PIN or sign in as one of its members (Auth.js).
 * The plain /exec link asks for a PIN and opens the trip that PIN belongs to.
 * /exec?trip=<key> asks for that trip's PIN only. A device that has unlocked trips
 * before opens the current one of them straight away, and its Trip tab lists only
 * the other trips that device has unlocked.
 */
var CACHE_SECONDS = 60;
var LAST_GOOD_SECONDS = 21600;  // last good copy of each trip (6 h, the cache maximum): shown at once while a fresh read runs
var MAX_FAILS = 20;          // wrong PINs allowed per trip per 10 minutes, across everyone
var LOCK_SECONDS = 600;
// The long lock (code review, JY 7 Dec 2026): 20 wrong PINs every 10 minutes still let someone try all 10,000 PINs of a
// trip in about 3 days. Now LOCKOUTS_BEFORE_LONG lockouts within 6 hours lock that trip's PIN entry for LONG_LOCK_HOURS
// and email its organiser (or ADMIN_EMAIL). The plain link (one shared counter for every trip) locks for
// ANY_LONG_LOCK_HOURS instead, because there it stops new phones joining every PIN trip. Phones that already hold a
// trip's key, and people who sign in by email, are never locked out. Stored as script property LOCK_<counter> = the
// time it ends (cleared once it has ended), because the cache can't keep anything longer than 6 hours; since task 62,
// with DATA_STORE_CREDITS = d1, as a row of D1's lockouts table instead (Store.js lockoutUntil_ / lockoutSet_).
var LOCKOUTS_BEFORE_LONG = 3;
var LONG_LOCK_HOURS = 24;
var ANY_LONG_LOCK_HOURS = 6;
var MAX_SAVED = 30;          // saved trip keys a device may send in one call
// Home Screen keys (code review, JY 6 Dec 2026): a key is an HMAC of the trip and its PIN with a secret only the backend
// knows (script property KEY_SECRET, made by the backend itself), 32 characters. Keys made before this were a plain
// hash of public values (24 characters), so anyone could work one out for each of the 10,000 PINs. Those old keys still
// open until LEGACY_KEYS_UNTIL (and are swapped for new ones on that open), but only while the trip has had fewer than
// MAX_FAILS wrong keys in 10 minutes, so they can no longer be used to try PINs.
var LEGACY_KEYS_UNTIL = '2027-02-28';
var SNAP_KEEP_DAYS = 2;      // a trip's "changes since this morning" snapshot is dropped this many days after it ends
var TRIPS_SHEET_ID = '';  // kept out of the public repo: set script property TRIPS_SHEET to the Trips sheet's id
var TRIPS_CACHE_SECONDS = 60;
var APP_NAME = 'Just Follow';  // app name, shown in the tab and under the Home Screen icon
// The app's front end (also the launcher link on the old Apps Script page); script property LAUNCHER overrides, '' hides the link
var LAUNCHER_URL = 'https://justfollow.app/';  // the app's address (since 26 Nov 2026; the old GitHub Pages address forwards here)
// Suitcase icon, a PNG in Drive shared "Anyone with the link" (script property APP_ICON overrides)
var APP_ICON_URL = 'https://lh3.googleusercontent.com/d/1ZonX6GfUv2dBmzkg8cprNABw9Xeb-oOc=s512';

/** Fills defaults; returns null if the trip lacks a required field. */
function cleanTrip_(t, noPinOk) {
  if (!t.key || !/^[A-Za-z0-9_.-]{1,64}$/.test(t.key)) return null;
  // trips set up in the app (Members sheet "Trips" tab) are sign-in only and may have no PIN
  if (!t.doc || !t.sheet || (!t.pin && !noPinOk) || !/^\d{4}-\d\d-\d\d$/.test(t.start || '') || !/^\d{4}-\d\d-\d\d$/.test(t.end || '')) return null;
  t.name = t.name || t.key;
  t.tz = t.tz || 'Asia/Singapore';
  t.place = t.place || '';
  t.organiser = normEmail_(t.organiser);  // optional "Organiser email" column; never sent to the page
  return t;
}

/** Trips from Script properties TRIP_<key>. */
function propTrips_(props) {
  var trips = [];
  Object.keys(props).forEach(function (name) {
    var m = /^TRIP_(.+)$/.exec(name);
    if (!m || name === 'TRIP_PIN') return;
    var t = { key: m[1] };
    String(props[name]).split(';').forEach(function (part) {
      var i = part.indexOf('=');
      if (i > 0) t[part.slice(0, i).trim().toLowerCase()] = part.slice(i + 1).trim();
    });
    t = cleanTrip_(t);
    if (t) trips.push(t);
  });
  return trips;
}

/** A date cell as YYYY-MM-DD: accepts text like 2026-12-05 or a Sheets date serial number. */
function cellDate_(v) {
  if (typeof v === 'number' && v > 20000 && v < 80000) {
    return Utilities.formatDate(new Date(Math.round((v - 25569) * 86400000)), 'UTC', 'yyyy-MM-dd');
  }
  var s = String(v == null ? '' : v).trim();
  var m = /^(\d{4})[-\/.](\d{1,2})[-\/.](\d{1,2})$/.exec(s);
  return m ? m[1] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[3]).slice(-2) : s;
}

/** A file id from an id or a full Google link. */
function cellFileId_(v) {
  var s = String(v == null ? '' : v).trim();
  var m = /\/d\/([A-Za-z0-9_-]{20,})/.exec(s) || /[?&]id=([A-Za-z0-9_-]{20,})/.exec(s);
  return m ? m[1] : s;
}

/** Trips from the Trips sheet. Header row names the columns, so their order doesn't matter. Throws on read errors. */
function sheetTrips_(sheetId, own) {
  // open-ended: every row, however many trips there are (it was capped at 299 trips before 6 Dec 2026)
  var res = Sheets.Spreadsheets.Values.get(sheetId, 'Trips!A1:Z',
    { valueRenderOption: 'UNFORMATTED_VALUE', dateTimeRenderOption: 'SERIAL_NUMBER' });
  return tripsFromValues_(res.values || [], own);
}

/** Trips from sheet-like values (header row first): a Trips sheet, or the same rows read from D1 (Store.js). */
function tripsFromValues_(rows, own) {
  if (!rows.length) return [];
  var alias = { key: 'key', name: 'name', trip: 'name', start: 'start', end: 'end', doc: 'doc', itinerary: 'doc',
    sheet: 'sheet', expenses: 'sheet', pin: 'pin', tz: 'tz', timezone: 'tz', place: 'place',
    organiseremail: 'organiser', organizeremail: 'organiser', organiser: 'organiser', organizer: 'organiser',
    status: 'status', folder: 'folder' };
  var cols = {};
  rows[0].forEach(function (h, i) {
    var f = alias[String(h || '').toLowerCase().replace(/[^a-z]/g, '')];
    if (f && cols[f] == null) cols[f] = i;
  });
  var trips = [];
  rows.slice(1).forEach(function (r) {
    function get(f) { return cols[f] == null || r[cols[f]] == null ? '' : r[cols[f]]; }
    var t = {
      key: String(get('key')).trim(),
      name: String(get('name')).trim(),
      start: cellDate_(get('start')),
      end: cellDate_(get('end')),
      doc: cellFileId_(get('doc')),
      sheet: cellFileId_(get('sheet')),
      pin: String(get('pin')).trim(),
      tz: String(get('tz')).trim(),
      place: String(get('place')).trim(),
      organiser: String(get('organiser')).trim()
    };
    if (own) {
      // registered in the app's own data sheet (task 24): sign-in only, archived rows skipped
      if (/^(archived|deleted)$/i.test(String(get('status')).trim())) return;
      t.own = true; t.folder = cellFileId_(get('folder'));
    }
    if (!t.key && t.name && t.start) t.key = t.start.slice(2, 7) + '-' + t.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    t = cleanTrip_(t, own);
    if (t) trips.push(t);
  });
  return trips;
}

/** Every trip: the Trips sheet plus Script properties (the sheet wins on the same key). Cached for a minute. */
function getTrips_(fresh) {
  var cache = CacheService.getScriptCache();
  if (!fresh) {
    var hit = cache.get('trips-list');
    if (hit) { try { return JSON.parse(hit); } catch (err) { /* read again */ } }
  }
  var props = PropertiesService.getScriptProperties().getProperties();
  var byKey = {};
  propTrips_(props).forEach(function (t) { byKey[t.key] = t; });
  var sheetId = props.TRIPS_SHEET || TRIPS_SHEET_ID;
  var sheetOk = true;
  if (!sheetId) console.error('No Trips sheet: set script property TRIPS_SHEET');
  // DATA_STORE = d1 (task 61): the same three sources, from D1 (JY's Trips sheet is copied in first, Store.js)
  var d1 = d1On_() ? d1TripSources_(sheetId) : null;
  if (d1) {
    sheetOk = d1.sheetOk;
    tripsFromValues_(d1.sheet, false).forEach(function (t) { byKey[t.key] = t; });
    tripsFromValues_(d1.app, true).forEach(function (t) { if (!byKey[t.key]) byKey[t.key] = t; });
    tripSettingsInto_(byKey, d1.settings.map(function (r) { return [r.Trip, r.Setting, r.Value]; }));
  }
  if (sheetId && !d1) {
    try { sheetTrips_(sheetId).forEach(function (t) { byKey[t.key] = t; }); }
    catch (err) { sheetOk = false; console.error('Trips sheet unreadable: ' + err.message); }
  }
  // trips set up in the app live in the app's own data sheet ("Trips" tab), never in the private Trips sheet;
  // a key that is in both keeps the private sheet's row
  var mid = d1 ? '' : props.MEMBERS_SHEET;
  if (mid) {
    try { sheetTrips_(mid, true).forEach(function (t) { if (!byKey[t.key]) byKey[t.key] = t; }); }
    catch (err) { if (!/Unable to parse range/i.test(err.message)) { sheetOk = false; console.error('App Trips tab unreadable: ' + err.message); } }
    // per-trip settings: Access = signin moves a PIN trip to sign-in only (task 8)
    try {
      // open-ended: a capped read would silently drop "Access = signin" and "Draft = private" for later trips
      tripSettingsInto_(byKey, (Sheets.Spreadsheets.Values.get(mid, "'Trip settings'!A1:C").values || []).slice(1));
    } catch (err) { console.error('Trip settings unreadable: ' + err.message); }
  }
  var trips = Object.keys(byKey).map(function (k) { return byKey[k]; });
  trips.sort(function (a, b) { return a.start < b.start ? -1 : a.start > b.start ? 1 : 0; });
  // if the sheet couldn't be read, don't cache, so its trips come back on the next call
  if (sheetOk) { try { cache.put('trips-list', JSON.stringify(trips), TRIPS_CACHE_SECONDS); } catch (err) { /* optional */ } }
  if (sheetOk) sweepSnaps_(trips, props, cache);
  return trips;
}

/** Applies the Trip settings rows ([trip, setting, value]) that change how a trip opens. */
function tripSettingsInto_(byKey, st) {
  st.forEach(function (r) {
    var t = byKey[String(r[0] || '')];
    if (t && String(r[1] || '').trim().toLowerCase() === 'access') t.access = String(r[2] || '').trim().toLowerCase();
    // a PIN the organiser changed in Manage people (setTripPin) wins over the one the trip was set up with
    if (t && String(r[1] || '').trim().toLowerCase() === 'pin' && /^\d{4}$/.test(String(r[2] || '').trim())) t.pin = String(r[2]).trim();
    // a trip started with a first draft (Draft.js): 'private' until its organiser shares it
    if (t && String(r[1] || '').trim().toLowerCase() === 'draft') t.draft = String(r[2] || '').trim().toLowerCase();
  });
}

/**
 * Deletes "changes since this morning" snapshots (SNAP_<key>) of trips that ended over SNAP_KEEP_DAYS ago or no longer
 * exist, at most every 6 hours. Script properties share one 500 KB limit, so without this they would fill up as trips
 * come and go. Uses the properties getTrips_ already read: no extra reads when there is nothing to delete.
 */
function sweepSnaps_(trips, props, cache) {
  try {
    if (cache.get('snap-sweep')) return;
    var byKey = {}, today = Utilities.formatDate(new Date(), 'UTC', 'yyyy-MM-dd'), store = null;
    trips.forEach(function (t) { byKey[t.key] = t; });
    Object.keys(props).forEach(function (name) {
      // ended long locks (LOCK_<counter>, see LONG_LOCK_HOURS) go too
      if (/^LOCK_/.test(name) && !(Number(props[name]) > Date.now())) { (store = store || PropertiesService.getScriptProperties()).deleteProperty(name); return; }
      var m = /^SNAP_(.+)$/.exec(name);
      if (!m) return;
      var t = byKey[m[1]];
      if (t && addDays_(t.end, SNAP_KEEP_DAYS) >= today) return;
      (store = store || PropertiesService.getScriptProperties()).deleteProperty(name);
    });
    cache.put('snap-sweep', '1', 21600);
  } catch (err) { console.error('sweepSnaps: ' + err.message); }
}

function pickTrip_(trips, requested) {
  if (!trips.length) return null;
  if (requested) {
    for (var i = 0; i < trips.length; i++) if (trips[i].key === requested) return trips[i];
  }
  var now = new Date();
  var upcoming = null;
  for (var j = 0; j < trips.length; j++) {
    var t = trips[j];
    var today = Utilities.formatDate(now, t.tz, 'yyyy-MM-dd');
    if (today >= t.start && today <= t.end) return t;
    if (!upcoming && today < t.start) upcoming = t;
  }
  return upcoming || trips[trips.length - 1];
}

function findTrip_(key) {
  var trips = getTrips_();
  for (var i = 0; i < trips.length; i++) if (trips[i].key === key) return trips[i];
  return null;
}

function doGet(e) {
  membersMemoClear_();  // a fresh copy of the Members tabs per request (Apps Script starts each one afresh anyway)
  // No trip names or list here: the page learns about a trip only after its PIN (or a saved key) checks out.
  var p = (e && e.parameter) || {};
  // the draft task's Google lookup for food stops (Draft.js): JSON, not the page
  if (p.pass) return ContentService.createTextOutput(JSON.stringify(placeLookup_(p))).setMimeType(ContentService.MimeType.JSON);
  var props = PropertiesService.getScriptProperties().getProperties();
  var boot = {
    url: ScriptApp.getService().getUrl(),
    trip: /^[A-Za-z0-9_.-]{1,64}$/.test(p.trip || '') ? p.trip : null,
    // Home Screen key: the page puts it in the link after a correct PIN, so a Home Screen icon opens without the PIN
    k: /^[A-Za-z0-9_-]{16,64}$/.test(p.k || '') ? p.k : null,
    // keys for several trips (ks=tripKey:deviceKey,...), so one Home Screen icon can hold all of a person's trips
    ks: parseKs_(p.ks),
    // add=1: show the PIN box to open one more trip, without auto-opening a saved one
    add: p.add === '1',
    launcher: props.LAUNCHER == null ? LAUNCHER_URL : props.LAUNCHER,
    any: getTrips_().length > 0
  };
  // Home Screen links carry trip keys: if the trip is cached, put it in the page so it shows without another server call
  if (boot.any && (boot.k || Object.keys(boot.ks).length)) boot.pre = preloadTrip_(boot);
  var tpl = HtmlService.createTemplateFromFile('Index');
  tpl.boot = JSON.stringify(boot).replace(/</g, '\\u003c');
  var out = tpl.evaluate()
    .setTitle(APP_NAME)
    .addMetaTag('viewport', 'width=device-width, initial-scale=1, viewport-fit=cover');
  // App icon (browser tab, Android Home Screen; iPhone may still use its own letter icon)
  try { out.setFaviconUrl(props.APP_ICON || APP_ICON_URL); } catch (err) { /* icon is optional */ }
  return out;
}

/**
 * JSON API for the front end on GitHub Pages (no "created with Apps Script" banner there).
 * The page POSTs {"fn": "...", "args": [...]} as text/plain (a CORS "simple" request, so no preflight)
 * and gets {"ok": true, "result": <same string the function returns>} or {"ok": false, "error": "<code>"}.
 * Only these functions can be called, with the same PIN and key checks as the Apps Script page.
 * The deployment must stay Execute as: Me, Who has access: Anyone, so the page can call it without a Google sign-in.
 */
var API_FNS = {
  openTrip: function (a) { return openTrip(a[0], a[1], a[2], a[3] === true, a[4]); },  // never 'cache' from outside
  refreshTrip: function (a) { return refreshTrip(a[0], a[1]); },
  getInbox: function (a) { return getInbox(a[0], a[1], a[2]); },
  // Claude spend page for admins (Spend.js, task 40)
  getSpend: function (a) { return getSpend(a[0]); },
  // Ops portal staff check (Staff.js, task 67)
  staffMe: function (a) { return staffMe(a[0]); },
  opsToday: function (a) { return opsToday(a[0]); },
  opsCase: function (a) { return opsCase(a[0], a[1]); },
  opsPerson: function (a) { return opsPerson(a[0], a[1]); },
  opsSearch: function (a) { return opsSearch(a[0], a[1]); },
  opsReply: function (a) { return opsReply(a[0], a[1], a[2]); },
  // sign-in self-fixes on the sign-in screen (SelfFix.js, task 67)
  signinHelp: function (a) { return signinHelp(a[0], a[1]); },
  opsFix: function (a) { return opsFix(a[0], a[1], a[2], a[3]); },
  // "Not right?" on a finished request (Feedback.js)
  flagRequest: function (a) { return flagRequest(a[0], a[1], a[2], a[3], a[4]); },
  postInbox: function (a) { return postInbox(a[0], a[1], a[2], a[3], a[4]); },
  getVotes: function (a) { return getVotes(a[0], a[1]); },
  startVote: function (a) { return startVote(a[0], a[1], a[2], a[3], a[4]); },
  castVote: function (a) { return castVote(a[0], a[1], a[2], a[3], a[4]); },
  // email sign-in (Auth.js, task 7)
  requestCode: function (a) { return requestCode(a[0], a[1]); },
  verifyCode: function (a) { return verifyCode(a[0], a[1], a[2]); },
  myTrips: function (a) { return myTrips(a[0]); },
  signOut: function (a) { return signOut(a[0]); },
  // sign in with Face ID or fingerprint (Passkeys.js, JY 9 Dec 2026)
  passkeyOptions: function (a) { return passkeyOptions(a[0], a[1]); },
  passkeyAdd: function (a) { return passkeyAdd(a[0], a[1]); },
  passkeySignIn: function (a) { return passkeySignIn(a[0], a[1]); },
  passkeyList: function (a) { return passkeyList(a[0]); },
  passkeyRemove: function (a) { return passkeyRemove(a[0], a[1]); },
  setMyName: function (a) { return setMyName(a[0], a[1], a[2]); },
  // organiser Manage (Manage.js, task 8)
  getPeople: function (a) { return getPeople(a[0], a[1]); },
  addTraveller: function (a) { return addTraveller(a[0], a[1], a[2]); },
  renameTraveller: function (a) { return renameTraveller(a[0], a[1], a[2], a[3]); },
  removeTraveller: function (a) { return removeTraveller(a[0], a[1], a[2]); },
  inviteTraveller: function (a) { return inviteTraveller(a[0], a[1], a[2], a[3], a[4]); },
  addViewer: function (a) { return addViewer(a[0], a[1], a[2]); },
  setRole: function (a) { return setRole(a[0], a[1], a[2], a[3]); },
  setTripPin: function (a) { return setTripPin(a[0], a[1], a[2]); },
  invitePeople: function (a) { return invitePeople(a[0], a[1], a[2], a[3]); },
  resendInvite: function (a) { return resendInvite(a[0], a[1], a[2]); },
  removePerson: function (a) { return removePerson(a[0], a[1], a[2]); },
  signOutPerson: function (a) { return signOutPerson(a[0], a[1], a[2]); },
  linkName: function (a) { return linkName(a[0], a[1], a[2], a[3]); },
  setTripAccess: function (a) { return setTripAccess(a[0], a[1], a[2]); },
  getTripIcon: function (a) { return getTripIcon(a[0], a[1]); },
  setTripIcon: function (a) { return setTripIcon(a[0], a[1], a[2]); },
  // expense categories (Categories.js): the organiser adds one of their own
  getCategories: function (a) { return getCategories(a[0], a[1]); },
  addCategory: function (a) { return addCategory(a[0], a[1], a[2], a[3], a[4]); },
  // Get help (Help.js, task 17) and trip setup (Setup.js, task 24)
  sendHelp: function (a) { return sendHelp(a[0], a[1], a[2], a[3], a[4], a[5]); },
  createTrip: function (a) { return createTrip(a[0], a[1], a[2]); },
  // Help me choose (Suggest.js): three places from a Claude task; suggestResult is the task posting its answer
  suggestPlaces: function (a) { return suggestPlaces(a[0], a[1], a[2], a[3]); },
  getSuggestions: function (a) { return getSuggestions(a[0], a[1]); },
  // Where to from any place name (Setup.js): Google Places when the page's own list doesn't know it
  findPlace: function (a) { return findPlace(a[0], a[1]); },
  suggestResult: function (a) { return suggestResult(a[0], a[1]); },
  // credits, the wallet and Apply now (Credits.js, tasks 19 to 21)
  getWallet: function (a) { return getWallet(a[0], a[1]); },
  buyCredits: function (a) { return buyCredits(a[0], a[1], a[2]); },
  giftCredits: function (a) { return giftCredits(a[0], a[1], a[2], a[3]); },
  applyNow: function (a) { return applyNow(a[0], a[1], a[2]); },
  setAutoApply: function (a) { return setAutoApply(a[0], a[1], a[2]); },
  // questions answered by Claude (Ask.js, task 12)
  askQuestion: function (a) { return askQuestion(a[0], a[1], a[2], a[3]); },
  // photos and files in the chat bar (Upload.js, task 30)
  uploadFile: function (a) { return uploadFile(a[0], a[1], a[2], a[3], a[4], a[5], a[6], a[7]); },
  confirmUpload: function (a) { return confirmUpload(a[0], a[1], a[2], a[3], a[4]); },
  dropUpload: function (a) { return dropUpload(a[0], a[1], a[2], a[3]); },
  cancelRequests: function (a) { return cancelRequests(a[0], a[1], a[2], a[3]); },
  // bookings by email and Show booking (Bookings.js, task 41); receiveBooking is for the Email Worker (shared secret)
  receiveBooking: function (a) { return receiveBooking(a[0], a[1], a[2], a[3], a[4], a[5]); },
  listBookings: function (a) { return listBookings(a[0], a[1], a[2]); },
  getBooking: function (a) { return getBooking(a[0], a[1], a[2], a[3]); },
  claimBooking: function (a) { return claimBooking(a[0], a[1], a[2]); },
  setBookingVisibility: function (a) { return setBookingVisibility(a[0], a[1], a[2], a[3]); },
  setBookingSettings: function (a) { return setBookingSettings(a[0], a[1], a[2], a[3], a[4]); },
  // a first draft (Draft.js, tasks 25b to 29)
  shareDraft: function (a) { return shareDraft(a[0], a[1]); },
  retryDraft: function (a) { return retryDraft(a[0], a[1]); },
  readPlan: function (a) { return readPlan(a[0], a[1]); },
  // My saved places and the Welcome back offer (Saves.js, task 43 part 2)
  mySaves: function (a) { return mySaves(a[0], a[1]); },
  markSave: function (a) { return markSave(a[0], a[1], a[2]); },
  // visa and entry in Good to know (Entry.js): passports and done ticks
  getEntry: function (a) { return getEntry(a[0], a[1]); },
  setEntry: function (a) { return setEntry(a[0], a[1], a[2], a[3], a[4]); }
};
var API_ERRORS = ['needpin', 'wrong', 'locked', 'setup', 'busy', 'empty', 'closed'];
// newer error codes are matched exactly (the message is the code), so a Google error that merely contains the word isn't hidden
var API_CODES = ['lockedlong', 'signin', 'nomember', 'notrips', 'demo', 'notorganiser', 'bademail', 'badcode', 'codeexpired', 'toomany', 'codelimit', 'badicon',
  'mailcap', 'taken', 'self', 'notemplate', 'badtrip', 'notallowed', 'creditsoff', 'badpeople', 'badname', 'toomanygroups', 'pintaken', 'badpin', 'inuse', 'nocredits', 'badpack', 'badgift', 'nothing', 'paysim', 'askoff', 'askfree', 'viewonly', 'onalready', 'sheetrow', 'notadmin', 'notstaff',
  'giftfree', 'toolong', 'signupbusy', 'askbusy', 'readoff', 'badfile', 'toobig', 'draft', 'draftoff', 'badvalue', 'suggestoff',
  'badcategory', 'takencategory', 'toomanycategories', 'nolayout', 'nosheet',
  'pkbad', 'pkexpired', 'pkunknown', 'pkcheck', 'pkmany'];  // credit abuse review 26 Nov 2026; expense categories 7 Dec 2026; passkeys 9 Dec 2026

function doPost(e) {
  var out, req = null;
  membersMemoClear_();  // a fresh copy of the Members tabs per request (Apps Script starts each one afresh anyway)
  try {
    req = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    var fn = API_FNS.hasOwnProperty(req.fn) ? API_FNS[req.fn] : null;
    // badcall means only "no such call": a newer page retries on it while the backend catches up (deploy order, 7 Dec 2026)
    if (!fn) throw new Error('badcall');
    var args = Array.isArray(req.args) ? req.args.slice(0, 8) : [];
    args = args.map(function (v, i) {
      // saved keys object for openTrip (3rd arg); everything else is a short string or number
      if (req.fn === 'openTrip' && i === 2) return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
      if (typeof v === 'boolean' || typeof v === 'number') return v;
      // invitePeople's who's who tags (4th arg): {email: traveller}, up to 20, short strings only
      if (req.fn === 'invitePeople' && i === 3) {
        var t = {};
        if (v && typeof v === 'object' && !Array.isArray(v)) Object.keys(v).slice(0, 20).forEach(function (k) { t[String(k).slice(0, 200)] = String(v[k] == null ? '' : v[k]).slice(0, 40); });
        return t;
      }
      // Cancel all open (cancelRequests, 4th arg): up to 50 row numbers
      if (req.fn === 'cancelRequests' && i === 3) return (Array.isArray(v) ? v : [v]).slice(0, 50).map(function (r) { return Math.floor(Number(r) || 0); });
      // Apply now's Choose… rows (3rd arg): up to 200 row numbers
      if (req.fn === 'applyNow' && i === 2) return Array.isArray(v) ? v.slice(0, 200).map(function (r) { return Math.floor(Number(r) || 0); }) : null;
      // the trip picture (setTripIcon, 3rd arg) is a small image data URL; one character over its cap and it is refused
      // a photo or file sent to be read (uploadFile, 6th arg) is base64; one character over its cap and it is refused
      if (req.fn === 'uploadFile' && i === 5) return String(v == null ? '' : v).slice(0, UPLOAD_DATA_MAX + 1);
      // a forwarded booking (receiveBooking): the email text (5th arg) and up to 4 attachments (6th arg)
      if (req.fn === 'receiveBooking' && i === 4) return String(v == null ? '' : v).slice(0, BOOKING_TEXT_MAX);
      if (req.fn === 'receiveBooking' && i === 5) return Array.isArray(v) ? v.slice(0, BOOKING_FILES_MAX).map(function (f) {
        f = f && typeof f === 'object' ? f : {};
        return { name: String(f.name || '').slice(0, 200), mime: String(f.mime || '').slice(0, 100), data: String(f.data || '').slice(0, UPLOAD_DATA_MAX + 1) };
      }) : [];
      // Start a trip with a first draft: the spec (2nd arg) may carry a pasted plan, and the 3rd arg is the uploaded plan
      if (req.fn === 'suggestResult' && i === 1) return String(v == null ? '' : v).slice(0, 6000);
      if (req.fn === 'createTrip' && i === 1) return String(v == null ? '' : v).slice(0, DRAFT_TEXT_MAX + 6000);
      if ((req.fn === 'createTrip' && i === 2) || (req.fn === 'readPlan' && i === 1)) return v && typeof v === 'object' && !Array.isArray(v) ?
        { name: String(v.name || '').slice(0, 200), mime: String(v.mime || '').slice(0, 120), data: String(v.data || '').slice(0, UPLOAD_DATA_MAX + 1) } : null;
      // the plan's booking codes for Show booking (listBookings, 3rd arg)
      if (req.fn === 'listBookings' && i === 2) return Array.isArray(v) ? v.slice(0, 40).map(function (c) { return String(c == null ? '' : c).slice(0, 40); }) : [];
      return String(v == null ? '' : v).slice(0, req.fn === 'setTripIcon' && i === 2 ? TRIP_ICON_MAX + 1 : 2000);
    });
    out = { ok: true, result: fn(args) };
  } catch (err) {
    var m = String(err && err.message || err);
    var code = API_CODES.indexOf(m) > -1 ? m : API_ERRORS.filter(function (c) { return m.indexOf(c) > -1; })[0];
    out = { ok: false, error: code || (m === 'badcall' ? 'badcall' : 'error') };
    // unexpected errors go to the Error log with a reference code the page can show
    if (!code && m !== 'badcall') {
      out.ref = logError_(err, { fn: req && req.fn, trip: req && Array.isArray(req.args) ? String(req.args[0] || '').slice(0, 64) : '',
        detail: (e && e.postData ? '' : '(no body) ') + (err && err.stack || '') });
    }
  }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

/**
 * The trip a Home Screen link opens, from the cache only (never reads the doc or sheet, never waits),
 * or null. Only the keys in the link count, exactly as openTrip checks them; the page then calls
 * openTrip in the background to bring it up to date.
 */
function preloadTrip_(boot) {
  try {
    var saved = {};
    Object.keys(boot.ks).forEach(function (k) { saved[k] = 'k:' + boot.ks[k]; });
    if (boot.trip && boot.k) saved[boot.trip] = 'k:' + boot.k;
    var json = openTrip(boot.trip || '', '', saved, 'cache');
    return json ? JSON.parse(json) : null;
  } catch (err) { return null; }
}

/** ks link parameter -> {tripKey: deviceKey}. Only shape-checked here; openTrip checks each key. */
function parseKs_(v) {
  var out = {};
  String(v || '').split(',').slice(0, MAX_SAVED).forEach(function (part) {
    var m = /^([A-Za-z0-9_.-]{1,64}):([A-Za-z0-9_-]{16,64})$/.exec(part.trim());
    if (m) out[m[1]] = m[2];
  });
  return out;
}

/**
 * Wrong-try counters for the PIN and key lockouts, with a fixed 10-minute window from the first miss (code review,
 * 6 Dec 2026). Before, every miss restarted the 10 minutes, so on the plain link everyone's occasional typos added up
 * through a busy day until PIN entry locked for everyone. Stored as "count|ends at" in the script cache.
 */
function failCount_(key) {
  var v = String(CacheService.getScriptCache().get(key) || '').split('|');
  return Number(v[1]) > Date.now() || v.length < 2 ? Number(v[0]) || 0 : 0;
}
function failAdd_(key) {
  var cache = CacheService.getScriptCache(), v = String(cache.get(key) || '').split('|');
  var n = Number(v[0]) || 0, until = Number(v[1]) || 0, now = Date.now();
  if (!(until > now)) { n = 0; until = now + LOCK_SECONDS * 1000; }
  cache.put(key, (n + 1) + '|' + until, Math.max(1, Math.ceil((until - now) / 1000)));
}

/**
 * Counts one try before it is checked, under the script lock, so tries sent at the same moment can't all slip in
 * before any of them is counted (code review, JY 7 Dec 2026). Returns the count with this try (1 to MAX_FAILS), or 0
 * when the window is used up (the try is refused and not counted). A try that turns out right is given back (failUndo_).
 */
function failTry_(key) {
  var lock = scriptLock_(10000);
  try {
    if (failCount_(key) >= MAX_FAILS) return 0;
    failAdd_(key);
    return failCount_(key);
  } finally { lock.releaseLock(); }
}
function failUndo_(key) {
  var lock = tryScriptLock_(10000);
  if (!lock) return;
  try {
    var cache = CacheService.getScriptCache(), v = String(cache.get(key) || '').split('|');
    var n = Number(v[0]) || 0, until = Number(v[1]) || 0, now = Date.now();
    if (n > 0 && until > now) cache.put(key, (n - 1) + '|' + until, Math.max(1, Math.ceil((until - now) / 1000)));
  } finally { lock.releaseLock(); }
}

/** Whether the counter is under a long lock (D1 Lockouts, or script property LOCK_<key> before task 62's switch). */
function longLocked_(key) {
  return lockoutUntil_(key) > 0;
}

/**
 * Called once when a wrong try uses up a 10-minute window. Counts the lockout; the LOCKOUTS_BEFORE_LONG-th within
 * 6 hours starts the long lock and emails the trip's organiser (or ADMIN_EMAIL for the plain link). Never throws.
 */
function lockedOut_(key, trip) {
  try {
    var cache = CacheService.getScriptCache(), ck = 'lockouts-' + key, v = String(cache.get(ck) || '').split('|');
    var n = Number(v[0]) || 0, until = Number(v[1]) || 0, now = Date.now();
    if (!(until > now)) { n = 0; until = now + 21600 * 1000; }
    n++;
    if (n < LOCKOUTS_BEFORE_LONG) { cache.put(ck, n + '|' + until, Math.max(1, Math.ceil((until - now) / 1000))); return; }
    var hours = trip ? LONG_LOCK_HOURS : ANY_LONG_LOCK_HOURS;
    // the pause is stored first: if that fails (D1 unreachable) the count stays, so the next lockout tries again
    lockoutSet_(key, now + hours * 3600 * 1000);
    cache.remove(ck);
    var admin = normEmail_(PropertiesService.getScriptProperties().getProperty('ADMIN_EMAIL'));
    var to = (trip && trip.organiser) || admin;
    if (!to) return;
    sendEmail_({ to: to, kind: 'lockout', trip: trip ? trip.key : '',
      subject: trip ? 'PIN entry for ' + trip.name + ' is paused for ' + hours + ' hours' : 'PIN entry on the plain app link is paused for ' + hours + ' hours',
      text: (trip ? 'Someone typed a wrong PIN for ' + trip.name : 'Someone typed wrong PINs on the plain app link (no trip named)') + ' ' +
        (MAX_FAILS * LOCKOUTS_BEFORE_LONG) + ' times in a few hours, so typing a PIN ' + (trip ? 'for this trip ' : '') + 'is paused for ' + hours + ' hours.\n\n' +
        'Phones that have already opened the trip, and people who sign in with their email, can still get in.' +
        (trip ? '\n\nIf this wasn\'t one of your travellers, think about moving the trip to email sign-in in Manage people, or changing its PIN.' : '') });
  } catch (err) { console.error('lockedOut: ' + err.message); }
}

/** The backend's own secret for Home Screen keys (script property KEY_SECRET), made the first time it is needed. */
var KEY_SECRET_ = null;
function keySecret_() {
  if (KEY_SECRET_) return KEY_SECRET_;
  var props = PropertiesService.getScriptProperties(), s = props.getProperty('KEY_SECRET');
  if (!s) {
    var lock = scriptLock_(20000);
    try {
      s = props.getProperty('KEY_SECRET');
      if (!s) { s = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, ''); props.setProperty('KEY_SECRET', s); }
    } finally { lock.releaseLock(); }
  }
  KEY_SECRET_ = s;
  return s;
}

/** Key that stands in for the PIN in a Home Screen link (32 characters). Changing the trip's PIN changes it. */
function deviceKey_(trip) {
  var raw = Utilities.computeHmacSha256Signature('jf-key|' + trip.key + '|' + String(trip.pin).trim(), keySecret_());
  return Utilities.base64EncodeWebSafe(raw).replace(/=+$/, '').slice(0, 32);
}

/** The old key (before 6 Dec 2026): a plain hash of the trip key and PIN, 24 characters. Only checked by keyOk_. */
function legacyKey_(trip) {
  var raw = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, 'trip-companion|' + trip.key + '|' + String(trip.pin).trim());
  return Utilities.base64EncodeWebSafe(raw).replace(/=+$/, '').slice(0, 24);
}

/**
 * Whether k is the trip's Home Screen key. A wrong key counts towards the trip's key lockout; once a trip has had
 * MAX_FAILS wrong keys in 10 minutes, old-style keys stop opening it for the rest of that time (new keys can't be
 * guessed, so they always work). trip.pin must be set (pinOpen_).
 */
function keyOk_(trip, k) {
  k = String(k || '');
  if (k.length === 32 && k === deviceKey_(trip)) return true;
  var fk = 'key-fails-' + trip.key;
  if (k.length === 24 && Utilities.formatDate(new Date(), 'UTC', 'yyyy-MM-dd') <= LEGACY_KEYS_UNTIL) {
    // an old-style key can be worked out from a PIN, so each one is counted before it is checked (failTry_)
    if (!failTry_(fk)) return false;
    if (k === legacyKey_(trip)) { failUndo_(fk); return true; }
    return false;
  }
  if (failCount_(fk) < MAX_FAILS) failAdd_(fk);
  return false;
}

/** Throws 'setup', 'locked' or 'wrong' unless cred is the trip's PIN or its Home Screen key ('k:<key>'). */
function checkAccess_(key, cred) {
  var trip = findTrip_(String(key || ''));
  if (!trip) {
    // a PIN or key for a trip that doesn't exist gets the same answer, delay and lockout as a wrong PIN for one that
    // does, so trip keys can't be checked by guessing (code review, JY 7 Dec 2026). Sign-ins still get 'setup'.
    var c1 = String(cred || '').trim();
    if (c1 && c1.indexOf('s:') !== 0 && c1 !== 'demo') {
      var fk1 = 'pin-fails-' + String(key || '').slice(0, 64);
      if (longLocked_(fk1)) throw new Error('lockedlong');
      if (c1.indexOf('k:') !== 0 && !failTry_(fk1)) throw new Error('locked');
      Utilities.sleep(700);
      throw new Error('wrong');
    }
    throw new Error('setup');
  }
  ACCESS = null;
  var c0 = String(cred || '').trim();
  if (c0.indexOf('s:') === 0) return sessionAccess_(trip, c0);  // signed in (Auth.js)
  if (c0 === 'demo') {
    if (!demoKey_() || trip.key !== demoKey_()) throw new Error('wrong');
    ACCESS = { kind: 'demo', trip: trip.key };
    return trip;
  }
  if (!pinOpen_(trip)) throw new Error('signin');
  var failKey = 'pin-fails-' + trip.key;
  var c = String(cred || '').trim();
  var isKey = c.indexOf('k:') === 0;
  // the PIN lockout stops typed PINs only: a Home Screen key has its own lockout (keyOk_), so someone trying PINs
  // can't lock out the phones that already hold the trip
  var tryN = 0;
  if (!isKey) {
    if (longLocked_(failKey)) throw new Error('lockedlong');
    tryN = failTry_(failKey);  // counted before it is checked, so tries sent at once can't slip past the limit
    if (!tryN) throw new Error('locked');
  }
  var ok = isKey ? keyOk_(trip, c.slice(2)) : c === String(trip.pin).trim();
  if (!ok) {
    // a wrong key counts towards the trip's separate key lockout (keyOk_), so a stale one never locks out PINs
    if (tryN === MAX_FAILS) lockedOut_(failKey, trip);
    Utilities.sleep(700);
    throw new Error('wrong');
  }
  if (tryN) failUndo_(failKey);
  ACCESS = { kind: isKey ? 'key' : 'pin', trip: trip.key };
  return trip;
}

/** Whether a trip can still be opened with its PIN or a Home Screen key: it has a PIN and hasn't moved to sign-in. */
function pinOpen_(trip) {
  return !!String(trip.pin || '').trim() && trip.access !== 'signin';
}

/** Trips whose saved key ('k:<key>') this device holds. saved is {tripKey: cred}. Never counts as a wrong PIN. */
function savedTrips_(trips, saved) {
  var out = [];
  if (!saved || typeof saved !== 'object') return out;
  var keys = Object.keys(saved).slice(0, MAX_SAVED);
  trips.forEach(function (t) {
    if (keys.indexOf(t.key) < 0 || !pinOpen_(t)) return;
    var c = String(saved[t.key] || '').trim();
    if (c.indexOf('k:') === 0 && keyOk_(t, c.slice(2))) out.push(t);
  });
  return out;
}

/** Finds the trip a PIN belongs to (plain link, no trip named). Wrong PINs count towards one shared lockout. */
function tripForPin_(trips, pin) {
  if (longLocked_('pin-fails-any')) throw new Error('lockedlong');
  var tryN = failTry_('pin-fails-any');
  if (!tryN) throw new Error('locked');
  var p = String(pin || '').trim();
  var hits = trips.filter(function (t) { return p && pinOpen_(t) && p === String(t.pin).trim(); });
  if (!hits.length) {
    if (tryN === MAX_FAILS) lockedOut_('pin-fails-any', null);
    Utilities.sleep(700);
    throw new Error('wrong');
  }
  failUndo_('pin-fails-any');
  return pickTrip_(hits);  // trips sharing a PIN: open the current or next one of them
}

/**
 * Called from the page. key: trip from the link ('' for the plain link). cred: a typed PIN or a
 * Home Screen key ('k:<key>'), or '' to use only saved keys. saved: {tripKey: 'k:<key>'} from this device.
 * Throws 'needpin' when a PIN is needed. Returns the trip data plus deviceKey and mine (the trips this
 * device may list: the ones its saved keys or this PIN unlock) with keys, {tripKey: deviceKey} for each.
 * Trips may share a PIN on purpose (same travellers): typing it unlocks all of them at once.
 * fast (newer pages): true may return the last good copy, flagged stale, so the page shows at once and
 * calls again with false for fresh data. 'cache' (doGet only) returns null instead of reading the files.
 */
function openTrip(key, cred, saved, fast, pick) {
  // pick: 'pick:<phone's date>' when the person chose this trip by hand (a trip card, an email link), else 'day:<date>'
  var pm = /^(pick|day):(\d{4}-\d\d-\d\d)$/.exec(String(pick || ''));
  var trips = getTrips_();
  if (!trips.length) throw new Error('setup');
  key = String(key || '');
  cred = String(cred || '').trim();
  ACCESS = null;
  var savedOk = savedTrips_(trips, saved);  // checked once per call, so a wrong key counts once
  var mine = savedOk.slice();
  var trip, session = null;
  if (cred === 'demo') trip = checkAccess_(key || demoKey_(), 'demo');
  else if (cred.indexOf('s:') === 0) {
    // signed in: open the trip asked for, else the current or next of this person's trips
    session = checkSession_(cred.slice(2));
    if (!session) throw new Error('signin');
    var theirs = myTripsFor_(session.email, true).map(function (x) { return findTrip_(x.key); }).filter(Boolean);
    // an open that isn't a pick by hand ('day:', from the app's own link or a cached copy): the trip this person
    // picked by hand today wins, on any phone or browser (a Home Screen app keeps its own storage, or loses it when
    // closed, so the phone alone can't tell); else the trip asked for; else the trip on now, else the next one
    if (pm && pm[1] === 'day') {
      var held0 = pickedToday_(session.email, pm[2]);
      if (held0 && (theirs.concat(mine)).some(function (t) { return t.key === held0; })) key = held0;
    }
    if (!key) { var first = pickTrip_(theirs); if (!first) throw new Error('notrips'); key = first.key; }
    try { trip = checkAccess_(key, cred); }
    catch (err) {
      // signed in, but not a member of this trip (a friend's trip shared by PIN only): open it with the key this
      // device saved for it, so a signed-in phone can try the session first for every trip (JY, 28 Nov 2026)
      var held = String(err && err.message) === 'nomember' && mine.filter(function (t) { return t.key === key; })[0];
      if (!held) throw err;
      trip = checkAccess_(key, String(saved[key]).trim());
    }
    theirs.forEach(function (t) { if (!mine.some(function (m) { return m.key === t.key; })) mine.push(t); });
  }
  else if (cred) { trip = key ? checkAccess_(key, cred) : tripForPin_(trips, cred); ACCESS = ACCESS || { kind: 'pin' }; }
  else {
    if (key) trip = mine.filter(function (t) { return t.key === key; })[0];
    else trip = pickTrip_(mine);
    if (!trip) throw new Error('needpin');
    ACCESS = { kind: 'key', trip: trip.key };
  }
  var typed = cred && cred.indexOf('k:') !== 0 && cred.indexOf('s:') !== 0 && cred !== 'demo';
  trips.forEach(function (t) {
    var add = t.key === trip.key || (typed && cred === String(t.pin).trim());
    if (add && !mine.some(function (m) { return m.key === t.key; })) mine.push(t);
  });
  mine.sort(function (a, b) { return a.start < b.start ? -1 : a.start > b.start ? 1 : 0; });
  if (session && pm && pm[1] === 'pick') savePick_(session.email, trip.key, pm[2]);
  if (fast !== 'cache') markOpened_(trip);  // warmUp keeps this trip fresh for the next day
  var data = getTripData_(trip, false, fast);
  if (!data) return null;
  if (!data.stale && fast !== 'cache') ensureInbox_(trip);
  accessInfo_(data, trip);
  if (ACCESS.kind === 'demo') mine = [trip];
  data.mine = mine.map(function (t) { return { key: t.key, name: t.name, start: t.start, end: t.end, place: t.place || '' }; });
  // Home Screen keys only for trips this device opened with a PIN or key (never for sign-in-only trips)
  data.keys = {};
  mine.forEach(function (t) {
    if (pinOpen_(t) && (savedOk.some(function (x) { return x.key === t.key; }) || (typed && cred === String(t.pin).trim()) || (t.key === trip.key && (ACCESS.kind === 'pin' || ACCESS.kind === 'key')))) data.keys[t.key] = deviceKey_(t);
  });
  return JSON.stringify(data);
}

/* The trip a signed-in person picked by hand today (JY, 5 Dec 2026). Kept on the server, per person, because a
 * Home Screen app keeps its own storage apart from the browser's (and can lose it when closed), so a pick made in
 * one wasn't seen by the other. One script property per person ('pick-<hash of the email>' = '<trip key>|<phone's
 * date>'), overwritten by the next pick; the email itself is not stored. */
function pickKey_(email) { return 'pick-' + tokenHash_('pick|' + normEmail_(email)); }
function pickedToday_(email, day) {
  var v = String(PropertiesService.getScriptProperties().getProperty(pickKey_(email)) || '').split('|');
  return v.length === 2 && v[1] === day ? v[0] : '';
}
function savePick_(email, key, day) {
  var p = PropertiesService.getScriptProperties(), k = pickKey_(email), v = key + '|' + day;
  try { if (p.getProperty(k) !== v) p.setProperty(k, v); } catch (err) { /* remembering the pick is optional */ }
}

/** Older pages (before 11 Nov 2026) call this; same check as before. */
function unlock(key, pin) {
  var trip = checkAccess_(key, pin);
  var data = getTripData_(trip, false);
  accessInfo_(data, trip);
  return JSON.stringify(data);
}

/**
 * Adds who is looking to a trip answer (never cached): deviceKey for PIN and key opens only (a signed-in or demo open
 * must never hand out the PIN's Home Screen key), me {email, name, role} when signed in, demo when it's the demo trip,
 * and how the trip is opened (access: 'pin' or 'signin').
 */
function accessInfo_(data, trip) {
  var a = ACCESS || {};
  // a private first draft (Draft.js) is only for its organiser until they share it
  if (tripDraft_(trip) === 'private') {
    if (!(a.kind === 'session' && a.role === 'Organiser')) throw new Error('draft');
    data.draft = 'private';
  }
  if (a.kind === 'pin' || a.kind === 'key') data.deviceKey = deviceKey_(trip);
  if (a.kind === 'session' && !a.name && a.role !== 'Viewer') {
    try { a.name = autoName_(trip, a.email, travellerNames_(trip, data)); }
    catch (err) { logError_(err, { fn: 'autoName', trip: trip.key }); }
  }
  if (a.kind === 'session') data.me = { email: a.email, name: a.name || '', role: a.role || 'Can edit' };
  if (a.kind === 'session' && a.role === 'Viewer') {  // viewers aren't travelling: the plan and who's coming, no money
    data.travellers = ((data.expenses && data.expenses.by_person) || []).map(function (p) { return p.name; });
    delete data.expenses;
  }
  if (a.kind === 'demo') data.demo = true;
  if (a.kind === 'session' && creditsOn_()) data.credits = true;  // wallet and Apply now (Credits.js)
  if (a.kind !== 'demo' && askOn_()) data.ask = true;  // Ask Claude in the chat bar (Ask.js)
  data.access = pinOpen_(trip) ? 'pin' : 'signin';
}

/** Pull-to-refresh: same check as unlock, but always reads the doc and sheet afresh. */
function refreshTrip(key, pin) {
  var trip = checkAccess_(key, pin);
  markOpened_(trip);
  var data = getTripData_(trip, true);
  accessInfo_(data, trip);
  return JSON.stringify(data);
}

/** A gzip+base64 cache entry back to an object, or null. */
function unzipCached_(hit) {
  if (!hit) return null;
  try {
    return JSON.parse(Utilities.ungzip(Utilities.newBlob(Utilities.base64Decode(hit), 'application/x-gzip')).getDataAsString());
  } catch (err) { return null; }
}

/**
 * Trip data from the doc and sheet. Cached 60 s; a last good copy is kept 6 h.
 * fresh: skip the cache. fast: true may return the last good copy (data.stale = true);
 * 'cache' returns null rather than reading the files.
 */
function getTripData_(trip, fresh, fast) {
  var cache = CacheService.getScriptCache();
  var cacheKey = 'trip-data-gz-' + trip.key, lastKey = 'trip-data-last-' + trip.key;
  if (!fresh) {
    var hits = fast ? cache.getAll([cacheKey, lastKey]) : { };
    if (!fast) hits[cacheKey] = cache.get(cacheKey);
    var hit = unzipCached_(hits[cacheKey]);
    if (hit) return hit;
    if (fast) {
      hit = unzipCached_(hits[lastKey]);
      if (hit) { hit.stale = true; return hit; }
    }
    if (fast === 'cache') return null;
  }
  var doc = Docs.Documents.get(trip.doc, { includeTabsContent: true });
  // Sheets advanced service: works with read-only access (SpreadsheetApp needs full edit access)
  // Expenses to AH: the split columns too (classic: Share and Owes per traveller; open: Split between), so each
  // expense's split can be shown (expense audit, 6 Dec 2026). Open sheets also send the People tab's default shares.
  var open = sheetLayout_(trip.sheet).open;
  var res = Sheets.Spreadsheets.Values.batchGet(trip.sheet, {
    ranges: ['Summary!A1:O400', 'Settlement!A1:N400', 'Expenses!A1:AH500'].concat(open ? ['People!A1:D' + (PEOPLE_OPEN_FIRST + PEOPLE_OPEN_MAX)] : []),  // open sheets list everyone, so Summary and Settlement can run long
    valueRenderOption: 'FORMATTED_VALUE'
  });
  function vals(i) { return (res.valueRanges[i] && res.valueRanges[i].values) || []; }
  var data = buildTripData(doc, vals(0), vals(1), vals(2), open ? vals(3) : null);
  data.mode = 'live';
  // never the doc or sheet ids: the page doesn't need them, and viewers and the demo shouldn't get them (6 Dec 2026)
  data.meta = { key: trip.key, name: trip.name, tz: trip.tz, place: trip.place, start: trip.start, end: trip.end };
  addChanges_(trip, data);  // changes since this morning (Changes.js); never fails the read
  try {
    var gz = Utilities.base64Encode(Utilities.gzip(Utilities.newBlob(JSON.stringify(data), 'application/json')).getBytes());
    if (gz.length < 95000) { cache.put(cacheKey, gz, CACHE_SECONDS); cache.put(lastKey, gz, LAST_GOOD_SECONDS); }
  } catch (err) { /* caching is optional */ }
  return data;
}

/* ---------- Inbox: trip members send expenses and requests; Claude applies them when someone taps Apply now ----------
 * Each trip gets its own "<name> Trip Inbox" spreadsheet, created by this script the first time the trip
 * is opened (or on the first message), and moved straight into the trip's own Drive folder (the folder
 * of the trip's itinerary doc, see fileBeside_). The script only ever writes to sheets it created itself;
 * the itinerary doc and expense sheet are only read. Its id is kept in script property INBOX_<key>.
 * Columns: Time | From | Message | Status | Reply | Done at | Re. Status starts as "Waiting".
 * Status: Waiting, Done, Pending (Claude asks a question in Reply), Skipped, Voting (a group vote is open, see
 * Votes.js; Apply now leaves it alone), Asking (a question for Claude, Ask.js; only the question task takes it). Reply is left empty
 * unless a question is needed. Re holds the row number of the Pending message an answer replies to.
 */
var INBOX_RANGE = 'Inbox!A1:H';  // H: Attachment (a photo or file's Drive link, Upload.js)

/** True on the test backend (script property APP_ENV = test). The live backend leaves APP_ENV unset. */
function isTest_() {
  return String(PropertiesService.getScriptProperties().getProperty('APP_ENV') || '').trim().toLowerCase() === 'test';
}

/** Inbox title. Live: "<Trip> Trip Inbox", which the scheduled inbox run looks for. The test backend's inboxes
 * start with "TEST" and never end in "Trip Inbox", so that run never picks them up. */
function inboxTitle_(trip) {
  return isTest_() ? 'TEST ' + trip.name.replace(/^TEST\s+/i, '') + ' Inbox (beta)' : trip.name + ' Trip Inbox';
}

/**
 * The trip's inbox: a spreadsheet id, or 'd1:<trip key>' once the project keeps inboxes in D1 (DATA_STORE_INBOX = d1,
 * task 63, Store.js). Every read and write goes through inboxRows_, inboxAppend_ and inboxSet_, which take either.
 */
function inboxId_(trip, create) {
  if (d1InboxOn_()) return INBOX_D1 + trip.key;
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty('INBOX_' + trip.key);
  if (id || !create) return id;
  var lock = scriptLock_(20000);
  try {
    id = props.getProperty('INBOX_' + trip.key);
    if (id) return id;
    var ss = Sheets.Spreadsheets.create({
      properties: { title: inboxTitle_(trip), timeZone: trip.tz },
      sheets: [{ properties: { title: 'Inbox', gridProperties: { frozenRowCount: 1 } } }]
    });
    id = ss.spreadsheetId;
    Sheets.Spreadsheets.Values.update({ values: [['Time', 'From', 'Message', 'Status', 'Reply', 'Done at', 'Re']] },
      id, 'Inbox!A1:G1', { valueInputOption: 'RAW' });
    props.setProperty('INBOX_' + trip.key, id);
    fileBeside_(id, trip.doc || trip.sheet);  // into the trip's own folder, next to its itinerary doc
    return id;
  } finally { lock.releaseLock(); }
}

var INBOX_D1 = 'd1:';
/** The trip key of a D1 inbox id ('d1:<key>'), or '' for a spreadsheet. */
function inboxD1Trip_(id) { id = String(id || ''); return id.indexOf(INBOX_D1) === 0 ? id.slice(INBOX_D1.length) : ''; }

function inboxRows_(id) {
  var t = inboxD1Trip_(id);
  if (t) return bridge_('inboxRows', { trip: t }).rows || [];
  var res = Sheets.Spreadsheets.Values.get(id, INBOX_RANGE, { valueRenderOption: 'FORMATTED_VALUE' });
  var rows = (res.values || []).slice(1);
  return rows.map(function (r, i) {
    return { row: i + 2, time: r[0] || '', from: r[1] || '', text: r[2] || '', status: r[3] || 'Waiting', reply: r[4] || '', done: r[5] || '', re: Number(r[6]) || 0, file: r[7] || '' };
  }).filter(function (m) { return m.text; });
}

/**
 * How a Claude task finds the trip's inbox, for its start message. A spreadsheet: "Inbox spreadsheet id: <id>." as
 * before. In D1 (task 63): the task route (worker/src/task.ts) and a pass for this run only, which reaches this trip's
 * inbox and files and nothing else. kind: apply, expense, ask or draft. Throws if the pass can't be made (the run then
 * fails to start, and is refunded, like any other start failure).
 */
function taskInboxText_(trip, id, kind, run, rows) {
  if (!inboxD1Trip_(id)) return 'Inbox spreadsheet id: ' + id + '.';
  var pass = bridge_('taskPass', { trip: trip.key, kind: kind, run: String(run || ''), rows: rows || [] }).pass;
  var url = bridgeUrl_().replace(/\/bridge$/, '/task');
  return 'Inbox: in the app (no spreadsheet). Read and write it only through ' + url + ' with the header "Authorization: Bearer ' + pass + '" ' +
    '(GET ?op=inbox reads the rows; GET ?op=file&row=<row>&n=<n> fetches a file; POST JSON {"op":"set","row":<row>,"status":…,"reply":…,"done":…} ' +
    'writes one row). The pass works for this trip only, for 6 hours.';
}

/** The inbox sheet's column for each value inboxAppend_ and inboxSet_ take. */
var INBOX_COLS = { time: 'A', from: 'B', text: 'C', status: 'D', reply: 'E', done: 'F', re: 'G', file: 'H' };

/**
 * Adds one message to the trip's inbox: vals {time, from, text, status, reply, done, re, file}. Returns its row number.
 * On a sheet it appends A:G (A:H with a file, adding the Attachment header first) as before; in D1 the row gets the
 * trip's next number. Call with the script lock held where the caller needs the number to be its own.
 */
function inboxAppend_(id, vals) {
  var t = inboxD1Trip_(id);
  var v = { time: vals.time || '', from: vals.from || '', text: vals.text || '', status: vals.status || 'Waiting', reply: vals.reply || '',
    done: vals.done || '', re: vals.re || '' };
  if (vals.file) v.file = vals.file;
  if (t) return Number((bridge_('inboxAppend', { trip: t, rows: [v] }).rows || [])[0]) || '';
  if (v.file) ensureAttachHead_(id);
  var line = [v.time, v.from, v.text, v.status, v.reply, v.done, v.re];
  if (v.file) line.push(v.file);
  // a leading = + - @ would be read as a formula; RAW input keeps it as text anyway
  var res = Sheets.Spreadsheets.Values.append({ values: [line] }, id, v.file ? 'Inbox!A:H' : 'Inbox!A:G',
    { valueInputOption: 'RAW', insertDataOption: 'INSERT_ROWS' });
  var m = /![A-Z]+(\d+)/.exec((res && res.updates && res.updates.updatedRange) || '');
  if (m) return Number(m[1]);
  var rows = inboxRows_(id);
  return rows.length ? rows[rows.length - 1].row : '';
}

/**
 * Writes some cells of one inbox row: vals by inboxAppend_'s names (status, reply, done, text, from, file). onlyIf
 * (optional): statuses, any case, the row must still have, or nothing is written. Returns true when written. Never
 * touches another row or cell.
 */
function inboxSet_(id, row, vals, onlyIf) {
  row = Number(row);
  if (!id || !(row >= 2)) return false;
  var t = inboxD1Trip_(id);
  if (t) return (bridge_('inboxSet', { trip: t, row: row, values: vals, onlyIf: onlyIf || undefined }).changes || 0) > 0;
  if (onlyIf) {
    var cur = String(((Sheets.Spreadsheets.Values.get(id, 'Inbox!D' + row + ':D' + row).values || [[]])[0] || [])[0] || 'Waiting').trim().toLowerCase();
    if (onlyIf.map(function (s) { return String(s).toLowerCase(); }).indexOf(cur) < 0) return false;
  }
  var data = Object.keys(vals).filter(function (k) { return INBOX_COLS[k]; }).map(function (k) {
    return { range: 'Inbox!' + INBOX_COLS[k] + row, values: [[vals[k] == null ? '' : vals[k]]] };
  });
  if (!data.length) return false;
  if (vals.file) ensureAttachHead_(id);
  Sheets.Spreadsheets.Values.batchUpdate({ valueInputOption: 'RAW', data: data }, id);
  return true;
}

/** Latest inbox messages for the app (newest last), without other people's questions (inboxFor_, Ask.js).
 * me is the name this phone sends under (people who opened the trip with its PIN); a signed-in member's own name wins. */
function getInbox(key, cred, me) {
  var trip = checkAccess_(key, cred);
  var id = inboxId_(trip, false);
  if (!id) return '[]';
  var rows = draftInboxHook_(trip, id, inboxRows_(id));  // a finished first draft is written into the doc (Draft.js)
  retryAsks_(trip, id, rows);  // a question nobody has answered for a while gets the task started again (Ask.js)
  return JSON.stringify(inboxFor_(trip, rows, me));
}

/** Adds one message. from must be a traveller name the app offered; text up to 1500 characters.
 * re (optional) is the row of a Pending message this one answers. */
var MSG_MAX = 500;  // longest request or question, in characters (was 1500 until 26 Nov 2026)

function postInbox(key, cred, from, text, re) {
  var trip = checkAccess_(key, cred);
  from = String(writeAs_(from) || '').replace(/\s+/g, ' ').trim().slice(0, 40);
  text = String(text || '').trim();
  if (!from || !text) throw new Error('empty');
  // one request is one change (credit abuse review, JY 26 Nov 2026); the page's "Urgent: " flag doesn't count
  if (text.replace(/^urgent:\s*/i, '').length > MSG_MAX) throw new Error('toolong');
  var cache = CacheService.getScriptCache(), rk = 'inbox-rate-' + trip.key;
  var n = Number(cache.get(rk) || 0);
  if (n >= 60) throw new Error('busy');
  cache.put(rk, String(n + 1), 600);
  var id = inboxId_(trip, true);
  re = Math.floor(Number(re) || 0);
  if (re < 2 || re > 100000) re = '';
  // a Google Maps link can't be opened by the planning task, so name the place it points to (JY 27 Nov 2026)
  var place = mapsPlace_(text, trip);
  if (place) text += '\nMaps link: ' + place;
  var g = place && placeFacts_(place, trip.tz);  // rating, hours and address from Google, when PLACES_API_KEY is set
  if (g) text += '\nGoogle: ' + g;
  var now = Utilities.formatDate(new Date(), trip.tz, 'yyyy-MM-dd HH:mm');
  inboxAppend_(id, { time: now, from: from, text: text, status: 'Waiting', re: re });
  var rows = inboxRows_(id);
  // the 15th waiting request starts a run for whoever switched auto-apply on (Credits.js); it reuses the rows just
  // read, and only a run that starts makes the inbox worth reading again
  if (autoApply_(trip, id, rows)) rows = inboxRows_(id);
  return JSON.stringify(inboxFor_(trip, rows, from));
}

/** The place a Google Maps link in a message points to, as "Name (lat, lng)", or '' when there is none or it can't be
 * worked out. Short links (maps.app.goo.gl) are followed, a few hops at most and only to Google, without opening the
 * page itself; the place's name and spot are in the long link's path. Never fails the send. */
var MAPS_RE = /https:\/\/(?:maps\.app\.goo\.gl|goo\.gl\/maps|(?:www\.|maps\.)?google\.[a-z.]+\/maps)[^\s<>"']*/i;
function mapsPlace_(text, trip) {
  var m = MAPS_RE.exec(String(text || ''));
  if (!m) return '';
  var url = m[0].replace(/[).,!?;:]+$/, ''), seen = [];
  try {
    for (var hop = 0; hop < 5; hop++) {
      var short = /^https:\/\/(maps\.app\.goo\.gl|goo\.gl)\//i.test(url), got = mapsFromUrl_(url);
      if (got && !short) return got;
      var res = UrlFetchApp.fetch(url, { followRedirects: false, muteHttpExceptions: true, headers: { 'Accept-Language': 'en' } });
      var code = res.getResponseCode(), h = res.getHeaders() || {}, loc = h.Location || h.location || '';
      seen.push(code + ' ' + url.slice(0, 200));
      if (code >= 300 && code < 400 && loc) {
        if (!/^https:\/\/([a-z0-9-]+\.)*(google\.[a-z.]+|goo\.gl)\//i.test(loc)) break;
        url = loc;
        continue;
      }
      if (code >= 300 && code < 400) seen.push('no Location; headers: ' + Object.keys(h).join(', ').slice(0, 300));
      // no redirect: the page itself names the place (og:title "Name · Address") and its spot
      if (code === 200) { got = mapsFromHtml_(res.getContentText()); if (got) return got; }
      break;
    }
  } catch (e) { seen.push('error ' + e.message); }
  // last try: let Apps Script follow the redirects itself and read the page it lands on (seen 27 Nov 2026: a 302 from
  // maps.app.goo.gl came back to Apps Script with no Location header)
  try {
    var page = UrlFetchApp.fetch(m[0].replace(/[).,!?;:]+$/, ''), { muteHttpExceptions: true, headers: { 'Accept-Language': 'en' } });
    var html = page.getContentText(), got2 = mapsFromHtml_(html);
    if (!got2) { var inner = /https:\/\/www\.google\.[a-z.]+\/maps\/place\/[^"'\s\\<>]+/i.exec(html); got2 = inner ? mapsFromUrl_(inner[0]) : ''; }
    if (got2) return got2;
    seen.push('followed: ' + page.getResponseCode() + ' ' + html.slice(0, 300).replace(/\s+/g, ' '));
  } catch (e3) { seen.push('followed error ' + e3.message); }
  // nothing found: note what Google answered, so a link that doesn't work can be looked into (Error log)
  try { logError_(new Error('Maps link not resolved'), { fn: 'mapsPlace', trip: trip && trip.key, detail: seen.concat(['last ' + url.slice(0, 300)]).join('\n') }); } catch (e2) {}
  return '';
}
/** The place and spot from a Google Maps page: og:title / itemprop name ("Bé Ni 2 · 228 Võ Nguyên Giáp, …") and the
 * map centre (center=lat%2Clng in og:image, or @lat,lng). */
function mapsFromHtml_(html) {
  html = String(html || '').slice(0, 400000).replace(/&amp;/g, '&');
  // the page's preview link carries the place as q= ("Bé Ni 2, 228 Võ Nguyên Giáp, …", seen on live 27 Nov 2026)
  var pv = /\/maps\/preview\/place\?[^"'\s<>]+/i.exec(html);
  if (pv) { var fromPv = mapsFromUrl_('https://www.google.com' + pv[0]); if (fromPv && !/^-?\d/.test(fromPv)) return fromPv; }
  var t = /<meta[^>]+(?:property="og:title"|itemprop="name")[^>]*content="([^"]+)"/i.exec(html) || /<meta[^>]+content="([^"]+)"[^>]*(?:property="og:title"|itemprop="name")/i.exec(html);
  var name = t ? t[1].replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"').split(' · ')[0].trim() : '';
  if (/^google maps$/i.test(name)) name = '';
  var at = /center=(-?\d+\.\d+)(?:%2C|,)(-?\d+\.\d+)/i.exec(html) || /@(-?\d+\.\d+),(-?\d+\.\d+)/.exec(html);
  name = name.replace(/[\r\n<>]/g, ' ').slice(0, 120);
  var spot = at ? (+at[1]).toFixed(5) + ', ' + (+at[2]).toFixed(5) : '';
  return name ? name + (spot ? ' (' + spot + ')' : '') : '';
}
function mapsFromUrl_(url) {
  var name = '', q = /[?&](?:q|query)=([^&#]+)/.exec(url), p = /\/maps\/(?:place|search)\/([^\/?#@]+)/.exec(url);
  try { name = decodeURIComponent(((p && p[1]) || (q && q[1]) || '').replace(/\+/g, ' ')).trim(); } catch (e) { name = ''; }
  var at = /@(-?\d+\.\d+),(-?\d+\.\d+)/.exec(url) || /!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/.exec(url);
  if (/^-?\d+\.\d+,\s*-?\d+\.\d+$/.test(name)) { if (!at) at = [0].concat(name.split(/,\s*/)); name = ''; }
  name = name.replace(/[\r\n<>]/g, ' ').slice(0, 120);
  var spot = at ? (+at[1]).toFixed(5) + ', ' + (+at[2]).toFixed(5) : '';
  return name ? name + (spot ? ' (' + spot + ')' : '') : spot;
}

/** Google's rating, opening hours and address for the place a Maps link names ("Name (lat, lng)"), from the Places API
 * (Text Search, one place). Off unless the PLACES_API_KEY script property is set. Guardrails against over-use (JY 27 Nov
 * 2026): only for messages with a Maps link, one call per message, the same place is reused from cache for 6 hours, and
 * at most PLACES_DAILY_MAX calls a day across all trips (default 30), counted in script properties. The key should also
 * be limited to the Places API with a daily quota in Google Cloud. Never fails the send: '' when off, over the cap or
 * anything goes wrong. */
function placeFacts_(place, tz) {
  var props = PropertiesService.getScriptProperties(), key = String(props.getProperty('PLACES_API_KEY') || '').trim();
  if (!key) return '';
  var m = /^(.*?)\s*\((-?\d+\.\d+), (-?\d+\.\d+)\)$/.exec(place), name = m ? m[1] : place;
  if (!name || /^-?\d+\.\d+, -?\d+\.\d+$/.test(name)) return '';
  var cache = CacheService.getScriptCache(), ck = 'place-' + Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, place));
  var hit = cache.get(ck);
  if (hit !== null) return hit;
  var lock = null;
  try {
    lock = scriptLock_(5000);
    var day = Utilities.formatDate(new Date(), tz || 'Asia/Singapore', 'yyyy-MM-dd'), c = String(props.getProperty('PLACES_COUNT') || '').split('|');
    var n = c[0] === day ? Number(c[1]) || 0 : 0, max = Number(props.getProperty('PLACES_DAILY_MAX')) || 30;
    if (n >= max) return '';
    props.setProperty('PLACES_COUNT', day + '|' + (n + 1));
  } catch (e) { return ''; } finally { if (lock) lock.releaseLock(); }
  var out = '';
  try {
    var body = { textQuery: name, maxResultCount: 1 };
    if (m) body.locationBias = { circle: { center: { latitude: +m[2], longitude: +m[3] }, radius: 300 } };
    var res = UrlFetchApp.fetch('https://places.googleapis.com/v1/places:searchText', {
      method: 'post', contentType: 'application/json', payload: JSON.stringify(body), muteHttpExceptions: true,
      headers: { 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': 'places.displayName,places.rating,places.userRatingCount,places.regularOpeningHours.weekdayDescriptions,places.formattedAddress' }
    });
    if (res.getResponseCode() !== 200) { console.error('Places ' + res.getResponseCode()); return ''; }
    var pl = ((JSON.parse(res.getContentText()) || {}).places || [])[0];
    if (pl) out = placeText_(pl);
  } catch (e) { console.error('Places: ' + e.message); return ''; }
  cache.put(ck, out, 21600);
  return out;
}
/** "4.8 (14,980 reviews). Hours: daily 10:00 AM – 10:00 PM. Address: …", at most 400 characters */
function placeText_(pl) {
  var bits = [];
  if (pl.rating) bits.push(pl.rating + (pl.userRatingCount ? ' (' + Number(pl.userRatingCount).toLocaleString('en-US') + ' reviews)' : ''));
  var wd = ((pl.regularOpeningHours || {}).weekdayDescriptions || []).map(String);
  if (wd.length) {
    var times = wd.map(function (d) { return d.replace(/^[^:]+:\s*/, ''); });
    bits.push('Hours: ' + (times.every(function (t) { return t === times[0]; }) ? 'daily ' + times[0] : wd.join('; ')));
  }
  if (pl.formattedAddress) bits.push('Address: ' + pl.formattedAddress);
  return bits.join('. ').replace(/[\r\n<>]/g, ' ').replace(/[\u202f\u2009]/g, ' ').slice(0, 400);
}

/** Creates the trip's inbox the first time the trip is opened, so new trips need no setup step. Never fails the open. */
function ensureInbox_(trip) {
  try { inboxId_(trip, true); } catch (err) { console.error('Inbox for ' + trip.key + ': ' + err.message); }
}

/** Optional: creates every trip's inbox now and logs the links (trips also get one automatically when first opened).
 * Also moves any inbox that isn't in its trip's folder (e.g. one made before 22 Nov 2026) there. Never edits an inbox. */
function setupInboxes() {
  getTrips_(true).forEach(function (t) {
    var id = inboxId_(t, true);
    if (inboxD1Trip_(id)) return;  // inboxes are in D1 (task 63): nothing to make or move
    var moved = fileBeside_(id, t.doc || t.sheet);
    Logger.log('%s inbox: https://docs.google.com/spreadsheets/d/%s/edit%s', t.key, id, moved ? ' (moved into the trip folder)' : '');
  });
}

/**
 * Moves a spreadsheet this script created (an inbox, the Members sheet) into the folder that holds another
 * file: the trip's itinerary doc for an inbox, the Trips sheet for the Members sheet. That way every trip's
 * files sit together in its "YY-MM Destination" folder with no setup step and no trip-specific code.
 * Needs the drive scope (drive.file can't see the trip folders). Only moves; never copies, edits or shares.
 * Never throws: if anything fails the sheet just stays where it is and the app works as before.
 * Returns true if it moved the file.
 */
function fileBeside_(id, besideId) {
  if (!id || !besideId) return false;
  try {
    var parents = DriveApp.getFileById(besideId).getParents();
    if (!parents.hasNext()) return false;
    var folder = parents.next();
    var file = DriveApp.getFileById(id), cur = file.getParents();
    while (cur.hasNext()) { if (cur.next().getId() === folder.getId()) return false; }
    file.moveTo(folder);
    return true;
  } catch (err) {
    console.error('Could not move ' + id + ' beside ' + besideId + ': ' + err.message);
    return false;
  }
}

/**
 * Optional time-driven trigger (Triggers > Add trigger > warmUp > Time-driven > every 10 minutes).
 * Re-reads the trips that are on now or start within 14 days and that someone opened in the last day (markOpened_),
 * at most WARM_MAX of them, trips on now first, so the app finds fresh data in the cache and Google keeps the script
 * warm. Before 7 Dec 2026 it re-read every such trip, which with many trips would run into Google's 90 minutes a day
 * of trigger run time. Only reads; never writes to any trip file.
 */
var WARM_MAX = 15;
var OPENED_SECONDS = 86400;
function markOpened_(trip) {
  try { CacheService.getScriptCache().put('opened-' + trip.key, '1', OPENED_SECONDS); } catch (err) { /* optional */ }
}
function warmUp() {
  var trips = getTrips_(true), now = new Date();
  // add new organisers to the Members sheet, at most every 6 hours, and only once that sheet exists (setupMembers)
  var cache = CacheService.getScriptCache();
  if (membersId_(false) && !cache.get('organisers-seeded')) {
    try { seedOrganisers_(); cache.put('organisers-seeded', '1', 21600); } catch (err) { console.error('seedOrganisers: ' + err.message); }
  }
  var opened = trips.length ? cache.getAll(trips.map(function (t) { return 'opened-' + t.key; })) : {};
  var due = trips.filter(function (t) {
    var today = Utilities.formatDate(now, t.tz, 'yyyy-MM-dd');
    var soon = Utilities.formatDate(new Date(now.getTime() + 14 * 86400000), t.tz, 'yyyy-MM-dd');
    t.onNow = t.start <= today && today <= t.end;
    return t.end >= today && t.start <= soon && opened['opened-' + t.key];
  });
  due.sort(function (a, b) { return (b.onNow ? 1 : 0) - (a.onNow ? 1 : 0) || (a.start < b.start ? -1 : a.start > b.start ? 1 : 0); });
  due.slice(0, WARM_MAX).forEach(function (t) {
    try { getTripData_(t, true); } catch (err) { console.error('warmUp ' + t.key + ': ' + err.message); }
  });
}

/** Run this from the editor to check every trip's files and settings. */
function testRead() {
  var sheetId = PropertiesService.getScriptProperties().getProperty('TRIPS_SHEET') || TRIPS_SHEET_ID;
  if (sheetId) {
    try { Logger.log('Trips sheet: %s trip(s) with a PIN', sheetTrips_(sheetId).length); }
    catch (err) { Logger.log('Trips sheet: FAILED %s', err.message); }
  }
  var trips = getTrips_(true);
  if (!trips.length) Logger.log('No trips set up. Add a row (with a PIN) to the Trips sheet.');
  var seen = {};
  trips.forEach(function (t) {
    var p = String(t.pin).trim();
    if (seen[p]) Logger.log('Note: %s and %s share a PIN, so that PIN unlocks both.', seen[p], t.key);
    seen[p] = t.key;
  });
  trips.forEach(function (t) {
    try {
      var d = getTripData_(t, true);
      var stops = d.plan.days.reduce(function (a, x) { return a + x.items.length; }, 0);
      Logger.log('%s (%s): days=%s stops=%s todo=%s expenses=%s total=%s',
        t.key, t.name, d.plan.days.length, stops, d.trip.todo.length, d.expenses.count, d.expenses.total_spend);
    } catch (err) {
      Logger.log('%s: FAILED %s', t.key, err.message);
    }
  });
}
