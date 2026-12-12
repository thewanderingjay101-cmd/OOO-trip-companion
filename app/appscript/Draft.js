/**
 * Start a trip with a first draft (tasks 25b, 27, 28 and 29, 26 Nov 2026). The draft writer is a Claude task on JY's
 * plan, like Apply now (it can use the itinerary and food vetting skills, and has no 6-minute limit); it moves to the
 * API engine with task 34.
 *
 * One way in on Start a trip since 10 Dec 2026 (JY): Tell us about your trip, their own words and/or a file (PDF, Word,
 * photo, text), saved in the new trip's folder, mode 'upload'. A line gets a whole plan; a full plan is kept and filled in.
 * Before that there were two doors: Plan it for me (a brief form, mode 'plan', still accepted from older pages) and
 * I already have a plan (mode 'upload').
 * createTrip makes the trip as before, then startDraft_ marks it a private draft (Trip settings "Draft" = private),
 * holds the invites, adds a "Drafting" inbox row from the organiser (private to them, the plan file in column H),
 * logs a Runs row (DRAFT-…, 0 credits, so its cost shows on the spend page) and starts the draft task (DRAFT_FIRE_URL,
 * DRAFT_FIRE_TOKEN). The task writes the plan into the trip's doc (uploaded items tagged "[Yours]", the rest "[Added]")
 * and finishes the row: Status Done, Reply: a "We kept" sentence (and "We picked" for dates it chose), then "To fill in:" and short gap labels.
 *
 * While the trip is a private draft only its organiser can open it (openTrip refuses others with 'draft'); Plan shows a
 * Draft banner with the To fill in list and Share with the group (shareDraft), which makes it shared and sends the
 * held invites. Drafts are free for now (JY 22 Nov: first free, later 5 credits, once credits are on).
 */
var DRAFT_TEXT_MAX = 20000;
var DRAFT_RETRY_MS = 45 * 60e3;   // Try again shows after 45 minutes without an answer
var DRAFT_TYPES = { 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/heic': 'heic', 'text/plain': 'txt',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx' };
var DRAFT_ROW_RE = /^write the first draft/i;

function draftOn_() {
  var p = PropertiesService.getScriptProperties();
  return !!(String(p.getProperty('DRAFT_FIRE_URL') || '').trim() && String(p.getProperty('DRAFT_FIRE_TOKEN') || '').trim());
}

function draftSetting_(key, name) {
  return tripSettingRow_(key, name);
}

function setDraftSetting_(key, name, value, by) {
  var row = draftSetting_(key, name), vals = { 'Value': value, 'Updated': nowText_(), 'Updated by': by || '' };
  if (row) membersUpdate_('Trip settings', row._row, vals);
  else membersAppend_('Trip settings', Object.assign({ 'Trip': key, 'Setting': name }, vals));
}

/**
 * Welcome back picks for a first draft (JY 10 Dec 2026: they were lost). Trip setting "Draft saves" holds
 * {"list": savesList_(...), "likes": [...]} as JSON; draftSaves_ reads it back, {list: [], likes: []} when there is none.
 */
function draftSavesValue_(picks) {
  var list = savesList_(picks), likes = (picks && picks.likes) || [];
  return list.length || likes.length ? JSON.stringify({ list: list, likes: likes }) : '';
}
function draftSaves_(key) {
  var none = { list: [], likes: [] }, row = draftSetting_(key, 'Draft saves');
  if (!row || !String(row.Value)) return none;
  try {
    var v = JSON.parse(String(row.Value));
    return { list: Array.isArray(v.list) ? v.list.filter(function (s) { return s && s.name; }) : [], likes: Array.isArray(v.likes) ? v.likes : [] };
  } catch (e) { return none; }
}

/**
 * Rough dates (JY 10 Dec 2026): the person knew the month and about how many days, not the dates. createTrip keeps
 * spec.rough as the trip setting 'Draft dates' ("rough 2027-03 5"); the draft picks the best days in that month and
 * the trip's dates then fit the plan exactly. Returns {month, days} or null.
 */
