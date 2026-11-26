/**
 * Cost alert email (upgrade task 40, 26 Nov 2026). Emails the admin inbox when Claude spend jumps, so a runaway
 * run or a busy day is seen the same day rather than at the next look at the spend page.
 *
 * Two alerts, each sent once:
 *   - a single run (an Apply now on Runs, or a question start on Questions) whose Cost (US$) is over ALERT_RUN_USD
 *     (default 1.50);
 *   - a day whose Apply now and question spend together is over ALERT_DAY_USD (default 10). Days are the dates in
 *     the rows' Time column (the script's time zone, as everywhere else on the Members sheet).
 *
 * Costs only appear once the daily usage collector has filled a row (README "Claude usage and cost per run"), so
 * checkSpendAlerts runs on an hourly time-driven trigger that JY adds once in each Apps Script project's editor
 * (Triggers > Add Trigger > checkSpendAlerts > Time-driven > Hour timer > Every hour). Only rows from the last
 * ALERT_DAYS days are looked at. It never writes to the sheet: what has already been alerted is kept in script
 * property SPEND_ALERTS, so each run and each day is emailed once. If the email can't be sent (daily cap, no
 * admin address), nothing is marked and the next hour tries again.
 *
 * Who gets it: ADMIN_EMAIL (the admin inbox), or, when that is unset, everyone in ADMIN_EMAILS.
 */
var ALERT_DAYS = 7;

function alertLimits_() {
  var p = PropertiesService.getScriptProperties();
  function num(k, d) {
    var v = String(p.getProperty(k) || '').trim(), n = Number(v);
    return v !== '' && isFinite(n) && n > 0 ? n : d;
  }
  return { run: num('ALERT_RUN_USD', 1.5), day: num('ALERT_DAY_USD', 10) };
}

function alertTo_() {
  var one = normEmail_(PropertiesService.getScriptProperties().getProperty('ADMIN_EMAIL'));
  return one ? [one] : adminEmails_();
}

function alertMoney_(n) { return 'US$' + (Math.round(n * 100) / 100).toFixed(2); }

/** What has been emailed already: {runs: {key: day}, days: {day: total}}. */
function alertState_() {
  var s = null;
  try { s = JSON.parse(PropertiesService.getScriptProperties().getProperty('SPEND_ALERTS') || 'null'); } catch (err) { s = null; }
  if (!s || typeof s !== 'object') s = {};
  return { runs: s.runs && typeof s.runs === 'object' ? s.runs : {}, days: s.days && typeof s.days === 'object' ? s.days : {} };
}

/**
 * Time-driven trigger (hourly): finds runs and days over the limits that haven't been emailed yet and sends one
 * email listing them. Returns {runs, days, sent} (counts of new alerts, and whether an email went out).
 */
