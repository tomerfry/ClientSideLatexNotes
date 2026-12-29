/* The notes model, on a store in memory: what it lists and finds, what it
 * writes and when, and what two tabs on one store do to each other. */

import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';

import { Library, nameFromFile, nameOf, storageJournal } from '../../src/notes/library.js';
import { MemoryStore, openNoteStore } from '../../src/notes/store.js';
import { hub, journal, settle, shelf, watch, world } from './library-helpers.js';

const opened = [];

async function library(options = {}) {
  const w = options.world ?? world();
  const store = options.store ?? new MemoryStore();
  const lib = new Library({ store, now: w.now, newId: w.newId, newRev: w.newRev, saveDelay: 5, ...options });
  opened.push(lib);
  const recovered = await lib.load();
  return { lib, store, world: w, recovered };
}

// A library that still means to write would keep the test waiting for it.
afterEach(() => {
  for (const lib of opened.splice(0)) lib.close();
});

const stored = async (store) => (await store.all()).sort((a, b) => (a.id < b.id ? -1 : 1));
const texts = (notes) => notes.map((note) => note.text);

test('a note is created, typed in and written a moment later', async () => {
  const { lib, store } = await library();
  const events = [];
  lib.on('change', (ids, origin) => events.push(['change', ids, origin]));
  lib.on('saved', () => events.push(['saved']));

  const note = lib.create({ text: 'first' });
  assert.deepEqual(note, { id: 'n1', title: '', name: '', text: 'first', created: note.updated, updated: note.updated, pinned: false, trashed: null });
  assert.equal(lib.pending, true);
  assert.deepEqual(await stored(store), [], 'nothing is written while it is being typed');

  lib.edit('n1', 'first, and more');
  lib.edit('n1', 'first, and more');                       // the same text again is no change
  assert.equal(lib.get('n1').updated, note.updated + 1000);
  assert.equal(lib.get('n1').created, note.created);
  assert.equal(await lib.flush(), true);
  assert.equal(lib.pending, false);
  assert.deepEqual(await stored(store), [{ ...lib.get('n1'), rev: 'r1' }]);
  assert.deepEqual(events, [['change', ['n1'], 'local'], ['change', ['n1'], 'local'], ['saved']]);

  lib.edit('n1', 'again');
  await new Promise((resolve) => setTimeout(resolve, 40));  // no flush: the delay passes
  assert.equal((await stored(store))[0].text, 'again');
  assert.equal((await stored(store))[0].rev, 'r2', 'every write has a revision of its own');
});

test('notes are listed pinned first, then as asked', async () => {
  const { lib } = await library();
  const a = lib.create({ text: 'a', title: 'Zeta' });
  const b = lib.create({ text: 'b', title: 'alpha 10' });
  const c = lib.create({ text: 'c', title: 'Alpha 9' });
  const d = lib.create({ text: 'd' });
  assert.deepEqual(lib.list().map((note) => note.id), [d.id, c.id, b.id, a.id], 'the one changed last comes first');
  lib.edit(a.id, 'a changed');
  assert.deepEqual(lib.list().map((note) => note.id), [a.id, d.id, c.id, b.id]);
  assert.deepEqual(lib.list({ sort: 'created' }).map((note) => note.id), [d.id, c.id, b.id, a.id]);
  assert.deepEqual(lib.list({ sort: 'title' }).map(nameOf), ['Alpha 9', 'alpha 10', 'Untitled note', 'Zeta'], 'numbers count as numbers');
  lib.pin(b.id);
  assert.deepEqual(lib.list().map((note) => note.id), [b.id, a.id, d.id, c.id]);
  assert.equal(lib.get(b.id).updated, b.updated, 'pinning is not a change of the note');
  lib.pin(b.id, false);
  assert.deepEqual(lib.list({ sort: 'nonsense' }).map((note) => note.id), [a.id, d.id, c.id, b.id]);
});

test('a note is called by its title, else by the file it came from', () => {
  assert.equal(nameOf({ title: 'Basel', name: 'file' }), 'Basel');
  assert.equal(nameOf({ title: '', name: 'file' }), 'file');
  assert.equal(nameOf({ title: '', name: '' }), 'Untitled note');
  assert.equal(nameFromFile('notes/Basel problem.tex'), 'Basel problem');
  assert.equal(nameFromFile('C:\\work\\chapter.one.LTX'), 'chapter.one');
  assert.equal(nameFromFile('plain'), 'plain');
  assert.equal(nameFromFile(undefined), '');
});

test('the engine names a note without changing it', async () => {
  const { lib } = await library();
  const note = lib.create({ text: '\\section{Basel}', name: 'file', untitled: true });
  assert.deepEqual(lib.unnamed().map((entry) => entry.id), [note.id]);
  lib.setTitle(note.id, 'Basel');
  assert.equal(lib.get(note.id).title, 'Basel');
  assert.equal(lib.get(note.id).updated, note.updated);
  assert.equal('untitled' in lib.get(note.id), false);
  assert.deepEqual(lib.unnamed(), []);
  const same = lib.get(note.id);
  lib.setTitle(note.id, 'Basel');
  assert.equal(lib.get(note.id), same, 'the same title again is no change');
  lib.setTitle(note.id, 42);
  lib.setTitle('nowhere', 'x');
  assert.equal(lib.get(note.id), same);

  const empty = lib.create({ text: '', untitled: true });
  lib.setTitle(empty.id, '');                              // named, even if the name is empty
  assert.deepEqual(lib.unnamed(), []);
});

test('search finds every word, names before texts, and shows the line', async () => {
  const { lib } = await library();
  lib.create({ title: 'Basel problem', text: 'The sum of reciprocal squares.\nEuler solved it in 1734.' });
  lib.create({ title: 'Primes', text: 'There are infinitely many.\n  A proof by Euclid; Euler gave another, via the Basel-like product.' });
  lib.create({ title: 'Groups', text: 'Nothing about that here.' });
  lib.trash(lib.create({ title: 'Old Basel draft', text: 'thrown away' }).id);

  assert.equal(lib.search('').length, 3);
  assert.equal(lib.search('   ').length, 3);
  assert.deepEqual(lib.search('basel').map(({ note }) => note.title), ['Basel problem', 'Primes']);
  assert.deepEqual(lib.search('EULER basel').map(({ note }) => note.title), ['Primes', 'Basel problem'], 'neither has both in its name');
  assert.deepEqual(lib.search('euler squares').map(({ note }) => note.title), ['Basel problem']);
  assert.deepEqual(lib.search('missing'), []);

  const [, primes] = lib.search('basel');
  assert.deepEqual(primes.snippet, { before: '\u2026Euler gave another, via the ', match: 'Basel', after: '-like product.' });
  lib.create({ title: 'Long line', text: `${'word '.repeat(20)}unbrokenprefix-needle and the rest of a line that goes on ${'and on '.repeat(20)}` });
  const long = lib.search('needle')[0].snippet;
  assert.equal(long.before, '\u2026word word unbrokenprefix-', 'cut at a gap, not in a word');
  assert.equal(long.before.length + long.match.length + long.after.length <= 100, true);
  const [basel] = lib.search('basel');
  assert.equal(basel.snippet, null, 'found in the name only');
  const snippet = (query, title) => lib.search(query).find(({ note }) => note.title === title).snippet;
  assert.deepEqual(snippet('euler', 'Basel problem'), { before: '', match: 'Euler', after: ' solved it in 1734.' });
  assert.deepEqual(snippet('euler', 'Primes'), { before: 'A proof by Euclid; ', match: 'Euler', after: ' gave another, via the Basel-like product.' });
  assert.deepEqual(snippet('proof', 'Primes'), { before: 'A ', match: 'proof', after: ' by Euclid; Euler gave another, via the Basel-like product.' });
});

