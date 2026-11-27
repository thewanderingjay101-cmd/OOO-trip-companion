/**
 * Photos and files in the chat bar (upgrade task 30, 26 Nov 2026).
 *
 * The rule (full plan, "Photos and voice notes"): nothing changes the plan until the person has seen it as words.
 * So a photo or PDF is read first and shown back, and only becomes a request when its sender says so:
 *
 *   1. uploadFile saves the file in an "Inbox uploads" folder inside the trip's folder (beside the itinerary doc)
 *      and adds an inbox row with Status "Reading" and the file's link in column H ("Attachment", added to the
 *      inbox's header row the first time). The Message is the sender's note, or "Photo: <file name>".
 *   2. The question task (Ask.js, Haiku) is started for the trip's Reading rows. It opens each file, writes a short
 *      "Here's what I read" into the row's Reply and sets Status "Read". It never touches the plan or the sheet.
 *      If the task can't start now, the row stays Reading and retryAsks_ starts it again on a later inbox read.
 *   3. The sender sees the reading on My requests and taps Send (confirmUpload, with the words they may have edited)
 *      or Cancel (dropUpload). Send turns the row into a normal Waiting request, applied with the next Apply now
 *      at no extra charge. Cancel marks it Cancelled. The file stays in the trip folder either way.
 *
 * Reading, Read and Cancelled rows are private to their sender (inboxFor_ in Ask.js), like questions.
 * Reading is free for now; each person can send UPLOAD_DAILY_MAX files a day (trip-PIN phones share one allowance
 * per trip), and starts count towards the question task's hourly limit per trip.
 */
var UPLOAD_MAX_BYTES = 5 * 1024 * 1024;   // 5 MB; the page shrinks photos to well under this
var UPLOAD_DATA_MAX = Math.ceil(UPLOAD_MAX_BYTES / 3) * 4 + 4;  // the same, as base64 characters
var UPLOAD_DAILY_MAX = 10;
var UPLOAD_TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/heic': 'heic', 'application/pdf': 'pdf' };
var UPLOAD_FOLDER = 'Inbox uploads';
var ATTACH_COL = 'H';
// A receipt (task 32): sent from the Expenses tab, its Message starts "Receipt: ". The reading is one expense line, and
// once sent it stays "Receipt: …", which Apply now always sends to the expense task (isExpense_ in Credits.js).
var RECEIPT_RE = /^receipt:\s*/i;
var READ_PREFIX_RE = /^here'?s what i read:\s*/i;  // the inbox's Attachment column (Time, From, Message, Status, Reply, Done at, Re, Attachment)

/** Puts "Attachment" in the inbox's header row if it isn't there yet. Only writes that one cell. */
function ensureAttachHead_(id) {
  var head = (Sheets.Spreadsheets.Values.get(id, 'Inbox!1:1').values || [[]])[0] || [];
  if (String(head[7] || '') !== 'Attachment') Sheets.Spreadsheets.Values.update({ values: [['Attachment']] }, id, 'Inbox!H1', { valueInputOption: 'RAW' });
}

/** The trip's "Inbox uploads" folder, made inside the folder that holds its itinerary doc (or expense sheet). */
function uploadFolder_(trip) {
  var beside = trip.doc || trip.sheet;
  if (!beside) throw new Error('setup');
  var parents = DriveApp.getFileById(beside).getParents();
  if (!parents.hasNext()) throw new Error('setup');
  var folder = parents.next(), found = folder.getFoldersByName(UPLOAD_FOLDER);
  return found.hasNext() ? found.next() : folder.createFolder(UPLOAD_FOLDER);
}

function readRows_(rows) {
  return rows.filter(function (m) { return String(m.status).trim().toLowerCase() === 'reading'; }).map(function (m) { return m.row; });
}

/**
 * API: send a photo or file to be read. data is the file as base64 (no "data:" prefix). Returns { inbox, status }:
 * status "Started" or "Joined" when the reading task is on its way, "Later" when it will be started on a later read.
 * kind "receipt" (from the Expenses tab) saves the Message as "Receipt: <note or file name>".
 */
