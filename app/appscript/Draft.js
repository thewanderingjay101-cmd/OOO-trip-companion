/**
 * Start a trip with a first draft (tasks 25b, 27, 28 and 29, 26 Nov 2026). The draft writer is a Claude task on JY's
 * plan, like Apply now (it can use the itinerary and food vetting skills, and has no 6-minute limit); it moves to the
 * API engine with task 34.
 *
 * Two doors on Start a trip, after the usual steps (the trip, who's coming, groups, how people open it):
 *   - Plan it for me: a short brief (pace, what they like, must-dos, food, notes).
 *   - I already have a plan: a file (PDF, Word, photo, text) or pasted text, saved in the new trip's folder.
 * createTrip makes the trip as before, then startDraft_ marks it a private draft (Trip settings "Draft" = private),
 * holds the invites, adds a "Drafting" inbox row from the organiser (private to them, the plan file in column H),
 * logs a Runs row (DRAFT-…, 0 credits, so its cost shows on the spend page) and starts the draft task (DRAFT_FIRE_URL,
 * DRAFT_FIRE_TOKEN). The task writes the plan into the trip's doc (uploaded items tagged "[Yours]", the rest "[Added]")
 * and finishes the row: Status Done, Reply "What we found" and "To fill in".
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
  return membersRows_('Trip settings').filter(function (r) { return r.Trip === key && String(r.Setting).toLowerCase() === name.toLowerCase(); })[0] || null;
}

function setDraftSetting_(key, name, value, by) {
  var row = draftSetting_(key, name), vals = { 'Value': value, 'Updated': nowText_(), 'Updated by': by || '' };
  if (row) membersUpdate_('Trip settings', row._row, vals);
  else membersAppend_('Trip settings', Object.assign({ 'Trip': key, 'Setting': name }, vals));
}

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
  var label = (spec.people && spec.people[0] && spec.people[0].label) || (spec.travellers && spec.travellers[0]) || 'Organiser';
  var sv = draft.saves ? draft.saves.food.length + draft.saves.places.length : 0;
  var msg = ((draft.mode === 'upload' ? 'Write the first draft of the plan from my plan (in the trip folder), and fill the gaps.' :
    'Write the first draft of the plan. ' + briefText_(draft.brief)) + (sv ? ' Start from my ' + sv + ' saves in the doc\'s Saved lists.' : '')).slice(0, MSG_MAX);
  var now = Utilities.formatDate(new Date(), trip.tz, 'yyyy-MM-dd HH:mm');
  Sheets.Spreadsheets.Values.append({ values: [[now, label, msg, 'Drafting', '', '', '', link]] }, id, 'Inbox!A:H', { valueInputOption: 'RAW', insertDataOption: 'INSERT_ROWS' });
  var rows = inboxRows_(id), row = rows.length ? rows[rows.length - 1].row : '';
  return fireDraft_(trip, id, row, draft, label, email, 'Started');
}

/** Starts the draft task for the trip's Drafting row and logs it on Runs. Never throws; returns the Runs status. */
function fireDraft_(trip, id, row, draft, label, email, status) {
  var ref = newRef_('DRAFT'), session = '', note = draft.mode === 'upload' ? 'First draft from an uploaded plan' : 'First draft from a brief';
  try {
    session = fireTask_('DRAFT_FIRE_URL', 'DRAFT_FIRE_TOKEN', 'First draft from the Just Follow app (' + ref + ', ' + (isTest_() ? 'TEST backend' : 'live') + '). ' +
      'Trip: ' + trip.name + ' (key ' + trip.key + ', ' + trip.start + ' to ' + trip.end + ', time zone ' + trip.tz + (trip.place ? ', ' + trip.place : '') + '). ' +
      'Itinerary doc id: ' + trip.doc + '. Expense sheet id: ' + trip.sheet + '. Inbox spreadsheet id: ' + id + '. Drafting row: ' + row + '. ' +
      'Door: ' + (draft.mode === 'upload' ? 'I already have a plan (their plan is the file or files linked in column H of that row; keep what they planned and tag it [Yours], tag what you add [Added])'
        : 'Plan it for me (brief: ' + briefText_(draft.brief) + ')') + '. ' + savesDraftText_(draft.saves) + placePassText_(trip) + 'Write the draft now, whatever the time.');
    if (!session) throw new Error('DRAFT_FIRE_URL is not set');
  } catch (err) {
    status = 'Failed'; note = String(err && err.message || err).slice(0, 300);
    logError_(err, { fn: 'fireDraft', trip: trip.key, detail: note });
    try { Sheets.Spreadsheets.Values.update({ values: [['Couldn\'t start writing the draft. Tap Try again.']] }, id, 'Inbox!E' + row, { valueInputOption: 'RAW' }); } catch (e2) { /* the banner still offers Try again */ }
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
  var m = id ? inboxRows_(id).filter(function (x) { return String(x.status).trim().toLowerCase() === 'drafting' && DRAFT_ROW_RE.test(x.text); }).pop() : null;
  if (!m) throw new Error('nothing');
  var last = membersRows_('Runs').filter(function (r) { return r.Trip === trip.key && /^DRAFT-/.test(r.Run); }).pop();
  var failed = /^couldn't start/i.test(String(m.reply || ''));
  if (!failed && last && Date.now() - new Date(last.Time).getTime() < DRAFT_RETRY_MS) throw new Error('busy');
  if (failed) Sheets.Spreadsheets.Values.update({ values: [['']] }, id, 'Inbox!E' + m.row, { valueInputOption: 'RAW' });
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
  var lock = LockService.getScriptLock(), st;
  try {
    lock.waitLock(5000);
    st = JSON.parse(cache.get(key) || 'null');
    if (!st) return { ok: false, error: 'nopass' };
    if (st.n >= PLACE_PASS_MAX) return { ok: false, error: 'cap' };
    st.n++; cache.put(key, JSON.stringify(st), 21600);
  } catch (e) { return { ok: false, error: 'busy' }; } finally { try { lock.releaseLock(); } catch (e2) {} }
  var name = String(p.place || '').replace(/[\r\n<>()]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);
  var near = /^\s*(-?\d{1,2}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)\s*$/.exec(String(p.near || ''));
  if (!name) return { ok: false, error: 'noplace' };
  var g = placeFacts_(name + (near ? ' (' + (+near[1]).toFixed(5) + ', ' + (+near[2]).toFixed(5) + ')' : ''), st.tz);
  return g ? { ok: true, google: g } : { ok: false, error: 'notfound' };
}
