/**
 * Trip setup engine (upgrade task 24). One server function makes a whole new trip, for any trip, with no
 * trip-specific code:
 *   1. a trip folder "YY-MM Destination" inside the Just Follow Trips folder (JY, 22 Nov 2026: new organisers' trips
 *      live in their own folder, never in "02 Holiday Itineraries")
 *   2. the itinerary doc in the Kansai Itinerary V2 layout (title, intro, "Daily Schedule", one "11 November 2026
 *      Wednesday" heading and 3-column Time | Activity / Details | Notes & Logistics table per day, "Back-up Food List"),
 *      with placeholders where nothing is known yet
 *   3. the expense sheet, copied from a blank template that has the Kansai layout (Expenses, Summary, Settlement and
 *      Setup tabs with the same columns and formulas, and no entries), with this trip's travellers, currency and dates
 *   4. a registration row on the Members sheet's "Trips" tab (never the private Trips sheet) and an Organiser row
 *
 * Script properties:
 *   NEW_TRIPS_FOLDER  the "02 Holiday Itineraries / 00 Just Follow / 02 User Trips" folder's id (if not set, the script
 *                     makes a "Just Follow Trips" folder in My Drive on first use,
 *                     or "TEST Just Follow Trips" on the test backend)
 *   TEMPLATE_SHEET    the blank expense sheet template's id (required: 'notemplate' until it is set)
 *
 * The doc is written as HTML and converted by Drive, so its headings are real Heading 1/2/3 paragraphs and its days
 * are real tables, which is exactly what Parser.js reads. Nothing here opens, copies or writes any existing trip file.
 */
var SETUP_MAX_DAYS = 31;
var SETUP_MAX_TRAVELLERS = 7;  // a classic expense template has 7 traveller slots (Setup!B6:B12); an open one has no set limit (People.js)
var MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

function setupFolder_() {
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty('NEW_TRIPS_FOLDER');
  if (id) return DriveApp.getFolderById(id);
  var f = DriveApp.createFolder((isTest_() ? 'TEST ' : '') + 'Just Follow Trips');
  props.setProperty('NEW_TRIPS_FOLDER', f.getId());
  return f;
}

function esc_(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }

/** Every date from start to end (YYYY-MM-DD), as [{iso, heading: '11 November 2026 Wednesday', short: '11 Nov'}]. */
function tripDays_(start, end) {
  var out = [], d = new Date(start + 'T12:00:00Z'), last = new Date(end + 'T12:00:00Z');
  while (d <= last && out.length < SETUP_MAX_DAYS) {
    out.push({ iso: d.toISOString().slice(0, 10),
      heading: d.getUTCDate() + ' ' + MONTHS_LONG[d.getUTCMonth()] + ' ' + d.getUTCFullYear() + ' ' + WEEKDAYS[d.getUTCDay()],
      short: d.getUTCDate() + ' ' + MONTH_ABBR[d.getUTCMonth()] });
    d = new Date(d.getTime() + 864e5);
  }
  return out;
}

/** The itinerary doc as HTML in the Kansai Itinerary V2 layout. plan (optional, Draft.js draftPlanRows_): a written
 * first draft, {intro, days: {iso: [item]}, backups: [item]}; a day without items keeps the placeholder rows. */
