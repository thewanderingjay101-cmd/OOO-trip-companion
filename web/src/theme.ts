// Night mode (task 71, moved from the template's inline script): Auto follows the phone; Light or Dark is saved on
// this device ('jf-theme') and set on <html data-theme>, which the page's colour tokens already honour. The old Me
// screen calls window.__setTheme / __getTheme, so those names stay.
import { KEYS, read, write } from './storage.ts';

export type Theme = 'auto' | 'light' | 'dark';

export function getTheme(): Theme {
  const t = read(KEYS.theme);
  return t === 'light' || t === 'dark' ? t : 'auto';
}

export function setTheme(t: string): void {
  const root = document.documentElement;
  const forced = t === 'light' || t === 'dark' ? t : '';
  if (forced) root.setAttribute('data-theme', forced); else root.removeAttribute('data-theme');
  write(KEYS.theme, forced || null);
  // status bar colour: follow the forced choice, or the phone when on Auto
  for (const m of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')) {
    if (!m.hasAttribute('data-media')) m.setAttribute('data-media', m.getAttribute('media') || '');
    const dark = /dark/.test(m.getAttribute('data-media') || '');
    if (forced) {
      m.removeAttribute('media');
      m.setAttribute('content', forced === 'dark' ? '#3A4470' : '#FCFAF6');
    } else {
      const media = m.getAttribute('data-media');
      if (media) m.setAttribute('media', media);
      m.setAttribute('content', dark ? '#3A4470' : '#FCFAF6');
    }
  }
}

declare global {
  interface Window { __setTheme?: (t: string) => void; __getTheme?: () => Theme }
}

/** Puts the functions where the old screens look for them, and applies the saved choice. */
export function installTheme(): void {
  window.__setTheme = setTheme;
  window.__getTheme = getTheme;
  const t = getTheme();
  if (t !== 'auto') setTheme(t);
}
