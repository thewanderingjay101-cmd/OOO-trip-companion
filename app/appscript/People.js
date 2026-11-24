/**
 * The trip's people list (task 25a, JY 23 Nov 2026). For a trip made in the app, the app's list is the master list of
 * travellers and the expense sheet follows it: Start a trip writes everyone into the sheet's Setup tab, and the
 * organiser adds, renames or removes travellers in Manage people, which writes the same change into the sheet.
 * Trips made before this get their list copied once from the sheet's Setup tab the first time the organiser opens
 * Manage people (seedPeople_, JY 23 Nov 2026: the app is the starting point for every trip from then on).
 *
 * Each person: { name: 'Jia Yi', label: 'JY', group: 'Lees', email: 'jy@example.com' }. The label is what the expense
 * sheet, requests and votes use. The list is stored as JSON in the Members sheet's "Trip settings" tab
 * (Setting "People"), one row per trip, changed in place.
 *
 * The expense template has 7 traveller rows (Setup!B6:D12: name, group, share) and 3 group rows (Setup!B15:B17).
 * Nobody grouped: everyone is in one group, "Everyone". Some grouped: anyone left out is a group of one.
 */
var PEOPLE_GROUP_SLOTS = 3;
var PEOPLE_SETUP_FIRST = 6;  // Setup!B6 is the first traveller row

function cleanLabel_(s) { return String(s || '').replace(/[^A-Za-z0-9 ]+/g, '').replace(/\s+/g, ' ').trim().slice(0, 12); }

/** "Jia Yi Lee" -> "JYL", "Kat" -> "KA". */
function labelFrom_(name) {
  var words = String(name || '').replace(/[^A-Za-z0-9 ]+/g, ' ').trim().split(/\s+/).filter(Boolean);
  if (!words.length) return '';
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return words.map(function (w) { return w[0]; }).join('').slice(0, 3).toUpperCase();
}

/** One person, tidied. Throws 'badpeople' when it has no name. */
function cleanPerson_(p) {
  p = p || {};
  var name = String(p.name || '').replace(/\s+/g, ' ').trim().slice(0, 30);
  var label = cleanLabel_(p.label) || labelFrom_(name);
  if (!name && label) name = label;
  if (!name || !label) throw new Error('badpeople');
  return { name: name, label: label, group: String(p.group || '').replace(/\s+/g, ' ').trim().slice(0, 20), email: normEmail_(p.email) };
}

/** Throws 'badpeople' on a repeated label or email, 'toomany' past the sheet's 7 rows, 'toomanygroups' past its 3 groups. */
function checkPeople_(people) {
  if (!people.length) throw new Error('badpeople');
  if (people.length > SETUP_MAX_TRAVELLERS) throw new Error('toomany');
  var labels = {}, emails = {};
  people.forEach(function (p) {
    var k = p.label.toLowerCase();
    if (labels[k] || (p.email && emails[p.email])) throw new Error('badpeople');
    labels[k] = 1; if (p.email) emails[p.email] = 1;
  });
  if (groupNames_(people).length > PEOPLE_GROUP_SLOTS && !allOnOwn_(people)) throw new Error('toomanygroups');
  return people;
}

/** The list for a new trip: the organiser first (their email, whatever was typed), then up to 6 more. */
function cleanPeople_(list, organiser) {
  var people = (Array.isArray(list) ? list : []).slice(0, SETUP_MAX_TRAVELLERS + 1).map(cleanPerson_);
  if (people.length) people[0].email = organiser;
  return checkPeople_(people);
}

function groupOf_(p, people) {
  if (!people.some(function (x) { return x.group; })) return 'Everyone';
  return p.group || p.label;
}

/**
 * Everyone is their own group (a sheet where each traveller's group is their own name, like Danang): nobody is really
 * grouped, so there is no limit of 3. Anyone past the sheet's 3 group rows just has no group total; settling by person
 * covers them.
 */
function allOnOwn_(people) {
  return people.length > 0 && people.every(function (p) { return groupOf_(p, people) === p.label; });
}

function groupNames_(people) {
  var out = [];
  people.forEach(function (p) { var g = groupOf_(p, people); if (out.indexOf(g) < 0) out.push(g); });
  return out;
}

/** The Setup tab ranges for a people list (each person in their own row: row = PEOPLE_SETUP_FIRST + p.slot). */
function peopleSetupValues_(people) {
  var rows = [];
  for (var i = 0; i < SETUP_MAX_TRAVELLERS; i++) rows.push(['', '', '']);
  people.forEach(function (p, i) {
    var slot = typeof p.slot === 'number' ? p.slot : i;
    rows[slot] = [p.label, groupOf_(p, people), 1];
  });
  var groups = groupNames_(people);
  while (groups.length < PEOPLE_GROUP_SLOTS) groups.push('');
  return [
    { range: 'Setup!B6:D12', values: rows },
    { range: 'Setup!B15:B17', values: groups.map(function (g) { return [g]; }) }
  ];
}

