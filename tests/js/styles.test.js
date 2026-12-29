/* What the stylesheets promise the settings, checked by reading them.
 *
 * "Interface text size" (appearance.uiFontSize) sets --ui-size, and --u is that size as a
 * multiple of the size the interface was drawn for. Text of the interface that is sized in
 * pixels would stay as it is while the rest grows: every size is a multiple of --u, or is
 * relative already. */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

/* The stylesheets of the interface. The note has its own sizes (document.css, set by the
 * preview's settings), KaTeX has its own, and print.css is paper. */
const INTERFACE = ['base', 'layout', 'sidebar', 'overlays', 'settings', 'preview'].map((name) => `styles/${name}.css`);

/* Drawn as pictures, not read as interface: the name of the application in its own lettering,
 * and the two small pages inside a theme's card, which have to fit the card. */
const FIXED = new Set(['.brand', '.theme-sample-source', '.theme-sample-note']);

/* Every rule of a stylesheet as [selector, declarations], whatever it is nested in. */
function rules(css) {
  const found = [];
  const plain = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const pattern = /([^{}]+)\{([^{}]*)\}/g;
  for (let match = pattern.exec(plain); match; match = pattern.exec(plain)) {
    found.push([match[1].trim().replace(/\s+/g, ' '), match[2]]);
  }
  return found;
}

/* The size a declaration gives to text, if it gives one: of `font-size`, all of it; of `font`,
 * what stands before the line height or the family. */
function sizeOf(property, value) {
  if (property === 'font-size') return value.trim();
  if (property !== 'font') return null;
  const size = /(calc\([^;]*?\)\)?|[\d.]+(?:px|rem|em|%|pt))(?=\s*\/|\s+[A-Za-z"'v])/.exec(value);
  return size ? size[1] : null;
}

const FIXED_LENGTH = /(?:^|[^\w.-])[\d.]+(?:px|rem|pt)\b/;

test('the text of the interface is sized by the setting, all of it', () => {
  const tokens = read('styles/tokens.css');
  assert.match(tokens, /--u:\s*calc\(var\(--ui-size\) \/ 13\);/, 'the unit is the chosen size over the size the interface was drawn for');
  assert.match(tokens, /--ui-size:\s*13px;/);

  let sized = 0;
  const fixed = [];
  for (const path of INTERFACE) {
    for (const [selector, body] of rules(read(path))) {
      for (const declaration of body.split(';')) {
        const colon = declaration.indexOf(':');
        if (colon === -1) continue;
        const size = sizeOf(declaration.slice(0, colon).trim(), declaration.slice(colon + 1));
        if (size === null) continue;
        sized += 1;
        // A size in pixels inside a multiple of the unit is still a multiple of the unit.
        const scaled = size.includes('var(--u)') || size.includes('var(--ui-size)');
        if (FIXED_LENGTH.test(size) && !scaled) fixed.push(`${path}: ${selector} { ${declaration.trim()} }`);
      }
    }
  }
  assert.ok(sized >= 30, `the sizes were found (${sized})`);
  const unexpected = fixed.filter((line) => !FIXED.has(/: (.*?) \{/.exec(line)[1]));
  assert.deepEqual(unexpected, [], 'a size written in pixels does not follow "Interface text size": write it as calc(var(--u) * N)');
  assert.equal(fixed.length, FIXED.size, `the sizes that are fixed on purpose are still there: ${fixed.join(' | ')}`);

  // What the editor draws around the text (the list of completions, the search, what a mark says)
  // is styled where the editor is; the text itself has a size of its own, which is a setting too.
  const editor = read('src/editor/theme.js');
  const sizes = [...editor.matchAll(/fontSize: '([^']+)'/g)].map((match) => match[1]);
  assert.ok(sizes.length >= 10, `the sizes were found (${sizes.length})`);
  assert.deepEqual(sizes.filter((size) => !size.includes('var(--u)') && size !== 'var(--editor-font-size, 14px)'), []);
});

test('where nothing moves, a note that compiles again still waits before it dims, and a jump still shows', () => {
  const css = read('styles/document.css');
  // Without the wait the note would blink at every key; the wait is not motion.
  const stale = [...css.matchAll(/\.stale > \.doc \{[^}]*?transition: ([^;]+);/g)].map((match) => match[1]);
  assert.deepEqual(stale, ['opacity 120ms var(--ease) 90ms', 'opacity 0s linear 90ms !important', 'opacity 0s linear 90ms !important']);
  assert.equal([...css.matchAll(/\.flash \{ animation: flash-still 1\.4s step-end !important; \}/g)].length, 2, 'for the setting, and for the system\u2019s');
  assert.match(css, /@keyframes flash-still \{/);
});
