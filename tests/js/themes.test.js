/* The themes: every one sets the same colours, its text can be read on its
 * backgrounds, and what the application knows about it (src/app/themes.js)
 * agrees with its stylesheet. */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

import {
  AUTO, COLOR_TOKENS, DEFAULT_DARK, DEFAULT_LIGHT, DEFAULT_THEME, HEX_COLOR, THEMES, TRANSLUCENT, accentProblem, colorProblem,
  colorTableProblem, contrast, customProperties, inkOn, luminance, mix, resolveTheme, themeById, toHex,
} from '../../src/app/themes.js';
import { SCHEMA } from '../../src/core/settings-schema.js';
import { Settings } from '../../src/core/settings.js';

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

/* { theme: { '--name': value } } from the rules that name a theme. */
function themeBlocks() {
  const css = `${read('styles/tokens.css')}\n${read('styles/themes.css')}`.replace(/\/\*[\s\S]*?\*\//g, '');
  const blocks = {};
  for (const rule of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    for (const [, name] of rule[1].matchAll(/\[data-theme="([a-z-]+)"\]/g)) {
      blocks[name] ??= {};
      for (const [, property, value] of rule[2].matchAll(/(--[a-z0-9-]+|color-scheme)\s*:\s*([^;]+);/g)) blocks[name][property] = value.trim();
    }
  }
  return blocks;
}

const blocks = themeBlocks();

test('the stylesheets and the list name the same themes', () => {
  assert.deepEqual(Object.keys(blocks).sort(), THEMES.map((theme) => theme.id).sort());
  assert.equal(new Set(THEMES.map((theme) => theme.id)).size, THEMES.length);
  for (const theme of THEMES) {
    assert.match(theme.id, /^[a-z]{1,24}$/, 'boot.js takes nothing else for a theme');
    assert.equal(blocks[theme.id]['color-scheme'], theme.dark ? 'dark' : 'light', `${theme.id}: color-scheme`);
    assert.ok(['squares', 'dots', 'none'].includes(theme.pattern), `${theme.id}: pattern`);
    assert.ok(theme.name && theme.blurb.endsWith('.'), `${theme.id}: a name and a sentence`);
  }
  for (const id of [DEFAULT_THEME, DEFAULT_LIGHT, DEFAULT_DARK]) assert.ok(themeById(id), id);
  assert.equal(themeById(DEFAULT_LIGHT).dark, false);
  assert.equal(themeById(DEFAULT_DARK).dark, true);
});

test('every theme sets every colour, and nothing else', () => {
  const names = Object.keys(blocks[DEFAULT_THEME]).sort();
  assert.ok(names.length >= 40);
  for (const theme of THEMES) assert.deepEqual(Object.keys(blocks[theme.id]).sort(), names, theme.id);
  // What the settings can replace is what a theme sets: its colours, but not its shadow.
  const replaceable = COLOR_TOKENS.map(([name]) => `--${name}`).sort();
  assert.deepEqual(replaceable, names.filter((name) => name !== 'color-scheme' && name !== '--shadow'));
  assert.equal(new Set(COLOR_TOKENS.map(([, label]) => label)).size, COLOR_TOKENS.length, 'each colour has a name of its own');
});

test('a colour is solid, unless it is one that is laid over others', () => {
  for (const theme of THEMES) {
    for (const [name] of COLOR_TOKENS) {
      const value = toHex(blocks[theme.id][`--${name}`]);
      assert.equal(value.length === 9, TRANSLUCENT.has(name), `${theme.id} --${name}: ${blocks[theme.id][`--${name}`]}`);
    }
  }
  for (const name of TRANSLUCENT) assert.ok(COLOR_TOKENS.some(([token]) => token === name), name);
});

/* What has to be readable on what, and how well (WCAG 2: 4.5 for text, 7 for the text one reads all day). */
const READABLE = [
  [7, ['--text'], ['--bg', '--bg-2', '--bg-3', '--bg-inset']],
  [4.5, ['--text-dim'], ['--bg', '--bg-2', '--bg-3', '--bg-inset']],
  [4.5, ['--text-faint'], ['--bg', '--bg-2', '--bg-inset']],
  [3.8, ['--text-faint'], ['--bg-3']],
  [4.5, ['--accent-ink'], ['--accent']],
  [4.5, ['--accent', '--accent-2', '--ok', '--warn', '--err', '--info'], ['--bg', '--bg-2', '--bg-3']],
  [4.5, [
    '--syn-command', '--syn-math', '--syn-math-command', '--syn-env', '--syn-brace', '--syn-arg', '--syn-number', '--syn-operator',
    '--syn-heading', '--syn-verbatim', '--syn-comment', '--syn-error',
  ], ['--bg']],
  [7, ['--ink'], ['--paper']],
  [4.5, ['--ink-dim', '--doc-accent', '--doc-accent-2', '--doc-link'], ['--paper']],
];

/* Monokai's pink is the palette's own, and the palette is kept as it was published. On
 * Monokai's backgrounds the pink reaches 3.3 to 4.4: enough for what is large or drawn
 * (3), short of 4.5. Every other colour of every theme meets the list above. */
const AS_PUBLISHED = { monokai: { '#f92672': 3 } };

test('the text of every theme can be read on its backgrounds', () => {
  for (const theme of THEMES) {
    const set = blocks[theme.id];
    for (const [least, fronts, backs] of READABLE) {
      for (const front of fronts) {
        for (const back of backs) {
          assert.match(set[front], HEX_COLOR, `${theme.id} ${front}`);
          const wanted = AS_PUBLISHED[theme.id]?.[set[front]] ?? least;
          const ratio = contrast(set[front], set[back]);
          assert.ok(ratio >= wanted, `${theme.id}: ${front} ${set[front]} on ${back} ${set[back]} is ${ratio.toFixed(2)}, less than ${wanted}`);
        }
      }
    }
  }
});

/* Text that stands on a tint of the accent: the tint is as strong as the stylesheet makes it. */
test('what is marked can still be read', () => {
  const share = (source, pattern) => {
    const found = pattern.exec(source);
    assert.ok(found, String(pattern));
    return Number(found[1]) / 100;
  };
  // A word that was searched for, in the settings: on the dialog's background.
  const hit = share(read('styles/settings.css'), /\.settings mark \{[^}]*var\(--accent\) (\d+)%[^}]*color: var\(--text\)/);
  // The bracket that pairs with the one at the cursor, in the source.
  const bracket = share(read('src/editor/theme.js'), /cm-matchingBracket'[^}]*tint\('--accent', (\d+)\)[^}]*color: 'var\(--text\)'/);
  for (const theme of THEMES) {
    const set = blocks[theme.id];
    for (const [what, back, strength] of [['a search hit', '--bg-2', hit], ['a matching bracket', '--bg', bracket]]) {
      const ratio = contrast(set['--text'], mix(set['--accent'], set[back], strength));
      assert.ok(ratio >= 4.5, `${theme.id}: ${what} is ${ratio.toFixed(2)}`);
    }
  }
  assert.equal(mix('#ffffff', '#000000', 0.5), '#808080');
  assert.equal(mix('#f00', '#00f', 0.2), '#3300cc');
});

test('contrast is measured as WCAG measures it', () => {
  assert.equal(luminance('#000000'), 0);
  assert.equal(luminance('#ffffff'), 1);
  assert.equal(contrast('#000000', '#ffffff'), 21);
  assert.equal(contrast('#ffffff', '#000'), 21);
  assert.ok(Math.abs(contrast('#777777', '#ffffff') - 4.48) < 0.01);
  assert.equal(inkOn('#f3d67a'), '#111111');
  assert.equal(inkOn('#1a56a8'), '#ffffff');
});

test('a colour as the page gives it becomes a colour as the settings keep it', () => {
  assert.equal(toHex('#ABC'), '#aabbcc');
  assert.equal(toHex(' #a1b2c3 '), '#a1b2c3');
  assert.equal(toHex('#a1b2c380'), '#a1b2c380');
  assert.equal(toHex('rgb(255, 0, 16)'), '#ff0010');
  assert.equal(toHex('rgb(255 0 16 / 50%)'), '#ff001080');
  assert.equal(toHex('rgba(236, 235, 225, .035)'), '#ecebe109');
  assert.equal(toHex('transparent'), '#00000000');
  for (const other of ['', 'red', 'rgb(a, b, c)', 'color-mix(in srgb, red, blue)']) assert.equal(toHex(other), '#808080', other);
});

const settingsWith = (overrides) => {
  const settings = new Settings({ schema: SCHEMA });
  for (const [key, value] of Object.entries(overrides)) assert.equal(settings.set(key, value), true, key);
  return (key) => settings.get(key);
};

test('the theme is the one chosen, or the one that matches the system', () => {
  assert.equal(resolveTheme(settingsWith({}), true).id, DEFAULT_THEME);
  assert.equal(resolveTheme(settingsWith({ 'appearance.theme': 'monokai' }), false).id, 'monokai');
  const auto = settingsWith({ 'appearance.theme': AUTO });
  assert.equal(resolveTheme(auto, true).id, DEFAULT_DARK);
  assert.equal(resolveTheme(auto, false).id, DEFAULT_LIGHT);
  const chosen = settingsWith({ 'appearance.theme': AUTO, 'appearance.themeLight': 'manuscript', 'appearance.themeDark': 'midnight' });
  assert.equal(resolveTheme(chosen, true).id, 'midnight');
  assert.equal(resolveTheme(chosen, false).id, 'manuscript');
  // A theme this version does not have (from a newer one's storage) is the default.
  assert.equal(resolveTheme((key) => (key === 'appearance.theme' ? 'solarized' : ''), true).id, DEFAULT_THEME);
});

test('the settings name every theme, and only a light one for the day', () => {
  const options = (key) => SCHEMA.find((def) => def.key === key).options.map((option) => option.value);
  assert.deepEqual(options('appearance.theme'), [...THEMES.map((theme) => theme.id), AUTO]);
  assert.deepEqual(options('appearance.themeLight'), THEMES.filter((theme) => !theme.dark).map((theme) => theme.id));
  assert.deepEqual(options('appearance.themeDark'), THEMES.filter((theme) => theme.dark).map((theme) => theme.id));
});

test('what the settings put on top of a theme', () => {
  assert.deepEqual(customProperties(settingsWith({})), {});
  assert.deepEqual(customProperties(settingsWith({ 'appearance.accent': '#1A56A8' })), {
    '--accent': '#1a56a8', '--accent-ink': '#ffffff', '--doc-accent': '#1a56a8',
  });
  // A colour set by itself wins over the accent it is a part of.
  assert.deepEqual(customProperties(settingsWith({ 'appearance.accent': '#f3d67a', 'appearance.colors': { 'doc-accent': '#ff0000', paper: '#000' } })), {
    '--accent': '#f3d67a', '--accent-ink': '#111111', '--doc-accent': '#ff0000', '--paper': '#000',
  });
  assert.deepEqual(customProperties(settingsWith({ 'appearance.uiFontSize': 15, 'appearance.uiFont': ' Inter, sans-serif ' })), {
    '--ui-size': '15px', '--font-ui': 'Inter, sans-serif',
  });
  // An accent replaced as a single colour is an accent of one's own too: what is written on it
  // is worked out, unless that colour was chosen with it.
  assert.deepEqual(customProperties(settingsWith({ 'appearance.colors': { accent: '#1f3a5f' } })), { '--accent': '#1f3a5f', '--accent-ink': '#ffffff' });
  assert.deepEqual(customProperties(settingsWith({ 'appearance.colors': { accent: '#1f3a5f', 'accent-ink': '#ffee00' } })), {
    '--accent': '#1f3a5f', '--accent-ink': '#ffee00',
  });
  assert.deepEqual(customProperties(settingsWith({ 'appearance.accent': '#1a56a8', 'appearance.colors': { accent: '#f3d67a' } })), {
    '--accent': '#f3d67a', '--accent-ink': '#111111', '--doc-accent': '#1a56a8',
  });
  assert.deepEqual(customProperties(settingsWith({ 'appearance.colors': { 'accent-ink': '#000000' } })), { '--accent-ink': '#000000' });
  // The note's Hebrew in a font of the computer: the list of its faces without the one that comes with the page.
  assert.deepEqual(customProperties(settingsWith({ 'preview.hebrewFont': 'system' })), { '--font-hebrew': '"Lemma Hebrew Book"' });
  assert.deepEqual(customProperties(settingsWith({ 'preview.hebrewFont': 'bundled' })), {});
});

test('a table of colours names colours of the theme, and gives colours', () => {
  assert.equal(colorTableProblem({}), '');
  assert.equal(colorTableProblem({ bg: '#123', 'syn-math': '#a1b2c3', selection: '#a1b2c3d4', grid: '#abc8' }), '');
  // Text on a colour that is half there has a contrast nobody can promise: only what is laid over others lets them through.
  assert.equal(colorProblem('syn-math', '#a1b2c3d4'), 'Source: formula has to be a solid colour: six digits, as in #1a2b3c.');
  assert.match(colorTableProblem({ bg: '#1238' }), /Background has to be a solid colour/);
  assert.equal(colorProblem('selection', '#a1b2c3d4'), '');
  assert.equal(accentProblem(''), '');
  assert.equal(accentProblem('#abc'), '');
  assert.match(accentProblem('#f3d67a40'), /solid colour/);
  assert.match(colorTableProblem({ background: '#123456' }), /not one of the theme/);
  assert.match(colorTableProblem({ bg: 'red' }), /not a colour/);
  assert.match(colorTableProblem({ shadow: '#123456' }), /not one of the theme/);
  const settings = new Settings({ schema: SCHEMA });
  assert.equal(settings.set('appearance.colors', { bg: 'url(x)' }), false);
  assert.match(settings.problem('appearance.colors', { bg: 'url(x)' }), /not a colour/);
  assert.equal(settings.set('appearance.colors', { bg: '#101010' }), true);
  assert.equal(settings.set('appearance.accent', '#f3d67a40'), false);
  assert.match(settings.problem('appearance.accent', '#f3d67a40'), /solid colour/);
  assert.equal(settings.set('appearance.accent', '#F3D67A'), true);
  assert.equal(settings.get('appearance.accent'), '#f3d67a');
});

/* boot.js runs before the application, as a script of the page: here it is run against a
 * page made up for it, and has to choose what resolveTheme() chooses. */
function boot(stored, { prefersDark = true, broken = false } = {}) {
  const set = {};
  const root = { dataset: {}, style: { setProperty: (name, value) => { set[name] = value; } } };
  const context = {
    localStorage: {
      getItem: (key) => {
        if (broken) throw new Error('blocked');
        return key === 'lemma.settings' ? stored : null;
      },
    },
    matchMedia: (query) => ({ matches: query === '(prefers-color-scheme: dark)' && prefersDark }),
    document: { documentElement: root },
  };
  vm.runInNewContext(read('src/boot.js'), context);
  return { theme: root.dataset.theme, set };
}

test('the theme is on the page before the application starts', () => {
  const cases = [
    {},
    { 'appearance.theme': 'paper' },
    { 'appearance.theme': 'monokai', 'appearance.themeLight': 'daylight' },
    { 'appearance.theme': AUTO },
    { 'appearance.theme': AUTO, 'appearance.themeLight': 'manuscript', 'appearance.themeDark': 'blueprint' },
    { 'appearance.theme': 'daylight', 'appearance.colors': { bg: '#101010', paper: '#fff', selection: '#11223344' } },
    { 'appearance.colors': { accent: '#1f3a5f', 'accent-ink': '#ffee00', ink: '#ABCDEF' }, 'appearance.accent': '#ff0000' },
  ];
  for (const overrides of cases) {
    for (const prefersDark of [true, false]) {
      const expected = resolveTheme(settingsWith(overrides), prefersDark).id;
      const early = boot(JSON.stringify(overrides), { prefersDark });
      // Where nothing was chosen the page keeps the theme it is written with, which is the default.
      assert.equal(early.theme ?? DEFAULT_THEME, expected, JSON.stringify(overrides));
      // The single colours are the ones the application will set: no colour is drawn first and then another.
      const later = customProperties(settingsWith(overrides));
      const single = Object.keys(overrides['appearance.colors'] ?? {}).map((name) => `--${name}`);
      assert.deepEqual(early.set, Object.fromEntries(single.map((name) => [name, later[name]])), JSON.stringify(overrides));
    }
  }
  assert.match(read('index.html'), new RegExp(`<html[^>]* data-theme="${DEFAULT_THEME}" data-pattern="${themeById(DEFAULT_THEME).pattern}"`));
  assert.ok(read('index.html').indexOf('src/boot.js') < read('index.html').indexOf('rel="stylesheet"'), 'boot.js comes before the page is styled');
});

test('the early script takes nothing from storage that is not a theme or a colour', () => {
  assert.deepEqual(boot('{not json').theme, undefined);
  assert.deepEqual(boot('null').theme, 'chalkboard');
  assert.deepEqual(boot('[]').theme, 'chalkboard');
  assert.deepEqual(boot('{}', { broken: true }).theme, undefined);
  assert.equal(boot(JSON.stringify({ 'appearance.theme': 'x" onload="alert(1)' })).theme, undefined);
  assert.equal(boot(JSON.stringify({ 'appearance.theme': 7 })).theme, undefined);
  const { set } = boot(JSON.stringify({
    'appearance.colors': { bg: '#101010', paper: 'url(https://example.com/x)', 'x;y': '#fff', ink: '#fffff', text: 5, line: '#1234567', rule: '#12' },
  }));
  assert.deepEqual(set, { '--bg': '#101010' }, 'a colour has three, four, six or eight digits');
  assert.deepEqual(boot(JSON.stringify({ 'appearance.colors': ['#fff'] })).set, {});
  assert.deepEqual(boot(JSON.stringify({ 'appearance.colors': 'bg' })).set, {});
});