/* ---------- stored list ---------- */

function peopleRow_(tripKey) {
  return membersRows_('Trip settings').filter(function (r) { return r.Trip === tripKey && String(r.Setting).toLowerCase() === 'people'; })[0];
}

/** The app's people list for a trip, or null for a trip whose sheet is the master. */
function tripPeople_(tripKey) {
  var r = peopleRow_(tripKey);
  if (!r) return null;
  try { var list = JSON.parse(String(r.Value || '[]')); return Array.isArray(list) ? list : null; } catch (err) { return null; }
}

function savePeople_(tripKey, people, by) {
  var vals = { 'Value': JSON.stringify(people.map(function (p) {
    return { name: p.name, label: p.label, group: p.group || '', slot: p.slot };
  })), 'Updated': nowText_(), 'Updated by': by || '' };
  var r = peopleRow_(tripKey);
  if (r) membersUpdate_('Trip settings', r._row, vals);
  else membersAppend_('Trip settings', Object.assign({ 'Trip': tripKey, 'Setting': 'People' }, vals));
}

/** The trip's traveller labels: the app's list when it has one, else the expense sheet's (Summary "By person"). */
function travellerNames_(trip, data) {
  var people = tripPeople_(trip.key);
  if (people) return people.map(function (p) { return p.label; });
  data = data || getTripData_(trip, false, true);
  return ((data && data.expenses && data.expenses.by_person) || []).map(function (p) { return p.name; });
}

/** Drops the cached trip data so the next open reads the sheet's new travellers. */
function tripDataStale_(trip) {
  var cache = CacheService.getScriptCache();
  cache.remove('trip-data-gz-' + trip.key);
  cache.remove('trip-data-last-' + trip.key);
}

/* ---------- Manage people: add, rename, remove (organiser, app trips only) ---------- */

/**
 * A trip made before the people list (JY 23 Nov 2026): copies its travellers once from the expense sheet's Setup tab
 * (B6:C12, label and group, each in its own row) into the app's list. The sheet is only read. null if it can't be read.
 */
function seedPeople_(trip) {
  if (!trip.sheet) return null;
  var rows;
  try { rows = Sheets.Spreadsheets.Values.get(trip.sheet, 'Setup!B6:C12').values || []; }
  catch (err) { logError_(err, { fn: 'seedPeople', trip: trip.key }); return null; }
  var people = [];
  rows.forEach(function (r, i) {
    var label = String((r || [])[0] || '').trim();
    if (label && i < SETUP_MAX_TRAVELLERS) people.push({ name: label, label: label, group: String((r || [])[1] || '').trim(), slot: i });
  });
  if (!people.length) return null;
  savePeople_(trip.key, people, 'copied from the expense sheet');
  return people;
}

/** The trip's people list, copied from the sheet the first time for a trip made before the list existed. */
function peopleFor_(trip) {
  var people = tripPeople_(trip.key) || seedPeople_(trip);
  if (people) people.forEach(function (p, i) { if (typeof p.slot !== 'number') p.slot = i; });
  return people;
}

function appPeopleAccess_(key, cred) {
  var trip = organiserAccess_(key, cred);
  var people = peopleFor_(trip);
  if (!people) throw new Error('notallowed');
  return { trip: trip, people: people };
}

/**
 * Writes a changed people list into the expense sheet's Setup tab, cell by cell: only cells whose value changes are
 * written. A traveller's default share (column D) is never touched, except 1 for a new row and blank for a cleared
 * one. Group names (B15:B17) keep their rows; a group nobody is in any more is cleared and a new one takes the first
 * empty row. Expenses are never touched here.
 */
function writePeople_(trip, people) {
  checkPeople_(people);
  var cur = Sheets.Spreadsheets.Values.get(trip.sheet, 'Setup!B6:D12').values || [];
  var gcur = (Sheets.Spreadsheets.Values.get(trip.sheet, 'Setup!B15:B17').values || []).map(function (r) { return String((r || [])[0] || ''); });
  var data = [], want = [];
  for (var i = 0; i < SETUP_MAX_TRAVELLERS; i++) want.push(null);
  people.forEach(function (p) { want[p.slot] = p; });
  want.forEach(function (p, i) {
    var row = PEOPLE_SETUP_FIRST + i, c = cur[i] || [], had = String(c[0] || '');
    var b = p ? p.label : '', g = p ? groupOf_(p, people) : '';
    if (had !== b) data.push({ range: 'Setup!B' + row, values: [[b]] });
    if (String(c[1] || '') !== g) data.push({ range: 'Setup!C' + row, values: [[g]] });
    if (p && !had) data.push({ range: 'Setup!D' + row, values: [[1]] });
    if (!p && had) data.push({ range: 'Setup!D' + row, values: [['']] });
  });
  var groups = groupNames_(people);
  var slots = [0, 1, 2].map(function (i) { return groups.indexOf(gcur[i] || '') > -1 ? gcur[i] : ''; });
  groups.forEach(function (g) {
    if (slots.indexOf(g) > -1) return;
    var free = slots.indexOf('');
    if (free < 0) { if (allOnOwn_(people)) return; throw new Error('toomanygroups'); }
    slots[free] = g;
  });
  slots.forEach(function (g, i) { if ((gcur[i] || '') !== g) data.push({ range: 'Setup!B' + (15 + i), values: [[g]] }); });
  if (data.length) Sheets.Spreadsheets.Values.batchUpdate({ valueInputOption: 'USER_ENTERED', data: data }, trip.sheet);
  savePeople_(trip.key, people, ACCESS && ACCESS.email);
  tripDataStale_(trip);
}

