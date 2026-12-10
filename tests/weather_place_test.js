// Weather place names: an area shows with its city ("An Hải, Da Nang"), a city in its own right on its own
// (wxCityOf and wxLabel in app/template.html, run here on their own in Node, with place search results as Open-Meteo
// returns them). Run: node tests/weather_place_test.js
'use strict';
const fs = require('fs'), path = require('path'), vm = require('vm');
const src = fs.readFileSync(path.join(__dirname, '..', 'app', 'template.html'), 'utf8');
function grab(start, end) {
  const a = src.indexOf(start), b = src.indexOf(end, a);
  if (a < 0 || b < a) { console.log('FAIL could not find ' + start.trim() + ' in app/template.html'); process.exit(1); }
  return src.slice(a, b);
}
const code = grab('  function wxNorm(', '\n', 0) + '\n' + grab('  var WX_CITY_RE', '  function wxFind(');
const ctx = {}; vm.createContext(ctx); vm.runInContext(code + '\nthis.cityOf = wxCityOf; this.label = wxLabel;', ctx);
let fails = 0;
function check(ok, msg) { console.log((ok ? 'ok   ' : 'FAIL ') + msg); if (!ok) fails++; }
function is(x, want, msg) { const got = ctx.cityOf(x); check(got === want, msg + ': "' + got + '"'); }
is({ name: 'An Hải', feature_code: 'PPL', admin1: 'Da Nang City', admin2: 'Sơn Trà District' }, 'Da Nang', 'An Hải is in Da Nang');
is({ name: 'Ngũ Hành Sơn', feature_code: 'PPLA2', admin1: 'Da Nang City', admin2: 'Quận Ngũ Hành Sơn' }, 'Da Nang', 'Ngũ Hành Sơn is in Da Nang');
is({ name: 'Hoi An', feature_code: 'PPL', admin1: 'Da Nang City', admin2: 'Thành Phố Hội An' }, '', 'Hoi An is a city in its own right (its district is Hoi An city)');
is({ name: 'Da Nang', feature_code: 'PPLA', admin1: 'Da Nang City' }, '', 'Da Nang is Da Nang');
is({ name: 'Shinjuku', feature_code: 'PPLX', admin1: 'Tokyo', admin2: 'Shinjuku' }, 'Tokyo', 'Shinjuku (part of a bigger place) is in Tokyo');
is({ name: 'Kobe', feature_code: 'PPLA', admin1: 'Hyōgo', admin2: 'Kobe Shi' }, '', 'Kobe stays Kobe, not Kobe, Hyogo');
is({ name: 'Osaka', feature_code: 'PPLA', admin1: 'Osaka' }, '', 'Osaka stays Osaka');
is({ name: 'Otsu', feature_code: 'PPLA', admin1: 'Shiga' }, '', 'a prefecture is not a city (Otsu, not Otsu, Shiga)');
is({ name: 'Batam', feature_code: 'PPLA2', admin1: 'Riau Islands', admin2: 'Kota Batam' }, '', 'Batam stays Batam');
is({ name: 'Bến Nghé', feature_code: 'PPL', admin1: 'Ho Chi Minh City (HCMC)', admin2: 'Quận Một' }, 'Ho Chi Minh', 'a bracket after the city is dropped');
is({ name: 'Paris', feature_code: 'PPLC', admin1: 'Île-de-France', admin2: 'Paris' }, '', 'Paris stays Paris');
check(ctx.label({ loc: 'An Hải', city: 'Da Nang' }) === 'An Hải, Da Nang', 'Weather calls it "An Hải, Da Nang"');
check(ctx.label({ loc: 'Hoi An', city: '' }) === 'Hoi An', 'a city in its own right is just its name');
console.log(fails ? fails + ' failed' : 'all passed');
process.exit(fails ? 1 : 0);
