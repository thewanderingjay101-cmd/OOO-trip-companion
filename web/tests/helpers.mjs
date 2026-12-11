// Helpers for the web/ tests (task 71): build a .tsx/.ts module for Node with Vite, and read HTML as tokens.
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'vite';

export const web = fileURLToPath(new URL('..', import.meta.url));

/** Builds a .tsx module for Node and imports it. */
export async function load(entry) {
  const out = await build({
    configFile: false, root: web, logLevel: 'silent',
    build: { ssr: join(web, entry), write: false, minify: false, rollupOptions: { output: { format: 'es' } } }
  });
  const code = (Array.isArray(out) ? out[0] : out).output[0].code;
  const dir = mkdtempSync(join(web, 'node_modules', '.jf-test-'));
  const file = join(dir, 'm.mjs');
  writeFileSync(file, code);
  try { return await import(pathToFileURL(file).href); } finally { rmSync(dir, { recursive: true, force: true }); }
}

/** HTML -> list of tokens: ['<tag', {attrs}] / ['</tag'] / ['#text']. Comments and blank text dropped. */
export function tokens(html) {
  const out = [];
  const re = /<!--[\s\S]*?-->|<\/([a-zA-Z0-9-]+)\s*>|<([a-zA-Z0-9-]+)((?:\s+[^\s=>/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*(\/?)>|([^<]+)/g;
  const VOID = new Set(['input', 'br', 'img', 'meta', 'link']);
  const SVG_EMPTY = new Set(['path', 'circle', 'rect']);
  let m;
  while ((m = re.exec(html))) {
    if (m[0].startsWith('<!--')) continue;
    if (m[1]) { if (!VOID.has(m[1].toLowerCase())) out.push('</' + m[1].toLowerCase()); continue; }
    if (m[2]) {
      const tag = m[2].toLowerCase(), attrs = {};
      for (const a of m[3].matchAll(/([^\s=>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) attrs[a[1].toLowerCase()] = a[2] ?? a[3] ?? a[4] ?? '';
      out.push('<' + tag + ' ' + JSON.stringify(Object.fromEntries(Object.entries(attrs).sort())));
      if (m[4] === '/' || VOID.has(tag)) { if (SVG_EMPTY.has(tag)) out.push('</' + tag); }
      continue;
    }
    const t = m[5].replace(/\s+/g, ' ').trim();
    if (t) out.push('#' + t.replace(/&amp;/g, '&'));
  }
  return out;
}

