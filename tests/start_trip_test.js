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
check(g.name === 'Kansai, Osaka and Kyoto' && g.country === 'Japan', 'every place named, in order, with the first one\'s country: ' + g.name + ', ' + g.country);
g = ctx.glean('Danang / Hoi An, Jan 15 - Jan 20\nDay 1 Jan 15: land 3pm', T);
check(g.name === 'Da Nang and Hoi An' && g.country === 'Vietnam', 'Danang is written Da Nang, in Vietnam: ' + g.name);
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
// Tell us about your trip (JY 10 Dec 2026): a line in their own words
g = ctx.glean('Da Nang and Hoi An, 16 to 20 Jan. 4 of us, relaxed', T);
check(g.name === 'Da Nang and Hoi An' && g.country === 'Vietnam' && g.start === '2027-01-16' && g.end === '2027-01-20', 'every place named, and a range written once, "16 to 20 Jan": ' + g.start + ' to ' + g.end);
g = ctx.glean('Tokyo Mar 3-8 2027, love food', T);
check(g.start === '2027-03-03' && g.end === '2027-03-08' && g.country === 'Japan', '"Mar 3-8 2027": ' + g.start + ' to ' + g.end);
g = ctx.glean('Seoul from 3 March, 5 days', T);
check(g.start === '2027-03-03' && g.end === '2027-03-07', 'one date and a length in days: ' + g.start + ' to ' + g.end);
g = ctx.glean('Bangkok 5D4N from 10 Feb 2027', T);
check(g.start === '2027-02-10' && g.end === '2027-02-14', '5D4N: ' + g.start + ' to ' + g.end);
g = ctx.glean('Flying from Singapore to Batam on 12 Dec', T);
check(g.name === 'Batam' && /^Indonesia/.test(g.country), 'where they leave from does not count: ' + g.name);
g = ctx.glean('Lunch 12 to 2 pm, Dec 12 - 14 Osaka', T);
check(g.start === '2026-12-12' && g.end === '2026-12-14', 'times are not read as dates: ' + g.start + ' to ' + g.end);
// No fixed dates yet (JY 10 Dec 2026): a month and a length give Roughly
g = ctx.glean('Japan in March, about 5 days, food and onsen', T);
check(!g.start && g.month === '2027-03' && g.days === 5, 'a month and a length, no dates: ' + g.month + ', ' + g.days + ' days');
g = ctx.glean('Somewhere warm in December 2026 for a week', T);
check(g.month === '2026-12' && g.days === 7, 'a month with its year, and a week: ' + g.month + ', ' + g.days);
g = ctx.glean('Seoul 4 nights', T);
check(!g.month && g.days === 5 && g.name === 'Seoul', 'a length alone: ' + g.days + ' days, no month');
g = ctx.glean('Osaka 3 to 6 March 2027', T);
check(g.start === '2027-03-03' && !g.month && !g.days, 'exact dates win over Roughly');
// Any place, not only the list (JY 10 Dec 2026): the names to look up, and "what's a good time to go"
const JY = 'Niigata and its surrounds. 10-12 days. What’s a good time to go\nFood: local favourites\nPace (relaxed, balanced or packed): balanced but no start before 9.30am \n\nIdeally road trip';
g = ctx.glean(JY, T);
const names = vm.runInContext('stPlaceNames', ctx);
check(!g.name && JSON.stringify(names(JY)) === '["Niigata"]', 'a place not on the list is looked up; labels and sentence words are not: ' + JSON.stringify(names(JY)));
check(g.month === 'best' && g.days === 12 && !g.start, '"what\'s a good time to go" and "10-12 days": best time, 12 days: ' + g.month + ', ' + g.days);
check(JSON.stringify(names('Flying from Singapore to Hakuba Valley with the kids in Feb')) === '["Hakuba Valley"]', 'where they leave from and months are not looked up: ' + JSON.stringify(names('Flying from Singapore to Hakuba Valley with the kids in Feb')));
check(JSON.stringify(names('We want Japan, maybe Shirakawa-go and Gokayama')) === '["Shirakawa-go","Gokayama"]', 'country names are left out, the rest in order: ' + JSON.stringify(names('We want Japan, maybe Shirakawa-go and Gokayama')));
g = ctx.glean('Tokyo in May, about a week', T);
check(g.month === '2027-05' && g.days === 7, 'a month named still wins: ' + g.month);
g = ctx.glean('Japan in March, dates flexible, about 7 days', T);
check(g.month === '2027-03' && g.days === 7, 'a month they named wins over "flexible": ' + g.month);
// The city list (places.json from GeoNames, JY 10 Dec 2026): any city or region, its country, currency and time zone
vm.runInContext('stDbIndex(' + fs.readFileSync(path.join(__dirname, '..', 'places.json'), 'utf8') + ')', ctx);
const find = vm.runInContext('stDbFind', ctx), cof = vm.runInContext('stCountryOf', ctx);
let h = find('Niigata');
check(h && h.name === 'Niigata' && h.cc === 'JP' && cof(h) === 'Japan', 'Niigata is in the list, in Japan: ' + JSON.stringify(h));
h = find('Hội An');
check(h && h.name === 'Hoi An' && cof(h) === 'Vietnam', 'accents don\'t matter: ' + (h && h.name));
h = find('Ubud area');
check(h && cof(h) === 'Indonesia (Bali)', 'Bali\'s time zone picks Indonesia (Bali): ' + (h && cof(h)));
h = find('Perth');
check(h && cof(h) === 'Australia (Perth)', 'the biggest Perth wins, in Perth time: ' + (h && cof(h)));
h = find('Seattle');
check(h && cof(h) === 'USA (West Coast)', 'a US city picks its coast: ' + (h && cof(h)));
h = find('Hokkaido');
check(h && h.cc === 'JP' && h.tz === 'Asia/Tokyo', 'regions too (Hokkaido)');
h = find('Lima');
check(h && cof(h) === '' && h.cur === 'PEN' && h.tz === 'America/Lima' && h.country === 'Peru', 'a country not on the Country list: Other, with its currency and time zone: ' + JSON.stringify(h));
check(!find('Hogwarts'), 'not a place: nothing');
// Bug (JY 10 Dec 2026): the setup doc's placeholder intro showed on Group (opened from Visa and entry while the draft was
// written). The overview hides it; this keeps the page's pattern in step with the text Setup.js writes.
{
  const setupJs = fs.readFileSync(path.join(__dirname, '..', 'app', 'appscript', 'Setup.js'), 'utf8');
  const ph = /'(One or two fun lines about the trip go here[^']*)'/.exec(setupJs);
  const re = /var OV_INTRO_PLACEHOLDER = (\/.*\/i);/.exec(src);
  const rx = re && vm.runInNewContext(re[1]);
  check(ph && rx && rx.test(ph[1]) && !rx.test('Three days, two ramen shops'), 'the setup doc\'s placeholder intro is never shown on Group');
}
const pl = vm.runInContext('stPlaceIn', ctx);
check(pl('tokyo').country === 'Japan' && pl('Hakone').country === 'Japan' && pl('Brisbane').country === 'Australia (Brisbane)' && !pl('Atlantis').country, 'a city typed in Where to gives its country');
g = ctx.glean('Siem Reap 3 days then Bangkok, Hoi An after', T);
check(g.name === 'Siem Reap, Bangkok and Hoi An' && g.country === 'Cambodia' && g.countries.length === 3, 'places in several countries: all named, money and times from the first: ' + g.name);
if (fails) { console.log(fails + ' failed'); process.exit(1); }
console.log('all start trip checks passed');