function cleanRough_(r) {
  if (!r || typeof r !== 'object') return null;
  var month = String(r.month || ''), days = Math.round(Number(r.days));
  // 'best': they asked when is a good time to go (JY 10 Dec 2026), so the draft picks the month too
  if (!(month === 'best' || /^\d{4}-(0[1-9]|1[0-2])$/.test(month)) || !(days >= 1 && days <= SETUP_MAX_DAYS)) return null;
  return { month: month, days: days };
}
function roughDates_(key) {
  var row = draftSetting_(key, 'Draft dates'), m = row && /^rough (\d{4}-\d{2}|best) (\d{1,2})$/.exec(String(row.Value || ''));
  return m ? { month: m[1], days: +m[2] } : null;
}
function roughText_(r) {
  if (r.month === 'best') return 'Dates are open: they asked when is a good time to go, for about ' + r.days + (r.days === 1 ? ' day' : ' days') +
    ', and the trip\'s dates above are only a placeholder. Pick the best ' + r.days + ' days in the next 12 months (starting at least 3 weeks from today) ' +
    'for what they wrote, weighing weather, seasonal highlights, festivals and events, crowds and flight prices, plan those dates (Day as YYYY-MM-DD), ' +
    'and say which dates you picked and why in one line starting "We picked", before "To fill in:"; the app moves the trip to the dates you plan. ';
  var d = new Date(r.month + '-15T12:00:00Z');
  return 'Dates are rough: they said ' + MONTH_NAMES_[d.getUTCMonth()] + ' ' + d.getUTCFullYear() + ', about ' + r.days + (r.days === 1 ? ' day' : ' days') +
    ', and the trip\'s dates above are only a placeholder. Pick the best ' + r.days + ' days in that month (not before today) for weather, festivals and events, ' +
    'crowds and flight prices, plan those dates (Day as YYYY-MM-DD), and say which dates you picked and why in one line starting "We picked", before "To fill in:"; ' +
    'the app moves the trip to the dates you plan. ';
}
var MONTH_NAMES_ = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** The brief or upload from the page, cleaned: {mode, brief: {...}, text} or null. Throws 'badtrip' on nonsense. */
function cleanDraft_(d) {
  if (!d || typeof d !== 'object') return null;
  var mode = d.mode === 'upload' ? 'upload' : d.mode === 'plan' ? 'plan' : '';
  if (!mode) return null;
  function s(v, n) { return String(v == null ? '' : v).replace(/[\u0000-\u0008\u000b-\u001f]+/g, ' ').trim().slice(0, n); }
  var b = d.brief && typeof d.brief === 'object' ? d.brief : {};
  var brief = { pace: ['relaxed', 'balanced', 'packed'].indexOf(b.pace) > -1 ? b.pace : 'balanced',
    likes: (Array.isArray(b.likes) ? b.likes : []).slice(0, 12).map(function (x) { return s(x, 30); }).filter(Boolean),
    musts: s(b.musts, 600), food: s(b.food, 300), budget: ['$', '$$', '$$$', '$$$$'].indexOf(b.budget) > -1 ? b.budget : '$$', notes: s(b.notes, 600) };
  return { mode: mode, brief: brief, text: mode === 'upload' ? s(d.text, DRAFT_TEXT_MAX) : '' };
}

function briefText_(b) {
  return ['Pace: ' + b.pace, b.likes.length ? 'Likes: ' + b.likes.join(', ') : '', b.musts ? 'Must-dos: ' + b.musts : '',
    'Food budget: ' + b.budget + (b.food ? '; ' + b.food : ''), b.notes ? 'Notes: ' + b.notes : ''].filter(Boolean).join('. ');
}

/**
 * After createTrip_: saves the plan (upload), marks the trip a private draft, adds the Drafting row and starts the task.
 * t is createTrip_'s answer; upload is {name, mime, data} or null. Returns 'Started' or 'Failed' (the row then says so).
 */
function startDraft_(t, spec, draft, upload, email) {
  var trip = findTrip_(t.key);
  setDraftSetting_(t.key, 'Draft', 'private', email);
  CacheService.getScriptCache().remove('trips-list');
  if (t.invited && t.invited.length && spec.invite !== false) setDraftSetting_(t.key, 'Draft invite', '1', email);
  if (spec.rough) setDraftSetting_(t.key, 'Draft dates', 'rough ' + spec.rough.month + ' ' + spec.rough.days, email);
  var folder = DriveApp.getFolderById(t.folder), link = '';
  if (draft.mode === 'upload') {
    if (upload && upload.data) {
      var bytes = Utilities.base64Decode(String(upload.data).replace(/-/g, '+').replace(/_/g, '/'));
      var nm = String(upload.name || '').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').trim().slice(0, 80) || 'plan.' + DRAFT_TYPES[upload.mime];
      link = 'https://drive.google.com/file/d/' + folder.createFile(Utilities.newBlob(bytes, upload.mime, 'Your plan - ' + nm)).getId() + '/view';
    }
    if (draft.text) {
      var tf = folder.createFile(Utilities.newBlob(draft.text, 'text/plain', 'Your plan (pasted).txt'));
      link = (link ? link + '\n' : '') + 'https://drive.google.com/file/d/' + tf.getId() + '/view';
    }
  }
  var id = inboxId_(trip, true);
  ensureAttachHead_(id);
  setDraftSetting_(t.key, 'Draft doc', docStamp_(t.doc), email);  // the setup doc, untouched (writeDraftPlan_ bins it)
  // the picks chosen on Welcome back: the task is told them (it never opens the doc), and the new doc keeps the unplaced ones
  var saves = draftSavesValue_(draft.saves);
  if (saves) setDraftSetting_(t.key, 'Draft saves', saves, email);
  var label = (spec.people && spec.people[0] && spec.people[0].label) || (spec.travellers && spec.travellers[0]) || 'Organiser';
  var sv = draft.saves ? draft.saves.food.length + draft.saves.places.length : 0;
  var msg = ((draft.mode === 'upload' ? 'Write the first draft of the plan from my plan (in the trip folder), and fill the gaps.' :
    'Write the first draft of the plan. ' + briefText_(draft.brief)) + (sv ? ' Start from my ' + sv + ' saves.' : '')).slice(0, MSG_MAX);
  var now = Utilities.formatDate(new Date(), trip.tz, 'yyyy-MM-dd HH:mm');
  var row = inboxAppend_(id, { time: now, from: label, text: msg, status: 'Drafting', file: link });
  return fireDraft_(trip, id, row, draft, label, email, 'Started');
}

