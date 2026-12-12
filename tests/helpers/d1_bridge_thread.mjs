// Runs the real Worker (worker/src/index.ts) on Node's SQLite in a worker thread, for tests/backend_test.js:
// Apps Script's UrlFetchApp is synchronous, so the test blocks on each bridge call (see d1_bridge_sync.cjs).
import { workerData, parentPort } from 'node:worker_threads';
import worker from '../../worker/src/index.ts';
import { fakeD1 } from './fake_d1.mjs';
import { fakeR2 } from './fake_r2.mjs';

const { sab, env: vars } = workerData;
const flag = new Int32Array(sab);
const env = { ASSETS: { fetch: async () => new Response('') }, DB: fakeD1(), DB_TEST: fakeD1(), FILES: fakeR2(), FILES_TEST: fakeR2(), ...vars };
parentPort.on('message', async ({ port, url, method, headers, body, sql, r2 }) => {
  let out;
  try {
    if (sql) out = { rows: env.DB_TEST.raw.prepare(sql).all() };
    else if (r2) out = { keys: [...env.FILES_TEST.objects.keys()] };
    else {
      const res = await worker.fetch(new Request(url, { method, headers, body }), env);
      out = { status: res.status, text: await res.text() };
    }
  } catch (err) { out = { status: 599, text: String(err && err.stack || err) }; }
  port.postMessage(out);
  Atomics.store(flag, 0, 1);
  Atomics.notify(flag, 0);
});
