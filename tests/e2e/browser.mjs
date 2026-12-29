/* The whole app, in a real browser.
 *
 * Serves the site the way GitHub Pages does (under /ClientSideLatexNotes/),
 * opens it in the Chrome or Edge that is installed, and checks the things no
 * unit test can: the Python engine boots in a worker, the note is typeset,
 * typing updates the preview, problems are marked, the preview leads back to
 * the source, suggestions open and are taken with the keyboard, and a reload
 * loses nothing.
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
context.on('request', (request) => {
  const url = new URL(request.url());
  if (url.protocol.startsWith('http') && url.origin !== origin) elsewhere.add(url.origin);
});
// Use the local copy of the Python runtime. Runs before the app's own scripts, on every load.
await context.addInitScript((pyodideUrl) => {
  const stored = JSON.parse(localStorage.getItem('lemma.settings') || '{}');
  localStorage.setItem('lemma.settings', JSON.stringify({ ...stored, 'engine.pyodideUrl': pyodideUrl }));
}, `${origin}/pyodide/`);

const page = await context.newPage();
page.on('pageerror', (error) => complaints.push(`uncaught: ${error.message}`));
page.on('console', (message) => {
  if (message.type() === 'error' || message.type() === 'warning') complaints.push(`console ${message.type()}: ${message.text()}`);
});
page.on('response', (response) => {
  if (response.status() >= 400) complaints.push(`${response.status()} ${response.url()}`);
});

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
    await page.keyboard.press('Home');
    assert.equal(await lemma((app) => app.settings.get('layout.split')), 15);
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