test('a snippet is never built on positions that folding case moved', async () => {
  const { lib } = await library();
  lib.create({ title: 'Turkish', text: '\u0130stanbul and more text with a needle in it' });   // "İ" is two characters in lower case
  const [found] = lib.search('needle');
  assert.equal(found.snippet, null);
});

test('the trash keeps notes until it is emptied, or until they are old', async () => {
  const { lib, store, world: w } = await library();
  const a = lib.create({ text: 'a' });
  const b = lib.create({ text: 'b' });
  const c = lib.create({ text: 'c' });
  lib.pin(a.id);
  lib.trash(a.id);
  lib.trash(b.id);
  assert.deepEqual(texts(lib.list()), ['c']);
  assert.deepEqual(texts(lib.trashed()), ['b', 'a'], 'what was thrown away last comes first');
  assert.equal(lib.get(a.id).pinned, false);
  assert.equal(lib.size, 3);

  lib.restore(a.id);
  assert.deepEqual(texts(lib.list()), ['c', 'a']);
  lib.remove(b.id);
  assert.equal(lib.get(b.id), null);
  await lib.flush();
  assert.deepEqual(texts(await stored(store)), ['a', 'c']);

  lib.trash(c.id);
  await lib.flush();
  w.advance(31 * 86_400_000);
  const later = await library({ store, world: w });
  assert.deepEqual(texts(later.lib.list()), ['a']);
  assert.deepEqual(later.lib.trashed(), [], 'after thirty days the trash lets go');
  assert.deepEqual(texts(await stored(store)), ['a']);

  later.lib.trash(a.id);
  await later.lib.flush();
  w.advance(400 * 86_400_000);
  const never = await library({ store, world: w, trashDays: () => 0 });
  assert.deepEqual(texts(never.lib.trashed()), ['a'], 'unless it was told to keep everything');
  never.lib.emptyTrash();
  never.lib.emptyTrash();
  await never.lib.flush();
  assert.deepEqual(await stored(store), []);
});

test('a shorter time in the trash counts from then on: what is in it stays as long as it was given', async () => {
  const DAY = 86_400_000;
  const w = world();
  const store = new MemoryStore();
  let days = 0;
  const open = async () => (await library({ store, world: w, trashDays: () => days })).lib;
  const inTrash = async () => texts((await open()).trashed()).sort();

  let lib = await open();
  lib.trash(lib.create({ text: 'for good' }).id);           // while the trash was never emptied by itself
  days = 365;
  lib.trash(lib.create({ text: 'a year' }).id);
  await lib.flush();
  assert.deepEqual((await stored(store)).map((note) => [note.text, note.keep]).sort(), [['a year', 365], ['for good', 0]]);

  // The settings are put back to what they were at first, or a file brings a shorter time: thirty days.
  days = 30;
  w.advance(100 * DAY);
  assert.deepEqual(await inTrash(), ['a year', 'for good'], 'nothing goes sooner than was said when it was thrown away');
  lib = await open();
  lib.trash(lib.create({ text: 'a month' }).id);            // what is thrown away now is given thirty days
  await lib.flush();
  w.advance(31 * DAY);
  assert.deepEqual(await inTrash(), ['a year', 'for good']);
  w.advance(300 * DAY);
  assert.deepEqual(await inTrash(), ['for good'], 'the year is over');
  assert.deepEqual(texts(await stored(store)), ['for good']);

  // A longer time counts for everything in the trash, and so does "never".
  lib = await open();
  lib.trash(lib.create({ text: 'thirty days, then more' }).id);
  await lib.flush();
  days = 90;
  w.advance(60 * DAY);
  assert.deepEqual(await inTrash(), ['for good', 'thirty days, then more']);
  days = 0;
  w.advance(4000 * DAY);
  assert.deepEqual(await inTrash(), ['for good', 'thirty days, then more']);
  days = 90;
  assert.deepEqual(await inTrash(), ['for good']);

  // Taken out of the trash, a note is promised nothing; thrown away again, what the trash keeps then.
  days = 7;
  lib = await open();
  const [note] = lib.trashed();
  lib.restore(note.id);
  assert.equal(lib.get(note.id).keep, null);
  lib.trash(note.id);
  assert.equal(lib.get(note.id).keep, 7);
  await lib.flush();
  w.advance(8 * DAY);
  assert.deepEqual(await inTrash(), []);

  // A note that came in already thrown away is given what the trash keeps when it comes in. One that
  // was thrown away before any of this was written down is given, the first time it is read, what
  // the trash keeps then: from that moment it is as safe as the others.
  days = 20;
  lib = await open();
  lib.add([{ text: 'came in thrown away', trashed: w.now() - 15 * DAY }]);
  await lib.flush();
  await store.write({ put: [{ id: 'old-1', title: '', name: '', text: 'from before', created: 1, updated: 1, pinned: false, trashed: w.now() - 15 * DAY }] });
  assert.deepEqual((await stored(store)).map((record) => [record.text, record.keep]).sort(), [['came in thrown away', 20], ['from before', undefined]]);
  assert.deepEqual(await inTrash(), ['came in thrown away', 'from before']);
  assert.deepEqual((await stored(store)).map((record) => record.keep), [20, 20], 'written down, and stored');
  days = 10;
  assert.deepEqual(await inTrash(), ['came in thrown away', 'from before'], 'fifteen days in a trash that kept twenty');
  w.advance(6 * DAY);
  assert.deepEqual(await inTrash(), []);
  // Unless it is over already by the time there is when it is first read.
  await store.write({ put: [{ id: 'old-2', title: '', name: '', text: 'long gone', created: 1, updated: 1, pinned: false, trashed: w.now() - 11 * DAY }] });
  assert.deepEqual(await inTrash(), []);
});

test('a copy is a note of its own', async () => {
  const { lib } = await library();
  const note = lib.create({ text: 'body', title: 'Title', name: 'file' });
  lib.pin(note.id);
  const copy = lib.duplicate(note.id);
  assert.notEqual(copy.id, note.id);
  assert.deepEqual([copy.text, copy.title, copy.name, copy.pinned], ['body', 'Title', 'file', false]);
  assert.equal(lib.duplicate('nowhere'), null);
});

test('notes from outside are taken once', async () => {
  const { lib, world: w } = await library();
  lib.create({ text: 'here already' });
  const first = lib.add([
    { text: 'here already', file: 'a.tex' },
    { text: 'new', file: 'chapters/One.tex' },
    { text: 'new', file: 'chapters/copy of One.tex' },
    { text: 'kept as it was', file: 'notes/Kept.tex', id: 'old-1', created: 5, updated: 6, pinned: true, trashed: null },
    { text: 'in the trash', id: 'old-2', updated: 7, trashed: 8 },
    { file: 'no text' }, null, 'nonsense',
  ]);
  assert.equal(first.unchanged, 2);
  assert.deepEqual(first.added.map((note) => [note.id, note.name, note.text]), [
    ['n2', 'One', 'new'], ['old-1', 'Kept', 'kept as it was'], ['old-2', '', 'in the trash'],
  ]);
  assert.deepEqual([first.added[1].created, first.added[1].updated, first.added[1].pinned], [5, 6, true]);
  assert.deepEqual([first.added[2].created, first.added[2].trashed], [7, 8], 'a note is not younger than its last change');
  assert.equal(first.added[0].created, first.added[0].updated);
  assert.ok(first.added[0].created <= w.time && first.added[0].created > 1_000_000);
  assert.ok(first.added.every((note) => note.untitled && note.title === ''));
  assert.deepEqual(texts(lib.trashed()), ['in the trash']);

  const again = lib.add([{ text: 'new' }, { text: 'kept as it was', id: 'old-1' }]);
  assert.deepEqual([again.added.length, again.unchanged], [0, 2], 'the same file again changes nothing');

  const clash = lib.add([{ text: 'another text under a taken id', id: 'old-1' }, { text: 'a bad id', id: '../x' }, { text: 'twice', id: 'dup' }, { text: 'twice more', id: 'dup' }]);
  assert.deepEqual(clash.added.map((note) => note.id), ['n3', 'n4', 'dup', 'n5']);
  assert.equal(lib.get('old-1').text, 'kept as it was', 'nothing that is here is replaced');
  assert.deepEqual(lib.add('not a list'), { added: [], unchanged: 0 });
});

