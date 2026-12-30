/* The note's Hebrew: the face that comes with the page, the fonts of the computer behind it,
 * and what the settings make of the two. The stylesheets are read as they are, and the font
 * is the file that is published. */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { HEBREW_INSTALLED } from '../../src/app/themes.js';
import { SCHEMA } from '../../src/core/settings-schema.js';
import { Settings } from '../../src/core/settings.js';
import { HEBREW_FACE, families, hebrewAhead, noteFonts } from '../../src/preview/fonts.js';

const at = (path) => new URL(`../../${path}`, import.meta.url);
const read = (path) => readFileSync(at(path), 'utf8');
const plain = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');

/* Every @font-face of a stylesheet, as { descriptor: value }. */
function faces(css) {
  return [...plain(css).matchAll(/@font-face\s*\{([^}]*)\}/g)].map(([, body]) => Object.fromEntries(
    body.split(';').map((line) => line.trim()).filter(Boolean).map((line) => {
      const colon = line.indexOf(':');
      return [line.slice(0, colon).trim(), line.slice(colon + 1).trim().replace(/\s+/g, ' ')];
    }),
  ));
}

const tokens = read('styles/tokens.css');
const own = faces(tokens).filter((face) => face['font-family'] === HEBREW_FACE);
const installed = faces(tokens).filter((face) => face['font-family'] !== HEBREW_FACE);
const LETTERS = 'U+0590-05FF, U+FB1D-FB4F';             // the fonts of the computer: Hebrew letters
const HEBREW_RANGE = 'U+0590-05FF, U+20AA, U+FB1D-FB4F';   // the page's own face: the sheqel sign as well

/* The files of the face that comes with the page: [path in the repository, where the stylesheet says it is]. */
const files = own.map((face) => {
  const url = /^url\("([^"]+)"\) format\("woff2"\)$/.exec(face.src)?.[1];
  assert.ok(url, `one file, a WOFF2, and no installed font before it: ${face.src}`);
  assert.match(url, /^\.\.\/vendor\/fonts\/[a-z0-9-]+\/[A-Za-z0-9-]+\.woff2$/, 'a path beside the stylesheet, into vendor/fonts');
  return [`styles/${url}`.replace('styles/../', ''), url];
});

test('a list of fonts is parted at its commas, and at no comma inside a name', () => {
  assert.deepEqual(families('Georgia, serif'), ['Georgia', 'serif']);
  assert.deepEqual(families(' "Foo, Bar" ,\'Baz, Qux\',serif '), ['"Foo, Bar"', "'Baz, Qux'", 'serif']);
  assert.deepEqual(families('"A\\"B, C", D'), ['"A\\"B, C"', 'D']);
  assert.deepEqual(families('A,, B,'), ['A', 'B']);
  assert.deepEqual(families(''), []);
  assert.deepEqual(families('  '), []);
});

test('the note\u2019s own list of fonts holds its Hebrew face, behind the fonts it names', () => {
  assert.equal(noteFonts(''), '');
  assert.equal(noteFonts('   '), '');
  assert.equal(noteFonts('Georgia, serif'), 'Georgia, var(--font-hebrew), serif');
  assert.equal(noteFonts('  "Times New Roman",Times,serif '), '"Times New Roman", Times, var(--font-hebrew), serif');
  assert.equal(noteFonts('Charter, UI-Serif, serif'), 'Charter, var(--font-hebrew), UI-Serif, serif');
  // A list that names no kind of font ends with whatever the browser has for all else: the face comes before that.
  assert.equal(noteFonts('Georgia'), 'Georgia, var(--font-hebrew)');
  assert.equal(noteFonts('"Palatino Linotype", Palatino'), '"Palatino Linotype", Palatino, var(--font-hebrew)');
  // A font that is called serif is a font, where it is written as a name.
  assert.equal(noteFonts('"serif"'), '"serif", var(--font-hebrew)');
  // The face is a book face: a list that asks for another kind keeps the system's Hebrew of that kind.
  assert.equal(noteFonts('Inter,sans-serif'), 'Inter, sans-serif');
  assert.equal(noteFonts('"Fira Code", monospace'), '"Fira Code", monospace');
  assert.equal(noteFonts('system-ui'), 'system-ui');
  assert.equal(noteFonts('Inter, sans-serif, serif'), 'Inter, sans-serif, serif');
  // Not a list at all.
  assert.equal(noteFonts(' inherit '), 'inherit');
  assert.equal(noteFonts('Unset'), 'Unset');
});