function tripDocHtml_(spec, plan) {
  var days = tripDays_(spec.start, spec.end);
  var first = days[0], last = days[days.length - 1];
  var a = first.heading.split(' '), z = last.heading.split(' ');
  // "11–20 November 2026", "28 November – 3 December 2026", "30 December 2026 – 2 January 2027" (like the Kansai title)
  var range = a[1] === z[1] && a[2] === z[2] ? a[0] + '–' + z.slice(0, 3).join(' ') :
    a[2] === z[2] ? a[0] + ' ' + a[1] + ' – ' + z.slice(0, 3).join(' ') : a.slice(0, 3).join(' ') + ' – ' + z.slice(0, 3).join(' ');
  var cell = 'style="border:1px solid #999;padding:4px;vertical-align:top"';
  function row(t, a, n) { return '<tr><td ' + cell + '>' + t + '</td><td ' + cell + '>' + a + '</td><td ' + cell + '>' + (n || '') + '</td></tr>'; }
  var h = '<html><head><meta charset="utf-8"></head><body>' +
    '<h1>' + esc_(spec.name) + ' Trip Itinerary (' + esc_(range) + ')</h1>' +
    '<p>' + esc_((plan && plan.intro) || spec.intro || 'One or two fun lines about the trip go here. The app already shows the dates, hotels, weather and time difference, so keep it short.') + '</p>' +
    '<h2>Daily Schedule</h2>';
  days.forEach(function (d, i) {
    h += '<h3><b>' + esc_(d.heading) + '</b></h3><table style="border-collapse:collapse;width:100%">' +
      row('<b>Time</b>', '<b>Activity / Details</b>', '<b>Notes &amp; Logistics</b>');
    var items = plan && plan.days && plan.days[d.iso];
    if (items && items.length) {
      items.forEach(function (it) { var c = draftCells_(it); h += row(c[0], c[1], c[2]); });
      h += '</table>';
      return;
    }
    if (i === 0) h += row('TBC', 'Departure from ' + esc_(spec.from || 'home') + '<br><i>Flight: TBC</i>', '') +
      row('TBC', 'Arrival at ' + esc_(spec.place || spec.name), '') +
      row('TBC', 'Check-in to hotel<br><i>Hotel: TBC</i>', '');
    else h += row('0900hr', 'Breakfast', '');
    if (i > 0 && i < days.length - 1) h += row('1000hr', 'Activity<br><i>TBC</i>', '');
    if (i < days.length - 1) h += row('1230hr', 'Lunch', '') + row('1900hr', 'Dinner', '');
    else h += row('TBC', 'Check-out', '') + row('TBC', 'Departure from ' + esc_(spec.place || spec.name) + '<br><i>Flight: TBC</i>', '');
    h += '</table>';
  });
  if (plan && plan.backups && plan.backups.length) h += '<h2>Back-up Food List</h2>' + plan.backups.map(draftBackupHtml_).join('');
  else h += '<h2>Back-up Food List</h2><p><i>Back-up places go here: the name in bold, then italic lines starting with "For: ' +
    esc_(first.short) + ' lunch" and any opening hours, ratings and booking notes.</i></p>';
  // the organiser's own saves they chose to start from (Saves.js); a first draft keeps the ones it didn't place (plan.saved)
  return h + (plan ? savedListHtml_(plan.saved) : savedSectionsHtml_(spec.savedPicks)) + '</body></html>';
}

/** Creates a Google Doc from HTML in a folder (Drive converts it). Returns the doc id. */
function createDocFromHtml_(name, html, folderId) {
  var b = 'jf' + Utilities.getUuid().replace(/-/g, '');
  var body = '--' + b + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n' +
    JSON.stringify({ name: name, mimeType: 'application/vnd.google-apps.document', parents: [folderId] }) +
    '\r\n--' + b + '\r\nContent-Type: text/html; charset=UTF-8\r\n\r\n' + html + '\r\n--' + b + '--';
  var res = UrlFetchApp.fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id', {
    method: 'post', contentType: 'multipart/related; boundary=' + b, payload: Utilities.newBlob(body).getBytes(),
    headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() }, muteHttpExceptions: true
  });
  if (res.getResponseCode() >= 300) throw new Error('Doc create failed ' + res.getResponseCode() + ': ' + res.getContentText().slice(0, 200));
  return JSON.parse(res.getContentText()).id;
}

/**
 * The expense sheet's values for a trip (travellers, groups, shares, currency, dates). L: the template's layout.
 * dates: where Trip start and Trip end are (setupDatesRange_; the template's category list can grow, JY 7 Dec 2026).
 */
function setupSheetValues_(spec, L, dates) {
  L = L || LAYOUT_CLASSIC;
  dates = dates || 'Setup!C35:C36';
  if (spec.people) {  // Start a trip (25a): labels and groups from the app's people list
    return peopleSetupValues_(spec.people, L).concat([
      { range: 'Setup!C20', values: [[spec.currency || 'SGD']] },
      { range: 'Setup!B22:C22', values: [['Local currency', spec.local || spec.currency || 'SGD']] },
      { range: dates, values: [[spec.start], [spec.end]] }
    ]);
  }
  var names = spec.travellers.slice(0, L.max);
  if (L.open) {
    return [
      { range: 'People!B' + L.first + ':D' + (L.first + names.length - 1), values: names.map(function (n) { return [n, 'Everyone', 1]; }) },
      { range: 'Setup!C20', values: [[spec.currency || 'SGD']] },
      { range: 'Setup!B22:C22', values: [['Local currency', spec.local || spec.currency || 'SGD']] },
      { range: dates, values: [[spec.start], [spec.end]] }
    ];
  }
  var rows = [];
  for (var i = 0; i < SETUP_MAX_TRAVELLERS; i++) rows.push(names[i] ? [names[i], 'Everyone', 1] : ['', '', '']);
  return [
    { range: 'Setup!B6:D12', values: rows },
    { range: 'Setup!B15:B17', values: [['Everyone'], [''], ['']] },
    { range: 'Setup!C20', values: [[spec.currency || 'SGD']] },
    { range: 'Setup!B22:C22', values: [['Local currency', spec.local || spec.currency || 'SGD']] },
    { range: dates, values: [[spec.start], [spec.end]] }
  ];
}

