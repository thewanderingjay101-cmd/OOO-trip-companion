/**
 * Credits, the wallet and Apply now (upgrade tasks 19, 20 and 21; built 22 Nov 2026 as a beta simulation).
 *
 * Switched on only where CREDITS_ON says so: always on the test backend (APP_ENV = test), and on live only when
 * script property CREDITS = on. While it is off, nothing here runs, the page shows no wallet and no Apply now,
 * and no Members tab below is written.
 *
 * Storage: the app's own Members sheet.
 *   Credit log  append-only, the only source of truth. One row per change: Time, Email, Change (+N or -N),
 *               Source (Welcome, Purchase, Trip Pass, Gift, Run, Refund, Manual), Reference, Trip, Lapses on
 *               (yyyy-MM-dd, on positive rows), Note, By. A balance is never stored: it is worked out from the rows.
 *   Prices      the packs on sale (Id, Name, Credits, Price, Currency, Kind, On sale, From, For). Seeded with the
 *               approved prices the first time it is read empty; JY edits prices there. From (yyyy-MM-dd, blank =
 *               always) and For (blank = everyone, "founders" = beta founders) let a price change on a set day:
 *               see prices_ and the pilot prices below (JY, 28 Nov 2026).
 *   Runs        one row per Apply now: Time, Run, Trip, Email, Rows, Credits, Status, Session, Note.
 *
 * Rules (full plan, Credits section): each person has their own credits; the person who taps Apply now pays.
 * Credits can be gifted but not shared. Lapsing credits are spent first, and gifted ones keep their lapse date.
 * Trip Pass and trip top-up credits lapse 30 days after that trip ends; bought packs after 3 years; free credits
 * (Welcome, Gift from the team) after 18 months. Lapsed credits are worked out when the wallet is read (no job).
 *
 * Buying: no payments yet. On the test backend (or with script property PAY_SIM = on) Buy adds the credits as a
 * "Test purchase, no money taken". Stripe comes with task 22.
 *
 * Apply now: charges 1 credit from the tapper and starts the trip inbox run straight away if script properties
 * RUN_FIRE_URL and RUN_FIRE_TOKEN are set (a scheduled task's API trigger in Claude Code: the run takes a few
 * minutes, not seconds). Without them the run is only recorded as Queued. Nothing waiting: no charge. If the run
 * can't be started, the credit is refunded. JY, 22 Nov 2026: no more scheduled updates; every update is an Apply.
 */
// The three tabs (Credit log, Prices, Runs) are listed in MEMBERS_TABS in Members.js.
// Welcome credits (JY, 27 Nov 2026): 3 per account (was 5), given only once the person starts a trip of their own
// (is an Organiser on the Members sheet), so companions get theirs when they start their own trip.
var WELCOME_CREDITS = 3;
// Launch offer (JY, 27 Nov 2026): accounts whose welcome credits are given from the public launch through the June
// holidays get 5 instead of 3. Script property WELCOME_OFFER changes it: "off", or "<credits> <from> <until>"
// such as "5 2027-04-01 2027-06-30" (both days included).
var WELCOME_OFFER = { credits: 5, from: '2027-04-01', until: '2027-06-30' };
// The paid pilot starts here (JY, 28 Nov 2026): the new prices below take over, and anyone who organised a trip
// before this day is a beta founder and keeps the S$12 Trip Pass.
var PILOT_DAY = '2027-03-01';
var FREE_MONTHS = 18, BOUGHT_MONTHS = 36, TRIP_LAPSE_DAYS = 30;
var RUN_COST = 1, RUN_BATCH = 15;     // 1 credit per run; My requests shows "N of 15"
var RUN_AGAIN_MS = 10 * 60e3;         // a second Apply now on the same trip within 10 minutes isn't charged again
var AUTO_DAILY_MAX = 2;               // auto-applies one person can pay for in a day (credit abuse review, JY 26 Nov 2026)
var GIFT_MAX = 100;
// approved 21 Nov 2026 (pricing review); Kind trip = tied to the trip it was bought on, lapses 30 days after it
// Columns: Id, Name, Credits, Price, Currency, Kind, From, For.
var DEFAULT_PRICES = [
  ['pass', 'Trip Pass', 15, 12, 'SGD', 'trip', '', ''],
  ['topup', 'Trip top-up', 10, 6.9, 'SGD', 'trip', '', ''],
  ['w10', 'Wallet pack', 10, 9.9, 'SGD', 'wallet', '', ''],
  ['w25', 'Wallet pack', 25, 19.9, 'SGD', 'wallet', '', ''],
  ['w60', 'Wallet pack', 60, 39.9, 'SGD', 'wallet', '', '']
];
// From the paid pilot (JY, 28 Nov 2026: about S$2 a credit). Same Ids, so they take over from the rows above on
// PILOT_DAY; beta founders keep the S$12 Trip Pass. Wallet packs don't change.
var PILOT_PRICES = [
  ['pass', 'Trip Pass', 15, 29, 'SGD', 'trip', PILOT_DAY, ''],
  ['pass', 'Trip Pass', 15, 12, 'SGD', 'trip', PILOT_DAY, 'founders'],
  ['topup', 'Trip top-up', 5, 9.9, 'SGD', 'trip', PILOT_DAY, '']
];

function creditsOn_() {
  if (isTest_()) return true;
  return String(PropertiesService.getScriptProperties().getProperty('CREDITS') || '').trim().toLowerCase() === 'on';
}
function paySim_() {
  return isTest_() || String(PropertiesService.getScriptProperties().getProperty('PAY_SIM') || '').trim().toLowerCase() === 'on';
}

