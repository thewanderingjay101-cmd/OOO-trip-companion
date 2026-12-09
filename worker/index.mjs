// Cloudflare Worker "justfollow" (task 41, 26 Nov 2026).
//
// fetch: the site is static files (wrangler.jsonc "assets"); Cloudflare serves them before this code runs, so a request
//        only reaches here when no file matches, and it is handed back to the assets (the same 404 as before).
// email: Cloudflare Email Routing sends every justfollow.app address without its own rule (catch-all) here. hello@
//        keeps its own rule (to the admin Gmail). A trip's booking address ("<trip>-<4 letters>@", "test-..." for the
//        test backend) is posted to that backend's receiveBooking with the shared secret BOOKING_SECRET (a Worker
//        secret, the same value as the script property). Nothing is kept here. Addresses no trip uses are rejected,
//        so the sender's mail server tells them, and nothing is saved or sent.
//
// fetch /passkey/check (passkey sign-in, JY 9 Dec 2026): checks one passkey signature for the backend, because Apps Script
//        can't check ECDSA or Ed25519 signatures. It is a pure check: it is given a public key, the signed data and the
//        signature, and answers {ok: true|false}. It keeps nothing, needs no secret, and decides nothing: the backend
//        checks the challenge, the origin, the account and the counter itself, then asks only "is this signature right?".
//
// Settings (Workers > justfollow > Settings > Variables and Secrets): BOOKING_SECRET (secret). LIVE_API and TEST_API
// (the two /exec links, already public in the pages) are in wrangler.jsonc.

const MAX_RAW = 20 * 1024 * 1024;        // Email Routing's own limit is 25 MB
const MAX_FILE = 5 * 1024 * 1024;        // the backend's limit per file
const MAX_FILES = 4;
const MAX_TEXT = 20000;
const KEEP_TYPES = { 'application/pdf': 1, 'image/jpeg': 1, 'image/png': 1, 'image/webp': 1, 'image/heic': 1 };

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/passkey/check') return passkeyRoute(request);
    return env.ASSETS ? env.ASSETS.fetch(request) : new Response('Not found', { status: 404 });
  },

  async email(message, env) {
    const to = String(message.to || '').toLowerCase();
    const local = to.replace(/@.*$/, '');
    if (!/^[a-z0-9-]{3,40}$/.test(local)) { message.setReject('No trip uses this address.'); return; }
    if (message.rawSize > MAX_RAW) { message.setReject('That email is too big. Send the booking as a screenshot in the app instead.'); return; }
    const raw = new Uint8Array(await new Response(message.raw).arrayBuffer());
    const mail = parseEmail(raw);
    if (!authOk(mail.headers)) { message.setReject('This email failed the sender checks (SPF and DKIM), so it was not saved.'); return; }
    const api = local.startsWith('test-') ? env.TEST_API : env.LIVE_API;
    if (!api || !env.BOOKING_SECRET) { message.setReject('Booking emails are not switched on yet.'); return; }
    const body = JSON.stringify({ fn: 'receiveBooking', args: [env.BOOKING_SECRET, to, message.from || mail.from, mail.subject, mail.text, mail.files] });
    let out = null;
    try {
      const res = await fetch(api, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body, redirect: 'follow' });
      out = await res.json();
    } catch (err) {
      message.setReject('We could not save this booking just now. Please try again later.');
      return;
    }
    if (out && out.ok) return;
    const code = out && out.error;
    if (code === 'nothing') message.setReject('No trip uses this address. Check the address on the Bookings tab in Just Follow.');
    else if (code === 'toomany') message.setReject('This trip has had a lot of booking emails today. Try again tomorrow.');
    else if (code === 'badfile') message.setReject('We could not read anything in this email.');
    else message.setReject('We could not save this booking just now. Please try again later.');
  }
};

// Rejects when Cloudflare's own check (the first Authentication-Results header) shows neither SPF nor DKIM passing.
export function authOk(headers) {
  // Only Cloudflare's own result counts (code review, JY 7 Dec 2026). Email Routing prepends an Authentication-Results
  // header from mx.cloudflare.net before the Worker runs, so it is the first one; any other Authentication-Results,
  // ARC or Received-SPF header may have been written by the sender, so a forged "dkim=pass" no longer gets through.
  const ar = (headers['authentication-results'] || []).map((h) => String(h).toLowerCase());
  const cf = (h) => /^\s*mx\.cloudflare\.net\s*;/.test(h);
  if (ar.length && cf(ar[0])) return /\b(dkim|spf)=pass\b/.test(ar[0]);
  // a Cloudflare result anywhere but first was written by the sender: refuse
  if (ar.some(cf)) return false;
  // no Cloudflare result at all: Email Routing itself refuses mail that passes neither SPF nor DKIM (since July 2025)
  return true;
}