function checkSpendAlerts() {
  var lim = alertLimits_(), tz = Session.getScriptTimeZone();
  var since = Date.now() - ALERT_DAYS * 864e5;
  var trips = {};
  try { getTrips_().forEach(function (t) { trips[t.key] = t.name; }); } catch (err) { trips = {}; }
  var rows = [];
  [['Runs', 'apply', 'Run'], ['Questions', 'question', 'Ask']].forEach(function (src) {
    membersRows_(src[0]).forEach(function (r) {
      var t = new Date(r.Time).getTime(), cost = spendNum_(r['Cost (US$)']);
      if (!isFinite(t) || t < since || cost == null) return;
      var id = String(r[src[2]] || '').trim() || String(r.Session || '').trim() || String(r.Time);
      rows.push({ key: src[1] + ':' + id, kind: src[1], id: id, time: String(r.Time), day: Utilities.formatDate(new Date(t), tz, 'yyyy-MM-dd'),
        trip: String(r.Trip || ''), cost: cost, model: String(r.Model || ''), steps: spendNum_(r.Steps), rows: spendRow_(r, src[1]).rows,
        who: normEmail_(r.Email) || String(r.Name || '').slice(0, 40),
        session: /^https:\/\/claude\.ai\//.test(String(r.Session || '')) ? String(r.Session) : '' });
    });
  });

  var state = alertState_();
  var bigRuns = rows.filter(function (r) { return r.cost > lim.run && !state.runs[r.key]; })
    .sort(function (a, b) { return b.cost - a.cost; });
  var totals = {};
  rows.forEach(function (r) {
    var d = totals[r.day] || (totals[r.day] = { day: r.day, cost: 0, apply: 0, question: 0 });
    d.cost += r.cost; d[r.kind]++;
  });
  var bigDays = Object.keys(totals).sort().map(function (k) { return totals[k]; })
    .filter(function (d) { return d.cost > lim.day && state.days[d.day] == null; });
  var out = { runs: bigRuns.length, days: bigDays.length, sent: false };
  if (!bigRuns.length && !bigDays.length) return out;

  var to = alertTo_();
  if (!to.length) { console.error('Spend alert: no ADMIN_EMAIL or ADMIN_EMAILS set'); return out; }
  var lines = [];
  if (bigDays.length) {
    lines.push('Days over ' + alertMoney_(lim.day) + ':');
    lines.push(bigDays.map(function (d) {
      return '- ' + d.day + ': ' + alertMoney_(d.cost) + ' (' + d.apply + ' Apply now, ' + d.question + ' question start' + (d.question === 1 ? '' : 's') + ')';
    }).join('\n'));
  }
  if (bigRuns.length) {
    lines.push('Runs over ' + alertMoney_(lim.run) + ':');
    lines.push(bigRuns.slice(0, 20).map(function (r) {
      var bits = [r.kind === 'apply' ? 'Apply now' : 'Question', r.id, trips[r.trip] || r.trip, r.time, alertMoney_(r.cost)];
      var more = [r.model, r.steps != null ? r.steps + ' steps' : '', r.kind === 'apply' ? r.rows + ' request' + (r.rows === 1 ? '' : 's') : '', r.who]
        .filter(String).join(', ');
      return '- ' + bits.filter(String).join(' · ') + (more ? ' (' + more + ')' : '') + (r.session ? '\n  ' + r.session : '');
    }).join('\n') + (bigRuns.length > 20 ? '\n- and ' + (bigRuns.length - 20) + ' more' : ''));
  }
  lines.push('Costs are the list-price equivalent the usage collector records. Change the limits with script properties ALERT_RUN_USD and ALERT_DAY_USD.');
  var subject = 'Claude spend alert' + (isTest_() ? ' (beta)' : '') + ': ' +
    [bigDays.length ? bigDays.length + ' day' + (bigDays.length === 1 ? '' : 's') + ' over ' + alertMoney_(lim.day) : '',
      bigRuns.length ? bigRuns.length + ' run' + (bigRuns.length === 1 ? '' : 's') + ' over ' + alertMoney_(lim.run) : ''].filter(String).join(', ');
  var admin = appUrl_().replace(/[?#].*$/, '').replace(/\/?$/, '/') + 'admin/';
  var sentAny = false;
  to.forEach(function (addr) {
    try {
      sendEmail_({ to: addr, subject: subject, text: lines.join('\n\n'), kind: 'spend-alert', button: { label: 'Open the spend page', url: admin } });
      sentAny = true;
    } catch (err) { console.error('Spend alert to ' + addr + ' failed: ' + err.message); }
  });
  if (!sentAny) return out;

  // remember what was sent, and forget anything older than the window
  var keep = Utilities.formatDate(new Date(since - 2 * 864e5), tz, 'yyyy-MM-dd');
  bigRuns.forEach(function (r) { state.runs[r.key] = r.day; });
  bigDays.forEach(function (d) { state.days[d.day] = Math.round(d.cost * 100) / 100; });
  Object.keys(state.runs).forEach(function (k) { if (String(state.runs[k]) < keep) delete state.runs[k]; });
  Object.keys(state.days).forEach(function (k) { if (k < keep) delete state.days[k]; });
  PropertiesService.getScriptProperties().setProperty('SPEND_ALERTS', JSON.stringify(state));
  out.sent = true;
  return out;
}
