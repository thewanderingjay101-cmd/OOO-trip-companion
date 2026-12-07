// Tests for the Email Worker (worker/index.mjs, task 41): reading a forwarded booking and posting it to the backend.
// Run: node tests/worker_test.mjs
import worker, { parseEmail, authOk, decodeWords } from '../worker/index.mjs';

let fails = 0;
function check(ok, what) { console.log((ok ? 'ok   ' : 'FAIL ') + what); if (!ok) fails++; }

const pdf = Buffer.from('%PDF-1.4 fake booking voucher ' + 'x'.repeat(9000)).toString('base64').replace(/(.{76})/g, '$1\r\n');
const logo = Buffer.from('tiny logo').toString('base64');
const raw = [
  'From: =?UTF-8?Q?J=C3=BCrgen_Ong?= <jy@example.com>',
  'To: hoi-an-7k2p@justfollow.app',
  'Subject: =?UTF-8?B?RndkOiBCb29raW5nIGNvbmZpcm1lZCDigJMgSG90ZWwgUm95YWw=?=',
  'Authentication-Results: mx.cloudflare.net; dkim=pass header.d=example.com; spf=pass smtp.mailfrom=example.com',
  'MIME-Version: 1.0',
  'Content-Type: multipart/mixed; boundary="mix1"',
  '',
  'preamble',
  '--mix1',
  'Content-Type: multipart/alternative; boundary=alt1',
  '',
  '--alt1',
  'Content-Type: text/html; charset="UTF-8"',
  'Content-Transfer-Encoding: quoted-printable',
  '',
  '<p>Hotel Royal Hoi An</p><p>Check-in 16 Jan 2027 =E2=80=93 ref HR-88213</p>',
  '--alt1--',
  '',
  '--mix1',
  'Content-Type: image/png; name="logo.png"',
  'Content-Disposition: inline; filename="logo.png"',
  'Content-Transfer-Encoding: base64',
  '',
  logo,
  '--mix1',
  'Content-Type: application/octet-stream; name="voucher.pdf"',
  "Content-Disposition: attachment; filename*=utf-8''Voucher%20HR-88213.pdf",
  'Content-Transfer-Encoding: base64',
  '',
  pdf,
  '--mix1--',
  'epilogue that should be ignored',
  ''
].join('\r\n');

const m = parseEmail(new Uint8Array(Buffer.from(raw, 'latin1')));
check(m.subject === 'Fwd: Booking confirmed – Hotel Royal', 'an encoded subject is decoded');
check(m.from === 'Jürgen Ong <jy@example.com>', 'an encoded sender name is decoded');
check(/Hotel Royal Hoi An\nCheck-in 16 Jan 2027 – ref HR-88213/.test(m.text) && !/<p>/.test(m.text), 'an HTML-only email becomes plain text (quoted-printable, UTF-8)');
check(!/epilogue|preamble/.test(m.text), 'the preamble and epilogue are left out');
check(m.files.length === 1 && m.files[0].name === 'Voucher HR-88213.pdf' && m.files[0].mime === 'application/pdf', 'the PDF is kept (octet-stream named .pdf), with its RFC 2231 name; the small inline logo is not');
check(Buffer.from(m.files[0].data, 'base64').toString('latin1').startsWith('%PDF-1.4 fake booking'), 'the attachment is decoded and re-encoded intact');
check(decodeWords('=?iso-8859-1?Q?Caf=E9?=') === 'Café', 'other charsets decode');

check(authOk({ 'authentication-results': ['mx.cloudflare.net; dkim=pass header.d=x.com'] }), 'Cloudflare\'s DKIM pass is accepted');
check(authOk({ 'authentication-results': ['mx.cloudflare.net; dkim=none; spf=pass'] }), 'Cloudflare\'s SPF pass is accepted');
check(!authOk({ 'authentication-results': ['mx.cloudflare.net; dkim=fail; spf=softfail'] }), 'neither SPF nor DKIM passing (Cloudflare\'s result) is rejected');
check(!authOk({ 'authentication-results': ['mx.cloudflare.net; dkim=fail; spf=fail', 'mx.google.com; dkim=pass; spf=pass'], 'received-spf': ['pass'] }),
  'a "pass" the sender wrote further down doesn\'t count, only Cloudflare\'s own (first) result');
check(!authOk({ 'authentication-results': ['evil.example; dkim=pass', 'mx.cloudflare.net; dkim=pass'] }), 'a Cloudflare result that isn\'t first was forged: rejected');
check(authOk({}), 'no results recorded: let through (Email Routing already refuses mail that passes neither SPF nor DKIM)');

// the email handler: routes by address, posts to the right backend, rejects what it can't save
function msg(to, rawText) {
  const out = { rejected: '' };
  out.m = { to, from: 'jy@example.com', rawSize: rawText.length, raw: new Response(rawText).body, setReject(r) { out.rejected = r; } };
  return out;
}
const env = { LIVE_API: 'https://live.example/exec', TEST_API: 'https://test.example/exec', BOOKING_SECRET: 's3cret' };
const posted = [];
globalThis.fetch = async (url, o) => {
  const body = JSON.parse(o.body);
  posted.push({ url, body });
  const ok = body.args[1].includes('7k2p');
  return new Response(JSON.stringify(ok ? { ok: true, result: '{}' } : { ok: false, error: 'nothing' }));
};
let t = msg('Test-Hoi-An-7k2p@justfollow.app', raw);
await worker.email(t.m, env);
check(!t.rejected && posted.length === 1 && posted[0].url === env.TEST_API, 'a test- address goes to the test backend');
const a = posted[0].body.args;
check(posted[0].body.fn === 'receiveBooking' && a[0] === 's3cret' && a[1] === 'test-hoi-an-7k2p@justfollow.app' && a[4].includes('HR-88213') && a[5].length === 1, 'it posts the secret, the address, the text and the PDF');
t = msg('hoi-an-7k2p@justfollow.app', raw);
await worker.email(t.m, env);
check(posted[1].url === env.LIVE_API && !t.rejected, 'any other address goes to the live backend');
t = msg('nobody-zzzz@justfollow.app', raw);
await worker.email(t.m, env);
check(/No trip uses this address/.test(t.rejected), 'an address no trip uses is rejected');
t = msg('hoi-an-7k2p@justfollow.app', raw.replace('dkim=pass', 'dkim=fail').replace('spf=pass', 'spf=fail'));
const before = posted.length;
await worker.email(t.m, env);
check(/sender checks/.test(t.rejected) && posted.length === before, 'a forged sender is rejected before anything is posted');
t = msg('hoi-an-7k2p@justfollow.app', raw);
await worker.email(t.m, { LIVE_API: env.LIVE_API });
check(/not switched on/.test(t.rejected), 'without BOOKING_SECRET nothing is posted');
const page = await worker.fetch(new Request('https://justfollow.app/x'), { ASSETS: { fetch: async () => new Response('asset', { status: 404 }) } });
check(page.status === 404 && (await page.text()) === 'asset', 'web requests are handed to the static files');

console.log(fails ? '\n' + fails + ' failed' : '\nall passed');
process.exit(fails ? 1 : 0);