// ---------- a small MIME reader: headers, multipart, base64 and quoted-printable, charsets ----------

function bytesToLatin1(b) {
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
  return s;
}
function latin1ToBytes(s) {
  const b = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i) & 0xff;
  return b;
}
function decodeCharset(bytes, charset) {
  try { return new TextDecoder(String(charset || 'utf-8').toLowerCase().replace(/^"|"$/g, '')).decode(bytes); }
  catch (err) { return new TextDecoder('utf-8').decode(bytes); }
}
function b64ToBytes(s) {
  const clean = String(s).replace(/[^A-Za-z0-9+/]/g, '');
  try { return latin1ToBytes(atob(clean + '==='.slice((clean.length + 3) % 4))); } catch (err) { return new Uint8Array(0); }
}
function bytesToB64(b) { return btoa(bytesToLatin1(b)); }
function qpToBytes(s) {
  const t = String(s).replace(/=\r?\n/g, '');
  const out = [];
  for (let i = 0; i < t.length; i++) {
    if (t[i] === '=' && /^[0-9A-Fa-f]{2}$/.test(t.substr(i + 1, 2))) { out.push(parseInt(t.substr(i + 1, 2), 16)); i += 2; }
    else out.push(t.charCodeAt(i) & 0xff);
  }
  return new Uint8Array(out);
}
// =?UTF-8?B?...?= and =?UTF-8?Q?...?= in headers
export function decodeWords(s) {
  return String(s || '').replace(/\?=\s+=\?/g, '?==?').replace(/=\?([^?]+)\?([BbQq])\?([^?]*)\?=/g, (m, cs, enc, txt) => {
    const bytes = /b/i.test(enc) ? b64ToBytes(txt) : qpToBytes(txt.replace(/_/g, ' '));
    return decodeCharset(bytes, cs);
  });
}
function splitHead(latin) {
  const m = /\r?\n\r?\n/.exec(latin);
  const head = m ? latin.slice(0, m.index) : latin, body = m ? latin.slice(m.index + m[0].length) : '';
  const headers = {};
  head.replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/).forEach((line) => {
    const i = line.indexOf(':');
    if (i > 0) (headers[line.slice(0, i).trim().toLowerCase()] = headers[line.slice(0, i).trim().toLowerCase()] || []).push(line.slice(i + 1).trim());
  });
  return { headers, body };
}
function param(value, name) {
  const m = new RegExp('(?:^|;)\\s*' + name + '\\*?\\s*=\\s*("([^"]*)"|[^;]+)', 'i').exec(String(value || ''));
  if (!m) return '';
  let v = (m[2] != null ? m[2] : m[1]).trim();
  const ext = /^([^']*)'[^']*'(.*)$/.exec(v);  // RFC 2231: utf-8''name%20here.pdf
  if (ext) { try { v = decodeURIComponent(ext[2]); } catch (err) { v = ext[2]; } }
  return decodeWords(v);
}
function htmlToText(h) {
  return String(h)
    .replace(/<(script|style|head)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|tr|li|h[1-6]|table)>/gi, '\n').replace(/<td[^>]*>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (m, n) => String.fromCharCode(+n))
    .replace(/[ \t ]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

function walk(latin, out, depth) {
  const { headers, body } = splitHead(latin);
  const ctype = (headers['content-type'] || ['text/plain'])[0];
  const type = ctype.split(';')[0].trim().toLowerCase();
  const enc = ((headers['content-transfer-encoding'] || [''])[0]).trim().toLowerCase();
  const disp = (headers['content-disposition'] || [''])[0];
  if (/^multipart\//.test(type) && depth < 8) {
    const b = param(ctype, 'boundary');
    if (!b) return;
    const end = body.indexOf('--' + b + '--');
    const parts = (end > -1 ? body.slice(0, end) : body).split(new RegExp('\\r?\\n?--' + b.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?:--)?[ \\t]*\\r?\\n?'));
    parts.slice(1).forEach((p) => { if (p.trim()) walk(p, out, depth + 1); });
    return;
  }
  if (type === 'message/rfc822' && depth < 8) { walk(body, out, depth + 1); return; }
  const bytes = enc === 'base64' ? b64ToBytes(body) : enc === 'quoted-printable' ? qpToBytes(body) : latin1ToBytes(body);
  const name = param(disp, 'filename') || param(ctype, 'name');
  const attached = /^attachment/i.test(disp) || (!!name && !/^text\//.test(type));
  if (!attached && type === 'text/plain') out.plain.push(decodeCharset(bytes, param(ctype, 'charset')));
  else if (!attached && type === 'text/html') out.html.push(decodeCharset(bytes, param(ctype, 'charset')));
  else {
    let mime = type === 'image/jpg' || type === 'image/pjpeg' ? 'image/jpeg' : type;
    if (mime === 'application/octet-stream' && /\.pdf$/i.test(name)) mime = 'application/pdf';
    if (KEEP_TYPES[mime] && bytes.length && bytes.length <= MAX_FILE && out.files.length < MAX_FILES &&
        !(/^image\//.test(mime) && bytes.length < 8000 && !/^attachment/i.test(disp))) {  // skip small inline logos
      out.files.push({ name: String(name || 'attachment').slice(0, 120), mime, data: bytesToB64(bytes) });
    }
  }
}

// The email as {headers, from, subject, text, files: [{name, mime, data (base64)}]}
export function parseEmail(raw) {
  const latin = bytesToLatin1(raw);
  const top = splitHead(latin);
  const out = { plain: [], html: [], files: [] };
  walk(latin, out, 0);
  let text = out.plain.join('\n\n').trim();
  if (!text && out.html.length) text = htmlToText(out.html.join('\n'));
  return {
    headers: top.headers,
    from: decodeWords((top.headers.from || [''])[0]),
    subject: decodeWords((top.headers.subject || [''])[0]).replace(/\s+/g, ' ').trim(),
    text: text.replace(/\r\n?/g, '\n').slice(0, MAX_TEXT),
    files: out.files
  };
}

/* ---------- passkey signature check (JY 9 Dec 2026) ---------- */

// COSE algorithm numbers the app asks for: ES256 (most phones), EdDSA, RS256 (Windows Hello)
const PK_ALGS = {
  '-7': { imp: { name: 'ECDSA', namedCurve: 'P-256' }, ver: { name: 'ECDSA', hash: 'SHA-256' }, der: true },
  '-8': { imp: { name: 'Ed25519' }, ver: { name: 'Ed25519' } },
  '-257': { imp: { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, ver: { name: 'RSASSA-PKCS1-v1_5' } }
};

export function b64urlBytes(s) {
  s = String(s || '');
  if (!/^[A-Za-z0-9_-]*={0,2}$/.test(s)) throw new Error('bad base64');
  s = s.replace(/=+$/, '').replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(s + '='.repeat((4 - s.length % 4) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// passkeys sign ES256 in DER (SEQUENCE of two INTEGERs); WebCrypto wants the two 32-byte numbers side by side
export function derToRaw(der) {
  let i = 0;
  const len = () => { let n = der[i++]; if (n & 0x80) { const k = n & 0x7f; n = 0; for (let j = 0; j < k; j++) n = (n << 8) | der[i++]; } return n; };
  if (der[i++] !== 0x30) throw new Error('not DER');
  len();
  const out = new Uint8Array(64);
  for (let part = 0; part < 2; part++) {
    if (der[i++] !== 0x02) throw new Error('not DER');
    let n = len(), v = der.slice(i, i + n); i += n;
    while (v.length > 32 && v[0] === 0) v = v.slice(1);
    if (v.length > 32) throw new Error('not DER');
    out.set(v, part * 32 + (32 - v.length));
  }
  return out;
}

/** True if sig is a right signature by the public key (SPKI, base64url) over authenticatorData + SHA-256(clientDataJSON). */
export async function checkPasskey(b) {
  const alg = PK_ALGS[String(b && b.alg)];
  if (!alg) return false;
  try {
    const key = await crypto.subtle.importKey('spki', b64urlBytes(b.publicKey), alg.imp, false, ['verify']);
    const auth = b64urlBytes(b.authenticatorData), cd = b64urlBytes(b.clientDataJSON);
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', cd));
    const data = new Uint8Array(auth.length + hash.length); data.set(auth); data.set(hash, auth.length);
    let sig = b64urlBytes(b.signature);
    if (alg.der) sig = derToRaw(sig);
    return await crypto.subtle.verify(alg.ver, key, sig, data);
  } catch (err) { return false; }
}

async function passkeyRoute(request) {
  const json = (o, status) => new Response(JSON.stringify(o), { status: status || 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
  if (request.method !== 'POST') return json({ ok: false, error: 'post' }, 405);
  const text = await request.text();
  if (text.length > 20000) return json({ ok: false, error: 'big' }, 413);
  let b; try { b = JSON.parse(text); } catch (err) { return json({ ok: false, error: 'json' }, 400); }
  return json({ ok: await checkPasskey(b) });
}
