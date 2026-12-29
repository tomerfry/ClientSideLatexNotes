/* The whole app, in a real browser.
 *
 * Serves the site the way GitHub Pages does (under /ClientSideLatexNotes/),
 * opens it in the Chrome or Edge that is installed, and checks the things no
 * unit test can: the Python engine boots in a worker, the note is typeset,
 * typing updates the preview, problems are marked, the preview leads back to
 * the source, suggestions open and are taken with the keyboard, notes are
 * kept, found, thrown away, exported and imported, two tabs do not undo each
 * other, and a reload loses nothing.
 *
 * The run is self-contained: the Python runtime comes from the `pyodide`
 * package installed next to this file instead of the CDN, and the test fails
 * if the page asks any other server for anything.
 *
 *   npm ci --prefix tests/e2e                    once
 *   node tests/e2e/browser.mjs                   the working tree
 *   node tests/e2e/browser.mjs --site _site      a built site (what CI checks)
 *   ... --channel chrome|msedge|chromium   --headed   --shots <dir>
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
/** Watch what a browser context asks other servers for, and use the local copy of the Python runtime in it. */
async function prepare(browserContext, before = null) {
  browserContext.on('request', (request) => {
    const url = new URL(request.url());
    if (url.protocol.startsWith('http') && url.origin !== origin) elsewhere.add(url.origin);
  });
  // Runs before the app's own scripts, on every load.
  await browserContext.addInitScript((pyodideUrl) => {
    const stored = JSON.parse(localStorage.getItem('lemma.settings') || '{}');
    localStorage.setItem('lemma.settings', JSON.stringify({ ...stored, 'engine.pyodideUrl': pyodideUrl }));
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
    assert.equal(await note.locator('.sec').count(), 5);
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
    assert.equal(await note.locator('.sec-num').count(), 5);
    await lemma((app) => app.settings.set('document.numberSections', false));
    await until(() => note.locator('.sec-num').count(), (count) => count === 0, 'the section numbers to go');
    await lemma((app) => app.settings.reset('document.numberSections'));
    await until(() => note.locator('.sec-num').count(), (count) => count === 5, 'the section numbers to return');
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
    assert.match(await question.innerText(), /Delete .Group theory. for good\?/);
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
    assert.match(await toast('was not deleted').innerText(), /\u201cDropped in\u201d was not deleted: another tab has written in it since\./);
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