/** Starts the draft task for the trip's Drafting row and logs it on Runs. Never throws; returns the Runs status. */
function fireDraft_(trip, id, row, draft, label, email, status) {
  try { ensureDraftTab_(id); } catch (e0) { logError_(e0, { fn: 'ensureDraftTab', trip: trip.key }); }
  var saves = draftSaves_(trip.key);  // kept by startDraft_, so Try again sends them too
  var rough = null;
  try { rough = roughDates_(trip.key); } catch (e1) { /* plan the dates they typed */ }
  var ref = newRef_('DRAFT'), session = '', note = draft.mode === 'upload' ? 'First draft from an uploaded plan' : 'First draft from a brief';
  try {
    session = fireTask_('DRAFT_FIRE_URL', 'DRAFT_FIRE_TOKEN', 'First draft from the Just Follow app (' + ref + ', ' + (isTest_() ? 'TEST backend' : 'live') + '). ' +
      'Trip: ' + trip.name + ' (key ' + trip.key + ', ' + trip.start + ' to ' + trip.end + ', time zone ' + trip.tz + (trip.place ? ', ' + trip.place : '') + '). ' +
      'Itinerary doc id: ' + trip.doc + '. Expense sheet id: ' + trip.sheet + '. ' + taskInboxText_(trip, id, 'draft', ref, [row]) + ' Drafting row: ' + row + '. ' +
      (inboxD1Trip_(id) ? 'Plan rows go in one POST {"op":"draft","replace":true,"rows":[{"day","time","type","name","info","notes","for"}]} to that link (' + DRAFT_HEAD.join(' | ') + '); the app writes the doc. '
        : 'Plan rows go in that spreadsheet\'s "' + DRAFT_TAB + '" tab (' + DRAFT_HEAD.join(' | ') + '); the app writes the doc. ') +
      // Tell us about your trip (JY 10 Dec 2026) sends every new trip through this door: their own words and/or a file.
      // The door keeps its old name so the current draft prompt still reads it; the brackets say how to treat a short one.
      'Door: ' + (draft.mode === 'upload' ? 'I already have a plan (their trip in their own words, a full plan or just a line or two, is the file or files linked in column H of that row; ' +
        'keep anything specific they planned, at their times, and tag it [Yours]; plan everything they left open, following any pace, likes, must-dos and food wishes they wrote, ' +
        'and tag what you add [Added]. If they only described the trip, read the travel profile too and plan every day)'
        : 'Plan it for me (brief: ' + briefText_(draft.brief) + ')') + '. ' + (rough ? roughText_(rough) : '') + savesDraftText_(saves.list, saves.likes) + placePassText_(trip) + 'Write the draft now, whatever the time.');
    if (!session) throw new Error('DRAFT_FIRE_URL is not set');
  } catch (err) {
    status = 'Failed'; note = String(err && err.message || err).slice(0, 300);
    logError_(err, { fn: 'fireDraft', trip: trip.key, detail: note });
    try { inboxSet_(id, row, { reply: 'Couldn\'t start writing the draft. Tap Try again.' }); } catch (e2) { /* the banner still offers Try again */ }
  }
  membersAppend_('Runs', { 'Time': isoNow_(), 'Run': ref, 'Trip': trip.key, 'Email': email || '', 'Rows': String(row), 'Credits': 0, 'Status': status,
    'Session': session === 'started' ? '' : session, 'Note': note + ' (inbox row ' + row + ', ' + label + ')' });
  return status;
}

/**
 * API, signed in: the text of an uploaded plan, so Start a trip can fill in where and when from it (JY 5 Dec 2026:
 * asking for them after an upload was annoying). Text files are read as they are; a PDF, Word file or photo is
 * imported into a Google Doc by Drive (OCR for PDFs and photos), read as plain text and deleted straight away.
 * Nothing is kept and no Claude is used. Never throws on a file Drive can't read: returns {text: ''} and the person
 * types where and when as before. Returns {text}.
 */