test('the face that comes with the page is asked for when a text has Hebrew, and once', async () => {
  const asked = [];
  const fonts = { load: (font, text) => { asked.push([font, text]); return Promise.resolve([]); } };
  const settings = new Settings({ schema: SCHEMA });
  const ahead = hebrewAhead(settings, fonts);
  ahead('');
  // Other scripts, and the signs the file has that are no script's: a hyphen, the two dots over a
  // letter written as a mark of its own, a circle for a mark to stand on, the marks that turn a line.
  ahead('Only English: $x^2 + \\alpha$, \u00e9, \u0416, \u4e2d, \u0627, co\u2010operate, nai\u0308ve, \u25cc\u0307, \u200e\u200f\u200c\u200d.');
  assert.deepEqual(asked, [], 'a note without Hebrew asks for nothing');
  ahead('Let $f$ be \u05e8\u05e6\u05d9\u05e4\u05d4.');
  assert.deepEqual(asked, [[`400 1em ${HEBREW_FACE}`, '\u05d0'], [`700 1em ${HEBREW_FACE}`, '\u05d0']]);
  ahead('\u05e2\u05d5\u05d3');
  assert.equal(asked.length, 2, 'once is enough');

  // What counts as Hebrew is what the face is declared for: the ends of its ranges, and nothing beside them.
  const ranges = HEBREW_RANGE.split(', ').map((range) => {
    const [, first, last = first] = /^U\+([0-9A-F]{4})(?:-([0-9A-F]{4}))?$/.exec(range);
    return [parseInt(first, 16), parseInt(last, 16)];
  });
  assert.equal(ranges.length, 3);
  for (const [first, last] of ranges) {
    for (const [code, wanted] of [[first, true], [last, true], [first - 1, false], [last + 1, false]]) {
      const seen = [];
      hebrewAhead(settings, { load: () => { seen.push(code); return Promise.resolve([]); } })(`x${String.fromCharCode(code)}y`);
      assert.equal(seen.length > 0, wanted, `U+${code.toString(16)}`);
    }
  }
});

test('nothing is asked for ahead where the settings want another font, or the page cannot be asked', async () => {
  const asked = [];
  const fonts = { load: (font) => { asked.push(font); return Promise.reject(new Error('offline')); } };
  const settings = new Settings({ schema: SCHEMA });
  const ahead = hebrewAhead(settings, fonts);
  settings.set('preview.hebrewFont', 'system');
  ahead('\u05e9\u05dc\u05d5\u05dd');
  assert.deepEqual(asked, [], 'the computer\u2019s own font: nothing is fetched');
  settings.reset('preview.hebrewFont');
  settings.set('preview.fontFamily', 'David, serif');
  ahead('\u05e9\u05dc\u05d5\u05dd');
  assert.deepEqual(asked, [], 'a list of one\u2019s own: the stylesheet fetches the file if a letter needs it');
  settings.reset('preview.fontFamily');
  ahead('\u05e9\u05dc\u05d5\u05dd');
  assert.equal(asked.length, 2, 'asked for once the settings want it');
  // A file that did not come is no error of the application: the stylesheet shows the next font of the list.
  await new Promise((done) => { setTimeout(done, 0); });
  // Outside a page (the tests, a worker) there is nobody to ask.
  assert.doesNotThrow(() => hebrewAhead(settings, undefined)('\u05e9\u05dc\u05d5\u05dd'));
  assert.doesNotThrow(() => hebrewAhead(settings)('\u05e9\u05dc\u05d5\u05dd'));
});

test('the setting is the page\u2019s own face or the computer\u2019s, and the page\u2019s unless it is changed', () => {
  const def = SCHEMA.find((entry) => entry.key === 'preview.hebrewFont');
  assert.deepEqual(def.options.map((option) => option.value), ['bundled', 'system']);
  assert.equal(def.default, 'bundled');
  assert.equal(SCHEMA.indexOf(def), SCHEMA.findIndex((entry) => entry.key === 'preview.fontFamily') + 1, 'beside the note\u2019s other fonts');
  assert.equal(def.asks, undefined, 'what it fetches is a file of the site itself');
  const settings = new Settings({ schema: SCHEMA });
  assert.equal(settings.set('preview.hebrewFont', 'google'), false);
  assert.equal(settings.get('preview.hebrewFont'), 'bundled');
});