test('a write that fails is said, and tried again with the next change', async () => {
  const store = new MemoryStore();
  const write = store.write.bind(store);
  let broken = true;
  store.write = (batch) => (broken ? Promise.reject(new DOMException('full', 'QuotaExceededError')) : write(batch));
  const { lib } = await library({ store });
  const events = [];
  lib.on('failed', (error) => events.push(`failed: ${error.name}`));
  lib.on('saved', () => events.push('saved'));

  const note = lib.create({ text: 'a' });
  lib.remove(lib.create({ text: 'gone before it was ever written' }).id);
  assert.equal(await lib.flush(), false);
  assert.equal(lib.pending, true);
  assert.equal(lib.failure.name, 'QuotaExceededError');

  broken = false;
  lib.edit(note.id, 'ab');
  assert.equal(await lib.flush(), true);
  assert.equal(lib.failure, null);
  assert.deepEqual(texts(await stored(store)), ['ab']);
  assert.deepEqual(events, ['failed: QuotaExceededError', 'saved']);
});

test('what one tab writes, the other shows', async () => {
  const tabs = hub();
  const store = new MemoryStore();
  const w = world();
  const one = (await library({ store, world: w, channel: tabs.channel() })).lib;
  const two = (await library({ store, world: w, channel: tabs.channel() })).lib;
  const heard = [];
  two.on('change', (ids, origin) => heard.push([ids, origin]));

  const note = one.create({ text: 'from the first tab' });
  await one.flush();
  await tabs.deliver();
  assert.equal(two.get(note.id).text, 'from the first tab');
  assert.deepEqual(heard, [[[note.id], 'remote']]);

  two.edit(note.id, 'changed in the second');
  two.pin(note.id);
  await two.flush();
  await tabs.deliver();
  assert.equal(one.get(note.id).text, 'changed in the second');
  assert.equal(one.get(note.id).pinned, true);

  one.trash(note.id);
  await one.flush();
  await tabs.deliver();
  assert.deepEqual(two.list(), []);
  one.remove(note.id);
  await one.flush();
  await tabs.deliver();
  assert.equal(two.get(note.id), null);
  assert.equal(two.size, 0);
  assert.equal(one.pending || two.pending, false);
  assert.deepEqual(await stored(store), []);
});

test('two tabs typing in one note lose no text: the overwritten version is kept as a note', async () => {
  const tabs = hub();
  const store = new MemoryStore();
  const w = world();
  const one = (await library({ store, world: w, channel: tabs.channel() })).lib;
  const note = one.create({ text: 'base' });
  await one.flush();
  const two = (await library({ store, world: w, channel: tabs.channel() })).lib;
  const conflicts = [];
  two.on('conflict', (copy, original) => conflicts.push([copy.text, original.text]));

  one.edit(note.id, 'base + first tab');
  two.edit(note.id, 'base + second tab');
  await one.flush();
  await tabs.deliver();                                   // the second tab hears it while its own change is unsaved
  assert.equal(two.get(note.id).text, 'base + second tab', 'what is being typed is not replaced under the cursor');
  await two.flush();
  await tabs.deliver();

  assert.equal(two.get(note.id).text, 'base + second tab');
  assert.deepEqual(conflicts, [['base + first tab', 'base + second tab']]);
  const copies = two.list().filter((entry) => entry.conflict);
  assert.equal(copies.length, 1);
  assert.equal(copies[0].text, 'base + first tab');
  assert.notEqual(copies[0].id, note.id);
  assert.deepEqual(texts(one.list()).sort(), ['base + first tab', 'base + second tab'], 'and both tabs end up with both');
  assert.deepEqual(texts(await stored(store)).sort(), ['base + first tab', 'base + second tab']);

  two.edit(copies[0].id, 'worked on');
  assert.equal('conflict' in two.get(copies[0].id), false, 'once it is worked on it is a note like any other');
});

test('a change that touches no text is no conflict', async () => {
  const tabs = hub();
  const store = new MemoryStore();
  const w = world();
  const one = (await library({ store, world: w, channel: tabs.channel() })).lib;
  const note = one.create({ text: 'base' });
  await one.flush();
  const two = (await library({ store, world: w })).lib;       // a tab that hears nothing
  let conflicts = 0;
  two.on('conflict', () => { conflicts += 1; });

  one.pin(note.id);
  await one.flush();
  two.edit(note.id, 'base, typed on');
  await two.flush();
  assert.equal(conflicts, 0);
  assert.equal(two.list().length, 1);
  assert.equal((await stored(store))[0].text, 'base, typed on');

  one.edit(note.id, 'base, typed on');                     // the same words in both
  two.edit(note.id, 'base, typed on!');
  await two.flush();
  await one.flush();
  assert.equal(conflicts, 0);
});

test('a tab that heard nothing catches up when it looks again', async () => {
  const store = new MemoryStore();
  const w = world();
  const one = (await library({ store, world: w })).lib;
  const two = (await library({ store, world: w })).lib;
  const kept = one.create({ text: 'kept' });
  const gone = one.create({ text: 'to be deleted' });
  await one.flush();
  await two.refresh();
  assert.deepEqual(texts(two.list()).sort(), ['kept', 'to be deleted']);

  one.edit(kept.id, 'kept, and changed');
  one.remove(gone.id);
  const fresh = one.create({ text: 'new' });
  await one.flush();
  const mine = two.create({ text: 'only in the second tab, unsaved' });
  const changes = [];
  two.on('change', (ids, origin) => changes.push([[...ids].sort(), origin]));
  await two.refresh();
  assert.deepEqual(texts(two.list()).sort(), ['kept, and changed', 'new', 'only in the second tab, unsaved']);
  assert.deepEqual(changes, [[[gone.id, kept.id, fresh.id].sort(), 'remote']]);
  assert.equal(two.get(mine.id).text, 'only in the second tab, unsaved');
});

test('a note deleted in one tab while typed in another comes back with what was typed', async () => {
  const tabs = hub();
  const store = new MemoryStore();
  const w = world();
  const one = (await library({ store, world: w, channel: tabs.channel() })).lib;
  const note = one.create({ text: 'base' });
  await one.flush();
  const two = (await library({ store, world: w, channel: tabs.channel() })).lib;
  let conflicts = 0;
  two.on('conflict', () => { conflicts += 1; });

  two.edit(note.id, 'base, still being written');
  one.remove(note.id);
  await one.flush();
  await tabs.deliver();
  assert.equal(two.get(note.id).text, 'base, still being written');
  await two.flush();
  await tabs.deliver();
  assert.equal(conflicts, 0);
  assert.equal(one.get(note.id).text, 'base, still being written');
  assert.equal((await stored(store)).length, 1);
});

