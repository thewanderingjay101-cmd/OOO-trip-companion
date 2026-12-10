/**
 * My saved places: the personal reference bank (task 43 part 2, 1 Dec 2026).
 *
 * Part 1 (PR #67) gave each trip's doc two lists, "Saved Food Options" and "Saved Places". Those belong to the trip.
 * This file keeps a copy of each person's own saves on the Members sheet's "Saves" tab, keyed by email, so they outlive
 * the trip and follow the person to the next one:
 *   - Me > Your places > My saved places shows them grouped by country and city, marked Been or Not tried, with a short
 *     "What your saves say" line (mySaves). Only the person sees their own saves.
 *   - Start a trip offers them again ("Welcome back to Kyoto") when the new trip goes to a city or country they have
 *     saves for. The picks they keep go into the new doc's Saved lists, and a first draft builds the days around them.
 *
 * Whose save is it? The Apply now task writes "From: <where>, sent by <label>" on each entry; the label is matched to the
 * trip's Members rows (Name). An entry with no "sent by" belongs to the trip's organiser (they wrote it into the doc).
 *
 * Been or Not tried: an entry still in a Saved list is Not tried. Once it leaves the list and the name is a stop in the
 * plan, it is In the plan, and Been once that day has passed. The person can mark any save Been or Not tried by hand, or
 * remove it (column Marked, which wins). Rows are only ever added or updated cell by cell; nothing is deleted.
 *
 * The tab is filled when the person opens My saved places or Start a trip (syncSaves_): each of their trips is read at
 * most every 10 minutes (6 hours once it is over), through the same cached trip data the app already uses.
 */
var SAVES_COLS = ['Email', 'Trip', 'Trip name', 'Trip start', 'Kind', 'Name', 'City', 'Country', 'Area', 'Maps', 'From', 'Status', 'Marked', 'Added', 'Updated'];
var SAVES_TRIPS_MAX = 12;           // trips read per sync, most recent first
var SAVES_SYNC_SECONDS = 600;       // a trip that is still on or coming up is read again after 10 minutes
var SAVES_SYNC_PAST_SECONDS = 21600; // a finished trip after 6 hours
var SAVES_OFFER_MAX = 40;           // picks copied into a new trip's doc

// City -> country, for grouping saves and matching a new trip (the same towns as Start a trip's list, ST_CITIES).
var SAVE_CITIES = {
  'Tokyo': 'Japan', 'Osaka': 'Japan', 'Kyoto': 'Japan', 'Nara': 'Japan', 'Kobe': 'Japan', 'Kansai': 'Japan', 'Hokkaido': 'Japan', 'Sapporo': 'Japan', 'Fukuoka': 'Japan', 'Okinawa': 'Japan', 'Nagoya': 'Japan', 'Hiroshima': 'Japan', 'Hakone': 'Japan', 'Kanazawa': 'Japan', 'Nikko': 'Japan',
  'Seoul': 'South Korea', 'Busan': 'South Korea', 'Jeju': 'South Korea', 'Taipei': 'Taiwan', 'Kaohsiung': 'Taiwan', 'Taichung': 'Taiwan', 'Tainan': 'Taiwan', 'Hong Kong': 'Hong Kong',
  'Shanghai': 'China', 'Beijing': 'China', 'Chengdu': 'China', 'Shenzhen': 'China', 'Guangzhou': 'China', 'Macau': 'Macau',
  'Bangkok': 'Thailand', 'Phuket': 'Thailand', 'Chiang Mai': 'Thailand', 'Krabi': 'Thailand', 'Koh Samui': 'Thailand', 'Pattaya': 'Thailand',
  'Da Nang': 'Vietnam', 'Hoi An': 'Vietnam', 'Hanoi': 'Vietnam', 'Ho Chi Minh City': 'Vietnam', 'Nha Trang': 'Vietnam', 'Phu Quoc': 'Vietnam', 'Ha Long': 'Vietnam', 'Hue': 'Vietnam', 'Sapa': 'Vietnam',
  'Kuala Lumpur': 'Malaysia', 'Penang': 'Malaysia', 'Langkawi': 'Malaysia', 'Malacca': 'Malaysia', 'Ipoh': 'Malaysia', 'Kota Kinabalu': 'Malaysia',
  'Bali': 'Indonesia', 'Ubud': 'Indonesia', 'Batam': 'Indonesia', 'Bintan': 'Indonesia', 'Jakarta': 'Indonesia',
  'Manila': 'Philippines', 'Cebu': 'Philippines', 'Boracay': 'Philippines', 'Palawan': 'Philippines', 'Siem Reap': 'Cambodia', 'Phnom Penh': 'Cambodia', 'Singapore': 'Singapore',
  'Sydney': 'Australia', 'Melbourne': 'Australia', 'Perth': 'Australia', 'Brisbane': 'Australia', 'Auckland': 'New Zealand', 'Queenstown': 'New Zealand',
  'London': 'United Kingdom', 'Edinburgh': 'United Kingdom', 'Paris': 'France', 'Nice': 'France', 'Rome': 'Italy', 'Milan': 'Italy', 'Florence': 'Italy', 'Venice': 'Italy',
  'Barcelona': 'Spain', 'Madrid': 'Spain', 'Munich': 'Germany', 'Berlin': 'Germany', 'Zurich': 'Switzerland', 'Lucerne': 'Switzerland', 'Interlaken': 'Switzerland', 'Istanbul': 'Turkey', 'Cappadocia': 'Turkey',
  'Amsterdam': 'Netherlands', 'Lisbon': 'Portugal', 'Prague': 'Czechia', 'Vienna': 'Austria',
  'Los Angeles': 'USA', 'San Francisco': 'USA', 'Seattle': 'USA', 'New York': 'USA', 'Boston': 'USA', 'Orlando': 'USA'
};
var SAVE_CITY_ALIASES = { 'danang': 'Da Nang', 'saigon': 'Ho Chi Minh City', 'ho chi minh': 'Ho Chi Minh City', 'melaka': 'Malacca', 'halong': 'Ha Long', 'hcmc': 'Ho Chi Minh City' };