/** Throws unless credits are on and cred is a signed-in member of the trip. Returns the trip. */
function creditAccess_(key, cred) {
  var trip = checkAccess_(key, cred);
  if (!creditsOn_()) throw new Error('creditsoff');
  if (!ACCESS || ACCESS.kind !== 'session') throw new Error('signin');
  return trip;
}

function isoNow_() { return new Date().toISOString(); }
function isoDay_(d) { return new Date(d).toISOString().slice(0, 10); }
function addMonths_(d, n) { var x = new Date(d); x.setUTCMonth(x.getUTCMonth() + n); return x; }
function addDays_(isoDate, n) { return isoDay_(new Date(isoDate + 'T00:00:00Z').getTime() + n * 864e5); }

/** A day cell as yyyy-MM-dd: text as typed, or a date Sheets turned into a serial number. Blank stays blank. */
function dayCell_(v) {
  if (v === '' || v == null) return '';
  if (typeof v === 'number') return isoDay_(Date.UTC(1899, 11, 30) + Math.floor(v) * 864e5);
  if (Object.prototype.toString.call(v) === '[object Date]') return isoDay_(v);
  return String(v).trim().slice(0, 10);
}

function priceRow_(p) {
  return { 'Id': p[0], 'Name': p[1], 'Credits': p[2], 'Price': p[3], 'Currency': p[4], 'Kind': p[5], 'On sale': 'yes', 'From': p[6], 'For': p[7] };
}

/**
 * Adds the pilot prices (PILOT_PRICES) to a Prices tab that was seeded before them: the From and For header cells
 * if they are missing, then any pilot row not there yet (same Id, From and For). Only appends: existing rows,
 * JY's edits included, are never changed. Runs once by itself on the test backend; on live JY runs
 * addPilotPrices in the editor. Returns how many rows it added.
 */
function addPilotPrices_() {
  membersEnsureCols_('Prices', ['From', 'For']);
  var have = membersRows_('Prices'), added = 0;
  PILOT_PRICES.forEach(function (p) {
    var there = have.some(function (r) {
      return String(r.Id) === p[0] && dayCell_(r.From) === p[6] && String(r.For || '').trim().toLowerCase() === p[7];
    });
    if (!there) { membersAppend_('Prices', priceRow_(p)); added++; }
  });
  PropertiesService.getScriptProperties().setProperty('PILOT_PRICES', 'added');
  return added;
}

/** Editor runner (live): adds the pilot prices to the Prices tab once. Safe to run again: it adds nothing twice. */
function addPilotPrices() {
  Logger.log('Pilot price rows added: %s', addPilotPrices_());
  Logger.log(JSON.stringify(membersRows_('Prices').map(function (r) { delete r._row; return r; })));
}

/**
 * A beta founder (JY, 27 Nov 2026): organised a trip before the paid pilot, so they keep the S$12 Trip Pass.
 * Read from the Members sheet: an Organiser row added before PILOT_DAY.
 */
function founder_(email, members) {
  email = normEmail_(email);
  return !!email && (members || membersRows_('Members')).some(function (r) {
    return String(r.Role) === 'Organiser' && normEmail_(r.Email) === email && dayCell_(r.Added) && dayCell_(r.Added) < PILOT_DAY;
  });
}

/** Starts a trip of their own: an Organiser on any trip (not removed). Welcome credits wait until then. */
function organiser_(email, members) {
  email = normEmail_(email);
  return !!email && (members || membersRows_('Members')).some(function (r) {
    return String(r.Role) === 'Organiser' && normEmail_(r.Email) === email && String(r.Status) !== 'Removed';
  });
}

/**
 * The Prices tab as the packs one person can buy today; seeded with the approved prices the first time it is
 * empty. Rows with the same Id are one pack at different times: the row with the latest From on or before today
 * wins, and a For "founders" row wins over an everyone row for a beta founder (and is skipped for anyone else).
 */
function prices_(email, today) {
  today = today || isoDay_(new Date());
  var rows = membersRows_('Prices').filter(function (r) { return r.Id; });
  var props = PropertiesService.getScriptProperties();
  if (!rows.length) {
    membersEnsureCols_('Prices', ['From', 'For']);
    DEFAULT_PRICES.concat(PILOT_PRICES).forEach(function (p) { membersAppend_('Prices', priceRow_(p)); });
    props.setProperty('PILOT_PRICES', 'added');
    rows = membersRows_('Prices').filter(function (r) { return r.Id; });
  } else if (isTest_() && props.getProperty('PILOT_PRICES') !== 'added') {
    addPilotPrices_();  // test only: live waits for JY to run addPilotPrices
    rows = membersRows_('Prices').filter(function (r) { return r.Id; });
  }
  var isFounder = null, best = {}, order = [];
  rows.forEach(function (r) {
    if (String(r['On sale'] || 'yes').toLowerCase() === 'no' || !(Math.floor(Number(r.Credits) || 0) > 0)) return;
    var from = dayCell_(r.From), who = String(r.For || '').trim().toLowerCase();
    if (from && from > today) return;
    if (who) {
      if (who !== 'founders') return;
      if (isFounder === null) isFounder = founder_(email);
      if (!isFounder) return;
    }
    var id = String(r.Id), cur = best[id];
    if (order.indexOf(id) < 0) order.push(id);
    var rank = (who ? 'b' : 'a') + (from || '0000-00-00');
    if (!cur || rank >= cur.rank) best[id] = { rank: rank, r: r, founder: !!who };
  });
  return order.filter(function (id) { return best[id]; }).map(function (id) {
    var r = best[id].r;
    return { id: id, name: String(r.Name || ''), credits: Math.floor(Number(r.Credits) || 0), price: Number(r.Price) || 0,
      currency: String(r.Currency || 'SGD'), kind: String(r.Kind || 'wallet').toLowerCase() === 'trip' ? 'trip' : 'wallet',
      founder: best[id].founder || undefined };
  });
}

