// Tests for the Worker API (worker/src/api.ts, task 60): /beta/api and /api pass calls not moved yet to Apps Script
// unchanged, answer moved calls from D1, keep test and live apart, and never let a PR preview use the live API.
// D1 is played by Node's built-in SQLite with the real migrations (worker/migrations) applied; Apps Script by a fake
// fetch. No network, no Cloudflare account.
// Run: node tests/api_test.mjs
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import worker from '../worker/src/index.ts';
import { apiStage, API_MAX_BYTES } from '../worker/src/api.ts';
import { takeLock, releaseLock } from '../worker/src/db.ts';

let fails = 0;
function check(ok, what) { console.log((ok ? 'ok   ' : 'FAIL ') + what); if (!ok) fails++; }

const root = new URL('..', import.meta.url);
const migDir = new URL('worker/migrations/', root);

// A D1Database stand-in: prepare(sql).bind(...).first() / .all() / .run(), as D1 has them.
function fakeD1({ migrate = true } = {}) {
  const db = new DatabaseSync(':memory:');
  if (migrate) {
    db.exec('CREATE TABLE d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TEXT)');
    for (const f of readdirSync(migDir).filter((x) => x.endsWith('.sql')).sort()) {
      db.exec(readFileSync(new URL(f, migDir), 'utf8'));
      db.prepare('INSERT INTO d1_migrations (name, applied_at) VALUES (?, ?)').run(f, 'now');
    }
  }
  const stmt = (sql, args = []) => ({
    bind: (...a) => stmt(sql, a),
    first: async () => db.prepare(sql).get(...args) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...args), success: true }),
    run: async () => { const r = db.prepare(sql).run(...args); return { success: true, meta: { changes: Number(r.changes) } }; }
  });
  return { prepare: (sql) => stmt(sql), raw: db };
}

const LIVE = 'https://script.google.com/macros/s/LIVE/exec', TEST = 'https://script.google.com/macros/s/TEST/exec';
function env(over = {}) {
  return {
    ASSETS: { fetch: async () => new Response('asset', { status: 200 }) },
    DB: fakeD1(), DB_TEST: fakeD1(), LIVE_API: LIVE, TEST_API: TEST,
    LIVE_HOSTS: 'justfollow.app,justfollow.jaywhyleeong.workers.dev', ...over
  };
}

// Apps Script stand-in: records what was sent, answers like doPost
const sent = [];
let reply = () => new Response(JSON.stringify({ ok: true, result: '{"from":"apps script"}' }), { headers: { 'Content-Type': 'application/json' } });
globalThis.fetch = async (url, init) => { sent.push({ url: String(url), init }); return reply(url, init); };

function call(host, path, body, init = {}) {
  return worker.fetch(new Request('https://' + host + path, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: typeof body === 'string' ? body : JSON.stringify(body), ...init }), init.env || env());
}

// routes
check(apiStage('/api') === 'live' && apiStage('/beta/api') === 'test' && apiStage('/beta/api/') === 'test', 'apiStage: /api is live, /beta/api is test');
check(apiStage('/beta/') === null && apiStage('/api/x') === null && apiStage('/apix') === null, 'apiStage: other paths are not the API');

// 1. a call not moved yet goes to TEST Apps Script unchanged, and its answer comes back unchanged
{
  sent.length = 0;
  const body = JSON.stringify({ fn: 'openTrip', args: ['test-kansai', '1234', { a: 'b' }] });
  const res = await call('pr-60-justfollow.jaywhyleeong.workers.dev', '/beta/api', body);
  const j = await res.json();
  check(sent.length === 1 && sent[0].url === TEST, 'beta: an unmoved call goes to the TEST Apps Script');
  check(sent[0] && new TextDecoder().decode(sent[0].init.body) === body && sent[0].init.method === 'POST' && sent[0].init.redirect === 'follow', 'beta: the call is sent exactly as the page sent it');
  check(sent[0] && /text\/plain/.test(sent[0].init.headers['Content-Type']), 'beta: sent as text/plain, like the page');
  check(res.status === 200 && j.ok === true && j.result === '{"from":"apps script"}', 'beta: Apps Script\'s answer comes back unchanged');
  check(res.headers.get('Cache-Control') === 'no-store', 'answers are never cached');
}

