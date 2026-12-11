// The typed call client (task 71): same wire as the old callServer, including the "badcall" wait-and-retry.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { load } from './helpers.mjs';

function fakeFetch(answers) {
  const sent = [];
  globalThis.fetch = async (url, init) => {
    sent.push({ url, body: JSON.parse(init.body), type: init.headers['Content-Type'] });
    const a = answers.shift();
    return { ok: true, json: async () => a };
  };
  return sent;
}

test('a call posts {fn, args} as text/plain and parses the result', async () => {
  const { call } = await load('src/api.ts');
  globalThis.window = { __api: '/beta/api' };
  const sent = fakeFetch([{ ok: true, result: JSON.stringify({ stage: 'test', db: true, migrations: 1 }) }]);
  const r = await call('apiHealth');
  assert.deepEqual(r, { stage: 'test', db: true, migrations: 1 });
  assert.deepEqual(sent[0], { url: '/beta/api', body: { fn: 'apiHealth', args: [] }, type: 'text/plain;charset=utf-8' });
});

test('"badcall" is retried, other errors come back with their code and reference', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { call, CallError } = await load('src/api.ts');
  globalThis.window = { __api: '/beta/api' };
  const sent = fakeFetch([{ ok: false, error: 'badcall' }, { ok: true, result: '{"stage":"test","db":true,"migrations":2}' }]);
  const p = call('apiHealth');
  for (let i = 0; i < 20 && sent.length < 2; i++) { await new Promise(r => setImmediate(r)); t.mock.timers.tick(15000); }
  assert.equal((await p).migrations, 2);
  assert.equal(sent.length, 2);
  fakeFetch([{ ok: false, error: 'signin', ref: 'JF-ABC123' }]);
  await assert.rejects(call('apiHealth'), e => e instanceof CallError && e.code === 'signin' && e.ref === 'JF-ABC123');
});