var PLAN_READ_MAX = 20000;
function readPlan(token, upload) {
  var s = checkSession_(token);
  if (!s) throw new Error('signin');
  if (!canCreateTrips_(s.email)) throw new Error('notallowed');
  if (!draftOn_()) throw new Error('draftoff');
  upload = upload && typeof upload === 'object' && upload.data ? upload : null;
  if (!upload) throw new Error('empty');
  var mime = String(upload.mime || '').toLowerCase(), data = String(upload.data);
  if (!DRAFT_TYPES[mime] || /[^A-Za-z0-9+/=_-]/.test(data)) throw new Error('badfile');
  if (data.length > UPLOAD_DATA_MAX) throw new Error('toobig');
  rateLimit_('readplan-' + emailHash_(canonEmail_(s.email) || s.email), 10, 3600, 'toomany');
  var bytes = Utilities.base64Decode(data.replace(/-/g, '+').replace(/_/g, '/'));
  if (mime === 'text/plain') return JSON.stringify({ text: Utilities.newBlob(bytes).getDataAsString('UTF-8').slice(0, PLAN_READ_MAX) });
  var text = '';
  try { text = planText_(bytes, mime); } catch (err) { logError_(err, { fn: 'readPlan' }); }
  return JSON.stringify({ text: text.slice(0, PLAN_READ_MAX) });
}

/** Imports the file as a Google Doc (Drive converts it), exports it as plain text, then deletes the copy for good. */
function planText_(bytes, mime) {
  var auth = { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() }, b = 'jf' + Utilities.getUuid().replace(/-/g, '');
  var head = '--' + b + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n' +
    JSON.stringify({ name: 'Just Follow plan reading (deleted straight away)', mimeType: 'application/vnd.google-apps.document' }) +
    '\r\n--' + b + '\r\nContent-Type: ' + mime + '\r\n\r\n';
  var body = Utilities.newBlob(head).getBytes().concat(bytes, Utilities.newBlob('\r\n--' + b + '--').getBytes());
  var res = UrlFetchApp.fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&ocrLanguage=en&fields=id', {
    method: 'post', contentType: 'multipart/related; boundary=' + b, payload: body, headers: auth, muteHttpExceptions: true
  });
  if (res.getResponseCode() >= 300) throw new Error('Plan import failed ' + res.getResponseCode() + ': ' + res.getContentText().slice(0, 200));
  var id = JSON.parse(res.getContentText()).id;
  try {
    var out = UrlFetchApp.fetch('https://www.googleapis.com/drive/v3/files/' + id + '/export?mimeType=text%2Fplain', { headers: auth, muteHttpExceptions: true });
    if (out.getResponseCode() >= 300) throw new Error('Plan export failed ' + out.getResponseCode());
    return out.getContentText('UTF-8');
  } finally {
    UrlFetchApp.fetch('https://www.googleapis.com/drive/v3/files/' + id, { method: 'delete', headers: auth, muteHttpExceptions: true });
  }
}

/** The trip's draft: 'private', 'shared' or '' (getTrips_ reads Trip settings "Draft" into trip.draft). */
function tripDraft_(trip) { return String(trip && trip.draft || '').toLowerCase(); }

/** API, organiser: the draft is ready for the group. Makes it shared and sends the invites held back at setup. */
function shareDraft(key, cred) {
  var trip = organiserAccess_(key, cred);
  writeAs_('');
  if (tripDraft_(trip) !== 'private') throw new Error('nothing');
  setDraftSetting_(trip.key, 'Draft', 'shared', ACCESS.email);
  CacheService.getScriptCache().remove('trips-list');
  var sent = 0, held = draftSetting_(trip.key, 'Draft invite');
  if (held && String(held.Value) === '1') {
    setDraftSetting_(trip.key, 'Draft invite', 'sent', ACCESS.email);
    var from = String(ACCESS.name || '').trim() || ACCESS.email.split('@')[0];
    tripRows_(trip.key).filter(function (m) { return m.Status === 'Invited'; }).forEach(function (m) {
      try { sendInvite_(trip, normEmail_(m.Email), from); sent++; } catch (err) { if (err.message !== 'mailcap') logError_(err, { fn: 'shareDraft', trip: trip.key }); }
    });
  }
  return JSON.stringify({ shared: true, sent: sent });
}

/** API, organiser: starts the draft task again when it couldn't start or hasn't answered in 45 minutes. 3 a day. */
function retryDraft(key, cred) {
  var trip = organiserAccess_(key, cred);
  writeAs_('');
  if (!draftOn_()) throw new Error('draftoff');
  rateLimit_('draft-retry-' + trip.key, 3, 86400, 'toomany');
  var id = inboxId_(trip, false);
  var m = id ? inboxRows_(id).filter(function (x) { var st = String(x.status).trim().toLowerCase(); return (st === 'drafting' || st === PLAN_READY) && DRAFT_ROW_RE.test(x.text); }).pop() : null;
  if (!m) throw new Error('nothing');
  var last = membersRows_('Runs').filter(function (r) { return r.Trip === trip.key && /^DRAFT-/.test(r.Run); }).pop();
  var failed = /^couldn't start/i.test(String(m.reply || ''));
  if (!failed && last && Date.now() - new Date(last.Time).getTime() < DRAFT_RETRY_MS) throw new Error('busy');
  if (failed || String(m.status).trim().toLowerCase() === PLAN_READY)
    inboxSet_(id, m.row, { status: 'Drafting', reply: '' });
  var upload = /from my plan/i.test(m.text);
  var draft = { mode: upload ? 'upload' : 'plan', brief: { pace: 'balanced', likes: [], musts: '', food: '', budget: '$$', notes: '' } };
  if (!upload) draft.brief.notes = String(m.text).replace(/^write the first draft of the plan\.\s*/i, '');
  var status = fireDraft_(trip, id, m.row, draft, m.from, ACCESS.email, 'Retried');
  return JSON.stringify({ status: status, inbox: inboxFor_(trip, inboxRows_(id), m.from) });
}