// "What your saves say": a few plain words from the names and areas of the saves (no Claude, nothing sent anywhere)
var SAVE_LIKES = [
  ['Street food and markets', /market|hawker|street food|stall|food court|banh mi|bánh mì|takoyaki|yatai|night food/i],
  ['A coffee stop every day', /coffee|caf[eé]\b|kissaten|roaster|espresso|kopi/i],
  ['Sweet treats', /bakery|dessert|cake|gelato|ice cream|pastry|patisserie|mochi|bingsu|donut|waffle|matcha/i],
  ['Noodles and ramen', /ramen|noodle|udon|soba|\bpho\b|phở|laksa|\bmee\b/i],
  ['Temples and shrines', /temple|shrine|pagoda|-ji\b|jinja|\bwat\b|cathedral|church|mosque|torii/i],
  ['Old towns and history', /old town|old quarter|castle|museum|palace|heritage|historic|ancient/i],
  ['Nature and views', /park\b|garden|beach|bamboo|mountain|hike|falls|waterfall|lake|viewpoint|island|forest|onsen|hot spring/i],
  ['Bars and nightlife', /\bbar\b|izakaya|\bpub\b|cocktail|brewery|rooftop|speakeasy/i],
  ['Shopping', /\bshop|mall\b|store|boutique|vintage|outlet|arcade|department/i],
  ['A special dinner now and then', /omakase|kaiseki|michelin|tasting menu|fine dining|wagyu/i]
];

function svNorm_(s) { return String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim(); }

/**
 * The known city named in a piece of text ("Hoi An Old Town" -> "Hoi An"), or ''. With country, a town in that country
 * wins over one elsewhere: Batam has a Nagoya (Nagoya Hill), so "Nagoya Hill, Batam" on an Indonesia trip is Batam, not
 * Nagoya, Japan (JY 10 Dec 2026). A town in another country only counts when the text names that country too.
 */
function svCityIn_(text, country) {
  var t = ' ' + svNorm_(text) + ' ', found = [];
  Object.keys(SAVE_CITIES).concat(Object.keys(SAVE_CITY_ALIASES)).forEach(function (c) {
    var i = t.indexOf(' ' + svNorm_(c) + ' ');
    if (i > -1) found.push({ at: i, city: SAVE_CITY_ALIASES[c] || c, len: c.length });
  });
  if (country) {
    var nc = svNorm_(country);
    found = found.filter(function (f) { var fc = svNorm_(SAVE_CITIES[f.city]); return fc === nc || t.indexOf(' ' + fc + ' ') > -1; });
  }
  found.sort(function (a, b) { return a.at - b.at || b.len - a.len; });
  return found.length ? found[0].city : '';
}

