/**
 * Help me choose (JY 10 Dec 2026): someone starting a trip who hasn't picked a place gets three options from a
 * Claude task, the same way Ask works (minutes, on JY's Claude plan, no API key). Nothing is made until they pick
 * one: Plan <place> fills in Start a trip, or Let the group vote starts the trip with a vote on the three.
 *
 * suggestPlaces starts the task (script properties SUGGEST_FIRE_URL and SUGGEST_FIRE_TOKEN) with their words and a
 * one-time pass. The task posts its answer back to this web app as {fn: 'suggestResult', args: [pass, json]}; the
 * answer waits in the script cache for SUGGEST_TTL seconds and the page asks for it with getSuggestions. The pass
 * only lets the task post one answer for this request; it never reads anything.
 *
 * Free, SUGGEST_DAILY times a day per person (UTC day), only for people who may create trips.
 */
var SUGGEST_DAILY = 3, SUGGEST_TTL = 21600, SUGGEST_TEXT_MAX = 1500, SUGGEST_MAX = 3;

function suggestOn_() {
  var p = PropertiesService.getScriptProperties();
  return !!(String(p.getProperty('SUGGEST_FIRE_URL') || '').trim() && String(p.getProperty('SUGGEST_FIRE_TOKEN') || '').trim());
}

function suggestGet_(id) {
  id = String(id || '').replace(/[^a-f0-9]/gi, '').slice(0, 40);
  if (!id) return null;
  try { return JSON.parse(CacheService.getScriptCache().get('suggest-' + id) || 'null'); } catch (e) { return null; }
}
function suggestPut_(id, s) { CacheService.getScriptCache().put('suggest-' + id, JSON.stringify(s), SUGGEST_TTL); }

/** API, signed in: starts Help me choose. text is their words; when is optional rough timing ("March 2027, about 5 days"). Returns {id}. */
function suggestPlaces(token, text, when, people) {
  var s = checkSession_(token);
  if (!s) throw new Error('signin');
  if (!canCreateTrips_(s.email)) throw new Error('notallowed');
  if (!suggestOn_()) throw new Error('suggestoff');
  function clean(v, n) { return String(v == null ? '' : v).replace(/[\u0000-\u0008\u000b-\u001f]+/g, ' ').trim().slice(0, n); }
  text = clean(text, SUGGEST_TEXT_MAX); when = clean(when, 80);
  var n = Math.round(Number(people)) || 0;
  if (!text && !when) throw new Error('empty');
  rateLimit_('suggest-' + emailHash_(canonEmail_(s.email) || s.email), SUGGEST_DAILY, 86400, 'toomany');
  var id = Utilities.getUuid().replace(/-/g, ''), pass = Utilities.getUuid().replace(/-/g, '');
  var url = '';
  try { url = ScriptApp.getService().getUrl() || ''; } catch (e) { url = ''; }
  if (!url) throw new Error('suggestoff');
  suggestPut_(id, { email: canonEmail_(s.email) || s.email, pass: pass, status: 'thinking', at: Date.now(), options: [] });
  CacheService.getScriptCache().put('suggestpass-' + pass, id, SUGGEST_TTL);
  var today = Utilities.formatDate(new Date(), 'Etc/UTC', 'yyyy-MM-dd');
  try {
    var out = fireTask_('SUGGEST_FIRE_URL', 'SUGGEST_FIRE_TOKEN', 'Help me choose from the Just Follow app (' + (isTest_() ? 'TEST backend' : 'live') + '). Today is ' + today + '. ' +
      'Someone starting a trip has not picked where to go. Their words: """' + text.replace(/"""/g, '"') + '""". ' +
      (when ? 'When: ' + when + '. ' : 'When: not decided. ') + (n > 0 ? 'Travellers: ' + n + '. ' : '') +
      'Suggest exactly ' + SUGGEST_MAX + ' different places that fit what they wrote. ' +
      'Send your answer as JSON to ' + url + ' with an HTTP POST (follow redirects), body {"fn":"suggestResult","args":["' + pass + '","<answer as a JSON string>"]}, ' +
      'where the answer is {"options":[{"place":"Da Nang and Hoi An","country":"Vietnam","why":"one or two sentences on why it fits them","when":"best time, e.g. Feb to Apr","days":5}]}. ' +
      'place: the city or cities as people say them (at most 60 characters). country: the country in English. why: at most 240 characters, ' +
      'specific to what they asked for (weather in their month, food, pace, flight time). when: at most 60 characters. days: a sensible trip length, 1 to 31. ' +
      'Post once. If you cannot answer, post {"options":[],"note":"why"}. Answer now, whatever the time.');
    if (!out) throw new Error('SUGGEST_FIRE_URL is not set');
  } catch (err) {
    suggestPut_(id, { email: canonEmail_(s.email) || s.email, pass: '', status: 'failed', at: Date.now(), options: [] });
    logError_(err, { fn: 'suggestPlaces', detail: String(err && err.message || err).slice(0, 300) });
  }
  return JSON.stringify({ id: id, status: suggestGet_(id).status });
}

/** Cleans the task's answer: up to SUGGEST_MAX options, each {place, country, why, when, days}. */
function cleanSuggestions_(json) {
  var a = {};
  try { a = JSON.parse(String(json || '{}')); } catch (e) { return null; }
  if (!a || typeof a !== 'object') return null;
  function s(v, n) { return String(v == null ? '' : v).replace(/<[^>]*>/g, ' ').replace(/[\u0000-\u001f<>]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n); }
  var opts = (Array.isArray(a.options) ? a.options : []).map(function (o) {
    o = o && typeof o === 'object' ? o : {};
    var d = Math.round(Number(o.days));
    return { place: s(o.place, 60), country: s(o.country, 40), why: s(o.why, 240), when: s(o.when, 60), days: d >= 1 && d <= SETUP_MAX_DAYS ? d : 0 };
  }).filter(function (o) { return o.place; }).slice(0, SUGGEST_MAX);
  return { options: opts, note: s(a.note, 200) };
}

/** API, the Help me choose task only (the pass is its key): posts the answer once. */
function suggestResult(pass, json) {
  pass = String(pass || '').replace(/[^a-f0-9]/gi, '').slice(0, 40);
  var cache = CacheService.getScriptCache(), id = pass ? cache.get('suggestpass-' + pass) : null;
  if (!id) throw new Error('nothing');
  var cur = suggestGet_(id);
  if (!cur || cur.pass !== pass || cur.status !== 'thinking') throw new Error('nothing');
  var got = cleanSuggestions_(json);
  if (!got) throw new Error('badvalue');
  cache.remove('suggestpass-' + pass);
  suggestPut_(id, { email: cur.email, pass: '', status: got.options.length ? 'done' : 'failed', at: Date.now(), options: got.options, note: got.note });
  return JSON.stringify({ ok: true, options: got.options.length });
}

/** API, signed in: the answer to the person's own Help me choose. {status: thinking|done|failed|gone, options, note}. */
function getSuggestions(token, id) {
  var s = checkSession_(token);
  if (!s) throw new Error('signin');
  var cur = suggestGet_(id);
  if (!cur || cur.email !== (canonEmail_(s.email) || s.email)) return JSON.stringify({ status: 'gone', options: [] });
  // the task never answered: after 15 minutes the page offers Try again
  if (cur.status === 'thinking' && Date.now() - cur.at > 15 * 60e3) return JSON.stringify({ status: 'failed', options: [] });
  return JSON.stringify({ status: cur.status, options: cur.options || [], note: cur.note || '' });
}