/** A short-lived pass for the draft task to look up its food picks on Google (JY 27 Nov 2026): rating, hours and address
 * through placeFacts_, so the same cache and daily cap apply, plus at most PLACE_PASS_MAX lookups per pass. The pass
 * lasts 6 hours and is tied to this trip. '' when PLACES_API_KEY isn't set or the web app has no address. */
var PLACE_PASS_MAX = 12;
function placePassText_(trip) {
  try {
    if (!String(PropertiesService.getScriptProperties().getProperty('PLACES_API_KEY') || '').trim()) return '';
    var url = ScriptApp.getService().getUrl();
    if (!url) return '';
    var pass = Utilities.getUuid().replace(/-/g, '');
    CacheService.getScriptCache().put('placepass-' + pass, JSON.stringify({ trip: trip.key, tz: trip.tz, n: 0 }), 21600);
    return 'Google lookup for food stops (up to ' + PLACE_PASS_MAX + ' in this run): fetch ' + url + '?pass=' + pass +
      '&place=<place name and area, URL-encoded>, optionally with &near=<latitude,longitude>. ';
  } catch (e) { return ''; }
}
/** doGet ?pass=&place=&near= : one Google lookup for the draft task. Returns JSON {ok, google} or {ok: false, error}. */
function placeLookup_(p) {
  var cache = CacheService.getScriptCache(), key = 'placepass-' + String(p.pass || '').replace(/[^a-f0-9]/gi, '').slice(0, 40);
  var lock = null, st;
  try {
    lock = scriptLock_(5000);
    st = JSON.parse(cache.get(key) || 'null');
    if (!st) return { ok: false, error: 'nopass' };
    if (st.n >= PLACE_PASS_MAX) return { ok: false, error: 'cap' };
    st.n++; cache.put(key, JSON.stringify(st), 21600);
  } catch (e) { return { ok: false, error: 'busy' }; } finally { if (lock) lock.releaseLock(); }
  var name = String(p.place || '').replace(/[\r\n<>()]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);
  var near = /^\s*(-?\d{1,2}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)\s*$/.exec(String(p.near || ''));
  if (!name) return { ok: false, error: 'noplace' };
  var g = placeFacts_(name + (near ? ' (' + (+near[1]).toFixed(5) + ', ' + (+near[2]).toFixed(5) + ')' : ''), st.tz);
  return g ? { ok: true, google: g } : { ok: false, error: 'notfound' };
}

/* ---------- The app writes the draft into the doc (JY 3 Dec 2026: cut first-draft cost) ----------
 * The draft task used to edit the doc itself through the Docs API: it re-read the whole doc before every batch and
 * retyped long insertText / style requests, which was most of a draft's cost (US$3.64 Phu Quoc, US$6.11 Europe).
 * Now it writes the plan as compact rows in the inbox's "Draft plan" tab (one write), sets the Drafting row to
 * "Plan ready", and the app writes the doc in the Kansai layout: tripDocHtml_ (Setup.js) with the plan filled in,
 * so it is the same layout Parser.js reads for every new trip.
 *
 * Draft plan columns: Day | Time | Type | Name | Info | Notes | For
 *   Day    YYYY-MM-DD within the trip's dates, "Backup" for the Back-up Food List, or "Intro" (Name is the intro)
 *   Time   0900hr, 09:00 or TBC
 *   Type   Breakfast, Lunch, Dinner, Snack, Coffee, Activity, Shopping, Show, Train, Transfer, Flight, Hotel, Drive, Car
 *   Name   the stop's name, with " - TO BOOK" and " [Yours]" / " [Added]" as the task's prompt says
 *   Info   one italic line per line ("Opening hours: …", "Booking code: …"); plain lines for flights
 *   Notes  one bullet per line; a line starting with "- " is a sub-point under the line before
 *   For    backups only: "17 Dec lunch (backup to <place>)"
 *
 * The page asks for the inbox while the draft is being written (getInbox), so that is where a "Plan ready" row is
 * picked up. The doc is written as a new doc in the trip's folder and the trip points at it (Members sheet Trips tab).
 * The setup doc is moved to the bin when nobody has touched it since setup (its last-updated time matches the one kept
 * at setup); otherwise it is kept, renamed "… (before first draft)", so nothing anyone wrote is ever lost.
 */
var DRAFT_TAB = 'Draft plan';
var DRAFT_HEAD = ['Day', 'Time', 'Type', 'Name', 'Info', 'Notes', 'For'];
var DRAFT_MAX_ROWS = 400;
var PLAN_READY = 'plan ready';

