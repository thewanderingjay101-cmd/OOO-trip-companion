// A synchronous door into the real D1 bridge, for the Apps Script tests (tests/backend_test.js): Apps Script's
// UrlFetchApp.fetch returns at once, so each call is handed to a worker thread running the Worker and this thread
// waits (Atomics.wait) for its answer. One instance is one empty test D1 database.
'use strict';
const { Worker, MessageChannel, receiveMessageOnPort } = require('worker_threads');
const path = require('path');

function syncBridge(env) {
  const sab = new SharedArrayBuffer(4), flag = new Int32Array(sab);
  const w = new Worker(path.join(__dirname, 'd1_bridge_thread.mjs'), { workerData: { sab, env }, stderr: false });
  w.unref();
  function ask(msg) {
    const { port1, port2 } = new MessageChannel();
    Atomics.store(flag, 0, 0);
    w.postMessage({ ...msg, port: port2 }, [port2]);
    if (Atomics.wait(flag, 0, 0, 20000) === 'timed-out') throw new Error('bridge thread did not answer');
    const m = receiveMessageOnPort(port1);
    port1.close();
    return m && m.message;
  }
  return {
    /** UrlFetchApp-style: fetch(url, {method, payload, headers}) → {getResponseCode, getContentText} */
    fetch(url, o) {
      const r = ask({ url, method: String(o.method || 'get').toUpperCase(), headers: Object.assign({ 'Content-Type': 'application/json' }, o.headers || {}), body: o.payload });
      return { getResponseCode: () => r.status, getContentText: () => r.text };
    },
    /** Reads the test database directly (what is really stored). */
    sql(q) { return ask({ sql: q }).rows; },
    /** The keys stored in the test R2 bucket (task 63). */
    r2Keys() { return ask({ r2: true }).keys; },
    close() { w.terminate(); }
  };
}
module.exports = { syncBridge };
