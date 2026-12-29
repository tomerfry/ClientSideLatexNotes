/* Notes coming in: what is opened once they are here, and what is left alone. */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { exportText } from '../../src/app/settings-view.js';
import { createTransfer, importReport } from '../../src/app/transfer.js';
import { Library } from '../../src/notes/library.js';
import { MemoryStore } from '../../src/notes/store.js';
import { settle, world } from './library-helpers.js';

const file = (name, text, type = '') => {
  const bytes = new TextEncoder().encode(text);
  return { name, type, size: bytes.length, lastModified: 1_700_000_000_000, arrayBuffer: async () => bytes.buffer };
};

/* An application as the transfer sees it, with an engine that answers when the test says so. */
async function desk() {
  const w = world();
  const library = new Library({ store: new MemoryStore(), now: w.now, newId: w.newId, newRev: w.newRev, saveDelay: 60_000 });
  await library.load();
  const open = library.create({ text: 'the note that is open' });
  const state = { current: open.id, opened: [], shown: [], asked: [] };
  const engine = {
    ready: false,
    call: (name, args) => new Promise((resolve, reject) => { state.asked.push({ name, args, resolve, reject }); }),
  };
  const transfer = createTransfer({
    library,
    engine,
    settings: null,
    toasts: { show: (text, options) => state.shown.push({ text, ...options }) },
    open: (id) => {
      state.opened.push(id);
      state.current = id;
    },
    current: () => state.current,
  });
  const unpacked = (notes) => JSON.stringify({ notes, skipped: [], left: 0, manifest: false });
  return { library, transfer, state, open, unpacked };
}

test('an import is reported in a sentence or two', () => {
  assert.equal(importReport(1, 0, []), '1 note imported.');
  assert.equal(importReport(3, 0, []), '3 notes imported.');
  assert.equal(importReport(2, 1, []), '2 notes imported. 1 more was here already.');
  assert.equal(importReport(2, 4, []), '2 notes imported. 4 more were here already.');
  assert.equal(importReport(0, 1, []), 'That note is here already.');
  assert.equal(importReport(0, 5, []), 'Those 5 notes are here already.');
  assert.equal(importReport(0, 0, []), 'There was nothing to import.');
  assert.equal(
    importReport(1, 0, [{ file: 'a.png', reason: 'not a LaTeX file' }]),
    '1 note imported. Left out: a.png (not a LaTeX file).',
  );
  const many = ['a', 'b', 'c', 'd', 'e'].map((name) => ({ file: `${name}.bin`, reason: 'not text' }));
  assert.equal(
    importReport(0, 0, many),
    'Left out: a.bin (not text), b.bin (not text), c.bin (not text), and 2 more.',
  );
});

test('a file that is imported is opened', async (t) => {
  const { library, transfer, state } = await desk();
  t.after(() => library.close());
  await transfer.importFiles([file('one.tex', '\\section{One}\n'), file('two.tex', '\\section{Two}\n')]);
  const one = library.list().find((note) => note.text === '\\section{One}\n');
  assert.deepEqual(state.opened, [one.id], 'the first of them');
  assert.equal(state.shown.length, 1);
  assert.equal(state.shown[0].text, '2 notes imported.');
  assert.equal(state.shown[0].action, null, 'it is on the screen: there is nothing to offer');

  // What is here already is not imported again, and nothing is opened for it.
  await transfer.importFiles([file('again.tex', '\\section{One}\n')]);
  assert.deepEqual(state.opened, [one.id]);
  assert.equal(state.shown[1].text, 'That note is here already.');
  assert.equal(state.shown[1].action, null);
});

test('a file of settings is not made into a note', async (t) => {
  const { library, transfer, state } = await desk();
  t.after(() => library.close());
  const exported = exportText({ 'appearance.theme': 'monokai' }, { version: '0.1.0' });
  await transfer.importFiles([file('lemma-settings-2026-12-29.json', exported, 'application/json')]);
  assert.equal(library.list().length, 1, 'the note that was there');
  assert.deepEqual(state.opened, []);
  assert.equal(state.shown[0].text, 'Left out: lemma-settings-2026-12-29.json (a file of settings: import it in the settings).');
  assert.equal(state.shown[0].tone, 'error');

  // Among notes it is left out, and the notes come in. JSON that is not Lemma's settings is text like any other.
  await transfer.importFiles([file('settings.json', exported), file('one.tex', '\\section{One}\n'), file('data.json', '{"kind":"other"}')]);
  assert.deepEqual(library.list().map((note) => note.text).sort(), ['\\section{One}\n', 'the note that is open', '{"kind":"other"}'].sort());
  assert.equal(state.shown[1].text, '2 notes imported. Left out: settings.json (a file of settings: import it in the settings).');
});

test('an archive that takes its time is opened if the person has waited for it', async (t) => {
  const { library, transfer, state, unpacked } = await desk();
  t.after(() => library.close());
  const importing = transfer.importFiles([file('notes.zip', 'PK', 'application/zip')]);
  await settle();
  assert.equal(state.asked.length, 1);
  assert.equal(state.asked[0].name, 'unpack_notes');
  state.asked[0].resolve(unpacked([{ file: 'notes/a.tex', text: 'A' }, { file: 'notes/b.tex', text: 'B' }]));
  await importing;
  assert.deepEqual(state.opened, [library.list().find((note) => note.text === 'A').id]);
  assert.equal(state.shown[0].action, null);
});

test('an import that ends late does not take the person away from what they are writing', async (t) => {
  const { library, transfer, state, open, unpacked } = await desk();
  t.after(() => library.close());

  // They went on typing in the note that is open.
  let importing = transfer.importFiles([file('notes.zip', 'PK', 'application/zip')]);
  await settle();
  library.edit(open.id, 'the note that is open, and a sentence more');
  state.asked[0].resolve(unpacked([{ file: 'a.tex', text: 'A' }]));
  await importing;
  assert.deepEqual(state.opened, [], 'the note they are writing stays open');
  const first = library.list().find((note) => note.text === 'A');
  assert.equal(state.shown[0].text, '1 note imported.');
  assert.equal(state.shown[0].action.label, 'Show');
  state.shown[0].action.run();
  assert.deepEqual(state.opened, [first.id], 'what came in is one click away');

  // They opened another note meanwhile.
  state.opened.length = 0;
  const other = library.create({ text: 'another note' });
  importing = transfer.importFiles([file('more.zip', 'PK', 'application/zip')]);
  await settle();
  state.current = other.id;
  state.asked[1].resolve(unpacked([{ file: 'b.tex', text: 'B' }]));
  await importing;
  assert.deepEqual(state.opened, []);
  assert.equal(state.shown[1].action.label, 'Show');

  // Nothing came in that can be shown: there is nothing to offer either.
  importing = transfer.importFiles([file('trash.zip', 'PK', 'application/zip')]);
  await settle();
  library.edit(other.id, 'another note, typed on');
  state.asked[2].resolve(unpacked([{ file: 'trash/c.tex', text: 'C', trashed: 1_700_000_000_000 }]));
  await importing;
  assert.deepEqual(state.opened, []);
  assert.equal(state.shown[2].action, null);
  assert.equal(library.trashed().length, 1);
});