/** Welcome credits for a grant made today: the launch offer inside its window, else WELCOME_CREDITS. */
function welcomeOffer_() {
  var v = String(PropertiesService.getScriptProperties().getProperty('WELCOME_OFFER') || '').trim();
  if (!v) return WELCOME_OFFER;
  if (/^off$/i.test(v)) return null;
  var m = /^(\d+)\s+(\d{4}-\d\d-\d\d)\s+(\d{4}-\d\d-\d\d)$/.exec(v);
  return m ? { credits: Number(m[1]), from: m[2], until: m[3] } : WELCOME_OFFER;
}
function welcomeCredits_(today) {
  var o = welcomeOffer_();
  return o && today >= o.from && today <= o.until ? o.credits : WELCOME_CREDITS;
}

/**
 * Works out one person's credits from the Credit log: positive rows are buckets with a lapse date, negative rows
 * use up the buckets that were still good at the time, soonest-lapsing first. today: yyyy-MM-dd.
 * Returns {balance, buckets (still good, with left > 0), lapsed [{n, on}], rows (this person's log rows)}.
 */
function creditState_(email, today, allRows) {
  email = normEmail_(email);
  var rows = (allRows || membersRows_('Credit log')).filter(function (r) { return normEmail_(r.Email) === email; });
  var buckets = [];
  rows.forEach(function (r) {
    var ch = Math.round(Number(r.Change) || 0), day = String(r.Time || '').slice(0, 10);
    if (ch > 0) { buckets.push({ left: ch, lapses: String(r['Lapses on'] || '9999-12-31').slice(0, 10), source: String(r.Source || ''), free: freeRow_(r) }); return; }
    var need = -ch, gift = String(r.Source) === 'Gift';
    // a gift was paid from giftable credits (see creditTake_), so replay it the same way: those first, then by lapse date
    buckets.filter(function (b) { return b.left > 0 && b.lapses >= day; })
      .sort(function (a, b) { return gift && a.free !== b.free ? (a.free ? 1 : -1) : a.lapses < b.lapses ? -1 : a.lapses > b.lapses ? 1 : 0; })
      .forEach(function (b) { var take = Math.min(b.left, need); b.left -= take; need -= take; });
  });
  var good = buckets.filter(function (b) { return b.left > 0 && b.lapses >= today; });
  var lapsed = buckets.filter(function (b) { return b.left > 0 && b.lapses < today; }).map(function (b) { return { n: b.left, on: b.lapses }; });
  good.sort(function (a, b) { return a.lapses < b.lapses ? -1 : a.lapses > b.lapses ? 1 : 0; });
  var real = good.reduce(function (a, b) { return a + b.left; }, 0), unl = unlimited_(email);
  // unlimited (JY, 25 Nov 2026): a pool that never runs out, spent after the person's own credits
  if (unl) good.push({ left: UNLIMITED_POOL, lapses: '9999-12-31', source: 'Unlimited' });
  var giftable = good.filter(function (b) { return !b.free && b.source !== 'Unlimited'; }).reduce(function (a, b) { return a + b.left; }, 0);
  return { balance: real + (unl ? UNLIMITED_POOL : 0), real: real, giftable: giftable, unlimited: unl, buckets: good, lapsed: lapsed, rows: rows };
}

/**
 * Free credits can be spent but not gifted (credit abuse review, JY 26 Nov 2026): welcome credits, the
 * GRANT_SPEC gift from Just Follow, and the unlimited pool. Otherwise one person could open many accounts and
 * funnel each one's welcome credits into a single wallet.
 */
/**
 * Script property GIFT_ANY_EMAILS (JY, 26 Nov 2026): the emails (JY's own) that may gift free and unlimited credits
 * too. Unset: nobody. Kept in a script property, not here, because the repo is public.
 */
function giftsAny_(email) {
  email = normEmail_(email);
  var list = String(PropertiesService.getScriptProperties().getProperty('GIFT_ANY_EMAILS') || '').split(/[\s,;]+/).map(normEmail_);
  return !!email && list.indexOf(email) >= 0;
}

function freeRow_(r) {
  // a refund of free credits is written By "Just Follow" too, so it stays free (see creditTake_)
  var src = String(r.Source || '');
  return src === 'Welcome' || ((src === 'Gift' || src === 'Refund') && String(r.By || '') === 'Just Follow');
}

/**
 * Unlimited credits (JY, 25 Nov 2026): script property UNLIMITED_EMAILS, a comma separated list. Those people
 * never run out. Their Apply now, questions and gifts are still logged as usual; gifts they give lapse like free
 * credits (18 months).
 */
var UNLIMITED_POOL = 1000000;
function unlimited_(email) {
  email = normEmail_(email);
  if (!email) return false;
  return String(PropertiesService.getScriptProperties().getProperty('UNLIMITED_EMAILS') || '').split(/[\s,;]+/)
    .map(normEmail_).indexOf(email) > -1;
}

/** Which buckets n credits would come out of now (soonest-lapsing first): [{n, lapses}]. Throws 'nocredits'. */
function creditTake_(st, n, gift) {
  if (st.balance < n) throw new Error('nocredits');
  // a gift only comes out of credits the person bought or was given by someone else (freeRow_)
  if (gift && st.giftable < n) throw new Error('giftfree');
  var out = [], need = n;
  st.buckets.forEach(function (b) {
    if (!need || (gift && (b.free || b.source === 'Unlimited'))) return;
    var take = Math.min(b.left, need);
    if (take) { out.push({ n: take, lapses: b.source === 'Unlimited' ? isoDay_(addMonths_(new Date(), FREE_MONTHS)) : b.lapses, free: !!b.free || b.source === 'Unlimited' }); need -= take; }
  });
  return out;
}

