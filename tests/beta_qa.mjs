// Beta QA: opens a PR's preview of /beta/ like a phone and steps through the main screens against the TEST backend.
// Run by .github/workflows/backend.yml after the PR's test backend is deployed (see README "Beta QA on every PR").
// Only looks and taps tabs: never sends a message, votes, edits or signs anything up, so the TEST files stay as they are.
//
//   QA_URL       the /beta/ page to check, e.g. https://pr-68-justfollow.<account>.workers.dev/beta/
//   QA_PINS      optional: "test-kansai:1234,test-now:5678,..." (GitHub secret BETA_QA_PINS; test PINs only)
//   QA_SESSION   optional: a 64-hex session token from signing in to /beta/ (GitHub secret BETA_QA_SESSION)
//   QA_OUT       folder for screenshots, results.json and summary.md (default qa-out)
//
// With no PINs and no session it still checks the demo trip. Exit code 1 when any check fails.
import { chromium, devices } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const URL0 = String(process.env.QA_URL || '').replace(/\/?$/, '/');
const OUT = process.env.QA_OUT || 'qa-out';
// the 64-character code, also when the whole /beta/ link (…&st=<code>) or extra spaces were pasted into the secret
const SESSION_RAW = String(process.env.QA_SESSION || '').trim();
const SESSION = ((/(?:^|st=)([a-f0-9]{64})(?![a-f0-9])/i.exec(SESSION_RAW) || [])[1] || '').toLowerCase();
const PINS = String(process.env.QA_PINS || '').split(',').map((s) => s.trim()).filter(Boolean).map((s) => {
  const i = s.indexOf(':');
  return i > 0 ? { key: s.slice(0, i).trim(), pin: s.slice(i + 1).trim() } : null;
}).filter((x) => x && /^[A-Za-z0-9_.-]{1,64}$/.test(x.key) && x.pin);
const SECRETS = PINS.map((p) => p.pin).concat(SESSION ? [SESSION] : []).concat(SESSION_RAW ? [SESSION_RAW] : []);
const OPEN_MS = 90000;  // Apps Script can take a while to wake up
const WEATHER_MS = 30000;
// Google allows the test backend about 60 Sheets reads a minute (per user), and each trip open and tab reads several.
// Touring three trips back to back went over it (listBookings / openTrip failed with "Quota exceeded", 3 Dec 2026),
// so the script rests between parts and after each trip it opens.
const REST_MS = Number(process.env.QA_REST_MS || 60000);
const OPEN_REST_MS = Number(process.env.QA_OPEN_REST_MS || 15000);
async function rest(ms, why) { if (ms > 0) { console.log('(resting ' + Math.round(ms / 1000) + 's: ' + why + ')'); await new Promise((r) => setTimeout(r, ms)); } }

if (!/^(https:\/\/|http:\/\/(127\.0\.0\.1|localhost)[:/])/.test(URL0)) { console.error('Set QA_URL to the /beta/ page to check'); process.exit(2); }
fs.mkdirSync(OUT, { recursive: true });