/** A trip's country: its Place ("Kansai, Japan" -> "Japan", "Indonesia (Bali)" -> "Indonesia"), else from its name. */
function svTripCountry_(trip) {
  var p = String(trip.place || '').replace(/\s*\(.*\)\s*$/, '').split(',').pop().trim();
  if (p && !SAVE_CITIES[p]) return p;
  return SAVE_CITIES[svCityIn_(trip.name) || svCityIn_(trip.place)] || p || '';
}

/**
 * City and country of one save: a known town in the area (in the trip's country first), else the last part of
 * "Area: Gion, Kyoto", else the trip's own city. The country is the trip's, unless the area names a town and country
 * elsewhere (JY 10 Dec 2026: Batam saves were filed under Japan).
 */
function svPlaceOf_(area, trip) {
  var tc = svTripCountry_(trip), parts = String(area || '').split(',').map(function (x) { return x.trim(); }).filter(Boolean);
  var known = svCityIn_(area, tc), city = known || (parts.length > 1 ? parts[parts.length - 1] : '');
  if (city && /^\d|^[A-Z]{2,3}$/.test(city)) city = '';  // a postcode or a state code isn't a city
  if (city && !known && SAVE_CITIES[city] && tc && svNorm_(SAVE_CITIES[city]) !== svNorm_(tc)) city = '';  // same rule for the last part
  if (!city) city = svCityIn_(trip.name, tc) || svCityIn_(trip.place, tc) || String(trip.name || '').trim();
  return { city: city.slice(0, 60), country: ((known && SAVE_CITIES[known]) || tc || SAVE_CITIES[city] || '').slice(0, 60) };
}
function svInfo_(s, label) {
  var x = (s.info || []).filter(function (i) { return String(i.label || '').toLowerCase() === label; })[0];
  return x ? String(x.value || '').trim() : '';
}
function svMaps_(s) {
  var l = (s.links || []).filter(function (x) { return /google\.[a-z.]+\/maps|maps\.app\.goo\.gl|goo\.gl\/maps/i.test(x.url || '') && !/\/maps\/dir/i.test(x.url || ''); })[0];
  return l ? String(l.url).slice(0, 500) : '';
}
/** "From: TikTok, sent by KA" -> "KA"; '' when no one is named. */
function svSender_(from) { var m = /sent by\s+([A-Za-z][A-Za-z0-9]{0,11})\b/i.exec(String(from || '')); return m ? m[1].toUpperCase() : ''; }

/** A stable id for one save of one person: trip | kind | name. */
function svId_(trip, kind, name) { return [trip, kind, svNorm_(name)].join('|'); }

/** The plan's stops by name: {normalised name: latest date}. */
function svStops_(plan) {
  var out = {};
  ((plan && plan.days) || []).forEach(function (d) {
    (d.items || []).forEach(function (it) { var k = svNorm_(it.name); if (k.length > 2 && (!out[k] || out[k] < d.date)) out[k] = d.date; });
  });
  return out;
}
function svStopDate_(stops, name) {
  var k = svNorm_(name);
  if (stops[k]) return stops[k];
  if (k.length < 5) return '';
  var hit = Object.keys(stops).filter(function (s) { return s.length >= 5 && (s.indexOf(k) > -1 || k.indexOf(s) > -1); })[0];
  return hit ? stops[hit] : '';
}

/** This person's entries in one trip's Saved lists: [{kind, name, area, maps, from}]. */
function svTripEntries_(trip, plan, member, others) {
  var label = String(member.Name || '').trim().toUpperCase(), org = String(member.Role) === 'Organiser', out = [];
  others = others || [];
  [['Food', plan.saved_food], ['Place', plan.saved_places]].forEach(function (l) {
    (l[1] || []).forEach(function (s) {
      var from = svInfo_(s, 'from'), by = svSender_(from);
      // sent by this person's label; an organiser without a label also gets saves sent by a label nobody else on the trip has
      var theirs = by ? (label ? by === label : org && others.indexOf(by) < 0) : org;
      if (!theirs || !String(s.name || '').trim()) return;
      out.push({ kind: l[0], name: String(s.name).trim().slice(0, 120), area: svInfo_(s, 'area').slice(0, 120), maps: svMaps_(s), from: from.slice(0, 160) });
    });
  });
  return out;
}

