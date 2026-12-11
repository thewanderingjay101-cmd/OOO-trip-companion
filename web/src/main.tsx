// The app shell's entry (task 71). Runs as a plain script where the template's shell markup used to be: it applies
// Night mode, then draws the shell synchronously (flushSync), so the old screens' scripts after it find their elements.
// The shell has no state of its own yet: the old screens drive its text and visibility, and React never redraws it.
// Screens move into React one at a time (tasks 72 and 73).
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { call } from './api.ts';
import { Shell } from './shell/Shell.tsx';
import { KEYS, read, write } from './storage.ts';
import { installTheme } from './theme.ts';

declare global {
  interface Window { JFShell?: { react: true; call: typeof call; store: { KEYS: typeof KEYS; read: typeof read; write: typeof write } } }
}

installTheme();
const host = document.getElementById('jf-shell');
if (host) {
  const root = createRoot(host);
  flushSync(() => root.render(<Shell />));
}
window.JFShell = { react: true, call, store: { KEYS, read, write } };
