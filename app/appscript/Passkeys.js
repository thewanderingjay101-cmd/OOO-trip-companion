/**
 * Sign in with Face ID, fingerprint or the phone's screen lock: passkeys (JY 9 Dec 2026).
 *
 * The email code stays for first sign-up, a phone with no passkey, and as the fallback. A passkey only replaces typing
 * the code: signing in with one starts exactly the same 60-day session as a code (newSession_), so nothing else changes.
 *
 * How it works (WebAuthn):
 * - The page asks passkeyOptions for a one-time challenge (5 minutes, kept in the cache, used once).
 * - Turning it on (passkeyAdd, signed in): the phone makes a key pair and keeps the private key. We keep the public
 *   key on the Members sheet's Passkeys tab. Nothing about the person's face or fingerprint ever reaches us.
 * - Signing in (passkeySignIn): the phone signs the challenge. We check the challenge, the website it was made on, that
 *   the phone checked the person (Face ID etc.), the counter, and the signature.
 * - Apps Script can't check ECDSA or Ed25519 signatures, so the signature itself is checked by the site's Cloudflare
 *   Worker (/passkey/check on the same address the page was on, worker/index.mjs). That check is pure maths: it is
 *   given a public key from our own sheet, the signed bytes and the signature, and says yes or no. Every decision
 *   (which account, whether the challenge is ours, the origin) is made here.
 * - Rows are only added or marked Removed, never deleted, like every Members tab.
 */
var PK_CHALLENGE_SECONDS = 300;      // a challenge works for 5 minutes, once
var PK_MAX_PER_EMAIL = 10;           // passkeys one email can have
var PK_ADDS_PER_HOUR = 10;           // passkeys one email can add in an hour
var PK_SIGNINS_PER_HOUR = 30;        // passkey sign-ins one email can make in an hour
var PK_ALL_PER_HOUR = 600;           // passkey challenges everyone together can ask for in an hour
var PK_ALGS = [-7, -8, -257];        // ES256 (most phones), EdDSA, RS256 (Windows Hello)
var PK_LIVE_ORIGINS = ['https://justfollow.app', 'https://justfollow.jaywhyleeong.workers.dev'];
var PK_PREVIEW_ORIGIN = /^https:\/\/pr-\d{1,5}-justfollow\.jaywhyleeong\.workers\.dev$/;  // PR previews, test backend only

/* ---------- small byte helpers (no Apps Script services, so they behave the same in tests) ---------- */
var PK_B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
function pkBytes_(s) {
  s = String(s == null ? '' : s).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
  if (!/^[A-Za-z0-9_-]*$/.test(s)) throw new Error('pkbad');
  var out = [], bits = 0, val = 0;
  for (var i = 0; i < s.length; i++) {
    val = (val << 6) | PK_B64.indexOf(s.charAt(i)); bits += 6;
    if (bits >= 8) { bits -= 8; out.push((val >> bits) & 255); }
  }
  return out;
}
function pkB64url_(bytes) {
  var out = '', i;
  for (i = 0; i + 2 < bytes.length; i += 3) {
    var n = ((bytes[i] & 255) << 16) | ((bytes[i + 1] & 255) << 8) | (bytes[i + 2] & 255);
    out += PK_B64.charAt(n >> 18 & 63) + PK_B64.charAt(n >> 12 & 63) + PK_B64.charAt(n >> 6 & 63) + PK_B64.charAt(n & 63);
  }
  var rest = bytes.length - i;
  if (rest) {
    var m = ((bytes[i] & 255) << 16) | (rest > 1 ? (bytes[i + 1] & 255) << 8 : 0);
    out += PK_B64.charAt(m >> 18 & 63) + PK_B64.charAt(m >> 12 & 63) + (rest > 1 ? PK_B64.charAt(m >> 6 & 63) : '');
  }
  return out;
}
function pkText_(bytes) {
  var s = ''; for (var i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  try { return decodeURIComponent(escape(s)); } catch (err) { return s; }
}
function pkSha_(text) { return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, text).map(function (b) { return b & 255; }); }
function pkRandom_() { return pkSha_(Utilities.getUuid() + Utilities.getUuid() + Date.now()); }

/** The same random-looking id for an email every time, so turning it on again on one phone replaces that phone's passkey. */
function pkUserId_(email) {
  return pkB64url_(Utilities.computeHmacSha256Signature('pk-user|' + normEmail_(email), keySecret_()).slice(0, 16).map(function (b) { return b & 255; }));
}