test('a page that closes leaves what is unsaved for the next visit', async () => {
  const store = new MemoryStore();
  const w = world();
  const log = journal();
  const first = (await library({ store, world: w, journal: log })).lib;
  const note = first.create({ text: 'saved' });
  await first.flush();
  assert.deepEqual(log.entries(), []);

  // The write of a closing page never lands.
  first.edit(note.id, 'saved, and then typed just before closing');
  const unwritten = first.create({ text: 'never written at all' });
  store.write = () => new Promise(() => {});
  first.park();
  assert.deepEqual(texts(log.entries()).sort(), ['never written at all', 'saved, and then typed just before closing']);
  assert.deepEqual(texts(await stored(store)), ['saved']);

  delete store.write;
  const next = await library({ store, world: w, journal: journal(log.storage) });
  assert.deepEqual(next.recovered.sort(), [note.id, unwritten.id].sort());
  assert.equal(next.lib.get(note.id).text, 'saved, and then typed just before closing');
  assert.equal('conflict' in next.lib.get(note.id), false);
  assert.deepEqual(texts(await stored(store)).sort(), ['never written at all', 'saved, and then typed just before closing']);
  assert.deepEqual(log.entries(), [], 'once it is stored the journal is empty again');
  assert.equal(next.lib.size, 2);
});

test('what a closed page left is kept beside a note that was changed since', async () => {
  const store = new MemoryStore();
  const w = world();
  const log = journal();
  const first = (await library({ store, world: w, journal: log })).lib;
  const note = first.create({ text: 'base' });
  await first.flush();
  const other = (await library({ store, world: w, journal: journal(log.storage) })).lib;      // a tab that stays open

  first.edit(note.id, 'base, typed in the tab that closed');
  store.write = () => new Promise(() => {});                 // its write never lands
  first.park();
  await settle();
  delete store.write;
  other.edit(note.id, 'base, changed in the other tab');
  await other.flush();
  assert.equal(log.entries().length, 1, 'the other tab never saw that text: the journal still has it');

  // The next visit opens two tabs at once: both read the journal, and it is still one copy.
  const [next, twin] = await Promise.all([
    library({ store, world: w, journal: journal(log.storage) }),
    library({ store, world: w, journal: journal(log.storage) }),
  ]);
  assert.equal(next.lib.get(note.id).text, 'base, changed in the other tab', 'the note is what was stored last');
  assert.equal(next.recovered.length, 1);
  assert.deepEqual(twin.recovered, next.recovered);
  const copy = next.lib.get(next.recovered[0]);
  assert.notEqual(copy.id, note.id);
  assert.equal(copy.text, 'base, typed in the tab that closed');
  assert.equal(copy.conflict, true);
  assert.deepEqual(texts(await stored(store)).sort(), ['base, changed in the other tab', 'base, typed in the tab that closed']);
  assert.deepEqual(log.entries(), []);
});

test('what a closed page left is forgotten when it was written after all', async () => {
  const store = new MemoryStore();
  const w = world();
  const kept = shelf();
  // A page whose write lands, but which is gone before it can clear its journal.
  const closing = () => library({ store, world: w, journal: journal(kept, { forgetful: false }) });

  const first = (await closing()).lib;
  const note = first.create({ text: 'v1' });
  await first.flush();
  first.edit(note.id, 'v2');
  first.park();
  await settle();
  assert.equal((await stored(store))[0].text, 'v2');
  assert.equal(kept.entries().length, 1);
  const next = await library({ store, world: w, journal: journal(kept) });
  assert.deepEqual(next.recovered, [], 'the store has that text');
  assert.deepEqual(kept.entries(), []);

  // The same, but a tab that was open reads the note and types on: what it replaces is settled.
  const second = (await closing()).lib;
  const open = (await library({ store, world: w, journal: journal(kept) })).lib;
  second.edit(note.id, 'v3');
  second.park();
  await settle();
  assert.equal(kept.entries().length, 1);
  await open.refresh();
  open.edit(note.id, 'v3, and on');
  await open.flush();
  assert.deepEqual(kept.entries(), [], 'v3 was stored, and what is stored now comes after it');
  const after = await library({ store, world: w, journal: journal(kept) });
  assert.deepEqual(after.recovered, []);
  assert.deepEqual(texts(after.lib.list()), ['v3, and on']);

  // And a tab that was typing at the same time kept the closed page's text as a copy: not twice.
  const third = (await closing()).lib;
  const busy = (await library({ store, world: w, journal: journal(kept) })).lib;
  busy.edit(note.id, 'typed in the tab that stays');
  third.edit(note.id, 'typed in the tab that closes');
  third.park();
  await settle();
  await busy.flush();
  assert.deepEqual(texts(busy.list()).sort(), ['typed in the tab that closes', 'typed in the tab that stays']);
  const last = await library({ store, world: w, journal: journal(kept) });
  assert.deepEqual(last.recovered, []);
  assert.equal(last.lib.size, 2);
});

test('a note deleted elsewhere comes back with what a closed page had typed in it', async () => {
  const store = new MemoryStore();
  const w = world();
  const log = journal();
  const first = (await library({ store, world: w, journal: log })).lib;
  const note = first.create({ text: 'base' });
  await first.flush();
  const other = (await library({ store, world: w })).lib;
  first.edit(note.id, 'base, and more');
  store.write = () => new Promise(() => {});
  first.park();
  await settle();
  delete store.write;
  other.remove(note.id);
  await other.flush();
  assert.deepEqual(await stored(store), []);
  const next = await library({ store, world: w, journal: journal(log.storage) });
  assert.deepEqual(next.recovered, [note.id]);
  assert.equal(next.lib.get(note.id).text, 'base, and more');
  assert.equal('conflict' in next.lib.get(note.id), false);
});

test('a page that closes in the middle of a write leaves what it typed after that', async () => {
  const store = new MemoryStore();
  const w = world();
  const log = journal();
  const { lib } = await library({ store, world: w, journal: log });
  const note = lib.create({ text: 'a' });
  await lib.flush();
  const watched = watch(store);

  lib.edit(note.id, 'ab');
  watched.hold();
  lib.flush();
  await settle();                                           // 'ab' is on its way
  lib.edit(note.id, 'abc');
  lib.park();
  assert.deepEqual(texts(log.entries()), ['abc']);
  assert.equal(log.entries()[0].bases.length, 2, 'the note may be as this tab read it, or as it is writing it');
  watched.die();                                            // 'abc' is never written...
  watched.release();                                        // ...but 'ab' lands
  await settle();
  assert.deepEqual(texts(await stored(store)), ['ab']);

  delete store.write;
  const next = await library({ store, world: w, journal: journal(log.storage) });
  assert.deepEqual(next.recovered, [note.id], 'it is the note, not a copy: nobody else wrote in between');
  assert.equal(next.lib.size, 1);
  assert.deepEqual(texts(await stored(store)), ['abc']);
});

test('a page that closes while a write is on its way leaves that text too', async () => {
  const store = new MemoryStore();
  const w = world();
  const log = journal();
  const { lib } = await library({ store, world: w, journal: log });
  const note = lib.create({ text: 'saved' });
  await lib.flush();
  const watched = watch(store);
  lib.edit(note.id, 'saved, and a sentence typed before the tab was closed');
  watched.hold();
  lib.flush();
  await settle();                                           // the save is on its way: nothing is waiting
  assert.equal(lib.pending, false);
  lib.park();                                               // the page closes, and the write never lands
  assert.deepEqual(texts(log.entries()), ['saved, and a sentence typed before the tab was closed']);
  assert.deepEqual(texts(await stored(store)), ['saved']);

  delete store.write;
  const next = await library({ store, world: w, journal: journal(log.storage) });
  assert.deepEqual(next.recovered, [note.id]);
  assert.equal(next.lib.get(note.id).text, 'saved, and a sentence typed before the tab was closed');
  assert.equal('conflict' in next.lib.get(note.id), false);
  assert.deepEqual(log.entries(), []);

  // If that write did land, the entry says what is stored, and is forgotten.
  const closing = (await library({ store, world: w, journal: journal(log.storage, { forgetful: false }) })).lib;
  const again = watch(store);
  closing.edit(note.id, 'and this landed');
  again.hold();
  closing.flush();
  await settle();
  closing.park();
  assert.equal(log.entries().length, 1);
  again.release();
  await settle();
  delete store.write;
  const last = await library({ store, world: w, journal: journal(log.storage) });
  assert.deepEqual(last.recovered, []);
  assert.deepEqual(texts(last.lib.list()), ['and this landed']);
  assert.deepEqual(log.entries(), []);
});