// never let a PIN or the session reach a log, a result or a screenshot name
function hide(s) { let t = String(s == null ? '' : s); SECRETS.forEach((x) => { if (x) t = t.split(x).join('•••'); }); return t.replace(/([?&](?:st|k|ks)=)[^&\s#"]+/g, '$1•••'); }

const results = [];
let shotN = 0;
let page;
const pageErrors = [];
const consoleErrors = [];

async function shot(name) {
  const file = String(++shotN).padStart(2, '0') + '-' + name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') + '.png';
  try { await page.screenshot({ path: path.join(OUT, file), fullPage: false }); return file; } catch (e) { return ''; }
}

// one check: 'pass', 'warn' (worth a look, doesn't fail the PR) or 'fail'
// retry: for checks that open a trip. The test backend shares Google's per-minute Sheets limit with everything else on
// the same Google account (the live app included), so a trip open sometimes hangs on "Checking…" for reasons outside
// the PR (PR 108 and PR 110, 10 Dec 2026). Such a check gets one more try after a 60 s rest; passing on the second try
// is shown as "to look at", never as a plain pass, and failing twice fails.
const BUSY = /Checking|Opening|Timeout \d+ms exceeded|Quota/i;
async function check(group, name, fn, opts) {
  const r = { group, name, status: 'pass', note: '', shot: '' };
  const errsBefore = pageErrors.length;
  try {
    let out;
    try { out = await fn(); } catch (e) {
      const msg = String(e && e.message || e);
      if (!(opts && opts.retry) || !BUSY.test(msg)) throw e;
      await rest(Number(process.env.QA_RETRY_REST_MS || 60000), 'retrying "' + name + '" (' + hide(msg).slice(0, 60) + ')');
      out = await fn();
      out = { warn: 'passed on the second try after a 60 s rest (first try: ' + hide(msg.split('\n')[0]).slice(0, 80) + ')' + (out && (out.note || out.warn) ? '; ' + (out.note || out.warn) : '') };
    }
    if (out && out.warn) { r.status = 'warn'; r.note = out.warn; } else if (out && out.note) r.note = out.note;
  } catch (e) {
    r.status = 'fail'; r.note = hide(String(e && e.message || e).split('\n')[0]).slice(0, 300);
  }
  if (pageErrors.length > errsBefore && r.status !== 'fail') {
    r.status = 'fail'; r.note = (r.note ? r.note + '; ' : '') + 'script error: ' + hide(pageErrors[pageErrors.length - 1]).slice(0, 200);
  }
  r.shot = await shot(group + ' ' + name);
  results.push(r);
  console.log((r.status === 'pass' ? 'PASS' : r.status === 'warn' ? 'WARN' : 'FAIL') + '  ' + group + ' > ' + name + (r.note ? '  (' + r.note + ')' : ''));
  return r.status !== 'fail';
}

// the app is open on a trip: the tab bar shows and the gate screens are gone
async function appOpen() {
  await page.waitForSelector('nav.tabbar:not([hidden]) #tab-plan', { state: 'visible', timeout: OPEN_MS });
  const gate = await page.locator('#gate:not([hidden]), #signin:not([hidden])').count();
  if (gate) throw new Error('a sign-in or PIN screen is still showing');
  // a phone that opened this trip before shows its saved copy first, then checks with the server and draws again
  // ("Checking for changes…"); wait for that, or checks would run on the saved copy and be redrawn under them
  try {
    await page.waitForFunction(() => !/Checking for changes/.test((document.getElementById('sub') || {}).textContent || ''), null, { timeout: OPEN_MS });
  } catch (e) { throw new Error('still "Checking for changes" after ' + OPEN_MS / 1000 + 's'); }
  await page.waitForTimeout(300);
  // the first-use tour (onboarding, 6 Dec 2026) shows once per trip on a fresh phone: close it so the checks can tap
  if (await page.locator('#sheet:not([hidden]) [data-tour]').count()) {
    tourSeen++;
    await page.click('#sheet [data-tour-skip]');
    await page.waitForTimeout(300);
  }
}
let tourSeen = 0;
async function gateMessage() {
  return page.evaluate(() => ['gate-msg', 'si-msg', 'si-cmsg'].map((id) => (document.getElementById(id) || {}).textContent || '').join(' ').trim());
}
async function tab(t) {
  await page.click('#tab-' + t);
  await page.waitForFunction((x) => (document.getElementById('tab-' + x) || {}).getAttribute && document.getElementById('tab-' + x).getAttribute('aria-current') === 'page', t, { timeout: 10000 });
  await page.waitForTimeout(400);
}
async function title() { return (await page.textContent('#title') || '').trim(); }
async function viewText() { return (await page.textContent('#view') || '').replace(/\s+/g, ' '); }
async function expectIn(sel, what) {
  const n = await page.locator(sel).count();
  if (!n) throw new Error(what + ' not shown');
}

// Every control on a tab does something (QA rethink, JY 10 Dec 2026): Only mine on Expenses passed Beta QA on 6 Dec
// and did nothing for JY. On each tab this taps every control on the list below that isn't already selected, and fails
// if the screen, its selected buttons and any open sheet all look the same afterwards, or the page throws an error.
// Only controls that change what's shown are on the list (filters, toggles, rows that open a sheet). Never a control
// that sends, votes, saves, applies, gifts, signs in or out, or changes a name or setting on the server.
const SAFE_CONTROLS = [
  '[data-day]', '[data-ovmore]', '[data-svl]', '[data-swd]',           // Plan and Saved
  '[data-bk-show]',                                                     // Bookings: opens a booking (a read)
  '[data-tx-mine]', '[data-tx-all]', '[data-settle]', '[data-shares]', '[data-cur]', '[data-person]', '[data-tx]', // Expenses
  '[data-chg-all]', '[data-req]', '[data-flag]',                        // changes and requests
  '[data-ms-f]',                                                        // Me > My saved places filters
];
const AREAS = ['#days', '#view'];  // the day picker sits above #view
async function screenState() {
  return page.evaluate(() => {
    const v = document.getElementById('view'), sh = document.getElementById('sheet');
    const pressed = [...document.querySelectorAll('#days [aria-pressed="true"], #view [aria-pressed="true"]')].map((b) => b.outerHTML.slice(0, 120)).join('|');
    return { text: (v ? v.innerText : '').replace(/\s+/g, ' '), pressed, sheet: !!(sh && !sh.hidden && sh.innerHTML) };
  });
}
async function closeSheet() {
  if (await page.locator('#sheet:not([hidden]) [data-sheet-close]').count()) { await page.locator('#sheet:not([hidden]) [data-sheet-close]').last().click(); await page.waitForTimeout(200); }
}
async function controls(label, t) {
  await check(label, 'Every control on ' + t[0].toUpperCase() + t.slice(1) + ' responds', async () => {
    await tab(t);
    await closeSheet();
    const tapped = [], dead = [];
    for (const sel of SAFE_CONTROLS) {
      // one of each kind: the first that isn't selected already (tapping the selected one rightly does nothing)
      const loc = page.locator(AREAS.map((a) => a + ' ' + sel + ':visible:not([aria-pressed="true"]):not([disabled])').join(', '));
      if (!(await loc.count())) continue;
      const el = loc.first();
      const name = ((await el.getAttribute('aria-label')) || (await el.innerText().catch(() => '')) || sel).replace(/\s+/g, ' ').trim().slice(0, 40);
      // the selected button in the same group, to put the screen back afterwards
      const attr = sel.slice(1, -1);
      const was = page.locator(AREAS.map((a) => a + ' [' + attr + '][aria-pressed="true"]').join(', '));
      const wasVal = (await was.count()) ? await was.first().getAttribute(attr) : null;
      const before = await screenState();
      const errs = pageErrors.length;
      await el.click();
      await page.waitForTimeout(500);
      const after = await screenState();
      if (pageErrors.length > errs) throw new Error('tapping "' + name + '" threw: ' + hide(pageErrors[pageErrors.length - 1]).slice(0, 150));
      if (after.text === before.text && after.pressed === before.pressed && after.sheet === before.sheet) dead.push(name + ' (' + sel + ')');
      tapped.push(name);
      await closeSheet();
      if (wasVal != null) {
        const back = page.locator(AREAS.map((a) => a + ' [' + attr + '="' + wasVal.replace(/"/g, '\\"') + '"]').join(', '));
        if (await back.count()) { await back.first().click(); await page.waitForTimeout(300); }
      }
      if (sel === '[data-svl]' || sel === '[data-ms-f]') continue;
      await tab(t);  // some controls move to another screen (a day, a booking): come back for the next one
    }
    if (dead.length) throw new Error('nothing happened when tapping: ' + dead.join(', '));
    return tapped.length ? { note: tapped.length + ' tapped: ' + tapped.join(', ').slice(0, 160) } : { note: 'no controls on the list here' };
  });
}

// Only mine (and other "you" views) show only once the phone knows which traveller it is. On a PIN phone that's picked
// under Me > Who are you and kept on the phone only (the server is told only for a signed-in member with no name, which
// a PIN phone never is). Picks the last traveller, who is the least likely to have a part in every expense.
async function pickMe(label) {
  await check(label, 'Pick who I am on this phone', async () => {
    await tab('me');
    const who = page.locator('#view .who [data-me]');
    if (!(await who.count())) return { note: 'already picked, or no traveller list' };
    if (await page.locator('#view [data-signout]').count()) return { note: 'signed in: left as it is' };
    const name = ((await who.last().innerText()) || '').trim();
    await who.last().click();
    await page.waitForSelector('#sheet:not([hidden]) [data-me-ok]', { timeout: 5000 });
    await page.click('#sheet [data-me-ok]');
    await page.waitForTimeout(400);
    return { note: 'this phone is ' + name };
  });
}

// the screens every trip has
async function tour(label) {
  if (label === 'PIN trips') await pickMe(label);
  await check(label, 'Plan', async () => {
    await tab('plan');
    await page.waitForFunction(() => document.querySelectorAll('#days button, #days a').length > 0 || /No plan|nothing planned/i.test(document.getElementById('view').textContent), null, { timeout: 15000 });
    const days = await page.locator('#days button, #days a').count();
    if (!days) return { warn: 'no day picker (no days in the plan?)' };
    // tap a day that isn't the one showing (the phone remembers the last day picked on each trip), to check the
    // picker moves the plan
    if (days > 1) {
      const before = await viewText();
      await page.locator('#days button[aria-pressed="false"]').first().click();
      await page.waitForTimeout(500);
      if ((await viewText()) === before) throw new Error('tapping another day did not change the plan');
    }
    return { note: days + ' days' };
  });
  await check(label, 'Saved', async () => {
    await tab('plan');
    await page.click('#saved-btn');
    await page.waitForFunction(() => /Saved for this trip/.test(document.getElementById('view').textContent), null, { timeout: 10000 });
    await page.waitForTimeout(300);
    return null;
  });
  if (await page.locator('#saved-btn[aria-pressed="true"]').count()) { await page.click('#saved-btn'); await page.waitForTimeout(300); }
  await controls(label, 'plan');
  await check(label, 'Bookings', async () => {
    await tab('bookings');
    const t = await viewText();
    if (t.length < 80) throw new Error('Bookings is nearly empty');
    return null;
  });
  await check(label, 'Group, weather and Good to know', async () => {
    await tab('group');
    await expectIn('#view h3:has-text("Good to know")', 'Good to know');
    let warn = '';
    try {
      await page.waitForSelector('#view h3:has-text("Weather")', { timeout: WEATHER_MS });
    } catch (e) { warn = 'no Weather section after ' + WEATHER_MS / 1000 + 's (the weather service may be slow)'; }
    // multi-city trips: the city picker in the Weather heading drives Weather and Good to know
    const pick = page.locator('select[data-wxpick]');
    if (await pick.count()) {
      const opts = await pick.locator('option').allTextContents();
      if (opts.length > 1) {
        const before = (await page.textContent('.wx-when').catch(() => '')) || '';
        await pick.selectOption({ index: (await pick.evaluate((s) => s.selectedIndex)) === 0 ? 1 : 0 });
        await page.waitForTimeout(500);
        const after = (await page.textContent('.wx-when').catch(() => '')) || '';
        if (before === after) throw new Error('changing the city picker did not change the weather city');
        await expectIn('#view h3:has-text("Good to know")', 'Good to know after changing city');
        return warn ? { warn } : { note: 'city picker: ' + opts.length + ' cities, switching works' };
      }
    }
    return warn ? { warn } : { note: 'one city' };
  });
  // Visa and entry (JY 4 Dec 2026): read-only, opens a Fill-in helper and closes it; never ticks Done or changes the passport
  await check(label, 'Visa and entry', async () => {
    await tab('group');
    const sec = page.locator('#entry');
    if (!(await sec.count())) return { note: 'not shown (trip over, or nowhere with a form)' };
    const fill = sec.locator('[data-entry-fill]').first();
    if (!(await fill.count())) return { note: 'visa lines only, no forms' };
    // Group redraws when weather and the entry state arrive, so let click() find the button again (it scrolls and
    // retries if the element is replaced); a separate scrollIntoViewIfNeeded can hit the old, detached one
    await fill.click();
    await page.waitForSelector('.sheet-in .ent-f', { timeout: 5000 });
    const n = await page.locator('.sheet-in .ent-f').count();
    await page.locator('.sheet-in [data-sheet-close]').last().click();
    return { note: 'Fill-in helper shows ' + n + ' fields' };
  });
  if (await page.locator('#tab-expenses:not([hidden])').count()) {
    await check(label, 'Expenses', async () => {
      await tab('expenses');
      const t = await viewText();
      if (t.length < 60) throw new Error('Expenses is nearly empty');
      return null;
    });
    // Expense audit (JY 6 Dec 2026): read-only, opens one expense's split and closes it; never taps Suggest a fix
    await check(label, 'Expense split', async () => {
      await tab('expenses');
      const row = page.locator('#tx-list [data-tx]').first();
      if (!(await row.count())) return { note: 'no expenses logged' };
      await row.click();
      await page.waitForSelector('.sheet-in', { timeout: 5000 });
      const n = await page.locator('.sheet-in #tx-split').count();
      await page.locator('.sheet-in [data-sheet-close]').last().click();
      return n ? { note: 'split table shows' } : { warn: 'the expense opened but showed no split (backend not updated, or a settle-up row)' };
    });
    await controls(label, 'expenses');
  }
  await controls(label, 'bookings');
  await controls(label, 'group');
  await check(label, 'Me', async () => {
    await tab('me');
    await expectIn('#view h3', 'Me');
    return null;
  });
}

// Me > Other trips: open another trip and check it opens straight away (no PIN, no sign-in) and on the right trip
async function switchTo(label, wantSignedIn) {
  let to = '';
  await rest(OPEN_REST_MS, 'Google Sheets read limit');
  const ok = await check(label, 'Switch trip from Me', async () => {
    await tab('me');
    const cards = page.locator('#view a.ytcard');
    const n = await cards.count();
    if (!n) throw new Error('Me > Other trips lists no other trips');
    await tab('group');
    const from = await title();
    const fromKey = await page.evaluate(() => { try { return JSON.parse(localStorage.getItem('ooo-last') || 'null').meta.key; } catch (e) { return ''; } });
    await tab('me');
    to = (await cards.first().locator('.tn').textContent() || '').trim();
    await Promise.all([page.waitForNavigation({ timeout: OPEN_MS }), cards.first().click()]);
    // a first draft shows only the Writing your plan screen, or once it's in the Hatched screen (no tabs); either counts as opened
    try {
      await page.waitForSelector('nav.tabbar:not([hidden]) #tab-plan, #view [data-draft-writing], #view [data-dw-in]', { state: 'visible', timeout: OPEN_MS });
    } catch (e) { throw new Error('the other trip did not open: ' + (await gateMessage() || e.message)); }
    if (await page.locator('#view [data-draft-writing], #view [data-dw-in]').count()) {
      const shown = (await page.textContent('#title') || '').trim();
      if (to && shown.indexOf(to) !== 0) throw new Error('opened "' + shown + '" instead of "' + to + '"');
      // back to the trip we came from, for the checks after this. Tapping a trip card is a pick by hand, which wins for
      // the rest of the day (JY, 5 Dec 2026), so the browser's Back button may reopen the draft: open the first trip
      // again as a pick (?trip=&go=1, as its card would), which also moves the day's pick back to it
      if (fromKey) await page.goto(URL0 + '?trip=' + encodeURIComponent(fromKey) + '&go=1', { waitUntil: 'domcontentloaded' });
      else await page.goBack({ waitUntil: 'domcontentloaded' });
      try { await appOpen(); } catch (e) { throw new Error('opened ' + to + ' (a draft still being written), but going back failed: ' + e.message); }
      return { note: 'now on ' + to + ', a draft (Writing your plan or Hatched screen), then back' };
    }
    try { await appOpen(); } catch (e) { throw new Error('the other trip did not open: ' + (await gateMessage() || e.message)); }
    await tab('group');
    const now = await title();
    if (now === from) throw new Error('still on the same trip after switching');
    if (to && now.indexOf(to) !== 0) throw new Error('opened "' + now + '" instead of "' + to + '"');
    return { note: 'now on ' + to };
  });
  if (ok && wantSignedIn) {
    await check(label, 'Still signed in after switching', async () => {
      await tab('me');
      const signed = await page.locator('#view [data-signout]').count();
      if (!signed) throw new Error('Me shows no Sign out after switching trips (looks signed out)');
      return null;
    });
  }
  return ok;
}

// My saved places and Welcome back (task 43 part 2). Read-only: the Start a trip form is never sent, so no trip is made.
// The QA account's saves come from the Saved lists in the 03 Test docs (TEST Kansai holds Kyoto and Osaka samples).
async function savesChecks() {
  await rest(OPEN_REST_MS, 'Google Sheets read limit');
  await check('Signed in', 'My saved places', async () => {
    await tab('me');
    await expectIn('#view [data-ms-open]', 'Me > Your places > My saved places');
    await page.click('#view [data-ms-open]');
    await page.waitForFunction(() => /My saved places/.test(document.getElementById('view').textContent) &&
      !/Reading your saves/.test(document.getElementById('view').textContent), null, { timeout: OPEN_MS });
    await page.waitForTimeout(300);
    if (await page.locator('#view [data-ms-retry]').count()) throw new Error('My saved places could not load: ' + ((await page.textContent('#view .section .hint')) || '').trim());
    const rows = await page.locator('#view .ms-row').count();
    const cities = await page.locator('#view details.ms-city').count();
    if (!rows) return { warn: 'nothing saved for the QA account (add a Saved lists entry to a 03 Test doc)' };
    return { note: rows + ' saves in ' + cities + (cities === 1 ? ' city' : ' cities') };
  });
  if (await page.locator('#view [data-ms-back]').count()) await page.click('#view [data-ms-back]');
  await rest(OPEN_REST_MS, 'Google Sheets read limit');
  await check('Signed in', 'Welcome back in Start a trip', async () => {
    await page.goto(URL0 + '?trips=1&new=1&st=' + SESSION, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#st-pl, [data-st-door="blank"], [data-st-next], #st-n, #yourtrips:not([hidden]) a, #signin:not([hidden])', { timeout: OPEN_MS });
    if (await page.locator('#signin:not([hidden])').count()) throw new Error('Start a trip showed the sign-in screen');
    if (!(await page.locator('#st-pl, [data-st-door="blank"], [data-st-next], #st-n').count())) return { warn: 'Start a trip is not open to the QA account' };
    // Tell us about your trip (JY 10 Dec 2026): a line in their own words fills in where, the country and when
    if (await page.locator('#st-pl').count()) {
      await page.fill('#st-pl', 'Kyoto with the family, relaxed, love food');
      await page.click('#st button[type="submit"]');
      await page.waitForSelector('#st-n', { timeout: 10000 });
      const where = await page.inputValue('#st-n'), ctry = await page.inputValue('#st-c');
      if (where !== 'Kyoto' || ctry !== 'Japan') throw new Error('Tell us about your trip filled in "' + where + '", "' + ctry + '" for Kyoto');
    }
    if (!(await page.locator('#st-n').count())) await page.locator('[data-st-door="blank"], [data-st-next]').first().click();
    await page.waitForSelector('#st-n', { timeout: 10000 });
    const day = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
    await page.fill('#st-n', 'Kyoto');
    await page.selectOption('#st-c', 'Japan');
    await page.fill('#st input[name="start"]', day(90));
    await page.fill('#st input[name="end"]', day(94));
    await page.click('#st button[type="submit"]');  // Next after The trip: only reads the saves
    await page.waitForFunction(() => !document.getElementById('st-n') || /\S/.test((document.getElementById('nt-msg') || {}).textContent || ''), null, { timeout: OPEN_MS });
    await page.waitForTimeout(300);
    if (await page.locator('#st-n').count()) throw new Error('The trip step did not move on: ' + ((await page.textContent('#nt-msg')) || '').trim());
    if (!(await page.locator('#st .st-wb').count())) return { warn: 'no Welcome back card for Kyoto (the QA account has no Kyoto saves, or reading them failed)' };
    const wb = ((await page.textContent('#st .st-wb')) || '').replace(/\s+/g, ' ').trim();
    if (!/Welcome back to Kyoto/.test(wb)) throw new Error('the card says "' + wb.slice(0, 80) + '"');
    if (!(await page.locator('#st [data-st-fresh]').count())) throw new Error('no Start fresh button');
    return { note: wb.slice(0, 90) };
  });
}

const browser = await chromium.launch();
const ctx = await browser.newContext({ ...devices['iPhone 13'], locale: 'en-GB', timezoneId: 'Asia/Singapore' });
page = await ctx.newPage();
page.on('pageerror', (e) => { pageErrors.push(String(e && e.message || e)); });
page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(hide(m.text()).slice(0, 200)); });

const runs = [];
const tripDays = {};  // trip key -> its plan's dates, read when it opens by PIN (for the test clock)

// a run that starts straight after another PR's run finds Google's per-minute Sheets limit already used up, and trip
// opens hang on "Checking…" (PR 108, 10 Dec 2026): rest first so this run starts with a fresh minute
await rest(Number(process.env.QA_START_REST_MS || 60000), 'the previous run may have used this minute\'s Sheets reads');

// 0. The Worker API (task 60): /beta/api answers from the test D1 database, with its tables in place. Every call the
// tour below makes goes through the same /beta/api on to the TEST Apps Script, so the tour checks that half.
await check('Worker API', 'Answers from the test D1', async () => {
  const res = await ctx.request.post(URL0 + 'api', { headers: { 'Content-Type': 'text/plain;charset=utf-8' }, data: JSON.stringify({ fn: 'apiHealth', args: [] }) });
  if (!res.ok()) throw new Error('/beta/api answered ' + res.status());
  const j = await res.json();
  if (!j.ok) throw new Error('apiHealth failed: ' + j.error);
  const h = JSON.parse(j.result);
  if (h.stage !== 'test') throw new Error('/beta/api used the ' + h.stage + ' database');
  if (!(h.migrations >= 1)) throw new Error('the test D1 has no tables yet (migrations not applied)');
  return { note: h.migrations + ' migration(s) applied' };
});

// 0b. The Ops portal (task 67): staff only, checked on the server. A made-up session is refused by every portal call,
// and the page with no sign-in says "Sign in first". Reads nothing from the sheets, so it costs no Sheets reads.
await check('Ops portal', 'Staff only, checked on the server', async () => {
  const fake = 'f'.repeat(64);
  // the writes (Worker, on D1, 11 Dec 2026) too: assign, close, reopen, reply, fixes and the Audit trail
  const item = { key: 'JF-BETAQA', source: 'Help', email: 'x@example.com' };
  const calls = [['staffMe', ['x@example.com']], ['opsToday', []], ['opsPerson', ['x@example.com']], ['getSpend', []], ['opsCase', ['JF-BETAQA']],
    ['opsAssign', [item, '']], ['opsClose', [item, 'Fixed', '']], ['opsReopen', [item]], ['opsReply', [item, 'hi', false]], ['opsFix', [item, 'clearLimit', '']], ['opsAudit', [{}]]];
  for (const [fn, rest] of calls) {
    const res = await ctx.request.post(URL0 + 'api', { headers: { 'Content-Type': 'text/plain;charset=utf-8' }, data: JSON.stringify({ fn, args: [fake, ...rest] }) });
    const j = await res.json();
    if (j.ok || j.error !== 'signin') throw new Error(fn + ' with a made-up session answered ' + (j.ok ? 'ok' : j.error));
  }
  await page.goto(URL0 + 'ops/', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('text=Sign in first', { timeout: 15000 });
  return { note: 'every portal call (reads, assign, close, reopen, reply, fixes, Audit) refuses a made-up session; /beta/ops/ asks to sign in' };
});

// 0b2. The live portal's copy (/ops/, 11 Dec 2026): on a PR preview the live /api refuses every call (nolive), so
// unmerged code never reaches live data, and /ops/ loads and asks to sign in to the live app (not the beta).
await check('Ops portal', 'Live copy at /ops/ stays off live data on a preview', async () => {
  const root = new URL('../', URL0).href;
  const res = await ctx.request.post(root + 'api', { headers: { 'Content-Type': 'text/plain;charset=utf-8' }, data: JSON.stringify({ fn: 'apiHealth', args: [] }) });
  const j = await res.json();
  if (j.ok || j.error !== 'nolive') throw new Error('the live /api on a preview answered ' + (j.ok ? 'ok' : j.error));
  await page.goto(root + 'ops/', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('text=Sign in first', { timeout: 15000 });
  const link = await page.getAttribute('.center a', 'href');
  if (link !== '/') throw new Error('/ops/ points to ' + link + ' to sign in, not the live app');
  return { note: 'the live /api answers nolive on the preview; /ops/ asks to sign in at the live app' };
});

// 0c. Sign-in self-fix messages (task 67, 11 Dec 2026): signinHelp spots a domain typo without a sign-in, and the
// decluttered sign-in footer shows Get help, See a demo and Privacy policy. One Members read.
await check('Sign-in', 'Self-fix help and the footer', async () => {
  const res = await ctx.request.post(URL0 + 'api', { headers: { 'Content-Type': 'text/plain;charset=utf-8' }, data: JSON.stringify({ fn: 'signinHelp', args: ['betaqa.nobody@gmial.com', ''] }) });
  const j = await res.json();
  if (!j.ok) throw new Error('signinHelp failed: ' + j.error);
  const h = JSON.parse(j.result);
  if (h.typo !== 'betaqa.nobody@gmail.com') throw new Error('expected the typo fix, got ' + JSON.stringify(h.typo));
  if (h.near) throw new Error('a made-up address got an invite hint: ' + h.near);
  await page.goto(URL0 + '?signin=', { waitUntil: 'domcontentloaded' });
  for (const t of ['Get help', 'See a demo', 'Privacy policy', 'Use the PIN']) await page.locator('#signin, #gate-foot').getByText(t).first().waitFor({ state: 'visible', timeout: 15000 }).catch(() => { throw new Error('"' + t + '" is missing on the sign-in screen'); });
  return { note: 'gmial.com gets "Did you mean gmail.com"; footer has Get help, See a demo and Privacy policy' };
});

// 1. The demo trip: needs no PIN, so it runs on every PR
runs.push('demo');
if (await check('Demo trip', 'Opens', async () => {
  await page.goto(URL0 + '?demo=1', { waitUntil: 'domcontentloaded' });
  await appOpen();
  return null;
})) {
  // the first-use tour showed on the demo trip's first open (closed by appOpen); Me > How it works replays it, 4 steps and the send-off
  await check('Demo trip', 'First-use tour', async () => {
    if (!tourSeen) return { warn: 'the tour did not show on the first open' };
    await tab('me');
    await page.click('[data-tour-replay]');
    await page.waitForSelector('#sheet:not([hidden]) [data-tour]', { timeout: 5000 });
    for (let i = 0; i < 5; i++) { await page.click('#sheet [data-tour-next]'); await page.waitForTimeout(300); }
    if (!(await page.locator('#sheet [data-tour-done]').count())) throw new Error('the send-off has no Let\'s go');
    await page.click('#sheet [data-tour-done]');
    await page.waitForTimeout(400);
    if (!(await page.locator('#sheet').isHidden())) throw new Error('Let\'s go did not close the tour');
    return null;
  });
  // the React app shell (task 71): beta draws the header, chat bar and tabs from web/, and Night mode on Me goes
  // through its theme code, kept under the beta storage prefix
  await check('Demo trip', 'Runs on the React app shell, Night mode included', async () => {
    if (!(await page.evaluate(() => !!(window.JFShell && window.JFShell.react)))) throw new Error('the page is not on the React shell');
    await tab('me');
    await page.click('[data-theme-set="dark"]');
    await page.waitForTimeout(300);
    const dark = await page.evaluate(() => [document.documentElement.getAttribute('data-theme'), localStorage.getItem('jfbeta:jf-theme'), localStorage.getItem('jf-theme')]);
    await page.click('[data-theme-set="auto"]');
    await page.waitForTimeout(300);
    const auto = await page.evaluate(() => [document.documentElement.getAttribute('data-theme'), localStorage.getItem('jfbeta:jf-theme')]);
    if (dark[0] !== 'dark' || dark[1] !== 'dark' || dark[2] !== null) throw new Error('Dark did not apply or save under jfbeta: (' + dark.join(', ') + ')');
    if (auto[0] !== null || auto[1] !== null) throw new Error('Auto did not clear the choice');
    return null;
  });
  await tour('Demo trip');
}

// 2. The TEST trips, opened with their test PINs (a fresh phone each time, like a new companion)
if (PINS.length) {
  runs.push('pins');
  await rest(REST_MS, 'Google Sheets read limit');
  await ctx.clearCookies();
  await page.goto(URL0 + '?add=1', { waitUntil: 'domcontentloaded' });
  await page.evaluate(() => { try { localStorage.clear(); } catch (e) {} });
  let opened = 0;
  for (const p of PINS) {
    const ok = await check('PIN trips', 'Open ' + p.key + ' with its PIN', async () => {
      await page.goto(URL0 + '?add=1', { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#gate:not([hidden]) #pin', { timeout: 20000 });
      await page.fill('#pin', p.pin);
      await page.click('#unlock');
      try { await appOpen(); } catch (e) { throw new Error((await gateMessage()) || e.message); }
      await tab('plan');
      tripDays[p.key] = await page.$$eval('#days [data-day]', (bs) => bs.map((b) => b.getAttribute('data-day')));
      return null;
    }, { retry: true });
    if (ok) opened++;
    await rest(OPEN_REST_MS, 'Google Sheets read limit');
  }
  if (opened) {
    // tour the trip that opened last, then switch away and back
    await tour('PIN trips');
    if (opened > 1) await switchTo('PIN trips', false);
  }
}

// 2b. The test clock (QA rethink, JY 10 Dec 2026): the same TEST trip on a phone whose clock says during and after
// the trip. Bugs like the missing 5 Dec Batam weather only showed on some days of a trip. Only the page's clock
// moves (Playwright's clock); the backend keeps the real date. Checks the trip opens on the right day, every tab shows
// without a script error, and the Plan and Group controls still respond.
const clockTrip = PINS.find((p) => (tripDays[p.key] || []).length > 1);
if (clockTrip && process.env.QA_CLOCK !== 'off') {
  runs.push('clock');
  const d = tripDays[clockTrip.key];
  const shift = (iso, n) => new Date(Date.parse(iso + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
  const when = [
    // 3 dates, not 5 (JY, 10 Dec 2026: Actions minutes): 5 days before and the last day were dropped
    ['first day', d[0], d[0]],
    ['middle day', d[Math.floor(d.length / 2)], d[Math.floor(d.length / 2)]],
    ['3 days after', shift(d[d.length - 1], 3), d[0]],
  ];
  const mainPage = page;
  for (const [what, day, want] of when) {
    await rest(OPEN_REST_MS, 'Google Sheets read limit');
    const label = 'Clock: ' + what;
    const c = await browser.newContext({ ...devices['iPhone 13'], locale: 'en-GB', timezoneId: 'Asia/Singapore' });
    await c.clock.setFixedTime(new Date(day + 'T10:00:00+08:00'));  // timers still run; Date says 10 am that day
    page = await c.newPage();
    page.on('pageerror', (e) => { pageErrors.push(String(e && e.message || e)); });
    page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(hide(m.text()).slice(0, 200)); });
    const ok = await check(label, 'Opens ' + clockTrip.key + ' on ' + day, async () => {
      await page.goto(URL0 + '?add=1', { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#gate:not([hidden]) #pin', { timeout: 20000 });
      await page.fill('#pin', clockTrip.pin);
      await page.click('#unlock');
      try { await appOpen(); } catch (e) { throw new Error((await gateMessage()) || e.message); }
      await tab('plan');
      const shown = await page.getAttribute('#days [data-day][aria-pressed="true"]', 'data-day').catch(() => null);
      if (shown !== want) throw new Error('the Plan opened on ' + shown + ', expected ' + want);
      return { note: 'Plan opens on ' + want };
    }, { retry: true });
    if (ok) {
      for (const t of ['plan', 'bookings', 'group', 'expenses', 'me']) {
        if (!(await page.locator('#tab-' + t + ':not([hidden])').count())) continue;
        await check(label, t[0].toUpperCase() + t.slice(1) + ' shows', async () => {
          await tab(t);
          if ((await viewText()).length < 40) throw new Error(t + ' is nearly empty');
          return null;
        });
      }
      await controls(label, 'plan');
      await controls(label, 'group');
    }
    await c.close();
  }
  page = mainPage;
}

// 3. Signed in (email): Your trips, then switching trips keeps the person signed in (regression of 28 Nov 2026)
if (SESSION) {
  runs.push('session');
  await rest(REST_MS, 'Google Sheets read limit');
  const ok = await check('Signed in', 'Your trips', async () => {
    await page.goto(URL0 + '?trips=1&st=' + SESSION, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#yourtrips:not([hidden]) a, #signin:not([hidden])', { timeout: OPEN_MS });
    if (await page.locator('#signin:not([hidden])').count()) {
      // ask the backend why (myTrips only reads), so "the sign-in ended" is never a guess
      const why = await page.evaluate(async (st) => {
        try {
          const r = await fetch(window.__api, { method: 'POST', redirect: 'follow', credentials: 'omit', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ fn: 'myTrips', args: [st] }) });
          const j = await r.json(); return j && j.ok ? 'ok' : String((j && j.error) || 'error');
        } catch (e) { return 'network: ' + String(e && e.message || e); }
      }, SESSION);
      if (why === 'signin') throw new Error('the QA sign-in has ended (signed out, or 60 days passed): sign in on /beta/ again and update the BETA_QA_SESSION secret');
      throw new Error('Your trips showed the sign-in screen; the backend said: ' + why);
    }
    const n = await page.locator('#yourtrips a.ytcard').count();
    if (!n) throw new Error('Your trips lists no trips');
    return { note: n + ' trips' };
  });
  if (ok) {
    await check('Signed in', 'Open a trip', async () => {
      if (!(await page.locator('#yourtrips a.ytcard').count())) await page.goto(URL0 + '?trips=1&st=' + SESSION, { waitUntil: 'domcontentloaded' }).then(() => page.waitForSelector('#yourtrips a.ytcard', { timeout: OPEN_MS }));
      await Promise.all([page.waitForNavigation({ timeout: OPEN_MS }).catch(() => null), page.locator('#yourtrips a.ytcard').first().click()]);
      await appOpen();
      await tab('me');
      if (!(await page.locator('#view [data-signout]').count())) throw new Error('Me shows no Sign out');
      return null;
    }, { retry: true });
    // since 7 Dec 2026 the sign-in stays out of a browser tab's address bar, so a copied link never shares it
    await check('Signed in', 'Sign-in kept out of the address bar', async () => {
      if (/[?&]st=/.test(page.url())) throw new Error('the address bar still carries st=');
      const sl = page.locator('#view a[href*="setup=1"]');
      const setup = (await sl.count()) ? await sl.first().getAttribute('href') : null;
      if (setup && !/[?&]st=/.test(setup)) throw new Error('Set up the icon no longer carries the sign-in, so a new Home Screen icon would open signed out');
      return { note: setup ? 'Set up the icon still carries it' : 'no Set up the icon link on this page' };
    });
    // no tab tour here (JY, 10 Dec 2026: Actions minutes): the demo and PIN trips already tour the same screens; this
    // part keeps only what is different when signed in
    await switchTo('Signed in', true);
    await savesChecks();
  }
}

await browser.close();

const fails = results.filter((r) => r.status === 'fail').length;
const warns = results.filter((r) => r.status === 'warn').length;
const passes = results.filter((r) => r.status === 'pass').length;
const icon = { pass: '✅', warn: '⚠️', fail: '❌' };
let md = (fails ? '❌ **Beta QA failed**' : '✅ **Beta QA passed**') + ': ' + passes + ' passed, ' + warns + ' to look at, ' + fails + ' failed.\n\n';
md += '| | Area | Check | Note |\n|---|---|---|---|\n';
md += results.map((r) => '| ' + icon[r.status] + ' | ' + r.group + ' | ' + r.name + ' | ' + hide(r.note).replace(/\|/g, '/') + ' |').join('\n') + '\n';
const skipped = [];
if (!PINS.length) skipped.push('PIN trips (set the BETA_QA_PINS secret)');
if (!SESSION) skipped.push(SESSION_RAW ? 'signed-in switching (BETA_QA_SESSION is set but holds no 64-character code: paste the part after st= in the /beta/ link)' : 'signed-in switching (set the BETA_QA_SESSION secret)');
if (skipped.length) md += '\nNot checked: ' + skipped.join('; ') + '.\n';
const uniqErr = [...new Set(consoleErrors)].slice(0, 8);
if (uniqErr.length) md += '\n<details><summary>Console errors (' + consoleErrors.length + ')</summary>\n\n' + uniqErr.map((e) => '- `' + e.replace(/`/g, "'") + '`').join('\n') + '\n</details>\n';
fs.writeFileSync(path.join(OUT, 'summary.md'), md);
fs.writeFileSync(path.join(OUT, 'results.json'), JSON.stringify({ url: URL0, runs, passes, warns, fails, results, consoleErrors: uniqErr }, null, 2));
console.log('\n' + md);
process.exit(fails ? 1 : 0);
