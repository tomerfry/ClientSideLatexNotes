/* The whole app, in a real browser.
 *
 * Serves the site the way GitHub Pages does (under /ClientSideLatexNotes/),
 * opens it in the Chrome or Edge that is installed, and checks the things no
 * unit test can: the Python engine boots in a worker, the note is typeset,
 * typing updates the preview, problems are marked, the preview leads back to
 * the source, suggestions open and are taken with the keyboard, notes are
 * kept, found, thrown away, exported and imported, two tabs do not undo each
 * other, a reload loses nothing, every setting can be changed, searched
 * for, put back and carried to another browser, the theme first of all, and
 * the palette finds a command, a note, a heading or a theme by a few letters,
 * a command can be given another key, and Emacs and Vim edit the source
 * with their own keys.
 *
 * The run is self-contained: the Python runtime comes from the `pyodide`
 * package installed next to this file instead of the CDN, and the test fails
 * if the page asks any other server for anything.
 *
 *   npm ci --prefix tests/e2e                    once
 *   node tests/e2e/browser.mjs                   the working tree
 *   node tests/e2e/browser.mjs --site _site      a built site (what CI checks)
 *   ... --channel chrome|msedge|chromium   --headed   --shots <dir>
 *   ... --grep <words>     only the steps with these words in their name
 *                          (for a step that stands on its own: most build on the ones before)
 */

import assert from 'node:assert/strict';
import { mkdir, readFile, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { chromium } from 'playwright-core';

const HERE = fileURLToPath(new URL('./', import.meta.url));
const ROOT = resolve(HERE, '../..');
const BASE = '/ClientSideLatexNotes/';
const BOOT_TIMEOUT = 180_000;
const STEP_TIMEOUT = 20_000;

const { values: args } = parseArgs({
  options: {
    site: { type: 'string', default: '.' },
    channel: { type: 'string', default: process.env.LEMMA_BROWSER || (process.platform === 'win32' ? 'msedge' : 'chrome') },
    headed: { type: 'boolean', default: false },
    shots: { type: 'string', default: '' },
    grep: { type: 'string', default: '' },
  },
});

/* ── a static server ──────────────────────────────────────────────────── */

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm', '.woff2': 'font/woff2', '.zip': 'application/zip', '.py': 'text/x-python; charset=utf-8',
  '.tex': 'text/plain; charset=utf-8', '.md': 'text/markdown; charset=utf-8', '.png': 'image/png',
};

function serve(mounts) {
  const server = createServer(async (request, response) => {
    try {
      const path = decodeURIComponent(new URL(request.url, 'http://x').pathname);
      const mount = mounts.find(([prefix]) => path.startsWith(prefix));
      if (!mount) throw new Error('outside every mount');
      const [prefix, directory] = mount;
      let file = resolve(directory, `.${sep}${path.slice(prefix.length)}`);
      if (file !== directory && !file.startsWith(directory + sep)) throw new Error('outside the directory');
      if ((await stat(file)).isDirectory()) file = join(file, 'index.html');
      const body = await readFile(file);
      response.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
      response.end(body);
    } catch {
      response.writeHead(404, { 'content-type': 'text/plain' });
      response.end('not found');
    }
  });
  return new Promise((done) => {
    server.listen(0, '127.0.0.1', () => done(server));
  });
}

/* ── helpers ──────────────────────────────────────────────────────────── */

async function until(read, accept, what, timeout = STEP_TIMEOUT) {
  const deadline = Date.now() + timeout;
  let value;
  for (;;) {
    value = await read();
    if (accept(value)) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}; last saw ${JSON.stringify(value)}`);
    await new Promise((wake) => { setTimeout(wake, 50); });
  }
}

const steps = [];
async function step(name, run) {
  if (args.grep && !name.includes(args.grep)) return;
  const started = Date.now();
  try {
    await run();
    steps.push(`  ok    ${name} (${Date.now() - started} ms)`);
  } catch (error) {
    steps.push(`  FAIL  ${name}\n        ${String(error.stack || error).split('\n').join('\n        ')}`);
    throw error;
  }
}

/* ── the run ──────────────────────────────────────────────────────────── */

const site = resolve(ROOT, args.site);
await stat(join(site, 'index.html'));
const server = await serve([[BASE, site], ['/pyodide/', join(HERE, 'node_modules', 'pyodide')]]);
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ channel: args.channel === 'chromium' ? undefined : args.channel, headless: !args.headed });
const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });

const complaints = [];
const elsewhere = new Set();
const askedFor = new WeakMap();   // of each browser: the files of the site it asked for, in the order it asked
/* The files of the face the site has for Hebrew, as its stylesheet names them. */
const hebrewFiles = [...(await readFile(join(site, 'styles', 'tokens.css'), 'utf8')).matchAll(/url\("\.\.\/(vendor\/fonts\/[^"]+)"\)/g)].map((match) => match[1]);
/** Watch what a browser context asks for, other servers above all, and use the local copy of the Python runtime in it. */
async function prepare(browserContext, before = null) {
  const paths = [];
  askedFor.set(browserContext, paths);
  browserContext.on('request', (request) => {
    const url = new URL(request.url());
    if (url.protocol.startsWith('http') && url.origin !== origin) elsewhere.add(url.origin);
    else if (url.pathname.startsWith(BASE)) paths.push(url.pathname.slice(BASE.length));
  });
  // Runs before the app's own scripts, on every load.
  await browserContext.addInitScript((pyodideUrl) => {
    const stored = JSON.parse(localStorage.getItem('lemma.settings') || '{}');
    localStorage.setItem('lemma.settings', JSON.stringify({ ...stored, 'engine.pyodideUrl': pyodideUrl }));
    // An error that is no exception (an observer that changed sizes while sizes were being told)
    // is an event of the window and nothing else. Said on the console, it is a complaint like any.
    addEventListener('error', (event) => {
      if (!event.error) console.error(`error event: ${event.message}`);
    });
  }, `${origin}/pyodide/`);
  if (before) await browserContext.addInitScript(before);
  return browserContext;
}
/** Collect what a page complains about. */
function listen(tab) {
  tab.on('pageerror', (error) => complaints.push(`uncaught: ${error.message}`));
  tab.on('console', (message) => {
    if (message.type() === 'error' || message.type() === 'warning') complaints.push(`console ${message.type()}: ${message.text()}`);
  });
  tab.on('response', (response) => {
    if (response.status() >= 400) complaints.push(`${response.status()} ${response.url()}`);
  });
  return tab;
}
await prepare(context);
const page = listen(await context.newPage());

/* A key as a keyboard sends it: the key goes down, and what it types arrives as an event of its
 * own, at whatever has the focus by then. The driver's press() makes one event of the two, so it
 * cannot show a key that is typed into the place it has just led to. */
const wire = await context.newCDPSession(page);
const CTRL = 2;
const SHIFT = 8;
async function keyboardKey(key, code, keyCode, { text = '', modifiers = 0 } = {}) {
  const event = { key, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode, modifiers };
  await wire.send('Input.dispatchKeyEvent', { ...event, type: 'rawKeyDown' });
  if (text) await wire.send('Input.dispatchKeyEvent', { ...event, type: 'char', text, unmodifiedText: text });
  await wire.send('Input.dispatchKeyEvent', { ...event, type: 'keyUp' });
}
const keyboardEnter = () => keyboardKey('Enter', 'Enter', 13, { text: '\r' });
const inEditor = () => page.evaluate(() => document.activeElement.closest('.cm-editor') !== null);
const inNotesSearch = () => page.evaluate(() => document.activeElement.classList.contains('notes-search'));

const note = page.locator('.preview-host .doc');             // locators see into the shadow root
const status = (id) => page.locator(`#status-${id}`).innerText();
const lemma = (read) => page.evaluate(`(${read})(globalThis.lemma)`);
const engineReady = () => until(() => status('engine'), (text) => /Engine ready/.test(text), 'the engine to start', BOOT_TIMEOUT);
const engineReadyIn = (tab) => until(() => tab.locator('#status-engine').innerText(), (text) => /Engine ready/.test(text), 'the engine to start', BOOT_TIMEOUT);
const settled = () => until(
  () => lemma((app) => !app.compiler.stale && !app.preview.busy && app.compiler.shown !== null),
  Boolean, 'the preview to catch up',
);
const replaceText = (text) => page.evaluate((next) => {
  const { view } = globalThis.lemma.editor;
  view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: next } });
}, text);
let shot = 0;
const picture = async (name) => {
  if (!args.shots) return;
  await mkdir(resolve(ROOT, args.shots), { recursive: true });
  // What slides or fades in is shown where it ends up.
  await page.evaluate(() => Promise.all(document.getAnimations()
    .filter((animation) => animation.effect?.getComputedTiming().iterations !== Infinity)
    .map((animation) => animation.finished.catch(() => {}))));
  shot += 1;
  await page.screenshot({ path: join(resolve(ROOT, args.shots), `${String(shot).padStart(2, '0')}-${name}.png`) });
};