test('two pages that close with text for one note both leave it', async () => {
  const store = new MemoryStore();
  const w = world();
  const kept = shelf();
  const one = (await library({ store, world: w, journal: journal(kept) })).lib;
  const note = one.create({ text: 'base' });
  await one.flush();
  const two = (await library({ store, world: w, journal: journal(kept) })).lib;
  one.edit(note.id, 'base + typed in window one');
  two.edit(note.id, 'base + typed in window two');
  store.write = () => new Promise(() => {});                // neither write lands
  one.park();
  two.park();
  await settle();
  delete store.write;
  assert.equal(kept.entries().length, 2);

  const next = await library({ store, world: w, journal: journal(kept) });
  assert.equal(next.recovered.length, 2);
  assert.equal(next.lib.get(note.id).text, 'base + typed in window two', 'what was typed last is the note');
  const copy = next.lib.get(next.recovered.find((id) => id !== note.id));
  assert.equal(copy.text, 'base + typed in window one');
  assert.equal(copy.conflict, true);
  assert.deepEqual(texts(await stored(store)).sort(), ['base + typed in window one', 'base + typed in window two']);
  assert.deepEqual(kept.entries(), []);
});

test('what a closed page left does not bring back a note that was deleted by someone who had seen it', async () => {
  const store = new MemoryStore();
  const w = world();
  const kept = shelf();
  // A page whose write lands, but which is gone before it can clear its journal.
  const closing = () => library({ store, world: w, journal: journal(kept, { forgetful: false }) });

  const first = (await closing()).lib;
  const note = first.create({ text: 'v1' });
  const other = first.create({ text: 'another' });
  await first.flush();
  const open = (await library({ store, world: w, journal: journal(kept) })).lib;
  first.edit(note.id, 'v2, typed just before the first tab was closed');
  first.park();
  await settle();
  assert.equal(kept.entries().length, 1);
  await open.refresh();                                     // the tab that stays shows v2...
  open.trash(note.id);
  await open.flush();
  assert.equal(kept.entries().length, 1, 'in the trash it is still there to be wanted');
  open.remove(note.id);                                     // ...and deletes it for good
  await open.flush();
  assert.deepEqual(kept.entries(), [], 'which settles what the journal said of it');
  const next = await library({ store, world: w, journal: journal(kept) });
  assert.deepEqual(next.recovered, []);
  assert.deepEqual(texts(next.lib.list()), ['another']);

  // The same for the copy that a tab kept of the closed page's text.
  const second = (await closing()).lib;
  const busy = (await library({ store, world: w, journal: journal(kept) })).lib;
  busy.edit(other.id, 'typed in the tab that stays');
  second.edit(other.id, 'typed in the tab that closes');
  second.park();
  await settle();
  await busy.flush();
  const copy = busy.list().find((entry) => entry.conflict);
  assert.equal(copy.text, 'typed in the tab that closes');
  busy.remove(copy.id);
  await busy.flush();
  assert.deepEqual(kept.entries(), []);
  const last = await library({ store, world: w, journal: journal(kept) });
  assert.deepEqual(last.recovered, []);
  assert.deepEqual(texts(last.lib.list()), ['typed in the tab that stays']);
});

test('a pin that was on its way says nothing about the text under it', async () => {
  const store = new MemoryStore();
  const w = world();
  const kept = shelf();
  const one = (await library({ store, world: w, journal: journal(kept, { forgetful: false }), saveDelay: 60_000 })).lib;
  const note = one.create({ text: 'base' });
  await one.flush();
  const two = (await library({ store, world: w, saveDelay: 60_000 })).lib;
  two.edit(note.id, 'base, and what the other tab wrote');
  await two.flush();                                        // the first tab has not heard of it

  const watched = watch(store);
  one.pin(note.id);
  watched.hold();
  one.flush();
  await settle();                                           // the pin is on its way
  one.edit(note.id, 'base, and what this tab typed');
  one.park();                                               // the page closes: what it typed is never written...
  watched.die();
  watched.release();                                        // ...but its pin lands, on text it never showed
  await settle();
  delete store.write;
  assert.deepEqual((await stored(store)).map((record) => [record.text, record.pinned]), [['base, and what the other tab wrote', true]]);

  const next = await library({ store, world: w, journal: journal(kept) });
  assert.equal(next.lib.get(note.id).text, 'base, and what the other tab wrote', 'the other tab\u2019s text is not written over');
  assert.equal(next.recovered.length, 1);
  const copy = next.lib.get(next.recovered[0]);
  assert.deepEqual([copy.text, copy.conflict], ['base, and what this tab typed', true]);

  // Where the pin landed on the text the page knew, what it typed is the note.
  const alone = new MemoryStore();
  const shelfOfOne = shelf();
  const only = (await library({ store: alone, world: w, journal: journal(shelfOfOne, { forgetful: false }), saveDelay: 60_000 })).lib;
  const single = only.create({ text: 'base' });
  await only.flush();
  const held = watch(alone);
  only.pin(single.id);
  held.hold();
  only.flush();
  await settle();
  only.edit(single.id, 'base, typed on');
  only.park();
  held.die();
  held.release();
  await settle();
  delete alone.write;
  const after = await library({ store: alone, world: w, journal: journal(shelfOfOne) });
  assert.deepEqual(after.recovered, [single.id]);
  assert.deepEqual(texts(after.lib.list()), ['base, typed on']);
  assert.equal(after.lib.get(single.id).pinned, true);
});

test('what a closed page left is not written again over the tab that wrote over it', async () => {
  const store = new MemoryStore();
  const w = world();
  const kept = shelf();
  const one = (await library({ store, world: w, journal: journal(kept), saveDelay: 60_000 })).lib;
  const note = one.create({ text: 'base' });
  await one.flush();
  const closing = (await library({ store, world: w, journal: journal(kept, { forgetful: false }) })).lib;
  one.edit(note.id, 'base, and');                           // typed here...
  one.edit(note.id, 'base');                                // ...and taken back: the whole note waits to be written
  closing.edit(note.id, 'base, typed in the tab that closes');
  closing.park();
  await settle();                                           // its write lands; its journal entry stays
  await one.flush();                                        // 'base' goes over it, and its text is kept as a copy
  assert.deepEqual(texts(one.list()).sort(), ['base', 'base, typed in the tab that closes']);

  // The note says what the closed page started from, but that page's text was written and is the copy.
  const next = await library({ store, world: w, journal: journal(kept) });
  assert.deepEqual(next.recovered, []);
  assert.deepEqual(texts(next.lib.list()).sort(), ['base', 'base, typed in the tab that closes']);
  assert.equal(next.lib.get(note.id).text, 'base');
  assert.deepEqual(kept.entries(), []);
});