/** Checks and tidies a setup request. Throws 'badtrip' when it can't be a trip. L: the template's layout. */
function cleanSpec_(spec, L) {
  spec = spec || {};
  var s = {
    name: String(spec.name || '').replace(/\s+/g, ' ').trim().slice(0, 40),
    place: String(spec.place || '').replace(/\s+/g, ' ').trim().slice(0, 60),
    start: cellDate_(spec.start), end: cellDate_(spec.end),
    tz: String(spec.tz || 'Asia/Singapore').trim(),
    currency: String(spec.currency || 'SGD').trim().toUpperCase().slice(0, 3),
    local: String(spec.local || spec.currency || 'SGD').trim().toUpperCase().slice(0, 3),
    from: String(spec.from || '').trim().slice(0, 60),
    intro: String(spec.intro || '').trim().slice(0, 600),
    organiser: normEmail_(spec.organiser),
    access: spec.access === 'pin' ? 'pin' : 'signin',
    pin: String(spec.pin || '').trim(),
    travellers: (Array.isArray(spec.travellers) ? spec.travellers : String(spec.travellers || '').split(/[,\n]+/))
      .map(function (t) { return sheetText_(String(t).replace(/\s+/g, ' ').trim()).slice(0, 20); }).filter(Boolean)
  };
  var ok = s.name && /^\d{4}-\d\d-\d\d$/.test(s.start) && /^\d{4}-\d\d-\d\d$/.test(s.end) && s.end >= s.start &&
    tripDays_(s.start, s.end).length <= SETUP_MAX_DAYS && s.organiser && /^[A-Z]{3}$/.test(s.currency) && /^[A-Z]{3}$/.test(s.local) &&
    /^[A-Za-z_]+\/[A-Za-z_\/-]+$|^UTC$/.test(s.tz);
  if (!ok) throw new Error('badtrip');
  if (s.access === 'pin' && s.pin && (!/^\d{4}$/.test(s.pin) || weakPin_(s.pin))) throw new Error('badpin');
  if (Array.isArray(spec.people) && spec.people.length) {
    s.people = cleanPeople_(spec.people, s.organiser, L);
    s.travellers = s.people.map(function (p) { return p.label; });
  }
  if (!s.travellers.length) s.travellers = [s.organiser.split('@')[0].slice(0, 20)];
  return s;
}

/** 1111, 1234, 9876 and the like. */
function weakPin_(pin) {
  return /^(\d)\1{3}$/.test(pin) || '0123456789'.indexOf(pin) >= 0 || '9876543210'.indexOf(pin) >= 0;
}

/** A 4-digit PIN no other trip uses (a PIN opens whichever trip has it, so it must be unique). */
function newPin_() {
  var taken = {};
  getTrips_(true).forEach(function (t) { taken[String(t.pin || '').trim()] = 1; });
  for (var i = 0; i < 200; i++) {
    var pin = String(1000 + Math.floor(Math.random() * 9000));
    if (!taken[pin] && !weakPin_(pin)) return pin;
  }
  throw new Error('busy');
}

/** A key that isn't taken: 27-03-tokyo, then 27-03-tokyo-2, ... */
function newTripKey_(spec) {
  var base = spec.start.slice(2, 7) + '-' + spec.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  var taken = {};
  getTrips_(true).forEach(function (t) { taken[t.key] = 1; });
  membersRows_('Trips').forEach(function (t) { taken[String(t.Key)] = 1; });
  var key = base, n = 1;
  while (taken[key]) key = base + '-' + (++n);
  return key;
}

