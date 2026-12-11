/**
 * Sign-in self-fixes (Ops portal phase 1, task 67, 11 Dec 2026): when signing in goes wrong, the app says what
 * happened and what to do, with no model call and no person. A typo in a common mail domain gets "Did you mean…",
 * an address close to an invite gets a masked hint, and the code limit and PIN pauses say when they end.
 *
 * The rules are a copy of shared/selffix.ts (fixDomainTypo, closestInvite), which the Ops portal uses: Apps Script
 * can't import TypeScript. tests/selffix_parity_test.mjs runs both on the same cases, so keep them in sync.
 *
 * Guardrails (concept page section 8): an invite is only ever shown masked ("mei.…@company.com"), never in full, and
 * never when two invites are equally close. Nothing here says whether an email is on a trip beyond what requestCode
 * already says ("No trips for this email yet"). The call is rate-limited per email and overall.
 */
var SF_COMMON = ['gmail.com', 'googlemail.com', 'yahoo.com', 'yahoo.com.sg', 'hotmail.com', 'outlook.com', 'live.com', 'icloud.com',
  'me.com', 'aol.com', 'protonmail.com', 'proton.me', 'singnet.com.sg'];
var SF_REAL = ['mail.com', 'email.com', 'ymail.com', 'gmx.com', 'live.co.uk', 'hotmail.co.uk', 'me.com', 'mac.com', 'qq.com'];
var SIGNIN_HELP_PER_HOUR = 20;      // per email
var SIGNIN_HELP_ALL_PER_HOUR = 600; // everyone together

function sfEditDistance_(a, b) {
  var m = a.length, n = b.length, d = [], i, j;
  for (i = 0; i <= m; i++) { d.push([]); for (j = 0; j <= n; j++) d[i].push(i === 0 ? j : j === 0 ? i : 0); }
  for (i = 1; i <= m; i++) for (j = 1; j <= n; j++) {
    var cost = a[i - 1] === b[j - 1] ? 0 : 1;
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
    if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
  }
  return d[m][n];
}
function sfSplit_(e) { var at = e.lastIndexOf('@'); return at < 0 ? [e, ''] : [e.slice(0, at), e.slice(at + 1)]; }

/** The typed address with a common domain typo fixed ("gmial.com" to "gmail.com"), or ''. */
function fixDomainTypo_(typed) {
  var p = sfSplit_(String(typed || '').trim().toLowerCase()), local = p[0], domain = p[1];
  if (!local || !domain || SF_COMMON.indexOf(domain) > -1 || SF_REAL.indexOf(domain) > -1) return '';
  var best = '', bestD = 3;
  SF_COMMON.forEach(function (c) { var dist = sfEditDistance_(domain, c); if (dist < bestD) { best = c; bestD = dist; } });
  return best && bestD <= (best.length > 9 ? 2 : 1) ? local + '@' + best : '';
}

/** The invited address most likely meant: same domain, a shortened form or one or two slips; '' on none or a tie. */
function closestInvite_(typed, invited) {
  var t = String(typed || '').trim().toLowerCase(), tp = sfSplit_(t), tl = tp[0], td = tp[1];
  if (!tl || !td) return '';
  var best = '', bestD = Infinity, tie = false;
  invited.forEach(function (raw) {
    var e = String(raw || '').trim().toLowerCase();
    if (!e || e === t) return;
    var p = sfSplit_(e), l = p[0], d = p[1];
    if (d !== td) return;
    var prefix = tl.length >= 3 && l.indexOf(tl) === 0;
    var dist = prefix ? 0.5 : sfEditDistance_(tl, l);
    if (dist > 2 || (!prefix && dist > Math.floor(l.length / 3))) return;
    if (dist < bestD) { best = e; bestD = dist; tie = false; } else if (dist === bestD) tie = true;
  });
  return tie ? '' : best;
}

/** "mei.…@company.com": the same mask as the Ops portal (portal/src/lib/format.ts maskEmail). */
function maskEmail_(e) {
  var at = e.lastIndexOf('@');
  if (at < 1) return e;
  var local = e.slice(0, at), keep = local.length <= 3 ? 1 : Math.min(5, Math.ceil(local.length / 2));
  return local.slice(0, keep) + '…@' + e.slice(at + 1);
}

/** When the code limit (CODES_PER_HOUR) for this email ends, or 0 if it hasn't been reached. */
function codeLimitUntil_(email) {
  var cache = CacheService.getScriptCache(), out = 0;
  [email, canonEmail_(email)].forEach(function (e) {
    var v = String(cache.get('code-rate-' + emailHash_(e)) || '').split('|');
    var n = Number(v[0]) || 0, until = Number(v[1]) || 0;
    if (n >= CODES_PER_HOUR && until > Date.now()) out = Math.max(out, until);
  });
  return out;
}

/** When typing a PIN for this trip ('' for the plain link) works again, or 0 if it does now. */
function pinLockUntil_(tripKey) {
  var key = 'pin-fails-' + String(tripKey || '').slice(0, 64), now = Date.now();
  var long = Number(PropertiesService.getScriptProperties().getProperty('LOCK_' + key) || 0);
  if (long > now) return { until: long, long: true };
  var v = String(CacheService.getScriptCache().get(key) || '').split('|');
  if ((Number(v[0]) || 0) >= MAX_FAILS && Number(v[1]) > now) return { until: Number(v[1]), long: false };
  return { until: 0, long: false };
}

/**
 * API (signed out): what the sign-in screen can say about a problem. email may be blank; tripKey '' is the plain link.
 * Returns {typo, near, bounced, limitUntil, lockUntil, lockLong}: typo is the typed address with its domain fixed
 * (their own words, so in full); near is an invite close to it, masked; bounced is true when a code email to it
 * failed in the last 30 minutes; the times are ms since 1970, 0 when there's nothing to wait for.
 */
function signinHelp(email, tripKey) {
  email = normEmail_(email);
  rateLimit_('signin-help-all', SIGNIN_HELP_ALL_PER_HOUR, 3600, 'busy');
  if (email) rateLimit_('signin-help-' + emailHash_(email), SIGNIN_HELP_PER_HOUR, 3600, 'toomany');
  var out = { typo: '', near: '', bounced: false, limitUntil: 0, lockUntil: 0, lockLong: false };
  if (email) {
    out.typo = fixDomainTypo_(email);
    if (!memberRowsFor_(email).length) {
      var seen = {}, invited = [];  // one entry per address: someone on two trips is one person, not a tie
      membersRows_('Members').forEach(function (m) { var e = normEmail_(m.Email); if (e && String(m.Status || 'Active') !== 'Removed' && !seen[e]) { seen[e] = 1; invited.push(e); } });
      var near = closestInvite_(email, invited);
      if (near) out.near = maskEmail_(near);
    }
    var since = Date.now() - 30 * 60e3;
    membersRows_('Email log').forEach(function (r) {
      if (normEmail_(r.To) === email && String(r.Kind) === 'code' && opsMs_(r.Time) >= since) out.bounced = /^(Failed|Bounced)/i.test(String(r.Status || ''));
    });
    out.limitUntil = codeLimitUntil_(email);
  }
  var l = pinLockUntil_(tripKey);  // '' is the plain app link's PIN box
  out.lockUntil = l.until; out.lockLong = l.long;
  return JSON.stringify(out);
}