test('a journal that makes no sense is ignored, and one that fails does not stop a write', async () => {
  const store = new MemoryStore();
  const w = world();
  const log = journal();
  const first = (await library({ store, world: w, journal: log })).lib;
  const note = first.create({ text: 'v1' });
  await first.flush();
  log.storage.setItem('lemma.unsaved.gone', JSON.stringify([{ id: 'x' }, null, 7, { id: 'y', text: 'no date' }, { id: 'not an id!', text: 'text', updated: 5 }, { id: note.id, text: 5, updated: 5 }]));
  log.storage.setItem('lemma.unsaved.broken', '{not json');
  const next = await library({ store, world: w, journal: journal(log.storage) });
  assert.deepEqual(next.recovered, []);
  assert.equal(next.lib.get(note.id).text, 'v1');
  assert.equal(next.lib.size, 1);
  assert.deepEqual(log.entries(), []);

  // An entry that does not say what it was based on: its text is kept, as a note of its own.
  log.storage.setItem('lemma.unsaved.gone', JSON.stringify([{ id: note.id, text: 'who knows', updated: 5, created: 5 }]));
  const careful = await library({ store, world: w, journal: journal(log.storage) });
  assert.equal(careful.recovered.length, 1);
  assert.equal(careful.lib.get(note.id).text, 'v1');
  assert.equal(careful.lib.get(careful.recovered[0]).text, 'who knows');

  const broken = { read() { throw new Error('storage is off'); }, write() { throw new Error('full'); }, clear() { throw new Error('off'); }, settle() { throw new Error('off'); } };
  const last = await library({ store, world: w, journal: broken });
  last.lib.edit(note.id, 'v2');
  last.lib.park();                                          // a journal that fails must not stop the write
  await settle();
  assert.equal((await stored(store)).find((record) => record.id === note.id).text, 'v2');
  assert.equal(last.lib.pending, false);
});

test('parking writes what is pending, and what is typed afterwards is written after it', async () => {
  const { lib, store } = await library({ journal: journal() });
  const note = lib.create({ text: 'a' });
  lib.park();
  lib.park();                                               // nothing more is pending: nothing more happens
  await settle();
  assert.deepEqual(texts(await stored(store)), ['a']);
  lib.edit(note.id, 'ab');
  const slow = lib.flush();
  lib.edit(note.id, 'abc');
  lib.park();
  await slow;
  await settle();
  assert.deepEqual(texts(await stored(store)), ['abc']);
  assert.equal(lib.pending, false);
  lib.edit(note.id, 'abcd');
  assert.equal(await lib.flush(), true);
  assert.equal(lib.list().length, 1, 'the tab knows what it wrote: its next write is no conflict');
});

/* ── changes that are not text ────────────────────────────────────────── */

test('pinning, naming and the trash never write a note\u2019s text', async () => {
  const store = new MemoryStore();
  const w = world();
  const one = (await library({ store, world: w })).lib;      // neither tab hears the other
  const note = one.create({ text: 'base' });
  await one.flush();
  const two = (await library({ store, world: w })).lib;
  let conflicts = 0;
  one.on('conflict', () => { conflicts += 1; });
  two.on('conflict', () => { conflicts += 1; });
  const only = async () => {
    const records = await stored(store);
    assert.equal(records.length, 1);
    return records[0];
  };

  two.edit(note.id, 'base, and a great deal more');
  await two.flush();
  const watched = watch(store);
  const changes = [];
  one.on('change', (ids, origin) => changes.push(origin));
  one.pin(note.id);                                          // in a tab that still shows 'base'
  await one.flush();
  assert.deepEqual(watched.calls, [{ put: [], patch: [['pinned']], remove: [] }]);
  assert.equal((await only()).text, 'base, and a great deal more', 'the text the other tab wrote is still there');
  assert.equal((await only()).pinned, true);
  assert.equal(one.get(note.id).text, 'base, and a great deal more', 'and this tab has caught up with it');
  assert.deepEqual(changes, ['local', 'remote']);

  two.edit(note.id, 'typed on');
  await two.flush();
  one.setTitle(note.id, 'A name');
  await one.flush();
  assert.deepEqual({ text: (await only()).text, title: (await only()).title }, { text: 'typed on', title: 'A name' });

  two.edit(note.id, 'typed on and on');
  await two.flush();
  one.trash(note.id);
  await one.flush();
  assert.equal((await only()).text, 'typed on and on');
  assert.equal(typeof (await only()).trashed, 'number');
  assert.equal((await only()).pinned, false);
  one.restore(note.id);
  await one.flush();
  assert.equal((await only()).trashed, null);
  assert.equal((await only()).text, 'typed on and on');
  assert.equal(conflicts, 0);
  assert.equal(one.get(note.id).text, 'typed on and on');
});

test('a change of fields and typing in one note are written as the whole note', async () => {
  const { lib, store } = await library();
  const note = lib.create({ text: 'a' });
  await lib.flush();
  const watched = watch(store);

  lib.pin(note.id);
  lib.edit(note.id, 'ab');
  lib.setTitle(note.id, 'Named');
  await lib.flush();
  assert.deepEqual(watched.calls, [{ put: [note.id], patch: [], remove: [] }]);
  const [record] = await stored(store);
  assert.deepEqual([record.text, record.pinned, record.title], ['ab', true, 'Named']);

  lib.pin(note.id, false);
  lib.setTitle(note.id, 'Named again');
  await lib.flush();
  assert.deepEqual(watched.calls[1], { put: [], patch: [['pinned', 'title', 'untitled']], remove: [] });

  const fresh = lib.create({ text: 'new' });
  lib.pin(fresh.id);                                         // a note that is not stored yet has nothing to patch
  await lib.flush();
  assert.deepEqual(watched.calls[2], { put: [fresh.id], patch: [], remove: [] });
  assert.equal((await stored(store)).find((entry) => entry.id === fresh.id).pinned, true);
});

test('naming an imported note takes its mark away, in the store too', async () => {
  const { lib, store } = await library();
  const { added } = lib.add([{ text: '\\section{Sets}', file: 'sets.tex' }]);
  await lib.flush();
  assert.equal((await stored(store))[0].untitled, true);
  lib.setTitle(added[0].id, 'Sets');
  await lib.flush();
  const [record] = await stored(store);
  assert.equal('untitled' in record, false);
  assert.equal(record.title, 'Sets');
  assert.equal(record.text, '\\section{Sets}');
  assert.deepEqual(lib.unnamed(), []);
});

test('what was changed here and is not written yet survives news from another tab', async () => {
  const tabs = hub();
  const store = new MemoryStore();
  const w = world();
  const one = (await library({ store, world: w, channel: tabs.channel() })).lib;
  const note = one.create({ text: 'base' });
  await one.flush();
  const two = (await library({ store, world: w, channel: tabs.channel(), saveDelay: 60_000 })).lib;

  two.pin(note.id);                                          // not written yet
  one.edit(note.id, 'new text');
  one.setTitle(note.id, 'Their name');
  await one.flush();
  await tabs.deliver();
  assert.deepEqual(
    [two.get(note.id).text, two.get(note.id).title, two.get(note.id).pinned],
    ['new text', 'Their name', true],
    'their text and name, this tab\u2019s pin',
  );
  assert.equal(two.pending, true);
  await two.flush();
  await tabs.deliver();
  const [record] = await stored(store);
  assert.deepEqual([record.text, record.title, record.pinned], ['new text', 'Their name', true]);
  assert.equal(one.get(note.id).pinned, true);
  assert.equal(one.list().length, 1);
});

test('a note deleted in one tab cannot be pinned back in another', async () => {
  const store = new MemoryStore();
  const w = world();
  const one = (await library({ store, world: w })).lib;
  const note = one.create({ text: 'base' });
  await one.flush();
  const two = (await library({ store, world: w })).lib;
  one.remove(note.id);
  await one.flush();

  const changes = [];
  two.on('change', (ids, origin) => changes.push([ids, origin]));
  two.pin(note.id);
  assert.equal(await two.flush(), true);
  assert.equal(two.get(note.id), null);
  assert.deepEqual(changes, [[[note.id], 'local'], [[note.id], 'remote']]);
  assert.deepEqual(await stored(store), []);
  assert.equal(two.pending, false);
});

/* ── deleting ─────────────────────────────────────────────────────────── */