function uploadFile(key, cred, from, name, mime, data, note, kind) {
  var trip = checkAccess_(key, cred);
  if (!askOn_()) throw new Error('readoff');
  from = String(writeAs_(from) || '').replace(/\s+/g, ' ').trim().slice(0, 40);
  if (!from) throw new Error('empty');
  mime = String(mime || '').toLowerCase().trim();
  if (!UPLOAD_TYPES[mime]) throw new Error('badfile');
  data = String(data || '').replace(/\s+/g, '');
  if (!data || data.length > UPLOAD_DATA_MAX || /[^A-Za-z0-9+/=_-]/.test(data)) throw new Error(data.length > UPLOAD_DATA_MAX ? 'toobig' : 'badfile');
  note = String(note || '').replace(/\s+/g, ' ').trim();
  var receipt = String(kind || '').toLowerCase() === 'receipt';
  if (receipt) note = note.replace(RECEIPT_RE, '');
  if (note.length > MSG_MAX - (receipt ? 9 : 0)) throw new Error('toolong');
  name = String(name || '').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'photo.' + UPLOAD_TYPES[mime];
  var bytes = Utilities.base64Decode(data.replace(/-/g, '+').replace(/_/g, '/'));
  if (!bytes.length || bytes.length > UPLOAD_MAX_BYTES) throw new Error(bytes.length ? 'toobig' : 'badfile');
  var cache = CacheService.getScriptCache(), rk = 'inbox-rate-' + trip.key;
  var n = Number(cache.get(rk) || 0);
  if (n >= 60) throw new Error('busy');
  cache.put(rk, String(n + 1), 600);
  var id = inboxId_(trip, true);
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    // files sent today by this name on this trip (a trip-PIN phone's name is shared by the trip's PIN phones)
    var today = Utilities.formatDate(new Date(), trip.tz, 'yyyy-MM-dd');
    var sent = inboxRows_(id).filter(function (m) { return m.file && m.from === from && String(m.time).slice(0, 10) === today; }).length;
    if (sent >= UPLOAD_DAILY_MAX) throw new Error('toomany');
    var stamp = Utilities.formatDate(new Date(), trip.tz, 'yyyy-MM-dd HHmm');
    var file = uploadFolder_(trip).createFile(Utilities.newBlob(bytes, mime, stamp + ' ' + from + ' ' + name));
    var link = 'https://drive.google.com/file/d/' + file.getId() + '/view';
    ensureAttachHead_(id);
    var now = Utilities.formatDate(new Date(), trip.tz, 'yyyy-MM-dd HH:mm');
    Sheets.Spreadsheets.Values.append({ values: [[now, from, receipt ? 'Receipt: ' + (note || name) : note || (mime === 'application/pdf' ? 'File: ' : 'Photo: ') + name, 'Reading', '', '', '', link]] },
      id, 'Inbox!A:H', { valueInputOption: 'RAW', insertDataOption: 'INSERT_ROWS' });
    var rows = inboxRows_(id), row = rows.length ? rows[rows.length - 1].row : '';
    var status = startRead_(trip, id, rows, row, from);
    return JSON.stringify({ inbox: inboxFor_(trip, rows, from), status: status });
  } finally { lock.releaseLock(); }
}

/**
 * Starts the question task for the trip's Reading (and Asking) rows, unless it was started moments ago (that run
 * picks this one up) or the trip has used its starts for the hour (a later inbox read starts it). Logs the start on
 * the Questions tab so its cost shows on the spend page. Call while holding the script lock. Never throws.
 */
function startRead_(trip, id, rows, row, from) {
  var asked = membersRows_('Questions'), status = 'Started', session = '', note = 'Read a photo or file';
  var email = ACCESS && ACCESS.kind === 'session' ? ACCESS.email : '';
  if (Date.now() - lastAskStart_(trip, asked) < ASK_BATCH_MS) { status = 'Joined'; note = 'Picked up by the run started just before'; }
  else if (askStartsHour_(trip, asked) >= ASK_STARTS_PER_HOUR) return 'Later';
  else {
    claimAskFire_(trip);
    try { session = fireAsk_(trip, id, askRows_(rows), readRows_(rows)); }
    catch (err) {
      status = 'Failed'; note = String(err && err.message || err).slice(0, 300);
      CacheService.getScriptCache().remove('askfire-' + trip.key);
      logError_(err, { fn: 'uploadFile', trip: trip.key, detail: note });
    }
  }
  // Row stays empty: a question's Row marks it private for good, and a read file becomes a normal request once sent
  membersAppend_('Questions', { 'Time': isoNow_(), 'Ask': newRef_('READ'), 'Trip': trip.key, 'Email': email, 'Name': from, 'Row': '',
    'Credits': 0, 'Status': status, 'Session': session === 'started' ? '' : session, 'Note': note + ' (inbox row ' + row + ')' });
  return status === 'Failed' ? 'Later' : status;
}

