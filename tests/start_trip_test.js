// Start a trip, I already have a plan: checks that where and when are filled in from pasted plan text
// (stGleanText in app/template.html, run here on its own in Node). Run: node tests/start_trip_test.js
'use strict';
const fs = require('fs'), path = require('path'), vm = require('vm');
const src = fs.readFileSync(path.join(__dirname, '..', 'app', 'template.html'), 'utf8');
const a = src.indexOf('  var ST_COUNTRIES = {'), b = src.indexOf('  function stGlean() {');
if (a < 0 || b < a) { console.log('FAIL could not find stGleanText in app/template.html'); process.exit(1); }
// ST_COUNTRIES and the glean helpers, without the rest of the page
const code = src.slice(a, src.indexOf('  function stLabel(', a)) + src.slice(src.indexOf('  var ST_CITIES = {'), b);
const ctx = {}; vm.createContext(ctx); vm.runInContext(code + '\nthis.glean = stGleanText;', ctx);
let fails = 0;
function check(ok, msg) { console.log((ok ? 'ok   ' : 'FAIL ') + msg); if (!ok) fails++; }
const T = '2026-11-27';
let g = ctx.glean('Kansai trip\n11 December 2026 Wednesday\nLand at KIX, train to Osaka\n13 December 2026 Friday\nKyoto day\n20 December 2026 Saturday\nFly home', T);
check(g.start === '2026-12-11' && g.end === '2026-12-20', 'day headings give first and last day: ' + g.start + ' to ' + g.end);
check(g.name === 'Kansai' && g.country === 'Japan', 'first place named wins, with its country: ' + g.name + ', ' + g.country);
g = ctx.glean('Danang / Hoi An, Jan 15 - Jan 20\nDay 1 Jan 15: land 3pm', T);
check(g.name === 'Da Nang' && g.country === 'Vietnam', 'Danang is written Da Nang, in Vietnam');
check(g.start === '2027-01-15' && g.end === '2027-01-20', 'dates with no year are the next time they come round: ' + g.start + ' to ' + g.end);
g = ctx.glean('Seoul 2027-03-02 to 2027-03-08', T);
check(g.start === '2027-03-02' && g.end === '2027-03-08' && g.country === 'South Korea', 'ISO dates and Seoul');
g = ctx.glean('Tokyo 1 Dec 2026 and back 30 Jan 2027', T);
check(!g.start && !g.end && g.name === 'Tokyo', 'more than 31 days apart: dates left for the person');
g = ctx.glean('Somewhere in Italy, 5 May 2027', T);
check(!g.name && g.country === 'Italy' && g.start === '2027-05-05', 'a country with no known city: country only');
g = ctx.glean('just some notes', T);
check(!g.name && !g.country && !g.start, 'nothing found: nothing filled');
g = ctx.glean('30 February 2027 Paris', T);
check(!g.start && g.name === 'Paris', 'an impossible date is ignored');
g = ctx.glean('Flight SQ618 15/01/2027 to Osaka, return 19/01/2027', T);
check(g.start === '2027-01-15' && g.end === '2027-01-19' && g.name === 'Osaka', 'day/month/year dates, as in booking PDFs: ' + g.start + ' to ' + g.end);
g = ctx.glean('Booked 03/11/2026. Check in 12/24/2026, Seoul', T);
check(g.start === '2026-12-24' && g.end === '2026-12-24', 'a date that only reads month first is read that way, and a past booking date is ignored');
if (fails) { console.log(fails + ' failed'); process.exit(1); }
console.log('all start trip checks passed');