test('a note is deleted as the tab that deletes it knows it: text written elsewhere stays', async () => {
  const tabs = hub();
  const store = new MemoryStore();
  const w = world();
  const one = (await library({ store, world: w, channel: tabs.channel(), saveDelay: 60_000 })).lib;
  const empty = one.create({ text: '' });
  one.create({ text: 'another note' });
  await one.flush();
  const two = (await library({ store, world: w, channel: tabs.channel(), saveDelay: 60_000 })).lib;
  const spared = [];
  one.on('spared', (note, was) => spared.push([note.text, was.text]));
  const heard = [];
  one.on('change', (ids, origin) => heard.push([ids, origin]));

  two.edit(empty.id, 'A paragraph typed in the other tab.');
  one.remove(empty.id);                                   // this tab still shows it empty
  assert.equal(one.get(empty.id), null);
  await two.flush();                                      // the other tab's text is stored first...
  await tabs.deliver();
  assert.equal(one.get(empty.id), null, 'deleted here: news of it changes nothing yet');
  assert.equal(await one.flush(), true);                  // ...and the delete finds a note it does not know
  await tabs.deliver();
  assert.deepEqual(texts(await stored(store)), ['A paragraph typed in the other tab.', 'another note']);
  assert.equal(one.get(empty.id).text, 'A paragraph typed in the other tab.', 'it is back here, as the other tab wrote it');
  assert.equal(two.get(empty.id).text, 'A paragraph typed in the other tab.');
  assert.deepEqual(spared, [['A paragraph typed in the other tab.', '']]);
  assert.deepEqual(heard, [[[empty.id], 'local'], [[empty.id], 'remote']]);
  assert.equal(one.pending || two.pending, false);

  // A pin or a name from the other tab is no text: the note that is deleted is the note that was shown.
  two.pin(empty.id);
  two.setTitle(empty.id, 'A title');
  one.remove(empty.id);
  await two.flush();
  await one.flush();
  await tabs.deliver();
  assert.deepEqual(texts(await stored(store)), ['another note']);
  assert.equal(two.get(empty.id), null);
  assert.equal(spared.length, 1);
});

test('emptying the trash leaves what another tab took out of it and wrote in', async () => {
  const tabs = hub();
  const store = new MemoryStore();
  const w = world();
  const one = (await library({ store, world: w, channel: tabs.channel(), saveDelay: 60_000 })).lib;
  const wanted = one.create({ text: 'thrown away' });
  const unwanted = one.create({ text: 'thrown away too' });
  one.trash(wanted.id);
  one.trash(unwanted.id);
  await one.flush();
  const two = (await library({ store, world: w, channel: tabs.channel(), saveDelay: 60_000 })).lib;
  const spared = [];
  one.on('spared', (note, was) => spared.push([note.id, Boolean(note.trashed), Boolean(was.trashed)]));

  two.restore(wanted.id);
  two.edit(wanted.id, 'thrown away, taken back and written on');
  one.emptyTrash();
  await two.flush();
  await one.flush();
  await tabs.deliver();
  assert.deepEqual(texts(await stored(store)), ['thrown away, taken back and written on']);
  assert.deepEqual(texts(one.list()), ['thrown away, taken back and written on']);
  assert.deepEqual(one.trashed(), []);
  assert.deepEqual(spared, [[wanted.id, false, true]], 'the tab can say which note it did not delete, and that it was in the trash here');
});

test('a note deleted while its first write is on its way is deleted when that has landed', async () => {
  const { lib, store } = await library({ saveDelay: 60_000 });
  lib.create({ text: 'kept' });
  await lib.flush();
  const watched = watch(store);
  const fresh = lib.create({ text: '' });
  watched.hold();
  const first = lib.flush();
  await settle();                                         // its first write is on its way
  lib.remove(fresh.id);
  assert.equal(lib.pending, true, 'there will be something to delete');
  watched.release();
  await first;
  assert.deepEqual(texts(await stored(store)), ['kept']);
  assert.deepEqual(watched.calls.map((call) => [call.put, call.remove]), [[[fresh.id], []], [[], [fresh.id]]]);
  assert.equal(lib.pending, false);

  // If that write fails there is nothing to delete, and nothing is asked of the store.
  const never = lib.create({ text: 'never stored' });
  let fail = null;
  store.write = () => new Promise((_resolve, reject) => { fail = reject; });
  const attempt = lib.flush();
  await settle();
  lib.remove(never.id);
  fail(new Error('no room'));
  assert.equal(await attempt, false);
  store.write = () => assert.fail('there is nothing to write');
  assert.equal(await lib.flush(), true);
  assert.equal(lib.pending, false);
  delete store.write;
  assert.deepEqual(texts(await stored(store)), ['kept']);
});

test('a note deleted while a change of its fields is on its way does not come back', async () => {
  const { lib, store } = await library({ saveDelay: 60_000 });
  const note = lib.create({ text: 'thrown away, then deleted for good' });
  await lib.flush();
  const watched = watch(store);
  lib.trash(note.id);
  watched.hold();
  const trashing = lib.flush();
  await settle();                                         // the note is on its way to the trash
  lib.remove(note.id);
  watched.release();
  await trashing;
  assert.equal(lib.get(note.id), null);
  assert.equal(lib.size, 0, 'no ghost of it in memory');
  assert.deepEqual(await stored(store), []);
  await lib.refresh();
  assert.equal(lib.size, 0);
  assert.equal(lib.pending, false);
});

test('a pin of this tab that lands on another tab\u2019s text does not make that text this tab\u2019s to delete', async () => {
  const tabs = hub();
  const store = new MemoryStore();
  const w = world();
  const one = (await library({ store, world: w, channel: tabs.channel(), saveDelay: 60_000 })).lib;
  const note = one.create({ text: 'base' });
  await one.flush();
  const two = (await library({ store, world: w, channel: tabs.channel(), saveDelay: 60_000 })).lib;
  two.edit(note.id, 'base, and what the other tab wrote');
  await two.flush();                                      // the first tab has not heard of it

  const watched = watch(store);
  one.pin(note.id);
  watched.hold();
  const pinning = one.flush();
  await settle();                                         // the pin is on its way, to whatever is stored
  one.remove(note.id);                                    // decided on 'base'
  watched.release();
  await pinning;
  await tabs.deliver();
  assert.deepEqual(texts(await stored(store)), ['base, and what the other tab wrote']);
  assert.equal(one.get(note.id).text, 'base, and what the other tab wrote');
  assert.equal(one.pending, false);
});

test('a field changed while the note\u2019s first write is on its way is written as that field', async () => {
  const { lib, store } = await library({ saveDelay: 60_000 });
  const watched = watch(store);
  const note = lib.create({ text: 'new' });
  watched.hold();
  const first = lib.flush();
  await settle();
  lib.pin(note.id);
  watched.release();
  await first;
  assert.deepEqual(watched.calls, [{ put: [note.id], patch: [], remove: [] }, { put: [], patch: [['pinned']], remove: [] }]);
  assert.equal((await stored(store))[0].pinned, true);

  // If the first write fails, the note is still to be written whole, pin and all.
  const second = lib.create({ text: 'second' });
  let fail = null;
  store.write = () => new Promise((_resolve, reject) => { fail = reject; });
  const attempt = lib.flush();
  await settle();
  lib.pin(second.id);
  fail(new Error('no room'));
  assert.equal(await attempt, false);
  delete store.write;
  assert.equal(await lib.flush(), true);
  const record = (await stored(store)).find((entry) => entry.id === second.id);
  assert.deepEqual([record.text, record.pinned], ['second', true]);
});

