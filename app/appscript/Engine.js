/**
 * Questions on the API engine (task 34, 12 Dec 2026): instead of starting the Claude question routine on JY's plan,
 * a question is sent to the Worker's API engine (worker/src/engine/), which calls Claude Haiku through Cloudflare AI
 * Gateway, paid from the Max plan's monthly API credits, and keeps each run's model, tokens and exact cost.
 *
 * Switch: script property ASK_ENGINE = on (test project first). It also needs BRIDGE_SECRET (the same secret as the D1
 * bridge, task 61). Off: questions go to the routine exactly as before (ASK_FIRE_URL and ASK_FIRE_TOKEN).
 *
 * How a question flows, with the switch on:
 *   1. askQuestion (Ask.js) adds the Asking row and charges as before, then fireAsk_ calls engineAsk_: it sends the
 *      trip's data (the same plan and expenses the app shows, never file ids) and the Asking rows to the engine
 *      ('start'). The Questions tab row's Session is "engine:<run id>".
 *   2. The engine answers in the background (a few seconds on Haiku) and keeps the answers in D1 (engine_runs).
 *   3. The next inbox read that still has Asking rows (getInbox, every 20 s while the asker's page shows Answering)
 *      calls collectEngineAnswers_ (from retryAsks_): it fetches finished runs ('results'), writes each answer into
 *      its inbox row (Status Done, Reply, Done at) if that row is still Asking, fills the usage columns of the
 *      Questions row from the engine's exact numbers, and marks the runs picked up ('collected').
 *   A run that failed leaves its rows Asking, so retryAsks_ starts them again after ASK_RETRY_MS, free, as before.
 * Photos and files to read (Reading rows) still go to the routine: the engine doesn't open Drive files yet.
 */

/** True when questions go to the API engine on this project. */
function askEngineOn_() {
  var p = PropertiesService.getScriptProperties();
  return String(p.getProperty('ASK_ENGINE') || '').trim().toLowerCase() === 'on' &&
    String(p.getProperty('BRIDGE_SECRET') || '').length >= 32;
}

/** The engine's address: the bridge's, with /engine instead of /bridge (so BRIDGE_URL also points at a PR's preview). */
function engineUrl_() {
  return bridgeUrl_().replace(/\/bridge$/, '/engine');
}

/** One engine call: {op, ...body} -> the answer's fields. Throws 'engine <error>'. Reads are tried twice; a start once. */
function engine_(op, body) {
  var secret = String(PropertiesService.getScriptProperties().getProperty('BRIDGE_SECRET') || '');
  if (secret.length < 32) throw new Error('engine nosecret');
  var payload = JSON.stringify(Object.assign({ op: op }, body || {}));
  var tries = op === 'start' ? 1 : 2, res = null, code = 0;
  for (var i = 0; i < tries; i++) {
    if (i) Utilities.sleep(300);
    try {
      res = UrlFetchApp.fetch(engineUrl_(), { method: 'post', contentType: 'application/json', payload: payload,
        headers: { Authorization: 'Bearer ' + secret }, muteHttpExceptions: true, followRedirects: false });
      code = res.getResponseCode();
      if (code < 500) break;
    } catch (err) {
      if (i === tries - 1) throw new Error('engine unreachable: ' + err.message);
    }
  }
  var j = null;
  try { j = JSON.parse(res.getContentText()); } catch (err) { j = null; }
  if (!j || j.ok !== true) throw new Error('engine ' + (j && j.error || ('http ' + code)) + (j && j.ref ? ' ' + j.ref : ''));
  return j;
}

/**
 * Sends the trip's Asking rows to the engine. all: the inbox rows (inboxRows_). Returns "engine:<run id>", or '' when
 * there is nothing to ask. Throws if the engine won't take it (askQuestion then refunds, as for the routine).
 */
