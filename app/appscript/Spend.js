/**
 * Claude spend page (upgrade task 40, built 26 Nov 2026): the first admin screen, at justfollow.app/admin/.
 *
 * Every Apply now and question run uses JY's Claude plan. The daily usage collector writes each run's model, steps,
 * tokens and list-price cost onto its Runs or Questions row (README "Claude usage and cost per run"). getSpend hands
 * those rows to the admin page, which does the sums. It only reads: Runs, Questions, Prices, the trip names and the
 * Members tab (to put a name beside each email).
 *
 * Who can open it: someone signed in (email sign-in) whose email is in script property ADMIN_EMAILS (comma list),
 * or, when that is unset, ADMIN_EMAIL (the help-request inbox). Anyone else gets 'notadmin'.
 */
var SPEND_DAYS = 120;  // rows older than this aren't sent

function adminEmails_() {
  var p = PropertiesService.getScriptProperties();
  var list = String(p.getProperty('ADMIN_EMAILS') || '').trim() || String(p.getProperty('ADMIN_EMAIL') || '');
  return list.split(/[\s,;]+/).map(normEmail_).filter(String);
}

function spendNum_(v) { var n = Number(v); return isFinite(n) && v !== '' ? n : null; }

/** One Runs or Questions row as the page needs it. Questions that joined another start have no session or cost. */
function spendRow_(r, kind) {
  var rows = String(r.Row != null && kind === 'question' ? r.Row : r.Rows || '').split(',').filter(function (x) { return String(x).trim(); }).length;
  return {
    kind: kind, id: String(r.Run || r.Ask || ''), time: String(r.Time || ''), trip: String(r.Trip || ''), status: String(r.Status || ''),
    // who started it (admins only see this page): the signed-in email, else the name a PIN phone sent under
    email: normEmail_(r.Email), name: String(r.Name || '').slice(0, 40),
    credits: Number(r.Credits) || 0, rows: rows, session: /^https:\/\/claude\.ai\//.test(String(r.Session || '')) ? String(r.Session) : '',
    note: String(r.Note || '').slice(0, 120), model: String(r.Model || ''), steps: spendNum_(r.Steps),
    input: spendNum_(r['Input tokens']), cacheWrite: spendNum_(r['Cache write']), cacheRead: spendNum_(r['Cache read']),
    output: spendNum_(r['Output tokens']), cost: spendNum_(r['Cost (US$)']), secs: spendNum_(r['Duration (s)']),
    collected: !!String(r['Collected at'] || '').trim()
  };
}

/** API: everything the spend page shows, for an admin's session token. */
function getSpend(token) {
  var s = checkSession_(token);
  if (!s) throw new Error('signin');
  if (adminEmails_().indexOf(s.email) < 0) throw new Error('notadmin');
  var since = Date.now() - SPEND_DAYS * 864e5;
  var recent = function (r) { var t = new Date(r.Time).getTime(); return isFinite(t) && t >= since; };
  var runs = membersRows_('Runs').filter(recent).map(function (r) { return spendRow_(r, 'apply'); });
  var qs = membersRows_('Questions').filter(recent).map(function (r) { return spendRow_(r, 'question'); });
  var people = {};  // email -> name on the trip (the first one found)
  membersRows_('Members').forEach(function (m) { var e = normEmail_(m.Email); if (e && m.Name && !people[e]) people[e] = String(m.Name); });
  var trips = {}, all = getTrips_();
  all.forEach(function (t) { trips[t.key] = t.name; });
  // answer quality (Feedback.js): "Not right?" flags and likely redos, for trips that had a run in the window
  var used = {};
  runs.concat(qs).forEach(function (r) { used[r.trip] = true; });
  var quality = redoStats_(all.filter(function (t) { return used[t.key]; }), since);
  quality.flags = membersRows_('Feedback').filter(recent).map(function (r) {
    return { time: String(r.Time), trip: String(r.Trip), email: normEmail_(r.Email), name: String(r.Name || ''), kind: String(r.Kind || ''),
      request: String(r.Request || ''), reply: String(r.Reply || ''), status: String(r.Status || ''), note: String(r.Note || ''),
      session: /^https:\/\/claude\.ai\//.test(String(r.Session || '')) ? String(r.Session) : '' };
  });
  // what a credit sells for: each pack on sale, so the page can show the cheapest and dearest per credit
  var packs = membersRows_('Prices').filter(function (r) { return r.Id && Number(r.Credits) > 0 && String(r['On sale'] || 'yes').toLowerCase() !== 'no'; })
    .map(function (r) { return { name: String(r.Name || r.Id), credits: Number(r.Credits), price: Number(r.Price) || 0, currency: String(r.Currency || 'SGD') }; });
  return JSON.stringify({ email: s.email, now: isoNow_(), days: SPEND_DAYS, env: isTest_() ? 'test' : 'live',
    runs: runs, questions: qs, trips: trips, people: people, packs: packs, quality: quality });
}