/** Makes a trip (folder, doc, sheet, registration, organiser). Returns {key, folder, doc, sheet}. */
function createTrip_(spec) {
  var tpl = PropertiesService.getScriptProperties().getProperty('TEMPLATE_SHEET');
  if (!tpl) throw new Error('notemplate');
  // the template's layout sets the limits: a classic template takes 7 travellers and 3 groups, an open one any number
  var L = sheetLayout_(tpl);
  var pick = spec.saves;
  spec = cleanSpec_(spec, L);
  // Start a trip > Use my saves (Saves.js): the picks are read again from the organiser's own saves, never from the page
  try { spec.savedPicks = savesForNewTrip_(spec.organiser, spec, pick); } catch (err) { spec.savedPicks = null; logError_(err, { fn: 'savesForNewTrip', person: spec.organiser }); }
  var lock = scriptLock_(30000);
  try {
    var key = newTripKey_(spec);
    // 'pin': the organiser chose "Trip PIN as well"; the PIN lives only in the app's data sheet, never in the repo
    // the organiser's own PIN if they typed one (it must be free), otherwise one we pick
    var pin = '';
    if (spec.access === 'pin') {
      if (spec.pin && getTrips_(true).some(function (t) { return String(t.pin || '').trim() === spec.pin; })) throw new Error('pintaken');
      pin = spec.pin || newPin_();
    }
    var folder = setupFolder_().createFolder(spec.start.slice(2, 4) + '-' + spec.start.slice(5, 7) + ' ' + spec.name);
    var docId = createDocFromHtml_(spec.name + ' Itinerary', tripDocHtml_(spec), folder.getId());
    var sheetId = DriveApp.getFileById(tpl).makeCopy(spec.name + ' Expenses', folder).getId();
    Sheets.Spreadsheets.Values.batchUpdate({ valueInputOption: 'USER_ENTERED', data: setupSheetValues_(spec, L, setupDatesRange_(sheetId)) }, sheetId);
    membersAppend_('Trips', { 'Key': key, 'Name': spec.name, 'Start': spec.start, 'End': spec.end, 'Doc': docId, 'Sheet': sheetId,
      'PIN': pin, 'Time zone': spec.tz, 'Place': spec.place, 'Organiser email': spec.organiser, 'Folder': folder.getId(),
      'Created': nowText_(), 'Status': 'Active' });
    membersAppend_('Members', { 'Trip': key, 'Email': spec.organiser, 'Role': 'Organiser', 'Name': spec.travellers[0] || '',
      'Added': nowText_(), 'Added by': 'Trip setup', 'Status': 'Active' });
    memberCacheClear_(key, spec.organiser);
    var invited = [];
    if (spec.people) {
      // the app's list is the master for this trip; everyone else with an email is invited, already tagged
      savePeople_(key, spec.people.map(function (p, i) { return { name: p.name, label: p.label, group: p.group, slot: i }; }), spec.organiser);
      spec.people.slice(1).forEach(function (p) {
        if (!p.email || p.email === spec.organiser) return;
        membersAppend_('Members', { 'Trip': key, 'Email': p.email, 'Role': 'Can edit', 'Name': p.label,
          'Added': nowText_(), 'Added by': spec.organiser, 'Status': 'Invited' });
        memberCacheClear_(key, p.email);
        invited.push(p.email);
      });
    }
    CacheService.getScriptCache().remove('trips-list');
    var sp = spec.savedPicks, saved = sp ? sp.food.length + sp.places.length : 0;
    return { key: key, folder: folder.getId(), doc: docId, sheet: sheetId, invited: invited, pin: pin, saved: saved, savedPicks: sp };
  } finally { lock.releaseLock(); }
}

/** The limits a new trip gets from the current template, for the page's Start a trip ({max, groups, open}; groups 0 = none). */
function setupLimits_() {
  var tpl = PropertiesService.getScriptProperties().getProperty('TEMPLATE_SHEET');
  return layoutLimits_(tpl ? sheetLayout_(tpl) : LAYOUT_CLASSIC);
}