test('a change of fields that could not be written is written with the next', async () => {
  const { lib, store } = await library();
  const note = lib.create({ text: 'a' });
  await lib.flush();
  const write = store.write;
  store.write = async () => { throw new Error('the disk is full'); };
  lib.pin(note.id);
  assert.equal(await lib.flush(), false);
  assert.equal(lib.pending, true);
  store.write = write;
  lib.setTitle(note.id, 'Named');
  assert.equal(await lib.flush(), true);
  const [record] = await stored(store);
  assert.deepEqual([record.pinned, record.title, record.text], [true, 'Named', 'a']);
});

test('the store writes all of a batch or none of it, and keeps what it is told to keep', async () => {
  const store = new MemoryStore({ records: [{ id: 'a', text: 'theirs', rev: 'r9', pinned: true, untitled: true }] });
  const asked = [];
  const result = await store.write({
    put: [{ id: 'a', text: 'mine', rev: 'r10' }, { id: 'b', text: 'new', rev: 'r11' }],
    expected: new Map([['a', 'r1'], ['b', null]]),
    replaced: (record, was) => {
      asked.push([record.id, was.text]);
      return [{ ...was, id: 'copy' }];
    },
  });
  assert.deepEqual(asked, [['a', 'theirs']], 'asked only about the record that was not expected');
  assert.deepEqual(result, { patched: [], missing: [], deleted: [], spared: [] });
  assert.deepEqual(texts(await stored(store)), ['mine', 'new', 'theirs']);

  const patched = await store.write({ patch: [{ id: 'copy', rev: 'r12', fields: { pinned: false, untitled: undefined } }, { id: 'nowhere', rev: 'r13', fields: { pinned: true } }] });
  assert.deepEqual(patched, { patched: [{ id: 'copy', text: 'theirs', rev: 'r12', pinned: false }], missing: ['nowhere'], deleted: [], spared: [] });

  await assert.rejects(store.write({
    put: [{ id: 'c', text: 'never', rev: 'r14' }, { id: 'a', text: 'mine again', rev: 'r15' }],
    remove: ['b'],
    replaced: () => { throw new Error('no'); },
  }), /no/);
  assert.deepEqual(texts(await stored(store)), ['mine', 'new', 'theirs'], 'nothing of a write that failed is there');

  // A record is deleted if it is the one that was expected, or if the caller says so when asked.
  const doubts = [];
  const removal = await store.write({
    remove: ['a', 'b', 'copy', 'nowhere'],
    expected: new Map([['a', 'r10'], ['b', 'r1'], ['copy', 'r1']]),
    removable: (record) => {
      doubts.push(record.id);
      return record.id === 'b';
    },
  });
  assert.deepEqual(doubts, ['b', 'copy'], 'asked only about the records that were not expected');
  assert.deepEqual(removal.deleted.map((record) => [record.id, record.text]), [['a', 'mine'], ['b', 'new']]);
  assert.deepEqual(removal.spared.map((record) => record.id), ['copy']);
  assert.deepEqual(texts(await stored(store)), ['theirs']);
  // Where nobody is there to ask, a delete is a delete.
  await store.write({ remove: ['copy'] });
  assert.deepEqual(await stored(store), []);
});

test('the journal in localStorage has an entry per tab, and all of them are read', () => {
  const data = new Map();
  const storage = {
    get length() { return data.size; },
    key: (index) => [...data.keys()][index] ?? null,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => { data.set(key, value); },
    removeItem: (key) => { data.delete(key); },
  };
  data.set('lemma.settings', '{}');
  data.set('lemma.unsaved.broken', '{not json');
  data.set('lemma.unsaved.other', JSON.stringify([{ id: 'a', text: 'from a tab that closed', updated: 5 }]));
  const first = storageJournal(storage);
  first.write([{ id: 'b', text: 'mine', updated: 6 }]);
  const second = storageJournal(storage);
  assert.deepEqual(second.read().map((note) => note.id).sort(), ['a', 'b']);
  second.clear();
  assert.deepEqual([...data.keys()], ['lemma.settings'], 'what was read is forgotten once it is stored; nothing else is touched');
  assert.equal(storageJournal(null), null);

  // A tab that parks between the reading and the clearing keeps its entry.
  first.write([{ id: 'b', text: 'mine', updated: 6 }]);
  const third = storageJournal(storage);
  assert.equal(third.read().length, 1);
  first.write([{ id: 'b', text: 'mine, and typed on', updated: 7 }]);
  third.clear();
  assert.deepEqual(third.read().map((note) => note.text), ['mine, and typed on']);

  // Entries are settled one at a time, whichever tab wrote them.
  second.write([{ id: 'c', text: 'one', updated: 8 }, { id: 'd', text: 'two', updated: 8 }]);
  third.settle((entry) => entry.id === 'c' || entry.id === 'b');
  assert.deepEqual(third.read().map((note) => note.id), ['d']);
  third.settle((entry) => entry.id === 'd');
  assert.deepEqual([...data.keys()], ['lemma.settings']);

  // What was read is forgotten also where a part of it was settled in the meantime.
  second.write([{ id: 'e', text: 'one', updated: 9 }, { id: 'f', text: 'two', updated: 9 }]);
  const fourth = storageJournal(storage);
  assert.equal(fourth.read().length, 2);
  third.settle((entry) => entry.id === 'e');
  fourth.clear();
  assert.deepEqual([...data.keys()], ['lemma.settings']);
});

test('without storage the notes live in memory, and the library says so', async () => {
  const none = await openNoteStore({ indexedDB: null });
  assert.equal(none.persistent, false);
  assert.match(none.reason, /no storage/);
  const refused = await openNoteStore({ indexedDB: { open() { throw new DOMException('denied', 'SecurityError'); } } });
  assert.equal(refused.persistent, false);
  assert.match(refused.reason, /denied/);
  const { lib } = await library({ store: none });
  assert.equal(lib.persistent, false);
  assert.match(lib.reason, /no storage/);
  lib.create({ text: 'works all the same' });
  assert.equal(await lib.flush(), true);
});

test('records that are not notes are left alone', async () => {
  const store = new MemoryStore({ records: [{ id: 'ok', text: 'fine', updated: 1, created: 1 }, { id: 7, text: 'bad id' }, { id: 'no-text' }] });
  const { lib } = await library({ store });
  assert.deepEqual(lib.list().map((note) => note.id), ['ok']);
  assert.equal((await store.all()).length, 3, 'and not deleted either');
});

test('search reads Hebrew with or without its points', async () => {
  const { lib } = await library();
  lib.create({ title: 'רציפות במידה שווה', text: 'כל פונקציה רציפה בקטע סגור.\nEvery such function is bounded.' });
  lib.create({ title: 'Psalms', text: 'In the beginning: \u05d1\u05b0\u05bc\u05e8\u05b5\u05d0\u05e9\u05b4\u05c1\u05d9\u05ea \u05d1\u05b8\u05bc\u05e8\u05b8\u05d0' });
  lib.create({ title: 'Other', text: 'nothing' });

  assert.deepEqual(lib.search('רציפות').map(({ note }) => note.title), ['רציפות במידה שווה']);
  assert.deepEqual(lib.search('פונקציה סגור').map(({ note }) => note.title), ['רציפות במידה שווה']);
  assert.deepEqual(lib.search('סגור')[0].snippet, { before: 'כל פונקציה רציפה בקטע ', match: 'סגור', after: '.' });
  // Written with points, asked for without, and the other way round.
  assert.deepEqual(lib.search('בראשית').map(({ note }) => note.title), ['Psalms']);
  assert.deepEqual(lib.search('\u05d1\u05b8\u05bc\u05e8\u05b8\u05d0').map(({ note }) => note.title), ['Psalms']);
  assert.deepEqual(lib.search('ר\u05b0ציפות').map(({ note }) => note.title), ['רציפות במידה שווה']);
  // The points are in the text and not in what was searched: no line is shown rather than a wrong one.
  assert.equal(lib.search('בראשית')[0].snippet, null);
});
