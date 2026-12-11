// The React shell draws the same markup as the template's shell block (task 71, JY 11 Dec 2026: no visible change).
// Builds src/shell/Shell.tsx for Node with Vite, renders it to HTML, and compares it element by element with the
// markup between <!--JF-SHELL: ...--> and <!--/JF-SHELL--> in app/template.html: same tags in the same order, same
// attributes and values, same text. Whitespace between tags and comments don't count, and neither does the theme
// script at the end of the block (src/theme.ts replaces it; theme.test.mjs checks that).
// Run: npm test (in web/).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { load, tokens, web } from './helpers.mjs';

function templateShell() {
  const tpl = readFileSync(join(web, '..', 'app', 'template.html'), 'utf8');
  const a = tpl.indexOf('<!--JF-SHELL:'), b = tpl.indexOf('<!--/JF-SHELL-->');
  assert.ok(a > -1 && b > a, 'the template marks its shell block with JF-SHELL comments');
  const block = tpl.slice(a, b);
  const s = block.lastIndexOf('<script>');
  assert.ok(s > -1 && block.includes('window.__setTheme'), 'the block ends with the Night mode script');
  return block.slice(0, s);
}

test('the React shell has the same markup as the template shell block', async () => {
  const { Shell } = await load('src/shell/Shell.tsx');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { createElement } = await import('react');
  const react = tokens(renderToStaticMarkup(createElement(Shell)));
  const tpl = tokens(templateShell());
  assert.ok(tpl.length > 80, 'the template block was read');
  for (let i = 0; i < Math.max(react.length, tpl.length); i++) {
    assert.equal(react[i], tpl[i], `token ${i} differs (template context: ${tpl.slice(Math.max(0, i - 2), i + 1).join(' ')})`);
  }
});

test('the shell keeps every id the old screens and Beta QA look for', async () => {
  const { Shell } = await load('src/shell/Shell.tsx');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { createElement } = await import('react');
  const html = renderToStaticMarkup(createElement(Shell));
  for (const id of ['eyebrow', 'title', 'sub', 'days', 'saved-btn', 'view', 'ptr', 'ptr-t', 'chatbar', 'chat-re', 'chat-toast', 'chat-ask',
    'chat-wait', 'chat-hist', 'chat-badge', 'chat-add', 'chat-text', 'chat-go', 'sheet', 'up-cam', 'up-lib', 'up-file',
    'tab-group', 'tab-bookings', 'tab-plan', 'tab-expenses', 'tab-me', 'group-dot']) {
    assert.ok(html.includes(`id="${id}"`), `#${id} is in the shell`);
  }
});