function engineAsk_(trip, all) {
  var qs = (all || []).filter(function (m) { return String(m.status).trim().toLowerCase() === 'asking'; })
    .slice(-20).map(function (m) { return { row: m.row, from: String(m.from || ''), text: String(m.text || '') }; });
  if (!qs.length) return '';
  // the same data the app shows (cached a minute); its meta never holds the doc or sheet ids
  var data = getTripData_(trip, false, true) || {};
  var input = {
    trip: { key: trip.key, name: trip.name, tz: trip.tz, place: String(trip.place || ''), start: String(trip.start || ''), end: String(trip.end || '') },
    now: Utilities.formatDate(new Date(), trip.tz, 'yyyy-MM-dd HH:mm'),
    questions: qs,
    data: { meta: data.meta, plan: data.plan, trip: data.trip, expenses: data.expenses }
  };
  var by = ACCESS && ACCESS.kind === 'session' ? String(ACCESS.email || '') : (qs[qs.length - 1].from || '');
  var res = engine_('start', { job: 'ask', trip: trip.key, by: by, input: input });
  return 'engine:' + res.id;
}

/** Writes one answer into its inbox row (Status Done, Reply, Done at). */
function engineWriteAnswer_(trip, id, row, answer) {
  var done = Utilities.formatDate(new Date(), trip.tz, 'yyyy-MM-dd HH:mm');
  // inboxSet_ comes with the inbox move to D1 (task 63); until then, the sheet as the question routine wrote it
  if (typeof inboxSet_ === 'function') { inboxSet_(id, row, { status: 'Done', reply: answer, done: done }); return done; }
  Sheets.Spreadsheets.Values.update({ values: [['Done', answer, done]] }, id, 'Inbox!D' + row + ':F' + row, { valueInputOption: 'RAW' });
  return done;
}

/**
 * Called on an inbox read (retryAsks_) while the trip has Asking rows: writes the engine's finished answers into
 * their rows and updates rows (the in-memory list) to match, so the same read already shows them. Never throws.
 */
function collectEngineAnswers_(trip, id, rows) {
  try {
    if (!askEngineOn_()) return;
    var asking = {};
    rows.forEach(function (m) { if (String(m.status).trim().toLowerCase() === 'asking') asking[m.row] = m; });
    if (!Object.keys(asking).length) return;
    var runs = engine_('results', { trip: trip.key, job: 'ask' }).runs || [];
    if (!runs.length) return;
    var qrows = null;
    runs.forEach(function (run) {
      var answers = run.status === 'done' && run.output && run.output.answers || [];
      answers.forEach(function (a) {
        var m = asking[a.row];
        if (!m) return;  // answered already, cancelled, or no longer a question
        m.done = engineWriteAnswer_(trip, id, a.row, String(a.answer || '').slice(0, 600));
        m.status = 'Done'; m.reply = String(a.answer || '').slice(0, 600);
        delete asking[a.row];
      });
      // the Questions row that started this run gets the engine's exact usage (the routine's came from the collector)
      try {
        qrows = qrows || membersRows_('Questions');
        qrows.filter(function (q) { return q.Session === 'engine:' + run.id; }).forEach(function (q) {
          membersUpdate_('Questions', q._row, { 'Model': run.model, 'Steps': run.steps, 'Input tokens': run.input_tokens,
            'Cache write': run.cache_write, 'Cache read': run.cache_read, 'Output tokens': run.output_tokens,
            'Cost (US$)': run.cost_usd, 'Duration (s)': run.duration_s, 'Collected at': isoNow_(),
            'Note': run.status === 'failed' ? ('Engine run failed: ' + String(run.error || '').slice(0, 200)) : (q.Note || '') });
        });
      } catch (err) { logError_(err, { fn: 'collectEngineAnswers usage', trip: trip.key, detail: run.id }); }
      if (run.status === 'failed') logError_(new Error('engine run failed: ' + run.error), { fn: 'collectEngineAnswers', trip: trip.key, detail: run.id });
    });
    engine_('collected', { ids: runs.map(function (r) { return r.id; }) });
  } catch (err) { logError_(err, { fn: 'collectEngineAnswers', trip: trip.key }); }
}