// 2. Apps Script's own errors pass through (badcall keeps the page's retry working; ref keeps Get help working)
{
  reply = () => new Response(JSON.stringify({ ok: false, error: 'badcall' }), { headers: { 'Content-Type': 'application/json' } });
  let j = await (await call('justfollow.app', '/beta/api', { fn: 'brandNewCall', args: [] })).json();
  check(j.ok === false && j.error === 'badcall', 'badcall from Apps Script reaches the page as it is');
  reply = () => new Response(JSON.stringify({ ok: false, error: 'error', ref: 'JF-ABC123' }), { headers: { 'Content-Type': 'application/json' } });
  j = await (await call('justfollow.app', '/beta/api', { fn: 'getInbox', args: [] })).json();
  check(j.ref === 'JF-ABC123', 'an error reference from Apps Script reaches the page');
  reply = () => new Response('Service unavailable', { status: 503 });
  const res = await call('justfollow.app', '/beta/api', { fn: 'getInbox', args: [] });
  check(res.status === 503, 'an Apps Script outage keeps its status (the page shows its usual "http 503")');
  reply = () => { throw new TypeError('network down'); };
  const quiet = console.error; console.error = () => {};
  const r2 = await call('justfollow.app', '/beta/api', { fn: 'getInbox', args: [] });
  console.error = quiet;
  check(r2.status === 502 && (await r2.json()).error === 'http 502', 'Apps Script unreachable: 502, like a failed fetch on the page');
  reply = () => new Response(JSON.stringify({ ok: true, result: '"x"' }), { headers: { 'Content-Type': 'application/json' } });
}

// 3. live stays live, test stays test, and previews never reach live
{
  sent.length = 0;
  const res = await call('pr-60-justfollow.jaywhyleeong.workers.dev', '/api', { fn: 'openTrip', args: [] });
  check(res.status === 403 && (await res.json()).error === 'nolive' && sent.length === 0, 'a PR preview can\'t use the live API (nothing is sent)');
  const res2 = await call('JustFollow.app', '/api', { fn: 'openTrip', args: [] });
  check(res2.status === 200 && sent.length === 1 && sent[0].url === LIVE, 'live: on justfollow.app an unmoved call goes to the live Apps Script');
  sent.length = 0;
  await call('justfollow.app', '/beta/api', { fn: 'openTrip', args: [] });
  check(sent.length === 1 && sent[0].url === TEST, 'beta on justfollow.app still goes to TEST');
  const res3 = await call('justfollow.app', '/api', { fn: 'x' }, { env: env({ LIVE_HOSTS: '' }) });
  check(res3.status === 403, 'with no LIVE_HOSTS the live API answers nowhere');
}

// 4. bad requests
{
  const get = await worker.fetch(new Request('https://justfollow.app/beta/api'), env());
  check(get.status === 405, 'GET /beta/api is refused (POST only)');
  sent.length = 0;
  const bad = await call('justfollow.app', '/beta/api', 'not json');
  check(bad.status === 400 && (await bad.json()).error === 'badcall' && sent.length === 0, 'a body that isn\'t a call is refused and not sent on');
  const big = await call('justfollow.app', '/beta/api', JSON.stringify({ fn: 'uploadFile', args: ['x'.repeat(API_MAX_BYTES)] }));
  check(big.status === 413 && sent.length === 0, 'a body over ' + (API_MAX_BYTES >> 20) + ' MB is refused');
  const upload = await call('justfollow.app', '/beta/api', JSON.stringify({ fn: 'uploadFile', args: ['x'.repeat(7 * 1024 * 1024)] }));
  check(upload.status === 200 && sent.length === 1, 'a 5 MB photo upload (about 7 MB as base64) still goes through');
  check(sent[0] && new TextDecoder().decode(sent[0].init.body).length === 7 * 1024 * 1024 + 31, 'the upload is passed on byte for byte');
  sent.length = 0;
  const later = await call('justfollow.app', '/beta/api', JSON.stringify({ args: [1], fn: 'getInbox' }));
  check(later.status === 200 && sent.length === 1, 'a small call with "fn" not first is still read');
  const bigLater = await call('justfollow.app', '/beta/api', JSON.stringify({ args: ['x'.repeat(300 * 1024)], fn: 'getInbox' }));
  check(bigLater.status === 400 && sent.length === 1, 'a big body without "fn" first is refused, not parsed');
  const multi = await call('justfollow.app', '/beta/api', JSON.stringify({ fn: 'postInbox', args: ['日本語'.repeat(1000)] }));
  check(multi.status === 200 && new TextDecoder().decode(sent[1].init.body).includes('日本語'), 'non-English text is passed on unchanged');
}

// 5. a moved call is answered from the right D1 database
{
  sent.length = 0;
  const e = env({ DB_TEST: fakeD1(), DB: fakeD1({ migrate: false }) });
  let j = await (await call('pr-60-justfollow.jaywhyleeong.workers.dev', '/beta/api', { fn: 'apiHealth', args: [] }, { env: e })).json();
  const h = JSON.parse(j.result);
  check(j.ok === true && typeof j.result === 'string', 'apiHealth answers like Apps Script: result is a JSON string');
  check(h.stage === 'test' && h.db === true && h.migrations === readdirSync(migDir).filter((x) => x.endsWith('.sql')).length, 'apiHealth on /beta/api reads the test D1 (all migrations applied)');
  check(sent.length === 0, 'a moved call never goes to Apps Script');
  j = await (await call('justfollow.app', '/api', { fn: 'apiHealth', args: [] }, { env: e })).json();
  check(JSON.parse(j.result).stage === 'live' && JSON.parse(j.result).migrations === 0, 'apiHealth on /api reads the live D1, not the test one');
  const broken = env({ DB_TEST: { prepare: () => { throw new Error('D1 down'); } } });
  const origErr = console.error; console.error = () => {};
  j = await (await call('justfollow.app', '/beta/api', { fn: 'apiHealth', args: [] }, { env: broken })).json();
  console.error = origErr;
  check(j.ok === false && j.error === 'error' && /^JF-[0-9A-F]{6}$/.test(j.ref), 'apiHealth with D1 down is an error with a JF- reference, not "0 migrations"');
}