/** The inbox's Draft plan tab, made if missing, emptied of an earlier attempt's rows. Never touches other tabs. */
function ensureDraftTab_(id) {
  if (inboxD1Trip_(id)) { bridge_('draftClear', { trip: inboxD1Trip_(id) }); return; }  // D1 (task 63): the draft_rows table
  var has = (Sheets.Spreadsheets.get(id).sheets || []).some(function (s) { return s.properties.title === DRAFT_TAB; });
  if (!has) Sheets.Spreadsheets.batchUpdate({ requests: [{ addSheet: { properties: { title: DRAFT_TAB } } }] }, id);
  else Sheets.Spreadsheets.Values.clear({}, id, "'" + DRAFT_TAB + "'!A2:G");
  Sheets.Spreadsheets.Values.update({ values: [DRAFT_HEAD] }, id, "'" + DRAFT_TAB + "'!A1:G1", { valueInputOption: 'RAW' });
}

/** The doc's last-updated time (ms) as a string, or '' when it can't be read. */
function docStamp_(docId) {
  try { return String(DriveApp.getFileById(docId).getLastUpdated().getTime()); } catch (e) { return ''; }
}

/** "0900hr", "09:00", "9:00", "0900" -> "0900hr"; anything else (TBC) as it is. */
function draftTime_(t) {
  t = String(t || '').trim();
  var m = /^(\d{1,2}):?(\d{2})\s*(?:hr?s?)?$/i.exec(t);
  if (m && +m[1] < 24 && +m[2] < 60) return (m[1].length < 2 ? '0' : '') + m[1] + m[2] + 'hr';
  return t.slice(0, 20) || 'TBC';
}

/** "2026-12-17", "17 Dec", "17 December 2026" -> "2026-12-17" when it is one of the trip's days, else ''. */
function draftDay_(v, days) {
  var s = String(v || '').trim(), iso = '';
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) iso = s.slice(0, 10);
  else {
    var m = /^(\d{1,2})\s+([A-Za-z]{3})/.exec(s);
    if (m) {
      var short = (+m[1]) + ' ' + m[2].charAt(0).toUpperCase() + m[2].slice(1, 3).toLowerCase();
      var hit = days.filter(function (d) { return d.short === short; })[0];
      iso = hit ? hit.iso : '';
    }
  }
  return days.some(function (d) { return d.iso === iso; }) ? iso : '';
}

function draftLines_(v) {
  return String(v == null ? '' : v).split(/\r?\n/).map(function (l) { return l.replace(/\s+$/, ''); })
    .filter(function (l) { return l.trim(); }).slice(0, 15).map(function (l) { return l.slice(0, 400); });
}

/** Draft plan tab values (header first) -> {intro, days: {iso: [item]}, backups: [item], used, skipped}. */
function draftPlanRows_(values, start, end) {
  var days = tripDays_(start, end), plan = { intro: '', days: {}, backups: [], used: 0, skipped: 0 };
  (values || []).slice(1, DRAFT_MAX_ROWS + 1).forEach(function (r) {
    // the Sheets API leaves out a row's empty cells at the end (no For on most rows): read all 7 columns
    var cells = r || [];
    r = [0, 1, 2, 3, 4, 5, 6].map(function (i) { return String(cells[i] == null ? '' : cells[i]); });
    var name = r[3].replace(/\s+/g, ' ').trim().slice(0, 200), day = r[0].trim();
    if (!name) return;
    if (/^intro$/i.test(day)) { plan.intro = String(r[3]).trim().slice(0, 600); plan.used++; return; }
    var item = { time: draftTime_(r[1]), type: r[2].trim().toLowerCase().replace(/:+$/, ''), name: name,
      info: draftLines_(r[4]), notes: draftLines_(r[5]), forLine: r[6].replace(/\s+/g, ' ').trim().replace(/^for:\s*/i, '').slice(0, 200) };
    if (/^back-?up/i.test(day)) { plan.backups.push(item); plan.used++; return; }
    var iso = draftDay_(day, days);
    if (!iso) { plan.skipped++; return; }
    (plan.days[iso] = plan.days[iso] || []).push(item);
    plan.used++;
  });
  return plan;
}

// type words that go on their own bold line above the name (Parser.js TYPE_WORDS reads them back)
var DRAFT_TYPE_LINE = { breakfast: 'Breakfast', lunch: 'Lunch', dinner: 'Dinner', snack: 'Snack', coffee: 'Coffee', activity: 'Activity',
  shopping: 'Shopping', show: 'Show', train: 'Train', transfer: 'Transfer', transport: 'Transport' };
var DRAFT_NO_LINE = ['drive', 'car', 'check-out', 'checkout', 'other'];

/**
 * The trip's dates widened to cover every dated (YYYY-MM-DD) row of the Draft plan, at most SETUP_MAX_DAYS days:
 * {start, end}. Their uploaded plan is the truth, so a plan that runs past the dates typed in moves the trip.
 * A plan longer than the limit keeps its first days. fit (rough dates): the dates become exactly the plan's days.
 */
