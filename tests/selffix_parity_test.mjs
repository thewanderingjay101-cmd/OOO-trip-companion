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

console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