/**
 * Brings the person's Saves rows up to date from their trips' docs. Only adds rows and changes cells that differ.
 * Never throws for one trip: a trip that can't be read is skipped and tried again next time.
 */
function syncSaves_(email) {
  email = normEmail_(email);
  if (!email) return 0;
  var cache = CacheService.getScriptCache(), eh = emailHash_(email), demo = demoKey_();
  var all = membersId_(false) ? membersRows_('Members').filter(function (m) { return String(m.Status || 'Active') !== 'Removed'; }) : [];
  var mine = all.filter(function (m) { return normEmail_(m.Email) === email; }), trips = myTripsFor_(email).filter(function (t) { return t.key !== demo; });
  trips.sort(function (a, b) { return a.start < b.start ? 1 : a.start > b.start ? -1 : 0; });
  var todo = trips.slice(0, SAVES_TRIPS_MAX).filter(function (t) { return !cache.get('svsync-' + t.key + '-' + eh); });
  if (!todo.length) return 0;
  var rows = membersRows_('Saves').filter(function (r) { return normEmail_(r.Email) === email; }), adds = [], changed = 0;
  todo.forEach(function (t) {
    var trip = findTrip_(t.key), member = mine.filter(function (m) { return m.Trip === t.key; })[0];
    if (!trip || !member) return;
    var data;
    try { data = getTripData_(trip, false, true); } catch (err) { console.error('syncSaves ' + t.key + ': ' + err.message); return; }
    var plan = (data && data.plan) || {}, stops = svStops_(plan);
    var today = Utilities.formatDate(new Date(), trip.tz || 'Asia/Singapore', 'yyyy-MM-dd'), over = today > trip.end;
    var others = all.filter(function (m) { return m.Trip === t.key && normEmail_(m.Email) !== email && m.Name; })
      .map(function (m) { return String(m.Name).trim().toUpperCase(); });
    var entries = svTripEntries_(trip, plan, member, others), seen = {};
    entries.forEach(function (e) {
      var id = svId_(trip.key, e.kind, e.name);
      if (seen[id]) return;
      seen[id] = 1;
      var pl = svPlaceOf_(e.area, trip);
      var row = rows.filter(function (r) { return svId_(r.Trip, r.Kind, r.Name) === id; })[0];
      if (!row) {
        var o = { 'Email': email, 'Trip': trip.key, 'Trip name': trip.name, 'Trip start': trip.start, 'Kind': e.kind, 'Name': e.name, 'City': pl.city,
          'Country': pl.country, 'Area': e.area, 'Maps': e.maps, 'From': e.from, 'Status': 'Not tried', 'Marked': '', 'Added': nowText_(), 'Updated': nowText_() };
        adds.push(o); rows.push(o);
        return;
      }
      var upd = {};
      if (row.Status !== 'Not tried') upd.Status = 'Not tried';
      if (e.area && row.Area !== e.area) upd.Area = e.area;
      // where it is, worked out again: rows filed under the wrong city or country before 10 Dec 2026 put themselves right
      if (String(row.City || '') !== pl.city) upd.City = pl.city;
      if (String(row.Country || '') !== pl.country) upd.Country = pl.country;
      if (e.maps && row.Maps !== e.maps) upd.Maps = e.maps;
      if (Object.keys(upd).length && row._row) { upd.Updated = nowText_(); membersUpdate_('Saves', row._row, upd); changed++; }
    });
    // saves that left the Saved lists: in the plan now (Been once the day has passed), or as they were
    rows.filter(function (r) { return r.Trip === trip.key && r._row && !seen[svId_(r.Trip, r.Kind, r.Name)]; }).forEach(function (r) {
      var d = svStopDate_(stops, r.Name), st = r.Status;
      if (d) st = d < today ? 'Been' : 'Planned';
      else if (st === 'Planned' && over) st = 'Been';
      var upd = {}, pl = svPlaceOf_(r.Area, trip);
      if (st !== r.Status) upd.Status = st;
      if (String(r.City || '') !== pl.city) upd.City = pl.city;
      if (String(r.Country || '') !== pl.country) upd.Country = pl.country;
      if (Object.keys(upd).length) { upd.Updated = nowText_(); membersUpdate_('Saves', r._row, upd); changed++; }
    });
    cache.put('svsync-' + t.key + '-' + eh, '1', over ? SAVES_SYNC_PAST_SECONDS : SAVES_SYNC_SECONDS);
  });
  membersAppendRows_('Saves', adds);
  return adds.length + changed;
}