/** Websites a passkey may be made or used on: the live address (and its workers.dev twin); the test backend also takes PR previews. */
function pkOriginOk_(origin) {
  origin = String(origin || '');
  var extra = String(PropertiesService.getScriptProperties().getProperty('PASSKEY_ORIGINS') || '').split(',')
    .map(function (s) { return s.trim(); }).filter(function (s) { return /^https:\/\/[a-z0-9.-]+$/.test(s); });
  return PK_LIVE_ORIGINS.indexOf(origin) > -1 || extra.indexOf(origin) > -1 || (isTest_() && PK_PREVIEW_ORIGIN.test(origin));
}

/** Reads authenticator data: the website's hash, the flags and the counter. Throws pkbad if it's for another website or the person wasn't checked. */
function pkAuthData_(bytes, host) {
  if (bytes.length < 37) throw new Error('pkbad');
  var want = pkSha_(host);
  for (var i = 0; i < 32; i++) if (bytes[i] !== want[i]) throw new Error('pkbad');
  var flags = bytes[32];
  // UP (someone was there) and UV (the phone checked them: Face ID, fingerprint or the screen lock)
  if (!(flags & 1) || !(flags & 4)) throw new Error('pkbad');
  return { count: ((bytes[33] << 24) >>> 0) + (bytes[34] << 16) + (bytes[35] << 8) + bytes[36] };
}

