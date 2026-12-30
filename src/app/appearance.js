/* How the application looks: the theme, and what the settings put on top of it.
 *
 * A theme is an attribute on the root element (`data-theme`); the colours that
 * go with it are CSS (styles/tokens.css, styles/themes.css). What is set here
 * besides: the paper behind the note (`data-pattern`), stilled motion
 * (`data-motion`), and custom properties for an accent, single colours, the
 * interface's font, and the face of the note's Hebrew. src/boot.js does the
 * first of it before the page is drawn; this module takes over from there.
 */

import { customProperties, resolveTheme, themeById } from './themes.js';

export function mountAppearance({
  settings,
  root = document.documentElement,
  media = globalThis.matchMedia?.('(prefers-color-scheme: dark)') ?? null,
}) {
  const get = (key) => settings.get(key);
  const listeners = new Set();
  const themeColor = root.ownerDocument?.querySelector('meta[name="theme-color"]') ?? null;
  // What is on the root already was put there by boot.js, from the same settings.
  let applied = new Set([...root.style].filter((name) => name.startsWith('--')));
  let tried = null;          // a theme shown while it is being chosen
  let current = null;

  function apply() {
    const theme = tried ?? resolveTheme(get, media?.matches ?? true);
    root.dataset.theme = theme.id;
    const pattern = get('appearance.pattern');
    root.dataset.pattern = pattern === 'theme' ? theme.pattern : pattern;
    if (get('appearance.motion') === 'reduced') root.dataset.motion = 'reduced';
    else delete root.dataset.motion;

    const properties = customProperties(get);
    for (const name of applied) if (!(name in properties)) root.style.removeProperty(name);
    for (const [name, value] of Object.entries(properties)) root.style.setProperty(name, value);
    applied = new Set(Object.keys(properties));

    // The colour a phone's browser draws around the page.
    if (themeColor) themeColor.content = getComputedStyle(root).getPropertyValue('--bg-2').trim() || themeColor.content;
    if (theme !== current) {
      current = theme;
      for (const listener of listeners) listener(theme);
    }
  }

  const stops = [settings.watch(['appearance.', 'preview.hebrewFont'], apply)];
  if (media) {
    media.addEventListener('change', apply);
    stops.push(() => media.removeEventListener('change', apply));
  }
  apply();

  return {
    /** The theme on screen. */
    get theme() {
      return current;
    },

    /** Call `listener(theme)` whenever another theme comes on screen. Returns its remover. */
    onTheme(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    /** Show a theme without choosing it (null: back to the one the settings name). */
    tryTheme(id) {
      tried = id ? themeById(id) : null;
      apply();
    },

    destroy() {
      for (const stop of stops) stop();
    },
  };
}