/** API: a signed-in person who may create trips (canCreateTrips_) sets up a new trip; they become its organiser. spec is JSON text. */
function createTrip(token, specJson, upload) {
  var s = checkSession_(token);
  if (!s) throw new Error('signin');
  if (!canCreateTrips_(s.email)) throw new Error('notallowed');
  var spec = {};
  try { spec = JSON.parse(String(specJson || '{}')); } catch (err) { throw new Error('badtrip'); }
  // a first draft (Draft.js, tasks 25b and 29): checked before anything is made
  var draft = cleanDraft_(spec.draft);
  spec.rough = draft ? cleanRough_(spec.rough) : null;  // rough dates only mean something when a draft picks them
  if (draft && !draftOn_()) throw new Error('draftoff');
  if (draft && draft.mode === 'upload') {
    upload = upload && typeof upload === 'object' && upload.data ? upload : null;
    if (upload) {
      upload.mime = String(upload.mime || '').toLowerCase();
      if (!DRAFT_TYPES[upload.mime] || /[^A-Za-z0-9+/=_-]/.test(String(upload.data))) throw new Error('badfile');
      if (String(upload.data).length > UPLOAD_DATA_MAX) throw new Error('toobig');
    }
    if (!upload && !draft.text) throw new Error('empty');
  }
  rateLimit_('create-' + emailHash_(canonEmail_(s.email) || s.email), 5, 86400, 'toomany');  // +tags share the limit
  spec.organiser = s.email;
  var t = createTrip_(spec);
  var sent = 0, drafting = '';
  if (draft) {
    draft.saves = t.savedPicks || null;
    try { drafting = startDraft_(t, spec, draft, upload, s.email); }
    catch (err) { drafting = 'Failed'; logError_(err, { fn: 'startDraft', trip: t.key }); }
  }
  // a draft stays private until the organiser shares it, so its invites wait for Share with the group
  if (!draft && spec.invite !== false && t.invited && t.invited.length) {
    var trip = { key: t.key, name: String(spec.name || '').trim().slice(0, 40), start: cellDate_(spec.start), end: cellDate_(spec.end) };
    var from = (spec.people && spec.people[0] && String(spec.people[0].name || '').trim()) || s.email.split('@')[0];
    t.invited.forEach(function (e) {
      try { sendInvite_(trip, e, from); sent++; } catch (err) { if (err.message !== 'mailcap') logError_(err, { fn: 'createTrip', trip: t.key }); }
    });
  }
  return JSON.stringify({ key: t.key, trips: myTripsFor_(s.email), invited: (t.invited || []).length, sent: sent, draft: drafting, saved: t.saved || 0 });
}

/**
 * Run from the editor: makes a trip from script property SETUP_SPEC (JSON like
 * {"name":"Tokyo","place":"Japan","start":"2027-03-20","end":"2027-03-27","tz":"Asia/Tokyo","local":"JPY","currency":"SGD",
 *  "organiser":"you@example.com","travellers":["JY","KA"]}) and logs the links.
 */
function setupTrip() {
  var spec = JSON.parse(PropertiesService.getScriptProperties().getProperty('SETUP_SPEC') || '{}');
  var t = createTrip_(spec);
  Logger.log('Trip %s: folder https://drive.google.com/drive/folders/%s doc https://docs.google.com/document/d/%s sheet https://docs.google.com/spreadsheets/d/%s',
    t.key, t.folder, t.doc, t.sheet);
}

/**
 * Run from the editor once: registers the demo trip (task 37) from script properties DEMO_DOC and DEMO_SHEET (a cleaned
 * copy of the TEST Kansai files with made-up names and amounts, never the live ones). It gets a Trips tab row with no
 * PIN and no members, and DEMO_TRIP is set to its key, so ?demo=1 opens it read-only. Running it again only updates
 * DEMO_TRIP.
 */
function setupDemo() {
  var props = PropertiesService.getScriptProperties();
  var doc = String(props.getProperty('DEMO_DOC') || '').trim(), sheet = String(props.getProperty('DEMO_SHEET') || '').trim();
  if (!doc || !sheet) throw new Error('Set script properties DEMO_DOC and DEMO_SHEET to the demo copy\'s doc and sheet ids first');
  var key = 'demo-kansai';
  if (!membersRows_('Trips').some(function (t) { return String(t.Key) === key; })) {
    membersAppend_('Trips', { 'Key': key, 'Name': 'Kansai (demo)', 'Start': '2026-11-11', 'End': '2026-11-20', 'Doc': doc, 'Sheet': sheet,
      'PIN': '', 'Time zone': 'Asia/Tokyo', 'Place': 'Kansai, Japan', 'Organiser email': '', 'Folder': '',
      'Created': nowText_(), 'Status': 'Active' });
  }
  props.setProperty('DEMO_TRIP', key);
  CacheService.getScriptCache().remove('trips-list');
  Logger.log('Demo trip registered as %s. Open the app with ?demo=1 to check it.', key);
}

