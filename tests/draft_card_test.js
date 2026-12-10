// The first draft's welcome (JY 10 Dec 2026): "Fresh out of the egg" was overkill for a trip started from a couple of
// sentences. Checks draftDetailed and draftLines (app/template.html, run on their own in Node).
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
const l = ctx.draftLines('What we found\n- Kept your Day 2 onsen\nTo fill in:\n- Book the rental car');
check(JSON.stringify(l) === JSON.stringify(['We kept:', 'Kept your Day 2 onsen', 'Over to you:', 'Book the rental car']), 'the summary reads We kept / Over to you: ' + JSON.stringify(l));
if (fails) { console.log(fails + ' failed'); process.exit(1); }
console.log('all draft card checks passed');