/** Takes the challenge the phone signed (once) and checks it was ours, of the right kind, and made on our website. */
function pkTake_(clientDataJSON, kind) {
  var cd;
  try { cd = JSON.parse(pkText_(pkBytes_(clientDataJSON))); } catch (err) { throw new Error('pkbad'); }
  if (!cd || cd.type !== (kind === 'add' ? 'webauthn.create' : 'webauthn.get') || !pkOriginOk_(cd.origin)) throw new Error('pkbad');
  var ck = 'pk-ch-' + String(cd.challenge || '').slice(0, 64), cache = CacheService.getScriptCache(), ch = null;
  try { ch = JSON.parse(cache.get(ck) || 'null'); } catch (err) { ch = null; }
  cache.remove(ck);
  if (!ch || ch.kind !== kind || !(ch.exp > Date.now())) throw new Error('pkexpired');
  return { origin: cd.origin, host: cd.origin.replace(/^https:\/\//, ''), email: ch.email || '' };
}

function pkRows_(email) {
  if (!membersId_(false)) return [];
  email = normEmail_(email);
  return membersRows_('Passkeys').filter(function (r) { return normEmail_(r.Email) === email && String(r.Status) !== 'Removed'; });
}
function pkList_(email) {
  return pkRows_(email).map(function (r) { return { id: String(r.Credential), label: String(r.Label || 'Passkey'), added: String(r.Added || ''), used: String(r['Last used'] || '') }; });
}
function pkCred_(c) {
  if (typeof c === 'string') { try { c = JSON.parse(c); } catch (err) { c = null; } }
  if (!c || typeof c !== 'object') throw new Error('pkbad');
  var id = String(c.id || '');
  if (!/^[A-Za-z0-9_-]{16,400}$/.test(id)) throw new Error('pkbad');
  return c;
}

/**
 * API: a one-time challenge. kind 'signin' (anyone) or 'add' (signed in; token is the session).
 * Returns {challenge} for signin, and for add also {user: {id, name, display}, exclude: [ids], algs}.
 */
function passkeyOptions(kind, token) {
  rateLimit_('pk-rate-all', PK_ALL_PER_HOUR, 3600, 'busy');
  var out = { challenge: pkB64url_(pkRandom_()) }, email = '';
  if (kind === 'add') {
    var s = checkSession_(token);
    if (!s) throw new Error('signin');
    email = s.email;
    out.user = { id: pkUserId_(email), name: email, display: email + (isTest_() ? ' (beta)' : '') };
    out.exclude = pkRows_(email).map(function (r) { return String(r.Credential); });
    out.algs = PK_ALGS;
  } else if (kind !== 'signin') throw new Error('pkbad');
  CacheService.getScriptCache().put('pk-ch-' + out.challenge, JSON.stringify({ kind: kind === 'add' ? 'add' : 'signin', email: email, exp: Date.now() + PK_CHALLENGE_SECONDS * 1000 }), PK_CHALLENGE_SECONDS);
  return JSON.stringify(out);
}

/** API: saves a new passkey for the signed-in person. cred: {id, clientDataJSON, authenticatorData, publicKey, alg, label}. Returns {list}. */
function passkeyAdd(token, cred) {
  var s = checkSession_(token);
  if (!s) throw new Error('signin');
  var c = pkCred_(cred), ch = pkTake_(c.clientDataJSON, 'add');
  if (ch.email !== s.email) throw new Error('pkbad');
  var ad = pkAuthData_(pkBytes_(c.authenticatorData), ch.host);
  var alg = Number(c.alg), pub = String(c.publicKey || '');
  if (PK_ALGS.indexOf(alg) < 0 || !/^[A-Za-z0-9_-]{40,1200}$/.test(pub)) throw new Error('pkbad');
  rateLimit_('pk-add-' + emailHash_(s.email), PK_ADDS_PER_HOUR, 3600, 'toomany');
  var label = String(c.label || 'Passkey').replace(/[<>=+@]/g, '').replace(/\s+/g, ' ').trim().slice(0, 40) || 'Passkey';
  withScriptLock_(function () {
    var mine = pkRows_(s.email);
    if (mine.some(function (r) { return String(r.Credential) === c.id; })) return;
    if (mine.length >= PK_MAX_PER_EMAIL) throw new Error('pkmany');
    // someone else's passkey with this id (can't really happen): never take it over
    if (membersRows_('Passkeys').some(function (r) { return String(r.Credential) === c.id && String(r.Status) !== 'Removed'; })) throw new Error('pkbad');
    membersAppend_('Passkeys', { 'Email': s.email, 'Credential': c.id, 'Public key': pub, 'Alg': alg, 'Count': ad.count, 'User': pkUserId_(s.email),
      'Label': label + (ch.host === 'justfollow.app' ? '' : ' (' + ch.host.split('.')[0] + ')'), 'Added': nowText_(), 'Last used': '', 'Status': 'Active', 'Removed': '' });
  });
  return JSON.stringify({ list: pkList_(s.email) });
}

/** Asks the site's Worker whether the signature is right (see the top of this file). Script property PASSKEY_CHECK_URL overrides where. */
function pkCheck_(origin, row, c) {
  var url = String(PropertiesService.getScriptProperties().getProperty('PASSKEY_CHECK_URL') || '').trim() || origin + '/passkey/check';
  var res;
  try {
    res = UrlFetchApp.fetch(url, { method: 'post', contentType: 'application/json', muteHttpExceptions: true, followRedirects: false,
      payload: JSON.stringify({ alg: Number(row.Alg), publicKey: String(row['Public key']), authenticatorData: String(c.authenticatorData),
        clientDataJSON: String(c.clientDataJSON), signature: String(c.signature || '') }) });
  } catch (err) { throw new Error('pkcheck'); }
  if (res.getResponseCode() !== 200) throw new Error('pkcheck');
  var j = null; try { j = JSON.parse(res.getContentText()); } catch (err) { throw new Error('pkcheck'); }
  return !!(j && j.ok === true);
}

/** API: signs in with a passkey. cred: {id, clientDataJSON, authenticatorData, signature, userHandle}. Same answer as verifyCode. */
function passkeySignIn(cred, device) {
  var c = pkCred_(cred), ch = pkTake_(c.clientDataJSON, 'signin');
  var row = membersId_(false) ? membersRows_('Passkeys').filter(function (r) { return String(r.Credential) === c.id && String(r.Status) !== 'Removed'; })[0] : null;
  if (!row) throw new Error('pkunknown');
  var email = normEmail_(row.Email);
  rateLimit_('pk-rate-' + emailHash_(email), PK_SIGNINS_PER_HOUR, 3600, 'toomany');
  if (c.userHandle && String(c.userHandle).replace(/=+$/, '') !== String(row.User)) throw new Error('pkbad');
  var ad = pkAuthData_(pkBytes_(c.authenticatorData), ch.host);
  // a counter that goes backwards means a copied key; phones that sync passkeys always send 0, which is fine
  var had = Number(row.Count) || 0;
  if (had > 0 && ad.count <= had) throw new Error('pkbad');
  if (!pkCheck_(ch.origin, row, c)) { Utilities.sleep(500); throw new Error('pkbad'); }
  // someone removed from every trip, who can't start trips either, is told the same as with a code
  if (!memberRowsFor_(email).length && !canCreateTrips_(email)) return JSON.stringify({ sent: false, reason: 'notrips', email: email });
  withScriptLock_(function () { membersUpdate_('Passkeys', row._row, { 'Last used': nowText_(), 'Count': ad.count }); });
  return signedIn_(email, device);
}

/** API: the signed-in person's passkeys. */
function passkeyList(token) {
  var s = checkSession_(token);
  if (!s) throw new Error('signin');
  return JSON.stringify({ list: pkList_(s.email) });
}

/** API: removes one of the signed-in person's passkeys at once. Returns {list}. */
function passkeyRemove(token, id) {
  var s = checkSession_(token);
  if (!s) throw new Error('signin');
  withScriptLock_(function () {
    pkRows_(s.email).forEach(function (r) {
      if (String(r.Credential) === String(id)) membersUpdate_('Passkeys', r._row, { 'Status': 'Removed', 'Removed': nowText_() });
    });
  });
  return JSON.stringify({ list: pkList_(s.email) });
}