/**
 * API, signed in (trip creators): the first of up to 3 names that Google knows as a place (a city, region, island or
 * park), for Start a trip's Where to (JY 10 Dec 2026: "Niigata and its surrounds" came up empty because the page only
 * knew a short list). names is a JSON list from the page's stPlaceNames. Uses PLACES_API_KEY (Places API Text Search);
 * answers {} when it isn't set, over the caps or nothing matches, and never throws for those. Each name is cached for
 * 6 hours; at most FIND_PLACE_DAILY lookups per person and PLACES_FIND_MAX (default 200) across everyone per day.
 * Returns {name, country, admin, lat, lng}.
 */
var FIND_PLACE_DAILY = 40, FIND_PLACE_TYPES = ['political', 'natural_feature', 'colloquial_area', 'archipelago', 'national_park'];
function findPlace(token, namesJson) {
  var s = checkSession_(token);
  if (!s) throw new Error('signin');
  if (!canCreateTrips_(s.email)) throw new Error('notallowed');
  var names = [];
  try { names = JSON.parse(String(namesJson || '[]')); } catch (e) { names = []; }
  names = (Array.isArray(names) ? names : []).map(function (n) { return String(n == null ? '' : n).replace(/[\u0000-\u001f<>]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60); })
    .filter(function (n) { return n.length >= 2; }).slice(0, 3);
  var props = PropertiesService.getScriptProperties(), key = String(props.getProperty('PLACES_API_KEY') || '').trim();
  if (!names.length || !key) return JSON.stringify({});
  var cache = CacheService.getScriptCache();
  for (var i = 0; i < names.length; i++) {
    var ck = 'findplace-' + names[i].toLowerCase().replace(/[^a-z0-9À-ɏ]+/g, '-').slice(0, 80), hit = cache.get(ck);
    if (hit === null) {
      try { rateLimit_('findplace-' + emailHash_(canonEmail_(s.email) || s.email), FIND_PLACE_DAILY, 86400, 'toomany'); } catch (e) { return JSON.stringify({}); }
      if (!findPlaceCount_(props)) return JSON.stringify({});
      var got = findPlaceLookup_(names[i], key);
      if (!got) return JSON.stringify({});  // Google failed: answer nothing, and don't cache it
      hit = JSON.stringify(got);
      cache.put(ck, hit, 21600);
    }
    var p = JSON.parse(hit || '{}');
    if (p && p.name) return JSON.stringify(p);
  }
  return JSON.stringify({});
}

/** Counts one lookup against PLACES_FIND_MAX for today (UTC); false when the day's cap is reached. */
function findPlaceCount_(props) {
  var lock = null;
  try {
    lock = scriptLock_(5000);
    var day = Utilities.formatDate(new Date(), 'Etc/UTC', 'yyyy-MM-dd'), c = String(props.getProperty('PLACES_FIND_COUNT') || '').split('|');
    var n = c[0] === day ? Number(c[1]) || 0 : 0, max = Number(props.getProperty('PLACES_FIND_MAX')) || 200;
    if (n >= max) return false;
    props.setProperty('PLACES_FIND_COUNT', day + '|' + (n + 1));
    return true;
  } catch (e) { return false; } finally { if (lock) lock.releaseLock(); }
}

/** One Text Search: the first result that is a place (a city, region, island…), not a business. {} when none, null when Google failed. */
function findPlaceLookup_(name, key) {
  try {
    var res = UrlFetchApp.fetch('https://places.googleapis.com/v1/places:searchText', {
      method: 'post', contentType: 'application/json', muteHttpExceptions: true,
      payload: JSON.stringify({ textQuery: name, maxResultCount: 3, languageCode: 'en' }),
      headers: { 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': 'places.displayName,places.types,places.addressComponents,places.location' }
    });
    if (res.getResponseCode() !== 200) { console.error('findPlace ' + res.getResponseCode()); return null; }
    var pl = ((JSON.parse(res.getContentText()) || {}).places || []).filter(function (p) {
      return (p.types || []).some(function (t) { return FIND_PLACE_TYPES.indexOf(t) > -1; });
    })[0];
    if (!pl) return {};
    function part(type) { var c = (pl.addressComponents || []).filter(function (a) { return (a.types || []).indexOf(type) > -1; })[0]; return c ? String(c.longText || '') : ''; }
    var loc = pl.location || {};
    return { name: String(pl.displayName && pl.displayName.text || name).slice(0, 60), country: part('country').slice(0, 60),
      admin: part('administrative_area_level_1').slice(0, 60), lat: Number(loc.latitude) || 0, lng: Number(loc.longitude) || 0 };
  } catch (e) { console.error('findPlace: ' + e.message); return null; }
}
