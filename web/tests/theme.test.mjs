// Night mode and device storage (task 71): the shell's theme code does what the template's inline script did, with
// the same storage key ('jf-theme'), and on beta goes through the "jfbeta:" prefix (window.__jfls).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { load } from './helpers.mjs';

function fakePage(beta) {
  const ls = new Map(), attrs = new Map();
  const metas = [['(prefers-color-scheme: light)', '#FCFAF6'], ['(prefers-color-scheme: dark)', '#3A4470']].map(([media, content]) => {
    const a = new Map([['media', media], ['content', content], ['name', 'theme-color']]);
    return { hasAttribute: k => a.has(k), getAttribute: k => a.get(k) ?? null, setAttribute: (k, v) => a.set(k, String(v)), removeAttribute: k => a.delete(k), a };
  });
  const store = { getItem: k => ls.get(k) ?? null, setItem: (k, v) => ls.set(k, String(v)), removeItem: k => ls.delete(k) };
  const jfls = { getItem: k => store.getItem('jfbeta:' + k), setItem: (k, v) => store.setItem('jfbeta:' + k, v), removeItem: k => store.removeItem('jfbeta:' + k) };
  globalThis.window = beta ? { localStorage: store, __jfls: jfls } : { localStorage: store };
  globalThis.document = {
    documentElement: { setAttribute: (k, v) => attrs.set(k, v), removeAttribute: k => attrs.delete(k) },
    querySelectorAll: () => metas
  };
  return { ls, attrs, metas };
}

test('Dark is saved as jf-theme and set on <html>, Auto clears both', async () => {
  const { setTheme, getTheme } = await load('src/theme.ts');
  const p = fakePage(false);
  setTheme('dark');
  assert.equal(p.ls.get('jf-theme'), 'dark');
  assert.equal(p.attrs.get('data-theme'), 'dark');
  assert.equal(getTheme(), 'dark');
  assert.ok(p.metas.every(m => m.a.get('content') === '#3A4470' && !m.a.has('media')), 'the status bar follows Dark');
  setTheme('auto');
  assert.equal(p.ls.has('jf-theme'), false);
  assert.equal(p.attrs.has('data-theme'), false);
  assert.equal(getTheme(), 'auto');
  assert.deepEqual(p.metas.map(m => m.a.get('media')), ['(prefers-color-scheme: light)', '(prefers-color-scheme: dark)'], 'Auto puts the phone setting back');
});

test('a choice saved by the old page is applied on load, and the old page finds __setTheme/__getTheme', async () => {
  const { installTheme } = await load('src/theme.ts');
  const p = fakePage(false);
  p.ls.set('jf-theme', 'light');
  installTheme();
  assert.equal(p.attrs.get('data-theme'), 'light');
  assert.equal(typeof window.__setTheme, 'function');
  assert.equal(window.__getTheme(), 'light');
});

test('on beta the theme is kept under the jfbeta: prefix, never the live key', async () => {
  const { setTheme } = await load('src/theme.ts');
  const p = fakePage(true);
  setTheme('dark');
  assert.equal(p.ls.get('jfbeta:jf-theme'), 'dark');
  assert.equal(p.ls.has('jf-theme'), false);
});

test('storage keys are the ones phones already hold', async () => {
  const { KEYS } = await load('src/storage.ts');
  assert.equal(KEYS.session, 'jf-session');
  assert.equal(KEYS.theme, 'jf-theme');
  assert.equal(KEYS.lastTrip, 'ooo-last');
  assert.equal(KEYS.tripPin('t-one'), 'trip-t-one-pin');
});
