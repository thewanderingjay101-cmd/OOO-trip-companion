// The first draft's welcome (JY 10 Dec 2026): "Fresh out of the egg" was overkill for a trip started from a couple of
// sentences. Checks draftDetailed, draftSummary and gapIcon (app/template.html, run on their own in Node).
// Run: node tests/draft_card_test.js
'use strict';
const fs = require('fs'), path = require('path'), vm = require('vm');
const src = fs.readFileSync(path.join(__dirname, '..', 'app', 'template.html'), 'utf8');
const a = src.indexOf('  var DRAFT_DETAILED = '), b = src.indexOf('  function draftItems()', a);
if (a < 0 || b < a) { console.log('FAIL could not find draftDetailed in app/template.html'); process.exit(1); }
const ctx = {}; vm.createContext(ctx); vm.runInContext(src.slice(a, b), ctx);
let fails = 0;
function check(ok, msg) { console.log((ok ? 'ok   ' : 'FAIL ') + msg); if (!ok) fails++; }
const it = (n, tag) => Array.from({ length: n }, () => ({ tags: [tag] }));
check(!ctx.draftDetailed(it(2, 'YOURS').concat(it(30, 'ADDED'))), 'a trip from a couple of sentences (2 of their stops): straight into the plan, no Hatched screen');
check(ctx.draftDetailed(it(12, 'YOURS').concat(it(10, 'ADDED'))), 'a detailed plan (12 of their stops kept): Hatched shows once');
check(!ctx.draftDetailed([]), 'nothing planned: no Hatched screen');
// layout C (JY 10 Dec 2026): one sentence on what we kept, then the gaps as short labels
let m = ctx.draftSummary('We kept your Day 2 onsen and the lake hotel, and filled in the meals.\nTo fill in:\n- Flights\n- Sample Spa\n- Thu lunch');
check(m.said === 'We kept your Day 2 onsen and the lake hotel, and filled in the meals.' && JSON.stringify(m.gaps) === '["Flights","Sample Spa","Thu lunch"]', 'new reply: one sentence and three gap labels ' + JSON.stringify(m));
m = ctx.draftSummary('What we found\n- Kept your Day 2 onsen\n- Added a grill dinner\nTo fill in:\n- Book the rental car for the whole of the second week');
check(m.said === 'Kept your Day 2 onsen. Added a grill dinner.', 'an older reply still reads as sentences, without its heading: ' + m.said);
check(m.gaps.length === 1 && m.gaps[0].length <= 31 && /…$/.test(m.gaps[0]), 'a long gap is cut to a chip: ' + m.gaps[0]);
m = ctx.draftSummary('');
check(m.said === '' && m.gaps.length === 0, 'no reply: nothing (the page writes its own line and Read through your days)');
check(ctx.gapIcon('Flights') === '✈︎ ' && ctx.gapIcon('Thu lunch').indexOf('🍜') === 0 && ctx.gapIcon('Book the Sample Spa').indexOf('🎟') === 0 && ctx.gapIcon('Visa') === '', 'gap icons: flight, food, booking, none');
if (fails) { console.log(fails + ' failed'); process.exit(1); }
console.log('all draft card checks passed');