function creditRow_(o) {
  membersAppend_('Credit log', { 'Time': o.time || isoNow_(), 'Email': normEmail_(o.email), 'Change': o.change, 'Source': o.source,
    'Reference': o.ref || '', 'Trip': o.trip || '', 'Lapses on': o.lapses || '', 'Note': o.note || '', 'By': o.by || '' });
}

function newRef_(prefix) { return prefix + '-' + Utilities.getUuid().replace(/-/g, '').slice(0, 10).toUpperCase(); }

/**
 * Welcome credits (3, or the launch offer's 5), once per person, the first time their wallet is read after they
 * start a trip of their own (JY, 27 Nov 2026): a companion on someone else's trip gets none until then, and nothing
 * is written for them, so it is checked again next time. Also gives the GRANT_SPEC gift
 * (grantCredits in Ask.js) to anyone it covers who doesn't have it yet, so friends who join a listed trip later
 * get theirs when they first open their wallet, with no editor run (JY, 25 Nov 2026). Returns true if it added any.
 */
function ensureWelcome_(email, st) {
  var added = false;
  if (!st.rows.some(function (r) { return String(r.Source) === 'Welcome'; }) && organiser_(email)) {
    // one set of welcome credits per real inbox (credit abuse review, JY 26 Nov 2026): name+1@gmail.com and
    // n.a.m.e@gmail.com are the same inbox as name@gmail.com. A second address gets a 0 row so this is checked once.
    var canon = canonEmail_(email), had = membersRows_('Credit log').some(function (r) {
      return String(r.Source) === 'Welcome' && Number(r.Change) > 0 && normEmail_(r.Email) !== normEmail_(email) && canonEmail_(r.Email) === canon;
    });
    creditRow_({ email: email, change: had ? 0 : welcomeCredits_(isoDay_(new Date())), source: 'Welcome', ref: newRef_('WEL'), lapses: isoDay_(addMonths_(new Date(), FREE_MONTHS)),
      note: had ? 'Welcome credits already given to another address of this email' : 'Welcome credits' });
    added = !had;
  }
  try {
    var spec = grantSpec_();
    if (spec && !st.rows.some(function (r) { return String(r.Reference) === spec.ref; }) && grantCovers_(spec, email)) {
      creditRow_({ email: email, change: spec.credits, source: 'Gift', ref: spec.ref, lapses: isoDay_(addMonths_(new Date(), FREE_MONTHS)),
        note: spec.note, by: 'Just Follow' });
      added = true;
    }
  } catch (err) { logError_(err, { fn: 'ensureWelcome', detail: 'GRANT_SPEC' }); }
  return added;
}

/** Whether ensureWelcome_ would write a row for this person now (it checks again under the lock). No writes. */
function welcomeDue_(email, st) {
  if (!st.rows.some(function (r) { return String(r.Source) === 'Welcome'; }) && organiser_(email)) return true;
  try {
    var spec = grantSpec_();
    return !!(spec && !st.rows.some(function (r) { return String(r.Reference) === spec.ref; }) && grantCovers_(spec, email));
  } catch (err) { return false; }
}

/** The wallet as the page shows it. */
function walletFor_(trip, email, readOnly) {
  var today = isoDay_(new Date());
  var st = creditState_(email, today);
  if (!readOnly && ensureWelcome_(email, st)) st = creditState_(email, today);
  var tx = st.rows.filter(function (r) { return Math.round(Number(r.Change) || 0) !== 0; }).map(function (r) {
    return { time: String(r.Time || ''), change: Math.round(Number(r.Change) || 0), source: String(r.Source || ''),
      note: String(r.Note || ''), trip: String(r.Trip || '') };
  });
  st.lapsed.forEach(function (l) { tx.push({ time: l.on + 'T23:59:59Z', change: -l.n, source: 'Lapse', note: 'Credits lapsed', trip: '' }); });
  tx.sort(function (a, b) { return a.time < b.time ? 1 : a.time > b.time ? -1 : 0; });
  var first = st.buckets[0], soon = null;
  if (first) {
    var n = st.buckets.filter(function (b) { return b.lapses === first.lapses; }).reduce(function (a, b) { return a + b.left; }, 0);
    if (first.lapses < '9999') soon = { n: n, on: first.lapses };
  }
  // a companion who hasn't started a trip of their own yet: the page says how many welcome credits that brings
  var later = st.unlimited || st.rows.some(function (r) { return String(r.Source) === 'Welcome'; }) ? undefined : welcomeCredits_(today);
  return { on: true, balance: st.balance, giftable: giftsAny_(email) ? st.balance : st.giftable, unlimited: st.unlimited || undefined, lapse: soon, tx: tx.slice(0, 60), prices: prices_(email, today), sim: paySim_(), people: giftPeople_(trip), giftOther: giftsAny_(email) || undefined,
    welcomeLater: later,
    cost: RUN_COST, batch: RUN_BATCH, run: lastRun_(trip.key), auto: autoApplyList_(trip).emails.indexOf(email) >= 0 };
}

/**
 * API: the signed-in person's wallet. Speed under load (7 Dec 2026): opening the wallet is a read, so it no longer
 * waits for the script lock (which every write in the app shares). Only when welcome or GRANT_SPEC credits are due,
 * and so a row would be written, does it take the lock, and ensureWelcome_ checks again under it.
 */