let failed = false;
try {
  await step('the page loads and the Python engine starts in its worker', async () => {
    await page.goto(origin + BASE);
    const text = await engineReady();
    assert.match(text, /Python 3\.\d+/);
    assert.match(await page.title(), /Lemma/);
  });

  await step('the welcome note is typeset without a problem', async () => {
    await settled();
    assert.match(await note.locator('.doc-title').innerText(), /Welcome to Lemma/);
    assert.ok(await note.locator('.katex').count() >= 20, 'formulas are typeset');
    assert.equal(await note.locator('.tex:not(.tex-done)').count(), 0, 'no formula is left as source');
    assert.equal(await note.locator('.tex-failed').count(), 0);
    assert.equal(await note.locator('.sec').count(), 6);
    assert.match(await status('problems'), /No problems/);
    assert.match(await status('counts'), /\d+ words/);
    // KaTeX's fonts are served by the site and used: the note must not fall back to a system font
    const fonts = await page.evaluate(() => [...document.fonts].filter((font) => font.status === 'loaded').map((font) => font.family.replace(/["']/g, '')));
    assert.ok(fonts.includes('KaTeX_Main') && fonts.includes('KaTeX_Math'), `the KaTeX fonts loaded (${fonts.join(', ')})`);
    await picture('welcome');
  });

  await step('typing updates the preview, and the editor closes what is opened', async () => {
    const before = await note.locator('.katex').count();
    await page.locator('.cm-content').click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type('\n\nTyped by the test: $a^{2} + b^{2} = c^{2}$ and \\(x\\) too.', { delay: 5 });
    await note.getByText('Typed by the test').waitFor({ timeout: STEP_TIMEOUT });
    await settled();
    const last = await lemma((app) => app.editor.text.split('\n').pop());
    assert.equal(last, 'Typed by the test: $a^{2} + b^{2} = c^{2}$ and \\(x\\) too.');
    assert.equal(await note.locator('.katex').count(), before + 2);
    assert.match(await status('problems'), /No problems/);
  });

  await step('a mistake is marked in the editor, counted, and shown in place', async () => {
    const clean = await lemma((app) => app.editor.text.length);
    await page.keyboard.type(' \\nosuchcommand $\\alhpa + \\frac{1}', { delay: 5 });
    await page.locator('.cm-lintRange-warning').first().waitFor({ timeout: STEP_TIMEOUT });
    await page.locator('.cm-lintRange-error').first().waitFor({ timeout: STEP_TIMEOUT });
    await settled();
    const problems = await page.locator('.cm-lintRange').allInnerTexts();
    assert.ok(problems.some((text) => text.includes('\\nosuchcommand')), JSON.stringify(problems));
    assert.ok(problems.some((text) => text.includes('\\alhpa')), JSON.stringify(problems));
    assert.equal(await note.locator('.tex-unknown').count(), 1);
    assert.equal(await note.locator('.tex-failed').count(), 1);
    assert.match(await status('problems'), /1[\s\S]*2/);       // one error, two warnings
    await picture('problems');
    // taking the mistakes out again clears them
    await page.evaluate((from) => {
      const { view } = globalThis.lemma.editor;
      view.dispatch({ changes: { from, to: view.state.doc.length }, selection: { anchor: from } });
    }, clean);
    await until(() => status('problems'), (text) => /No problems/.test(text), 'the problems to clear');
    assert.equal(await page.locator('.cm-lintRange').count(), 0);
    assert.match(await lemma((app) => app.editor.text), /and \\\(x\\\) too\.$/);
  });

  await step('a problem in a heading is reported once, though the contents quote the heading', async () => {
    const kept = await lemma((app) => app.editor.text);
    await replaceText('Some words first.\n\n\\tableofcontents\n\\section{Limits of $\\frac{1}$}\nText $x$.\n');
    await until(() => note.locator('.tex-failed').count(), (count) => count === 2, 'the heading and its copy to be shown as broken');
    await settled();
    assert.equal(await page.locator('.cm-lintRange').count(), 1);
    assert.match(await status('problems'), /^\s*1\s*$/);
    const marked = await lemma((app) => {
      const range = document.querySelector('.cm-lintRange');
      return app.editor.view.state.doc.lineAt(app.editor.view.posAtDOM(range)).text;
    });
    assert.equal(marked, '\\section{Limits of $\\frac{1}$}');
    await replaceText(kept);
    await until(() => status('problems'), (text) => /No problems/.test(text), 'the problems to clear');
  });

  await step('a definition that multiplies its argument stalls neither the engine nor the page', async () => {
    const kept = await lemma((app) => app.editor.text);
    const started = Date.now();
    await replaceText([
      '\\newcommand{\\a}[1]{\\a{#1#1}}',
      'In the text: \\a{xx}', '',
      'In a formula: $\\a{xx}$, and defined in one: $\\def\\b#1{\\b{#1#1}}\\b{yy}$.', '',
      'Still here: $1 + 1 = 2$.', '',
    ].join('\n'));
    await note.getByText('Still here').waitFor({ timeout: STEP_TIMEOUT });
    await until(() => note.locator('.tex-failed').count(), (count) => count === 2, 'both formulas to be given up on');
    await settled();
    assert.ok(Date.now() - started < 10_000, `it took ${Date.now() - started} ms`);
    assert.equal(await note.locator('.katex').count(), 1, 'the formula after them is typeset');
    assert.match(await status('problems'), /^\s*3\s*$/);       // once by the engine, twice by the math renderer
    const messages = await page.locator('.cm-lintRange').count();
    assert.ok(messages >= 3, `three places are marked (${messages})`);
    await replaceText(kept);
    await until(() => status('problems'), (text) => /No problems/.test(text), 'the problems to clear');
  });

  await step('what is written against a formula stays on its line, and a long formula still breaks', async () => {
    const kept = await lemma((app) => app.editor.text);
    await replaceText([
      'Suppose $p_1, \\dots, p_k$ were all of them and let $N = p_1 p_2 \\cdots p_k + 1$. No $p_i$ divides $N$, yet ($a + b = c$) holds for the $n$-th term and for~$x = y + z$; see $f$:$g$.', '',
      'Alone $q$ stands here, and \\mbox{$a = b + c$.} stays whole, as noted for $w$\\footnote{A note.}.', '',
      '\\begin{enumerate}\\item[$k = 1$.] first \\item then $u = v$, and so on.\\end{enumerate}', '',
    ].join('\n'));
    await note.getByText('stays whole').waitFor({ timeout: STEP_TIMEOUT });
    await settled();
    const found = await page.evaluate(() => {
      const doc = document.querySelector('.preview-host').shadowRoot.querySelector('.doc');
      const para = doc.querySelector('p');
      const tex = (node) => node.querySelector('annotation').textContent;
      const parts = (formula) => [...formula.querySelectorAll('.katex-html > .katex-base')];
      const formula = (node) => node.nodeType === 1 && node.matches('.tex');
      const words = [...doc.querySelectorAll('.tex-word')].map((word) => [...word.childNodes].map((node) => (node.nodeType === 3 ? node.data : formula(node) ? `$${tex(node)}$` : `<${node.textContent}>`)).join(''));
      // Every character written against a formula, and the part of the formula it is written against.
      const pairs = [];
      for (const word of para.querySelectorAll('.tex-word')) {
        const nodes = [...word.childNodes];
        nodes.forEach((node, index) => {
          if (node.nodeType !== 3) return;
          const before = nodes[index - 1];
          const after = nodes[index + 1];
          if (before && formula(before)) pairs.push({ text: node, at: 0, part: parts(before).pop(), follows: true });
          if (after && formula(after)) pairs.push({ text: node, at: node.data.length - 1, part: parts(after)[0], follows: false });
        });
      }
      const long = [...para.querySelectorAll('.tex')].find((formula) => parts(formula).length === 3);
      let parted = 0;
      let broken = 0;
      for (let width = 150; width <= 900; width += 1) {
        para.style.width = `${width}px`;
        for (const { text, at, part, follows } of pairs) {
          const range = document.createRange();
          range.setStart(text, at);
          range.setEnd(text, at + 1);
          const mark = range.getBoundingClientRect();
          const box = part.getBoundingClientRect();
          if (follows ? mark.top > box.bottom - 4 : box.top > mark.bottom - 4) parted += 1;
        }
        const boxes = parts(long).map((part) => part.getBoundingClientRect());
        if (boxes[2].top > boxes[0].bottom - 4) broken += 1;
      }
      para.style.width = '';
      // The number of a footnote, written against a formula: it does not begin a line either.
      const number = doc.querySelector('.fn-ref');
      const noted = number.previousSibling;
      let numberParted = 0;
      for (let width = 150; width <= 900; width += 1) {
        number.closest('p').style.width = `${width}px`;
        if (number.getBoundingClientRect().top > parts(noted).pop().getBoundingClientRect().bottom - 4) numberParted += 1;
      }
      number.closest('p').style.width = '';
      return {
        words, pairs: pairs.length, parted, broken, numberParted,
        marked: [...doc.querySelectorAll('.tex')].map((formula) => `${tex(formula)}: ${formula.querySelectorAll('wbr').length}`),
        whole: [doc.querySelector('.nowrap'), doc.querySelector('.item-label')].map((kept) => kept.querySelectorAll('.tex-word, wbr').length),
      };
    });
    assert.deepEqual(found.words, [
      '$N = p_1 p_2 \\cdots p_k + 1$.', '$N$,', '($a + b = c$)', '$n$-th', 'for\u00a0$x = y + z$;', '$f$:$g$.', '$w$<1>.', '$u = v$,',
    ]);
    assert.equal(found.pairs, 10);
    assert.equal(found.parted, 0, 'at no width does a line end between a formula and what is written against it');
    assert.equal(found.numberParted, 0, 'nor between a formula and the number of its footnote');
    assert.ok(found.broken > 50, `a formula kept with its full stop still breaks after a relation or an operator (${found.broken} widths)`);
    // The places a formula may break are marked where it is kept with something, and only there:
    // \mbox{...} and the label of an item are on one line already, and stay so.
    assert.deepEqual(found.marked, [
      'p_1, \\dots, p_k: 0', 'N = p_1 p_2 \\cdots p_k + 1: 2', 'p_i: 0', 'N: 0', 'a + b = c: 2', 'n: 0', 'x = y + z: 2', 'f: 0', 'g: 0',
      'q: 0', 'a = b + c: 0', 'w: 0', 'k = 1: 0', 'u = v: 1',
    ]);
    assert.deepEqual(found.whole, [0, 0]);
    assert.match(await status('problems'), /No problems/);
    // A word beside a formula is still found from the page.
    const word = await page.evaluate(() => {
      const para = document.querySelector('.preview-host').shadowRoot.querySelector('.doc p');
      const walker = document.createTreeWalker(para, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const at = node.data.indexOf('divides');
        if (at === -1 || node.parentElement.closest('.tex')) continue;
        const range = document.createRange();
        range.setStart(node, at);
        range.setEnd(node, at + 'divides'.length);
        const box = range.getBoundingClientRect();
        return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
      }
      return null;
    });
    await page.mouse.dblclick(word.x, word.y);
    await until(() => lemma((app) => app.editor.view.state.sliceDoc(app.editor.cursor - 8, app.editor.cursor + 8)), (text) => text.includes('divides'), 'the cursor to reach the word');
    await replaceText(kept);
    await until(() => status('problems'), (text) => /No problems/.test(text), 'the problems to clear');
  });

  await step('a line with \\hfill is a row of its sides, and keeps the spaces between its words and formulas', async () => {
    const kept = await lemma((app) => app.editor.text);
    await replaceText([
      'Solve $s^2 = 1$ for \\textbf{real} $s$. \\hfill (5 points)', '',
      'left \\hfill middle \\hfill right', '',
      '\\textbf{Math 101} \\hfill Homework 3\\\\ Name \\hfill Friday', '',
      '\\begin{description}\\item[Name] what it is. \\hfill p. 12\\end{description}', '',
    ].join('\n'));
    await note.getByText('5 points').waitFor({ timeout: STEP_TIMEOUT });
    await note.getByText('Friday').waitFor({ timeout: STEP_TIMEOUT });
    await note.getByText('p. 12').waitFor({ timeout: STEP_TIMEOUT });
    await settled();
    const found = await page.evaluate(() => {
      const doc = document.querySelector('.preview-host').shadowRoot.querySelector('.doc');
      const [filled, three, head, named] = doc.querySelectorAll('p');
      const box = (element) => element.getBoundingClientRect();
      const off = (distance) => Math.round(Math.abs(distance));
      // Where a character of a text begins or ends on the page.
      const edge = (text, at, side) => {
        const range = document.createRange();
        range.setStart(text, at);
        range.setEnd(text, at + 1);
        return range.getBoundingClientRect()[side];
      };
      // Where the words of an element end: not where its box does, if they are moved in it.
      const ends = (element) => {
        const range = document.createRange();
        range.selectNodeContents(element);
        return Math.max(...[...range.getClientRects()].map((rect) => rect.right));
      };
      const sides = (element) => [...element.querySelectorAll('.side')];
      const [first, second] = filled.querySelectorAll('.tex');
      const strong = filled.querySelector('strong');
      const solve = first.previousSibling;      // "Solve "
      const forReal = first.nextSibling;        // " for "
      const thirds = sides(three).map(box);
      const rows = [...head.querySelectorAll('.row')];
      return {
        display: getComputedStyle(filled.querySelector('.row')).display,
        sides: sides(filled).map((side) => side.textContent.replace(/\s+/g, ' ').trim().slice(0, 5)),
        // Between "Solve" and the formula, the formula and "for", "for" and "real", "real" and the formula.
        gaps: [
          box(first).left - edge(solve, solve.data.trimEnd().length - 1, 'right'),
          edge(forReal, 1, 'left') - box(first).right,
          box(strong).left - edge(forReal, forReal.data.trimEnd().length - 1, 'right'),
          box(second).left - box(strong).right,
        ].map((gap) => Math.round(gap * 10) / 10),
        oneLine: box(sides(filled)[1]).top < box(sides(filled)[0]).bottom,
        // What follows the fill ends at the margin: in a paragraph, and in an item of a description,
        // whose first line hangs out by an indent that is not the last side's.
        fromTheMargin: [filled, named].map((para) => off(box(para).right - ends(sides(para).pop()))),
        // Of three sides the first is at one margin and the last at the other, and the two fills are equal.
        three: [thirds[0].left - box(three).left, box(three).right - thirds[2].right, (thirds[1].left - thirds[0].right) - (thirds[2].left - thirds[1].right)].map(off),
        // Two lines, each from margin to margin, the second under the first.
        head: rows.map((row) => [off(box(sides(row)[0]).left - box(head).left), off(box(head).right - ends(sides(row)[1]))]),
        under: rows.length === 2 && box(rows[1]).top >= box(rows[0]).bottom - 1 && box(rows[1]).top < box(rows[0]).bottom + 4,
      };
    });
    assert.deepEqual([found.display, found.sides, found.oneLine], ['flex', ['Solve', '(5 po'], true]);
    // Each word, formula and emphasised word was a piece of the row, and a piece loses the space at its ends.
    assert.ok(found.gaps.every((gap) => gap > 2 && gap < 12), `a space stands between the words and the formulas (${found.gaps.join(', ')} px)`);
    assert.deepEqual(found.fromTheMargin, [0, 0], 'what follows \\hfill ends at the margin, in a paragraph and in a description');
    assert.ok(found.three.every((distance) => distance <= 1), `two fills share the room between three sides (${found.three.join(', ')} px off)`);
    assert.deepEqual([found.head, found.under], [[[0, 0], [0, 0]], true], 'a line ended by \\\\ is a row of its own, with no empty line after it');
    assert.match(await status('problems'), /No problems/);
    await replaceText(kept);
    await until(() => status('problems'), (text) => /No problems/.test(text), 'the problems to clear');
  });

  await step('the end-of-proof mark stays inside its proof, beside the last line or under it', async () => {
    const kept = await lemma((app) => app.editor.text);
    await replaceText([
      '\\begin{proof}Suppose the claim fails for some point of the space and take the least such point of them.\\end{proof}', '',
      'The paragraph that follows the proof has words enough to reach the far margin on its first line, and then some more of them.', '',
      '\\begin{proof}It is enough to see that \\[ a^2 + b^2 = c^2. \\]\\end{proof}', '',
      'The paragraph that follows the second proof has words enough to reach the far margin on its first line, and more.', '',
    ].join('\n'));
    await note.getByText('second proof').waitFor({ timeout: STEP_TIMEOUT });
    await settled();
    const found = await page.evaluate(() => {
      const doc = document.querySelector('.preview-host').shadowRoot.querySelector('.doc');
      const box = (element) => element.getBoundingClientRect();
      // Where the lowest line of a proof's words ends, its mark aside.
      const lowest = (proof, mark) => {
        let bottom = -Infinity;
        const walker = document.createTreeWalker(proof, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          if (mark.contains(node) || node.data.trim() === '' || node.parentElement.closest('.katex-mathml')) continue;
          const range = document.createRange();
          range.selectNodeContents(node);
          for (const rect of range.getClientRects()) bottom = Math.max(bottom, rect.bottom);
        }
        return bottom;
      };
      const marks = [...doc.querySelectorAll('.qed')];
      const seen = marks.map(() => ({ beside: 0, under: 0, outside: 0, over: 0 }));
      for (let width = 200; width <= 700; width += 1) {
        doc.style.width = `${width}px`;
        marks.forEach((mark, index) => {
          const proof = mark.closest('.proof');
          const at = box(mark);
          seen[index][at.top >= lowest(proof, mark) - 8 ? 'under' : 'beside'] += 1;
          if (at.bottom > box(proof).bottom + 1) seen[index].outside += 1;
          if (at.bottom > box(proof.nextElementSibling).top + 1) seen[index].over += 1;
        });
      }
      doc.style.width = '';
      return seen;
    });
    // After words the mark is beside them where the line has room for it, and under them where it has not.
    assert.ok(found[0].beside > 300 && found[0].under > 10, `beside the last line at ${found[0].beside} widths, under it at ${found[0].under}`);
    // After a displayed formula it is always under.
    assert.deepEqual([found[1].beside, found[1].under], [0, 501]);
    // Left to itself, a mark under the last line hung out below the proof and shortened the line that follows.
    assert.deepEqual(found.map(({ outside, over }) => [outside, over]), [[0, 0], [0, 0]], 'at no width does the mark leave its proof, or reach what follows it');
    assert.match(await status('problems'), /No problems/);
    await replaceText(kept);
    await until(() => status('problems'), (text) => /No problems/.test(text), 'the problems to clear');
  });

  await step('a double click in the preview leads to the source', async () => {
    await note.locator('.sec', { hasText: 'Structure' }).dblclick();
    const line = await until(
      () => lemma((app) => app.editor.view.state.doc.lineAt(app.editor.cursor).text),
      (text) => text.includes('\\section{Structure}'), 'the cursor to reach the heading',
    );
    assert.equal(line, '\\section{Structure}');
    assert.ok(await lemma((app) => app.editor.view.hasFocus), 'the editor has the focus');
    // ...and the cursor leads the preview: the block being edited is marked
    await until(() => note.locator('.editing').innerText(), (text) => /Structure/.test(text), 'the heading to be marked as the block being edited');
  });

  await step('the panes can be switched and resized', async () => {
    await page.getByRole('button', { name: 'Preview only' }).click();
    assert.equal(await page.locator('#pane-editor').isVisible(), false);
    assert.equal(await page.locator('#pane-preview').isVisible(), true);
    await page.getByRole('button', { name: 'Editor only' }).click();
    assert.equal(await page.locator('#pane-preview').isVisible(), false);
    await page.getByRole('button', { name: 'Editor and preview' }).click();
    assert.equal(await page.locator('#pane-editor').isVisible(), true);

    const splitter = page.getByRole('separator');
    await splitter.focus();
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('ArrowLeft');
    assert.equal(await lemma((app) => app.settings.get('layout.split')), 46);
    // As far as it goes: not to where a pane is too narrow to use.
    await page.keyboard.press('Home');
    const narrowest = await page.locator('#pane-editor').evaluate((pane) => pane.getBoundingClientRect().width);
    assert.ok(narrowest >= 200 && narrowest < 210, `the editor is ${narrowest}px wide`);
    assert.equal(await splitter.getAttribute('aria-valuenow'), await splitter.getAttribute('aria-valuemin'));
    await page.keyboard.press('End');
    const widest = await page.locator('#pane-preview').evaluate((pane) => pane.getBoundingClientRect().width);
    assert.ok(widest >= 200 && widest < 210, `the preview is ${widest}px wide`);
    await splitter.dblclick();
    assert.equal(await lemma((app) => app.settings.get('layout.split')), 50);
  });

  /* ── suggestions and the editor's reflexes ──────────────────────────── */

  const suggestions = page.locator('.cm-tooltip-autocomplete');
  const sourceText = () => lemma((app) => app.editor.text);
  const selectedText = () => lemma((app) => {
    const { from, to } = app.editor.view.state.selection.main;
    return app.editor.view.state.sliceDoc(from, to);
  });
  /** Wait until `label` is the suggestion that Enter would take. */
  const suggested = async (label) => {
    await until(
      () => page.evaluate(() => document.querySelector(
        '.cm-tooltip-autocomplete:not(.cm-tooltip-autocomplete-disabled) li[aria-selected] .cm-completionLabel',
      )?.textContent ?? null),
      (text) => text === label, `${label} to be suggested`,
    );
    await page.waitForTimeout(150);        // a list that has just opened ignores the keyboard for a moment
  };
  const startNote = async (text) => {
    await replaceText(text);
    await page.locator('.cm-content').click();
    await page.keyboard.press('Control+End');
  };
  let kept = '';

  await step('a command is suggested as it is typed, with its symbol and what it means', async () => {
    kept = await sourceText();
    await startNote('');
    await page.keyboard.type('$\\al', { delay: 30 });
    await suggested('\\alpha');
    assert.equal(await suggestions.locator('li').first().locator('.cm-lemma-glyph .katex').count(), 1, 'its symbol is typeset beside it');
    await until(
      () => page.evaluate(() => document.querySelector('.cm-completionInfo')?.textContent ?? ''),
      (text) => /Greek letter alpha/.test(text), 'the explanation of the suggestion',
    );
    await picture('suggestions');
    await page.keyboard.press('Enter');
    assert.equal(await sourceText(), '$\\alpha$');
    await until(() => suggestions.count(), (count) => count === 0, 'the list to close');
  });

  await step('a command that takes arguments comes with places to fill in, and Tab moves between them', async () => {
    await page.keyboard.type(' + \\fra', { delay: 30 });
    await suggested('\\frac');
    await page.keyboard.press('Tab');
    assert.equal(await sourceText(), '$\\alpha + \\frac{numerator}{denominator}$');
    assert.equal(await selectedText(), 'numerator');
    await page.keyboard.type('a');
    await page.keyboard.press('Tab');
    assert.equal(await selectedText(), 'denominator');
    await page.keyboard.type('b');
    await page.keyboard.press('Tab');
    await page.keyboard.type(' = c', { delay: 30 });
    assert.equal(await sourceText(), '$\\alpha + \\frac{a}{b} = c$');
  });

  await step('in a formula -> becomes \\to, and Backspace takes that back', async () => {
    await page.keyboard.type(' ->', { delay: 30 });
    assert.equal(await sourceText(), '$\\alpha + \\frac{a}{b} = c \\to $');
    await page.keyboard.press('Backspace');
    assert.equal(await sourceText(), '$\\alpha + \\frac{a}{b} = c ->$');
    await page.keyboard.press('End');
    await page.keyboard.type(' and so a -> b', { delay: 30 });
    assert.equal(await sourceText(), '$\\alpha + \\frac{a}{b} = c ->$ and so a -> b', 'in text it is left alone');
  });

  await step('an environment is offered by name and comes whole', async () => {
    await page.keyboard.type('\n\n\\begin{ali', { delay: 30 });
    await suggested('align');
    await page.keyboard.press('Enter');
    assert.match(await sourceText(), /\n\n\\begin\{align\}\n {2} &= \n\\end\{align\}$/);
    await page.keyboard.type('x');
    await page.keyboard.press('Tab');
    await page.keyboard.type('y');
    await page.keyboard.press('Tab');
    assert.match(await sourceText(), /\n\n\\begin\{align\}\n {2}x &= y\n\\end\{align\}$/);
    assert.equal(await lemma((app) => app.editor.cursor), (await sourceText()).length, 'the last Tab leaves the environment');
    await until(() => note.locator('.katex-display').count(), (count) => count === 1, 'the new formula to be typeset');
  });

  await step('Enter after \\begin{...} closes the environment, and a list goes on by itself', async () => {
    await page.keyboard.type('\n\n\\begin{proof}', { delay: 30 });
    await page.keyboard.press('Enter');
    await page.keyboard.type('Done.', { delay: 30 });
    assert.match(await sourceText(), /\n\n\\begin\{proof\}\n {2}Done\.\n\\end\{proof\}$/);
    await page.keyboard.press('Control+End');
    await page.keyboard.type('\n\n\\begin{itemize}', { delay: 30 });
    await page.keyboard.press('Enter');
    await page.keyboard.type('one', { delay: 30 });
    await page.keyboard.press('Enter');
    await page.keyboard.type('two', { delay: 30 });
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');                 // an empty item ends the list
    await page.keyboard.type(' After.', { delay: 30 });
    assert.match(await sourceText(), /\n\n\\begin\{itemize\}\n {2}\\item one\n {2}\\item two\n\\end\{itemize\} After\.$/);
    await until(() => status('problems'), (text) => /No problems/.test(text), 'the note to compile cleanly');
  });

  await step('a label is offered where it is referred to, with the formula it names', async () => {
    await startNote('\\begin{equation}\\label{eq:sum}\n  1 + 1 = 2\n\\end{equation}\n\nSee ');
    await settled();                                    // the numbers of labels come from the last compilation
    await page.keyboard.type('\\ref', { delay: 30 });
    await suggested('\\ref');
    await page.keyboard.press('Enter');
    assert.match(await sourceText(), /\nSee \\ref\{\}$/);
    await suggested('eq:sum');                          // the list opens again, now with the labels
    assert.match(await suggestions.locator('li').first().innerText(), /\(1\)/);
    await until(() => page.evaluate(() => document.querySelector('.cm-completionInfo .katex') !== null), Boolean, 'the formula the label names');
    await picture('labels');
    await page.keyboard.press('Enter');
    assert.match(await sourceText(), /\nSee \\ref\{eq:sum\}$/);
    assert.equal(await lemma((app) => app.editor.cursor), (await sourceText()).length, 'the cursor has left the braces');
  });

  const cursorTo = (needle, offset = 0) => page.evaluate(([text, by]) => {
    const { editor } = globalThis.lemma;
    editor.view.dispatch({ selection: { anchor: editor.text.indexOf(text) + by } });
    editor.view.focus();
  }, [needle, offset]);
  const closed = () => until(() => suggestions.count(), (count) => count === 0, 'the list to close');

  await step('a template chosen inside a field of another keeps the places of both', async () => {
    await startNote('');
    await page.keyboard.type('$\\fra', { delay: 30 });
    await suggested('\\frac');
    await page.keyboard.press('Tab');
    await page.keyboard.type('\\sqr', { delay: 30 });
    await suggested('\\sqrt');
    await page.keyboard.press('Tab');
    assert.equal(await sourceText(), '$\\frac{\\sqrt{radicand}}{denominator}$');
    assert.equal(await selectedText(), 'radicand');
    await page.keyboard.type('2');
    await page.keyboard.press('Tab');                   // out of the root, and still in the numerator
    await page.keyboard.type('+1', { delay: 30 });
    await page.keyboard.press('Tab');
    assert.equal(await selectedText(), 'denominator', 'the fraction has not forgotten its second place');
    await page.keyboard.type('\\alpha', { delay: 30 });
    await suggested('\\alpha');                         // typed in full: Tab is not spent on the list
    await page.keyboard.press('Tab');
    await page.keyboard.type('!');
    assert.equal(await sourceText(), '$\\frac{\\sqrt{2}+1}{\\alpha}!$');
  });

  await step('Enter leaves what is typed in full as it is', async () => {
    await startNote('');
    await page.keyboard.type('\\indent', { delay: 30 });
    await suggested('\\noindent');                      // the engine knows \indent but only suggests its look-alike
    await page.keyboard.press('Enter');
    await page.keyboard.type('\\usepackage{amsmath', { delay: 30 });
    await suggested('amsmath');
    await page.keyboard.press('Enter');                 // a name that is complete: out of the braces
    await page.keyboard.type(' % ok', { delay: 30 });
    assert.equal(await sourceText(), '\\indent\n\\usepackage{amsmath} % ok');

    await startNote('\\begin{itemize}\n  \n\\end{itemize}');
    await cursorTo('\n\\end', 0);
    await page.keyboard.type('\\item', { delay: 30 });
    await suggested('\\item');
    await page.keyboard.press('Enter');                 // a line break, and the item that was typed stays
    await closed();
    assert.match(await sourceText(), /^\\begin\{itemize\}\n {2}\\item\n *\n\\end\{itemize\}$/);

    await page.evaluate(() => globalThis.lemma.settings.set('completion.snippets', false));
    await startNote('See ');
    await page.keyboard.type('\\re', { delay: 30 });
    await suggested('\\ref');
    await page.keyboard.press('Enter');
    assert.equal(await sourceText(), 'See \\ref');
    await page.waitForTimeout(700);
    assert.equal(await suggestions.count(), 0, 'without its braces there is no list to open again');
    await page.evaluate(() => globalThis.lemma.settings.reset('completion.snippets'));
  });

  await step('a name chosen in front of words leaves the words alone', async () => {
    await startNote('\\begin{equation}\\label{eq:sum}\n  1 + 1 = 2\n\\end{equation}\n\nSee the sum.');
    await settled();
    await cursorTo('the sum');
    await page.keyboard.type('\\ref{', { delay: 30 });
    await suggested('eq:sum');
    await page.keyboard.press('Enter');
    assert.match(await sourceText(), /\nSee \\ref\{eq:sumthe sum\.$/, 'nothing closes that brace yet: what follows is not a name');
    await page.keyboard.type('} ');
    assert.match(await sourceText(), /\nSee \\ref\{eq:sum\} the sum\.$/);
  });

  await step('lists: the item Enter started goes on the next Enter, and what a line leaves open is not an item', async () => {
    await startNote('\\begin{description}\n  \\item[A] first\n\\end{description}');
    await cursorTo('first', 5);
    await page.keyboard.press('Enter');
    assert.match(await sourceText(), /\n {2}\\item\[A\] first\n {2}\\item\[\] \n\\end/);
    await page.keyboard.press('Enter');                 // the item it started is taken away whole, and the list is left
    await page.keyboard.type(' After.', { delay: 30 });
    assert.equal(await sourceText(), '\\begin{description}\n  \\item[A] first\n\\end{description} After.');

    await startNote('\\begin{itemize}\n  \\item one \\end{itemize}');
    await page.keyboard.press('Enter');
    await page.keyboard.type('After.', { delay: 30 });
    assert.match(await sourceText(), /\\item one \\end\{itemize\}\n *After\.$/, 'the list ended on that line');
  });

  await step('an \\end or a \\right that is typed out is taken as typed', async () => {
    await startNote('\\begin{align}\n  \\begin{aligned}\n    x\n');
    await page.keyboard.type('\\end{aligned}', { delay: 30 });
    await page.keyboard.press('Escape');
    assert.match(await sourceText(), /^\\begin\{align\}\n {2}\\begin\{aligned\}\n {4}x\n *\\end\{aligned\}$/, 'on its way it read \\end{align}');

    await startNote('');
    await page.keyboard.type('$\\left( x \\right) + |y|->0', { delay: 30 });
    await page.keyboard.press('Escape');
    assert.equal(await sourceText(), '$\\left( x \\right) + |y|\\to 0$', 'one \\right, and the bar is left to |y|');
  });

  await step('choosing another name renames an environment that is closed, whatever is open elsewhere', async () => {
    await startNote('\\begin{align}\n  x\n\\end{align}\n\n\\begin{align}\n  y');
    await cursorTo('\\begin{align}', 12);
    await page.keyboard.press('Control+Space');
    await suggested('align');
    await suggestions.locator('li').filter({ has: page.locator('.cm-completionLabel', { hasText: /^align\*$/ }) }).click();
    assert.equal(await sourceText(), '\\begin{align*}\n  x\n\\end{align*}\n\n\\begin{align}\n  y');
  });

  await step('the pointer on a command says what it is', async () => {
    await replaceText('Euler: $e^{i\\pi} + 1 = 0$.\n');
    await settled();
    const spot = await lemma((app) => {
      const box = app.editor.view.coordsAtPos(app.editor.text.indexOf('\\pi') + 2);
      return { x: box.left, y: (box.top + box.bottom) / 2 };
    });
    await page.mouse.move(spot.x + 60, spot.y + 60);
    await page.mouse.move(spot.x, spot.y, { steps: 5 });
    const help = page.locator('.cm-tooltip-hover .cm-lemma-info');
    await help.waitFor({ timeout: STEP_TIMEOUT });
    assert.match(await help.innerText(), /\\pi/);
    assert.equal(await help.locator('.cm-lemma-info-formula .katex').count(), 1, 'with the symbol typeset');
    await picture('hover');
    await page.mouse.move(5, 5);
    await until(() => page.locator('.cm-tooltip-hover').count(), (count) => count === 0, 'the explanation to go away');
  });

  await step('suggestions and reflexes can be switched off', async () => {
    const off = ['completion.enabled', 'editor.mathShortcuts', 'editor.autoCloseEnvironments'];
    await page.evaluate((keys) => { for (const key of keys) globalThis.lemma.settings.set(key, false); }, off);
    await startNote('');
    await page.keyboard.type('$\\al', { delay: 30 });
    await page.waitForTimeout(600);
    assert.equal(await suggestions.count(), 0, 'no list opens');
    await page.keyboard.type('pha ->', { delay: 30 });
    await page.keyboard.press('End');
    await page.keyboard.type('\n\\begin{proof}\n', { delay: 30 });
    assert.match(await sourceText(), /^\$\\alpha ->\$\n\\begin\{proof\}\n *$/);
    await page.evaluate((keys) => { for (const key of keys) globalThis.lemma.settings.reset(key); }, off);
    await page.keyboard.type('\\be', { delay: 30 });
    await suggested('\\begin');                         // ...and on again
    await page.keyboard.press('Escape');
    await replaceText(kept);
    await settled();
    await until(() => status('problems'), (text) => /No problems/.test(text), 'the note to be as it was');
  });

  await step('a setting changes the note at once', async () => {
    assert.equal(await note.locator('.sec-num').count(), 6);
    await lemma((app) => app.settings.set('document.numberSections', false));
    await until(() => note.locator('.sec-num').count(), (count) => count === 0, 'the section numbers to go');
    await lemma((app) => app.settings.reset('document.numberSections'));
    await until(() => note.locator('.sec-num').count(), (count) => count === 6, 'the section numbers to return');
  });

  await step('a reload brings back what was typed', async () => {
    await page.reload();
    await engineReady();
    await settled();
    await note.getByText('Typed by the test').waitFor({ timeout: STEP_TIMEOUT });
    assert.match(await lemma((app) => app.editor.text), /Typed by the test: \$a\^\{2\}/);
  });

  await step('a narrow screen stacks the panes and nothing spills sideways', async () => {
    await page.setViewportSize({ width: 390, height: 800 });
    await settled();
    const { spill, stacked } = await page.evaluate(() => ({
      spill: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      stacked: document.querySelector('#pane-preview').getBoundingClientRect().top >= document.querySelector('#pane-editor').getBoundingClientRect().bottom - 1,
    }));
    assert.equal(spill, 0);
    assert.ok(stacked, 'the preview sits below the editor');
    await picture('narrow');
    await page.setViewportSize({ width: 1280, height: 800 });
  });

  await step('an engine that does not answer is stopped, and starts again when asked', async () => {
    await settled();
    await lemma((app) => { app.engine.timeout = 250; });
    // Two megabytes of words keep Python busy for seconds.
    const outcome = await page.evaluate(() => globalThis.lemma.engine.call('compile_note', ['word '.repeat(400000), '{}']).then(
      () => 'answered', (error) => error.message,
    ));
    assert.match(outcome, /still busy with one request after 250 ms, so it was stopped/);
    await page.getByText('The engine stopped working').waitFor({ timeout: STEP_TIMEOUT });
    assert.match(await status('engine'), /Engine stopped/);
    assert.match(await page.locator('.preview-notice').innerText(), /still busy with one request/);
    // the editor is unaffected
    await page.locator('.cm-content').click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type(' Meanwhile.');
    assert.match(await lemma((app) => app.editor.text), /Meanwhile\.$/);
    await lemma((app) => { app.engine.timeout = app.settings.get('engine.timeout') * 1000; });
    await page.getByRole('button', { name: 'Restart it' }).click();
    await engineReady();
    await note.getByText('Meanwhile.').waitFor({ timeout: STEP_TIMEOUT });
    await until(() => page.locator('.preview-notice').isVisible(), (visible) => !visible, 'the notice to go away');
    // put the note back as it was, for the steps that follow
    await page.evaluate(() => {
      const { view } = globalThis.lemma.editor;
      const length = view.state.doc.length;
      view.dispatch({ changes: { from: length - ' Meanwhile.'.length, to: length } });
    });
    await settled();
  });

  await step('the engine recovers when its runtime cannot be fetched', async () => {
    const expected = complaints.length;
    await lemma((app) => { app.engine.start({ pyodideUrl: `${location.origin}/pyodide/missing/` }).catch(() => {}); });
    await page.getByText('The engine could not start').waitFor({ timeout: STEP_TIMEOUT });
    assert.match(await status('engine'), /failed/i);
    complaints.length = expected;                 // the 404 for the missing runtime is the point of this step
    await page.getByRole('button', { name: 'Try again' }).click();
    await engineReady();
    await until(() => page.locator('.preview-notice').isVisible(), (visible) => !visible, 'the notice to go away');
    // and it compiles again
    await page.locator('.cm-content').click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type(' Again.');
    await note.getByText('too. Again.').waitFor({ timeout: STEP_TIMEOUT });
  });

  /* ── notes ──────────────────────────────────────────────────────────── */

  const rows = page.locator('.notes-list:not(.trash-list) .note-row');
  const row = (name) => rows.filter({ hasText: name });
  const rowNames = () => page.locator('.notes-list:not(.trash-list) .note-name').allInnerTexts();
  const openName = () => lemma((app) => {
    const id = /^#\/note\/(.+)$/.exec(location.hash)?.[1];
    const open = app.library.get(id);
    return open ? open.title || open.name || 'Untitled note' : null;
  });
  const inStore = () => page.evaluate(() => new Promise((done, fail) => {
    const open = indexedDB.open('lemma');
    open.onerror = () => fail(open.error);
    open.onsuccess = () => {
      const all = open.result.transaction('notes').objectStore('notes').getAll();
      all.onerror = () => fail(all.error);
      all.onsuccess = () => {
        open.result.close();
        done(all.result);
      };
    };
  }));
  const stored = () => until(() => lemma((app) => app.library.pending), (pending) => !pending, 'the notes to be stored');
  const toast = (text) => page.locator('.toast').filter({ hasText: text }).last();
  const newNote = async (text, name) => {
    await page.keyboard.press('Control+Alt+n');
    await until(sourceText, (source) => source === '', 'an empty note');
    await replaceText(text);
    await until(rowNames, (names) => names.includes(name), `the note to be called ${name}`);
  };
  const importFiles = async (files) => {
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'More about notes' }).click();
    await page.getByRole('menuitem', { name: 'Import files' }).click();
    await (await chooser).setFiles(files);
  };
  const texFile = (name, text) => ({ name, mimeType: 'text/x-tex', buffer: Buffer.from(text, 'utf8') });

  await step('the sidebar lists the note, and its outline leads into it', async () => {
    await settled();
    assert.deepEqual(await rowNames(), ['Welcome to Lemma']);
    assert.equal(await row('Welcome to Lemma').locator('.note-open').getAttribute('aria-current'), 'true');
    await stored();                                    // the step before typed into the note a moment ago
    await until(() => status('saved'), (text) => /Saved/.test(text), 'the status bar to say that it is stored');

    await page.getByRole('tab', { name: 'Outline' }).click();
    const entries = page.locator('.outline-go');
    const titles = await entries.allInnerTexts();
    assert.ok(titles.length >= 5 && titles.some((title) => /Mathematics/.test(title)), JSON.stringify(titles));
    // What stands under a heading stands further in.
    const depths = await page.locator('.outline-item').evaluateAll((items) => items.map((item) => [Number(item.dataset.depth), getComputedStyle(item.firstElementChild).paddingLeft]));
    assert.ok(depths.some(([depth]) => depth === 0) && depths.some(([depth]) => depth > 0), JSON.stringify(depths));
    for (const [depth, padding] of depths) assert.equal(padding, `${8 + depth * 14}px`, `an entry at depth ${depth}`);
    await entries.filter({ hasText: 'Typing less' }).click();
    const lineAtCursor = () => lemma((app) => app.editor.view.state.doc.lineAt(app.editor.view.state.selection.main.head).text);
    assert.equal(await lineAtCursor(), '\\section{Typing less}');
    // With the keyboard: the key that leads into the note is not typed into it.
    const before = await sourceText();
    await entries.filter({ hasText: 'Mathematics' }).focus();
    await keyboardEnter();
    assert.match(await lineAtCursor(), /^\\section\{Mathematics/);
    assert.equal(await inEditor(), true);
    assert.equal(await sourceText(), before);
    await entries.filter({ hasText: 'Typing less' }).click();
    await until(() => entries.filter({ hasText: 'Typing less' }).getAttribute('aria-current'), (value) => value === 'location', 'the outline to follow the cursor');
    assert.equal(await entries.filter({ hasText: 'Mathematics' }).getAttribute('aria-current'), null);
    await page.getByRole('tab', { name: 'Notes' }).click();
    assert.equal(await rows.count(), 1);
  });

  await step('a new note is called by what is written in it, and is kept', async () => {
    await page.getByRole('button', { name: 'New note', exact: true }).click();
    assert.equal(await sourceText(), '');
    assert.deepEqual(await rowNames(), ['Untitled note', 'Welcome to Lemma']);

    // A note that is left without a word in it is not kept.
    await page.getByRole('button', { name: 'New note', exact: true }).click();
    assert.deepEqual(await rowNames(), ['Untitled note', 'Welcome to Lemma'], 'one empty note, not two');
    await row('Welcome to Lemma').locator('.note-open').click();
    assert.deepEqual(await rowNames(), ['Welcome to Lemma']);
    assert.equal(await page.locator('details.trash').isVisible(), false, 'and it is not in the trash either');
    await page.getByRole('button', { name: 'New note', exact: true }).click();
    assert.deepEqual(await rowNames(), ['Untitled note', 'Welcome to Lemma']);
    assert.match(new URL(page.url()).hash, /^#\/note\/[A-Za-z0-9_-]+$/);
    assert.equal(await page.evaluate(() => document.activeElement.closest('.cm-editor') !== null), true, 'it is ready to be typed in');
    await page.keyboard.type('Groups', { delay: 5 });
    await until(rowNames, (names) => names[0] === 'Groups', 'the note to be called by its first words');
    await replaceText('\\section{Group theory}\nA group is a set with an operation that can be undone.\n');
    await until(rowNames, (names) => names[0] === 'Group theory', 'the note to be called by its heading');
    assert.match(await page.title(), /^Group theory/);
    await stored();
    await until(() => status('saved'), (text) => /Saved/.test(text), 'the status bar to say that it is stored');
    const records = await inStore();
    assert.deepEqual(records.map((record) => record.title).sort(), ['Group theory', 'Welcome to Lemma']);
    assert.ok(records.every((record) => typeof record.rev === 'string' && record.rev));
    await picture('notes');
  });

  await step('a note opens where it was left, and Back returns to the one before', async () => {
    const group = new URL(page.url()).hash;
    await lemma((app) => app.editor.view.dispatch({ selection: { anchor: 9, head: 14 } }));       // "Group", in the heading
    await row('Welcome to Lemma').locator('.note-open').click();
    await until(sourceText, (text) => text.startsWith('\\title{Welcome to Lemma}'), 'the welcome note');
    await settled();
    assert.match(await note.locator('.doc-title').innerText(), /Welcome to Lemma/);
    assert.equal(await note.getByText('A group is a set').count(), 0, 'nothing of the other note is left in the preview');
    assert.equal(new URL(page.url()).hash, '#/note/welcome');
    assert.equal(await row('Welcome to Lemma').locator('.note-open').getAttribute('aria-current'), 'true');
    assert.equal(await row('Group theory').locator('.note-open').getAttribute('aria-current'), 'false');
    assert.match(await page.title(), /^Welcome to Lemma/);

    await page.goBack();
    await until(sourceText, (text) => text.startsWith('\\section{Group theory}'), 'the note before');
    assert.equal(new URL(page.url()).hash, group);
    assert.equal(await selectedText(), 'Group', 'the cursor is where it was');
    await settled();
    assert.equal(await note.locator('.sec').count(), 1);
    assert.match(await page.title(), /^Group theory/);
  });

  await step('search finds notes by their words and shows the line', async () => {
    const search = page.getByRole('searchbox', { name: 'Search notes' });
    await search.fill('undone operation');
    assert.deepEqual(await rowNames(), ['Group theory']);
    assert.match(await page.locator('.note-snippet').innerText(), /set with an operation that can be undone/);
    assert.equal(await page.locator('.note-snippet mark').innerText(), 'operation');
    await search.fill('no such words anywhere');
    assert.equal(await rows.count(), 0);
    assert.match(await page.locator('.notes-panel .panel-empty').innerText(), /Nothing found/);
    await search.fill('python engine');
    assert.deepEqual(await rowNames(), ['Welcome to Lemma']);
    const welcome = await lemma((app) => app.library.get('welcome').text);
    await keyboardEnter();
    await until(openName, (name) => name === 'Welcome to Lemma', 'the note that was found to open');
    assert.equal(await inEditor(), true, 'ready to be typed in');
    assert.equal(await sourceText(), welcome, 'the Enter that opened the note is not typed into it');

    // The key means the search of the notes wherever the focus is, and whatever Caps Lock
    // makes of the letter (the editor would take a small f with Ctrl for its own search).
    // It is the key marked F: where a Hebrew keyboard has \u05db, and wherever another keyboard has its F.
    for (const [letter, code] of [['F', 'KeyF'], ['f', 'KeyF'], ['\u05db', 'KeyF'], ['F', 'KeyU']]) {
      await page.locator('.cm-content').click();
      await keyboardKey(letter, code, 70, { modifiers: CTRL | SHIFT });
      assert.equal(await inNotesSearch(), true, `Ctrl+Shift+${letter} (${code}) leads to the search`);
      assert.equal(await page.locator('.cm-search').count(), 0);
    }
    await page.keyboard.press('Escape');
    assert.equal(await search.inputValue(), '');
    assert.equal(await rows.count(), 2);

    // A menu that is open has the keyboard: the key of a command is not for the page behind it.
    await page.getByRole('button', { name: 'This note' }).click();
    await keyboardKey('F', 'KeyF', 70, { modifiers: CTRL | SHIFT });
    assert.equal(await inNotesSearch(), false);
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.menu').count(), 0);
  });

  await step('a note goes to the trash, comes back, and is deleted only when that is confirmed', async () => {
    await row('Group theory').locator('.note-open').click();
    await row('Group theory').hover();
    await row('Group theory').getByRole('button', { name: /^Actions for/ }).click();
    await page.getByRole('menuitem', { name: 'Move to the trash' }).click();
    assert.deepEqual(await rowNames(), ['Welcome to Lemma']);
    await until(openName, (name) => name === 'Welcome to Lemma', 'another note to be open instead');
    assert.match(await sourceText(), /^\\title\{Welcome/);
    assert.match(await toast('is in the trash').innerText(), /Group theory/);
    await page.getByRole('button', { name: 'Undo' }).click();
    await until(openName, (name) => name === 'Group theory', 'the note to be back, and open');
    assert.equal(await rows.count(), 2);

    // With the keyboard, and back out of the trash by hand.
    await row('Group theory').locator('.note-open').focus();
    await page.keyboard.press('Delete');
    assert.equal(await rows.count(), 1);
    const trash = page.locator('details.trash');
    assert.match(await trash.locator('summary').innerText(), /Trash\s*1/);
    await trash.locator('summary').click();
    await trash.getByRole('button', { name: /^Put .* back$/ }).click();
    assert.equal(await rows.count(), 2);
    assert.equal(await trash.isVisible(), false);

    // For good: only after the question is answered with yes.
    await row('Group theory').locator('.note-open').focus();
    await page.keyboard.press('Delete');
    await trash.getByRole('button', { name: /for good$/ }).click();
    const question = page.getByRole('dialog');
    // The name is set apart from the sentence around it: a name in Hebrew keeps the question mark at the end.
    assert.match(await question.innerText(), /Delete \u201c\u2068Group theory\u2069\u201d for good\?/);
    assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Cancel', 'the answer that changes nothing has the focus');
    await page.keyboard.press('Enter');
    assert.equal(await question.count(), 0);
    await stored();
    assert.equal((await inStore()).length, 2);
    // A click beside the text of the question is not an answer; one outside the question is "no".
    await trash.getByRole('button', { name: /for good$/ }).click();
    const box = await question.boundingBox();
    await page.mouse.click(box.x + 4, box.y + 4);
    assert.equal(await question.count(), 1, 'the margin of the question is part of the question');
    await page.mouse.move(box.x + box.width / 2, box.y + 30);
    await page.mouse.down();
    await page.mouse.move(box.x - 40, box.y + 30);
    await page.mouse.up();
    assert.equal(await question.count(), 1, 'and a selection dragged out of it is not a click outside');
    await page.mouse.click(box.x - 40, box.y - 40);
    await until(() => question.count(), (count) => count === 0, 'the question to close at a click outside it');
    await stored();
    assert.equal((await inStore()).length, 2, 'which deleted nothing');
    await trash.getByRole('button', { name: /for good$/ }).click();
    await question.getByRole('button', { name: 'Delete for good' }).click();
    await until(() => trash.isVisible(), (shown) => !shown, 'the trash to be empty, and gone');
    await stored();
    assert.deepEqual((await inStore()).map((record) => record.title), ['Welcome to Lemma']);
  });

  await step('a pinned note comes first, and the order is a choice', async () => {
    await newNote('\\section{Abelian groups}\nThe commutative ones.\n', 'Abelian groups');
    await newNote('\\section{Zeta function}\n$\\zeta(s) = \\sum_{n=1}^{\\infty} n^{-s}$\n', 'Zeta function');
    assert.deepEqual(await rowNames(), ['Zeta function', 'Abelian groups', 'Welcome to Lemma'], 'last changed first');

    await row('Welcome to Lemma').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Pin to the top' }).click();
    assert.deepEqual(await rowNames(), ['Welcome to Lemma', 'Zeta function', 'Abelian groups']);
    assert.equal(await row('Welcome to Lemma').locator('.note-meta .icon-svg').count(), 1);

    await page.getByRole('button', { name: 'More about notes' }).click();
    assert.equal(await page.getByRole('menuitemradio', { name: 'Last changed first' }).getAttribute('aria-checked'), 'true');
    await page.getByRole('menuitemradio', { name: 'By name' }).click();
    assert.deepEqual(await rowNames(), ['Welcome to Lemma', 'Abelian groups', 'Zeta function']);
    assert.equal(await lemma((app) => app.settings.get('notes.sort')), 'title');

    await row('Welcome to Lemma').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Unpin' }).click();
    assert.deepEqual(await rowNames(), ['Abelian groups', 'Welcome to Lemma', 'Zeta function']);
    await row('Abelian groups').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Pin to the top' }).click();
    await stored();
    assert.equal((await inStore()).find((record) => record.title === 'Abelian groups').pinned, true);
  });

  await step('what was typed a moment before the page closed is there when it opens again', async () => {
    await lemma((app) => app.settings.set('notes.saveDelay', 10000));       // nothing is stored by itself during this step
    await row('Zeta function').locator('.note-open').click();
    await page.locator('.cm-content').click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type('Typed and left at once.');
    assert.equal(await lemma((app) => app.library.pending), true);
    assert.match(await status('saved'), /Saving/);
    await page.reload();
    await engineReady();
    assert.match(await sourceText(), /Typed and left at once\.$/);
    assert.equal(await openName(), 'Zeta function', 'and the note that was open is open');
    assert.equal(await rows.count(), 3);
    await stored();
    assert.ok((await inStore()).some((record) => record.text.endsWith('Typed and left at once.')));
    const journal = await page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith('lemma.unsaved.')));
    assert.deepEqual(journal, [], 'what the closing page left behind is cleared once it is stored');
    await lemma((app) => app.settings.set('notes.saveDelay', 600));
  });

  await step('notes are downloaded as files, and files become notes', async () => {
    await settled();
    const noteMenu = page.getByRole('button', { name: 'This note' });
    await noteMenu.click();
    const [single] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('menuitem', { name: 'Download this note (.tex)' }).click(),
    ]);
    assert.equal(single.suggestedFilename(), 'Zeta function.tex');
    assert.equal(await readFile(await single.path(), 'utf8'), await sourceText());

    // All of them, packed by the Python engine.
    await noteMenu.click();
    const [all] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('menuitem', { name: 'Download all notes (.zip)' }).click(),
    ]);
    assert.match(all.suggestedFilename(), /^lemma-notes-\d{4}-\d\d-\d\d\.zip$/);
    const archive = await readFile(await all.path());
    assert.equal(archive.subarray(0, 4).toString('latin1'), 'PK\u0003\u0004');
    for (const name of ['notes/Zeta function.tex', 'notes/Abelian groups.tex', 'notes/Welcome to Lemma.tex', 'lemma.json']) {
      assert.ok(archive.includes(name), `${name} is in the archive`);
    }
    await toast('3 notes packed').waitFor();
    const facts = () => lemma((app) => app.library.list().filter((entry) => entry.text)
      .map((entry) => [entry.id, entry.text, Boolean(entry.pinned), entry.created, entry.updated]).sort());
    const before = await facts();
    assert.equal(before.length, 3);

    // Throw everything away, and take it back from the archive.
    await lemma((app) => {
      for (const entry of app.library.list()) app.library.remove(entry.id);
    });
    await until(rowNames, (names) => names.length === 1 && names[0] === 'Untitled note', 'one empty note to be left');
    await importFiles({ name: all.suggestedFilename(), mimeType: 'application/zip', buffer: archive });
    await toast('3 notes imported.').waitFor();
    assert.deepEqual(await facts(), before, 'the same notes, under the same ids, pinned as they were');
    assert.deepEqual((await rowNames()).slice(0, 3), ['Abelian groups', 'Welcome to Lemma', 'Zeta function']);

    // Loose files: a note is called by its file until the engine has read it. What is no text is left out, and said.
    await importFiles([
      texFile('lecture-07.tex', '\\section{Compactness}\nEvery open cover has a finite subcover.\n'),
      texFile('old notes.tex', '\\title{Measure theory}\\maketitle\nSigma algebras.\n'),
      { name: 'picture.png', mimeType: 'image/png', buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 13]) },
    ]);
    assert.match(await toast('2 notes imported.').innerText(), /Left out: picture\.png \(not text\)/);
    await until(rowNames, (names) => names.includes('Compactness') && names.includes('Measure theory'), 'the imported notes to be named by the engine');
    assert.equal(await openName(), 'Compactness', 'the first of them is open');
    assert.equal(await lemma((app) => app.library.unnamed().length), 0);
    await importFiles(texFile('again.tex', '\\section{Compactness}\nEvery open cover has a finite subcover.\n'));
    await toast('That note is here already.').waitFor();

    // And dropped on the window: imported, not typed into the note that is open.
    const overlay = await page.evaluate(() => {
      const data = new DataTransfer();
      data.items.add(new File(['\\section{Dropped in}\nFrom the desktop.\n'], 'dropped.tex', { type: 'text/x-tex' }));
      const send = (type) => document.querySelector('.cm-content').dispatchEvent(new DragEvent(type, { dataTransfer: data, bubbles: true, cancelable: true }));
      send('dragenter');
      const shown = !document.querySelector('.drop-target').hidden;
      send('dragover');
      send('drop');
      return shown && document.querySelector('.drop-target').hidden;
    });
    assert.equal(overlay, true, 'the window says where to drop, and stops saying it');
    await until(rowNames, (names) => names.includes('Dropped in'), 'the dropped file to become a note');
    assert.equal(await sourceText(), '\\section{Dropped in}\nFrom the desktop.\n');
    const compact = await lemma((app) => app.library.list().find((entry) => entry.title === 'Compactness').text);
    assert.equal(compact, '\\section{Compactness}\nEvery open cover has a finite subcover.\n', 'the note that was open is as it was');
    await picture('imported');
  });

  await step('two tabs show the same notes, and neither loses what the other wrote', async () => {
    await stored();
    const other = listen(await context.newPage());
    await other.goto(origin + BASE + new URL(page.url()).hash);
    await other.locator('.note-row').first().waitFor({ timeout: STEP_TIMEOUT });
    const there = (read) => other.evaluate(`(${read})(globalThis.lemma)`);
    const append = (tab, text) => tab.evaluate((added) => {
      const { view } = globalThis.lemma.editor;
      view.dispatch({ changes: { from: view.state.doc.length, insert: added } });
    }, text);
    assert.equal(await there((app) => app.editor.text), await sourceText());

    // Typed there, shown here; made here, listed there.
    await append(other, 'Written in the other tab.');
    await until(sourceText, (text) => text.endsWith('Written in the other tab.'), 'the text typed in the other tab');
    await page.locator('.cm-content').click();
    await page.keyboard.press('Control+z');
    assert.match(await sourceText(), /Written in the other tab\.$/, 'what the other tab wrote is not this tab\u2019s to undo');
    await newNote('\\section{Made here}\n', 'Made here');
    await until(() => other.locator('.note-name').allInnerTexts(), (names) => names.includes('Made here'), 'the new note to be listed in the other tab');

    // Both type in one note before either has stored it: one text becomes the note, the other is kept beside it.
    const id = await lemma((app) => app.library.list().find((entry) => entry.title === 'Dropped in').id);
    for (const tab of [page, other]) {
      await tab.evaluate((note) => {
        globalThis.lemma.settings.set('notes.saveDelay', 10000);
        globalThis.lemma.openNote(note);
      }, id);
    }
    await until(() => there((app) => app.editor.text), (text) => text.endsWith('Written in the other tab.'), 'the other tab to be on the same note');
    await append(page, '\nTyped here.');
    await append(other, '\nTyped there.');
    await lemma((app) => app.library.flush());
    await there((app) => app.library.flush());
    await other.locator('.toast').filter({ hasText: 'Another tab changed this note at the same time' }).waitFor({ timeout: STEP_TIMEOUT });
    const versions = (app) => app.library.list().filter((entry) => /Typed (here|there)\.$/.test(entry.text))
      .map((entry) => [entry.text.split('\n').pop(), Boolean(entry.conflict)]).sort();
    const expected = [['Typed here.', true], ['Typed there.', false]];
    assert.deepEqual(await there(versions), expected);
    await until(() => lemma(versions), (found) => JSON.stringify(found) === JSON.stringify(expected), 'this tab to have both versions too');
    await until(sourceText, (text) => text.endsWith('Typed there.'), 'this tab to show what is stored now');
    assert.equal(await page.locator('.note-flag').count(), 1);
    assert.equal(await other.locator('.note-flag').count(), 1);

    // Thrown away there while it is open here: this tab moves on.
    await there((app) => app.library.trash(/^#\/note\/(.+)$/.exec(location.hash)[1]));
    await until(openName, (name) => name !== 'Dropped in', 'this tab to open another note');
    await there((app) => app.library.flush());

    // Deleted for good here, when the other tab has taken it out of the trash and written in it: it stays.
    const trash = page.locator('details.trash');
    await until(() => trash.locator('.note-name').allTextContents(), (names) => names.includes('Dropped in'), 'this tab to have the note in its trash');
    await other.evaluate((note) => {
      const { library } = globalThis.lemma;
      library.restore(note);
      library.edit(note, `${library.get(note).text}\nWritten after it was taken back.`);
    }, id);
    if (!(await trash.getAttribute('open'))) await trash.locator('summary').click();
    await trash.getByRole('button', { name: 'Delete \u201cDropped in\u201d for good' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Delete for good' }).click();
    const here = () => page.evaluate((note) => globalThis.lemma.library.get(note), id);
    await until(here, (note) => note === null, 'the note to be deleted here, as far as this tab knows');
    await there((app) => app.library.flush());           // what the other tab wrote is stored first
    await lemma((app) => app.library.flush());
    await toast('was not deleted').waitFor({ timeout: STEP_TIMEOUT });
    assert.match(await toast('was not deleted').innerText(), /\u201c\u2068Dropped in\u2069\u201d was not deleted: another tab has written in it since\./);
    assert.match((await here()).text, /Written after it was taken back\.$/, 'it is back here, as the other tab wrote it');
    assert.equal((await here()).trashed, null);
    assert.ok((await rowNames()).includes('Dropped in'));
    assert.match((await inStore()).find((record) => record.id === id).text, /Written after it was taken back\.$/);
    await other.close();
    await lemma((app) => app.settings.set('notes.saveDelay', 600));
  });

  await step('on paper there is only the note, black on white', async () => {
    await page.evaluate(() => {
      globalThis.printed = 0;
      globalThis.print = () => { globalThis.printed += 1; };
    });
    await row('Welcome to Lemma').locator('.note-open').click();
    await page.keyboard.press('Control+p');
    await until(() => page.evaluate(() => globalThis.printed), (count) => count === 1, 'the print dialog to be asked for');
    assert.ok(await note.locator('.katex').count() >= 20);
    assert.equal(await note.locator('.tex:not(.tex-done)').count(), 0, 'every formula is typeset before the note is printed');

    await page.emulateMedia({ media: 'print' });
    const paper = await page.evaluate(() => {
      const shown = (selector) => getComputedStyle(document.querySelector(selector)).display !== 'none';
      const doc = document.querySelector('.preview-host').shadowRoot.querySelector('.doc');
      return {
        topbar: shown('.topbar'), sidebar: shown('#sidebar'), statusbar: shown('.statusbar'), editor: shown('#pane-editor'), toasts: shown('.toasts'),
        preview: shown('#pane-preview'), ink: getComputedStyle(doc).color, paper: getComputedStyle(document.body).backgroundColor,
      };
    });
    assert.deepEqual(paper, {
      topbar: false, sidebar: false, statusbar: false, editor: false, toasts: false,
      preview: true, ink: 'rgb(17, 17, 17)', paper: 'rgb(255, 255, 255)',
    });
    await page.emulateMedia({ media: null });
  });

  await step('on a narrow screen the sidebar is a drawer over the note', async () => {
    const sidebar = page.locator('#sidebar');
    const toggle = page.getByRole('button', { name: 'Notes and outline' });
    await page.keyboard.press('Control+\\');
    assert.equal(await sidebar.isVisible(), false, 'the key hides it');
    assert.equal(await lemma((app) => app.settings.get('layout.sidebar')), false);
    await page.keyboard.press('Control+\\');
    assert.equal(await sidebar.isVisible(), true);

    await page.setViewportSize({ width: 390, height: 800 });
    await until(() => sidebar.isVisible(), (shown) => !shown, 'the sidebar to make room on a narrow screen');
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
    await toggle.click();
    assert.equal(await sidebar.isVisible(), true);
    assert.equal(await page.locator('.sidebar-backdrop').isVisible(), true);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0);
    await picture('drawer');
    await row('Abelian groups').locator('.note-open').click();
    assert.equal(await sidebar.isVisible(), false, 'choosing a note closes the drawer');
    assert.equal(await openName(), 'Abelian groups');

    await toggle.click();
    await page.keyboard.press('Escape');
    assert.equal(await sidebar.isVisible(), false);
    assert.equal(await page.evaluate(() => document.activeElement.id), 'sidebar-toggle');
    await toggle.click();
    await page.locator('.sidebar-backdrop').click({ position: { x: 370, y: 300 } });
    assert.equal(await sidebar.isVisible(), false);
    assert.equal(await lemma((app) => app.settings.get('layout.sidebar')), true, 'a drawer that closes is not a sidebar switched off');
    await page.setViewportSize({ width: 1280, height: 800 });
    await until(() => sidebar.isVisible(), Boolean, 'the sidebar to be beside the note again on a wide screen');
  });

  await step('without storage the notes are not kept, and the app says so', async () => {
    const bare = await prepare(await browser.newContext({ viewport: { width: 1280, height: 800 } }), () => {
      Object.defineProperty(globalThis, 'indexedDB', { get: () => undefined, configurable: true });
    });
    const tab = listen(await bare.newPage());
    await tab.goto(origin + BASE);
    await tab.locator('#status-unsaved').waitFor({ state: 'visible', timeout: STEP_TIMEOUT });
    assert.match(await tab.locator('#status-unsaved').getAttribute('title'), /no storage.*lost when this tab closes/i);
    assert.equal(await tab.locator('#status-saved').isVisible(), false);
    assert.match(await tab.locator('.panel-foot').innerText(), /not being kept/);
    assert.match(await tab.evaluate(() => globalThis.lemma.editor.text), /Welcome to Lemma/, 'and it works all the same');
    await bare.close();
  });

  await step('a draft from the version before the library becomes the first note', async () => {
    const old = await prepare(await browser.newContext({ viewport: { width: 1280, height: 800 } }), () => {
      if (localStorage.getItem('seeded')) return;           // the first load only: the draft must not come back with a reload
      localStorage.setItem('seeded', '1');
      localStorage.setItem('lemma.draft', JSON.stringify({ text: '\\section{From before}\nKept from the old version.\n', savedAt: 1700000000000 }));
    });
    const tab = listen(await old.newPage());
    await tab.goto(origin + BASE);
    await tab.locator('.note-row').first().waitFor({ timeout: STEP_TIMEOUT });
    assert.equal(await tab.evaluate(() => globalThis.lemma.editor.text), '\\section{From before}\nKept from the old version.\n');
    assert.equal(await tab.evaluate(() => localStorage.getItem('lemma.draft')), null, 'the draft is a note now');
    assert.equal(await tab.locator('.note-row').count(), 1);
    await tab.reload();
    await tab.locator('.note-row').first().waitFor({ timeout: STEP_TIMEOUT });
    assert.equal(await tab.locator('.note-row').count(), 1);
    assert.match(await tab.evaluate(() => globalThis.lemma.editor.text), /Kept from the old version/);
    await old.close();
  });

  /* ── settings and themes: each in a browser of its own, as a new visitor has it ── */
  const visit = async (viewport = { width: 1280, height: 800 }) => {
    const visitor = await prepare(await browser.newContext({ viewport, acceptDownloads: true }));
    const tab = listen(await visitor.newPage());
    await tab.goto(origin + BASE);
    await tab.waitForFunction(() => 'lemma' in globalThis, null, { timeout: STEP_TIMEOUT });
    const app = (read) => tab.evaluate(`(${read})(globalThis.lemma)`);
    const setting = (key) => tab.evaluate((name) => globalThis.lemma.settings.get(name), key);
    const row = (key) => tab.locator(`.setting[data-key="${key}"]`);
    const root = (read) => tab.evaluate(`(${read})(document.documentElement)`);
    const token = (name) => tab.evaluate((property) => getComputedStyle(document.documentElement).getPropertyValue(property).trim(), `--${name}`);
    const shown = () => tab.locator('.setting:visible').evaluateAll((rows) => rows.map((element) => element.dataset.key));
    const openSettings = async () => {
      await tab.locator('#open-settings').click();
      await tab.locator('dialog.settings[open]').waitFor({ timeout: STEP_TIMEOUT });
      await tab.locator('dialog.settings').evaluate((dialog) => Promise.all(dialog.getAnimations().map((animation) => animation.finished)));   // it has arrived
    };
    const closeSettings = async () => {
      await tab.keyboard.press('Escape');
      await until(() => tab.locator('dialog.settings').count(), (count) => count === 0, 'the settings to close');
    };
    return { visitor, tab, app, setting, row, root, token, shown, openSettings, closeSettings };
  };
  const picture2 = async (tab, name) => {
    if (!args.shots) return;
    await tab.evaluate(() => Promise.all(document.getAnimations()
      .filter((animation) => animation.effect?.getComputedTiming().iterations !== Infinity)
      .map((animation) => animation.finished.catch(() => {}))));
    shot += 1;
    await tab.screenshot({ path: join(resolve(ROOT, args.shots), `${String(shot).padStart(2, '0')}-${name}.png`) });
  };

  await step('the settings open with a key, list every setting, and find one by a word', async () => {
    const { visitor, tab, app, shown } = await visit();
    await tab.locator('.cm-content').click();
    await tab.keyboard.press('Control+Comma');
    const dialog = tab.locator('dialog.settings[open]');
    await dialog.waitFor({ timeout: STEP_TIMEOUT });
    assert.equal(await tab.evaluate(() => document.activeElement.classList.contains('settings-search')), true, 'ready to search');
    const all = await app((lemma) => lemma.settings.schema.map((def) => def.key));
    assert.deepEqual(await shown(), all, 'a row for every setting, in the order of the schema');
    assert.deepEqual(await tab.locator('.settings-cat > span:first-child').allInnerTexts(), ['Appearance', 'Editor', 'Autocomplete', 'Keys', 'Preview', 'Document', 'Layout', 'Notes', 'Lessons', 'Engine']);
    assert.equal(await tab.locator('.settings-cat[aria-current="true"] > span:first-child').innerText(), 'Appearance');
    // Every control has a name: its label, or one of its own.
    const unnamed = await dialog.locator('input:not([type="hidden"]), select, textarea, button').evaluateAll((controls) => controls
      .filter((control) => !(control.labels?.length || control.getAttribute('aria-label') || control.getAttribute('aria-labelledby') || control.textContent.trim() || control.title))
      .map((control) => control.outerHTML.slice(0, 80)));
    assert.deepEqual(unnamed, []);
    await picture2(tab, 'settings');

    await tab.keyboard.type('trash');
    // The setting that has the word, and the keys of the commands that have it: those, and not every row there is.
    assert.deepEqual(await shown(), ['keys.bindings', 'notes.trashDays']);
    assert.deepEqual(await tab.locator('.keys-row').evaluateAll((rows) => rows.map((element) => element.dataset.command)), ['note.trash', 'notes.emptyTrash']);
    assert.equal(await tab.locator('.keys-some').isVisible(), true);
    assert.equal(await tab.locator('.setting[data-key="notes.trashDays"] mark').first().innerText(), 'trash');
    assert.deepEqual(await tab.locator('.settings-cat:not(:disabled) > span:first-child').allInnerTexts(), ['Keys', 'Notes']);
    // A word that the explanation of the keys has as well ("a new tab") is the name of a command all the same: those commands.
    await tab.locator('.settings-search').fill('new');
    assert.ok((await shown()).includes('keys.bindings'));
    const called = await tab.locator('.keys-row').evaluateAll((rows) => rows.map((element) => element.dataset.command));
    assert.deepEqual(called, ['note.new'], 'the command called new, and not every command');
    assert.equal(await tab.locator('.keys-some').isVisible(), true);
    // With a word that says what the setting is called, it is the same answer: the keys of "new".
    const rowsFor = async (typed) => {
      await tab.locator('.settings-search').fill(typed);
      return tab.locator('.keys-row').evaluateAll((rows) => rows.map((element) => element.dataset.command));
    };
    assert.deepEqual(await rowsFor('keys new'), ['note.new']);
    assert.deepEqual(await shown(), ['keys.bindings']);
    assert.deepEqual(await rowsFor('command new'), ['note.new']);
    assert.deepEqual(await rowsFor('keys fold'), ['editor.fold', 'editor.unfold', 'editor.foldAll', 'editor.unfoldAll']);
    assert.deepEqual(await shown(), ['keys.bindings']);
    // A word that only the explanation has, and no command, finds the setting as it is: with every row.
    assert.equal((await rowsFor('browser')).length, await app((lemma) => lemma.commands.list().length));
    assert.ok((await shown()).includes('keys.bindings'));
    assert.equal(await tab.locator('.keys-some').isVisible(), false);
    // Looked for by what it is called, the setting is shown whole. (The one before it speaks of keys and commands too.)
    await tab.locator('.settings-search').fill('keys of the commands');
    assert.deepEqual(await shown(), ['editor.keymap', 'keys.bindings']);
    assert.equal(await tab.locator('.keys-row').count(), await app((lemma) => lemma.commands.list().length));
    assert.equal(await tab.locator('.keys-some').isVisible(), false);
    await tab.locator('.settings-search').fill('no such thing');
    assert.deepEqual(await shown(), []);
    assert.match(await tab.locator('.settings-main .panel-empty').innerText(), /No setting has \u201cno such thing\u201d/);
    // Escape takes the search back first, and leaves the dialog open.
    await tab.keyboard.press('Escape');
    assert.equal(await tab.locator('.settings-search').inputValue(), '');
    assert.equal(await dialog.count(), 1);
    assert.equal((await shown()).length, all.length);
    assert.equal(await tab.locator('.keys-row').count(), await app((lemma) => lemma.commands.list().length), 'and every command has its row again');

    // A category is a place in the list: its button goes there, and scrolling there marks it.
    await tab.locator('.settings-cat', { hasText: 'Preview' }).click();
    await until(() => tab.locator('.settings-cat[aria-current="true"] > span:first-child').innerText(), (name) => name === 'Preview', 'the list to arrive at Preview');
    const list = await tab.locator('.settings-main').boundingBox();
    await until(
      async () => (await tab.locator('.settings-category[aria-label="Preview"] h3').boundingBox()).y - list.y,
      (below) => below >= 0 && below < 30,
      'the heading of Preview to be at the top of the list',
    );
    assert.deepEqual((await shown()).length, all.length, 'nothing was hidden to get there');
    // The keys go on from there, as after a link to a place in a page: the heading has them, and Tab leads into the category.
    assert.deepEqual(await tab.evaluate(() => [document.activeElement.tagName, document.activeElement.textContent]), ['H3', 'Preview']);
    await tab.keyboard.press('Tab');
    assert.equal(await tab.evaluate(() => document.activeElement.closest('.settings-category')?.getAttribute('aria-label')), 'Preview');
    // A control that the keys come back to from below is not left under the heading that stays at the top.
    const clear = await tab.evaluate(() => {
      const main = document.querySelector('.settings-main');
      const control = document.querySelector('.setting[data-key="preview.lineHeight"] .setting-number');
      main.scrollTop = main.scrollHeight;
      control.focus();
      return control.getBoundingClientRect().top - control.closest('.settings-category').querySelector('header').getBoundingClientRect().bottom;
    });
    assert.ok(clear >= 0, `the control is ${-clear}px under the heading`);
    await tab.locator('.settings-main').evaluate((main) => { main.scrollTop = main.scrollHeight; });
    await until(() => tab.locator('.settings-cat[aria-current="true"] > span:first-child').innerText(), (name) => name === 'Engine', 'the last category to be marked at the end');

    // The keys of the application wait while the dialog is open; Escape closes it and gives the focus back.
    await tab.keyboard.press('Control+Alt+n');
    assert.equal(await tab.locator('.note-row').count(), 1, 'no note was made behind the dialog');
    await tab.keyboard.press('Escape');
    await until(() => tab.locator('dialog.settings').count(), (count) => count === 0, 'the settings to close');
    assert.equal(await tab.evaluate(() => document.activeElement.closest('.cm-editor') !== null), true, 'the focus is back in the note');
    await visitor.close();
  });

  await step('a theme is chosen by its picture, and the whole page takes its colours', async () => {
    const { visitor, tab, app, setting, row, root, token, openSettings, closeSettings } = await visit();
    const theme = () => root((html) => html.dataset.theme);
    const dark = () => app((lemma) => lemma.editor.view.state.facet(lemma.editor.view.constructor.darkTheme));
    const paperOf = () => tab.locator('.pane-preview').evaluate((pane) => getComputedStyle(pane).backgroundColor);
    assert.equal(await theme(), 'chalkboard');
    assert.equal(await dark(), true);
    await engineReadyIn(tab);

    await openSettings();
    assert.equal(await tab.locator('.theme-card').count(), 8, 'seven themes, and the system\u2019s');
    assert.equal(await tab.locator('.theme-card[aria-checked="true"]').getAttribute('data-value'), 'chalkboard');
    // Each picture is drawn in the colours of its own theme, whatever theme is on.
    const samples = await tab.locator('.theme-card .theme-sample-source').evaluateAll((sources) => sources.map((source) => getComputedStyle(source).backgroundColor));
    assert.equal(new Set(samples).size, 7);
    await picture2(tab, 'themes');

    await tab.locator('.theme-card[data-value="paper"]').click();
    assert.equal(await theme(), 'paper');
    assert.equal(await root((html) => html.dataset.pattern), 'squares');
    assert.equal(await token('bg'), '#f1f4f7');
    assert.equal(await tab.evaluate(() => getComputedStyle(document.body).backgroundColor), 'rgb(241, 244, 247)');
    assert.equal(await paperOf(), 'rgb(253, 253, 251)');
    assert.equal(await tab.locator('.preview-host .doc').evaluate((doc) => getComputedStyle(doc).color), 'rgb(20, 29, 39)', 'the note is written in the theme\u2019s ink');
    assert.equal(await root((html) => getComputedStyle(html).colorScheme), 'light');
    assert.equal(await dark(), false, 'the editor knows that it is light now');
    assert.equal(await tab.locator('meta[name="theme-color"]').getAttribute('content'), '#f9fafc');
    assert.match(await tab.locator('.preview-scroll').evaluate((scroller) => getComputedStyle(scroller).backgroundImage), /linear-gradient/);
    assert.equal(await row('appearance.theme').getAttribute('data-changed'), '');
    assert.equal(await tab.locator('.settings-cat', { hasText: 'Appearance' }).locator('.settings-cat-count').innerText(), '1');

    // The arrow keys go from one theme to the next.
    await tab.locator('.theme-card[data-value="paper"]').focus();
    await tab.keyboard.press('ArrowRight');
    assert.equal(await theme(), 'manuscript');
    assert.equal(await root((html) => html.dataset.pattern), 'none');
    assert.equal(await tab.locator('.preview-scroll').evaluate((scroller) => getComputedStyle(scroller).backgroundImage), 'none');
    assert.equal(await tab.evaluate(() => document.activeElement.dataset.value), 'manuscript');
    await tab.keyboard.press('ArrowLeft');
    assert.equal(await theme(), 'paper');

    // The paper is the theme's, or one's own.
    await row('appearance.pattern').locator('select').selectOption({ label: 'Dots' });
    assert.match(await tab.locator('.preview-scroll').evaluate((scroller) => getComputedStyle(scroller).backgroundImage), /radial-gradient/);
    await row('appearance.pattern').locator('.setting-reset').click();
    assert.equal(await setting('appearance.pattern'), 'theme');

    // "Match the system" is light by day and dark by night, with the themes chosen for each.
    await tab.locator('.theme-card[data-value="auto"]').click();
    await tab.emulateMedia({ colorScheme: 'dark' });
    await until(theme, (id) => id === 'chalkboard', 'the dark theme with a dark system');
    assert.equal(await dark(), true);
    await tab.emulateMedia({ colorScheme: 'light' });
    await until(theme, (id) => id === 'paper', 'the light theme with a light system');
    await row('appearance.themeLight').locator('select').selectOption({ label: 'Daylight' });
    assert.equal(await theme(), 'daylight');
    assert.equal(await token('bg'), '#ffffff');
    await closeSettings();
    await picture2(tab, 'daylight');

    // From the top bar as well: the menu names the themes and marks the one that is on.
    await tab.locator('#theme-menu').click();
    assert.equal(await tab.locator('.menu [role="menuitemradio"][aria-checked="true"]').innerText(), 'Match the system');
    await tab.locator('.menu-item', { hasText: 'Monokai' }).click();
    assert.equal(await theme(), 'monokai');
    assert.equal(await token('accent'), '#f92672');
    assert.equal(await dark(), true);
    await picture2(tab, 'monokai');

    // "Colours, fonts, paper" opens the settings at the themes, with the keys on the theme that is on.
    await tab.locator('#theme-menu').click();
    await tab.locator('.menu-item', { hasText: 'Colours, fonts, paper' }).click();
    await tab.locator('dialog.settings[open]').waitFor({ timeout: STEP_TIMEOUT });
    assert.equal(await tab.evaluate(() => document.activeElement.dataset.value), 'monokai');
    await tab.keyboard.press('ArrowRight');
    assert.equal(await theme(), 'midnight', 'the theme after it, not the one after the first');
    await visitor.close();
  });

  await step('the chosen theme is on the page before the application has started', async () => {
    const { visitor, tab, app } = await visit();
    await app((lemma) => {
      lemma.settings.set('appearance.theme', 'daylight');
      lemma.settings.set('appearance.colors', { bg: '#fffdf5' });
    });
    // The application is held back: what the page looks like until then is the early script's doing.
    let release;
    const held = new Promise((resolveHeld) => { release = resolveHeld; });
    await tab.route('**/src/main.js', async (route) => {
      await held;
      await route.continue();
    });
    await tab.goto(origin + BASE, { waitUntil: 'commit' });
    const early = await until(
      () => tab.evaluate(() => ({
        theme: document.documentElement.dataset.theme,
        background: document.body ? getComputedStyle(document.body).backgroundColor : '',
        started: 'lemma' in globalThis,
        sheets: document.styleSheets.length,
      })),
      (seen) => seen.background === 'rgb(255, 253, 245)',
      'the page to be drawn in the chosen colours',
    );
    assert.deepEqual([early.theme, early.started], ['daylight', false]);
    release();
    await tab.locator('.note-row').first().waitFor({ timeout: STEP_TIMEOUT });
    assert.equal(await tab.evaluate(() => document.documentElement.dataset.theme), 'daylight');
    assert.equal(await tab.evaluate(() => getComputedStyle(document.body).backgroundColor), 'rgb(255, 253, 245)');
    await visitor.close();
  });

  await step('numbers, switches and choices change the page as they are set, and can be put back', async () => {
    const { visitor, tab, setting, row, root, shown, openSettings, closeSettings } = await visit();
    const editorFont = () => tab.locator('.cm-editor').evaluate((editor) => getComputedStyle(editor).fontSize);
    await openSettings();

    // A number: written out, or slid to. It is held to its limits, and nonsense is refused.
    const size = row('editor.fontSize').locator('.setting-number');
    assert.equal(await size.inputValue(), '14');
    await size.fill('18');
    await size.press('Enter');
    assert.equal(await editorFont(), '18px');
    assert.equal(await row('editor.fontSize').locator('.setting-range').inputValue(), '18');
    await row('editor.fontSize').locator('.setting-range').focus();
    await tab.keyboard.press('ArrowRight');
    assert.equal(await setting('editor.fontSize'), 19);
    assert.equal(await size.inputValue(), '19');
    await size.fill('500');
    await size.press('Enter');
    assert.equal(await setting('editor.fontSize'), 32);
    assert.equal(await size.inputValue(), '32', 'the field shows what the setting became');
    await size.fill('999');
    await size.press('Enter');
    assert.equal(await size.inputValue(), '32', 'and what it still is, when it was at its limit already');
    await size.fill('');
    await size.press('Enter');
    assert.equal(await setting('editor.fontSize'), 32);
    assert.equal(await row('editor.fontSize').locator('.setting-problem').innerText(), 'It has to be a number.');
    assert.equal(await size.inputValue(), '32');
    await size.fill('16');
    await size.press('Enter');
    assert.equal(await row('editor.fontSize').locator('.setting-problem').isVisible(), false);

    // A switch, a choice, a line of text.
    assert.equal(await tab.locator('.cm-lineNumbers').count(), 1);
    await row('editor.lineNumbers').locator('.switch').click();
    assert.equal(await tab.locator('.cm-lineNumbers').count(), 0);
    await row('layout.previewSide').locator('select').selectOption({ label: 'Below the editor' });
    assert.equal(await tab.locator('#workspace').getAttribute('data-side'), 'below');
    // The size of the interface's text is the size of all of it: the bars, the lists, this dialog.
    const sizes = () => tab.evaluate(() => ['.statusbar', '.note-name', '.brand-tag', '.settings-category h3', '.settings-section > h4', '.setting-desc', '.setting-text-field', '.settings-cat']
      .map((selector) => Number.parseFloat(getComputedStyle(document.querySelector(selector)).fontSize)));
    const drawn = await sizes();
    await row('appearance.uiFontSize').locator('.setting-number').fill('15');
    await row('appearance.uiFontSize').locator('.setting-number').press('Enter');
    assert.equal(await tab.evaluate(() => getComputedStyle(document.body).fontSize), '15px');
    for (const [index, size] of (await sizes()).entries()) assert.ok(Math.abs(size / drawn[index] - 15 / 13) < 0.005, `text of ${drawn[index]}px is ${size}px at 15`);
    await row('appearance.uiFontSize').locator('.setting-number').fill('18');
    await row('appearance.uiFontSize').locator('.setting-number').press('Enter');
    // At the largest size nothing of the dialog is pushed out of it.
    for (const selector of ['.settings-head', '.settings-nav', '.settings-main', '.settings-foot']) {
      const [scroll, client] = await tab.locator(selector).evaluate((element) => [element.scrollWidth, element.clientWidth]);
      assert.ok(scroll <= client, `${selector} is ${scroll} wide in ${client} at 18`);
    }
    await picture2(tab, 'settings-large-text');
    await row('appearance.uiFontSize').locator('.setting-number').fill('15');
    await row('appearance.uiFontSize').locator('.setting-number').press('Enter');
    await row('appearance.uiFont').locator('input').fill('Verdana, sans-serif');
    await row('appearance.uiFont').locator('input').press('Enter');
    assert.match(await tab.evaluate(() => getComputedStyle(document.body).fontFamily), /^Verdana/);
    await row('preview.fontFamily').locator('input').fill('Georgia, serif');
    await row('preview.fontFamily').locator('input').press('Enter');
    assert.match(await tab.locator('.preview-host .doc').evaluate((doc) => getComputedStyle(doc).fontFamily), /^Georgia/);
    await row('document.preamble').locator('textarea').fill('\\newcommand{\\R}{\\mathbb{R}}');
    await until(() => setting('document.preamble'), (text) => text === '\\newcommand{\\R}{\\mathbb{R}}', 'the preamble to be taken a moment after it is typed');

    // Motion can be stilled: in the page, and in the note, which is in a tree of its own.
    await row('appearance.motion').locator('select').selectOption({ label: 'Keep still' });
    assert.equal(await root((html) => html.dataset.motion), 'reduced');
    assert.equal(await tab.locator('.preview-host .page').evaluate((element) => element.classList.contains('still')), true);
    assert.equal(await row('editor.lineNumbers').locator('.switch').evaluate((element) => getComputedStyle(element, '::after').transitionProperty), 'none');
    // Two things stay, because neither is motion. A note that is compiled again waits a moment
    // before it dims (or it would blink at every key), and the place a jump leads to is marked.
    // (On a page of the test's own beside the note's, styled as the note's is: the note may be compiled meanwhile.)
    const [dims, marked] = await tab.locator('.preview-host .page').evaluate(async (page) => {
      const copy = page.cloneNode(false);
      const doc = Object.assign(document.createElement('div'), { className: 'doc' });
      const line = Object.assign(document.createElement('p'), { textContent: 'A line of the note.' });
      doc.append(line);
      copy.append(doc);
      page.after(copy);
      const opacity = () => getComputedStyle(doc).opacity;
      copy.classList.remove('stale');
      const before = opacity();
      copy.classList.add('stale');
      const atOnce = opacity();
      await new Promise((resolve) => { setTimeout(resolve, 400); });
      const later = opacity();
      copy.classList.remove('stale');
      const after = opacity();
      line.classList.add('flash');
      const style = getComputedStyle(line);
      const flash = [style.animationName, style.animationDuration, style.backgroundColor !== 'rgba(0, 0, 0, 0)'];
      copy.remove();
      return [[before, atOnce, later, after], flash];
    });
    assert.deepEqual(dims, ['1', '1', '0.38', '1']);
    assert.deepEqual(marked, ['flash-still', '1.4s', true]);

    // What was changed is marked, counted, and can be the only thing shown.
    // (The last of them is the test's own: where it keeps the Python runtime.)
    const changed = [
      'appearance.uiFontSize', 'appearance.uiFont', 'appearance.motion', 'editor.fontSize', 'editor.lineNumbers', 'preview.fontFamily',
      'document.preamble', 'layout.previewSide', 'engine.pyodideUrl',
    ];
    assert.deepEqual(await tab.locator('.setting[data-changed]').evaluateAll((rows) => rows.map((element) => element.dataset.key)), changed);
    assert.equal(await tab.locator('.settings-cat', { hasText: 'Editor' }).locator('.settings-cat-count').innerText(), '2');
    await tab.locator('#settings-only-changed').check();
    assert.deepEqual(await shown(), changed);
    assert.match(await tab.locator('.settings-only').innerText(), /\(9\)/);

    // Back to the default: one setting, a category, everything. Each is said in the dialog, and can be taken back.
    const focused = () => tab.evaluate(() => document.activeElement.closest('.setting')?.dataset.key ?? document.activeElement.className);
    const said = () => tab.locator('.settings-notice-text').innerText();
    const undo = tab.locator('.settings-notice').getByRole('button', { name: 'Undo' });
    await row('appearance.uiFont').locator('.setting-reset').focus();
    await tab.keyboard.press('Enter');
    assert.equal(await setting('appearance.uiFont'), '');
    // The row is not one of those that were changed any more. It stays while it is worked on, and the focus in it.
    assert.equal(await focused(), 'appearance.uiFont');
    assert.equal(await said(), '\u201cInterface font\u201d is back to its default.');
    await undo.click();
    assert.equal(await setting('appearance.uiFont'), 'Verdana, sans-serif');
    assert.equal(await said(), 'Taken back.');
    assert.equal(await undo.isVisible(), false);
    await row('appearance.uiFont').locator('.setting-reset').click();
    await row('editor.lineNumbers').locator('.setting-reset').click();
    assert.equal(await tab.locator('.cm-lineNumbers').count(), 1);
    // A slider that passes its default on the way keeps its row under the hand.
    await row('editor.fontSize').locator('.setting-range').focus();
    await tab.keyboard.press('ArrowLeft');
    await tab.keyboard.press('ArrowLeft');
    assert.equal(await setting('editor.fontSize'), 14, 'at its default, on the way');
    assert.equal(await focused(), 'editor.fontSize');
    await tab.keyboard.press('ArrowLeft');
    assert.equal(await setting('editor.fontSize'), 13);
    assert.deepEqual(await shown(), changed, 'what is put back stays in sight until the list is asked for again');
    await tab.locator('#settings-only-changed').uncheck();
    await tab.locator('#settings-only-changed').check();
    assert.deepEqual(await shown(), changed.filter((key) => key !== 'editor.lineNumbers' && key !== 'appearance.uiFont'), 'and then it has left the list of what was changed');
    await tab.locator('#settings-only-changed').uncheck();
    await row('appearance.uiFontSize').locator('.setting-reset').click();
    assert.equal(await focused(), 'appearance.uiFontSize', 'the focus stays in the row');
    assert.equal(await tab.evaluate(() => getComputedStyle(document.body).fontSize), '13px');

    // "Defaults" puts back what is in sight: under a search, the rows that the search shows.
    await row('editor.lineNumbers').locator('.switch').click();
    await tab.locator('.settings-search').fill('line numbers gutter');
    assert.deepEqual(await shown(), ['editor.lineNumbers']);
    const defaults = tab.locator('.settings-category[aria-label="Editor"] .settings-restore');
    assert.equal(await defaults.getAttribute('title'), 'Put the 1 setting of Editor shown here back to its default');
    await defaults.click();
    assert.deepEqual([await setting('editor.lineNumbers'), await setting('editor.fontSize')], [true, 13], 'what the search hides is left alone');
    assert.equal(await said(), 'Editor: 1 setting is back to its default.');
    await undo.click();
    assert.equal(await setting('editor.lineNumbers'), false);
    await tab.locator('.settings-search').fill('');
    assert.equal(await defaults.getAttribute('title'), 'Put every setting of Editor back to its default');
    await defaults.click();
    // At once, although motion is stilled: a change that is not animated is not a short animation either.
    assert.equal(await editorFont(), '14px');
    assert.equal(await tab.locator('.cm-lineNumbers').count(), 1);
    assert.equal(await said(), 'Editor: 2 settings are back to their defaults.');

    await tab.getByRole('button', { name: 'Reset everything' }).click();
    const question = tab.locator('dialog.dialog:not(.settings)');
    assert.match(await question.locator('.dialog-title').innerText(), /Put every setting back/);
    assert.match(await question.locator('.dialog-text').innerText(), /nothing leaves the trash sooner than it would have/);
    await tab.getByRole('button', { name: 'Cancel' }).click();
    assert.equal(await setting('layout.previewSide'), 'below', 'not without a yes');
    await tab.getByRole('button', { name: 'Reset everything' }).click();
    await question.getByRole('button', { name: 'Reset everything' }).click();
    await until(() => tab.evaluate(() => Object.keys(globalThis.lemma.settings.overrides())), (keys) => keys.length === 0, 'every setting to be as it came');
    assert.equal(await focused(), 'settings-main');
    assert.equal(await tab.locator('#workspace').getAttribute('data-side'), 'right');
    assert.equal(await root((html) => html.dataset.motion), undefined);
    assert.equal(await tab.locator('.setting[data-changed]').count(), 0);
    assert.equal(await tab.getByRole('button', { name: 'Reset everything' }).isDisabled(), true);
    assert.equal(await said(), 'Every setting is back to its default.');
    await undo.click();
    assert.deepEqual([await setting('layout.previewSide'), await setting('appearance.motion'), await setting('document.preamble')], ['below', 'reduced', '\\newcommand{\\R}{\\mathbb{R}}'], 'all of it can be taken back');
    assert.equal(await tab.getByRole('button', { name: 'Reset everything' }).isDisabled(), false);

    // When the browser will not store the settings, that is said where it can be read.
    await tab.evaluate(() => {
      Storage.prototype.setItem = () => { throw new DOMException('The quota has been exceeded.', 'QuotaExceededError'); };
    });
    await row('editor.lineNumbers').locator('.switch').click();
    assert.match(await said(), /^The settings could not be stored/);
    assert.equal(await tab.locator('.settings-notice').getAttribute('data-tone'), 'error');
    assert.equal(await tab.locator('.settings-notice [role="alert"]').innerText(), await said(), 'and it is said aloud at once');
    assert.equal(await tab.locator('.cm-lineNumbers').count(), 0, 'what was set holds all the same');
    await closeSettings();
    await visitor.close();
  });

  await step('colours and the table of shortcuts are changed row by row', async () => {
    const { visitor, tab, setting, row, token, openSettings, closeSettings } = await visit();
    await engineReadyIn(tab);
    await openSettings();

    // An accent of one's own: the colour, and the ink that reads on it.
    const accent = row('appearance.accent');
    assert.equal(await accent.locator('.setting-hex').inputValue(), '');
    assert.equal(await accent.locator('.setting-well').inputValue(), '#f3d67a', 'the well shows the theme\u2019s accent while there is none of one\u2019s own');
    await accent.locator('.setting-hex').fill('#FF0000');
    await accent.locator('.setting-hex').press('Enter');
    assert.equal(await setting('appearance.accent'), '#ff0000');
    assert.deepEqual([await token('accent'), await token('accent-ink'), await token('doc-accent')], ['#ff0000', '#111111', '#ff0000']);
    await accent.locator('.setting-hex').fill('red');
    await accent.locator('.setting-hex').press('Enter');
    assert.match(await accent.locator('.setting-problem').innerText(), /#1a2b3c/);
    assert.equal(await setting('appearance.accent'), '#ff0000');
    assert.equal(await accent.locator('.setting-hex').inputValue(), '#ff0000');
    // The ink is worked out for a colour that is all there: one that lets the background through is not an accent.
    await accent.locator('.setting-hex').fill('#ff000040');
    await accent.locator('.setting-hex').press('Enter');
    assert.match(await accent.locator('.setting-problem').innerText(), /solid colour/);
    assert.equal(await setting('appearance.accent'), '#ff0000');
    // An accent is one colour for every theme: where it will be hard to see in this one, that is said. It is still set.
    await accent.locator('.setting-hex').fill('#1c2a26');
    await accent.locator('.setting-hex').press('Enter');
    assert.equal(await setting('appearance.accent'), '#1c2a26');
    assert.match(await accent.locator('.setting-remark').innerText(), /^In this theme the colour is close to the (background|paper of the note) \(1\.\d : 1\), and will be hard to see there\.$/);
    await tab.evaluate(() => globalThis.lemma.settings.set('appearance.theme', 'daylight'));
    assert.equal(await accent.locator('.setting-remark').isVisible(), false, 'in a light theme it is not');
    await tab.evaluate(() => globalThis.lemma.settings.reset('appearance.theme'));
    assert.equal(await accent.locator('.setting-remark').isVisible(), true);
    await accent.locator('.setting-reset').click();
    assert.equal(await accent.locator('.setting-remark').isVisible(), false);
    assert.equal(await token('accent'), '#f3d67a');

    // Any one colour of the theme: it begins as the theme has it, and is taken out again.
    const colors = row('appearance.colors');
    await colors.getByRole('button', { name: 'Replace a colour' }).click();
    assert.deepEqual(await setting('appearance.colors'), { bg: '#16201d' });
    assert.equal(await tab.evaluate(() => document.activeElement.tagName), 'SELECT');
    await colors.locator('.setting-table-row.colors .setting-hex').fill('#000000');
    await colors.locator('.setting-table-row.colors .setting-hex').press('Enter');
    assert.equal(await tab.evaluate(() => getComputedStyle(document.body).backgroundColor), 'rgb(0, 0, 0)');
    // The row is given another colour to replace: it begins again as the theme has that one. The black
    // that was chosen for the background is not a colour for the paper because the paper was named.
    const paper = (await token('paper')).toLowerCase();
    const colorRows = colors.locator('.setting-table-row.colors:not(.setting-table-head)');
    await colorRows.locator('select').selectOption({ label: 'Note: paper' });
    assert.deepEqual(await setting('appearance.colors'), { paper });
    assert.equal(await colorRows.locator('.setting-hex').inputValue(), paper);
    assert.equal(await token('bg'), '#16201d', 'the background is the theme\u2019s again');
    await colorRows.locator('.setting-hex').fill('#000000');
    await colorRows.locator('.setting-hex').press('Enter');
    assert.equal(await tab.locator('.pane-preview').evaluate((pane) => getComputedStyle(pane).backgroundColor), 'rgb(0, 0, 0)');
    await colors.getByRole('button', { name: 'Replace a colour' }).click();
    assert.deepEqual(Object.keys(await setting('appearance.colors')), ['paper', 'bg']);
    assert.equal(await colors.locator('.setting-table-row.colors select').first().locator('option').count(), await colors.locator('.setting-table-row.colors select').last().locator('option').count(), 'a colour is offered in one row only');

    // What cannot be a colour stays where it was typed, is marked, and is said; the other row is set all the same.
    const second = colorRows.nth(1);
    await second.locator('.setting-hex').fill('red');
    await second.locator('.setting-hex').press('Enter');
    assert.deepEqual(await setting('appearance.colors'), { paper: '#000000' });
    assert.equal(await second.locator('.setting-hex').inputValue(), 'red');
    assert.equal(await second.locator('.setting-hex').getAttribute('aria-invalid'), 'true');
    assert.match(await colors.locator('.setting-problem').innerText(), /^Left out: \u201cred\u201d is not a colour/);
    await picture2(tab, 'settings-colours');
    // Text is read on a background: that one has to be all there. The selection is laid over the text,
    // and stays as thin as it was when another colour is chosen for it in the well.
    await second.locator('.setting-hex').fill('#10101080');
    await second.locator('.setting-hex').press('Enter');
    assert.match(await colors.locator('.setting-problem').innerText(), /^Left out: Background has to be a solid colour/);
    await second.locator('select').selectOption({ label: 'Selection' });
    assert.equal(await colors.locator('.setting-problem').isVisible(), false);
    const thin = (await setting('appearance.colors')).selection;
    assert.match(thin, /^#[0-9a-f]{8}$/, 'it begins as the theme has it, which lets the text through');
    await colorRows.nth(1).locator('.setting-well').fill('#ff0000');
    assert.equal((await setting('appearance.colors')).selection, `#ff0000${thin.slice(7)}`);
    await colors.getByRole('button', { name: /^Remove/ }).first().click();
    await colors.getByRole('button', { name: /^Remove/ }).first().click();
    assert.deepEqual(await setting('appearance.colors'), {});
    assert.equal(await row('appearance.colors').getAttribute('data-changed'), null);

    // The table of math shortcuts: a row is added, and what is wrong with one is said.
    const table = row('editor.mathShortcutTable');
    const before = Object.keys(await setting('editor.mathShortcutTable')).length;
    await table.locator('summary').click();
    assert.equal(await table.locator('.setting-table-row:not(.setting-table-head)').count(), before);
    await table.getByRole('button', { name: 'Add a row' }).click();
    await tab.keyboard.type('~=');
    await tab.keyboard.press('Tab');
    await tab.keyboard.type('\\approx ');
    await tab.keyboard.press('Tab');
    assert.equal((await setting('editor.mathShortcutTable'))['~='], '\\approx ');
    assert.match(await table.locator('summary').innerText(), new RegExp(`^${before + 1} rows`));
    await table.getByRole('button', { name: 'Add a row' }).click();
    await tab.keyboard.type('x');
    await tab.keyboard.press('Tab');
    await tab.keyboard.type('\\times ');
    await tab.keyboard.press('Tab');
    assert.match(await table.locator('.setting-problem').innerText(), /\u201cx\u201d does nothing: What is typed has to be 2 to 8 characters long/);
    assert.equal(await table.locator('.setting-table-row input[aria-invalid="true"]').count(), 2);
    // A name that is in the table already: the second row is marked and left out, and the first one stands.
    const rowsOf = table.locator('.setting-table-row:not(.setting-table-head)');
    const lastName = () => rowsOf.last().locator('input').first();
    const lastValue = () => rowsOf.last().locator('input').nth(1);
    await lastName().fill('~=');
    await lastName().press('Tab');
    assert.match(await table.locator('.setting-problem').innerText(), /\u201c~=\u201d is in the table twice: the second one is left out/);
    assert.deepEqual(await rowsOf.evaluateAll((list) => list.slice(-2).map((element) => element.querySelector('input').getAttribute('aria-invalid'))), [null, 'true']);
    let now = await setting('editor.mathShortcutTable');
    assert.deepEqual([now['~='], 'x' in now, Object.keys(now).length], ['\\approx ', false, before + 1]);
    // A row that waits to be put right does not hold the table: what is typed into the others is set.
    await rowsOf.nth(before).locator('input').nth(1).fill('\\simeq ');
    await rowsOf.nth(before).locator('input').nth(1).press('Tab');
    assert.equal((await setting('editor.mathShortcutTable'))['~='], '\\simeq ');
    assert.equal(await rowsOf.count(), before + 2, 'and the row that waits is still on screen');
    await picture2(tab, 'settings-table');
    // More than a row can hold is not thrown away either: it is said, and stays to be shortened.
    await lastName().fill('zz');
    await lastValue().fill('x'.repeat(2100));
    await lastValue().press('Tab');
    assert.match(await table.locator('.setting-problem').innerText(), /^Left out: what \u201czz\u201d stands for can be 2000 characters long at most/);
    assert.equal((await lastValue().inputValue()).length, 2100);
    assert.equal('zz' in await setting('editor.mathShortcutTable'), false);
    await table.getByRole('button', { name: /^Remove/ }).last().click();
    assert.equal(await table.locator('.setting-problem').isVisible(), false);
    // A name made of digits does not send its row to the top of the table, nor the focus away from it.
    await table.getByRole('button', { name: 'Add a row' }).click();
    await tab.keyboard.type('12');
    await tab.keyboard.press('Tab');
    await tab.keyboard.type('\\frac{1}{2}');
    await tab.keyboard.press('Tab');
    now = await setting('editor.mathShortcutTable');
    assert.equal(now['12'], '\\frac{1}{2}', 'the keys were still in the row when its second half was typed');
    assert.equal(await lastName().inputValue(), '12', 'and the row is where it was added');
    await table.getByRole('button', { name: /^Remove/ }).last().click();
    assert.equal(await table.locator('.setting-problem').isVisible(), false);
    assert.equal(Object.keys(await setting('editor.mathShortcutTable')).length, before + 1);
    await closeSettings();

    // And the new shortcut works where it is typed.
    await tab.locator('.cm-content').click();
    await tab.keyboard.press('Control+End');
    await tab.keyboard.type('\n\n$a ~=', { delay: 5 });
    assert.match(await tab.evaluate(() => globalThis.lemma.editor.text.split('\n').pop()), /^\$a \\simeq \$$/);
    await visitor.close();
  });

  await step('settings are written as JSON, and travel as a file', async () => {
    const { visitor, tab, setting, openSettings, closeSettings } = await visit();
    const runtime = await setting('engine.pyodideUrl');
    const elsewhere = 'https://runtime.example.net/pyodide/';
    const said = () => tab.locator('.settings-notice-text').innerText();
    const undo = tab.locator('.settings-notice').getByRole('button', { name: 'Undo' });
    const problem = tab.locator('.settings-json > .setting-problem');
    const question = tab.locator('dialog.dialog:not(.settings)');
    await openSettings();
    await tab.getByRole('button', { name: 'As JSON' }).click();
    const text = tab.locator('.settings-json-text');
    assert.deepEqual(JSON.parse(await text.inputValue()), { 'engine.pyodideUrl': runtime });
    assert.equal(await tab.locator('.settings-main').isVisible(), false);

    // All of it or none of it: with a line that cannot be, nothing changes, and what was typed is still there.
    const typed = JSON.stringify({ 'engine.pyodideUrl': runtime, 'editor.fontSize': 20, 'editor.tabSize': 'wide', 'no.such': 1 });
    await text.fill(typed);
    await tab.getByRole('button', { name: 'Apply' }).click();
    assert.equal(await setting('editor.fontSize'), 14);
    assert.match(await problem.innerText(), /^Nothing was applied\. 2 lines cannot be:/);
    assert.deepEqual(await problem.locator('li').allInnerTexts(), ['editor.tabSize It has to be a number.', 'no.such There is no setting of this name.']);
    assert.equal(await text.inputValue(), typed);
    await picture2(tab, 'settings-json');
    await text.fill('{ "editor.fontSize": ');
    await tab.getByRole('button', { name: 'Apply' }).click();
    assert.match(await problem.innerText(), /^This is not JSON/);
    await text.fill('[1, 2]');
    await tab.getByRole('button', { name: 'Apply' }).click();
    assert.match(await problem.innerText(), /Settings are written as/);
    assert.equal(await text.inputValue(), '[1, 2]');
    await text.fill(JSON.stringify({ 'engine.pyodideUrl': runtime, 'editor.fontSize': 20 }));
    await tab.getByRole('button', { name: 'Apply' }).click();
    assert.equal(await setting('editor.fontSize'), 20);
    assert.equal(await problem.isVisible(), false);
    assert.equal(await said(), 'Applied: 1 setting changed.');
    assert.deepEqual(JSON.parse(await text.inputValue()), { 'editor.fontSize': 20, 'engine.pyodideUrl': runtime }, 'what is shown is what is set');

    // Where the Python runtime is downloaded from decides what runs in the page: pasted text does not
    // change that without a question, which shows the address in full and has "no" at hand.
    await text.fill(JSON.stringify({ 'engine.pyodideUrl': elsewhere, 'editor.fontSize': 22 }));
    await tab.getByRole('button', { name: 'Apply' }).click();
    assert.equal(await question.locator('.dialog-title').innerText(), 'Change what this page loads?');
    assert.equal(await question.locator('.dialog-list code').innerText(), elsewhere);
    assert.equal(await tab.evaluate(() => document.activeElement.textContent), 'Leave it as it is');
    await tab.keyboard.press('Enter');
    await until(() => problem.innerText(), (message) => /^Nothing was applied\. \u201cPython runtime URL\u201d would have changed\./.test(message), 'the answer to be said');
    assert.deepEqual([await setting('engine.pyodideUrl'), await setting('editor.fontSize')], [runtime, 20]);
    // An address that could not be one is refused outright, like any value that cannot be.
    await text.fill(JSON.stringify({ 'engine.pyodideUrl': 'http://runtime.example.net/pyodide/' }));
    await tab.getByRole('button', { name: 'Apply' }).click();
    assert.match(await problem.locator('li').innerText(), /^engine\.pyodideUrl It has to be an https:\/\/ address/);
    assert.equal(await question.count(), 0);

    // What is written here by hand is not written over when a setting changes meanwhile: that is said, with a way to read them again.
    await tab.evaluate(() => globalThis.lemma.settings.set('editor.tabSize', 4));
    assert.match(await text.inputValue(), /^\{"engine\.pyodideUrl":"http:\/\/runtime/);
    assert.match(await tab.locator('.settings-json > .setting-remark').innerText(), /^The settings have changed since this was written\./);
    await tab.getByRole('button', { name: 'Read them again' }).click();
    assert.deepEqual(JSON.parse(await text.inputValue()), { 'editor.fontSize': 20, 'editor.tabSize': 4, 'engine.pyodideUrl': runtime });
    assert.equal(await tab.locator('.settings-json > .setting-remark').isVisible(), false);
    await tab.evaluate(() => globalThis.lemma.settings.reset('editor.tabSize'));
    assert.deepEqual(JSON.parse(await text.inputValue()), { 'editor.fontSize': 20, 'engine.pyodideUrl': runtime }, 'text that nobody has written in follows the settings');
    await tab.getByRole('button', { name: 'As JSON' }).click();
    assert.equal(await tab.locator('.settings-main').isVisible(), true);
    assert.equal(await tab.locator('.setting[data-key="editor.fontSize"] .setting-number').inputValue(), '20');

    // Out as a file, and in again.
    const [download] = await Promise.all([tab.waitForEvent('download'), tab.getByRole('button', { name: 'Export' }).click()]);
    assert.match(download.suggestedFilename(), /^lemma-settings-\d{4}-\d\d-\d\d\.json$/);
    const file = JSON.parse(await readFile(await download.path(), 'utf8'));
    assert.equal(file.kind, 'lemma-settings');
    assert.deepEqual(file.settings, { 'editor.fontSize': 20, 'engine.pyodideUrl': runtime });

    const give = async (name, content) => {
      const [chooser] = await Promise.all([tab.waitForEvent('filechooser'), tab.getByRole('button', { name: 'Import\u2026', exact: true }).click()]);   // not the key of the command "Import files…"
      await chooser.setFiles({ name, mimeType: 'application/json', buffer: Buffer.from(content) });
    };
    // A file sets what it names and nothing else: one that holds a theme changes the theme.
    await give('mine.json', JSON.stringify({ ...file, settings: { 'appearance.theme': 'midnight', 'editor.wordWrap': false, 'editor.tabSize': 'wide', 'old.setting': true } }));
    await until(() => setting('appearance.theme'), (theme) => theme === 'midnight', 'the settings of the file');
    assert.deepEqual([await setting('editor.fontSize'), await setting('engine.pyodideUrl'), await setting('editor.wordWrap')], [20, runtime, false], 'what the file does not name is as it was');
    // What it did is said in the dialog: nothing behind a dialog can be read for certain, or reached.
    assert.equal(await said(), '2 settings taken from mine.json. Not understood, and left out: editor.tabSize (It has to be a number); old.setting (There is no setting of this name).');
    assert.equal(await tab.locator('.settings-notice [role="status"]').innerText(), await said(), 'it is read aloud, in its turn');
    assert.equal(await tab.locator('.toast').count(), 0);
    assert.equal(await tab.locator('.settings-notice').evaluate((element) => {
      const box = element.getBoundingClientRect();
      return document.elementFromPoint(box.x + 30, box.y + box.height / 2)?.closest('.settings-notice') === element;
    }), true, 'and nothing lies over it');
    await undo.click();
    assert.deepEqual([await setting('appearance.theme'), await setting('editor.wordWrap'), await setting('editor.fontSize')], ['chalkboard', true, 20]);

    // A theme that also says where to download the runtime from, and to fetch pictures from the web
    // again (which was switched off here): that is asked first, nothing is taken while the question
    // waits, and "no" takes the rest.
    await tab.evaluate(() => globalThis.lemma.settings.set('preview.remoteImages', false));
    await give('theme.json', JSON.stringify({ kind: 'lemma-settings', settings: { 'appearance.theme': 'paper', 'engine.pyodideUrl': elsewhere, 'preview.remoteImages': true } }));
    await question.waitFor({ timeout: STEP_TIMEOUT });
    assert.match(await question.locator('.dialog-text').innerText(), /^\u201ctheme\.json\u201d would change settings that decide what Lemma downloads/);
    assert.deepEqual((await question.locator('.dialog-list dt').allInnerTexts()).sort(), ['Load web images', 'Python runtime URL']);
    assert.equal(await setting('appearance.theme'), 'chalkboard');
    await picture2(tab, 'settings-question');
    await question.getByRole('button', { name: 'Leave them as they are' }).click();
    await until(() => setting('appearance.theme'), (theme) => theme === 'paper', 'the rest of the file');
    assert.deepEqual([await setting('engine.pyodideUrl'), await setting('preview.remoteImages')], [runtime, false]);
    assert.match(await said(), /^1 setting taken from theme\.json\. Left as they were: \u201c[^\u201d]+\u201d, \u201c[^\u201d]+\u201d\.$/);
    assert.equal(await tab.locator('.settings-notice').getAttribute('data-tone'), 'warn');
    await picture2(tab, 'settings-notice');
    // With a yes they are taken too, and that can be taken back like the rest.
    await give('theme.json', JSON.stringify({ kind: 'lemma-settings', settings: { 'preview.remoteImages': true } }));
    await question.getByRole('button', { name: 'Change it' }).click();
    await until(() => setting('preview.remoteImages'), (on) => on === true, 'the setting to be taken with a yes');
    await undo.click();
    assert.equal(await setting('preview.remoteImages'), false);

    await give('notes.json', JSON.stringify({ notes: [{ text: 'not settings' }] }));
    await until(said, (message) => /holds no Lemma settings/.test(message), 'the file to be refused, and that to be said');
    assert.equal(await tab.locator('.settings-notice [role="alert"]').innerText(), await said());
    assert.equal(await tab.locator('.settings-notice [role="status"]').innerText(), '');
    assert.equal(await setting('appearance.theme'), 'paper');

    // A file of settings that is dropped on the window is not a note. While a question waits nothing
    // can be dropped behind it; afterwards the file is left out, and it is said where it belongs.
    const drop = (name, content) => tab.evaluate(([fileName, fileText]) => {
      const data = new DataTransfer();
      data.items.add(new File([fileText], fileName, { type: 'application/json' }));
      const send = (type) => document.body.dispatchEvent(new DragEvent(type, { dataTransfer: data, bubbles: true, cancelable: true }));
      send('dragenter');
      const offered = !document.querySelector('.drop-target').hidden;
      send('dragover');
      send('drop');
      return offered;
    }, [name, content]);
    assert.equal(await drop('lemma-settings.json', JSON.stringify(file)), false, 'no place to drop is offered behind a dialog');
    await closeSettings();
    assert.equal(await drop('lemma-settings.json', JSON.stringify(file)), true);
    await until(() => tab.locator('.toast').allInnerTexts(), (messages) => messages.some((message) => /lemma-settings\.json \(a file of settings: import it in the settings\)/.test(message)), 'the file to be left out, and why');
    assert.equal(await tab.locator('.note-row').count(), 1, 'no note was made of it, either time');
    await visitor.close();
  });

  await step('a setting changed in one tab is changed in the other, and each window keeps its own layout', async () => {
    const { visitor, tab, app, setting } = await visit();
    const other = listen(await visitor.newPage());
    await other.goto(origin + BASE);
    await other.locator('.note-row').first().waitFor({ timeout: STEP_TIMEOUT });
    const there = (key) => other.evaluate((name) => globalThis.lemma.settings.get(name), key);
    const themeThere = () => other.evaluate(() => document.documentElement.dataset.theme);

    await tab.locator('#theme-menu').click();
    await tab.locator('.menu-item', { hasText: 'Blueprint' }).click();
    await until(themeThere, (theme) => theme === 'blueprint', 'the other tab to take the theme');

    // The sidebar is closed there: it stays open here. And what that tab stores does not undo the theme.
    await other.locator('#sidebar-toggle').click();
    assert.equal(await there('layout.sidebar'), false);
    await other.evaluate(() => globalThis.lemma.settings.set('editor.fontSize', 17));
    await until(() => setting('editor.fontSize'), (size) => size === 17, 'this tab to take the size');
    assert.equal(await setting('layout.sidebar'), true);
    assert.equal(await tab.locator('#sidebar').isVisible(), true);
    assert.equal(JSON.parse(await tab.evaluate(() => localStorage.getItem('lemma.settings')))['appearance.theme'], 'blueprint');

    // The dialog, open here, follows what is changed there.
    await tab.locator('#open-settings').click();
    await other.evaluate(() => globalThis.lemma.settings.set('editor.fontSize', 21));
    await until(() => tab.locator('.setting[data-key="editor.fontSize"] .setting-number').inputValue(), (value) => value === '21', 'the open dialog to show the new size');
    assert.equal(await app((lemma) => lemma.settings.get('layout.sidebar')), true);

    // A tab that comes back, from the background or from where the browser keeps a page it may show
    // again, has heard nothing meanwhile: it takes what is stored before it stores anything itself.
    const storeBehind = (size) => tab.evaluate((to) => {
      const stored = JSON.parse(localStorage.getItem('lemma.settings'));
      localStorage.setItem('lemma.settings', JSON.stringify({ ...stored, 'editor.fontSize': to }));       // no event says so to the tab that writes
    }, size);
    await storeBehind(23);
    await tab.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    assert.equal(await setting('editor.fontSize'), 23);
    await storeBehind(24);
    await tab.evaluate(() => globalThis.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
    assert.equal(await setting('editor.fontSize'), 24);
    assert.equal(await setting('layout.sidebar'), true, 'and its own layout stays its own');
    await visitor.close();
  });

  await step('on a narrow screen the settings fill it, and nothing spills sideways', async () => {
    const { visitor, tab, openSettings } = await visit({ width: 390, height: 800 });
    // The palette first: as wide as the screen lets it be, with what is in it inside it.
    await tab.locator('#open-palette').click();
    await tab.locator('dialog.palette[open]').waitFor({ timeout: STEP_TIMEOUT });
    const palette = await tab.locator('dialog.palette').boundingBox();
    assert.ok(palette.x >= 0 && palette.x + palette.width <= 390, JSON.stringify(palette));
    for (const selector of ['.palette-field', '.palette-list', '.palette-foot']) {
      const [scroll, client] = await tab.locator(selector).evaluate((element) => [element.scrollWidth, element.clientWidth]);
      assert.ok(scroll <= client, `${selector} is ${scroll} wide in ${client}`);
    }
    await tab.keyboard.press('Escape');
    await until(() => tab.locator('dialog.palette').count(), (count) => count === 0, 'the palette to close');
    await openSettings();
    const box = await tab.locator('dialog.settings').boundingBox();
    assert.deepEqual([box.x, box.y, box.width, box.height], [0, 0, 390, 800]);
    const nav = await tab.locator('.settings-nav').boundingBox();
    assert.ok(nav.height < 60, 'the categories lie in a row');
    for (const selector of ['.settings-main', '.settings-head', '.settings-foot']) {
      const [scroll, client] = await tab.locator(selector).evaluate((element) => [element.scrollWidth, element.clientWidth]);
      assert.ok(scroll <= client, `${selector} is ${scroll} wide in ${client}`);
    }
    // A control is under its explanation, not squeezed beside it.
    const text = await tab.locator('.setting[data-key="appearance.themeLight"] .setting-text').boundingBox();
    const control = await tab.locator('.setting[data-key="appearance.themeLight"] .setting-control').boundingBox();
    assert.ok(control.y >= text.y + text.height - 1);
    await picture2(tab, 'settings-narrow');
    // The category at the end of the row comes into sight when the list gets there.
    await tab.locator('.settings-main').evaluate((main) => { main.scrollTop = main.scrollHeight; });
    await until(() => tab.locator('.settings-cat[aria-current="true"] > span:first-child').innerText(), (name) => name === 'Engine', 'the last category to be marked');
    const engine = await tab.locator('.settings-cat[aria-current="true"]').boundingBox();
    assert.ok(engine.x >= 0 && engine.x + engine.width <= 390, 'and it is in sight');
    await visitor.close();
  });

  /* ── the keys of other editors ── */
  await step('Emacs and Vim edit the source with their own keys, and a suggestion is taken as before', async () => {
    const { visitor, tab, app } = await visit();
    await tab.waitForFunction(() => document.querySelector('#status-timing').textContent.trim() !== '', null, { timeout: BOOT_TIMEOUT });   // the engine is there to suggest
    const text = () => app((lemma) => lemma.editor.text);
    const cursor = () => app((lemma) => {
      const { main } = lemma.editor.view.state.selection;
      const line = lemma.editor.view.state.doc.lineAt(main.head);
      return [line.number, main.head - line.from];
    });
    const selected = () => app((lemma) => lemma.editor.view.state.selection.main.to - lemma.editor.view.state.selection.main.from);
    const write = (source, at = source.length) => tab.evaluate(([doc, pos]) => {
      const { view } = globalThis.lemma.editor;
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: doc }, selection: { anchor: pos } });
      view.focus();
    }, [source, at]);
    const editWith = async (name, mark) => {
      await tab.evaluate((keys) => { globalThis.lemma.settings.set('editor.keymap', keys); }, name);
      if (mark) await tab.locator(mark).waitFor({ state: 'attached', timeout: STEP_TIMEOUT });
      else await until(() => tab.locator('.cm-vimMode, .cm-emacsMode').count(), (count) => count === 0, 'the standard keys to be back');
    };
    const takeSuggestion = async () => {
      await tab.keyboard.type('$\\al', { delay: 30 });
      await until(
        () => tab.evaluate(() => document.querySelector('.cm-tooltip-autocomplete:not(.cm-tooltip-autocomplete-disabled) li[aria-selected] .cm-completionLabel')?.textContent ?? null),
        (label) => label === '\\alpha', '\\alpha to be suggested',
      );
      await tab.waitForTimeout(150);        // a list that has just opened ignores the keyboard for a moment
      await tab.keyboard.press('Enter');
    };
    const lines = 'one\ntwo words\nthree';

    // Emacs. Ctrl+A is the beginning of the line and not all of the text, Ctrl+F goes forward and
    // does not look for anything; a line is killed and yanked elsewhere, and Ctrl+/ takes that back.
    await editWith('emacs', '.cm-emacsMode');
    await write(lines, 7);
    await tab.keyboard.press('Control+a');
    assert.deepEqual([await cursor(), await selected()], [[2, 0], 0]);
    await tab.keyboard.press('Control+e');
    assert.deepEqual(await cursor(), [2, 9]);
    await tab.keyboard.press('Control+b');
    await tab.keyboard.press('Control+b');
    assert.deepEqual(await cursor(), [2, 7]);
    await tab.keyboard.press('Control+f');
    assert.deepEqual(await cursor(), [2, 8]);
    assert.equal(await tab.locator('.cm-search').count(), 0);
    await tab.keyboard.press('Control+a');
    await tab.keyboard.press('Control+k');
    assert.equal(await text(), 'one\n\nthree');
    await tab.keyboard.press('Control+n');
    await tab.keyboard.press('Control+e');
    await tab.keyboard.press('Control+y');
    assert.equal(await text(), 'one\n\nthreetwo words');
    await tab.keyboard.press('Control+/');
    assert.equal(await text(), 'one\n\nthree');
    // Two keys, one after the other: Ctrl+X and then H is all of the text.
    await tab.keyboard.press('Control+x');
    await tab.keyboard.press('h');
    assert.deepEqual([await selected(), await text()], [10, 'one\n\nthree'], 'the h was a key and not a letter');
    await tab.keyboard.press('Control+g');
    await write('');
    await takeSuggestion();
    assert.equal(await text(), '$\\alpha$');

    // Vim. Keys are commands, until text is to be put in.
    await editWith('vim', '.cm-vimMode');
    await write(lines, 7);
    await tab.keyboard.press('Escape');
    await tab.keyboard.type('gg');
    assert.deepEqual(await cursor(), [1, 0]);
    await tab.keyboard.type('dd');
    assert.equal(await text(), 'two words\nthree');
    await tab.keyboard.type('u');
    assert.equal(await text(), lines);
    await tab.keyboard.type('jA!');
    await tab.keyboard.press('Escape');
    assert.equal(await text(), 'one\ntwo words!\nthree');
    await tab.keyboard.type(':');
    await tab.locator('.cm-vim-panel input').first().waitFor({ timeout: STEP_TIMEOUT });
    await tab.keyboard.press('Escape');
    await write('');
    await tab.keyboard.type('i');
    await takeSuggestion();
    await tab.keyboard.press('Escape');
    assert.equal(await text(), '$\\alpha$');

    // The keys every text field has are back when they are asked for.
    await editWith('default');
    await write(lines, 7);
    await tab.keyboard.press('Control+a');
    assert.equal(await selected(), lines.length);
    await tab.keyboard.type('x');
    assert.equal(await text(), 'x');
    await visitor.close();
  });

  /* ── Hebrew: a note written from the right ── */
  const openHebrew = async (visited) => {
    const { tab } = visited;
    const more = tab.getByRole('button', { name: 'More about notes' });
    if (!(await more.isVisible())) await tab.locator('#sidebar-toggle').click();   // a drawer, on a narrow screen: its list is filled when it opens
    await tab.locator('.note-row').first().waitFor({ timeout: STEP_TIMEOUT });
    await more.click();
    await tab.locator('.menu-item', { hasText: 'Open the example in Hebrew' }).click();
    const sheet = tab.locator('.preview-host .page');
    await until(() => sheet.getAttribute('dir'), (dir) => dir === 'rtl', 'the note to be set from the right');
    await until(() => sheet.locator('.tex:not(.tex-done)').count(), (count) => count === 0, 'every formula to be typeset');
    assert.equal(await sheet.locator('.tex-failed').count(), 0);
    return { ...visited, sheet };
  };
  const hebrewNote = async (viewport) => openHebrew(await visit(viewport));

  await step('a note in Hebrew is set from the right, with the names Hebrew has for things', async () => {
    const { visitor, tab, app, sheet } = await hebrewNote();
    assert.equal(await sheet.locator('.doc').getAttribute('lang'), 'he');
    assert.equal(await sheet.locator('.doc-title').innerText(), 'רציפות במידה שווה');
    assert.match(await tab.title(), /^רציפות במידה שווה/);
    assert.equal(await sheet.locator('.toc-title').innerText(), 'תוכן העניינים');
    assert.match(await sheet.locator('.doc-date').innerText(), /^\d{1,2} ב[א-ת]+ \d{4}$/);
    assert.deepEqual(await sheet.locator('.thm-name').allInnerTexts(), ['הגדרה 1', 'משפט 1', 'הערה 1']);
    assert.equal(await sheet.locator('.proof-head').innerText(), 'הוכחה.');
    assert.deepEqual(await sheet.locator('.lvl-2 > li > .item-label').allInnerTexts(), ['(א)', '(ב)']);
    assert.match(await sheet.locator('a.ref', { hasText: 'משפט' }).first().innerText(), /^משפט\s1$/);
    await until(() => tab.locator('#status-problems').innerText(), (text) => /No problems/.test(text), 'the note to compile cleanly');

    // Where things stand: what a line begins with is on the right.
    const box = (selector, nth = 0) => sheet.locator(selector).nth(nth).boundingBox();
    const heading = await box('h2.sec');
    const number = await box('h2.sec > .sec-num');
    assert.ok(Math.abs((number.x + number.width) - (heading.x + heading.width)) < 1, 'the number of a section is where its line begins');
    const theorem = sheet.locator('.thm').first();
    assert.deepEqual(await theorem.evaluate((element) => [getComputedStyle(element).borderRightWidth, getComputedStyle(element).borderLeftWidth]), ['3px', '0px']);
    const label = await box('.lvl-1 > li > .item-label');
    const body = await box('.lvl-1 > li > .item-body');
    assert.ok(label.x >= body.x + body.width - 1, 'the number of an item is to the right of the item');
    const cells = sheet.locator('.tabular tr').first().locator('td');
    assert.equal(await cells.first().innerText(), 'פונקציה');
    assert.ok((await cells.first().boundingBox()).x > (await cells.last().boundingBox()).x, 'the first column is the one on the right');
    const marker = await box('.marker');
    const sheetBox = await sheet.boundingBox();
    assert.ok(marker.x > sheetBox.x + sheetBox.width / 2, 'the bar beside the block being edited');

    // A formula is not turned round: its parts stand from the left, and its number where the line ends.
    const formula = sheet.locator('p > .tex').first();
    assert.equal(await formula.evaluate((element) => getComputedStyle(element).direction), 'ltr');
    assert.equal(await formula.evaluate((element) => getComputedStyle(element.parentElement).direction), 'rtl');
    const parts = await formula.locator('.katex-html .mord, .katex-html .mrel').evaluateAll((spans) => spans.map((span) => [span.textContent, span.getBoundingClientRect().left]));
    assert.ok(parts.length >= 3 && parts.every(([, left], index) => index === 0 || left >= parts[index - 1][1] - 0.5), JSON.stringify(parts));
    const display = sheet.locator('#eq-1');
    assert.equal(await display.locator('.katex-display.leqno').count(), 1);
    const tag = await display.locator('.katex-tag').boundingBox();
    const whole = await display.boundingBox();
    assert.ok(tag.x - whole.x < 8, 'the number of an equation is on the left');
    assert.match(await display.locator('.katex-html .text').first().innerText(), /אבל/);

    // What is written in English in it is set from the left, block by block.
    const english = sheet.locator('h2.sec[dir="ltr"]');
    assert.match(await english.innerText(), /English, in the same note/);
    const englishNumber = await english.locator('.sec-num').boundingBox();
    assert.ok(Math.abs(englishNumber.x - (await english.boundingBox()).x) < 1);
    assert.equal(await sheet.locator('p[dir="ltr"]').count(), 1);
    assert.equal(await sheet.locator('p[dir="ltr"] span[dir="rtl"][lang="he"]').innerText(), 'משפט שלם בעברית');
    // In the contents its line is a line of the list: the number in the column of the numbers, the words from the left.
    assert.equal(await sheet.locator('.toc li[dir]').count(), 0);
    assert.equal(await sheet.locator('.toc li span[dir="ltr"]').innerText(), 'English, in the same note');
    const numbers = await sheet.locator('.toc .toc-num').evaluateAll((all) => all.map((number) => Math.round(number.getBoundingClientRect().right)));
    assert.ok(numbers.length === 4 && numbers.every((right) => right === numbers[0]), JSON.stringify(numbers));

    // The outline is written as the note is, and the list of notes shows the name as it reads.
    await tab.getByRole('tab', { name: 'Outline' }).click();
    assert.equal(await tab.locator('.outline-list').getAttribute('dir'), 'rtl');
    const entry = tab.locator('.outline-go').first();
    assert.ok((await entry.locator('.outline-number').boundingBox()).x > (await entry.locator('.outline-title').boundingBox()).x);
    await tab.getByRole('tab', { name: 'Notes' }).click();
    const name = tab.locator('.note-name', { hasText: 'רציפות במידה שווה' });
    assert.equal(await name.evaluate((element) => getComputedStyle(element).direction), 'rtl');
    assert.equal(await tab.locator('.note-name', { hasText: 'Welcome to Lemma' }).evaluate((element) => getComputedStyle(element).direction), 'ltr');
    await picture2(tab, 'hebrew');

    // Asked for in so many words, the language and the direction are what was asked for.
    await app((lemma) => lemma.settings.set('document.language', 'en'));
    await until(() => sheet.locator('.thm-name').first().innerText(), (text) => text === 'Definition 1', 'the names to be English');
    assert.equal(await sheet.getAttribute('dir'), 'ltr');
    assert.ok(await sheet.locator('.doc > [dir="rtl"]').count() > 8, 'each block is still written from its own side');
    assert.equal(await sheet.locator('h2.sec[dir="ltr"]').count(), 0);
    assert.equal(await sheet.locator('#eq-1 .katex-display.leqno').count(), 0, 'and the number of an equation is on the right again');
    await app((lemma) => { lemma.settings.reset('document.language'); lemma.settings.set('document.direction', 'ltr'); });
    await until(() => sheet.locator('.doc > [dir], .doc p[dir], .doc li[dir], .doc table[dir]').count(), (count) => count === 0, 'every block to be set from the left');
    assert.equal(await sheet.getAttribute('dir'), 'ltr');
    // A name in Hebrew still reads from the right, where it stands.
    assert.equal(await sheet.locator('.thm-head').first().getAttribute('dir'), 'rtl');
    assert.equal(await sheet.locator('.thm-name').first().innerText(), 'הגדרה 1');
    await app((lemma) => lemma.settings.reset('document.direction'));
    await until(() => sheet.getAttribute('dir'), (dir) => dir === 'rtl', 'the note to be set from the right again');
    await visitor.close();
  });

  /* The fonts that drew the text of an element, as the browser tells: the text it holds itself and
     that of the elements directly in it (an emphasised word, a word in another language), and
     nothing deeper. Each as [the family as the font's file names it, whether it is a font of the
     page and not one of the computer]. */
  const drawnWith = async (tab, find) => {
    const line = await tab.context().newCDPSession(tab);
    try {
      await line.send('DOM.enable');
      await line.send('CSS.enable');
      await line.send('DOM.getDocument');
      const { result } = await line.send('Runtime.evaluate', { expression: `(${find})()` });
      const { nodeId } = await line.send('DOM.requestNode', { objectId: result.objectId });
      const { fonts } = await line.send('CSS.getPlatformFontsForNode', { nodeId });
      return fonts.map((font) => [font.familyName, font.isCustomFont]);
    } finally {
      await line.detach();
    }
  };

  await step('the Hebrew of a note is set in the face that comes with the page: its file is fetched for a note with Hebrew and for no other, before the engine has answered, and never where the computer\u2019s own face is asked for', async () => {
    assert.ok(hebrewFiles.length > 0 && hebrewFiles.every((file) => file.endsWith('.woff2')), `the stylesheet names the files of the face (${hebrewFiles.join(', ')})`);
    const visited = await visit();
    const { visitor, tab, app, token } = visited;
    const fetched = (since = 0) => askedFor.get(visitor).slice(since).filter((path) => path.startsWith('vendor/fonts/'));
    const faces = () => tab.evaluate(() => [...document.fonts].filter((font) => font.family.replace(/["']/g, '') === 'Lemma Hebrew').map((font) => font.status));
    const title = () => document.querySelector('.preview-host').shadowRoot.querySelector('.doc-title');
    const ofThePage = (fonts) => fonts.some(([family, own]) => own && !family.startsWith('KaTeX'));
    const typeset = async () => {
      await engineReadyIn(tab);
      await until(() => app((lemma) => !lemma.compiler.stale && !lemma.preview.busy && lemma.compiler.shown !== null), Boolean, 'the preview to catch up');
      await until(() => tab.locator('.preview-host .tex:not(.tex-done)').count(), (count) => count === 0, 'every formula to be typeset');
    };

    // The note a visitor meets has no Hebrew. All of it is on the page, and the file was not asked for.
    await typeset();
    assert.match(await tab.locator('.preview-host .doc-title').innerText(), /Welcome to Lemma/);
    assert.ok(askedFor.get(visitor).some((path) => path.startsWith('vendor/katex/fonts/')), 'the fonts of the formulas were asked for');
    assert.deepEqual(fetched(), []);
    assert.deepEqual(await faces(), hebrewFiles.map(() => 'unloaded'));
    // Nor is it for the signs the file has that are no script's, none of which the font of the formulas
    // has: a hyphen as a pasted text may have it, the two dots over a letter as a mark of their own, a
    // circle for a mark to stand on, the marks that turn a line round. And not for another script.
    await app((lemma) => {
      const { view } = lemma.editor;
      view.dispatch({ changes: { from: view.state.doc.length, insert: '\n\nSigns: co\u2010operate, nai\u0308ve, \u25cc\u0307, left\u200e\u200f\u200c\u200dright, \u0416, \u0627.\n' } });
    });
    await tab.locator('.preview-host .doc p', { hasText: 'Signs: co' }).waitFor({ timeout: STEP_TIMEOUT });
    await typeset();
    await tab.evaluate(() => document.fonts.ready);
    assert.deepEqual(fetched(), []);
    assert.deepEqual(await faces(), hebrewFiles.map(() => 'unloaded'));

    // A note with Hebrew: the file is fetched, once, and the letters are drawn with it.
    const { sheet } = await openHebrew(visited);
    await until(faces, (statuses) => statuses.every((status) => status === 'loaded'), 'the face to be there');
    assert.deepEqual(fetched().sort(), [...hebrewFiles].sort());
    const drawn = await until(() => drawnWith(tab, title), ofThePage, 'the title to be set in the face of the page');
    assert.ok(drawn.every(([, own]) => own), `no letter of the title is in a font of the computer: ${JSON.stringify(drawn)}`);
    // The Latin beside it keeps the font of the formulas, which comes first in the list.
    const list = () => sheet.locator('.doc').evaluate((doc) => getComputedStyle(doc).fontFamily.replace(/["']/g, ''));
    assert.match(await list(), /^KaTeX_Main, .*, Lemma Hebrew, Lemma Hebrew Book, Georgia, /);
    const mixed = await drawnWith(tab, () => document.querySelector('.preview-host').shadowRoot.querySelector('p[dir="ltr"]'));
    assert.ok(mixed.some(([family]) => family === 'KaTeX_Main') && ofThePage(mixed) && mixed.every(([, own]) => own), JSON.stringify(mixed));
    // So do the full stops, the commas and the digits of a line of Hebrew: nothing in it is in a font of the computer.
    const line = await drawnWith(tab, () => [...document.querySelector('.preview-host').shadowRoot.querySelectorAll('.doc p:not([dir])')].find((p) => /[\u05d0-\u05ea]/.test(p.textContent) && /[.,]/.test(p.textContent)));
    assert.ok(line.some(([family]) => family === 'KaTeX_Main') && ofThePage(line) && line.every(([, own]) => own), JSON.stringify(line));
    // The name of a theorem is bold, and its bold is the face's own: drawn the same where the browser
    // is told to thicken nothing itself, and not as the regular letters are.
    const name = sheet.locator('.thm-name').first();
    assert.deepEqual(await name.evaluate((element) => [element.textContent.trim(), getComputedStyle(element).fontWeight]), ['הגדרה 1', '700']);
    assert.ok(ofThePage(await drawnWith(tab, () => document.querySelector('.preview-host').shadowRoot.querySelector('.thm-name'))));
    const widths = await tab.evaluate(async () => {
      const probe = (style) => {
        const span = document.body.appendChild(document.createElement('span'));
        span.style.cssText = `position: absolute; visibility: hidden; white-space: nowrap; font: ${style} 64px "Lemma Hebrew"`;
        span.textContent = 'הגדרה משפט הוכחה';
        return span;
      };
      const spans = [probe('400'), probe('700'), probe('700')];
      spans[2].style.fontSynthesis = 'none';
      await document.fonts.load('700 64px "Lemma Hebrew"', 'ה');
      const measured = spans.map((span) => span.getBoundingClientRect().width);
      for (const span of spans) span.remove();
      return measured;
    });
    assert.ok(widths[1] === widths[2] && Math.abs(widths[1] - widths[0]) > 1, `regular, bold, bold that the browser may not make: ${widths.join(', ')} px`);
    // What Hebrew is written with beside its letters is the face's own as well: the maqaf, the geresh
    // and the gershayim, the points under and in the letters, the sheqel sign. The example has none of them.
    await app((lemma) => {
      const { view } = lemma.editor;
      view.dispatch({ changes: { from: view.state.doc.length, insert: '\n\nסימנים: בית\u05beספר, ג\u05f3ירפה, צה\u05f4ל, ש\u05b8\u05c1לו\u05b9ם, 5 \u20aa.\n' } });
    });
    const signs = () => [...document.querySelector('.preview-host').shadowRoot.querySelectorAll('.doc p')].find((p) => p.textContent.startsWith('סימנים:'));
    await sheet.locator('.doc p', { hasText: 'סימנים:' }).waitFor({ timeout: STEP_TIMEOUT });
    await typeset();
    const marks = await until(() => drawnWith(tab, signs), ofThePage, 'the signs of Hebrew to be set');
    assert.ok(marks.every(([, own]) => own), `none of them is left to a font of the computer: ${JSON.stringify(marks)}`);
    assert.deepEqual(fetched().sort(), [...hebrewFiles].sort(), 'and nothing more was fetched for them');

    // A list of fonts from the settings has its own fonts first, and the Hebrew of the note behind them.
    await app((lemma) => lemma.settings.set('preview.fontFamily', 'Georgia, serif'));
    assert.equal(await list(), 'Georgia, Lemma Hebrew, Lemma Hebrew Book, serif');
    await until(() => drawnWith(tab, title), ofThePage, 'the title to be in the face of the page still: Georgia has no Hebrew');
    await app((lemma) => lemma.settings.reset('preview.fontFamily'));

    // The computer's own face, where it is asked for: the page's is out of the list, and draws nothing.
    await app((lemma) => lemma.settings.set('preview.hebrewFont', 'system'));
    assert.equal(await token('font-hebrew'), '"Lemma Hebrew Book"');
    assert.match(await list(), /^KaTeX_Main, .*, Computer Modern Serif, Lemma Hebrew Book, Georgia, /);
    await until(() => drawnWith(tab, title), (fonts) => fonts.length > 0 && !ofThePage(fonts), 'the title to be set in a font of the computer');
    // A visit that begins at the note in Hebrew, with that asked for: nothing of the face is fetched.
    let mark = askedFor.get(visitor).length;
    await tab.reload();
    await tab.waitForFunction(() => 'lemma' in globalThis, null, { timeout: STEP_TIMEOUT });
    await until(() => sheet.getAttribute('dir'), (dir) => dir === 'rtl', 'the note in Hebrew to be the one that opens', BOOT_TIMEOUT);
    await typeset();
    assert.equal(await sheet.locator('.doc-title').innerText(), 'רציפות במידה שווה');
    assert.ok(askedFor.get(visitor).slice(mark).some((path) => path.startsWith('vendor/katex/fonts/')), 'the page was fetched anew');
    assert.deepEqual(fetched(mark), []);
    assert.deepEqual(await faces(), hebrewFiles.map(() => 'unloaded'));
    assert.ok(!ofThePage(await drawnWith(tab, title)));

    // Asked for again, the face is fetched then, and the note is set in it.
    await app((lemma) => lemma.settings.reset('preview.hebrewFont'));
    assert.equal(await token('font-hebrew'), '"Lemma Hebrew", "Lemma Hebrew Book"');
    await until(() => drawnWith(tab, title), ofThePage, 'the title to be set in the face of the page again');
    const again = fetched(mark);
    assert.ok(again.length > 0 && again.every((path) => hebrewFiles.includes(path)) && new Set(again).size === again.length, JSON.stringify(again));

    // A visit that begins at a note with Hebrew: the file is asked for when the text is on its way to
    // the engine, and not when the engine has answered. (The engine is held back here: it has no runtime.)
    let release;
    const held = new Promise((free) => { release = free; });
    await visitor.route('**/pyodide/**', async (route) => {
      await held;
      await route.continue();
    });
    mark = askedFor.get(visitor).length;
    await tab.reload();
    await until(() => fetched(mark), (paths) => paths.length === hebrewFiles.length, 'the face to be asked for while the engine starts');
    assert.doesNotMatch(await tab.locator('#status-engine').innerText(), /Engine ready/);
    assert.equal(await tab.locator('.preview-host .doc-title').count(), 0, 'nothing of the note is on the page yet');
    release();
    await typeset();
    await until(() => drawnWith(tab, title), ofThePage, 'the title to be set in the face of the page');
    assert.deepEqual(fetched(mark).sort(), [...hebrewFiles].sort(), 'and it was fetched once');
    await visitor.close();
  });

  await step('in the source a line of Hebrew is written from the right, and its formulas and commands keep their order', async () => {
    const { visitor, tab, app, sheet } = await hebrewNote();
    const lines = () => tab.locator('.cm-line').evaluateAll((all) => all.map((line) => [line.getAttribute('dir'), line.textContent]));
    const shown = await lines();
    const of = (start) => shown.find(([, text]) => text.startsWith(start));
    assert.deepEqual(of('% A note in Hebrew')[0], null);
    assert.equal(of('\\title{רציפות')[0], 'rtl');
    assert.equal(of('\\author{Lemma}')[0], null);
    assert.equal(of('תהי $f')[0], 'rtl');
    assert.equal(of('\\begin{definition}[רציפות')[0], 'rtl');
    assert.equal(of('  |x - y| < \\delta')[0], null, 'a line of a formula is written from the left');
    const isolated = await tab.locator('.cm-line[dir="rtl"] .cm-ltr').allInnerTexts();
    for (const part of ['\\title', '$f \\colon I \\to \\mathbb{R}$', '$I$', '\\emph', '\\begin{definition}', '\\label{def:uniform}']) {
      assert.ok(isolated.includes(part), `${part} keeps its order: ${JSON.stringify(isolated.slice(0, 12))}`);
    }
    assert.deepEqual(await tab.locator('.cm-ltr').first().evaluate((part) => [getComputedStyle(part).direction, getComputedStyle(part).unicodeBidi]), ['ltr', 'isolate']);

    // On the screen: the words run to the left, the formula between them to the right.
    const places = await app((lemma) => {
      const { view } = lemma.editor;
      const text = view.state.doc.toString();
      const left = (pos, side) => view.coordsAtPos(pos, side).left;
      const formula = text.indexOf('$f \\colon');
      const close = text.indexOf('$', formula + 1);
      const first = text.indexOf('תהי');
      const next = text.indexOf('פונקציה', close);
      return { open: left(formula, 1), close: left(close, 1), first: left(first, 1), firstEnd: left(first + 3, -1), next: left(next, 1) };
    });
    assert.ok(places.open < places.close, `the formula reads from the left: ${JSON.stringify(places)}`);
    assert.ok(places.first > places.firstEnd, 'a Hebrew word reads from the right');
    assert.ok(places.first > places.close && places.next < places.open, 'and the formula stands between the word before it and the word after');

    // Typed, not loaded: a new line of Hebrew turns as it is written, and the note follows.
    await tab.getByRole('button', { name: 'New note', exact: true }).click();
    await until(() => app((lemma) => lemma.editor.text), (text) => text === '', 'an empty note');
    await tab.keyboard.type('Words in English come first.', { delay: 5 });
    await tab.keyboard.press('Enter');
    await tab.keyboard.press('Enter');
    await tab.keyboard.type('שלום לכולם, הנה נוסחה: $a^2 + b^2', { delay: 5 });
    assert.equal(await app((lemma) => lemma.editor.text), 'Words in English come first.\n\nשלום לכולם, הנה נוסחה: $a^2 + b^2$', 'the editor closed the formula as it always does');
    assert.deepEqual((await lines()).map(([dir]) => dir), [null, null, 'rtl']);
    assert.deepEqual(await tab.locator('.cm-line[dir="rtl"] .cm-ltr').allInnerTexts(), ['$a^2 + b^2$']);
    await until(() => sheet.locator('p').evaluateAll((all) => all.map((p) => p.getAttribute('dir'))), (dirs) => dirs.length === 2 && dirs[1] === 'rtl' && dirs[0] === null,
      'the Hebrew paragraph of an English note to be set from the right');
    assert.equal(await sheet.getAttribute('dir'), 'ltr');
    assert.equal(await sheet.locator('.doc').getAttribute('lang'), 'en');
    // More Hebrew than English: the note is a Hebrew one now, and the English paragraph the odd one out.
    await tab.keyboard.press('Control+End');
    await tab.keyboard.type(' ועוד כמה מילים בעברית, כדי שרוב המילים בפתק יהיו בעברית.', { delay: 2 });
    await until(() => sheet.getAttribute('dir'), (dir) => dir === 'rtl', 'the note to turn');
    await until(() => sheet.locator('p').evaluateAll((all) => all.map((p) => p.getAttribute('dir'))), (dirs) => dirs[0] === 'ltr' && dirs[1] === null, 'the English paragraph to say so');
    assert.equal(await sheet.locator('.doc').getAttribute('lang'), 'he');

    // The setting: every line from one side.
    await app((lemma) => lemma.settings.set('editor.direction', 'rtl'));
    await until(() => tab.locator('.cm-content').getAttribute('dir'), (dir) => dir === 'rtl', 'the editor to be written from the right');
    assert.equal(await tab.locator('.cm-line[dir]').count(), 0);
    assert.equal(await tab.locator('.cm-line').first().evaluate((line) => getComputedStyle(line).direction), 'rtl');
    await app((lemma) => lemma.settings.set('editor.direction', 'ltr'));
    await until(() => tab.locator('.cm-content').getAttribute('dir'), (dir) => dir === null, 'the editor to be written from the left');
    assert.equal(await tab.locator('.cm-line[dir], .cm-ltr').count(), 0);
    await app((lemma) => lemma.settings.reset('editor.direction'));
    await until(() => tab.locator('.cm-line[dir="rtl"]').count(), (count) => count === 1, 'each line to find its own side again');
    await visitor.close();
  });

  await step('in the source: Hebrew in a line from the left, in a comment, and in a line too long to be shown whole', async () => {
    const { visitor, tab, app } = await visit();
    const write = (text) => tab.evaluate((insert) => {
      const { view } = globalThis.lemma.editor;
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert } });
    }, text);
    const lines = () => tab.locator('.cm-line').evaluateAll((all) => all.map((line) => [line.getAttribute('dir'), [...line.querySelectorAll('.cm-ltr')].map((part) => part.textContent)]));

    // A line of English is not turned, and the formula between two Hebrew words of it is not turned with them.
    await write('We write שלום $-1$ עולם in an English line.\n% הערה בעברית עם \\ref{thm:a} ועם $x > 0$\nplain');
    await until(lines, (shown) => shown.length === 3 && shown[0][1].length === 1, 'the lines to be laid out');
    assert.deepEqual(await lines(), [[null, ['$-1$']], ['rtl', ['\\ref{thm:a}', '$x > 0$']], [null, []]]);
    const [minus, one] = await app((lemma) => {
      const { view } = lemma.editor;
      const at = view.state.doc.toString().indexOf('-1');
      return [view.coordsAtPos(at, 1).left, view.coordsAtPos(at + 1, 1).left];
    });
    assert.ok(minus < one, `the sign stands before its number: ${minus}, ${one}`);

    // A line too long to be shown whole is drawn in pieces. Each piece is not a line to lay out again:
    // that gave the editor every part twice, and it stopped asking.
    await app((lemma) => lemma.settings.set('editor.wordWrap', false));
    const unit = 'לפי משפט \\ref{thm:a} מתקיים $x>0$ ולכן ';
    await write(`${unit.repeat(150)}\n\nשורה $y$ קצרה`);
    await until(() => tab.locator('.cm-line[dir="rtl"]').count(), (count) => count === 2, 'the long line and the short one to be laid out');
    assert.ok(await app((lemma) => lemma.editor.view.visibleRanges.length) >= 2, 'the long line is drawn in pieces');
    await app((lemma) => lemma.editor.view.dispatch({ selection: { anchor: 3000 }, scrollIntoView: true }));
    await app((lemma) => {
      const { view } = lemma.editor;
      view.dispatch({ changes: { from: view.state.doc.length, insert: '\nעוד $z$ שורה' } });
    });
    await until(lines, (shown) => shown.length === 4 && shown[3][0] === 'rtl', 'a line written after it to be laid out as well');
    const shown = await lines();
    assert.deepEqual(shown.slice(1), [[null, []], ['rtl', ['$y$']], ['rtl', ['$z$']]]);
    assert.ok(shown[0][1].length >= 2 && shown[0][1].every((part) => part === '\\ref{thm:a}' || part === '$x>0$'), JSON.stringify(shown[0][1].slice(0, 6)));
    await visitor.close();
  });

  await step('in the source: what is selected in a line written both ways is what is painted, Home and End go to the ends of the row, the cursor keeps to the order of the screen, and a line of % signs is a line', async () => {
    const { visitor, tab, app } = await visit();
    const write = (text) => tab.evaluate((insert) => {
      const { view } = globalThis.lemma.editor;
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert }, selection: { anchor: 0 } });
      view.focus();
    }, text);
    /* Select the note from a to b, and wait until just that is painted as selected: every letter of it,
       and no other letter. (The editor paints the selection itself, a moment after it is made.) */
    const paint = async (a, b, what) => {
      await tab.evaluate(([anchor, to]) => globalThis.lemma.editor.view.dispatch({ selection: { anchor, head: to } }), [a, b]);
      await until(() => tab.evaluate(([from, to]) => {
        const { view } = globalThis.lemma.editor;
        const boxes = [...view.dom.querySelectorAll('.cm-selectionLayer .cm-selectionBackground')].map((box) => box.getBoundingClientRect());
        const wrong = [0, 0, 0];
        for (let pos = 0; pos < view.state.doc.length; pos += 1) {
          const letter = view.coordsForChar(pos);
          if (!letter || letter.right - letter.left < 1) continue;
          const [x, y] = [(letter.left + letter.right) / 2, (letter.top + letter.bottom) / 2];
          const inside = boxes.some((box) => x >= box.left - 0.5 && x <= box.right + 0.5 && y >= box.top - 0.5 && y <= box.bottom + 0.5);
          if (pos >= from && pos < to) wrong[inside ? 2 : 0] += 1;
          else if (inside) wrong[1] += 1;
        }
        return wrong;
      }, [a, b]), ([missed, others, shown]) => missed === 0 && others === 0 && (shown > 0 || a === b), `${what} to be painted as selected, and nothing else: [selected and not painted, painted and not selected, painted]`);
    };
    /* Put the cursor at a place and press a key: where the cursor is then. */
    const press = async (at, key) => {
      await tab.evaluate((anchor) => { const { view } = globalThis.lemma.editor; view.dispatch({ selection: { anchor } }); view.focus(); }, at);
      await tab.keyboard.press(key);
      return tab.evaluate(() => globalThis.lemma.editor.view.state.selection.main.head);
    };

    // The editor paints a selection itself, and reckoned where the selected text stands from the two
    // ends of each piece of a line that is written one way. In a line written both ways that fails
    // (vendor/README.md): Hebrew words with a formula or a number among them come last piece first,
    // and the first piece behind the selection ended the painting; a line begins on the screen where
    // its first words end if they are written the other way.
    const mixed = [
      'We call פונקציה $f(x)$ רציפה continuous on the line.',
      'Numbers only: שלום 123 עולם and on.',
      'The word for peace is שלום',
      'שלום is the word for peace',
      '\\item פריט ראשון ברשימה',
      'לכן $x > 0$',
      'plain',
    ];
    const text = mixed.join('\n');
    const starts = mixed.map((unused, index) => mixed.slice(0, index).join('\n').length + (index ? 1 : 0));
    await write(text);
    await until(() => tab.locator('.cm-ltr').allInnerTexts(), (parts) => parts.join() === '$f(x)$,\\item,$x > 0$', 'the lines to be laid out');
    assert.deepEqual(await tab.locator('.cm-line').evaluateAll((all) => all.map((one) => one.getAttribute('dir'))), [null, null, null, null, 'rtl', 'rtl', null]);
    for (const words of ['פונקציה', 'רציפה', 'call פונקציה $f(x', '$f(x)$', 'שלום 123 עולם', 'only: שלום 12', 'peace is שלום', 'שלום is', '\\item', 'item פריט', '$x > 0$', 'לכן $x']) {
      const from = text.indexOf(words);
      assert.equal(text.indexOf(words, from + 1), -1, `“${words}” is in the note once`);
      await paint(from, from + words.length, `“${words}”`);
    }
    for (const [index, line] of mixed.entries()) {
      // A line with the break at its end: the selection ends where the next line begins, and nothing
      // of that line is selected. (The whole of a line of Hebrew was painted there.)
      if (index + 1 < mixed.length) await paint(starts[index], starts[index + 1], `the line “${line}” and its end`);
      // From the end of a line to the end of the note, and from its beginning to the end of the line.
      await paint(starts[index] + line.length, text.length, `what follows “${line}”`);
      await paint(0, starts[index] + line.length, `the note down to the end of “${line}”`);
      // Home and End, from inside the line: its two ends in the text, wherever those are on the screen.
      assert.equal(await press(starts[index] + 3, 'End'), starts[index] + line.length, `End goes to the end of “${line}”`);
      assert.equal(await press(starts[index] + 3, 'Home'), starts[index], `Home goes to the beginning of “${line}”`);
    }

    // A line too long for one row is broken, and the space it is broken at goes to the end of its row,
    // whatever is written on either side of it: not where the editor reckons it. One line of English
    // with a Hebrew sentence in it, one of Hebrew with an English one, each broken inside the sentence.
    const long = [
      `${'word '.repeat(40)}${'שלום עולם '.repeat(12)}${'word '.repeat(40)}end`,
      `${'מילה '.repeat(40)}${'some words '.repeat(12)}${'מילה '.repeat(40)}סוף`,
    ];
    for (const line of long) {
      await write(`first\n${line}\nlast`);
      const rows = await until(() => tab.evaluate((length) => {
        const { view } = globalThis.lemma.editor;
        const found = [];
        for (let at = 0; at < length; at += 1) {
          const letter = view.coordsForChar(6 + at);
          if (!letter) return [];
          const row = found[found.length - 1];
          if (row && Math.abs(row.top - letter.top) < 6) row.to = 6 + at + 1;
          else found.push({ top: letter.top, from: 6 + at, to: 6 + at + 1 });
        }
        return found.map((row) => [row.from, row.to]);
      }, line.length), (found) => found.length >= 4, 'the long line to be broken into rows');
      assert.equal(await tab.locator('.cm-line').nth(1).getAttribute('dir'), line.startsWith('word') ? null : 'rtl');
      await paint(6, 6 + line.length, 'the long line');
      await paint(2, 6 + line.length + 3, 'the long line and what is around it');
      // (The last row may be a word: the rows that are long enough to have a middle are the ones looked at.)
      const whole = rows.filter(([from, to]) => to - from >= 20);
      assert.ok(whole.length >= rows.length - 1 && whole.length >= 4, `${whole.length} of ${rows.length} rows`);
      for (const [from, to] of whole) {
        await paint(from + 5, to, 'a row from its sixth letter to its end');
        await paint(from, to - 5, 'a row but for its last letters');
        await paint(from + 9, Math.min(to + 14, 6 + line.length), 'the end of a row and the beginning of the next');
        assert.equal(await press(from + 7, 'End'), to, 'End goes to the end of the row in the text');
        assert.equal(await press(from + 7, 'Home'), from, 'Home goes to the beginning of the row in the text');
      }
    }

    // In a line from the right, a command between words from the left is one piece with them. The
    // editor is told so: left to find it out, it sent the cursor through the pieces the wrong way.
    const line = 'משפט (Theorem \\ref{thm:main} below) הוא העיקר של הפרק הזה כולו';
    await write(`${line}\n\nplain`);
    await until(() => tab.locator('.cm-line[dir="rtl"] .cm-ltr').allInnerTexts(), (parts) => parts.join() === 'Theorem \\ref{thm:main} below', 'the stretch from the left to be one piece');
    const head = () => app((lemma) => {
      const { view } = lemma.editor;
      const { head: at, assoc } = view.state.selection.main;
      const place = view.coordsAtPos(at, assoc || 1);
      return [at, Math.round(place.left), Math.round(place.top)];
    });
    const stops = [await head()];
    for (let press = 0; press < line.length; press += 1) {
      await tab.keyboard.press('ArrowLeft');
      stops.push(await head());
    }
    assert.deepEqual(stops.map(([at]) => at).sort((a, b) => a - b), Array.from({ length: line.length + 1 }, (unused, index) => index), 'every place of the line is stopped at once');
    // (Where the line is broken, the next row begins at the right again.)
    const back = stops.filter(([, x, row], index) => index > 0 && row === stops[index - 1][2] && x > stops[index - 1][1] + 1);
    assert.deepEqual(back, [], 'the cursor never goes to the right in a row when the key says left');
    await paint(line.indexOf('Theorem'), line.indexOf('Theorem') + 7, 'a word of the stretch');

    // What follows a % is read as the line it would be, and so is what follows a % in that. An
    // address with thousands of them is still one line: read each inside the one before, it ran
    // out of stack, and the editor stopped laying out every line of the note.
    const address = `\\includegraphics[width=4cm]{data:image/svg+xml;charset=utf-8,${'%3Crect%20x%3D%221%22%2F%3E'.repeat(1000)}} איור`;
    await write(`שלום $x$ עולם\n\n${address}`);
    await until(() => tab.locator('.cm-line[dir="rtl"] .cm-ltr').allInnerTexts(), (parts) => parts.join() === '$x$', 'the lines to be laid out');
    assert.ok(await tab.locator('.cm-line').nth(2).innerText().then((text) => text.startsWith('\\includegraphics')), 'the long line is among those that are read');
    await app((lemma) => lemma.editor.view.dispatch({ changes: { from: 0, insert: 'עוד $y$ שורה\n' } }));
    await until(() => tab.locator('.cm-line[dir="rtl"] .cm-ltr').allInnerTexts(), (parts) => parts.join() === '$y$,$x$', 'a line typed beside it to be laid out as well');
    await visitor.close();
  });

  /* What is painted of the note to the left of its pane, where no scrolling reaches: [what, how far out]. */
  const lostOnTheLeft = (tab) => tab.locator('.preview-scroll').evaluate((pane) => {
    const page = pane.querySelector('.preview-host').shadowRoot.querySelector('.page');
    const edge = pane.getBoundingClientRect().left - pane.scrollLeft;
    const lost = [];
    for (const element of page.querySelectorAll('.doc *')) {
      if (element.closest('.katex-mathml')) continue;   // read aloud, never shown
      let { left, right, height } = element.getBoundingClientRect();
      if (right <= left || height === 0) continue;
      // Of what stands in a block that is scrolled by itself, what the block shows is all that is painted,
      // and the rest can be scrolled to. What a block cuts off without scrolling is lost for good.
      // (A formula cuts parts of its own drawing on purpose: the tail of a root, say.)
      let cut = null;
      for (let around = element.parentElement; around && around !== page; around = around.parentElement) {
        const flow = getComputedStyle(around).overflowX;
        if (flow === 'visible' || around.closest('.katex')) continue;
        const box = around.getBoundingClientRect();
        if (flow !== 'auto' && flow !== 'scroll' && left < box.left - 1) cut ??= String(around.className || around.tagName);
        left = Math.max(left, box.left);
        right = Math.min(right, box.right);
      }
      if (cut) lost.push([String(element.className || element.tagName), `cut off by ${cut}`]);
      else if (right > left && left < edge - 1) lost.push([String(element.className || element.tagName), Math.round(left - edge)]);
    }
    return lost.slice(0, 5);
  });

  await step('a note in Hebrew on a narrow screen spills to neither side, and what is too wide for a line can be scrolled to', async () => {
    const { visitor, tab, sheet } = await hebrewNote({ width: 390, height: 800 });
    await until(() => tab.getByRole('button', { name: 'More about notes' }).isVisible(), (visible) => !visible, 'the drawer to close over the note that was opened');
    const pane = () => tab.locator('.preview-scroll').evaluate((element) => [element.scrollWidth, element.clientWidth, element.scrollLeft]);
    for (const selector of ['.preview-scroll', '.cm-scroller']) {
      const [scroll, client, left] = await tab.locator(selector).evaluate((element) => [element.scrollWidth, element.clientWidth, element.scrollLeft]);
      assert.ok(scroll <= client + 1 && left === 0, `${selector} is ${scroll} wide in ${client}`);
    }
    const page = await sheet.boundingBox();
    assert.ok(page.x >= 0 && page.x + page.width <= 390.5, JSON.stringify(page));
    assert.deepEqual(await lostOnTheLeft(tab), []);
    assert.equal(await sheet.locator('.wide').count(), 0, 'no block of the example is scrolled by itself');
    await picture2(tab, 'hebrew-narrow');

    // A formula that no line can hold. A line from the right ends on the left, where the pane begins
    // and nothing scrolls to: the paragraph is scrolled by itself, and no other paragraph is.
    const write = (text) => tab.evaluate((insert) => {
      const { view } = globalThis.lemma.editor;
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert } });
    }, text);
    const matrix = '$\\begin{pmatrix} a_{11}+b_{11} & a_{12}+b_{12} & a_{13}+b_{13} & a_{14}+b_{14} & a_{15}+b_{15} & a_{16}+b_{16} \\end{pmatrix}$';
    const hebrew = 'משפט בעברית על פונקציות רציפות בקטע סגור וחסום, ועוד כמה מילים.';
    await write(`${hebrew}\n\nהמטריצה ${matrix} רחבה מן השורה.\n\n${hebrew}\n`);
    const wide = sheet.locator('p.wide');
    await until(() => wide.count(), (count) => count === 1, 'the paragraph that holds it to be scrolled by itself');
    assert.equal(await sheet.getAttribute('dir'), 'rtl');
    assert.match(await wide.innerText(), /^המטריצה/);
    assert.deepEqual(await sheet.locator('p').evaluateAll((all) => all.map((p) => getComputedStyle(p).overflowX)), ['visible', 'auto', 'visible']);
    assert.deepEqual(await lostOnTheLeft(tab), []);
    const [scroll, client] = await pane();
    assert.ok(scroll <= client + 1, `the pane is ${scroll} wide in ${client}`);
    const ends = await wide.evaluate((block) => {
      const formula = block.querySelector('.katex-html');
      const frame = block.getRootNode().host.parentElement.getBoundingClientRect();
      const seen = () => {
        const { left, right } = formula.getBoundingClientRect();
        return [Math.round(left - frame.left), Math.round(frame.right - right)];
      };
      const resting = seen();
      block.scrollLeft = -block.scrollWidth;
      const scrolled = [...seen(), block.scrollLeft];
      block.scrollLeft = 0;
      return { resting, scrolled };
    });
    assert.ok(ends.resting[0] < -50 && ends.resting[1] >= 0, `it begins in sight, and ends out of it: ${JSON.stringify(ends)}`);
    assert.ok(ends.scrolled[0] >= 0 && ends.scrolled[2] < -50, `and its end can be scrolled to: ${JSON.stringify(ends)}`);
    // Typed in while it is scrolled to its far end, the paragraph is built again, and is still there.
    const far = await wide.evaluate((block) => {
      block.scrollLeft = -block.scrollWidth;
      return block.scrollLeft;
    });
    await tab.evaluate(() => {
      const { view } = globalThis.lemma.editor;
      view.dispatch({ changes: { from: view.state.doc.toString().indexOf('רחבה מן'), insert: 'מאוד ' } });
    });
    await until(() => wide.innerText(), (text) => text.includes('מאוד רחבה'), 'the paragraph to be typeset again');
    await until(() => sheet.locator('p.wide .tex-done').count(), (count) => count === 1, 'and its formula');
    assert.equal(await wide.evaluate((block) => block.scrollLeft), far, 'it is scrolled as far as it was');
    await write(`${hebrew}\n\nהמטריצה ${matrix} רחבה מן השורה.\n\n${hebrew}\n`);
    await until(() => wide.innerText(), (text) => !text.includes('מאוד'), 'the paragraph as it was');
    // Sideways, and no other way. Something hangs below the last line of many a paragraph (the foot of
    // a tall formula does), and a block that scrolls could be moved up to it, by a selection dragged past its edge.
    assert.deepEqual(await wide.evaluate(async (block) => {
      const below = block.appendChild(Object.assign(document.createElement('span'), { textContent: 'x' }));
      below.style.cssText = 'position: relative; top: 3em';
      const room = block.scrollHeight - block.clientHeight;
      block.scrollTop = 9;
      const moved = block.scrollTop;
      await new Promise((done) => { requestAnimationFrame(() => requestAnimationFrame(done)); });
      const rests = block.scrollTop;
      below.remove();
      return [room > 9, moved, rests];
    }), [true, 9, 0]);

    // A paragraph from the left in the same note sticks out on the right, and the pane scrolls to it, as in any note.
    await write(`${hebrew}\n\nהמטריצה ${matrix} רחבה מן השורה.\n\n${hebrew}\n\nThe matrix ${matrix} is wider than its line.\n`);
    await until(() => sheet.locator('p[dir="ltr"] .tex-done').count(), (count) => count === 1, 'the paragraph in English');
    await until(pane, ([all, shown]) => all > shown + 50, 'the pane to scroll to what sticks out on the right');
    assert.equal(await sheet.locator('p.wide').count(), 1);
    assert.equal(await sheet.locator('p[dir="ltr"].wide').count(), 0);
    assert.deepEqual(await lostOnTheLeft(tab), []);

    // A paragraph of Hebrew in a note in English: the same, in a note that is laid out from the left.
    const english = 'A sentence in English about continuous functions on a closed and bounded interval, and a few more words.';
    await write(`${english}\n\nהמטריצה ${matrix} רחבה.\n\n${english}\n`);
    await until(() => sheet.locator('p[dir="rtl"].wide').count(), (count) => count === 1, 'the Hebrew paragraph of an English note to be scrolled by itself');
    assert.equal(await sheet.getAttribute('dir'), 'ltr');
    assert.deepEqual(await lostOnTheLeft(tab), []);
    assert.ok((await pane())[0] <= (await pane())[1] + 1);

    // The label of an item is a line of its own beside the item's text. One too long for its line is
    // scrolled by itself, and leaves the text its room.
    await write(`${hebrew}\n\n\\begin{itemize}\n\\item[תווית ${matrix}] פריט ראשון.\n\\item פריט שני.\n\\end{itemize}\n`);
    await until(() => sheet.locator('.item-label.wide').count(), (count) => count === 1, 'the label to be scrolled by itself');
    assert.deepEqual(await lostOnTheLeft(tab), []);
    const item = await sheet.locator('li').first().evaluate((li) => {
      const label = li.querySelector('.item-label');
      const formula = label.querySelector('.katex-html');
      label.scrollLeft = -label.scrollWidth;
      const reached = formula.getBoundingClientRect().left >= label.getBoundingClientRect().left - 1;
      label.scrollLeft = 0;
      return { text: li.querySelector('.item-body').getBoundingClientRect().width, reached };
    });
    assert.ok(item.text > 80 && item.reached, JSON.stringify(item));
    assert.ok((await pane())[0] <= (await pane())[1] + 1);
    await write(`${english}\n\nהמטריצה ${matrix} רחבה.\n\n${english}\n`);
    await until(() => sheet.locator('p[dir="rtl"].wide').count(), (count) => count === 1, 'the note of the step before');

    // On a screen wide enough for the formula the paragraph is one like any other again.
    await tab.setViewportSize({ width: 1800, height: 800 });
    await until(() => sheet.locator('.wide').count(), (count) => count === 0, 'the paragraph to be left alone where its line is long enough');
    await tab.setViewportSize({ width: 390, height: 800 });
    await until(() => sheet.locator('p[dir="rtl"].wide').count(), (count) => count === 1, 'and to be scrolled by itself again on the narrow one');
    await visitor.close();
  });

  await step('the example in Hebrew at every width, from a narrow phone to a wide window: nothing is past the page, no formula is parted from what is written against it, and nothing is scrolled by itself but a displayed formula on a screen too narrow for it', async () => {
    const { visitor, tab, app, sheet } = await hebrewNote({ width: 1000, height: 800 });
    // The note alone, as wide as the window.
    await app((lemma) => {
      lemma.settings.set('layout.mode', 'preview');
      lemma.settings.set('layout.sidebar', false);
    });
    await until(
      () => tab.evaluate(() => [...document.fonts].filter((font) => font.family.replace(/["']/g, '') === 'Lemma Hebrew').map((font) => font.status)),
      (statuses) => statuses.length > 0 && statuses.every((status) => status === 'loaded'), 'the face of the note\u2019s Hebrew to be there',
    );
    await tab.evaluate(() => document.fonts.ready);
    const laidOut = () => tab.evaluate(() => new Promise((done) => { requestAnimationFrame(() => requestAnimationFrame(done)); }));
    const measured = () => tab.locator('.preview-scroll').evaluate((pane) => {
      const page = pane.querySelector('.preview-host').shadowRoot.querySelector('.page');
      const doc = page.querySelector('.doc');
      const frame = pane.getBoundingClientRect();
      // What is painted to either side of the pane. Of what stands in a block that scrolls, what the block shows.
      const past = [];
      for (const element of doc.querySelectorAll('*')) {
        if (element.closest('.katex-mathml')) continue;   // read aloud, never shown
        let { left, right, height } = element.getBoundingClientRect();
        if (right <= left || height === 0) continue;
        for (let around = element.parentElement; around && around !== page; around = around.parentElement) {
          if (getComputedStyle(around).overflowX === 'visible' || around.closest('.katex')) continue;
          const box = around.getBoundingClientRect();
          left = Math.max(left, box.left);
          right = Math.min(right, box.right);
        }
        if (right > left && (left < frame.left - 1 || right > frame.left + pane.clientWidth + 1)) {
          past.push(`${element.className || element.tagName}: ${Math.round(left - frame.left)} to ${Math.round(right - frame.left)}`);
        }
      }
      // Every character written against a formula, and the part of the formula it is written against:
      // the two are on one line.
      const parts = (formula) => [...formula.querySelectorAll('.katex-html > .katex-base')];
      const formula = (node) => node?.nodeType === 1 && node.matches('.tex');
      let pairs = 0;
      const parted = [];
      for (const word of doc.querySelectorAll('.tex-word')) {
        const nodes = [...word.childNodes];
        nodes.forEach((node, index) => {
          if (node.nodeType !== 3 || node.data.length === 0) return;
          const against = (part, at, follows) => {
            if (!part) return;
            const range = document.createRange();
            range.setStart(node, at);
            range.setEnd(node, at + 1);
            const mark = range.getBoundingClientRect();
            const box = part.getBoundingClientRect();
            pairs += 1;
            if (follows ? mark.top > box.bottom - 4 : box.top > mark.bottom - 4) parted.push(word.textContent.slice(0, 40));
          };
          if (formula(nodes[index - 1])) against(parts(nodes[index - 1]).pop(), 0, true);
          if (formula(nodes[index + 1])) against(parts(nodes[index + 1])[0], node.data.length - 1, false);
        });
      }
      // What is scrolled by itself: a block that has more in it than it shows, and shows the rest when it is scrolled.
      const scrolled = [...doc.querySelectorAll('*')].filter((element) => {
        const flow = getComputedStyle(element).overflowX;
        return (flow === 'auto' || flow === 'scroll') && element.scrollWidth > element.clientWidth + 1;
      }).map((element) => `${element.className || element.tagName}: ${element.scrollWidth} px in ${element.clientWidth}`);
      return { wider: pane.scrollWidth - pane.clientWidth, past: past.slice(0, 4), pairs, parted, alone: doc.querySelectorAll('.wide').length, scrolled };
    });
    const seen = [];
    for (let width = 260; width <= 1000; width += 5) {
      await tab.setViewportSize({ width, height: 800 });
      await laidOut();
      seen.push({ width, ...(await measured()), lost: await lostOnTheLeft(tab) });
    }
    const at = (wrong) => seen.filter(wrong).map(({ width, ...rest }) => `${width} px: ${JSON.stringify(rest)}`);
    assert.equal(seen.length, 149);
    assert.ok(seen.every(({ pairs }) => pairs >= 10), `the example has formulas with something written against them (${seen[0].pairs} places)`);
    assert.deepEqual(at(({ wider }) => wider > 1), [], 'the pane is nowhere wider than what it shows');
    assert.deepEqual(at(({ past, lost }) => past.length > 0 || lost.length > 0), [], 'nothing is painted past the page');
    assert.deepEqual(at(({ parted }) => parted.length > 0), [], 'no formula is parted from what is written against it');
    // A paragraph of the example is nowhere too wide for its line. A displayed formula is, on the
    // narrowest screens, and is scrolled by itself there: that is seen, and nothing else is. From the
    // width of a phone on, every formula is shown whole: the letters of the note are no wider than that.
    assert.deepEqual(at(({ alone }) => alone > 0), [], 'no paragraph of the example is scrolled by itself');
    assert.ok(seen[0].scrolled.length > 0, `at ${seen[0].width} px a displayed formula is wider than its line, and that is seen`);
    assert.deepEqual(at(({ scrolled }) => scrolled.some((what) => !what.startsWith('katex-display'))), [], 'what is scrolled by itself is a displayed formula');
    assert.deepEqual(at(({ width, scrolled }) => width >= 390 && scrolled.length > 0), [], 'on a phone 390 px wide, and on all that is wider, nothing is scrolled by itself');
    assert.equal(await sheet.getAttribute('dir'), 'rtl');
    await visitor.close();
  });

  /* ── the palette, and the keys of the commands ── */
  const paletteOf = (tab) => ({
    open: tab.locator('dialog.palette[open]'),
    field: tab.locator('.palette-input'),
    labels: () => tab.locator('.palette-item .palette-label').allTextContents(),
    active: () => tab.locator('.palette-item[aria-selected="true"] .palette-label').textContent(),
    closed: () => until(() => tab.locator('dialog.palette').count(), (count) => count === 0, 'the palette to close'),
  });
  const inSource = (tab) => tab.evaluate(() => document.activeElement.closest('.cm-editor') !== null);
  const writeSource = (tab, source, at) => tab.evaluate(([doc, pos]) => {
    const { view } = globalThis.lemma.editor;
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: doc }, selection: { anchor: pos } });
    view.focus();
  }, [source, at]);
  /* A key as one keyboard or another sends it, to a tab of its own: what the key says, where it
     is, and the number Windows has for it. Held, it is sent again without having come up. */
  const ALT = 1;
  const keyboardOf = async (tab) => {
    const line = await tab.context().newCDPSession(tab);
    const send = (type, { key, code, keyCode, modifiers = 0 }, more = {}) => line.send('Input.dispatchKeyEvent', {
      type, key, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode, modifiers, ...more,
    });
    return {
      down: (event) => send('rawKeyDown', event),
      again: (event) => send('rawKeyDown', event, { autoRepeat: true }),
      up: (event) => send('keyUp', event),
      async press(event) {
        await send('rawKeyDown', event);
        await send('keyUp', event);
      },
    };
  };
  /* What became of each key that went down in a tab: the page's, or left to the browser. It is
     asked when everything on the page has heard the key. */
  const watchKeys = async (tab) => {
    await tab.evaluate(() => {
      globalThis.heard = [];
      addEventListener('keydown', (event) => {
        if (['Control', 'Alt', 'Shift', 'Meta'].includes(event.key)) return;
        setTimeout(() => globalThis.heard.push(`${event.key}: ${event.defaultPrevented ? 'the page\u2019s' : 'the browser\u2019s'}`), 0);
      }, true);
    });
    return async () => {
      await tab.waitForTimeout(60);
      return tab.evaluate(() => globalThis.heard.splice(0));
    };
  };

  await step('the palette finds a command by a few letters and runs it; its keys open it, turn its page and close it', async () => {
    const { visitor, tab, app } = await visit();
    const palette = paletteOf(tab);
    await tab.locator('.cm-content').click();
    await tab.keyboard.press('Control+Shift+P');
    await palette.open.waitFor({ timeout: STEP_TIMEOUT });
    assert.equal(await palette.field.inputValue(), '>');
    assert.equal(await tab.evaluate(() => document.activeElement.classList.contains('palette-input')), true);
    // Every command that can run but the one that opened the list, under its group, with its key beside it.
    const there = await app((lemma) => lemma.commands.list().filter((command) => command.enabled?.() !== false).length);
    assert.equal((await palette.labels()).length, there - 1);
    assert.deepEqual(await tab.locator('.palette-heading').allTextContents(), ['Go to', 'This note', 'All notes', 'Lessons', 'The window', 'Editing', 'Finding', 'Folding']);
    assert.equal(await tab.locator('.palette-item', { hasText: 'Print, or save as PDF' }).locator('kbd').innerText(), 'Ctrl+P');
    assert.equal(await tab.locator('.palette-item', { hasText: 'Empty the trash' }).count(), 0, 'there is nothing in the trash to empty');
    // The field is what the keys go to; it says which option is the active one.
    assert.equal(await palette.field.getAttribute('aria-activedescendant'), await tab.locator('.palette-item[aria-selected="true"]').getAttribute('id'));
    assert.equal(await tab.locator('.palette-item[aria-selected="true"]').count(), 1);
    await picture2(tab, 'palette');

    // A few letters: the commands that have them, the best first, the letters marked.
    await tab.keyboard.type('new note');
    assert.equal(await palette.active(), 'New note');
    assert.equal((await tab.locator('.palette-item[aria-selected="true"] mark').allTextContents()).join(''), 'Newnote');
    await tab.keyboard.press('Enter');
    await palette.closed();
    await until(() => tab.locator('.note-row').count(), (count) => count === 2, 'the new note');
    assert.equal(await inSource(tab), true, 'the focus is in the new note');
    await tab.keyboard.type('alpha');

    // What was run last comes first the next time. The arrows go round, and the pointer chooses by going somewhere.
    await tab.keyboard.press('F1');
    await palette.open.waitFor({ timeout: STEP_TIMEOUT });
    assert.deepEqual([await tab.locator('.palette-heading').first().textContent(), await palette.active()], ['Used lately', 'New note']);
    await tab.keyboard.press('ArrowUp');
    assert.equal(await palette.active(), 'Unfold everything');
    await tab.keyboard.press('ArrowDown');
    assert.equal(await palette.active(), 'New note');
    await tab.locator('.palette-item', { hasText: 'Search notes' }).hover();
    assert.equal(await palette.active(), 'Search notes');

    // A command of the editor runs in the source, where the cursor is.
    await palette.field.fill('>comment');
    assert.equal(await palette.active(), 'Comment the lines out, or in again');
    await tab.keyboard.press('Enter');
    await until(() => app((lemma) => lemma.editor.text), (text) => text === '% alpha', 'the line to be commented out');
    assert.equal(await inSource(tab), true);

    // The key of another page turns to it; the key of the page that is shown closes the palette.
    await tab.keyboard.press('Control+o');
    await palette.open.waitFor({ timeout: STEP_TIMEOUT });
    assert.equal(await palette.field.inputValue(), '');
    await tab.keyboard.press('Control+Shift+P');
    assert.equal(await palette.field.inputValue(), '>');
    await tab.keyboard.press('Control+Shift+P');
    await palette.closed();
    assert.equal(await inSource(tab), true, 'and the focus is where it was');
    // No other command runs behind it.
    await tab.keyboard.press('F1');
    await palette.open.waitFor({ timeout: STEP_TIMEOUT });
    await tab.keyboard.press('Control+Alt+n');
    assert.equal(await tab.locator('.note-row').count(), 2, 'no note was made behind the palette');
    // A click beside it closes it, and so does Escape. The button in the top bar opens it, and names the key.
    await tab.mouse.click(8, 400);
    await palette.closed();
    assert.equal(await tab.locator('#open-palette').getAttribute('title'), 'Every command (Ctrl+Shift+P)');
    await tab.locator('#open-palette').click();
    await palette.open.waitFor({ timeout: STEP_TIMEOUT });
    await tab.keyboard.type('zzzz');
    assert.equal(await tab.locator('.palette-empty').innerText(), 'No command is called that.');
    await tab.keyboard.press('Escape');
    await palette.closed();
    await visitor.close();
  });

  await step('the palette leads to a note and to a heading, and shows a theme before it is chosen', async () => {
    const { visitor, tab, app, root, setting } = await visit();
    const palette = paletteOf(tab);
    const theme = () => root((element) => element.dataset.theme);
    await tab.waitForFunction(() => document.querySelector('#status-timing').textContent.trim() !== '', null, { timeout: BOOT_TIMEOUT });   // the note is compiled
    await tab.locator('.cm-content').click();

    // The headings of this note, as it has them; one is found by its letters, and chosen.
    await tab.keyboard.press('Control+Alt+o');
    await palette.open.waitFor({ timeout: STEP_TIMEOUT });
    assert.equal(await palette.field.inputValue(), '@');
    const headings = await palette.labels();
    assert.deepEqual(headings.slice(0, 2), ['1 Mathematics', '2 Theorems and proofs']);
    const depth = (name) => tab.locator('.palette-item', { hasText: name }).evaluate((item) => getComputedStyle(item).paddingLeft);
    assert.ok(parseFloat(await depth('Theorem 1 (Euclid)')) > parseFloat(await depth('2 Theorems and proofs')), 'a theorem stands under its heading');
    await tab.keyboard.type('euclid');
    assert.deepEqual(await palette.labels(), ['Theorem 1 (Euclid)']);
    const line = Number((await tab.locator('.palette-detail').innerText()).replace('line ', ''));
    await tab.keyboard.press('Enter');
    await palette.closed();
    const cursorLine = () => app((lemma) => {
      const at = lemma.editor.view.state.doc.lineAt(lemma.editor.cursor);
      return [at.number, at.text];
    });
    assert.deepEqual(await cursorLine(), [line, '\\begin{theorem}[Euclid]\\label{thm:euclid}']);
    assert.equal(await inSource(tab), true);

    // A note, by its name and by what is written in it.
    await app((lemma) => { lemma.library.create({ text: 'An ideal is a kernel.', name: 'Ring theory' }); });
    await tab.keyboard.press('Control+o');
    await palette.open.waitFor({ timeout: STEP_TIMEOUT });
    assert.deepEqual(await palette.labels(), ['Ring theory', 'Welcome to Lemma']);
    assert.equal(await tab.locator('.palette-item', { hasText: 'Welcome to Lemma' }).locator('.palette-detail').innerText(), 'open now');
    await tab.keyboard.type('rng');
    assert.deepEqual(await palette.labels(), ['Ring theory']);
    await palette.field.fill('kernel');
    assert.deepEqual(await palette.labels(), ['Ring theory']);
    assert.equal(await tab.locator('.palette-detail').innerText(), 'An ideal is a kernel.');
    await tab.keyboard.press('Enter');
    await until(() => app((lemma) => lemma.editor.text), (text) => text === 'An ideal is a kernel.', 'the note to open');
    assert.equal(await inSource(tab), true);

    // A theme is shown when the list comes to it, and is gone again when the palette is left without choosing.
    const was = await theme();
    await tab.keyboard.press('Control+Alt+t');
    await palette.open.waitFor({ timeout: STEP_TIMEOUT });
    assert.equal(await tab.locator('.palette-name').innerText(), 'Theme');
    assert.equal(await palette.field.inputValue(), '');
    assert.equal(await palette.active(), 'Chalkboard', 'the list begins on the theme that is set');
    await tab.keyboard.type('mono');
    await until(theme, (id) => id === 'monokai', 'Monokai to be shown');
    assert.equal(await setting('appearance.theme'), 'chalkboard', 'shown, and not set');
    await picture2(tab, 'palette-theme');
    // Where nothing is found, nothing is shown: the field says so to those who do not see the list.
    await tab.keyboard.type('zz');
    assert.equal(await theme(), was);
    assert.deepEqual([await palette.field.getAttribute('aria-expanded'), await palette.field.getAttribute('aria-activedescendant')], ['false', null]);
    await tab.keyboard.press('Backspace');
    await tab.keyboard.press('Backspace');
    await until(theme, (id) => id === 'monokai', 'Monokai to be shown again');
    await tab.keyboard.press('Escape');
    await palette.closed();
    assert.equal(await theme(), was);
    await tab.keyboard.press('Control+Alt+t');
    await tab.keyboard.type('mono');
    await tab.keyboard.press('Enter');
    await palette.closed();
    assert.deepEqual([await setting('appearance.theme'), await theme()], ['monokai', 'monokai']);

    // Backspace in the empty field of such a page leads back to the commands; ? says what can be typed.
    await tab.keyboard.press('Control+Alt+t');
    await palette.open.waitFor({ timeout: STEP_TIMEOUT });
    await tab.keyboard.press('ArrowDown');
    await tab.keyboard.press('Backspace');
    assert.equal(await palette.field.inputValue(), '>');
    assert.equal(await tab.locator('.palette-name').isVisible(), false);
    assert.equal(await theme(), 'monokai', 'the theme that was only looked at is gone with its page');
    await palette.field.fill('?');
    assert.deepEqual(await palette.labels(), ['Notes', 'Commands', 'Headings of this note', 'Theme', 'Setting', 'Lesson']);
    await tab.locator('.palette-item', { hasText: 'Setting' }).click();
    assert.equal(await tab.locator('.palette-name').innerText(), 'Setting');
    // A setting is found by its name, and the settings open at it.
    await tab.keyboard.type('line numbers');
    assert.match(await tab.locator('.palette-item[aria-selected="true"]').innerText(), /^Line numbers\s+Editor \u00b7 on$/);
    await tab.keyboard.press('Enter');
    await tab.locator('dialog.settings[open]').waitFor({ timeout: STEP_TIMEOUT });
    assert.equal(await tab.locator('dialog.palette').count(), 0);
    assert.equal(await tab.evaluate(() => document.activeElement.closest('.setting')?.dataset.key), 'editor.lineNumbers');
    await visitor.close();
  });

  await step('a command is given another key: taken from the one that had it, said, undone, and put back', async () => {
    const { visitor, tab, app, setting, closeSettings } = await visit();
    const palette = paletteOf(tab);
    const keysRow = (id) => tab.locator(`.keys-row[data-command="${id}"]`);
    const chips = (id) => keysRow(id).locator('.keys-chip kbd').allInnerTexts();
    const listed = () => tab.locator('.keys-row').evaluateAll((rows) => rows.map((row) => row.dataset.command));
    const said = () => tab.locator('.settings-notice-text').innerText();
    const filter = tab.locator('.keys-filter');
    const openKeys = async () => {
      await tab.keyboard.press('F1');
      await palette.open.waitFor({ timeout: STEP_TIMEOUT });
      await tab.keyboard.type('change the keys');
      await tab.keyboard.press('Enter');
      await tab.locator('dialog.settings[open] .keys-row').first().waitFor({ timeout: STEP_TIMEOUT });
    };
    await tab.locator('.cm-content').click();
    await openKeys();
    assert.equal(await tab.evaluate(() => document.activeElement.classList.contains('keys-filter')), true, 'ready to look for a command');
    assert.equal((await listed()).length, await app((lemma) => lemma.commands.list().length), 'a row for every command');
    assert.deepEqual(await chips('compile.now'), ['Ctrl+Enter', 'Ctrl+S']);
    assert.equal(await tab.locator('.keys-row[data-changed]').count(), 0);
    assert.equal(await keysRow('note.duplicate').locator('.keys-nokey').innerText(), 'no key');
    const unnamed = await tab.locator('.keys').locator('input, button').evaluateAll((controls) => controls
      .filter((control) => !(control.getAttribute('aria-label') || control.textContent.trim()))
      .map((control) => control.outerHTML.slice(0, 80)));
    assert.deepEqual(unnamed, [], 'every control says what it is');
    // By a word of its name, or by a key.
    await tab.keyboard.type('print');
    assert.deepEqual(await listed(), ['note.print']);
    await filter.fill('ctrl+enter');
    assert.deepEqual(await listed(), ['compile.now']);
    await filter.fill('print');

    // Listening for a key: one that types is refused with its reason, and the listening goes on.
    const add = keysRow('note.print').locator('.keys-add');
    await add.click();
    assert.equal(await add.getAttribute('aria-pressed'), 'true');
    await tab.keyboard.press('p');
    assert.match(await keysRow('note.print').locator('.keys-status').innerText(), /^P: a key that types cannot be a command\u2019s/);
    // One that another command has is taken from it: said in the dialog, with the way back.
    await tab.keyboard.press('Control+s');
    await until(() => chips('note.print'), (keys) => keys.join(' ') === 'Ctrl+P Ctrl+S', 'the key to be given');
    assert.equal(await said(), 'Ctrl+S runs \u201cPrint, or save as PDF\u201d now. It was a key of \u201cCompile now\u201d.');
    assert.deepEqual(await setting('keys.bindings'), { 'compile.now': 'Mod-Enter', 'note.print': 'Mod-p Mod-s' });
    assert.equal(await keysRow('note.print').getAttribute('data-changed'), '');
    assert.equal(await tab.evaluate(() => document.activeElement.getAttribute('aria-label')), 'Give \u201cPrint, or save as PDF\u201d a key');
    await picture2(tab, 'settings-keys');
    await tab.locator('.settings-notice').getByRole('button', { name: 'Undo' }).click();
    assert.deepEqual(await setting('keys.bindings'), {});
    assert.deepEqual(await chips('note.print'), ['Ctrl+P']);
    // Escape ends the listening, and not the settings.
    await add.click();
    await tab.keyboard.press('Escape');
    assert.equal(await add.getAttribute('aria-pressed'), 'false');
    assert.equal(await tab.locator('dialog.settings[open]').count(), 1);
    // A key the command has already, and a key with no name: each is said, to the eye and to a screen reader, and the listening goes on.
    const board = await keyboardOf(tab);
    const status = () => keysRow('note.print').locator('.keys-status').innerText();
    await add.click();
    await tab.keyboard.press('Control+p');
    assert.match(await status(), /^Ctrl\+P is a key of \u201cPrint, or save as PDF\u201d already\./);
    await board.press({ key: 'Unidentified', code: '', keyCode: 255 });
    assert.match(await status(), /^That key has no name on this keyboard that a command could go by\./);
    assert.match(await tab.locator('.keys > .spoken').textContent(), /^That key has no name/);
    assert.equal(await add.getAttribute('aria-pressed'), 'true');
    // Undo takes back what the change did to the table, and leaves the row that another tab wrote meanwhile.
    await tab.keyboard.press('Control+s');
    await until(() => chips('note.print'), (keys) => keys.join(' ') === 'Ctrl+P Ctrl+S', 'the key to be given again');
    await tab.evaluate(() => {
      const { settings } = globalThis.lemma;
      settings.set('keys.bindings', { ...settings.get('keys.bindings'), 'sidebar.toggle': 'F9' });
    });
    await tab.locator('.settings-notice').getByRole('button', { name: 'Undo' }).click();
    assert.deepEqual(await setting('keys.bindings'), { 'sidebar.toggle': 'F9' });
    await tab.evaluate(() => { globalThis.lemma.settings.reset('keys.bindings'); });
    await until(() => chips('note.print'), (keys) => keys.join(' ') === 'Ctrl+P', 'the keys as they came');

    // A key for a command that had none; and for a command of the editor another key in place of its own.
    await filter.fill('duplicate');
    await keysRow('note.duplicate').locator('.keys-add').click();
    await tab.keyboard.press('Control+Alt+d');
    await until(() => chips('note.duplicate'), (keys) => keys.join(' ') === 'Ctrl+Alt+D', 'the key to be given');
    await filter.fill('comment');
    await keysRow('editor.comment').locator('.keys-add').click();
    await tab.keyboard.press('F9');
    await until(() => chips('editor.comment'), (keys) => keys.join(' ') === 'Ctrl+/ F9', 'F9 to be given');
    await keysRow('editor.comment').locator('.keys-remove').first().click();
    await until(() => chips('editor.comment'), (keys) => keys.join(' ') === 'F9', 'Ctrl+/ to be taken away');
    assert.equal(await said(), 'Ctrl+/ no longer runs \u201cComment the lines out, or in again\u201d.');
    assert.deepEqual(await setting('keys.bindings'), { 'note.duplicate': 'Mod-Alt-d', 'editor.comment': 'F9' });
    await closeSettings();

    // In the note the new keys do it, and the key that was taken away does nothing.
    assert.equal(await inSource(tab), true);
    const lineAtCursor = () => app((lemma) => lemma.editor.view.state.doc.lineAt(lemma.editor.cursor).text);
    const was = await lineAtCursor();
    const out = was.replace(/^(\s*)/, '$1% ');           // commented out where its text begins
    await tab.keyboard.press('F9');
    await until(lineAtCursor, (text) => text === out, 'F9 to comment the line out');
    await tab.keyboard.press('Control+/');
    assert.equal(await lineAtCursor(), out);
    await tab.keyboard.press('F9');
    await until(lineAtCursor, (text) => text === was, 'F9 to comment the line in again');
    // A menu names the key a command has now.
    await tab.locator('#note-menu').click();
    assert.equal(await tab.locator('.menu-item', { hasText: 'Duplicate this note' }).locator('kbd').innerText(), 'Ctrl+Alt+D');
    await tab.keyboard.press('Escape');
    await tab.keyboard.press('Control+Alt+d');
    await until(() => tab.locator('.note-row').count(), (count) => count === 2, 'the note to be duplicated by its new key');

    // The keys are there after a reload, and the palette shows them.
    await until(() => tab.evaluate(() => JSON.parse(localStorage.getItem('lemma.settings'))['keys.bindings']?.['editor.comment']), (key) => key === 'F9', 'the keys to be stored');
    await tab.reload();
    await tab.waitForFunction(() => 'lemma' in globalThis, null, { timeout: STEP_TIMEOUT });
    await tab.locator('.cm-content').click();
    await tab.keyboard.press('F1');
    await palette.open.waitFor({ timeout: STEP_TIMEOUT });
    await tab.keyboard.type('comment');
    assert.equal(await tab.locator('.palette-item[aria-selected="true"] kbd').innerText(), 'F9');
    await tab.keyboard.press('Escape');
    await palette.closed();

    // One command is given the keys it came with again; then all of them are.
    await openKeys();
    await filter.fill('comment');
    await keysRow('editor.comment').locator('.keys-reset').click();
    await until(() => chips('editor.comment'), (keys) => keys.join(' ') === 'Ctrl+/', 'the key it came with');
    assert.equal(await said(), '\u201cComment the lines out, or in again\u201d has the keys it came with again.');
    assert.deepEqual(await setting('keys.bindings'), { 'note.duplicate': 'Mod-Alt-d' });
    await tab.locator('.setting[data-key="keys.bindings"] .setting-reset').click();
    assert.deepEqual(await setting('keys.bindings'), {});
    assert.equal(await said(), '\u201cKeys of the commands\u201d is back to its default.');

    // A press can go by two names. On a German keyboard # is the slash's key to the system, and Ctrl+#
    // comments a line out. Given to another command, it no longer does, and that is said.
    const german = await keyboardOf(tab);
    await filter.fill('duplicate');
    await keysRow('note.duplicate').locator('.keys-add').click();
    await german.press({ key: '#', code: 'Backslash', keyCode: 191, modifiers: CTRL });
    await until(() => chips('note.duplicate'), (keys) => keys.includes('Ctrl+#'), 'Ctrl+# to be given');
    assert.equal(
      await said(),
      'Ctrl+# runs \u201cDuplicate this note\u201d now. On this keyboard it was how \u201cComment the lines out, or in again\u201d was run (Ctrl+/): that command needs another key here.',
    );
    assert.deepEqual(await setting('keys.bindings'), { 'note.duplicate': 'Mod-#' });
    // The key of the same keyboard that types a minus is nobody's by a second name: nothing more is said.
    await keysRow('note.duplicate').locator('.keys-add').click();
    await german.press({ key: '-', code: 'Slash', keyCode: 189, modifiers: CTRL | ALT });
    await until(() => chips('note.duplicate'), (keys) => keys.includes('Ctrl+Alt+-'), 'Ctrl+Alt+- to be given');
    assert.equal(await said(), 'Ctrl+Alt+- runs \u201cDuplicate this note\u201d now.');
    await tab.locator('.setting[data-key="keys.bindings"] .setting-reset').click();
    assert.deepEqual(await setting('keys.bindings'), {});

    // A key that is held while it is given is given once. What it sends after that is nobody's: not the
    // browser's, which would load the page again for F5, and not a second key of the command.
    await tab.evaluate(() => { globalThis.sinceLoaded = 'kept'; });
    const heard = await watchKeys(tab);
    const f5 = { key: 'F5', code: 'F5', keyCode: 116 };
    await filter.fill('fold everything');
    await keysRow('editor.foldAll').locator('.keys-add').click();
    await german.down(f5);
    await until(() => chips('editor.foldAll'), (keys) => keys.includes('F5'), 'F5 to be given');
    for (let again = 0; again < 4; again += 1) await german.again(f5);
    await german.up(f5);
    assert.deepEqual(await heard(), Array(5).fill('F5: the page\u2019s'));
    assert.equal(await tab.evaluate(() => globalThis.sinceLoaded), 'kept', 'the page was not loaded again');
    assert.deepEqual(await setting('keys.bindings'), { 'editor.foldAll': 'Ctrl-Alt-[ F5' });
    // A row holds a few dozen keys and no more. One too many is not taken, and the row says why, where it is looked at.
    const many = [...'abcdefghijklmnopqrstuvwxy'].map((letter) => `Mod-Alt-Shift-${letter}`).join(' ');
    assert.equal(many.length, 399);
    await tab.evaluate((row) => { globalThis.lemma.settings.set('keys.bindings', { 'editor.foldAll': row }); }, many);
    await until(() => chips('editor.foldAll'), (keys) => keys.length === 25, 'the row to be full');
    await keysRow('editor.foldAll').locator('.keys-add').click();
    await german.press({ key: 'Z', code: 'KeyZ', keyCode: 90, modifiers: CTRL | ALT | SHIFT });
    const why = keysRow('editor.foldAll').locator('.keys-status');
    await until(() => why.innerText(), (text) => text !== '', 'the row to say why');
    assert.equal(await why.innerText(), '\u201cFold everything\u201d has more keys than a command can have: its row is 415 characters long, and 400 are the most.');
    assert.equal(await why.isVisible(), true);
    assert.notEqual(await keysRow('editor.foldAll').locator('.keys-add').getAttribute('aria-pressed'), 'true', 'and no key is listened for');
    assert.equal((await chips('editor.foldAll')).length, 25);
    assert.equal(await tab.locator('.setting[data-key="keys.bindings"] .setting-problem:not([hidden])').count(), 0, 'it is not said a second time below the table');
    assert.deepEqual(await setting('keys.bindings'), { 'editor.foldAll': many });
    await tab.locator('.setting[data-key="keys.bindings"] .setting-reset').click();
    assert.deepEqual(await setting('keys.bindings'), {});

    // Escape, held, ends the listening and does not go on to close the settings.
    const escape = { key: 'Escape', code: 'Escape', keyCode: 27 };
    await keysRow('editor.foldAll').locator('.keys-add').click();
    await until(() => keysRow('editor.foldAll').locator('.keys-add').getAttribute('aria-pressed'), (pressed) => pressed === 'true', 'the listening to begin');
    await german.down(escape);
    for (let again = 0; again < 3; again += 1) await german.again(escape);
    await german.up(escape);
    await tab.waitForTimeout(200);
    assert.equal(await tab.locator('dialog.settings[open]').count(), 1, 'the settings are still open');
    assert.notEqual(await keysRow('editor.foldAll').locator('.keys-add').getAttribute('aria-pressed'), 'true', 'and no key is listened for');
    assert.deepEqual(await setting('keys.bindings'), {}, 'nothing was given');

    // Written as JSON, a key that cannot be one is refused with its reason, and so is a command that is none.
    await tab.getByRole('button', { name: 'As JSON' }).click();
    const text = tab.locator('.settings-json-text');
    const problem = tab.locator('.settings-json > .setting-problem');
    const kept = JSON.parse(await text.inputValue());
    await text.fill(JSON.stringify({ ...kept, 'keys.bindings': { 'note.print': 'p' } }));
    await tab.getByRole('button', { name: 'Apply' }).click();
    assert.equal(await problem.locator('li').innerText(), 'keys.bindings \u201cp\u201d cannot be a key of \u201cPrint, or save as PDF\u201d: a key that types cannot be a command\u2019s: hold Ctrl or Alt with it.');
    await text.fill(JSON.stringify({ ...kept, 'keys.bindings': { 'note.prnt': 'F2' } }));
    await tab.getByRole('button', { name: 'Apply' }).click();
    assert.equal(await problem.locator('li').innerText(), 'keys.bindings \u201cnote.prnt\u201d is not a command.');
    await text.fill(JSON.stringify({ ...kept, 'keys.bindings': { 'note.print': 'Mod-Shift-y' } }));
    await tab.getByRole('button', { name: 'Apply' }).click();
    assert.deepEqual(await setting('keys.bindings'), { 'note.print': 'Mod-Shift-y' });
    assert.equal(await app((lemma) => lemma.commands.hint('note.print')), 'Ctrl+Shift+Y');
    await visitor.close();
  });

  await step('with Vim or Emacs their keys come first in the source, and the application has its keys everywhere else', async () => {
    const { visitor, tab, app } = await visit();
    const palette = paletteOf(tab);
    await tab.evaluate(() => {
      globalThis.printed = 0;
      globalThis.print = () => { globalThis.printed += 1; };
    });
    // What is printed is the note as it is now: printing waits for it to be compiled.
    const printed = (times) => until(() => tab.evaluate(() => globalThis.printed), (count) => count === times, `the note to be printed ${times} times`);
    const notPrinted = async (times) => {
      await tab.waitForTimeout(300);
      assert.equal(await tab.evaluate(() => globalThis.printed), times);
    };
    const text = () => app((lemma) => lemma.editor.text);
    const cursorLine = () => app((lemma) => lemma.editor.view.state.doc.lineAt(lemma.editor.cursor).number);
    const write = (source, at) => tab.evaluate(([doc, pos]) => {
      const { view } = globalThis.lemma.editor;
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: doc }, selection: { anchor: pos } });
      view.focus();
    }, [source, at]);
    const editWith = async (name, mark) => {
      await tab.evaluate((keys) => { globalThis.lemma.settings.set('editor.keymap', keys); }, name);
      await tab.locator(mark).waitFor({ state: 'attached', timeout: STEP_TIMEOUT });
    };
    const lines = 'one\ntwo words\nthree';

    // The standard keys: Ctrl+P prints, wherever the focus is.
    await write(lines, 7);
    await tab.keyboard.press('Control+p');
    await printed(1);
    assert.equal(await cursorLine(), 2);

    // Emacs: in the source Ctrl+P is the line above and Ctrl+O opens a line. F1, which Emacs has
    // no use for, is still the list of commands, and printing is in it.
    await editWith('emacs', '.cm-emacsMode');
    await write(lines, 7);
    await tab.keyboard.press('Control+p');
    assert.equal(await cursorLine(), 1);
    await notPrinted(1);
    await tab.keyboard.press('Control+o');
    assert.deepEqual([await tab.locator('dialog.palette').count(), await text()], [0, 'one\n\ntwo words\nthree']);
    await tab.keyboard.press('F1');
    await palette.open.waitFor({ timeout: STEP_TIMEOUT });
    await tab.keyboard.type('print');
    await tab.keyboard.press('Enter');
    await palette.closed();
    await printed(2);
    // A key that Emacs does not know is the application's in the source too.
    await tab.keyboard.press('Control+Comma');
    await tab.locator('dialog.settings[open]').waitFor({ timeout: STEP_TIMEOUT });
    await tab.keyboard.press('Escape');
    await until(() => tab.locator('dialog.settings').count(), (count) => count === 0, 'the settings to close');
    // Outside the source, Ctrl+P prints as it always did.
    await tab.getByRole('searchbox', { name: 'Search notes' }).focus();
    await tab.keyboard.press('Control+p');
    await printed(3);

    // Vim: Ctrl+P is the line above while keys are commands. Ctrl+Enter compiles while text is put in, and puts no line in.
    await editWith('vim', '.cm-vimMode');
    await write(lines, 7);
    await tab.keyboard.press('Escape');
    await tab.keyboard.press('Control+p');
    assert.equal(await cursorLine(), 1);
    await notPrinted(3);
    // (The note is compiled when that is asked for and not as it is typed, so that it shows that the key asked.)
    const sheetText = () => tab.locator('.preview-host .page').innerText();
    await tab.evaluate(() => { globalThis.lemma.settings.set('preview.live', false); });
    await tab.keyboard.type('izebra ');
    await tab.waitForTimeout(400);
    assert.equal((await sheetText()).includes('zebra'), false, 'it is not compiled as it is typed');
    await tab.keyboard.press('Control+Enter');
    await until(sheetText, (shown) => shown.includes('zebra'), 'Ctrl+Enter to compile the note');
    assert.deepEqual([(await text()).split('\n').length, (await text()).includes('zebra ')], [3, true], 'and no line was put in');
    await tab.keyboard.press('Escape');
    await tab.keyboard.press('Control+Shift+P');
    await palette.open.waitFor({ timeout: STEP_TIMEOUT });
    await tab.keyboard.press('Escape');
    await palette.closed();
    await visitor.close();
  });

  await step('a key that types a character runs no command, though a browser may call AltGr Ctrl and Alt', async () => {
    const { visitor, tab } = await visit();
    await tab.locator('.cm-content').click();
    const press = (keys) => tab.evaluate((init) => {
      const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, composed: true, ...init });
      document.querySelector('.cm-content').dispatchEvent(event);
      return event.defaultPrevented;
    }, keys);
    const folded = () => tab.locator('.cm-foldPlaceholder').count();
    // [ on a German keyboard is AltGr and 8, and Ctrl+Alt+[ folds everything.
    assert.equal(await press({ key: '[', code: 'Digit8', ctrlKey: true, altKey: true, modifierAltGraph: true }), false, 'the key is left to the text');
    assert.equal(await folded(), 0);
    // \u0144 on a Polish one is AltGr and N, and Ctrl+Alt+N makes a note.
    assert.equal(await press({ key: '\u0144', code: 'KeyN', ctrlKey: true, altKey: true, modifierAltGraph: true }), false);
    assert.equal(await tab.locator('.note-row').count(), 1);
    // With Ctrl and Alt themselves, the same keys are the commands'.
    assert.equal(await press({ key: '[', code: 'BracketLeft', ctrlKey: true, altKey: true }), true);
    await until(folded, (count) => count > 0, 'everything to be folded');
    assert.equal(await press({ key: 'n', code: 'KeyN', ctrlKey: true, altKey: true }), true);
    await until(() => tab.locator('.note-row').count(), (count) => count === 2, 'the new note');
    await visitor.close();
  });

  await step('a key of the source is the key its row says: on a German, a French, a British, a Dvorak or a Hebrew keyboard, and with Caps Lock on', async () => {
    const { visitor, tab, app } = await visit();
    const board = await keyboardOf(tab);
    const text = () => app((lemma) => lemma.editor.text);
    await tab.locator('.cm-content').click();
    /* A key that the page must leave to the browser cannot be pressed for real here (the browser
       would act on it): an event is made, and asked whether anybody took it. */
    const leftAlone = (keys) => tab.evaluate((init) => {
      const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, composed: true, ...init });
      Object.defineProperty(event, 'keyCode', { get: () => init.keyCode });
      document.querySelector('.cm-content').dispatchEvent(event);
      return !event.defaultPrevented;
    }, keys);

    // German: \u00df is the key Windows has [ on, and the accent beside it the one it has ] on. Ctrl+[
    // indents less and Ctrl+] more, as in other editors.
    await writeSource(tab, 'one\n  two\nthree', 8);
    await board.press({ key: '\u00df', code: 'Minus', keyCode: 219, modifiers: CTRL });
    await until(text, (now) => now === 'one\ntwo\nthree', 'Ctrl+\u00df to indent the line less');
    await board.press({ key: 'Dead', code: 'Equal', keyCode: 221, modifiers: CTRL });
    await until(text, (now) => /^one\n +two\nthree$/.test(now), 'Ctrl+\u00b4 to indent it more');
    // Its slash is Shift and 7, and # is the key Windows has the slash on: both comment the line out, and in.
    await board.press({ key: '/', code: 'Digit7', keyCode: 55, modifiers: CTRL | SHIFT });
    await until(text, (now) => /^one\n +% two\nthree$/.test(now), 'Ctrl+Shift+7 to comment the line out');
    await board.press({ key: '#', code: 'Backslash', keyCode: 191, modifiers: CTRL });
    await until(text, (now) => /^one\n +two\nthree$/.test(now), 'Ctrl+# to comment it in again');
    // Its minus is where a US keyboard has the slash and its plus where that has ]. With Ctrl they make
    // the page smaller and larger, which is the browser's to do: the note is not touched, nobody takes the key.
    const untouched = await text();
    for (const [key, code, keyCode] of [['-', 'Slash', 189], ['+', 'BracketRight', 187]]) {
      assert.equal(await leftAlone({ key, code, keyCode, ctrlKey: true }), true, `German Ctrl+${key} is left to the browser`);
    }
    // So are the = of a Dvorak keyboard, the + of a Portuguese one, and the ! a French one has in the slash's place.
    for (const [key, code, keyCode] of [['=', 'BracketRight', 187], ['+', 'BracketLeft', 187], ['!', 'Slash', 223]]) {
      assert.equal(await leftAlone({ key, code, keyCode, ctrlKey: true }), true, `Ctrl+${key} (${code}) is left alone`);
    }
    assert.equal(await text(), untouched);
    // (An event that is made is taken like one that is pressed: Ctrl+/ of a US keyboard comments.)
    assert.equal(await leftAlone({ key: '/', code: 'Slash', keyCode: 191, ctrlKey: true }), false);
    await until(text, (now) => /^one\n +% two\nthree$/.test(now), 'the made Ctrl+/ to comment the line out');
    // French: the slash is Shift and the colon.
    await board.press({ key: '/', code: 'Period', keyCode: 191, modifiers: CTRL | SHIFT });
    await until(text, (now) => /^one\n +two\nthree$/.test(now), 'Ctrl+Shift+: to comment the line in');
    // British: the key beside the left Shift types the backslash, and with Shift it goes to the bracket that matches.
    await writeSource(tab, '{ab}', 0);
    await board.press({ key: '|', code: 'IntlBackslash', keyCode: 220, modifiers: CTRL | SHIFT });
    await until(() => app((lemma) => lemma.editor.view.state.selection.main.head), (head) => head !== 0, 'Ctrl+Shift+\\ to go to the matching bracket');
    // Dvorak: [ and ] are where a US keyboard has - and =. Ctrl+Shift+[ folds and Ctrl+Shift+] unfolds.
    const folded = () => tab.locator('.cm-foldPlaceholder').count();
    await writeSource(tab, '\\begin{itemize}\n  \\item a\n\\end{itemize}\n', 3);
    await board.press({ key: '{', code: 'Minus', keyCode: 219, modifiers: CTRL | SHIFT });
    await until(folded, (count) => count === 1, 'Ctrl+Shift+[ to fold');
    await board.press({ key: '}', code: 'Equal', keyCode: 221, modifiers: CTRL | SHIFT });
    await until(folded, (count) => count === 0, 'Ctrl+Shift+] to unfold');
    // And what is in the place of its [ on a US keyboard, its slash with Shift, folds nothing.
    await board.press({ key: '?', code: 'BracketLeft', keyCode: 191, modifiers: CTRL | SHIFT });
    await tab.waitForTimeout(200);
    assert.equal(await folded(), 0);

    // German again, for the letters.
    await writeSource(tab, 'one\ntwo\nthree', 5);
    await tab.keyboard.press('Control+]');
    await until(text, (now) => /^one\n +two\nthree$/.test(now), 'the line to be indented');
    // Its Z and its Y have changed places: the key that says Z undoes, wherever it is.
    await board.press({ key: 'z', code: 'KeyY', keyCode: 90, modifiers: CTRL });
    await until(text, (now) => now === 'one\ntwo\nthree', 'the key marked Z to undo');
    await board.press({ key: 'y', code: 'KeyZ', keyCode: 89, modifiers: CTRL });
    await until(text, (now) => /^one\n +two\nthree$/.test(now), 'the key marked Y to redo');

    // Hebrew: the key of \u05e2 is G's, and Ctrl+Alt+G asks which line to go to.
    const line = tab.locator('.cm-editor input[name="line"]');
    await board.press({ key: '\u05e2', code: 'KeyG', keyCode: 71, modifiers: CTRL | ALT });
    await line.waitFor({ timeout: STEP_TIMEOUT });
    await tab.keyboard.press('Escape');
    await until(() => line.count(), (count) => count === 0, 'the question to close');
    // And the key of \u05d6 is Z's.
    await board.press({ key: '\u05d6', code: 'KeyZ', keyCode: 90, modifiers: CTRL });
    await until(text, (now) => now === 'one\ntwo\nthree', 'Ctrl+\u05d6 to undo');

    // Caps Lock: a letter arrives as a capital, and with Shift as a small one. Ctrl+Z still undoes
    // and Ctrl+Shift+Z still does again, which is not the same thing.
    await writeSource(tab, 'abc', 3);
    for (const more of ['def', 'ghi']) {
      await tab.waitForTimeout(700);                    // long enough to be a step of its own to take back
      await tab.keyboard.type(more);
    }
    assert.equal(await text(), 'abcdefghi');
    await board.press({ key: 'Z', code: 'KeyZ', keyCode: 90, modifiers: CTRL });
    await until(text, (now) => now === 'abcdef', 'Ctrl+Z to undo with Caps Lock on');
    await board.press({ key: 'Z', code: 'KeyZ', keyCode: 90, modifiers: CTRL });
    await until(text, (now) => now === 'abc', 'and once more');
    await board.press({ key: 'z', code: 'KeyZ', keyCode: 90, modifiers: CTRL | SHIFT });
    await until(text, (now) => now === 'abcdef', 'Ctrl+Shift+Z to do it again with Caps Lock on');
    // Ctrl+Shift+M lists the problems. It is not Ctrl+M, which lets Tab leave the source.
    await board.press({ key: 'm', code: 'KeyM', keyCode: 77, modifiers: CTRL | SHIFT });
    await tab.locator('.cm-panel-lint').waitFor({ timeout: STEP_TIMEOUT });
    await tab.keyboard.press('Escape');
    await until(() => tab.locator('.cm-panel-lint').count(), (count) => count === 0, 'the list of problems to close');

    // Tab is the text's: it indents the line, Shift+Tab indents it less, and the cursor stays where it is.
    // (It does what two commands do, and is the key of neither: no row could give it back.)
    const inText = () => tab.evaluate(() => document.activeElement?.classList.contains('cm-content') ?? false);
    await writeSource(tab, 'one\ntwo\nthree', 5);
    await tab.keyboard.press('Tab');
    assert.equal(await text(), 'one\n  two\nthree', 'Tab indents');
    assert.equal(await inText(), true, 'and the focus stays in the text');
    await tab.keyboard.press('Shift+Tab');
    assert.equal(await text(), 'one\ntwo\nthree', 'Shift+Tab indents less');
    assert.equal(await inText(), true);
    // Two lines selected: both.
    await tab.evaluate(() => globalThis.lemma.editor.view.dispatch({ selection: { anchor: 1, head: 6 } }));
    await tab.keyboard.press('Tab');
    assert.equal(await text(), '  one\n  two\nthree');
    // Ctrl+M lets Tab leave the source, for someone who moves with the keyboard; again, and Tab indents again.
    await tab.keyboard.press('Control+m');
    await tab.keyboard.press('Tab');
    assert.equal(await text(), '  one\n  two\nthree', 'Tab no longer indents');
    assert.equal(await inText(), false, 'it goes on to what comes next');
    await tab.locator('.cm-content').click();
    await tab.keyboard.press('Control+m');
    await writeSource(tab, 'one', 1);
    await tab.keyboard.press('Tab');
    assert.equal(await text(), '  one', 'and after Ctrl+M once more it indents again');
    assert.equal(await inText(), true);
    // With the keys of Vim, typing, and with those of Emacs: Tab is still the text's.
    for (const keymap of ['vim', 'emacs']) {
      await tab.evaluate((name) => { globalThis.lemma.settings.set('editor.keymap', name); }, keymap);
      await tab.locator(keymap === 'vim' ? '.cm-vimMode' : '.cm-emacsMode').waitFor({ state: 'attached', timeout: STEP_TIMEOUT });
      await tab.locator('.cm-content').click();
      await writeSource(tab, 'one\ntwo', 5);
      if (keymap === 'vim') await tab.keyboard.press('i');
      await tab.keyboard.press('Tab');
      assert.notEqual(await text(), 'one\ntwo', `${keymap}: Tab changes the text`);
      assert.equal(await inText(), true, `${keymap}: and the focus stays in it`);
      if (keymap === 'vim') await tab.keyboard.press('Escape');
    }
    await tab.evaluate(() => { globalThis.lemma.settings.reset('editor.keymap'); });
    await visitor.close();
  });

  await step('the palette keeps the keys: a held key opens it once, Tab and a press beside the field leave the typing where it is, and its foot is on the screen in a low window', async () => {
    const { visitor, tab } = await visit({ width: 1024, height: 500 });
    const palette = paletteOf(tab);
    const board = await keyboardOf(tab);
    const focused = () => tab.evaluate(() => document.activeElement.classList.contains('palette-input'));
    const arrived = () => tab.locator('dialog.palette').evaluate((dialog) => Promise.all(dialog.getAnimations().map((animation) => animation.finished)));
    await tab.locator('.cm-content').click();

    // Held down, a key sends itself again and again. The palette opens once, and stays.
    const f1 = { key: 'F1', code: 'F1', keyCode: 112 };
    await board.down(f1);
    await palette.open.waitFor({ timeout: STEP_TIMEOUT });
    for (let again = 1; again <= 5; again += 1) {
      await board.again(f1);
      assert.equal(await tab.locator('dialog.palette[open]').count(), 1, `after it was sent again ${again} times`);
    }
    await board.up(f1);
    await arrived();

    // All of it is on the screen, the foot too, in a window that is low.
    for (const [width, height] of [[1024, 500], [1366, 618], [844, 390], [1280, 560], [1280, 800]]) {
      await tab.setViewportSize({ width, height });
      const [top, bottom, footTop, footBottom, screen] = await tab.evaluate(() => {
        const whole = document.querySelector('dialog.palette').getBoundingClientRect();
        const foot = document.querySelector('.palette-foot').getBoundingClientRect();
        return [whole.top, whole.bottom, foot.top, foot.bottom, innerHeight];
      });
      assert.ok(top >= 0 && bottom <= screen, `${width}\u00d7${height}: the palette is at ${top}\u2013${bottom} of ${screen}`);
      assert.ok(footBottom > footTop && footBottom <= screen, `${width}\u00d7${height}: its foot is at ${footTop}\u2013${footBottom} of ${screen}`);
    }

    // Tab does not take the focus out of the field, and what is typed next is typed there.
    await tab.keyboard.press('Tab');
    assert.equal(await focused(), true, 'after Tab');
    await tab.keyboard.press('Shift+Tab');
    assert.equal(await focused(), true, 'after Shift+Tab');
    await tab.keyboard.type('fold');
    assert.equal(await palette.field.inputValue(), '>fold');
    // How many were found is said to a screen reader when the typing has stopped.
    await until(() => tab.locator('dialog.palette > .spoken, dialog.palette .spoken').first().textContent(), (said) => said === '4 found.', 'the count to be said');
    // Nor does a press on the looking glass, on the line that says that nothing was found, on the foot, or on the name of a page.
    await tab.locator('.palette-field').click({ position: { x: 12, y: 16 } });
    assert.equal(await focused(), true, 'after a press on the looking glass');
    await palette.field.fill('>zzzz');
    await tab.locator('.palette-empty').click();
    assert.equal(await focused(), true, 'after a press on the line that says nothing was found');
    await tab.keyboard.type('y');
    assert.equal(await palette.field.inputValue(), '>zzzzy');
    await until(() => tab.locator('dialog.palette .spoken').first().textContent(), (said) => said === 'No command is called that.', 'that nothing was found to be said');
    await tab.locator('.palette-keys').click();
    assert.equal(await focused(), true, 'after a press on the foot');
    await tab.keyboard.press('Control+Alt+t');
    await tab.locator('.palette-name:not([hidden])').waitFor({ timeout: STEP_TIMEOUT });
    await tab.locator('.palette-name').click();
    assert.equal(await focused(), true, 'after a press on the name of the page');
    await tab.keyboard.press('Escape');
    await palette.closed();
    await visitor.close();
  });

  await step('a key of a command is never the browser\u2019s as well: behind the palette, behind the settings, and while it is held', async () => {
    const { visitor, tab, openSettings, closeSettings } = await visit();
    const palette = paletteOf(tab);
    const board = await keyboardOf(tab);
    await tab.evaluate(() => {
      globalThis.printed = 0;
      globalThis.print = () => { globalThis.printed += 1; };
    });
    const heard = await watchKeys(tab);
    const printed = () => tab.evaluate(() => globalThis.printed);
    await tab.locator('.cm-content').click();

    // Behind the palette no command runs. The browser does not get the key either: it would print the page, and save it.
    await tab.keyboard.press('F1');
    await palette.open.waitFor({ timeout: STEP_TIMEOUT });
    await heard();
    await tab.keyboard.press('Control+p');
    await tab.keyboard.press('Control+s');
    assert.deepEqual(await heard(), ['p: the page\u2019s', 's: the page\u2019s']);
    await tab.keyboard.press('Escape');
    await palette.closed();
    // Behind the settings the same.
    await openSettings();
    await heard();
    await tab.keyboard.press('Control+p');
    assert.deepEqual(await heard(), ['p: the page\u2019s']);
    await closeSettings();
    await tab.waitForTimeout(300);
    assert.equal(await printed(), 0, 'and nothing was printed behind them');
    // A key that is no command's is the browser's, as it was.
    await tab.locator('.cm-content').click();
    await heard();
    await tab.keyboard.press('Control+j');
    assert.deepEqual(await heard(), ['j: the browser\u2019s']);

    // Held, Ctrl+P prints once; every time it is sent again it is still the page's.
    const p = { key: 'p', code: 'KeyP', keyCode: 80, modifiers: CTRL };
    await board.down(p);
    for (let again = 0; again < 4; again += 1) await board.again(p);
    await board.up(p);
    await until(printed, (count) => count >= 1, 'the note to be printed');
    await tab.waitForTimeout(400);
    assert.equal(await printed(), 1, 'once for one press, however long the key is held');
    assert.deepEqual(await heard(), Array(5).fill('p: the page\u2019s'));

    // Enter, held on what the palette offers, chooses it once. The focus is in the source after that, and the
    // key that is still down types no lines there.
    const enter = { key: 'Enter', code: 'Enter', keyCode: 13 };
    const text = () => tab.evaluate(() => globalThis.lemma.editor.text);
    await writeSource(tab, 'one\ntwo', 3);
    await tab.keyboard.press('F1');
    await palette.open.waitFor({ timeout: STEP_TIMEOUT });
    await palette.field.fill('>fold everything');
    await until(() => palette.active(), (label) => label === 'Fold everything', 'the command to be found');
    await heard();
    await board.down(enter);
    await palette.closed();
    assert.equal(await inSource(tab), true);
    for (let again = 0; again < 4; again += 1) await board.again(enter);
    await board.up(enter);
    assert.deepEqual(await heard(), Array(5).fill('Enter: the page\u2019s'));
    assert.equal(await text(), 'one\ntwo', 'no line was typed by the key that was still down');
    // Pressed again, it is Enter.
    await board.down(enter);
    await board.again(enter);
    await board.up(enter);
    await until(text, (now) => now === 'one\n\n\ntwo', 'two lines to be typed by a press that is held');
    // What is chosen may open the palette again, on another page: the key that is still down chooses nothing there.
    const themed = await tab.evaluate(() => globalThis.lemma.settings.get('appearance.theme'));
    await tab.keyboard.press('F1');
    await palette.open.waitFor({ timeout: STEP_TIMEOUT });
    await palette.field.fill('>choose a theme');
    await until(() => palette.active(), (label) => label === 'Choose a theme\u2026', 'the command to be found');
    await board.down(enter);
    await until(() => tab.locator('.palette-name:not([hidden])').count(), (count) => count === 1, 'the page of the themes');
    assert.equal(await tab.locator('.palette-name').innerText(), 'Theme');
    for (let again = 0; again < 4; again += 1) await board.again(enter);
    await board.up(enter);
    await tab.waitForTimeout(200);
    assert.equal(await tab.locator('dialog.palette[open]').count(), 1, 'the themes are still offered');
    assert.equal(await tab.evaluate(() => globalThis.lemma.settings.get('appearance.theme')), themed, 'and none was chosen');
    await tab.keyboard.press('Escape');
    await palette.closed();
    await visitor.close();
  });

  await step('a command of the source shows the source first; a key taken from a command does nothing there; and the keys of finding find from the search panel', async () => {
    const { visitor, tab, app, setting } = await visit();
    const palette = paletteOf(tab);
    const text = () => app((lemma) => lemma.editor.text);
    await tab.locator('.cm-content').click();

    // Only the note is shown. "Delete the line", run from the palette, shows the source and deletes the line there.
    await writeSource(tab, 'one\ntwo\nthree', 5);
    await tab.keyboard.press('Control+Alt+3');
    await until(() => setting('layout.mode'), (mode) => mode === 'preview', 'the note alone');
    assert.equal(await tab.locator('.cm-editor').isVisible(), false);
    await tab.keyboard.press('F1');
    await palette.open.waitFor({ timeout: STEP_TIMEOUT });
    await tab.keyboard.type('delete the line');
    assert.equal(await palette.active(), 'Delete the line');
    await tab.keyboard.press('Enter');
    await palette.closed();
    await until(() => setting('layout.mode'), (mode) => mode === 'split', 'the source to be shown');
    await until(text, (now) => now === 'one\nthree', 'the line to be deleted');
    assert.equal(await tab.locator('.cm-editor').isVisible(), true);

    // Ctrl+Enter compiles. Taken from that it does nothing in the source: CodeMirror has "a blank
    // line" on it, which no row of the settings shows.
    await tab.evaluate(() => { globalThis.lemma.settings.set('keys.bindings', { 'compile.now': 'Mod-s' }); });
    await tab.locator('.cm-content').click();
    await writeSource(tab, 'one\ntwo', 2);
    await tab.keyboard.press('Control+Enter');
    await tab.waitForTimeout(300);
    assert.equal(await text(), 'one\ntwo');
    // Given to another command, it runs that one.
    await tab.evaluate(() => { globalThis.lemma.settings.set('keys.bindings', { 'compile.now': 'Mod-s', 'editor.deleteLine': 'Mod-Enter' }); });
    await tab.keyboard.press('Control+Enter');
    await until(text, (now) => now === 'two', 'Ctrl+Enter to delete the line');
    await tab.evaluate(() => { globalThis.lemma.settings.reset('keys.bindings'); });

    // From the field of the search panel, F3 and Ctrl+G go to the next match and Shift+F3 to the one before.
    const doc = 'alpha beta\nalpha gamma\nalpha delta';
    const places = [0, 11, 23];
    const selected = () => app((lemma) => {
      const { from, to } = lemma.editor.view.state.selection.main;
      return [from, to - from];
    });
    const next = (from, by) => places[(places.indexOf(from) + by + places.length) % places.length];
    await writeSource(tab, doc, 0);
    await tab.keyboard.press('Control+f');
    const field = tab.locator('.cm-search input[name="search"]');
    await field.waitFor({ timeout: STEP_TIMEOUT });
    // Filled in without a key (as when it is pasted with the mouse): what the field shows is what is found.
    await field.fill('alpha');
    await tab.keyboard.press('F3');
    const [first, length] = await selected();
    assert.ok(places.includes(first) && length === 5, `a match is selected: ${first}, ${length}`);
    await tab.keyboard.press('Control+g');
    assert.deepEqual(await selected(), [next(first, 1), 5], 'Ctrl+G goes to the next one');
    await tab.keyboard.press('F3');
    assert.deepEqual(await selected(), [next(first, 2), 5], 'and so does F3');
    await tab.keyboard.press('Shift+F3');
    assert.deepEqual(await selected(), [next(first, 1), 5], 'Shift+F3 goes back');
    assert.equal(await tab.evaluate(() => document.activeElement.name), 'search', 'and the focus stays in the panel');
    // A key of the text is no key there: nothing is deleted, or commented out, behind the panel.
    await tab.keyboard.press('Control+Shift+K');
    await tab.keyboard.press('Control+/');
    await tab.waitForTimeout(200);
    assert.equal(await text(), doc);
    // The key of finding that a person chose is the one that finds, there too.
    await tab.evaluate(() => { globalThis.lemma.settings.set('keys.bindings', { 'editor.findNext': 'F8' }); });
    const [before] = await selected();
    await tab.keyboard.press('F3');
    assert.deepEqual(await selected(), [before, 5], 'F3 is no longer its key');
    await tab.keyboard.press('F8');
    assert.deepEqual(await selected(), [next(before, 1), 5], 'F8 is');
    await tab.evaluate(() => { globalThis.lemma.settings.reset('keys.bindings'); });
    // What is looked for is what is typed: \nabla is a backslash and five letters, not a line
    // break and "abla". And what replaces a match is put in as it was typed.
    await writeSource(tab, 'a\\theta b\n\\nabla f = \\ref{x}\n\\nabla g', 0);
    await field.click();
    for (const [query, from] of [['\\nabla', 10], ['\\ref', 21], ['\\theta', 1]]) {
      await tab.keyboard.press('Control+a');
      await tab.keyboard.type(query);
      await tab.keyboard.press('Enter');
      assert.deepEqual(await selected(), [from, query.length], `${query} is found`);
    }
    assert.equal(await tab.locator('.cm-searchMatch').count(), 1, 'and marked in the text');
    await tab.locator('.cm-search input[name="replace"]').fill('\\tau');
    await tab.locator('.cm-search button[name="replace"]').click();
    await until(text, (now) => now === 'a\\tau b\n\\nabla f = \\ref{x}\n\\nabla g', 'the match to be replaced by what was typed');
    await tab.keyboard.press('Escape');
    await until(() => tab.locator('.cm-search').count(), (count) => count === 0, 'the panel to close');
    // Opened on a selection, the panel looks for what is selected.
    await tab.evaluate(() => {
      const { view } = globalThis.lemma.editor;
      view.dispatch({ selection: { anchor: 8, head: 14 } });
      view.focus();
    });
    await tab.keyboard.press('Control+f');
    await field.waitFor({ timeout: STEP_TIMEOUT });
    assert.equal(await field.inputValue(), '\\nabla');
    await tab.keyboard.press('Enter');
    assert.deepEqual(await selected(), [27, 6], 'the next one is found');
    await tab.keyboard.press('Escape');
    await until(() => tab.locator('.cm-search').count(), (count) => count === 0, 'the panel to close again');
    await visitor.close();
  });

  /* ── the lessons ────────────────────────────────────────── */
  const lessonsOf = (tab) => {
    const room = (read) => tab.evaluate(`(${read})(globalThis.lemma.room)`);
    const guide = tab.locator('.lesson-guide .preview-host');
    return {
      room,
      guide,
      map: tab.locator('.lesson-map'),
      place: () => tab.evaluate(() => document.querySelector('#app').dataset.place),
      hash: () => tab.evaluate(() => location.hash),
      text: () => room((lessons) => lessons.editor.text),
      asked: tab.locator('.task-goals:not(.task-beyond) .task-goal'),
      beyond: tab.locator('.task-beyond .task-goal'),
      met: () => tab.locator('.task-goal').evaluateAll((goals) => goals.map((goal) => goal.hasAttribute('data-met'))),
      count: () => tab.locator('.task-count').textContent(),
      said: () => tab.locator('.lesson > .spoken').textContent(),
      kept: () => tab.evaluate(() => JSON.parse(localStorage.getItem('lemma.lessons') ?? '{}')),
      act: (name) => tab.locator(`.task-actions [data-action="${name}"]`),
      shownParts: () => tab.locator('.lesson-pane, .lesson-task').evaluateAll((parts) => parts.filter((part) => part.getClientRects().length > 0).map((part) => part.className.replace('lesson-pane ', ''))),
      tabs: () => tab.locator('.lesson-tab').evaluateAll((tabs) => tabs.filter((one) => one.getClientRects().length > 0).map((one) => `${one.firstElementChild.textContent}${one.getAttribute('aria-selected') === 'true' ? '*' : ''}`)),
      /* A lesson, with its text typeset and its exercise checked once. */
      async open(id) {
        await tab.evaluate((lesson) => { location.hash = `#/lesson/${lesson}`; }, id);
        await this.ready(id);
      },
      async ready(id) {
        await tab.waitForFunction((lesson) => {
          const lessons = globalThis.lemma.room;
          const page = document.querySelector('.lesson-guide .preview-host')?.shadowRoot.querySelector('.page');
          return lessons.current === lesson && !document.querySelector('.lesson').dataset.state
            && page && page.querySelectorAll('.doc > *').length > 0 && page.querySelectorAll('.tex:not(.tex-done)').length === 0 && !page.classList.contains('stale')
            && document.querySelector('.task-count').textContent !== '' && lessons.editor.text !== '';
        }, id, { timeout: BOOT_TIMEOUT });
      },
    };
  };

  await step('the lessons: all of them on a map, one opened from it, its examples changed and put back, what it asks ticked as it is written', async () => {
    const { visitor, tab } = await visit();
    const lessons = lessonsOf(tab);
    const note = await lessons.hash();
    await tab.locator('#open-lessons').click();
    await lessons.map.locator('.map-lesson').first().waitFor({ timeout: STEP_TIMEOUT });
    assert.deepEqual([await lessons.place(), await lessons.hash(), await tab.title()], ['lessons', '#/lessons', 'Lessons \u2014 Lemma']);
    assert.equal(await tab.locator('#open-lessons').getAttribute('aria-pressed'), 'true');
    // What is about a note is put away: its panes, its menu, the switch between them.
    for (const gone of ['.workspace', '#sidebar-toggle', '#note-menu', '#topbar-actions > .segmented', '#status-position']) {
      assert.equal(await tab.locator(gone).isVisible(), false, gone);
    }
    assert.deepEqual([await lessons.map.locator('.map-chapter').count(), await lessons.map.locator('.map-lesson').count()], [8, 24]);
    assert.equal(await lessons.map.locator('.map-count').textContent(), '0 of 24');
    assert.equal((await lessons.map.locator('.map-go').textContent()).trim(), 'Begin: Your first words');
    assert.equal(await lessons.map.locator('.map-step[data-state="next"] .map-lesson').getAttribute('data-lesson'), 'first-words');
    assert.equal(await lessons.map.locator('.map-forget').count(), 0, 'nothing to forget yet');
    // The arrows walk the lessons, through the chapters.
    await lessons.map.locator('.map-lesson').first().focus();
    for (const key of ['ArrowRight', 'ArrowRight', 'ArrowRight', 'ArrowLeft', 'End', 'Home']) await tab.keyboard.press(key);
    assert.equal(await tab.evaluate(() => document.activeElement.dataset.lesson), 'first-words');
    await picture2(tab, 'lessons-map');

    await lessons.map.locator('.map-go').click();
    await lessons.ready('first-words');
    assert.deepEqual([await lessons.hash(), await tab.title()], ['#/lesson/first-words', 'Your first words \u2014 Lessons \u2014 Lemma']);
    assert.equal(await tab.locator('.lesson-where').textContent(), 'Words \u00b7 lesson 1 of 24');
    assert.deepEqual([await lessons.asked.count(), await lessons.beyond.count(), await lessons.count()], [1, 1, '0 of 1']);
    assert.equal(await tab.evaluate(() => document.activeElement.closest('.lesson-write') !== null), true, 'the cursor is where the exercise is written');
    assert.equal(await tab.locator('[data-step="previous"]').isDisabled(), true);
    assert.equal(await tab.locator('.task-solved').isVisible(), false);

    // An example of the lesson is a field: what it gives follows what is typed in it.
    const demo = lessons.guide.locator('.env-demo').first();
    const field = demo.locator('textarea.demo-edit');
    const result = demo.locator('.demo-result');
    assert.equal(await lessons.guide.locator('.env-demo[data-live]').count(), await lessons.guide.locator('.env-demo').count());
    const was = { source: await field.inputValue(), result: await result.innerText() };
    assert.equal(await demo.locator('.demo-reset').isVisible(), false);
    await field.fill('Half is $\\frac{1}{2}$.');
    await until(() => result.innerText(), (text) => text.startsWith('Half is'), 'the example to follow');
    assert.equal(await result.locator('.katex').count(), 1);
    assert.equal(await demo.getAttribute('data-changed'), '');
    // A mistake in it is said under it, and counts for nothing.
    await field.fill('\\frac{1}{');
    await until(() => demo.locator('.demo-problem').isVisible(), Boolean, 'the problem of the example to be said');
    assert.match(await demo.locator('.demo-problem').textContent(), /never closed/);
    await demo.locator('.demo-reset').click();
    await until(() => result.innerText(), (text) => text === was.result, 'the example as it was');
    assert.deepEqual([await field.inputValue(), await demo.locator('.demo-reset').isVisible(), await demo.locator('.demo-problem').isVisible()], [was.source, false, false]);
    assert.deepEqual(await lessons.met(), [false, false], 'an example solves nothing');

    // What the lesson asks is ticked when it is there, however it got there.
    await tab.locator('.lesson-write .cm-content').click();
    await tab.keyboard.press('Control+End');
    await tab.keyboard.press('Enter');
    await tab.keyboard.press('Enter');
    await tab.keyboard.type('A second one.');
    await until(lessons.met, ([first]) => first, 'the second paragraph to be seen');
    assert.deepEqual([await lessons.met(), await lessons.count()], [[true, false], '1 of 1']);
    await tab.locator('.task-solved').waitFor({ timeout: STEP_TIMEOUT });
    assert.match(await lessons.said(), /^Solved: Your first words\./);
    assert.match(await tab.locator('.task-solved-stars').textContent(), /0 of 1 so far/);
    assert.equal((await tab.locator('.task-next').textContent()).trim(), 'Next: Emphasis');
    assert.deepEqual((await lessons.kept()).done['first-words'].helped, false);
    await picture2(tab, 'lesson-solved');
    // And what lies beyond it: twenty words.
    await tab.keyboard.type(' It goes on and on with a few more words, until there are twenty of them in the note.');
    await until(lessons.met, ([, second]) => second, 'the twenty words to be counted');
    await until(() => lessons.kept(), (kept) => kept.done['first-words'].starred === true, 'the star to be kept');
    assert.match(await tab.locator('.task-solved-stars').textContent(), /a star/);

    // On to the next one; and the map knows what was done.
    await tab.locator('.task-next').click();
    await lessons.ready('emphasis');
    assert.equal(await lessons.hash(), '#/lesson/emphasis');
    assert.equal(await tab.locator('[data-step="previous"]').isDisabled(), false);
    await tab.locator('.lesson-back').click();
    await lessons.map.locator('.map-lesson').first().waitFor({ timeout: STEP_TIMEOUT });
    assert.equal(await lessons.hash(), '#/lessons');
    assert.equal(await lessons.map.locator('.map-count').textContent(), '1 of 24');
    assert.equal((await lessons.map.locator('.map-go').textContent()).trim(), 'Go on: Emphasis');
    assert.deepEqual(await lessons.map.locator('.map-step').evaluateAll((steps) => steps.slice(0, 3).map((one) => one.dataset.state)), ['done', 'next', 'open']);
    assert.equal(await lessons.map.locator('.map-step[data-state="done"] .map-star').count(), 1);
    assert.equal(await tab.evaluate(() => document.activeElement.dataset.lesson), 'emphasis', 'the focus is on the lesson that was left');
    // Out again: the note, as it was.
    await tab.locator('#open-lessons').click();
    await until(lessons.place, (place) => place === 'notes', 'the notes to be shown');
    assert.deepEqual([await lessons.hash(), await tab.locator('#open-lessons').getAttribute('aria-pressed'), await tab.locator('.workspace').isVisible()], [note, 'false', true]);
    assert.equal(await tab.evaluate(() => document.activeElement.closest('#pane-editor') !== null), true);
    // In what a lesson asks, a formula keeps the comma after it, as in a note.
    await lessons.open('inline-math');
    assert.deepEqual(
      await tab.locator('.task-goal .rich-word').first().evaluate((word) => [...word.childNodes].map((node) => (node.nodeType === 3 ? node.data : node.className))),
      ['rich-math', ','],
    );
    await visitor.close();
  });

  await step('a lesson gives its hints one at a time and its answer when asked; what was written in it is there after a reload, until it is begun again', async () => {
    const { visitor, tab } = await visit();
    const lessons = lessonsOf(tab);
    await lessons.open('fractions-roots');
    const start = await lessons.text();
    // Hints: for the first thing that is not there yet, one more with every asking.
    assert.equal((await lessons.act('hint').textContent()).trim(), 'Hint');
    await lessons.act('hint').click();
    assert.equal(await tab.locator('.task-hints li').count(), 1);
    assert.match(await lessons.said(), /^Hint: /);
    assert.equal(await lessons.asked.first().locator('.task-hints li').count(), 1, 'it is the hint of the first goal');
    assert.equal((await lessons.act('hint').textContent()).trim(), 'Another hint');
    await lessons.act('hint').click();
    assert.equal(await tab.locator('.task-hints li').count(), 2);
    assert.equal((await lessons.kept()).done?.['fractions-roots'], undefined, 'a hint solves nothing');
    // When the last one is given the button has nothing more to give, and still has the focus.
    for (let given = 2; await lessons.act('hint').getAttribute('aria-disabled') !== 'true'; given += 1) {
      assert.ok(given < 12, 'the hints come to an end');
      await lessons.act('hint').click();
    }
    const hintsGiven = await tab.locator('.task-hints li').count();
    assert.equal(await tab.evaluate(() => document.activeElement.dataset.action), 'hint');
    assert.equal(await lessons.room((room) => room.run('hint')), false);
    assert.equal(await tab.locator('.task-hints li').count(), hintsGiven);

    // The answer: shown when asked, put in the editor when asked, and taken back by Undo.
    assert.equal(await tab.locator('.task-answer').isVisible(), false);
    await lessons.act('answer').click();
    assert.deepEqual([await tab.locator('.task-answer').isVisible(), await lessons.act('answer').getAttribute('aria-expanded')], [true, 'true']);
    // It stands before its button: whoever asked with the button is taken to it, and Tab goes on from there.
    assert.equal(await tab.evaluate(() => document.activeElement.className), 'task-answer-text');
    await tab.keyboard.press('Tab');
    assert.equal(await tab.evaluate(() => document.activeElement.textContent), 'Put it in the editor');
    const answer = await tab.locator('.task-answer-text').textContent();
    assert.notEqual(answer.trim(), start.trim());
    await tab.locator('.task-answer .btn').click();
    await tab.locator('.task-solved').waitFor({ timeout: STEP_TIMEOUT });
    assert.equal(await lessons.text(), answer);
    assert.deepEqual([await tab.locator('.task-answer').isVisible(), await tab.evaluate(() => document.activeElement.closest('.lesson-write') !== null)], [false, true]);
    assert.deepEqual((await lessons.met()).slice(0, 3), [true, true, true]);
    assert.equal((await lessons.kept()).done['fractions-roots'].helped, true, 'solved, with a look at the answer');
    await tab.keyboard.press('Control+z');
    await until(lessons.text, (text) => text === start, 'Undo to take the answer back');
    await until(lessons.met, (met) => met.every((one) => !one), 'the ticks to go');
    assert.equal(await tab.locator('.task-solved').isVisible(), false);
    assert.equal(Boolean((await lessons.kept()).done['fractions-roots']), true, 'what was solved once stays solved');

    // What is written in a lesson is kept, and is there on the next visit.
    await tab.locator('.lesson-write .cm-content').click();
    await tab.keyboard.press('Control+End');
    await tab.keyboard.type(' And a word of my own.');
    await until(() => lessons.kept(), (kept) => kept.drafts?.['fractions-roots']?.endsWith('And a word of my own.'), 'what was written to be kept');
    await tab.reload();
    await tab.waitForFunction(() => 'lemma' in globalThis, null, { timeout: STEP_TIMEOUT });
    await lessons.ready('fractions-roots');
    assert.equal(await lessons.text(), `${start} And a word of my own.`);
    assert.equal(await lessons.place(), 'lessons');
    // Begun again: asked first, since something would be lost.
    await lessons.act('reset').click();
    const question = tab.locator('dialog.dialog:not(.settings)');
    await question.waitFor({ timeout: STEP_TIMEOUT });
    // Asked for again while it is being asked: there is one question.
    await tab.evaluate(() => {
      globalThis.lemma.room.run('reset');
      globalThis.lemma.commands.run('lesson.reset');
    });
    await tab.waitForTimeout(150);
    assert.equal(await question.count(), 1);
    await question.locator('.btn', { hasText: 'Cancel' }).click();
    assert.equal(await lessons.text(), `${start} And a word of my own.`);
    await lessons.act('reset').click();
    await question.locator('.btn', { hasText: 'Start over' }).click();
    await until(lessons.text, (text) => text === start, 'the lesson as it began');
    await until(() => lessons.kept(), (kept) => kept.drafts?.['fractions-roots'] === undefined, 'what was written to be dropped');
    // With nothing of one's own in it there is nothing to ask.
    await lessons.act('reset').click();
    await tab.waitForTimeout(150);
    assert.equal(await question.count(), 0);

    // Another tab that has the lesson open: each shows what is written in the other, so neither
    // puts an older text back; and one that writes nothing takes nothing away when it goes.
    const idle = listen(await visitor.newPage());
    await idle.goto(`${origin}${BASE}#/lesson/fractions-roots`);
    await lessonsOf(idle).ready('fractions-roots');
    await tab.locator('.lesson-write .cm-content').click();
    await tab.keyboard.press('Control+End');
    await tab.keyboard.type(' Kept.');
    await until(() => lessons.kept(), (kept) => kept.drafts?.['fractions-roots'] === `${start} Kept.`, 'what was written to be kept');
    await until(lessonsOf(idle).text, (text) => text === `${start} Kept.`, 'the other tab to show what was written here');
    await idle.locator('.lesson-write .cm-content').click();
    await idle.keyboard.press('Control+End');
    await idle.keyboard.type(' There.');
    await until(lessons.text, (text) => text === `${start} Kept. There.`, 'this tab to show what was written there');
    // What came from there is not this tab's to undo: Undo takes back what was typed here.
    await tab.locator('.lesson-write .cm-content').click();
    await tab.keyboard.press('Control+z');
    await until(lessons.text, (text) => text === `${start} There.`, 'Undo to take back what was typed here');
    await tab.keyboard.press('Control+y');
    await until(() => lessons.kept(), (kept) => kept.drafts?.['fractions-roots'] === `${start} Kept. There.`, 'what was written to be kept');
    await until(lessonsOf(idle).text, (text) => text === `${start} Kept. There.`, 'both tabs to show the same');
    // Two windows side by side: the one that is left keeps what was written in it at once, so
    // what is typed in the other a moment later is typed after it, and not instead of it.
    await tab.keyboard.press('Control+End');
    await tab.keyboard.type(' One.');
    await tab.evaluate(() => { dispatchEvent(new Event('blur')); });
    await until(lessonsOf(idle).text, (text) => text === `${start} Kept. There. One.`, 'the window beside it to show what was written here');
    await idle.keyboard.press('Control+End');
    await idle.keyboard.type(' Two.');
    await until(lessons.text, (text) => text === `${start} Kept. There. One. Two.`, 'this window to show what was written there');
    await tab.evaluate(() => { globalThis.lemma.room.editor.replaceText(globalThis.lemma.room.editor.text.replace(' One. Two.', '')); });
    await until(() => lessons.kept(), (kept) => kept.drafts?.['fractions-roots'] === `${start} Kept. There.`, 'what was written to be kept');
    await until(lessonsOf(idle).text, (text) => text === `${start} Kept. There.`, 'both tabs to show the same');
    await idle.evaluate(() => {
      dispatchEvent(new Event('pagehide'));
    });
    await idle.close();
    assert.equal((await lessons.kept()).drafts['fractions-roots'], `${start} Kept. There.`);

    // Not kept, where that is turned off: what is typed from then on is written nowhere, and the
    // lesson opens as it came. (What was kept before is not thrown away by a setting.)
    await tab.evaluate(() => { globalThis.lemma.settings.set('lessons.drafts', false); });
    await tab.locator('.lesson-write .cm-content').click();
    await tab.keyboard.type('x');
    await tab.waitForTimeout(900);
    assert.equal((await lessons.kept()).drafts['fractions-roots'], `${start} Kept. There.`);
    await tab.locator('.lesson-back').click();
    await lessons.map.locator('.map-lesson[data-lesson="fractions-roots"]').click();
    await lessons.ready('fractions-roots');
    assert.equal(await lessons.text(), start);
    await visitor.close();
  });

  await step('the lessons have addresses: Back and Forward go between the note, the map and a lesson, a visit can begin at one, and what is a note\u2019s is not done there', async () => {
    const { visitor, tab, app } = await visit();
    const lessons = lessonsOf(tab);
    const palette = paletteOf(tab);
    const heard = await watchKeys(tab);
    await tab.locator('.cm-content').first().click();
    const note = await lessons.hash();
    // In by its key; a lesson; and back the way one came.
    await tab.keyboard.press('Control+Alt+l');
    await lessons.map.locator('.map-lesson').first().waitFor({ timeout: STEP_TIMEOUT });
    await lessons.map.locator('.map-lesson[data-lesson="emphasis"]').click();
    await lessons.ready('emphasis');
    await tab.goBack();
    await until(lessons.hash, (hash) => hash === '#/lessons', 'Back to lead to the map');
    await lessons.map.locator('.map-lesson').first().waitFor({ timeout: STEP_TIMEOUT });
    await tab.goBack();
    await until(lessons.place, (place) => place === 'notes', 'Back to lead to the note');
    assert.equal(await lessons.hash(), note);
    await tab.goForward();
    await tab.goForward();
    await lessons.ready('emphasis');
    assert.deepEqual([await lessons.hash(), await lessons.place()], ['#/lesson/emphasis', 'lessons']);
    // The key leads out, and in again to the lesson one was in, as it was left: the hint that
    // was given, the example that was being tried, the cursor, and what Undo knows.
    await lessons.act('hint').click();
    const tried = lessons.guide.locator('.env-demo textarea.demo-edit').first();
    await tried.fill('Tried \\emph{out}.');
    await tab.locator('.lesson-write .cm-content').click();
    await tab.keyboard.press('Control+Home');
    await tab.keyboard.type('Mine. ');
    const left = { text: await lessons.text(), cursor: await lessons.room((room) => room.editor.cursor) };
    await tab.keyboard.press('Control+Alt+l');
    await until(lessons.place, (place) => place === 'notes', 'the key to lead out');
    assert.equal(await lessons.hash(), note);
    assert.equal(await tab.evaluate(() => document.activeElement.closest('#pane-editor') !== null), true, 'the cursor is in the note');
    await tab.keyboard.press('Control+Alt+l');
    await lessons.ready('emphasis');
    assert.equal(await lessons.hash(), '#/lesson/emphasis');
    assert.deepEqual({ text: await lessons.text(), cursor: await lessons.room((room) => room.editor.cursor) }, left);
    assert.equal(await tab.evaluate(() => document.activeElement.closest('.lesson-write') !== null), true, 'the cursor is in the lesson again');
    assert.deepEqual([await tab.locator('.task-hints li').count(), await tried.inputValue()], [1, 'Tried \\emph{out}.']);
    await tab.keyboard.press('Control+z');
    await until(lessons.text, (text) => text === left.text.slice('Mine. '.length), 'Undo to know what was typed before the lesson was left');

    // What is about the note is not offered in a lesson, and its key does nothing: also not to the browser.
    await tab.evaluate(() => { globalThis.print = () => { globalThis.printed = true; }; });
    await heard();
    await tab.keyboard.press('Control+p');
    assert.deepEqual(await heard(), ['p: the page\u2019s']);
    assert.equal(await tab.evaluate(() => globalThis.printed ?? false), false);
    await tab.keyboard.press('F1');
    await palette.open.waitFor({ timeout: STEP_TIMEOUT });
    await tab.keyboard.type('print');
    assert.equal((await palette.labels()).includes('Print, or save as PDF'), false);
    await palette.field.fill('>hint');
    assert.equal(await palette.active(), 'Give a hint for this lesson');
    await tab.keyboard.press('Enter');
    await palette.closed();
    assert.equal(await tab.locator('.task-hints li').count(), 2);
    // A command of the source goes to the source of the lesson.
    const before = await lessons.text();
    await tab.locator('.lesson-write .cm-content').click();
    await tab.keyboard.press('Control+Home');
    await tab.keyboard.press('F1');
    await palette.open.waitFor({ timeout: STEP_TIMEOUT });
    await tab.keyboard.type('delete the line');
    await tab.keyboard.press('Enter');
    await palette.closed();
    await until(lessons.text, (text) => text === before.slice(before.indexOf('\n') + 1), 'the first line of the lesson to be deleted');
    assert.equal(await app((lemma) => lemma.editor.text.length > 0), true, 'and nothing of the note');

    // Every lesson is in the palette, the one to go on with first in hand.
    await tab.evaluate(() => { globalThis.lemma.commands.run('palette.lessons'); });
    await palette.open.waitFor({ timeout: STEP_TIMEOUT });
    await until(palette.labels, (labels) => labels.length === 24, 'the lessons to be listed');
    assert.equal(await palette.active(), 'Emphasis');
    await tab.keyboard.type('integr');
    assert.deepEqual(await palette.labels(), ['Sums, integrals, limits']);
    await tab.keyboard.press('Enter');
    await palette.closed();
    await lessons.ready('sums-integrals');
    // "Go to a note" leads out of the lessons, and so does a search in all the notes: to the note, and its address.
    await tab.keyboard.press('Control+o');
    await palette.open.waitFor({ timeout: STEP_TIMEOUT });
    await tab.keyboard.press('Enter');
    await palette.closed();
    await until(lessons.place, (place) => place === 'notes', 'a note to be shown');
    await tab.goBack();
    await lessons.ready('sums-integrals');
    await tab.evaluate(() => { globalThis.lemma.commands.run('notes.search'); });
    await until(lessons.place, (place) => place === 'notes', 'the notes to be shown for the search');
    assert.equal(await lessons.hash(), note);
    assert.equal(await tab.evaluate(() => document.activeElement.closest('.sidebar') !== null), true, 'ready to search');

    // An address as somebody may type it, with capitals and a slash at its end, leads to the lesson.
    await tab.evaluate(() => { location.hash = '#/lesson/Sums-Integrals/'; });
    await lessons.ready('sums-integrals');
    assert.equal(await lessons.place(), 'lessons');
    // A lesson there is not: all of them, and their address. An address that is nothing: the note.
    await tab.evaluate(() => { location.hash = '#/lesson/no-such-lesson'; });
    await lessons.map.locator('.map-lesson').first().waitFor({ timeout: STEP_TIMEOUT });
    await until(lessons.hash, (hash) => hash === '#/lessons', 'the address of all the lessons');
    await tab.evaluate(() => { location.hash = '#/nowhere'; });
    await until(lessons.place, (place) => place === 'notes', 'the note to be shown');
    assert.equal(await lessons.hash(), note);
    // A visit that begins at a lesson shows the lesson, and the note is there behind it.
    await tab.goto(`${origin}${BASE}#/lesson/lists`);
    await tab.waitForFunction(() => 'lemma' in globalThis, null, { timeout: STEP_TIMEOUT });
    await lessons.ready('lists');
    assert.deepEqual([await lessons.hash(), await lessons.place(), await tab.title()], ['#/lesson/lists', 'lessons', 'Lists \u2014 Lessons \u2014 Lemma']);
    await tab.waitForTimeout(600);       // the note behind it is compiled meanwhile, and does not take the title
    assert.equal(await tab.title(), 'Lists \u2014 Lessons \u2014 Lemma');
    await tab.locator('#open-lessons').click();
    await until(lessons.place, (place) => place === 'notes', 'the notes to be shown');
    assert.equal(await tab.locator('.preview-host .doc > *').first().isVisible(), true);
    await visitor.close();
  });

  await step('a lesson on a narrow screen is read, written and seen one part at a time; with checking as you type off it is checked when asked; another tab\u2019s work shows on the map', async () => {
    const { visitor, tab } = await visit({ width: 390, height: 800 });
    const lessons = lessonsOf(tab);
    await lessons.open('lists');
    assert.deepEqual([await lessons.tabs(), await lessons.shownParts()], [['Lesson*', 'Write', 'Result'], ['lesson-guide']]);
    assert.equal(await tab.evaluate(() => document.activeElement.id), 'lesson-title', 'the lesson is read first: no keyboard comes up');
    const fits = () => tab.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.equal(await fits(), 0);
    // Each tab says which part it shows, and that part is a tab's panel here.
    const panels = () => tab.locator('.lesson-tab').evaluateAll((tabs) => tabs.map((one) => document.getElementById(one.getAttribute('aria-controls')).getAttribute('role')));
    assert.deepEqual(await panels(), ['tabpanel', 'tabpanel', 'tabpanel']);
    // What is asked is out of sight while the lesson is read: the tab that leads to it says how far it has come.
    const tabCount = tab.locator('.lesson-tab[data-tab="write"] .lesson-tab-count');
    assert.deepEqual([await tabCount.isVisible(), await tabCount.textContent(), await tab.locator('.lesson-tab[data-tab="write"]').getAttribute('aria-label')], [true, '0/1', 'Write: 0 of 1 done']);
    await tab.locator('.lesson-tab[data-tab="write"]').click();
    assert.deepEqual([await lessons.tabs(), await lessons.shownParts()], [['Lesson', 'Write*', 'Result'], ['lesson-write', 'lesson-task']]);
    assert.equal(await tab.evaluate(() => document.activeElement.closest('.lesson-write') !== null), true);
    // The arrows go from tab to tab.
    await tab.locator('.lesson-tab[data-tab="write"]').focus();
    await tab.keyboard.press('ArrowRight');
    assert.deepEqual([await lessons.tabs(), await lessons.shownParts()], [['Lesson', 'Write', 'Result*'], ['lesson-result']]);
    await tab.keyboard.press('ArrowRight');
    assert.deepEqual(await lessons.tabs(), ['Lesson*', 'Write', 'Result']);
    assert.equal(await fits(), 0);
    await picture2(tab, 'lesson-narrow');
    // The bar of the lesson, and the bar of the application over it, are on the screen.
    const off = await tab.locator('.topbar button, .lesson-bar button').evaluateAll((buttons) => buttons
      .filter((button) => button.getClientRects().length > 0 && (button.getBoundingClientRect().left < 0 || button.getBoundingClientRect().right > innerWidth))
      .map((button) => button.id || button.textContent));
    assert.deepEqual(off, []);
    // A hint asked for by its command while the lesson is read: the part where it is given is
    // shown, and it is said, from a place that is there whichever part is shown.
    await tab.evaluate(() => { globalThis.lemma.commands.run('lesson.hint'); });
    assert.deepEqual([await lessons.tabs(), await lessons.shownParts()], [['Lesson', 'Write*', 'Result'], ['lesson-write', 'lesson-task']]);
    assert.equal(await tab.locator('.task-hints li').first().isVisible(), true);
    assert.match(await lessons.said(), /^Hint: /);
    await tab.locator('.lesson-tab[data-tab="see"]').click();
    assert.equal(await tab.locator('.lesson > .spoken').evaluate((told) => told.getClientRects().length > 0), true);
    await tab.evaluate(() => { globalThis.lemma.commands.run('lesson.answer'); });
    assert.deepEqual([await lessons.tabs(), await tab.locator('.task-answer').isVisible()], [['Lesson', 'Write*', 'Result'], true]);
    await tab.evaluate(() => { globalThis.lemma.commands.run('lesson.answer'); });

    // Narrower still: the lines of an example break anew, and its field is as tall as they need.
    await lessons.open('tables');
    const example = lessons.guide.locator('textarea.demo-edit').first();
    const heights = () => example.evaluate((field) => [field.clientHeight, field.scrollHeight]);
    const [at390] = await heights();
    await tab.setViewportSize({ width: 320, height: 800 });
    await until(heights, ([shown, needed]) => shown === needed && shown > at390, 'the field of the example to grow with its lines');
    assert.equal(await fits(), 0);
    await tab.setViewportSize({ width: 390, height: 800 });
    await until(heights, ([shown, needed]) => shown === needed && shown === at390, 'the field of the example to be as it was');
    // A title that is longer than the screen is wide takes the lines it needs: it is cut nowhere.
    await lessons.open('title-contents');
    await tab.setViewportSize({ width: 320, height: 800 });
    assert.deepEqual(await tab.locator('.lesson-title').evaluate((title) => [title.textContent, title.scrollWidth <= title.clientWidth]), ['A title and a table of contents', true]);
    assert.equal(await fits(), 0);
    // A screen that is low as well (a phone on its side): the text and what is asked scroll as
    // one, what is asked is there in full, and nothing is drawn under the bar at the foot.
    await tab.setViewportSize({ width: 640, height: 360 });
    await tab.locator('.lesson-tab[data-tab="write"]').click();
    await lessons.act('reset').scrollIntoViewIfNeeded();
    assert.deepEqual(await tab.evaluate(() => {
      const goals = document.querySelector('.task-body');
      const foot = document.querySelector('.statusbar').getBoundingClientRect().top;
      return [goals.scrollHeight - goals.clientHeight, document.querySelector('.task-actions [data-action="reset"]').getBoundingClientRect().bottom <= foot + 0.5];
    }), [0, true]);
    await tab.setViewportSize({ width: 390, height: 800 });
    await lessons.open('lists');

    // Wider: the text is always there, and the lesson and its result take turns beside it. The
    // part for writing alone, which was chosen, is no part any more.
    await tab.locator('.lesson-tab[data-tab="write"]').click();
    await tab.setViewportSize({ width: 1000, height: 800 });
    await until(lessons.tabs, (tabs) => tabs.join() === 'Lesson*,Result', 'the lesson to be beside the text');
    assert.deepEqual([await lessons.shownParts(), await panels()], [['lesson-guide', 'lesson-write', 'lesson-task'], ['tabpanel', null, 'tabpanel']]);
    await tab.locator('.lesson-tab[data-tab="see"]').click();
    assert.deepEqual(await lessons.shownParts(), ['lesson-write', 'lesson-task', 'lesson-result']);
    // From the result to the place in the text that made it: the result stays where it is, and
    // its tab stays the one that is chosen and that Tab reaches.
    await tab.locator('.lesson-result .preview-host .doc > *').first().dblclick();
    await until(() => tab.evaluate(() => document.activeElement.closest('.lesson-write') !== null), Boolean, 'the cursor to be in the text');
    assert.deepEqual([await lessons.tabs(), await lessons.shownParts()], [['Lesson', 'Result*'], ['lesson-write', 'lesson-task', 'lesson-result']]);
    assert.deepEqual(await tab.locator('.lesson-tab').evaluateAll((tabs) => tabs.filter((one) => one.getClientRects().length > 0).map((one) => one.tabIndex)), [-1, 0]);
    // Wide: all three, and no tabs.
    await tab.setViewportSize({ width: 1400, height: 800 });
    await until(panels, (roles) => roles.every((role) => role === null), 'the parts to be parts of the page');
    assert.deepEqual([await lessons.tabs(), await lessons.shownParts()], [[], ['lesson-guide', 'lesson-write', 'lesson-task', 'lesson-result']]);

    // Not checked while typing: the button, or the key of "Compile now", checks.
    await tab.evaluate(() => { globalThis.lemma.settings.set('lessons.live', false); });
    assert.equal(await tab.locator('.task-check').isVisible(), true);
    await lessons.act('answer').click();
    await tab.locator('.task-answer .btn').click();
    await tab.waitForTimeout(900);
    assert.deepEqual([(await lessons.met())[0], await tab.locator('.lesson-task').getAttribute('data-stale')], [false, '']);
    await tab.locator('.task-check').click();
    await until(lessons.met, ([first]) => first, 'the Check button to check');
    assert.equal(await tab.locator('.lesson-task').getAttribute('data-stale'), null);
    assert.deepEqual([await tabCount.textContent(), await tab.locator('.lesson-tab[data-tab="write"]').getAttribute('aria-label')], ['\u2713', 'Write: solved']);
    await tab.locator('.lesson-write .cm-content').click();
    await tab.keyboard.press('Control+z');
    await tab.keyboard.press('Control+Enter');
    await until(lessons.met, ([first]) => !first, 'Ctrl+Enter to check');
    await tab.evaluate(() => { globalThis.lemma.settings.reset('lessons.live'); });
    assert.equal(await tab.locator('.task-check').isVisible(), false);

    // Another tab on the map sees what this one solved, and both forget together.
    const other = listen(await visitor.newPage());
    await other.goto(`${origin}${BASE}#/lessons`);
    await other.locator('.lesson-map .map-lesson').first().waitFor({ timeout: BOOT_TIMEOUT });
    assert.equal(await other.locator('.map-count').textContent(), '1 of 24');
    await lessons.open('first-words');
    const began = await lessons.text();
    await tab.locator('.lesson-write .cm-content').click();
    await tab.keyboard.press('Control+End');
    await tab.keyboard.press('Enter');
    await tab.keyboard.press('Enter');
    await tab.keyboard.type('Two.');
    await tab.locator('.task-solved').waitFor({ timeout: STEP_TIMEOUT });
    await until(() => other.locator('.map-count').textContent(), (count) => count === '2 of 24', 'the other tab to hear of it');
    await until(() => lessons.kept(), (kept) => kept.drafts?.['first-words'] !== undefined, 'what was written to be kept');
    // The map is drawn again for what another tab did: the focus stays on the button it was on.
    await other.locator('.map-forget').focus();
    await tab.keyboard.type(' It goes on and on with a few more words, until there are twenty of them in the note.');
    await until(() => other.locator('.map-step[data-state="done"] .map-star').count(), (stars) => stars === 1, 'the other tab to hear of the star');
    assert.equal(await other.evaluate(() => document.activeElement.className), 'btn ghost map-forget');
    await until(() => lessons.kept(), (kept) => kept.drafts?.['first-words']?.endsWith('in the note.'), 'what was written to be kept');
    await other.locator('.map-forget').click();
    const question = other.locator('dialog.dialog:not(.settings)');
    await question.locator('.btn', { hasText: 'Forget it' }).click();
    await until(() => other.locator('.map-count').textContent(), (count) => count === '0 of 24', 'everything to be forgotten');
    assert.equal(await other.locator('.map-forget').count(), 0);
    assert.equal(await other.evaluate(() => document.activeElement.dataset.lesson), 'first-words', 'the focus is on the lesson to begin with');
    assert.deepEqual(await other.evaluate(() => JSON.parse(localStorage.getItem('lemma.lessons')).done), {});
    // The lesson that is open here is as it began, as was asked there; and what is drawn again
    // for a look at the answer is no lesson solved.
    await until(lessons.text, (text) => text === began, 'the lesson to be as it began');
    await until(lessons.met, (met) => met.every((one) => !one), 'the ticks to go');
    assert.match(await lessons.said(), /^Not done any more: /);
    await lessons.act('answer').click();
    await tab.waitForTimeout(300);
    assert.deepEqual((await lessons.kept()).done, {});
    // Solved again, and forgotten from elsewhere while the other tab has the focus on its button
    // to forget: the button goes with what there was to forget, and the focus is on the one to begin with.
    await tab.locator('.lesson-write .cm-content').click();
    await tab.keyboard.press('Control+End');
    await tab.keyboard.press('Enter');
    await tab.keyboard.press('Enter');
    await tab.keyboard.type('Two.');
    await until(() => other.locator('.map-forget').count(), (count) => count === 1, 'the other tab to hear of it');
    await other.locator('.map-forget').focus();
    await tab.evaluate(() => { globalThis.lemma.progress.reset(); });
    await until(() => other.locator('.map-forget').count(), (count) => count === 0, 'the other tab to hear that it was forgotten');
    assert.equal(await other.evaluate(() => document.activeElement.classList.contains('map-go')), true);
    await visitor.close();
  });

  await step('a lesson solved after a look at the answer is not solved alone by opening it again; an engine that stops is said in the lesson, and what was written meanwhile is looked at when it runs; a lesson left while it opens is the one to come back to', async () => {
    const { visitor, tab } = await visit();
    const lessons = lessonsOf(tab);
    await lessons.open('emphasis');
    await lessons.act('answer').click();
    const answer = await tab.locator('.task-answer-text').textContent();
    await tab.locator('.task-answer .btn').click();
    await tab.locator('.task-solved').waitFor({ timeout: STEP_TIMEOUT });
    await until(() => lessons.kept(), (kept) => kept.drafts?.emphasis === answer && kept.seen?.emphasis === true, 'the text to be kept as one written after a look at the answer');
    assert.equal((await lessons.kept()).done.emphasis.helped, true);
    // Opened again, from the map and after a reload. Nothing was done: nothing is said or drawn
    // as new, and the lesson is not solved alone for it.
    const solvedGoals = () => until(lessons.met, (met) => met[0] && met[1], 'the text that was kept to be looked at');
    await tab.locator('.lesson-back').click();
    const stone = lessons.map.locator('.map-lesson[data-lesson="emphasis"]');
    await stone.waitFor({ timeout: STEP_TIMEOUT });
    assert.match(await stone.locator('.spoken').textContent(), /Solved, after a look at the answer/);
    await stone.click();
    await lessons.ready('emphasis');
    await solvedGoals();
    assert.deepEqual([(await lessons.kept()).done.emphasis.helped, await lessons.said(), await tab.locator('.task-goal[data-fresh]').count()], [true, '', 0]);
    await tab.reload();
    await tab.waitForFunction(() => 'lemma' in globalThis, null, { timeout: STEP_TIMEOUT });
    await lessons.ready('emphasis');
    await solvedGoals();
    assert.deepEqual([(await lessons.kept()).done.emphasis.helped, await lessons.said()], [true, '']);
    // Begun again, and written without a look at the answer: solved alone, and said as it comes true.
    await lessons.act('reset').click();
    await tab.locator('dialog.dialog:not(.settings) .btn', { hasText: 'Start over' }).click();
    await until(lessons.met, (met) => met.every((one) => !one), 'the lesson as it began');
    await tab.evaluate((text) => { globalThis.lemma.room.editor.replaceText(text); }, answer);
    await until(() => lessons.kept(), (kept) => kept.done.emphasis.helped === false, 'the lesson to be solved alone');
    assert.match(await lessons.said(), /^Done: .+ 2 of 2\.$/);
    await until(() => lessons.kept(), (kept) => kept.drafts?.emphasis === answer, 'the text to be kept');
    assert.equal((await lessons.kept()).seen?.emphasis, undefined);
    // What is no longer there is said too.
    await tab.evaluate(() => { globalThis.lemma.room.editor.replaceText(globalThis.lemma.room.editor.text.replace('\\emph', '\\textup')); });
    await until(lessons.met, (met) => !met[0], 'the tick to go');
    assert.match(await lessons.said(), /^Not done any more: .+ 1 of 2\.$/);

    // The engine stops while a lesson is open. It is said where the result would be, the ticks
    // are marked as those of an earlier text, and when it runs again the text is looked at.
    await lessons.open('inline-math');
    const solution = await tab.locator('.task-answer-text').textContent();
    const saidBefore = complaints.length;
    await tab.evaluate(() => { globalThis.lemma.engine.start({ pyodideUrl: `${location.origin}/pyodide/missing/` }).catch(() => {}); });
    const stopped = tab.locator('.lesson-result .preview-notice');
    await stopped.getByText('The Python engine is not running').waitFor({ timeout: STEP_TIMEOUT });
    // The runtime that is not there is the point of this; nothing else is to be said meanwhile.
    assert.deepEqual(complaints.splice(saidBefore).filter((line) => !line.includes('/pyodide/missing/') && !line.includes('Failed to load resource')), []);
    await tab.evaluate((text) => { globalThis.lemma.room.editor.replaceText(text); }, solution);
    await until(() => tab.locator('.lesson-task').getAttribute('data-stale'), (stale) => stale === '', 'the ticks to be marked as those of an earlier text');
    assert.deepEqual(await lessons.met(), [false, false, false]);
    await stopped.getByRole('button', { name: 'Start it again' }).click();
    await tab.locator('.task-solved').waitFor({ timeout: BOOT_TIMEOUT });
    assert.deepEqual([await lessons.met(), await tab.locator('.lesson-task').getAttribute('data-stale'), await stopped.isVisible()], [[true, true, true], null, false]);

    // A lesson that is left for the notes while it still opens is the one to come back to.
    const late = listen(await visitor.newPage());
    const there = lessonsOf(late);
    await late.goto(`${origin}${BASE}#/lesson/symbols`);
    await late.locator('.lesson[data-state="loading"]').waitFor({ timeout: STEP_TIMEOUT });
    await late.evaluate(() => { globalThis.lemma.commands.run('lessons.open'); });
    await until(there.place, (place) => place === 'notes', 'the notes to be shown');
    await engineReadyIn(late);
    await late.evaluate(() => { globalThis.lemma.commands.run('lessons.open'); });
    await there.ready('symbols');
    assert.deepEqual([await there.hash(), await there.place()], ['#/lesson/symbols', 'lessons']);
    await visitor.close();
  });

  await step('the top bar fits a narrow phone: nothing of it is off the screen, and no button is squeezed', async () => {
    const { visitor, tab } = await visit({ width: 320, height: 640 });
    for (const width of [320, 344, 360, 361, 390, 420, 421, 460, 461]) {
      await tab.setViewportSize({ width, height: 640 });
      const { wider, off, squeezed, brand } = await tab.evaluate(() => {
        const box = (element) => element.getBoundingClientRect();
        const there = [...document.querySelectorAll('.topbar button')].filter((element) => element.getClientRects().length > 0);
        const name = (element) => element.id || element.getAttribute('aria-label') || element.textContent.trim();
        return {
          wider: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          off: there.filter((element) => box(element).left < 0 || box(element).right > innerWidth).map(name),
          squeezed: there.filter((element) => element.matches('.btn.icon') && box(element).width < 29.5).map((element) => `${name(element)}: ${box(element).width}`),
          brand: document.querySelector('.brand-name').getClientRects().length > 0,
        };
      });
      assert.equal(wider, 0, `${width} px: the page is as wide as the screen`);
      assert.deepEqual(off, [], `${width} px: every button is on the screen`);
      assert.deepEqual(squeezed, [], `${width} px: no button is squeezed`);
      assert.equal(brand, width > 460, `${width} px: the name is written where there is room for it`);
    }
    await visitor.close();
  });

  await step('nothing was fetched from another server and nothing was logged as an error', async () => {
    assert.deepEqual([...elsewhere], []);
    assert.deepEqual(complaints, []);
  });
} catch {
  failed = true;
  if (args.shots) await picture('failure').catch(() => {});
} finally {
  await browser.close();
  server.close();
}

console.log(`${args.channel} ${browser.version()} on ${site}`);
console.log(steps.join('\n'));
if (failed) {
  if (complaints.length) console.log(`\nThe page complained:\n  ${complaints.join('\n  ')}`);
  process.exit(1);
}
console.log(`${steps.length} checks passed`);