/** A save's status after the person's own mark: Been, Planned, Not tried or Removed. */
function svStatus_(r) {
  var m = String(r.Marked || '').trim();
  return m === 'Been' || m === 'Not tried' || m === 'Removed' ? m : String(r.Status || 'Not tried');
}

/** Up to 3 short lines on what the saves lean to, most common first. */
function savesLikes_(saves) {
  if (!saves.length) return [];
  var counts = SAVE_LIKES.map(function (l) {
    return { t: l[0], n: saves.filter(function (s) { return l[1].test(s.name + ' ' + s.area); }).length };
  }).filter(function (c) { return c.n >= (saves.length < 6 ? 1 : 2); });
  counts.sort(function (a, b) { return b.n - a.n; });
  var out = counts.slice(0, 3).map(function (c) { return c.t; });
  var food = saves.filter(function (s) { return s.kind === 'Food'; }).length;
  if (out.length < 3 && food >= 4 && food >= 2 * (saves.length - food)) out.unshift('Food comes first');
  return out.slice(0, 3);
}

/** The person's saves for the page (Removed left out), newest trip first. */
function savesFor_(email) {
  email = normEmail_(email);
  return membersRows_('Saves').filter(function (r) { return normEmail_(r.Email) === email; }).map(function (r) {
    return { id: svId_(r.Trip, r.Kind, r.Name), kind: r.Kind === 'Place' ? 'Place' : 'Food', name: String(r.Name), city: String(r.City || ''), country: String(r.Country || ''),
      area: String(r.Area || ''), maps: String(r.Maps || ''), from: String(r.From || ''), trip: String(r.Trip || ''), tripName: String(r['Trip name'] || ''),
      tripStart: dayCell_(r['Trip start']), status: svStatus_(r) };
  }).filter(function (s) { return s.status !== 'Removed'; })
    .sort(function (a, b) { return a.tripStart < b.tripStart ? 1 : a.tripStart > b.tripStart ? -1 : 0; });
}

/**
 * The saves that fit a new trip, for the Welcome back offer: the ones in its city. City only (JY 10 Dec 2026): a trip
 * to Tokyo shouldn't offer the Kyoto saves just because both are in Japan.
 * where: {name: "Kyoto", place: "Japan"} as typed on Start a trip. Returns null when nothing fits.
 */
function savesMatch_(saves, where) {
  var name = String(where && where.name || ''), country = String(where && where.place || '').replace(/\s*\(.*\)\s*$/, '').trim();
  // every city in "Da Nang and Hoi An" counts (JY 10 Dec 2026), each matched on its own
  var t = ' ' + svNorm_(name) + ' ', cities = [];
  Object.keys(SAVE_CITIES).concat(Object.keys(SAVE_CITY_ALIASES)).forEach(function (c) {
    var city = SAVE_CITY_ALIASES[c] || c;
    if (t.indexOf(' ' + svNorm_(c) + ' ') > -1 && cities.indexOf(city) < 0) cities.push(city);
  });
  if (!cities.length && name.trim()) cities = [name.trim()];
  var ncs = cities.map(svNorm_).filter(Boolean);
  if (!ncs.length) return null;
  var hit = saves.filter(function (s) {
    var c = svNorm_(s.city);
    return c && ncs.some(function (nc) { return c === nc || nc.indexOf(c) > -1 || c.indexOf(nc) > -1; });
  });
  var city = cities[0];
  if (!hit.length) return null;
  var trips = [];
  hit.forEach(function (s) { if (s.tripName && trips.indexOf(s.tripName) < 0) trips.push(s.tripName); });
  var been = hit.filter(function (s) { return s.status === 'Been'; });
  var inCities = [];
  hit.forEach(function (s) { if (s.city && inCities.indexOf(s.city) < 0) inCities.push(s.city); });
  return { level: 'city', where: inCities.length > 1 ? inCities.slice(0, -1).join(', ') + ' and ' + inCities[inCities.length - 1] : (inCities[0] || city), n: hit.length, trips: trips.slice(0, 3),
    untried: hit.filter(function (s) { return s.status !== 'Been'; }).map(function (s) { return s.name; }), been: been.map(function (s) { return s.name; }),
    likes: savesLikes_(hit), ids: hit.map(function (s) { return s.id; }) };
}

