/**
 * Visa and entry in Good to know (JY 4 Dec 2026). The page works out, from the trip itself, which arrival forms the
 * group needs (its ENTRY table) and helps fill them in with copy buttons; nothing is ever sent to an official site
 * from here. The backend only keeps two small things per trip, so the whole group sees them:
 *   - each traveller's passport: 'SG' (Singapore, the default when nothing is saved) or 'XX' (another passport);
 *   - who has done which form: { label: { formId: 'yyyy-mm-dd' } }.
 * No passport numbers, names as on the passport, dates of birth or QR codes are kept here: passport details the
 * person types into the Fill-in helper stay on their own phone.
 * Stored as JSON in the Members sheet's "Trip settings" tab (Setting "Entry"), one row per trip, changed in place.
 */
var ENTRY_PASSPORTS = ['SG', 'XX'];
var ENTRY_FORM_RE = /^[a-z0-9-]{2,24}$/;
var ENTRY_MAX = 20000;  // characters of JSON per trip (a Sheets cell holds 50,000)

function entryRow_(tripKey) {
  return membersRows_('Trip settings').filter(function (r) { return r.Trip === tripKey && String(r.Setting).toLowerCase() === 'entry'; })[0];
}

function entryOf_(r) {
  var e = {};
  try { e = JSON.parse(String((r && r.Value) || '{}')) || {}; } catch (err) { e = {}; }
  return { passports: e.passports && typeof e.passports === 'object' ? e.passports : {}, done: e.done && typeof e.done === 'object' ? e.done : {} };
}

/** API: the trip's passports and done ticks. The demo trip has none. */
function getEntry(key, cred) {
  var trip = checkAccess_(key, cred);
  if (ACCESS && ACCESS.kind === 'demo') return JSON.stringify({ passports: {}, done: {} });
  return JSON.stringify(entryOf_(entryRow_(trip.key)));
}

/**
 * API: sets the caller's own passport ('passport', 'SG' or 'XX') or ticks a form done ('done:<formId>', '1' or '').
 * Who: the signed-in member's name, else the name picked on the phone (as for votes). View only travellers can tick
 * their own forms; viewers (not travelling) and the demo trip can't.
 */
function setEntry(key, cred, name, field, value) {
  var trip = checkAccess_(key, cred);
  name = cleanName_(writeAs_(name, true));
  field = String(field || ''); value = String(value == null ? '' : value);
  if (!name) throw new Error('empty');
  var form = /^done:(.+)$/.exec(field);
  if (field === 'passport') { if (ENTRY_PASSPORTS.indexOf(value) < 0) throw new Error('empty'); }
  else if (!form || !ENTRY_FORM_RE.test(form[1])) throw new Error('empty');
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var r = entryRow_(trip.key), e = entryOf_(r);
    if (field === 'passport') {
      if (value === 'SG') delete e.passports[name]; else e.passports[name] = value;
    } else {
      var mine = e.done[name] || {};
      if (value) mine[form[1]] = Utilities.formatDate(new Date(), trip.tz || 'Asia/Singapore', 'yyyy-MM-dd');
      else delete mine[form[1]];
      if (Object.keys(mine).length) e.done[name] = mine; else delete e.done[name];
    }
    var json = JSON.stringify(e);
    if (json.length > ENTRY_MAX) throw new Error('toolong');
    var vals = { 'Value': json, 'Updated': nowText_(), 'Updated by': name };
    if (r) membersUpdate_('Trip settings', r._row, vals);
    else membersAppend_('Trip settings', Object.assign({ 'Trip': trip.key, 'Setting': 'Entry' }, vals));
  } finally { lock.releaseLock(); }
  return getEntry(key, cred);
}
