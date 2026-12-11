// Booking emails (task 41, 26 Nov 2026; TypeScript since task 60): Cloudflare Email Routing sends every
// justfollow.app address without its own rule (catch-all) here. hello@ keeps its own rule (to the admin Gmail). A
// trip's booking address ("<trip>-<4 letters>@", "test-..." for the test backend) is posted to that backend's
// receiveBooking with the shared secret BOOKING_SECRET (a Worker secret, the same value as the script property).
// Nothing is kept here. Addresses no trip uses are rejected, so the sender's mail server tells them, and nothing is
// saved or sent.

import type { Env } from './env.ts';

const MAX_RAW = 20 * 1024 * 1024;        // Email Routing's own limit is 25 MB
const MAX_FILE = 5 * 1024 * 1024;        // the backend's limit per file
const MAX_FILES = 4;
const MAX_TEXT = 20000;
const KEEP_TYPES: Record<string, 1> = { 'application/pdf': 1, 'image/jpeg': 1, 'image/png': 1, 'image/webp': 1, 'image/heic': 1 };

/** Header name (lower case) to every value it has, in order. */
export type Headers = Record<string, string[]>;
export interface MailFile { name: string; mime: string; data: string }
export interface ParsedEmail { headers: Headers; from: string; subject: string; text: string; files: MailFile[] }
/** The first value of a header, or '' if it has none. */
function first(headers: Headers, name: string): string { return (headers[name] || [])[0] || ''; }
interface Parts { plain: string[]; html: string[]; files: MailFile[] }

export async function bookingEmail(message: ForwardableEmailMessage, env: Env): Promise<void> {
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
  let out: { ok?: boolean; error?: string } | null = null;
  try {
    const res = await fetch(api, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body, redirect: 'follow' });
    out = await res.json();
  } catch {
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

// Rejects when Cloudflare's own check (the first Authentication-Results header) shows neither SPF nor DKIM passing.
export function authOk(headers: Headers): boolean {
  // Only Cloudflare's own result counts (code review, JY 7 Dec 2026). Email Routing prepends an Authentication-Results
  // header from mx.cloudflare.net before the Worker runs, so it is the first one; any other Authentication-Results,
  // ARC or Received-SPF header may have been written by the sender, so a forged "dkim=pass" no longer gets through.
  const ar = (headers['authentication-results'] || []).map((h) => String(h).toLowerCase());
  const cf = (h: string) => /^\s*mx\.cloudflare\.net\s*;/.test(h);
  const top = ar[0];
  if (top !== undefined && cf(top)) return /\b(dkim|spf)=pass\b/.test(top);
  // a Cloudflare result anywhere but first was written by the sender: refuse
  if (ar.some(cf)) return false;
  // no Cloudflare result at all: Email Routing itself refuses mail that passes neither SPF nor DKIM (since July 2025)
  return true;
}

// ---------- a small MIME reader: headers, multipart, base64 and quoted-printable, charsets ----------

function bytesToLatin1(b: Uint8Array): string {
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, Array.from(b.subarray(i, i + 0x8000)));
  return s;
}
function latin1ToBytes(s: string): Uint8Array {
  const b = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i) & 0xff;
  return b;
}
function decodeCharset(bytes: Uint8Array, charset: string): string {
  try { return new TextDecoder(String(charset || 'utf-8').toLowerCase().replace(/^"|"$/g, '')).decode(bytes); }
  catch (err) { return new TextDecoder('utf-8').decode(bytes); }
}
function b64ToBytes(s: string): Uint8Array {
  const clean = String(s).replace(/[^A-Za-z0-9+/]/g, '');
  try { return latin1ToBytes(atob(clean + '==='.slice((clean.length + 3) % 4))); } catch { return new Uint8Array(0); }
}
function bytesToB64(b: Uint8Array): string { return btoa(bytesToLatin1(b)); }
function qpToBytes(s: string): Uint8Array {
  const t = String(s).replace(/=\r?\n/g, '');
  const out: number[] = [];
  for (let i = 0; i < t.length; i++) {
    if (t[i] === '=' && /^[0-9A-Fa-f]{2}$/.test(t.substr(i + 1, 2))) { out.push(parseInt(t.substr(i + 1, 2), 16)); i += 2; }
    else out.push(t.charCodeAt(i) & 0xff);
  }
  return new Uint8Array(out);
}
// =?UTF-8?B?...?= and =?UTF-8?Q?...?= in headers
export function decodeWords(s: string): string {
  return String(s || '').replace(/\?=\s+=\?/g, '?==?').replace(/=\?([^?]+)\?([BbQq])\?([^?]*)\?=/g, (m: string, cs: string, enc: string, txt: string) => {
    const bytes = /b/i.test(enc) ? b64ToBytes(txt) : qpToBytes(txt.replace(/_/g, ' '));
    return decodeCharset(bytes, cs);
  });
}
function splitHead(latin: string): { headers: Headers; body: string } {
  const m = /\r?\n\r?\n/.exec(latin);
  const head = m ? latin.slice(0, m.index) : latin, body = m ? latin.slice(m.index + m[0].length) : '';
  const headers: Headers = {};
  head.replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/).forEach((line) => {
    const i = line.indexOf(':');
    if (i > 0) (headers[line.slice(0, i).trim().toLowerCase()] = headers[line.slice(0, i).trim().toLowerCase()] || []).push(line.slice(i + 1).trim());
  });
  return { headers, body };
}
function param(value: string, name: string): string {
  const m = new RegExp('(?:^|;)\\s*' + name + '\\*?\\s*=\\s*("([^"]*)"|[^;]+)', 'i').exec(String(value || ''));
  if (!m) return '';
  let v = (m[2] != null ? m[2] : m[1] || '').trim();
  const ext = /^([^']*)'[^']*'(.*)$/.exec(v);  // RFC 2231: utf-8''name%20here.pdf
  if (ext) { const enc = ext[2] || ''; try { v = decodeURIComponent(enc); } catch { v = enc; } }
  return decodeWords(v);
}
function htmlToText(h: string): string {
  return String(h)
    .replace(/<(script|style|head)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|tr|li|h[1-6]|table)>/gi, '\n').replace(/<td[^>]*>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (m: string, n: string) => String.fromCharCode(+n))
    .replace(/[ \t ]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

function walk(latin: string, out: Parts, depth: number): void {
  const { headers, body } = splitHead(latin);
  const ctype = first(headers, 'content-type') || 'text/plain';
  const type = (ctype.split(';')[0] || '').trim().toLowerCase();
  const enc = first(headers, 'content-transfer-encoding').trim().toLowerCase();
  const disp = first(headers, 'content-disposition');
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
export function parseEmail(raw: Uint8Array): ParsedEmail {
  const latin = bytesToLatin1(raw);
  const top = splitHead(latin);
  const out: Parts = { plain: [], html: [], files: [] };
  walk(latin, out, 0);
  let text = out.plain.join('\n\n').trim();
  if (!text && out.html.length) text = htmlToText(out.html.join('\n'));
  return {
    headers: top.headers,
    from: decodeWords(first(top.headers, 'from')),
    subject: decodeWords(first(top.headers, 'subject')).replace(/\s+/g, ' ').trim(),
    text: text.replace(/\r\n?/g, '\n').slice(0, MAX_TEXT),
    files: out.files
  };
}