function getWallet(key, cred) {
  var trip = creditAccess_(key, cred);
  if (!welcomeDue_(ACCESS.email, creditState_(ACCESS.email, isoDay_(new Date())))) return JSON.stringify(walletFor_(trip, ACCESS.email, true));
  var lock = scriptLock_(20000);
  try { return JSON.stringify(walletFor_(trip, ACCESS.email)); } finally { lock.releaseLock(); }
}

/** API: buy a pack. Only a test purchase for now (no money taken): refused unless the test backend or PAY_SIM = on. */
function buyCredits(key, cred, priceId) {
  var trip = creditAccess_(key, cred);
  if (!paySim_()) throw new Error('paysim');
  var p = prices_(ACCESS.email).filter(function (x) { return x.id === String(priceId || ''); })[0];
  if (!p) throw new Error('badpack');
  var lock = scriptLock_(20000);
  try {
    var isTrip = p.kind === 'trip';
    creditRow_({ email: ACCESS.email, change: p.credits, source: p.id === 'pass' ? 'Trip Pass' : 'Purchase', ref: newRef_('TEST'),
      trip: isTrip ? trip.key : '', by: ACCESS.email,
      lapses: isTrip ? addDays_(trip.end, TRIP_LAPSE_DAYS) : isoDay_(addMonths_(new Date(), BOUGHT_MONTHS)),
      note: 'Test purchase, no money taken: ' + p.name + ' (' + p.credits + ' credits, ' + p.currency + ' ' + p.price.toFixed(2) + ')' });
    var w = walletFor_(trip, ACCESS.email);
    w.bought = { name: p.name, credits: p.credits };
    return JSON.stringify(w);
  } finally { lock.releaseLock(); }
}

/** Who can be picked in Gift: everyone else on the trip who has joined by email sign-in (Status Active).
 * The page gets an id (a hash of the email), a name and initials, never the email. */
function giftPeople_(trip) {
  return tripRows_(trip.key).filter(function (m) {
    return String(m.Status || 'Active') === 'Active' && normEmail_(m.Email) && normEmail_(m.Email) !== ACCESS.email;
  }).map(function (m) {
    var e = normEmail_(m.Email), name = String(m.Name || '') || e.split('@')[0];
    var ini = String(m.Name || '') ? name.slice(0, 3) : name.replace(/[^A-Za-z0-9]/g, '').slice(0, 2).toUpperCase();
    return { id: emailHash_(e), name: name, initials: ini || '?' };
  });
}

/**
 * API: gift n credits. to is "p:<id>", someone else on this trip from the wallet's people list (joined by email
 * sign-in, Status Active). Only people on the trip can get a gift (JY, 7 Dec 2026), because we never email anyone
 * who isn't on a trip. The one exception is GIFT_ANY_EMAILS (JY's own): they also get "Other", which takes any
 * email so JY can gift friends; outside the trip that's at most 10 a day and the email has a sign-in link.
 * Gifted credits keep their lapse dates. The receiver gets an email.
 */
function giftCredits(key, cred, to, n) {
  var trip = creditAccess_(key, cred);
  n = Math.floor(Number(n) || 0);
  if (n < 1 || n > GIFT_MAX) throw new Error('badgift');
  var them, outside = false, pick = /^p:([A-Za-z0-9_-]{8,64})$/.exec(String(to || '').trim());
  if (pick) {
    var hit = tripRows_(trip.key).filter(function (m) {
      return String(m.Status || 'Active') === 'Active' && normEmail_(m.Email) && emailHash_(m.Email) === pick[1];
    })[0];
    if (!hit) throw new Error('badgift');
    to = normEmail_(hit.Email);
    // the giver sees the name the Gift sheet showed (giftPeople_), never the receiver's email
    them = { name: String(hit.Name || '') || to.split('@')[0] };
  } else {
    // by email: only GIFT_ANY_EMAILS (JY, 7 Dec 2026). Everyone else is limited to people on the trip
    if (!giftsAny_(ACCESS.email)) throw new Error('badgift');
    to = normEmail_(to);
    if (!to) throw new Error('badgift');
    var on = memberOf_(trip.key, to);
    outside = !(on && on.status !== 'Removed');
    if (outside) rateLimit_('gift-out-' + emailHash_(ACCESS.email), 10, 86400, 'toomany');
    them = { name: (!outside && on.name) || to };
  }
  if (to === ACCESS.email) throw new Error('badgift');
  var fromName = ACCESS.name || ACCESS.email.split('@')[0], w;
  var lock = scriptLock_(20000);
  try {
    var today = isoDay_(new Date());
    // the one exception (JY, 26 Nov 2026): GIFT_ANY_EMAILS can gift any credits, the unlimited pool included
    var parts = creditTake_(creditState_(ACCESS.email, today), n, !giftsAny_(ACCESS.email));
    var ref = newRef_('GIFT'), now = isoNow_();
    creditRow_({ time: now, email: ACCESS.email, change: -n, source: 'Gift', ref: ref, trip: trip.key, by: ACCESS.email, note: 'To ' + them.name });
    parts.forEach(function (pt) {
      creditRow_({ time: now, email: to, change: pt.n, source: 'Gift', ref: ref, trip: trip.key, by: ACCESS.email, lapses: pt.lapses, note: 'From ' + fromName });
    });
    w = walletFor_(trip, ACCESS.email);
  } finally { lock.releaseLock(); }
  try {
    sendEmail_({ to: to, kind: 'gift', trip: trip.key, subject: fromName + ' gave you ' + n + ' Just Follow credit' + (n === 1 ? '' : 's'),
      text: fromName + ' gave you ' + n + ' Just Follow credit' + (n === 1 ? '' : 's') + '.\n\n' +
        (outside ? 'Sign in with this email (' + to + ') to use them on your own trips. Quack!' :
          'Use them to apply the group\'s requests. They\'re in your wallet under Me. Quack!'),
      button: outside ? { label: 'Sign in to Just Follow', url: appUrl_() + '?signin=' + encodeURIComponent(to) } :
        { label: 'Open the trip', url: appUrl_() + '?trip=' + encodeURIComponent(trip.key) + '#me' } });
    w.told = true;
  } catch (err) { w.told = false; }
  w.gave = { to: them.name, n: n };
  return JSON.stringify(w);
}