function cleanWhere_(w) {
  var o = {};
  try { o = typeof w === 'string' ? JSON.parse(w || '{}') : (w || {}); } catch (err) { o = {}; }
  function s(v) { return String(v == null ? '' : v).replace(/[\u0000-\u001f]+/g, ' ').trim().slice(0, 60); }
  return o && typeof o === 'object' && (o.name || o.place) ? { name: s(o.name), place: s(o.place) } : null;
}

/** API: the signed-in person's saves, what they say, and (with where) the Welcome back offer for a new trip. */
function mySaves(token, whereJson) {
  var s = checkSession_(token);
  if (!s) throw new Error('signin');
  rateLimit_('saves-' + emailHash_(s.email), 60, 3600, 'toomany');
  try { syncSaves_(s.email); } catch (err) { logError_(err, { fn: 'syncSaves', person: s.email }); }
  var saves = savesFor_(s.email), where = cleanWhere_(whereJson);
  return JSON.stringify({ saves: saves, likes: savesLikes_(saves), match: where ? savesMatch_(saves, where) : null });
}

/** API: the person marks one of their saves Been or Not tried, clears their mark (''), or removes it ('Removed'). */
function markSave(token, id, mark) {
  var s = checkSession_(token);
  if (!s) throw new Error('signin');
  mark = ({ 'been': 'Been', 'not tried': 'Not tried', 'removed': 'Removed', '': '' })[String(mark || '').toLowerCase()];
  if (mark === undefined) throw new Error('nothing');
  var email = normEmail_(s.email);
  var row = membersRows_('Saves').filter(function (r) { return normEmail_(r.Email) === email && svId_(r.Trip, r.Kind, r.Name) === String(id || ''); })[0];
  if (!row) throw new Error('nothing');
  membersUpdate_('Saves', row._row, { 'Marked': mark, 'Updated': nowText_() });
  return JSON.stringify({ saves: savesFor_(email) });
}

/**
 * Start a trip > Use my saves: the picks for the new trip, read again from the person's own saves (never from the page).
 * pick: {untried, been, likes}. Returns {food: [...], places: [...], likes: [...], where} or null.
 */
function savesForNewTrip_(email, spec, pick) {
  if (!pick || typeof pick !== 'object' || !(pick.untried || pick.been || pick.likes)) return null;
  var saves = savesFor_(email), m = savesMatch_(saves, { name: spec.name, place: spec.place });
  if (!m) return null;
  var ids = {}; m.ids.forEach(function (id) { ids[id] = 1; });
  var keep = saves.filter(function (s) {
    return ids[s.id] && (s.status === 'Been' ? !!pick.been : !!pick.untried);
  }).slice(0, SAVES_OFFER_MAX);
  var seen = {}, food = [], places = [];
  keep.forEach(function (s) {
    var k = s.kind + '|' + svNorm_(s.name);
    if (seen[k]) return;
    seen[k] = 1;
    (s.kind === 'Place' ? places : food).push(s);
  });
  return { food: food, places: places, likes: pick.likes ? m.likes : [], where: m.where };
}

/**
 * The picks as the plain list a draft carries (JY 10 Dec 2026: picks chosen on Welcome back were lost by a first draft):
 * [{kind: 'Food'|'Place', name, area, maps, from}]. Start a trip keeps it as the trip setting "Draft saves" (Draft.js),
 * so the draft task is told the picks themselves and the new doc keeps the ones the draft didn't place.
 */