/** The Members row for someone being invited as a traveller (Can edit or View only), tagged with their label. */
function tagTraveller_(trip, email, label, role) {
  var r = tripRows_(trip.key).filter(function (m) { return normEmail_(m.Email) === email; })[0];
  var invite = false;
  if (r && String(r.Status || 'Active') !== 'Removed' && String(r.Role) === 'Viewer') throw new Error('onalready');
  if (r && String(r.Status || 'Active') === 'Active') {
    var v = { 'Name': label };
    if (String(r.Role) !== 'Organiser') v.Role = role;
    membersUpdate_('Members', r._row, v);
  } else {
    var vals = { 'Status': 'Invited', 'Role': r && String(r.Role) === 'Organiser' ? 'Organiser' : role, 'Name': label, 'Added': nowText_(), 'Added by': ACCESS.email };
    if (r) membersUpdate_('Members', r._row, vals); else membersAppend_('Members', Object.assign({ 'Trip': trip.key, 'Email': email }, vals));
    invite = true;
  }
  memberCacheClear_(trip.key, email);
  return invite;
}

function cleanRole_(role) { return role === 'View only' ? 'View only' : 'Can edit'; }

/** Cells in the Expenses tab's Paid by / split columns (G:I) that name a label, as {row, col, value} (row and col 1-based). */
function expenseCellsNaming_(trip, label) {
  var vals = (Sheets.Spreadsheets.Values.get(trip.sheet, 'Expenses!G1:I500').values) || [];
  var out = [], re = new RegExp('(^|[,;/&]\\s*)' + label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(\\s*(?=[,;/&]|$))', 'i');
  vals.forEach(function (r, i) {
    (r || []).forEach(function (c, j) { if (re.test(String(c || ''))) out.push({ row: i + 1, col: 7 + j, value: String(c) }); });
  });
  return out;
}

function colA1_(n) { var s = ''; while (n > 0) { var m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; }

/**
 * API: adds a traveller (organiser). person is JSON {name, label, group, email, role}: role 'Can edit' (default) or
 * 'View only'. With an email they're invited, tagged. They take the next empty row of the expense sheet's Setup tab.
 */
function addTraveller(key, cred, personJson) {
  var a = appPeopleAccess_(key, cred);
  var raw = parseJson_(personJson), p = cleanPerson_(raw), role = cleanRole_(raw.role);
  if (p.email && tripRows_(a.trip.key).some(function (m) { return normEmail_(m.Email) === p.email && m.Name && String(m.Status) !== 'Removed'; })) throw new Error('onalready');
  var used = a.people.map(function (x) { return x.slot; }), slot = -1;
  for (var i = 0; i < SETUP_MAX_TRAVELLERS; i++) if (used.indexOf(i) < 0) { slot = i; break; }
  if (slot < 0) throw new Error('toomany');
  p.slot = slot;
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  var invite = false;
  try {
    var row = (Sheets.Spreadsheets.Values.get(a.trip.sheet, 'Setup!B' + (PEOPLE_SETUP_FIRST + slot) + ':B' + (PEOPLE_SETUP_FIRST + slot)).values || [[]])[0] || [];
    if (String(row[0] || '').trim()) throw new Error('sheetrow');  // the sheet has someone the list doesn't: never write over them
    writePeople_(a.trip, a.people.concat([p]));
    if (p.email) invite = tagTraveller_(a.trip, p.email, p.label, role);
  } finally { lock.releaseLock(); }
  if (invite) {
    try { sendInvite_(a.trip, p.email, displayName_(ACCESS.email, tripRows_(a.trip.key))); }
    catch (err) { if (err.message !== 'mailcap') logError_(err, { fn: 'addTraveller', trip: a.trip.key }); }
  }
  return getPeople(key, cred);
}

/** API: invites a traveller already on the list (organiser), as Can edit or View only, tagged with their label. */
function inviteTraveller(key, cred, label, email, role) {
  var a = appPeopleAccess_(key, cred);
  var p = a.people.filter(function (x) { return x.label === label; })[0];
  if (!p) throw new Error('nomember');
  email = normEmail_(email);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('bademail');
  var rows = tripRows_(a.trip.key);
  if (rows.some(function (m) { return m.Name === label && String(m.Status) !== 'Removed' && normEmail_(m.Email) !== email; })) throw new Error('taken');
  if (rows.some(function (m) { return normEmail_(m.Email) === email && m.Name && m.Name !== label && String(m.Status) !== 'Removed'; })) throw new Error('onalready');
  inviteCount_(a.trip, 1);
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  var invite;
  try { invite = tagTraveller_(a.trip, email, label, cleanRole_(role)); } finally { lock.releaseLock(); }
  if (invite) sendInvite_(a.trip, email, displayName_(ACCESS.email, tripRows_(a.trip.key)));
  return getPeople(key, cred);
}

/**
 * API: renames a traveller (organiser). to is JSON {name, label}. A new label goes into the Setup tab, the trip's
 * members, the trip inbox's From column, and every Expenses cell in Paid by and the split columns (G:I) that names
 * the old label, one cell at a time. Nothing else in the sheet is touched.
 */
function renameTraveller(key, cred, label, toJson) {
  var a = appPeopleAccess_(key, cred);
  var p = a.people.filter(function (x) { return x.label === label; })[0];
  if (!p) throw new Error('nomember');
  var to = parseJson_(toJson);
  var name = String(to.name || p.name).replace(/\s+/g, ' ').trim().slice(0, 30) || p.name;
  var nl = cleanLabel_(to.label) || p.label;
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var old = p.label;
    a.people.forEach(function (x) { if (x.group === old && nl !== old) x.group = nl; });
    p.name = name; p.label = nl;
    writePeople_(a.trip, a.people);
    if (nl !== old) {
      var cells = expenseCellsNaming_(a.trip, old);
      if (cells.length) {
        var re = new RegExp('(^|[,;/&]\\s*)' + old.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(\\s*(?=[,;/&]|$))', 'gi');
        Sheets.Spreadsheets.Values.batchUpdate({ valueInputOption: 'RAW', data: cells.map(function (c) {
          return { range: 'Expenses!' + colA1_(c.col) + c.row, values: [[c.value.replace(re, '$1' + nl + '$2')]] };
        }) }, a.trip.sheet);
      }
      tripRows_(a.trip.key).forEach(function (m) {
        if (m.Name === old) { membersUpdate_('Members', m._row, { 'Name': nl }); memberCacheClear_(a.trip.key, m.Email); }
      });
      renameInInbox_(a.trip, old, nl);
      tripDataStale_(a.trip);
    }
  } finally { lock.releaseLock(); }
  return getPeople(key, cred);
}

/** The trip inbox's From cells that are exactly the old label get the new one. */
function renameInInbox_(trip, old, nl) {
  var id = PropertiesService.getScriptProperties().getProperty('INBOX_' + trip.key);
  if (!id) return;
  try {
    var vals = Sheets.Spreadsheets.Values.get(id, 'Inbox!A1:Z2000').values || [];
    var col = (vals[0] || []).indexOf('From');
    if (col < 0) return;
    var data = [];
    vals.forEach(function (r, i) { if (i > 0 && r[col] === old) data.push({ range: 'Inbox!' + colA1_(col + 1) + (i + 1), values: [[nl]] }); });
    if (data.length) Sheets.Spreadsheets.Values.batchUpdate({ valueInputOption: 'RAW', data: data }, id);
  } catch (err) { logError_(err, { fn: 'renameInInbox', trip: trip.key }); }
}

/** API: removes a traveller with no expenses (organiser). Their member row stays; only the name link goes. */
function removeTraveller(key, cred, label) {
  var a = appPeopleAccess_(key, cred);
  var p = a.people.filter(function (x) { return x.label === label; })[0];
  if (!p) throw new Error('nomember');
  if (a.people.length < 2) throw new Error('self');
  if (expenseCellsNaming_(a.trip, label).length) throw new Error('inuse');
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    writePeople_(a.trip, a.people.filter(function (x) { return x !== p; }));
    tripRows_(a.trip.key).forEach(function (m) {
      if (m.Name === label) { membersUpdate_('Members', m._row, { 'Name': '' }); memberCacheClear_(a.trip.key, m.Email); }
    });
  } finally { lock.releaseLock(); }
  return getPeople(key, cred);
}

function parseJson_(s) {
  if (s && typeof s === 'object') return s;
  try { var o = JSON.parse(String(s || '{}')); return o && typeof o === 'object' ? o : {}; } catch (err) { return {}; }
}