/** The latest Apply now for a trip: {time, status, rows, by} or null. */
function lastRun_(tripKey, allRuns) {
  var runs = (allRuns || membersRows_('Runs')).filter(function (r) { return r.Trip === tripKey; });
  var r = runs[runs.length - 1];
  return r ? { time: String(r.Time || ''), status: String(r.Status || ''), rows: String(r.Rows || ''), by: String(r.Email || '') === ACCESS.email ? 'you' : 'someone' } : null;
}

/**
 * Starts a Claude scheduled task now through its API trigger (script properties <urlProp> and <tokenProp>).
 * Returns the session link ('started' if none came back), or '' when the properties aren't set. Throws on failure.
 * Used by Apply now (RUN_FIRE_*) and by questions (ASK_FIRE_*, Ask.js).
 */
function fireTask_(urlProp, tokenProp, text) {
  var p = PropertiesService.getScriptProperties();
  var url = String(p.getProperty(urlProp) || '').trim(), token = String(p.getProperty(tokenProp) || '').trim();
  if (!url || !token) return '';
  if (!/^https:\/\/api\.anthropic\.com\/v1\/claude_code\/routines\/trig_[A-Za-z0-9]+\/fire$/.test(url)) throw new Error(urlProp + ' is not a scheduled task fire link');
  var res = UrlFetchApp.fetch(url, {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    headers: { 'Authorization': 'Bearer ' + token, 'anthropic-version': '2023-06-01', 'anthropic-beta': 'experimental-cc-routine-2026-04-01' },
    payload: JSON.stringify({ text: text })
  });
  var code = res.getResponseCode();
  if (code !== 200) throw new Error('Scheduled task answered ' + code + ': ' + String(res.getContentText() || '').slice(0, 200));
  var body = {};
  try { body = JSON.parse(res.getContentText() || '{}'); } catch (err) { body = {}; }
  return String(body.claude_code_session_url || 'started');
}

/**
 * Starts the trip inbox run now through its API trigger. Returns the session link, or '' when not set up. Throws on failure.
 * only: the run must leave every other Waiting row alone. Apply now and auto-apply always pass true (26 Nov 2026).
 */
function fireRun_(trip, runId, rows, email, only, auto, expenses) {
  var inbox = inboxId_(trip, false);
  return fireTask_(expenses ? 'EXPENSE_FIRE_URL' : 'RUN_FIRE_URL', expenses ? 'EXPENSE_FIRE_TOKEN' : 'RUN_FIRE_TOKEN',
    (expenses ? 'Expenses from Apply now in the Just Follow app (run ' : 'Apply now from the Just Follow app (run ') + runId + ', ' + (isTest_() ? 'TEST backend' : 'live') + '). ' +
    'Trip: ' + trip.name + ' (key ' + trip.key + ', time zone ' + trip.tz + '). Inbox spreadsheet id: ' + inbox + '. Itinerary doc id: ' + (trip.doc || '') +
    '. Expense sheet id: ' + (trip.sheet || '') + '. Waiting rows: ' + rows.join(', ') + '. ' +
    (only ? 'Apply only these rows: leave every other Waiting row as it is, and do not pick up rows that turn Waiting during the run. ' : '') +
    (auto ? 'Started by auto-apply at ' + RUN_BATCH + ' waiting requests, paid with ' + RUN_COST + ' credit of a member who switched it on. '
      : 'Tapped by a signed-in member who paid ' + RUN_COST + ' credit. ') + 'Process this inbox now, whatever the time.');
}

/** Up to RUN_BATCH of these rows for one run: urgent ones first, then the oldest, returned in row order. */
function batchRows_(rows, texts) {
  var urgent = function (r) { return /^\s*urgent:/i.test(String(texts[r] || '')); };
  return rows.filter(urgent).concat(rows.filter(function (r) { return !urgent(r); })).slice(0, RUN_BATCH)
    .sort(function (a, b) { return a - b; });
}

/*
 * Expense routing (JY, 26 Nov 2026). Expenses are simpler than plan changes, and a Haiku run costs a fraction of a
 * Sonnet one, so when script properties EXPENSE_FIRE_URL and EXPENSE_FIRE_TOKEN are set, Apply now sorts the rows it
 * applies: expense rows go to the expense task (Haiku), everything else to the Apply now task (Sonnet), both as
 * "Apply only these rows". Users see no change and pay 1 credit either way. A row the sorter isn't sure about goes
 * to Sonnet. If the expense task can't start, all the rows go to Sonnet as before.
 */
var EXPENSE_MONEY_RE = new RegExp('(?:[$€£¥₫฿₩]|\\b(?:s\\$|us\\$|rp|rm)\\s?)\\s?\\d|\\d[\\d.,]*\\s?(?:k\\b|m\\b)?\\s?(?:baht|thb|yen|jpy|sgd|usd|vnd|dong|đ|idr|rupiah|myr|ringgit|eur|euro|euros|gbp|krw|won|aud|hkd|twd|php|peso|pesos|rmb|cny|yuan|dollars?|bucks)\\b', 'i');
var EXPENSE_WORD_RE = /\b(paid|pay|paying|split|owes?|owed|settle[ds]?|reimburse|expenses?|receipt|bill|tab|refund(?:ed)?|deposit|transfer(?:red)?)\b/i;
var PLAN_WORD_RE = /\b(move|moved|reschedule|change the time|swap|replace|cancel|cancelled|book|booked|booking|reservation|itinerary|plan|schedule|add .{0,30}\b(?:stop|visit|day|activity|restaurant|dinner|lunch|breakfast) (?:to|on|at)|remove|delete|earlier|later|instead|meet(?:ing)? (?:at|point)|pick ?up|check.?in|check.?out|flight|train|ferry|transfer to)\b/i;