/** The sender's own Read row, or throws 'nothing'. */
function myReadRow_(trip, id, from, row, statuses) {
  row = Math.floor(Number(row) || 0);
  var m = inboxRows_(id).filter(function (x) { return x.row === row; })[0];
  if (!m || m.from !== from || !m.file || statuses.indexOf(String(m.status).trim().toLowerCase()) < 0) throw new Error('nothing');
  return m;
}

/** API: the sender has seen what was read and sends it as a request (text: their words, edited or not). */
function confirmUpload(key, cred, from, row, text) {
  var trip = checkAccess_(key, cred);
  from = String(writeAs_(from) || '').replace(/\s+/g, ' ').trim().slice(0, 40);
  text = String(text || '').trim().replace(READ_PREFIX_RE, '').trim();
  if (!from || !text) throw new Error('empty');
  var id = inboxId_(trip, false);
  if (!id) throw new Error('nothing');
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var m = myReadRow_(trip, id, from, row, ['read']);
    // a receipt stays a receipt, so Apply now sends it to the expense task
    if (RECEIPT_RE.test(m.text) && !RECEIPT_RE.test(text)) text = 'Receipt: ' + text;
    if (text.length > MSG_MAX) throw new Error('toolong');
    // Message, Status, Reply (the reading is now in the words the sender sent); Done at and Re untouched
    Sheets.Spreadsheets.Values.update({ values: [[text, 'Waiting', '']] }, id, 'Inbox!C' + m.row + ':E' + m.row, { valueInputOption: 'RAW' });
  } finally { lock.releaseLock(); }
  autoApply_(trip, id);
  return JSON.stringify(inboxFor_(trip, inboxRows_(id), from));
}

/** API: the sender drops a file they sent to be read (while it's being read or once it's read). */
function dropUpload(key, cred, from, row) {
  var trip = checkAccess_(key, cred);
  from = String(writeAs_(from) || '').replace(/\s+/g, ' ').trim().slice(0, 40);
  var id = inboxId_(trip, false);
  if (!id || !from) throw new Error('nothing');
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var m = myReadRow_(trip, id, from, row, ['read', 'reading']);
    Sheets.Spreadsheets.Values.update({ values: [['Cancelled']] }, id, 'Inbox!D' + m.row, { valueInputOption: 'RAW' });
  } finally { lock.releaseLock(); }
  return JSON.stringify(inboxFor_(trip, inboxRows_(id), from));
}

/** Cancels the sender's own open requests (JY 27 Nov 2026: old ones that no longer apply). rows: up to 50 row numbers.
 * Only Waiting and Pending (a question back to them) rows the sender wrote; Apply now leaves Cancelled rows alone.
 * Rows that are already being worked on, voted on or finished are skipped. */
var CANCELLABLE = ['waiting', 'pending', 'needs jy'];
function cancelRequests(key, cred, from, rows) {
  var trip = checkAccess_(key, cred);
  from = String(writeAs_(from) || '').replace(/\s+/g, ' ').trim().slice(0, 40);
  var id = inboxId_(trip, false);
  if (!id || !from) throw new Error('nothing');
  var want = {};
  (Array.isArray(rows) ? rows : [rows]).slice(0, 50).forEach(function (r) { r = Math.floor(Number(r) || 0); if (r >= 2) want[r] = true; });
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  var n = 0;
  try {
    inboxRows_(id).forEach(function (m) {
      if (!want[m.row] || m.from !== from || CANCELLABLE.indexOf(String(m.status).trim().toLowerCase()) < 0) return;
      Sheets.Spreadsheets.Values.update({ values: [['Cancelled']] }, id, 'Inbox!D' + m.row, { valueInputOption: 'RAW' });
      n++;
    });
  } finally { lock.releaseLock(); }
  if (!n) throw new Error('nothing');
  return JSON.stringify(inboxFor_(trip, inboxRows_(id), from));
}
