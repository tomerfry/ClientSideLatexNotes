import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { LiveCompiler, compileDelay, documentOptions, wellFormed } from '../../src/app/compiler.js';
import { dropDraft, loadDraft } from '../../src/app/draft.js';
import { Settings } from '../../src/core/settings.js';
import { SCHEMA } from '../../src/core/settings-schema.js';
import { SUPERSEDED } from '../../src/engine/client.js';
import { MIN_SIZE, splitFromPointer, splitLimits } from '../../src/ui/splitter.js';

class MemoryStorage {
  data = new Map();
  getItem(key) { return this.data.has(key) ? this.data.get(key) : null; }
  setItem(key, value) { this.data.set(key, String(value)); }
  removeItem(key) { this.data.delete(key); }
}

const tick = (ms = 0) => new Promise((resolve) => { setTimeout(resolve, ms); });

/* ── options and timing ───────────────────────────────────────────────── */

test('half surrogate pairs are replaced before text goes to Python', () => {
  assert.equal(wellFormed('a\ud83d\ude00b'), 'a\ud83d\ude00b');
  assert.equal(wellFormed('a\ud83db'), 'a\ufffdb');
  assert.equal(wellFormed('\ude00'), '\ufffd');
  assert.equal(wellFormed(''), '');
});

test('every document setting is an option the engine reads', () => {
  const settings = new Settings({ schema: SCHEMA, storage: new MemoryStorage() });
  const options = documentOptions(settings);
  const engine = readFileSync(new URL('../../python/texnotes/state.py', import.meta.url), 'utf8');
  const understood = new Set([...engine.matchAll(/raw\.get\("(\w+)"/g)].map((match) => match[1]));
  assert.ok(understood.size >= 8);
  for (const name of Object.keys(options)) assert.ok(understood.has(name), `the engine does not read "${name}"`);
  // The day is the only thing that is not a setting: "date" says which day it is (the engine
  // reads the clock otherwise) and "today" what \\today prints, whatever the day.
  assert.deepEqual([...understood].filter((name) => !(name in options)), ['today', 'date']);
});

test('document options follow the settings and default to what the engine defaults to', () => {
  const settings = new Settings({ schema: SCHEMA, storage: new MemoryStorage() });
  assert.deepEqual(documentOptions(settings), {
    language: 'auto', direction: 'auto',
    numberSections: true, secNumDepth: 3, numberEquations: true, equationsWithin: 'none', theoremsWithin: 'none',
    sharedTheoremCounter: false, smartQuotes: true, qedSymbol: '\u25a1', preamble: '',
  });
  settings.set('document.equationsWithin', 'section');
  settings.set('document.secNumDepth', 2);
  assert.equal(documentOptions(settings).equationsWithin, 'section');
  assert.equal(documentOptions(settings).secNumDepth, 2);
});

test('the pause before compiling grows with a slow note, up to a limit', () => {
  assert.equal(compileDelay(120, 0), 120);
  assert.equal(compileDelay(120, 40), 120);
  assert.equal(compileDelay(120, 200), 300);
  assert.equal(compileDelay(120, 60000), 1500);
  assert.equal(compileDelay(2000, 60000), 2000);
  assert.equal(compileDelay(0, 0), 0);
});

/* ── the live compiler ────────────────────────────────────────────────── */

function setup({ live = true, delay = 0 } = {}) {
  const settings = new Settings({ schema: SCHEMA, storage: new MemoryStorage() });
  settings.set('preview.live', live);
  settings.set('preview.delay', delay);
  const log = { calls: [], results: [], errors: [], released: [] };
  let next = 0;
  const editor = {
    text: 'first',
    snapshot() { next += 1; return { id: next, text: this.text }; },
    release(id) { log.released.push(id); },
  };
  const engine = {
    reply: (text) => JSON.stringify({ blocks: [], stats: { ms: 1 }, echo: text }),
    call(fn, args, options) {
      log.calls.push({ fn, args, options });
      const reply = this.reply(args[0]);
      return reply instanceof Error ? Promise.reject(reply) : Promise.resolve(reply);
    },
  };
  const compiler = new LiveCompiler({
    engine, editor, settings,
    onResult: (result, snapshot) => log.results.push({ result, snapshot }),
    onError: (error) => log.errors.push(error),
  });
  return { compiler, editor, engine, settings, log };
}

test('a run compiles a snapshot of the text and delivers both', async () => {
  const { compiler, log, settings } = setup();
  settings.set('document.numberSections', false);
  assert.equal(compiler.stale, true);
  await compiler.run();
  assert.equal(compiler.stale, false);
  assert.equal(log.calls.length, 1);
  assert.equal(log.calls[0].fn, 'compile_note');
  assert.equal(log.calls[0].args[0], 'first');
  assert.equal(JSON.parse(log.calls[0].args[1]).numberSections, false);
  assert.deepEqual(log.calls[0].options, { key: 'compile' });
  assert.equal(log.results[0].result.echo, 'first');
  assert.deepEqual(log.results[0].snapshot, { id: 1, text: 'first' });
  assert.equal(compiler.shown.id, 1);
  assert.deepEqual(log.released, []);
});

test('the snapshot of the result on screen is kept until the next result', async () => {
  const { compiler, editor, log } = setup();
  await compiler.run();
  editor.text = 'second';
  await compiler.run();
  assert.deepEqual(log.released, [1]);
  assert.equal(compiler.shown.id, 2);
  assert.equal(log.results[1].snapshot.text, 'second');
});

test('a superseded run delivers nothing and gives its snapshot back', async () => {
  const { compiler, engine, log } = setup();
  await compiler.run();
  engine.reply = () => SUPERSEDED;
  await compiler.run();
  assert.equal(log.results.length, 1);
  assert.deepEqual(log.released, [2]);
  assert.equal(compiler.shown.id, 1);
});

test('a failed run reports the error and leaves the note marked as not shown', async () => {
  const { compiler, engine, log } = setup();
  engine.reply = () => new Error('the engine is not running');
  await compiler.run();
  assert.equal(log.errors[0].message, 'the engine is not running');
  assert.deepEqual(log.released, [1]);
  assert.equal(compiler.stale, true);
  assert.equal(compiler.shown, null);

  engine.reply = () => 'not json';
  await compiler.run();
  assert.match(log.errors[1].message, /unreadable/);
  assert.deepEqual(log.released, [1, 2]);
  assert.equal(log.results.length, 0);
});

test('typing compiles once the typing pauses', async () => {
  const { compiler, editor, log } = setup({ delay: 15 });
  editor.text = 'a';
  compiler.changed();
  await tick(5);
  editor.text = 'ab';
  compiler.changed();
  assert.equal(log.calls.length, 0);
  assert.equal(compiler.stale, true);
  await tick(60);
  assert.equal(log.calls.length, 1);
  assert.equal(log.calls[0].args[0], 'ab');
  assert.equal(compiler.stale, false);
});

test('with live preview off nothing compiles until asked', async () => {
  const { compiler, log } = setup({ live: false });
  compiler.changed();
  await tick(30);
  assert.equal(log.calls.length, 0);
  assert.equal(compiler.stale, true);
  await compiler.run();
  assert.equal(log.calls.length, 1);
});

test('reset forgets the result on screen and any compilation about to start', async () => {
  const { compiler, log } = setup({ delay: 15 });
  await compiler.run();
  compiler.changed();
  compiler.reset();
  await tick(50);
  assert.equal(log.calls.length, 1);
  assert.equal(compiler.shown, null);
  assert.equal(compiler.stale, true);
});

test('a result that arrives after the text was replaced is for another note and is dropped', async () => {
  const { compiler, editor, engine, log } = setup();
  let answer;
  engine.call = (fn, args) => new Promise((resolve) => { answer = () => resolve(engine.reply(args[0])); });
  const running = compiler.run();
  editor.text = 'another note';
  compiler.reset();
  answer();
  await running;
  assert.equal(log.results.length, 0);
  assert.deepEqual(log.released, [1]);
  assert.equal(compiler.shown, null);
  assert.equal(compiler.stale, true);

  const next = compiler.run();
  answer();
  await next;
  assert.equal(log.results[0].result.echo, 'another note');
});

/* ── the draft of the version before the library ──────────────────────── */

test('the draft an earlier version kept is read once and then dropped', () => {
  const storage = new MemoryStorage();
  assert.equal(loadDraft(storage), null);
  storage.setItem('lemma.draft', JSON.stringify({ text: '\\section{Saved} $x$ \u2014 \ud83d\ude00', savedAt: 1700000000000 }));
  const draft = loadDraft(storage);
  assert.equal(draft.text, '\\section{Saved} $x$ \u2014 \ud83d\ude00');
  assert.equal(draft.savedAt, 1700000000000);
  storage.setItem('lemma.draft', JSON.stringify({ text: '' }));
  assert.equal(loadDraft(storage).text, '', 'an empty draft is still a draft');
  dropDraft(storage);
  assert.equal(loadDraft(storage), null);
  assert.equal(storage.getItem('lemma.draft'), null);
});

test('a damaged or refused draft is no draft, not an error', () => {
  const storage = new MemoryStorage();
  for (const junk of ['{', 'null', '42', '"text"', '{"text":5}', '[]']) {
    storage.setItem('lemma.draft', junk);
    assert.equal(loadDraft(storage), null, junk);
  }
  const refusing = { getItem() { throw new Error('denied'); }, removeItem() { throw new Error('denied'); } };
  assert.equal(loadDraft(refusing), null);
  assert.doesNotThrow(() => dropDraft(refusing));
});

/* ── the splitter ─────────────────────────────────────────────────────── */

test('the split is the share of the workspace on the editor side of the pointer', () => {
  const rect = { left: 100, top: 50, width: 800, height: 400 };
  assert.equal(splitFromPointer(rect, 500, 0, 'x'), 50);
  assert.equal(splitFromPointer(rect, 300, 0, 'x'), 25);
  assert.equal(splitFromPointer(rect, 300, 0, 'x-reverse'), 75);
  assert.equal(splitFromPointer(rect, 0, 150, 'y'), 25);
  assert.equal(splitFromPointer(rect, 100, 50, 'x'), 0);
  // a workspace that has no size yet must not divide by zero
  assert.ok(Number.isFinite(splitFromPointer({ left: 0, top: 0, width: 0, height: 0 }, 10, 10, 'x')));
});

test('a pane cannot be made smaller than it can be used, where there is room for two', () => {
  assert.deepEqual(splitLimits(2000, MIN_SIZE.x), [15, 85], 'a wide workspace: the percentages decide');
  assert.deepEqual(splitLimits(1000, 200), [20, 80]);
  assert.deepEqual(splitLimits(1008, 200), [19.9, 80.1], 'rounded towards the middle: never a pixel short');
  assert.deepEqual(splitLimits(300, 200), [50, 50], 'no room for two: half each');
  assert.deepEqual(splitLimits(0, 200), [15, 85], 'a workspace that is not laid out yet');
  assert.deepEqual(splitLimits(600, MIN_SIZE.y), [15, 85]);
  for (const size of [401, 640, 1008, 1279]) {
    const [low, high] = splitLimits(size, 200);
    assert.ok((low / 100) * size >= 200 && ((100 - high) / 100) * size >= 200, `${size}px`);
  }
});