// 6. locks with an expiry (migration 0001)
{
  const db = fakeD1();
  const t = 1_000_000;
  const a = await takeLock(db, 'inbox:test-kansai', 10000, t);
  const b = await takeLock(db, 'inbox:test-kansai', 10000, t + 5000);
  check(typeof a === 'string' && b === null, 'locks: a held lock can\'t be taken twice');
  check(typeof (await takeLock(db, 'inbox:other', 10000, t)) === 'string', 'locks: other names are separate');
  await releaseLock(db, 'inbox:test-kansai', 'not-the-owner');
  check((await takeLock(db, 'inbox:test-kansai', 10000, t + 6000)) === null, 'locks: only the owner can release one');
  const c = await takeLock(db, 'inbox:test-kansai', 10000, t + 10000);
  check(typeof c === 'string' && c !== a, 'locks: a lock that ran out lifts by itself');
  await releaseLock(db, 'inbox:test-kansai', c);
  check(typeof (await takeLock(db, 'inbox:test-kansai', 10000, t + 10001)) === 'string', 'locks: a released lock can be taken again');
  const long = await takeLock(db, 'cap', 10 * 60 * 1000, t);
  check(typeof long === 'string' && (await takeLock(db, 'cap', 1000, t + 30000)) !== null, 'locks: no lock is held longer than 30 seconds');
}

// 7. the rest of the Worker is unchanged: files and passkeys still route as before
{
  const r = await worker.fetch(new Request('https://justfollow.app/beta/'), env());
  check((await r.text()) === 'asset', 'pages are still served as files');
}

// 8. wrangler.jsonc: both D1 databases, the migrations folder, and live hosts that never match a preview
{
  const cfg = JSON.parse(readFileSync(new URL('wrangler.jsonc', root), 'utf8').replace(/^\s*\/\/.*$/gm, ''));
  const d1 = Object.fromEntries((cfg.d1_databases || []).map((d) => [d.binding, d]));
  check(d1.DB && d1.DB.database_name === 'justfollow-live' && d1.DB_TEST && d1.DB_TEST.database_name === 'justfollow-test', 'wrangler.jsonc binds DB (live) and DB_TEST (test)');
  check(d1.DB && d1.DB_TEST && d1.DB.database_id !== d1.DB_TEST.database_id, 'live and test are different databases');
  check(d1.DB && d1.DB.migrations_dir === 'worker/migrations' && d1.DB_TEST.migrations_dir === 'worker/migrations', 'both use worker/migrations');
  const hosts = String(cfg.vars.LIVE_HOSTS).split(',');
  check(hosts.includes('justfollow.app') && hosts.every((h) => !/^pr-|\*/.test(h)), 'LIVE_HOSTS lists justfollow.app and no preview pattern');
  check(cfg.main === 'worker/src/main.ts', 'wrangler.jsonc runs the TypeScript Worker (main.ts: index.ts plus the engine Workflow)');
  const flow = (cfg.workflows || []).find((w) => w.binding === 'ENGINE_FLOW');
  check(flow && flow.class_name === 'EngineFlow', 'wrangler.jsonc binds the engine Workflow (task 34)');
}

// 9. PR previews are uploaded with a config that has no live database or live link (worker/preview-config.mjs)
{
  const { previewConfig } = await import('../worker/preview-config.mjs');
  const text = readFileSync(new URL('wrangler.jsonc', root), 'utf8');
  const live = JSON.parse(text.replace(/^\s*\/\/.*$/gm, ''));
  const liveId = live.d1_databases.find((d) => d.binding === 'DB').database_id;
  const p = previewConfig(text);
  const ids = p.d1_databases.map((d) => d.database_id);
  check(!JSON.stringify(p).includes(liveId), 'preview config: the live database id appears nowhere');
  check(p.d1_databases.find((d) => d.binding === 'DB').database_name === 'justfollow-test' && ids.length === 2, 'preview config: DB is bound to justfollow-test');
  check(p.vars.LIVE_API === live.vars.TEST_API && p.vars.LIVE_HOSTS === '' && !JSON.stringify(p).includes(live.vars.LIVE_API), 'preview config: no live Apps Script link, live /api answers nowhere');
  check(p.name === live.name && p.main === live.main && p.assets.directory === live.assets.directory, 'preview config: same Worker, code and files');
  check(!p.workflows, 'preview config: no engine Workflow (a preview runs engine jobs inline with its own code)');
}

console.log(fails ? '\n' + fails + ' failed' : '\nall passed');
process.exit(fails ? 1 : 0);
