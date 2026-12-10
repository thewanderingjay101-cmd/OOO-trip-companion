// The first draft's welcome (JY 10 Dec 2026): "Fresh out of the egg" was overkill for a trip started from a couple of
// sentences. Checks draftDetailed, draftSummary and gapIcon (app/template.html, run on their own in Node).
// Run: node tests/draft_card_test.js
'use strict';
const fs = require('fs'), path = require('path'), vm = require('vm');
const src = fs.readFileSync(path.join(__dirname, '..', 'app', 'template.html'), 'utf8');
const a = src.indexOf('  var DRAFT_DETAILED = '), b = src.indexOf('  function draftItems()', a);
if (a < 0 || b < a) { console.log('FAIL could not find draftDetailed in app/template.html'); process.exit(1); }
const ctx = { esc: s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;') }; vm.createContext(ctx); vm.runInContext(src.slice(a, b), ctx);
let fails = 0;
function check(ok, msg) { console.log((ok ? 'ok   ' : 'FAIL ') + msg); if (!ok) fails++; }
const it = (n, tag) => Array.from({ length: n }, () => ({ tags: [tag] }));
check(!ctx.draftDetailed(it(2, 'YOURS').concat(it(30, 'ADDED'))), 'a trip from a couple of sentences (2 of their stops): Hatched says what we planned');
check(ctx.draftDetailed(it(12, 'YOURS').concat(it(10, 'ADDED'))), 'a detailed plan (12 of their stops kept): Hatched says what we kept');
check(!ctx.draftDetailed([]), 'nothing planned: not detailed');
// layout C (JY 10 Dec 2026): one sentence on what we kept, then the gaps as short labels
let m = ctx.draftSummary('We kept your Day 2 onsen and the lake hotel, and filled in the meals.\nTo fill in:\n- Flights\n- Sample Spa\n- Thu lunch');
check(m.said === 'We kept your Day 2 onsen and the lake hotel, and filled in the meals.' && JSON.stringify(m.gaps) === '["Flights","Sample Spa","Thu lunch"]', 'new reply: one sentence and three gap labels ' + JSON.stringify(m));
m = ctx.draftSummary('What we found\n- Kept your Day 2 onsen\n- Added a grill dinner\nTo fill in:\n- Book the rental car for the whole of the second week');
check(m.said === 'Kept your Day 2 onsen. Added a grill dinner.', 'an older reply still reads as sentences, without its heading: ' + m.said);
check(m.gaps.length === 1 && m.gaps[0].length <= 31 && /…$/.test(m.gaps[0]), 'a long gap is cut to a chip: ' + m.gaps[0]);
m = ctx.draftSummary('');
check(m.said === '' && m.gaps.length === 0, 'no reply: nothing (the page writes its own line and Read through your days)');
check(ctx.gapIcon('Flights') === '✈︎ ' && ctx.gapIcon('Thu lunch').indexOf('🍜') === 0 && ctx.gapIcon('Book the Sample Spa').indexOf('🎟') === 0 && ctx.gapIcon('Visa') === '', 'gap icons: flight, food, booking, none');
check(ctx.keptLine(15, 'We kept your Day 2 onsen & the lake hotel.') === 'We kept <b>15 of your stops</b>, including your Day 2 onsen &amp; the lake hotel.', 'the kept count leads in bold: ' + ctx.keptLine(15, 'We kept your Day 2 onsen & the lake hotel.'));
check(ctx.keptLine(1, '') === 'We kept <b>1 of your stop</b> and filled in the rest.' && ctx.keptLine(6, 'Kept the onsen.') === 'We kept <b>6 of your stops</b>. Kept the onsen.', 'the count shows with no sentence, or an older one');
m = ctx.draftSummary('We kept your onsen.\nTo fill in:\n- Flights\nThe trip now runs 16 Jan to 22 Jan, to fit your plan.');
check(m.gaps.length === 1 && /The trip now runs/.test(m.said), 'Bug: the app\'s date note joins the sentence, not the gaps: ' + JSON.stringify(m));
m = ctx.draftSummary('We kept your onsen.\nTo fill in: Flights, Hotel night 2');
check(JSON.stringify(m.gaps) === '["Flights","Hotel night 2"]' && m.said === 'We kept your onsen.', 'Bug: gaps on the heading line still become chips: ' + JSON.stringify(m));
m = ctx.draftSummary('We kept your onsen.\nWe picked 3 to 12 May for the cooler weather.\nTo fill in:\n- Flights');
check(m.notes.length === 1 && /We picked/.test(m.said) && m.gaps.length === 1, 'the chosen-dates line is a note, shown on both welcomes: ' + JSON.stringify(m));
if (fails) { console.log(fails + ' failed'); process.exit(1); }
console.log('all draft card checks passed');
