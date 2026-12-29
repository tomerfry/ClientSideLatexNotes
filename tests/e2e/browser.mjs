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
 * Emacs and Vim edit the source with their own keys.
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
    assert.deepEqual(await tab.locator('.settings-cat > span:first-child').allInnerTexts(), ['Appearance', 'Editor', 'Autocomplete', 'Preview', 'Document', 'Layout', 'Notes', 'Engine']);
    assert.equal(await tab.locator('.settings-cat[aria-current="true"] > span:first-child').innerText(), 'Appearance');
    // Every control has a name: its label, or one of its own.
    const unnamed = await dialog.locator('input:not([type="hidden"]), select, textarea, button').evaluateAll((controls) => controls
      .filter((control) => !(control.labels?.length || control.getAttribute('aria-label') || control.getAttribute('aria-labelledby') || control.textContent.trim() || control.title))
      .map((control) => control.outerHTML.slice(0, 80)));
    assert.deepEqual(unnamed, []);
    await picture2(tab, 'settings');

    await tab.keyboard.type('trash');
    assert.deepEqual(await shown(), ['notes.trashDays']);
    assert.equal(await tab.locator('.setting[data-key="notes.trashDays"] mark').first().innerText(), 'trash');
    assert.deepEqual(await tab.locator('.settings-cat:not(:disabled) > span:first-child').allInnerTexts(), ['Notes']);
    await tab.locator('.settings-search').fill('no such thing');
    assert.deepEqual(await shown(), []);
    assert.match(await tab.locator('.settings-main .panel-empty').innerText(), /No setting has \u201cno such thing\u201d/);
    // Escape takes the search back first, and leaves the dialog open.
    await tab.keyboard.press('Escape');
    assert.equal(await tab.locator('.settings-search').inputValue(), '');
    assert.equal(await dialog.count(), 1);
    assert.equal((await shown()).length, all.length);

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
      const [chooser] = await Promise.all([tab.waitForEvent('filechooser'), tab.getByRole('button', { name: 'Import' }).click()]);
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
  const hebrewNote = async (viewport) => {
    const visited = await visit(viewport);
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
