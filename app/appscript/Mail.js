/**
 * Email sender (upgrade task 35). Every email the app sends goes through sendEmail_: sign-in codes, invites,
 * help requests and, later, votes, reminders and gift notes. Nothing else in the backend sends mail.
 *
 * Which service sends it is set in Script properties (Project Settings > Script properties):
 *   EMAIL_PROVIDER   resend   Resend's API (https://resend.com), from a justfollow.app address. Needs:
 *                              RESEND_API_KEY  the API key ("re_...")
 *                              EMAIL_FROM      e.g.  Just Follow <hello@justfollow.app>  (the domain must be verified in Resend)
 *                    mailapp  Apps Script's MailApp, from the Google account that owns the script (about 100 a day on a
 *                             personal Gmail). EMAIL_FROM's name part is used as the sender name.
 *                    outbox   Nothing is sent: the email is only written to the Email log tab. The test backend uses this
 *                             when EMAIL_PROVIDER is not set, so the beta can be tried before a domain is set up.
 *   EMAIL_REPLY_TO   optional Reply-To. Left unset: Cloudflare Email Routing forwards hello@ to the admin Gmail,
 *                    so people only ever see hello@justfollow.app.
 *   EMAIL_DAILY_CAP  optional: emails allowed per day (default 100 for resend, 90 for mailapp). Past it, sendEmail_
 *                    throws 'mailcap' and the page says to try again tomorrow, so a loop can never burn the quota.
 *                    The last EMAIL_CODE_RESERVE of them (at most a third of the cap) are kept for sign-in codes
 *                    (code review, JY 7 Dec 2026): help requests, booking replies and invites stop before that, so
 *                    a flood of them can never stop people signing in.
 * Left unset on the live backend, the provider is mailapp (today's behaviour).
 *
 * Every send (or refusal) is one row on the Members sheet's "Email log" tab with the day's running count, so the
 * daily total is always visible. The log never holds the email's body, except on the test outbox, where the body
 * is the only way to read a test code.
 */
var EMAIL_LOG_TAB = 'Email log';
var EMAIL_CODE_RESERVE = 30;  // the day's last emails, kept for sign-in codes (kind 'code'); at most a third of the cap

/** How many emails a day this kind may use: the whole cap for sign-in codes, the cap less the reserve for the rest. */
function emailLimit_(cap, kind) {
  return kind === 'code' ? cap : cap - Math.min(EMAIL_CODE_RESERVE, Math.floor(cap / 3));
}

function emailConfig_() {
  var p = PropertiesService.getScriptProperties().getProperties();
  var provider = String(p.EMAIL_PROVIDER || '').trim().toLowerCase();
  if (['resend', 'mailapp', 'outbox'].indexOf(provider) < 0) provider = isTest_() ? 'outbox' : 'mailapp';
  var cap = Number(p.EMAIL_DAILY_CAP) || (provider === 'resend' ? 100 : provider === 'mailapp' ? 90 : 500);
  return { provider: provider, key: p.RESEND_API_KEY || '', from: p.EMAIL_FROM || 'Just Follow <hello@justfollow.app>',
    replyTo: normEmail_(p.EMAIL_REPLY_TO), cap: cap };
}

/** Today's count of emails sent, kept in a script property {day, n} (survives cache evictions). */
function emailCount_(add) {
  var props = PropertiesService.getScriptProperties();
  var day = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd');
  var c = null;
  try { c = JSON.parse(props.getProperty('EMAIL_COUNT') || 'null'); } catch (err) { c = null; }
  if (!c || c.day !== day) c = { day: day, n: 0 };
  if (add) { c.n += add; props.setProperty('EMAIL_COUNT', JSON.stringify(c)); }
  return c.n;
}

function emailLog_(row) {
  try {
    membersAppend_(EMAIL_LOG_TAB, row);
  } catch (err) { console.error('Email log unavailable: ' + err.message); }
}

/** Plain text to safe HTML paragraphs. */
function mailHtml_(text, button) {
  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  var paras = String(text).split(/\n{2,}/).map(function (p) {
    return '<p style="margin:0 0 14px">' + esc(p).replace(/\n/g, '<br>') + '</p>';
  }).join('');
  var btn = button && /^https:\/\//.test(button.url) ? '<p style="margin:20px 0"><a href="' + esc(button.url) +
    '" style="background:#F6B92B;color:#1B2340;text-decoration:none;font-weight:700;padding:12px 22px;border-radius:14px;display:inline-block">' +
    esc(button.label) + '</a></p>' : '';
  return '<div style="font:16px/1.5 -apple-system,Segoe UI,Roboto,Arial,sans-serif;color:#1B2340;max-width:520px;margin:0 auto;padding:24px">' +
    '<p style="margin:0 0 18px;font-weight:800;font-size:18px">Just Follow</p>' + paras + btn +
    '<p style="margin:24px 0 0;color:#6E5D4F;font-size:13px">We plan. You just follow.</p></div>';
}