function savesList_(picks) {
  if (!picks) return [];
  function when(s) {
    var d = s.tripStart ? MONTHS_LONG[Number(s.tripStart.slice(5, 7)) - 1].slice(0, 3) + ' ' + s.tripStart.slice(0, 4) : '';
    return 'Your saves (' + [s.tripName, d].filter(Boolean).join(', ') + ')' + (s.status === 'Been' ? ', been before' : ', not tried yet');
  }
  function one(kind) { return function (s) { return { kind: kind, name: String(s.name || ''), area: String(s.area || ''), maps: String(s.maps || ''), from: when(s) }; }; }
  return (picks.food || []).map(one('Food')).concat((picks.places || []).map(one('Place')));
}

/** The doc's Saved lists from a savesList_ list, in the layout Parser.js reads (a bold name, italic Area and From lines, a Maps link). */
function savedListHtml_(list) {
  list = list || [];
  function section(title, items) {
    if (!items.length) return '';
    return '<h2>' + title + '</h2>' + items.map(function (s) {
      return '<p><b>' + esc_(s.name) + '</b></p>' + (s.area ? '<p><i>Area: ' + esc_(s.area) + '</i></p>' : '') + (s.from ? '<p><i>From: ' + esc_(s.from) + '</i></p>' : '') +
        (s.maps && /^https:\/\//.test(s.maps) ? '<p><a href="' + esc_(s.maps) + '">Google Maps</a></p>' : '');
    }).join('');
  }
  return section('Saved Food Options', list.filter(function (s) { return s.kind !== 'Place'; })) +
    section('Saved Places', list.filter(function (s) { return s.kind === 'Place'; }));
}

/** The setup doc's Saved lists (Start a trip > Use my saves). */
function savedSectionsHtml_(picks) { return savedListHtml_(savesList_(picks)); }

/**
 * The picks, written out for the draft task (empty when there are none). The task never opens the doc, so it is given
 * the picks themselves: it builds the days around them, and the app keeps the rest in the new doc's Saved lists.
 */
function savesDraftText_(list, likes) {
  list = list || [];
  function names(kind) {
    return list.filter(function (s) { return (s.kind === 'Place') === (kind === 'Place'); }).map(function (s) {
      var bits = [s.area, /been before/.test(s.from) ? 'been before' : ''].filter(Boolean);
      return String(s.name).replace(/[;\n]+/g, ' ').slice(0, 80) + (bits.length ? ' (' + bits.join(', ').replace(/[;\n]+/g, ' ').slice(0, 80) + ')' : '');
    }).join('; ');
  }
  var food = names('Food'), places = names('Place');
  return (list.length ? 'Saved picks (the organiser\'s own saves, ' + list.length + '): ' + (food ? 'Saved Food Options: ' + food + '. ' : '') + (places ? 'Saved Places: ' + places + '. ' : '') +
    'Build the days around them first: place each by area and best route, food in a meal slot near that day\'s stops, written with the name exactly as given and tagged [Yours]. ' +
    'Vet them like any food stop. Don\'t write rows for the ones you don\'t place: the app keeps them in the new doc\'s Saved lists. ' : '') +
    (likes && likes.length ? 'Their saves lean to: ' + likes.join(', ').toLowerCase() + '; let new picks lean the same way. ' : '');
}

/** The picks the draft didn't place: a pick counts as placed when a plan row or backup names it (accents, case and tags ignored). */
function savesUnplaced_(list, plan) {
  var names = [];
  function add(it) { names.push(' ' + svNorm_(String(it.name).replace(/\[(?:yours|added)\]/ig, ' ').replace(/\s-\s*(?:to book|booked)\b/ig, ' ')) + ' '); }
  Object.keys((plan && plan.days) || {}).forEach(function (d) { plan.days[d].forEach(add); });
  ((plan && plan.backups) || []).forEach(add);
  return (list || []).filter(function (s) {
    var n = ' ' + svNorm_(s.name) + ' ';
    if (!n.trim()) return false;
    // "Lunch at Arashiyama Tofu" places Arashiyama Tofu; "Nishiki" placed as a row also places "Nishiki Market (Kyoto)" only when 8+ letters long
    return !names.some(function (x) { return x.indexOf(n) > -1 || (x.trim().length >= 8 && n.indexOf(x) > -1); });
  });
}