test('the stylesheet declares the face for Hebrew alone, from a file of the site', () => {
  assert.ok(own.length >= 1, `${HEBREW_FACE} is declared`);
  const weights = [];
  for (const face of own) {
    assert.equal(face['unicode-range'], HEBREW_RANGE, 'Hebrew and nothing else: no other letter makes the browser fetch it');
    assert.equal(face['font-display'], 'swap', 'the letters are shown in the next font until the file is there');
    assert.equal(face['font-style'] ?? 'normal', 'normal');
    weights.push(face['font-weight']);
  }
  // Every weight the note is set in: one file that has them all, or a file for each.
  const covers = (weight) => weights.some((range) => {
    const [low, high = low] = range.split(' ').map(Number);
    return low <= weight && weight <= high;
  });
  assert.ok(covers(400) && covers(700), `the weights of the note: ${weights.join(' | ')}`);
  assert.equal(new Set(weights).size, weights.length);

  for (const [path] of files) {
    const bytes = readFileSync(at(path));
    assert.equal(bytes.subarray(0, 4).toString('latin1'), 'wOF2', `${path} is a WOFF2 file`);
    assert.ok(bytes.length < 40_000, `${path} is the Hebrew of the face and not all of it (${bytes.length} bytes)`);
  }
  // A visitor who writes no Hebrew fetches nothing: the page does not ask for the file on its own.
  assert.doesNotMatch(read('index.html'), /vendor\/fonts/);
  assert.match(read('index.html'), /font-src 'self'/, 'fonts come from the site itself and from nowhere else');
});

test('behind it are the fonts of the computer, for which nothing is fetched', () => {
  const families = [...new Set(installed.map((face) => face['font-family']))];
  assert.deepEqual(families, [HEBREW_INSTALLED, '"Lemma Hebrew Plain"']);
  for (const face of installed) {
    assert.equal(face['unicode-range'], LETTERS);
    assert.doesNotMatch(face.src, /url\(/, `${face['font-family']} is made of installed fonts`);
    assert.match(face.src, /^local\("[^"]+"\)(, local\("[^"]+"\))+$/);
  }
  const variable = (name) => new RegExp(`${name}:\\s*([^;]+);`).exec(plain(tokens))?.[1];
  // The note: the page's own face, then the computer's; both before the fonts that only happen to have Hebrew.
  assert.equal(variable('--font-hebrew'), `${HEBREW_FACE}, ${HEBREW_INSTALLED}`);
  const note = variable('--font-doc').split(', ');
  assert.equal(note[0], 'KaTeX_Main', 'the Latin of the note is the font of its formulas');
  assert.ok(note.indexOf('var(--font-hebrew)') > 0 && note.indexOf('var(--font-hebrew)') < note.indexOf('Georgia'), note.join(' | '));
  assert.ok(!note.includes(HEBREW_FACE) && !note.includes(HEBREW_INSTALLED), 'named through the variable alone, which the setting changes');
  // The source keeps the computer's plain face.
  assert.match(variable('--font-mono'), /"Lemma Hebrew Plain", monospace$/);
  assert.ok(!variable('--font-mono').includes(HEBREW_FACE));
  // Words in a formula (\text{...}) are set as the note's are.
  assert.match(plain(read('styles/document.css')), /\.katex \.text \{ font-family: KaTeX_Main, var\(--font-hebrew\), /);
  for (const sheet of ['styles/document.css', 'styles/base.css', 'styles/layout.css', 'styles/lessons.css']) {
    assert.ok(!plain(read(sheet)).includes('Lemma Hebrew'), `${sheet} names the face through the variable`);
  }
});

test('the font is published with its licence, and is the file that was chosen', () => {
  const licences = read('vendor/THIRD-PARTY-LICENSES.md');
  const vendoring = read('tools/vendor.mjs');
  const folders = new Set(files.map(([path]) => dirname(path)));
  assert.equal(folders.size, 1, 'one family');
  for (const folder of folders) {
    const beside = readdirSync(at(folder));
    assert.ok(beside.includes('OFL.txt'), `${folder} holds the licence of its font`);
    const licence = read(`${folder}/OFL.txt`);
    assert.match(licence, /^Copyright .+/m);
    assert.match(licence, /SIL OPEN FONT LICENSE Version 1\.1/);
    assert.ok(licences.includes(licence.trim()), 'and its text is with the other licences');
    // Every file of the folder is one the stylesheet fetches, or the licence: nothing rides along.
    assert.deepEqual(beside.sort(), [...files.map(([path]) => path.slice(folder.length + 1)), 'OFL.txt'].sort());
    // And each is, byte for byte, the file that was looked at when the font was chosen.
    for (const name of beside) {
      const hash = createHash('sha256').update(readFileSync(at(`${folder}/${name}`))).digest('hex');
      assert.ok(vendoring.includes(`sha256: '${hash}'`), `tools/vendor.mjs pins ${folder}/${name} as it is here (${hash})`);
    }
  }
  const readme = read('vendor/README.md');
  assert.match(readme, /## Bundled fonts/);
  for (const [path] of files) assert.ok(readme.includes(`\`${path.replace('vendor/', '')}\``), `vendor/README.md says where ${path} is from`);
  // What is published is the folder the stylesheet points into.
  const published = /const RUNTIME = \[([^\]]*)\]/.exec(read('tools/build-site.mjs'))[1];
  assert.match(published, /'vendor'/);
  assert.ok(existsSync(fileURLToPath(at(files[0][0]))));
});