/**
 * Sends one email. msg: {to, subject, text, button: {label, url}, kind, trip, replyTo}. Returns {id, provider}.
 * msg.replyTo (optional) wins over EMAIL_REPLY_TO: a help request sets it to the person who asked, so Reply answers them.
 * Throws 'mailcap' past the daily cap, 'bademail' for a bad address, or the provider's error (logged).
 */
function sendEmail_(msg) {
  var to = normEmail_(msg.to);
  if (!to) throw new Error('bademail');
  var cfg = emailConfig_();
  var replyTo = normEmail_(msg.replyTo) || cfg.replyTo;
  var subject = String(msg.subject || '').slice(0, 200), text = String(msg.text || '');
  if (msg.button && msg.button.url) text += '\n\n' + msg.button.label + ': ' + msg.button.url;
  var html = mailHtml_(msg.text || '', msg.button);
  var base = { 'Time': nowText_(), 'To': to, 'Kind': String(msg.kind || ''), 'Trip': String(msg.trip || ''), 'Provider': cfg.provider };
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  var n;
  try {
    n = emailCount_(0);
    var limit = emailLimit_(cfg.cap, String(msg.kind || ''));
    if (n >= limit) {
      emailLog_(Object.assign(base, { 'Status': 'Refused: ' + (limit < cfg.cap ? 'the rest of today is kept for sign-in codes (' + limit + ' of ' + cfg.cap + ')' : 'daily cap ' + cfg.cap), 'Count today': n }));
      throw new Error('mailcap');
    }
    n = emailCount_(1);
  } finally { lock.releaseLock(); }
  var id = '';
  try {
    if (cfg.provider === 'resend') {
      if (!cfg.key) throw new Error('RESEND_API_KEY is not set');
      var body = { from: cfg.from, to: [to], subject: subject, text: text, html: html };
      if (replyTo) body.reply_to = replyTo;
      var res = UrlFetchApp.fetch('https://api.resend.com/emails', {
        method: 'post', contentType: 'application/json', payload: JSON.stringify(body),
        headers: { Authorization: 'Bearer ' + cfg.key }, muteHttpExceptions: true
      });
      var code = res.getResponseCode(), out = {};
      try { out = JSON.parse(res.getContentText() || '{}'); } catch (err) { out = {}; }
      if (code < 200 || code >= 300) throw new Error('Resend ' + code + ': ' + String(out.message || res.getContentText()).slice(0, 200));
      id = out.id || '';
    } else if (cfg.provider === 'mailapp') {
      var name = (/^(.+?)\s*</.exec(cfg.from) || [])[1] || 'Just Follow';
      var opts = { name: name, htmlBody: html };
      if (replyTo) opts.replyTo = replyTo;
      MailApp.sendEmail(to, subject, text, opts);
    }
    emailLog_(Object.assign(base, { 'Status': cfg.provider === 'outbox' ? 'Not sent (test outbox)' : 'Sent', 'Id': id,
      'Count today': n, 'Body': cfg.provider === 'outbox' ? (subject + '\n' + text).slice(0, 2000) : '' }));
  } catch (err) {
    if (err.message === 'mailcap') throw err;
    emailLog_(Object.assign(base, { 'Status': 'Failed: ' + String(err.message).slice(0, 200), 'Count today': n }));
    throw err;
  }
  return { id: id, provider: cfg.provider };
}

/** Run from the editor: sends one test email to the address in script property EMAIL_TEST_TO (or logs it on the outbox). */
function testEmail() {
  var to = PropertiesService.getScriptProperties().getProperty('EMAIL_TEST_TO');
  if (!to) throw new Error('Set script property EMAIL_TEST_TO to your own address first');
  var r = sendEmail_({ to: to, subject: 'Just Follow test email', kind: 'test',
    text: 'This is a test from Just Follow.\n\nIf it landed in your inbox (not spam), the email sender works.' });
  Logger.log('Sent with %s (id %s). Emails today: %s', r.provider, r.id || '-', emailCount_(0));
}