/** True when an inbox message reads like an expense to log, and nothing in it asks to change the plan. */
function isExpense_(text) {
  var t = String(text || '').replace(/^urgent:\s*/i, '');
  if (/^receipt:/i.test(t)) return true;  // a receipt photo its sender checked and sent (task 32)
  if (!EXPENSE_MONEY_RE.test(t) && !(EXPENSE_WORD_RE.test(t) && /\d/.test(t))) return false;
  return !PLAN_WORD_RE.test(t);
}

/** Splits rows ([{row, text}]) into { expenses: [row], plan: [row] }. */
function sortRows_(rows) {
  var out = { expenses: [], plan: [] };
  rows.forEach(function (m) { out[isExpense_(m.text) ? 'expenses' : 'plan'].push(m.row); });
  return out;
}

function expenseOn_() {
  var p = PropertiesService.getScriptProperties();
  return !!(String(p.getProperty('EXPENSE_FIRE_URL') || '').trim() && String(p.getProperty('EXPENSE_FIRE_TOKEN') || '').trim());
}

/** The trip's Waiting rows, oldest first: [{row, text}]. rows: the inbox rows when they were just read (saves a read). */
function waitingRows_(id, rows) {
  return id ? (rows || inboxRows_(id)).filter(function (m) { return String(m.status || 'Waiting').trim().toLowerCase() === 'waiting'; })
    .map(function (m) { return { row: m.row, text: m.text }; }) : [];
}

/** A run started on the trip in the last RUN_AGAIN_MS (so a second one isn't charged or started). */
function runGoing_(tripKey) {
  var prev = lastRun_(tripKey);
  return !!(prev && prev.status === 'Started' && Date.now() - new Date(prev.time).getTime() < RUN_AGAIN_MS);
}

/**
 * Charges email 1 credit and starts the run for these rows. Call it holding the script lock.
 * Returns the status (Started, Queued or Failed). A run that can't start is refunded. Throws 'nocredits'.
 */
function startRun_(trip, email, rows, only, auto, texts) {
  var today = isoDay_(new Date());
  var parts = creditTake_(creditState_(email, today), RUN_COST);
  var runId = newRef_('RUN');
  creditRow_({ email: email, change: -RUN_COST, source: 'Run', ref: runId, trip: trip.key, by: email,
    note: (auto ? 'Auto-apply · ' : 'Apply now · ') + rows.length + ' request' + (rows.length === 1 ? '' : 's') });
  var status = 'Queued', session = '', note = auto ? 'Auto-applied at ' + RUN_BATCH + ' waiting' : only ? 'Chosen requests only' : '';
  // expense routing: expense rows to the expense task (Haiku), the rest to the Apply now task (Sonnet)
  var sorted = texts && expenseOn_() ? sortRows_(rows.map(function (r) { return { row: r, text: texts[r] }; })) : null;
  var planRows = rows, expRun = null;
  if (sorted && sorted.expenses.length) {
    var expId = sorted.plan.length ? runId + '-E' : runId;
    try {
      var es = fireRun_(trip, expId, sorted.expenses, email, true, auto, true);
      expRun = { id: expId, rows: sorted.expenses, session: es };
      planRows = sorted.plan;
    } catch (err) {
      // the expense task couldn't start: everything goes to the Apply now task as before
      logError_(err, { fn: 'expenseRun', trip: trip.key, detail: String(err && err.message || err).slice(0, 300) });
    }
  }
  if (expRun) {
    var both = planRows.length > 0;
    membersAppend_('Runs', { 'Time': isoNow_(), 'Run': expRun.id, 'Trip': trip.key, 'Email': email, 'Rows': expRun.rows.join(','),
      'Credits': both ? 0 : RUN_COST, 'Status': 'Started', 'Session': expRun.session === 'started' ? '' : expRun.session,
      'Note': 'Expenses' + (both ? ', same Apply as ' + runId : '') + (note ? ' · ' + note : '') });
    if (!both) return 'Started';
    note = 'Plan changes, expenses in ' + expRun.id + (note ? ' · ' + note : '');
  }
  rows = planRows;
  only = only || !!expRun;
  try {
    // always "Apply only these rows" (credit abuse review, JY 26 Nov 2026): requests sent while the run is going
    // wait for the next Apply instead of riding on this credit
    session = fireRun_(trip, runId, rows, email, true, auto);
    if (session) status = 'Started';
    else note = 'No run trigger set up (RUN_FIRE_URL)';
  } catch (err) {
    // couldn't start it: give the credit back (same lapse date) and leave the rows waiting
    status = 'Failed'; note = String(err && err.message || err).slice(0, 300);
    if (expRun) parts = [];  // the expense run did start, so the credit stays spent; these rows keep waiting
    parts.forEach(function (pt) {
      creditRow_({ email: email, change: pt.n, source: 'Refund', ref: runId, trip: trip.key, lapses: pt.lapses, note: 'Run couldn\'t start', by: pt.free ? 'Just Follow' : '' });
    });
    logError_(err, { fn: auto ? 'autoApply' : 'applyNow', trip: trip.key, detail: note });
  }
  membersAppend_('Runs', { 'Time': isoNow_(), 'Run': runId, 'Trip': trip.key, 'Email': email, 'Rows': rows.join(','),
    'Credits': status === 'Failed' && !expRun ? 0 : RUN_COST, 'Status': status, 'Session': session === 'started' ? '' : session, 'Note': note });
  return status;
}

