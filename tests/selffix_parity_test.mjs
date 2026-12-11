// The sign-in self-fix rules exist twice: shared/selffix.ts (the Ops portal, later the Worker) and
// app/appscript/SelfFix.js (the app's sign-in screen through signinHelp, task 67). This runs both on the same cases
// and checks they agree, plus the mask the app shows matches the portal's. Run: node tests/selffix_parity_test.mjs
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { fixDomainTypo, closestInvite } from '../shared/selffix.ts';
import { maskEmail } from '../portal/src/lib/format.ts';

let fails = 0;
function check(ok, what) { console.log((ok ? 'ok   ' : 'FAIL ') + what); if (!ok) fails++; }

const gs = {};
vm.runInNewContext(readFileSync(new URL('../app/appscript/SelfFix.js', import.meta.url), 'utf8'), gs);

const typos = ['mei@gmial.com', 'mei@gmail.com', 'jo@hotmial.com', 'a@yaho.com', 'x@mail.com', 'x@outlok.com', 'x@icloud.co', 'x@company.com', 'nodomain', '@gmail.com', 'x@singnet.com', 'x@protonmial.com', 'x@qq.com'];
for (const t of typos) check(gs.fixDomainTypo_(t) === fixDomainTypo(t), `fixDomainTypo agrees on ${t} (${fixDomainTypo(t) || 'none'})`);

const invited = ['mei.tan@company.com', 'org@company.com', 'sam.lee@company.com', 'mei.tam@other.com', 'jo@x.com', 'jy@x.com'];
const typed = ['mei.t@company.com', 'mei.tna@company.com', 'mei.tan@company.com', 'sam@company.com', 'mei.tan@other.com', 'j@x.com', 'jx@x.com', 'zzz@company.com', 'orgg@company.com'];
for (const t of typed) check(gs.closestInvite_(t, invited) === closestInvite(t, invited), `closestInvite agrees on ${t} (${closestInvite(t, invited) || 'none'})`);
check(gs.closestInvite_('jx@x.com', invited) === '', 'two invites equally close: no guess');

for (const e of ['mei.tan@company.com', 'jo@x.com', 'a@b.co', 'abcdefghijkl@x.com']) check(gs.maskEmail_(e) === maskEmail(e), `mask agrees on ${e} (${maskEmail(e)})`);

// signinHelp itself, with fake sheets and cache (code review, 11 Dec 2026): the invite hint only looks at the trip
// named, never every trip; the plain link's PIN pause is read from 'pin-fails-any'
const cache = {}, props = {};
Object.assign(gs, {
  CODES_PER_HOUR: 5, MAX_FAILS: 20, SIGNIN_HELP_ALL_PER_HOUR: 600, SIGNIN_HELP_PER_HOUR: 20,
  normEmail_: (e) => String(e || '').trim().toLowerCase(), canonEmail_: (e) => e, emailHash_: (e) => 'h:' + e,
  rateLimit_: () => {}, membersId_: () => 'id',
  membersRows_: (tab) => tab === 'Members' ? [{ Trip: 'a', Email: 'mei.tan@company.com' }, { Trip: 'b', Email: 'sam.lee@company.com' }, { Trip: 'b', Email: 'gone@company.com', Status: 'Removed' }] : [],
  CacheService: { getScriptCache: () => ({ get: (k) => cache[k] || null }) },
  PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => props[k] || null }) },
  // Store.js: the pause as kept before task 62's switch (a LOCK_<key> script property)
  lockoutUntil_: (k) => { const u = Number(props['LOCK_' + k] || 0); return u > Date.now() ? u : 0; },
});
const help = (e, t) => JSON.parse(gs.signinHelp(e, t));
check(help('mei.t@company.com', 'a').near === 'mei.…@company.com', 'invite hint for the trip named');
check(help('mei.t@company.com', '').near === '', 'no invite hint without a trip (never every trip)');
check(help('sam@company.com', 'a').near === '', 'no invite hint from another trip');
check(help('gon@company.com', 'b').near === '', 'a Removed member is never hinted');
check(help('mei.tan@company.com', 'b').near === '', 'no hint for an address already on a trip');
check(help('x@gmial.com', '').typo === 'x@gmail.com', 'typo fixed with no trip');
const soon = Date.now() + 9 * 60e3, later = Date.now() + 5 * 3600e3;
cache['pin-fails-any'] = '20|' + soon;
check(help('', '').lockUntil === soon, "plain link's pause read from pin-fails-any");
check(help('', 'a').lockUntil === 0, "a trip's pause is its own");
props['LOCK_pin-fails-a'] = String(later);
const l = help('', 'a'); check(l.lockUntil === later && l.lockLong, 'long lock for a trip');
cache['code-rate-h:x@y.com'] = '5|' + soon;
check(help('x@y.com', '').limitUntil === soon, 'code limit end time');

console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