function draftSpan_(values, start, end, fit) {
  var lo = fit ? '' : start, hi = fit ? '' : end;
  (values || []).slice(1, DRAFT_MAX_ROWS + 1).forEach(function (r) {
    var d = String((r || [])[0] || '').trim(), n = String((r || [])[3] || '').trim();
    if (!n || !/^\d{4}-\d{2}-\d{2}$/.test(d) || isNaN(Date.parse(d + 'T12:00:00Z'))) return;
    if (!lo || d < lo) lo = d;
    if (!hi || d > hi) hi = d;
  });
  if (!lo) { lo = start; hi = end; }
  var max = new Date(Date.parse(lo + 'T12:00:00Z') + (SETUP_MAX_DAYS - 1) * 864e5).toISOString().slice(0, 10);
  return { start: lo, end: hi > max ? max : hi };
}

/** "2027-01-03" -> "3 Jan 2027". */
function draftDateText_(iso) {
  var d = new Date(iso + 'T12:00:00Z');
  return d.getUTCDate() + ' ' + MONTH_ABBR[d.getUTCMonth()] + ' ' + d.getUTCFullYear();
}

/** One plan item as the three cells of a Kansai-layout row: [time, activity, notes] HTML. */
function draftCells_(it) {
  function p(html) { return '<p>' + html + '</p>'; }
  var act = '', t = it.type, name = esc_(it.name), plain = false;
  if (t === 'flight') {
    if (!/\b(departure|arrival)\b/i.test(it.name)) act += p('<b>Flight</b>');
    act += p('<b>' + name + '</b>'); plain = true;   // the flight number and times go on plain lines under it
  } else if (t === 'hotel') {
    if (/^check[\s-]?(in|out)\b/i.test(it.name)) act += p('<b>' + name + '</b>');
    else {
      // " [Added]" and " - TO BOOK" go on the Check-in line, where Parser.js reads a row's tags and status
      var tail = (/(\s*\[(?:yours|added)\])?(\s*-\s*(?:TO BOOK|BOOKED))?\s*$/i.exec(it.name) || [''])[0];
      act += p('<b>Check-in to hotel' + esc_(tail) + '</b>') + p('<b>' + esc_(it.name.slice(0, it.name.length - tail.length).trim() || it.name) + '</b>');
    }
  } else {
    var line = DRAFT_TYPE_LINE[t] || (DRAFT_NO_LINE.indexOf(t) > -1 ? '' : 'Activity');
    if (/^(drive|collect car|return car|leave|walk)\b/i.test(it.name)) line = '';
    act += (line ? p('<b>' + line + '</b>') : '') + p('<b>' + name + '</b>');
  }
  it.info.forEach(function (l) { act += p(plain ? esc_(l.trim()) : '<i>' + esc_(l.trim()) + '</i>'); });
  var notes = '', open = false, subOpen = false;
  it.notes.forEach(function (l) {
    var sub = /^\s*-\s+/.test(l), txt = esc_(l.replace(/^\s*-\s+/, '').trim());
    if (sub && open) { notes += (subOpen ? '' : '<ul>') + '<li>' + txt + '</li>'; subOpen = true; return; }
    if (subOpen) { notes += '</ul>'; subOpen = false; }
    notes += (open ? '</li>' : '<ul>') + '<li>' + txt; open = true;
  });
  if (subOpen) notes += '</ul>';
  if (open) notes += '</li></ul>';
  return [esc_(it.time), act, notes];
}

/** A Back-up Food List entry: the name in bold, the italic "For:" line, then its info (italic) and notes (plain). */
function draftBackupHtml_(it) {
  var h = '<p><b>' + esc_(it.name) + '</b></p>';
  if (it.forLine) h += '<p><i>For: ' + esc_(it.forLine) + '</i></p>';
  it.info.forEach(function (l) { h += '<p><i>' + esc_(l.trim()) + '</i></p>'; });
  it.notes.forEach(function (l) { h += '<p>' + esc_(l.replace(/^\s*-\s+/, '').trim()) + '</p>'; });
  return h;
}

/** The trip's private draft row that the task has finished ("Plan ready"), or null. */
function planReadyRow_(rows) {
  return (rows || []).filter(function (m) { return String(m.status).trim().toLowerCase() === PLAN_READY && DRAFT_ROW_RE.test(m.text); }).pop() || null;
}

/**
 * A "Plan ready" draft row: writes the Draft plan tab into a new doc in the Kansai layout, points the trip at it,
 * bins (or keeps, renamed) the setup doc and marks the row Done. Returns true when it wrote the doc.
 * Only for a private draft registered on the Members sheet's Trips tab (every Start a trip trip is).
 */