/**
 * API: Apply now. Charges the tapper 1 credit and starts the run for the trip's Waiting rows.
 * pick (optional, Choose…): the row numbers to apply; the rest keep waiting. Rows that aren't Waiting are ignored.
 * Nothing to apply: 'nothing' (no charge). A run started on this trip in the last 10 minutes: not charged again.
 */
function applyNow(key, cred, pick) {
  var trip = creditAccess_(key, cred);
  writeAs_('');  // view only and viewers can't apply updates
  var waiting = waitingRows_(inboxId_(trip, false)), texts = {};
  waiting.forEach(function (m) { texts[m.row] = m.text; });
  var all = waiting.map(function (m) { return m.row; }), rows = all;
  if (Array.isArray(pick)) {
    var want = {};
    pick.forEach(function (r) { want[Math.floor(Number(r) || 0)] = true; });
    rows = all.filter(function (r) { return want[r]; });
  }
  if (!rows.length) throw new Error('nothing');
  // one credit covers at most RUN_BATCH requests (credit abuse review, JY 26 Nov 2026): urgent ones first, then the
  // oldest; the rest keep waiting for the next Apply
  rows = batchRows_(rows, texts);
  var lock = scriptLock_(20000);
  var out;
  try {
    if (runGoing_(trip.key)) {
      out = walletFor_(trip, ACCESS.email);
      out.applied = { already: true, rows: rows.length, status: 'Started' };
      return JSON.stringify(out);
    }
    var status = startRun_(trip, ACCESS.email, rows, rows.length < all.length, false, texts);
    out = walletFor_(trip, ACCESS.email);
    out.applied = { rows: rows.length, left: all.length - rows.length, status: status };
    return JSON.stringify(out);
  } finally { lock.releaseLock(); }
}

/* Auto-apply at 15 (task 20, 26 Nov 2026): a signed-in member can switch it on for a trip. When a request makes the
   trip's Waiting count reach RUN_BATCH, the first of them (in the order they switched it on) who is still on the trip
   and has a credit pays for one run of the oldest RUN_BATCH rows. Stored in Trip settings as Setting "Auto apply",
   Value = the emails, comma separated. */
function autoApplyList_(trip) {
  var row = tripSettingRow_(trip.key, 'auto apply');
  return { row: row, emails: String(row ? row.Value : '').split(',').map(normEmail_).filter(String) };
}

/** API: switch auto-apply at 15 on or off for the signed-in person on this trip. Returns the wallet. */
function setAutoApply(key, cred, on) {
  var trip = creditAccess_(key, cred);
  writeAs_('');
  var lock = scriptLock_(20000);
  try {
    var a = autoApplyList_(trip), me = ACCESS.email;
    var list = a.emails.filter(function (e) { return e !== me; });
    if (on) list.push(me);
    var vals = { 'Value': list.join(','), 'Updated': isoNow_(), 'Updated by': me };
    if (a.row) membersUpdate_('Trip settings', a.row._row, vals);
    else if (on) membersAppend_('Trip settings', Object.assign({ 'Trip': trip.key, 'Setting': 'Auto apply' }, vals));
    return JSON.stringify(walletFor_(trip, me));
  } finally { lock.releaseLock(); }
}

/**
 * After a request is added: start the run if the trip now has RUN_BATCH Waiting rows and someone switched auto-apply on.
 * Never throws. Only a request from a signed-in member can set it off, and each person pays for at most AUTO_DAILY_MAX
 * auto-applies a day (credit abuse review, JY 26 Nov 2026), so 15 junk requests from a phone with the trip PIN
 * can't spend someone else's credits.
 */
function autoApply_(trip, id, rows) {
  var lock = null;
  try {
    if (!creditsOn_() || !ACCESS || ACCESS.kind !== 'session') return '';
    var waiting = waitingRows_(id, rows);
    if (waiting.length < RUN_BATCH) return '';
    var a = autoApplyList_(trip);
    if (!a.emails.length) return '';
    lock = tryScriptLock_(5000);
    if (!lock) return '';
    if (runGoing_(trip.key)) return '';
    var active = {};
    membersRows_('Members').forEach(function (r) { if (r.Trip === trip.key && String(r.Status) === 'Active') active[normEmail_(r.Email)] = true; });
    var today = isoDay_(new Date()), rows = waiting.slice(0, RUN_BATCH).map(function (m) { return m.row; });
    var log = membersRows_('Credit log'), autoToday = {};
    log.forEach(function (r) {
      if (String(r.Source) === 'Run' && String(r.Time || '').slice(0, 10) === today && /^Auto-apply/.test(String(r.Note || ''))) {
        var k = normEmail_(r.Email); autoToday[k] = (autoToday[k] || 0) + 1;
      }
    });
    for (var i = 0; i < a.emails.length; i++) {
      var e = a.emails[i];
      if (!active[e] || (autoToday[e] || 0) >= AUTO_DAILY_MAX || creditState_(e, today, log).balance < RUN_COST) continue;
      var texts = {};
      waiting.forEach(function (m) { texts[m.row] = m.text; });
      return startRun_(trip, e, rows, waiting.length > rows.length, true, texts);
    }
    return '';
  } catch (err) { logError_(err, { fn: 'autoApply', trip: trip.key }); return ''; }
  finally { if (lock) lock.releaseLock(); }
}