function writeDraftPlan_(trip, id, rows) {
  if (tripDraft_(trip) !== 'private' || !planReadyRow_(rows)) return false;
  var lock = tryScriptLock_(20000);
  if (!lock) return false;
  try {
    var m = planReadyRow_(inboxRows_(id));
    if (!m) return false;
    var reg = membersRows_('Trips').filter(function (r) { return String(r.Key) === trip.key; })[0];
    if (!reg) throw new Error('draft trip not on the Members Trips tab: ' + trip.key);
    var res = inboxD1Trip_(id) ? { values: [DRAFT_HEAD].concat((bridge_('draftRows', { trip: inboxD1Trip_(id) }).rows || []).slice(0, DRAFT_MAX_ROWS)) }
      : Sheets.Spreadsheets.Values.get(id, "'" + DRAFT_TAB + "'!A1:G" + (DRAFT_MAX_ROWS + 1), { valueRenderOption: 'FORMATTED_VALUE' });
    // their plan is the truth (JY 5 Dec 2026): when its days run outside the trip's dates, the trip moves to fit
    var rough = null;
    try { rough = roughDates_(trip.key); } catch (e0) { /* widen only */ }
    var span = draftSpan_(res.values, trip.start, trip.end, !!rough), moved = span.start !== trip.start || span.end !== trip.end;
    var plan = draftPlanRows_(res.values, span.start, span.end);
    if (!plan.used) throw new Error('the Draft plan tab is empty');
    plan.saved = savesUnplaced_(draftSaves_(trip.key).list, plan);  // their saves the draft didn't place stay in the Saved lists
    if (moved) {
      var was = trip.start;
      membersUpdate_('Trips', reg._row, { 'Start': span.start, 'End': span.end });
      trip.start = span.start; trip.end = span.end;
      try {
        if (trip.sheet) Sheets.Spreadsheets.Values.update({ values: [[span.start], [span.end]] }, trip.sheet, setupDatesRange_(trip.sheet), { valueInputOption: 'USER_ENTERED' });
      } catch (e3) { logError_(e3, { fn: 'writeDraftPlan sheet dates', trip: trip.key }); }
    }
    var old = DriveApp.getFileById(trip.doc), folderId = String(reg.Folder || '') || old.getParents().next().getId();
    // the trip folder is named "YY-MM Place" from the start: when the dates moved to another month, its name follows
    if (moved && was && was.slice(0, 7) !== trip.start.slice(0, 7)) {
      try {
        var fo = DriveApp.getFolderById(folderId), fn = String(fo.getName()), pre = was.slice(2, 4) + '-' + was.slice(5, 7) + ' ';
        if (fn.indexOf(pre) === 0) fo.setName(trip.start.slice(2, 4) + '-' + trip.start.slice(5, 7) + ' ' + fn.slice(pre.length));
      } catch (e4) { logError_(e4, { fn: 'writeDraftPlan folder name', trip: trip.key }); }
    }
    var spec = { name: trip.name, start: trip.start, end: trip.end, place: trip.place || trip.name };
    var newId = createDocFromHtml_(old.getName(), tripDocHtml_(spec, plan), folderId);
    membersUpdate_('Trips', reg._row, { 'Doc': newId });
    var kept = draftSetting_(trip.key, 'Draft doc');
    try {
      if (kept && String(kept.Value) && String(kept.Value) === docStamp_(trip.doc)) old.setTrashed(true);
      else old.setName(old.getName() + ' (before first draft)');
    } catch (e) { logError_(e, { fn: 'writeDraftPlan old doc', trip: trip.key }); }
    var cache = CacheService.getScriptCache();
    cache.remove('trips-list'); cache.remove('trip-data-gz-' + trip.key); cache.remove('trip-data-last-' + trip.key);
    // the draft is the starting point: no "changes since this morning" for every stop it wrote (Changes.js)
    try { PropertiesService.getScriptProperties().deleteProperty('SNAP_' + trip.key); } catch (e2) { /* optional */ }
    var reply = String(m.reply || '');
    if (moved) reply += (reply ? '\n' : '') + 'The trip now runs ' + draftDateText_(span.start) + ' to ' + draftDateText_(span.end) + ', to fit your plan.';
    if (plan.skipped) reply += (reply ? '\n' : '') + plan.skipped + ' planned item' + (plan.skipped > 1 ? 's were' : ' was') + ' outside the trip dates and left out.';
    inboxSet_(id, m.row, { status: 'Done', reply: reply });
    m.status = 'Done'; m.reply = reply;
    trip.doc = newId;
    return true;
  } finally { lock.releaseLock(); }
}

/** getInbox's hook: writes a finished draft into the doc. Never throws (the page keeps showing "Writing"). */
function draftInboxHook_(trip, id, rows) {
  if (tripDraft_(trip) !== 'private') return rows;
  try {
    if (writeDraftPlan_(trip, id, rows)) rows = inboxRows_(id);
  } catch (err) { logError_(err, { fn: 'writeDraftPlan', trip: trip.key }); }
  // a plan the app hasn't written yet still shows as being written
  return rows.map(function (r) { return String(r.status).trim().toLowerCase() === PLAN_READY ? Object.assign({}, r, { status: 'Drafting' }) : r; });
}
