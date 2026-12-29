/* The table of keys: who has which, and what giving, taking and putting back do to it. */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  COMMANDS, COMMAND_GROUPS, bindingProblem, bindingsProblem, commandById, commandFound, usableBindings,
} from '../../src/app/command-list.js';
import { createCommands, keyProblem, normalizeKey, parseKey } from '../../src/app/commands.js';
import { dropKey, giveKey, holderOf, keysView, putBack, resetKeys, sameTable } from '../../src/app/key-table.js';
import { SCHEMA } from '../../src/core/settings-schema.js';
import { Settings } from '../../src/core/settings.js';
import { EDITOR_COMMANDS, fieldKeys, unbound } from '../../src/editor/commands.js';
import {
  completionKeymap, defaultKeymap, foldKeymap, historyKeymap, indentLess, indentMore, lintKeymap, searchKeymap,
} from '../../vendor/codemirror/codemirror.js';

const PC = { mac: false };
const MAC = { mac: true };
const row = (view, id) => view.find((entry) => entry.id === id);
const labels = (view, id) => row(view, id).keys.map((key) => key.label);

/* Who has each key of a table, by the registry that runs them. */
function owners(table, mac = false) {
  const commands = createCommands({ mac });
  for (const command of COMMANDS) commands.register({ ...command, run() {} });
  commands.bind(table);
  return commands;
}

/* No key is named by two commands. */
function assertNoKeyTwice(table, mac = false) {
  const commands = owners(table, mac);
  const seen = new Map();
  for (const command of COMMANDS) {
    for (const key of commands.keys(command.id)) {
      const normal = normalizeKey(key, mac);
      assert.ok(!seen.has(normal) || seen.get(normal) === command.id, `${key} is named by ${seen.get(normal)} and ${command.id}`);
      seen.set(normal, command.id);
    }
  }
}

test('the list of commands is whole: ids, titles and groups, and keys that are keys', () => {
  const ids = new Set();
  const titles = new Set();
  for (const command of COMMANDS) {
    assert.match(command.id, /^[a-z]+\.[A-Za-z]+$/, command.id);
    assert.ok(!ids.has(command.id), `${command.id} is there twice`);
    ids.add(command.id);
    assert.ok(command.title && !titles.has(command.title), `${command.id}: a title of its own`);
    titles.add(command.title);
    assert.ok(COMMAND_GROUPS.includes(command.group));
    assert.ok([undefined, 'editor'].includes(command.scope), command.id);
    for (const key of [...command.keys, ...(command.mac ?? [])]) {
      assert.equal(keyProblem(key), '', `${command.id}: ${key}`);
      const parsed = parseKey(key);
      // Written the one way they are kept: Mod where it is the main modifier on both kinds of machine.
      assert.ok(!(parsed.ctrl && parsed.mod), `${command.id}: ${key}`);
    }
    assert.equal(commandById(command.id), command);
  }
  assert.equal(commandById('nothing'), undefined);
  assert.ok(Object.isFrozen(COMMANDS) && Object.isFrozen(COMMANDS[0]));
});

test('a command is found by words of its name or of its group', () => {
  const print = commandById('note.print');
  assert.equal(commandFound(print, ['print']), true);
  assert.equal(commandFound(print, ['pdf', 'save']), true, 'in any order');
  assert.equal(commandFound(print, ['this', 'note']), true, 'by its group');
  assert.equal(commandFound(print, ['print', 'trash']), false);
  assert.equal(commandFound(print, []), false, 'nothing looked for finds nothing');
});

test('who has a key is asked of the table as it is', () => {
  assert.equal(holderOf({}, 'Ctrl-/', { mac: false }), 'editor.comment');
  assert.equal(holderOf({}, 'Mod-/', { mac: false }), 'editor.comment', 'however the key is written');
  assert.equal(holderOf({}, 'Meta-/', { mac: true }), 'editor.comment');
  assert.equal(holderOf({}, 'Ctrl-#', { mac: false }), null);
  const { table } = giveKey({}, 'note.duplicate', 'Mod-/', { mac: false });
  assert.equal(holderOf(table, 'Ctrl-/', { mac: false }), 'note.duplicate');
  assert.equal(holderOf({ 'editor.comment': '' }, 'Ctrl-/', { mac: false }), null, 'a key that was taken away is nobody\u2019s');
});

test('CodeMirror keeps no key of a command: neither for what the command does, nor for anything else', () => {
  const ours = new Set(Object.values(EDITOR_COMMANDS).map((command) => command.run));
  const shipped = [...defaultKeymap, ...searchKeymap, ...historyKeymap, ...foldKeymap, ...lintKeymap, ...completionKeymap];
  assert.ok(shipped.some((binding) => ours.has(binding.run)), 'CodeMirror ships keys for them');
  for (const mac of [false, true]) {
    const rest = unbound(shipped, mac);
    const here = (binding) => (mac ? binding.mac : binding.win ?? binding.linux) ?? binding.key;
    for (const binding of rest) assert.ok(!ours.has(binding.run) && !ours.has(binding.shift), `${here(binding)} still does a command`);
    const keys = rest.map(here);
    // Ctrl+Enter comes with "Compile now". Taken from that, it is not CodeMirror's again (a blank line in the note).
    assert.ok(shipped.some((binding) => binding.key === 'Mod-Enter'));
    assert.ok(!keys.includes('Mod-Enter'), 'Mod-Enter');
    // The keys of every text field stay.
    for (const key of ['Enter', 'ArrowLeft', 'Mod-a', 'Backspace', 'Escape', 'Home']) assert.ok(keys.includes(key), key);
  }
  // What the editor is given: the same, and Tab. Tab indents and Shift+Tab indents less, which two commands do
  // as well; it is nobody's key in the table, and so it is not taken out with theirs.
  for (const mac of [false, true]) {
    const given = fieldKeys(mac);
    const tab = given.filter((binding) => binding.key === 'Tab');
    assert.deepEqual(tab.map((binding) => [binding.run, binding.shift]), [[indentMore, indentLess]], 'Tab indents, Shift+Tab indents less');
    const rest = given.filter((binding) => binding.key !== 'Tab');
    assert.deepEqual(rest, unbound([...defaultKeymap, ...searchKeymap, ...historyKeymap, ...foldKeymap, ...lintKeymap], mac));
    for (const binding of rest) assert.ok(!ours.has(binding.run) && !ours.has(binding.shift));
    for (const key of ['Enter', 'ArrowLeft', 'Mod-a', 'Backspace', 'Home']) assert.ok(rest.some((binding) => binding.key === key), key);
  }
  assert.ok(keyProblem('Tab') !== '' && keyProblem('Shift-Tab') !== '', 'and Tab alone cannot be given to a command');
  // A binding is taken out by its key on this kind of machine, and a binding that is two loses the half that is a command's.
  const [f, g] = [() => true, () => true];
  const made = [
    { key: 'Mod-p', run: f }, { key: 'Mod-q', run: f, shift: g }, { key: 'F3', run: f, shift: g }, { key: 'Mod-Alt-g', run: f, shift: g },
    { key: 'Ctrl-l', run: f }, { key: 'Alt-l', mac: 'Ctrl-j', run: f }, { key: 'Mod-Shift-K', run: f }, { key: 'Mod-j', any: f },
  ];
  assert.deepEqual(
    unbound(made, false),
    [{ key: 'Mod-q', run: f, shift: g }, { key: 'Mod-Alt-g', shift: g }, { key: 'Ctrl-l', run: f }, { key: 'Mod-j', any: f }],
    'on a PC: printing, finding, going to a line, selecting a line (Alt-l) and deleting one have theirs',
  );
  assert.deepEqual(
    unbound(made, true).map((binding) => binding.key),
    ['Mod-q', 'Mod-Alt-g', 'Alt-l', 'Mod-j'],
    'on a Mac selecting a line is Ctrl-l, and Alt-l is on Ctrl-j there',
  );
});

test('the keys of finding are keys in the search panel too, and no other command\'s are', () => {
  const inPanel = Object.entries(EDITOR_COMMANDS).filter(([, command]) => command.panel).map(([id]) => id);
  assert.deepEqual(inPanel, ['editor.find', 'editor.findNext', 'editor.findPrevious']);
});

test('no two commands come with the same key, on a PC or on a Mac', () => {
  for (const mac of [false, true]) {
    const commands = owners({}, mac);
    for (const command of COMMANDS) {
      for (const key of commands.defaults(command.id)) assert.equal(commands.owner(key), command.id, `${mac ? 'Mac' : 'PC'}: ${key}`);
    }
    assertNoKeyTwice({}, mac);
  }
  // On a Mac no command comes with Option and a letter alone: that types a character there.
  for (const command of COMMANDS) {
    for (const key of command.mac ?? command.keys) {
      const parsed = parseKey(key);
      const types = parsed.alt && !parsed.mod && !parsed.ctrl && !parsed.meta && !parsed.shift && /^[a-z]$/.test(parsed.key);
      assert.ok(!types, `${command.id}: ${key}`);
    }
  }
});

test('every command of the editor has what the editor does for it, and nothing else has', () => {
  const listed = COMMANDS.filter((command) => command.scope === 'editor').map((command) => command.id).sort();
  assert.deepEqual(Object.keys(EDITOR_COMMANDS).sort(), listed);
  for (const [id, command] of Object.entries(EDITOR_COMMANDS)) assert.equal(typeof command.run, 'function', id);
});

test('a row of the table of keys is refused with its reason', () => {
  assert.equal(bindingProblem('note.print', 'Mod-Shift-p F2'), '');
  assert.equal(bindingProblem('note.print', ''), '');
  assert.match(bindingProblem('note.prnt', 'F2'), /\u201cnote\.prnt\u201d is not a command/);
  assert.match(bindingProblem('note.print', 'F2 p'), /\u201cp\u201d cannot be a key of \u201cPrint, or save as PDF\u201d: a key that types/);
  assert.equal(bindingsProblem({ 'note.print': 'F2', 'note.new': '' }), '');
  assert.match(bindingsProblem({ 'note.print': 'F2', 'note.new': 'Mod+n' }), /Mod\+n/);
  assert.match(bindingsProblem({ toString: 'F2' }), /is not a command/, 'a name every object has is no command');
});

/* The browser's storage, as far as the settings use it, holding `stored` as the settings. */
function storageWith(stored) {
  const kept = new Map([['lemma.settings', JSON.stringify(stored)]]);
  return {
    getItem: (key) => (kept.has(key) ? kept.get(key) : null),
    setItem: (key, value) => kept.set(key, String(value)),
    removeItem: (key) => kept.delete(key),
  };
}

test('the table of keys is a setting: set whole or not at all, with the reason', () => {
  const settings = new Settings({ schema: SCHEMA });
  assert.deepEqual(settings.get('keys.bindings'), {});
  assert.equal(settings.set('keys.bindings', { 'note.print': 'Mod-Shift-p F2', 'note.new': '' }), true);
  assert.deepEqual(settings.overrides(), { 'keys.bindings': { 'note.print': 'Mod-Shift-p F2', 'note.new': '' } });
  for (const [table, why] of [
    [{ 'note.prnt': 'F2' }, /\u201cnote\.prnt\u201d is not a command/],
    [{ 'note.print': 'p' }, /a key that types/],
    [{ 'note.print': 'Mod-P' }, /written with Shift: Mod-Shift-p/],
    [{ 'note.print': 'F2', 'note.new': 'ctrl+n' }, /not written as a key is/],
    [{ 'note.print': 7 }, /table of "name": "value" pairs/],
  ]) {
    assert.equal(settings.set('keys.bindings', table), false, JSON.stringify(table));
    assert.match(settings.problem('keys.bindings', table), why);
  }
  assert.deepEqual(settings.get('keys.bindings'), { 'note.print': 'Mod-Shift-p F2', 'note.new': '' }, 'what was refused changed nothing');
  // Back to what the commands came with: nothing is stored.
  assert.equal(settings.set('keys.bindings', {}), true);
  assert.deepEqual(settings.overrides(), {});
});

test('a table of keys that another version stored keeps the rows this one understands', () => {
  // A command that is no more, and a key written as this version does not write keys.
  const other = { 'note.print': 'F2', 'gone.command': 'F3', 'note.new': 'Hyper-n', 'note.trash': '' };
  const storage = storageWith({ 'keys.bindings': other, 'editor.fontSize': 15 });
  const settings = new Settings({ schema: SCHEMA, storage });
  assert.deepEqual(settings.get('keys.bindings'), { 'note.print': 'F2', 'note.trash': '' });
  assert.equal(settings.get('editor.fontSize'), 15);
  // Written by hand it is still refused whole: a person is told what is wrong, a stored table cannot be.
  assert.equal(settings.set('keys.bindings', other), false);

  // The same when another tab, of another version, writes it while this one is open.
  storage.setItem('lemma.settings', JSON.stringify({ 'keys.bindings': { 'note.print': 'F4', 'gone.command': 'F3' } }));
  assert.deepEqual(settings.reload(), ['editor.fontSize', 'keys.bindings']);
  assert.deepEqual(settings.get('keys.bindings'), { 'note.print': 'F4' });

  // What is no table at all is nothing, and nothing is made of it.
  for (const junk of ['F2', 7, null, ['note.print'], { 'note.print': 7 }, { 'gone.command': 'F3' }]) {
    const fresh = new Settings({ schema: SCHEMA, storage: storageWith({ 'keys.bindings': junk }) });
    assert.deepEqual(fresh.get('keys.bindings'), {}, JSON.stringify(junk));
    assert.ok(fresh.isDefault('keys.bindings'));
  }
  assert.equal(usableBindings('F2'), undefined);
  assert.equal(usableBindings(null), undefined);
  assert.deepEqual(usableBindings({ 'note.print': 'F2', toString: 'F3' }), { 'note.print': 'F2' });

  // One row that is longer than a row can be is one row lost, and not the table: of keys that are
  // keys, and of blanks. (The settings keep no row of more than TABLE_LIMITS.value characters.)
  const keys = Array.from({ length: 12 }, (unused, index) => `Mod-Alt-F${index + 1}`);
  const long = [`${'Mod-Alt-F1 '.repeat(190)}F2`, `F2${' '.repeat(2100)}`];
  for (const row of long) {
    assert.ok(row.length > 2000);
    assert.match(bindingProblem('note.new', row), /more keys than a command can have/);
    const kept = new Settings({ schema: SCHEMA, storage: storageWith({ 'keys.bindings': { 'note.print': 'F4', 'note.new': row } }) });
    assert.deepEqual(kept.get('keys.bindings'), { 'note.print': 'F4' });
  }
  assert.equal(bindingProblem('note.new', keys.join(' ')), '', 'a dozen keys are a row');
});

test('what a change did to the table is taken back, and nothing else with it', () => {
  // Here Ctrl+P was given to "New note", which took it from "Print".
  const was = {};
  const { table: next } = giveKey(was, 'note.new', 'Mod-p', PC);
  assert.deepEqual(next, { 'note.print': '', 'note.new': 'Mod-Alt-n Mod-p' });
  assert.deepEqual(putBack(next, was, next), {}, 'with nothing else changed, the table is as it was');
  // Meanwhile another tab gave two other commands keys.
  const now = { ...next, 'note.duplicate': 'Mod-Alt-d', 'sidebar.toggle': 'F9' };
  assert.deepEqual(putBack(now, was, next), { 'note.duplicate': 'Mod-Alt-d', 'sidebar.toggle': 'F9' }, 'those stay');
  // A row that the change made is taken out; one it took out, or wrote over, is as it was.
  const before = { 'note.print': 'F2', 'note.trash': 'F4' };
  const after = { 'note.print': 'F3', 'note.new': 'F2' };
  assert.deepEqual(putBack({ ...after, 'view.split': 'F6' }, before, after), { 'note.print': 'F2', 'note.trash': 'F4', 'view.split': 'F6' });
  // The tables it is given are left as they are.
  assert.deepEqual([before, after], [{ 'note.print': 'F2', 'note.trash': 'F4' }, { 'note.print': 'F3', 'note.new': 'F2' }]);

  assert.equal(sameTable({}, {}), true);
  assert.equal(sameTable({ a: 'F2', b: '' }, { b: '', a: 'F2' }), true, 'in any order');
  assert.equal(sameTable({ a: 'F2' }, { a: 'F3' }), false);
  assert.equal(sameTable({ a: 'F2' }, { a: 'F2', b: '' }), false);
  assert.equal(sameTable({ a: 'F2', b: '' }, { a: 'F2' }), false);
  // A key the command has already changes nothing.
  assert.equal(sameTable(giveKey({}, 'note.print', 'Mod-p', PC).table, {}), true);
});

test('the settings show each command with the keys it has', () => {
  const view = keysView({}, PC);
  assert.equal(view.length, COMMANDS.length);
  assert.deepEqual(labels(view, 'compile.now'), ['Ctrl+Enter', 'Ctrl+S']);
  assert.deepEqual(row(view, 'compile.now').defaults, ['Ctrl+Enter', 'Ctrl+S']);
  assert.equal(row(view, 'compile.now').changed, false);
  assert.equal(row(view, 'editor.comment').scope, 'editor');
  assert.equal(row(view, 'note.print').scope, 'app');
  assert.deepEqual(labels(view, 'note.duplicate'), []);
  assert.ok(view.every((entry) => entry.keys.every((key) => key.heldBy === '')));

  // On a Mac: the keys a Mac has for it, written as a Mac writes them.
  const mac = keysView({}, MAC);
  assert.deepEqual(labels(mac, 'editor.fold'), ['\u2325\u2318[']);
  assert.deepEqual(labels(mac, 'note.print'), ['\u2318P']);
  assert.deepEqual(labels(mac, 'editor.redo'), ['\u21e7\u2318Z']);

  // What a person changed is marked, and a key the browser keeps is remarked on.
  const changed = keysView({ 'note.new': 'Mod-t Mod-t Ctrl-t', 'note.print': '' }, PC);
  assert.equal(row(changed, 'note.new').changed, true);
  assert.deepEqual(labels(changed, 'note.new'), ['Ctrl+T'], 'one key written three times is one key');
  assert.match(row(changed, 'note.new').keys[0].remark, /keep Ctrl\+T for themselves/);
  assert.deepEqual(labels(changed, 'note.print'), []);
  assert.equal(row(changed, 'note.print').changed, true);

  // A table written by hand may name one key twice: the one that lost it says who has it.
  const twice = keysView({ 'note.new': 'Mod-k', 'note.print': 'Mod-k' }, PC);
  assert.equal(row(twice, 'note.new').keys[0].heldBy, '');
  assert.equal(row(twice, 'note.print').keys[0].heldBy, 'New note');
});

test('a key given to a command is taken from the one that had it', () => {
  // A key nobody has.
  let { table, from } = giveKey({}, 'note.duplicate', 'Mod-Alt-d', PC);
  assert.deepEqual(table, { 'note.duplicate': 'Mod-Alt-d' });
  assert.equal(from, null);

  // A second key: it is added to those the command has.
  ({ table, from } = giveKey(table, 'note.duplicate', 'F9', PC));
  assert.deepEqual(table, { 'note.duplicate': 'Mod-Alt-d F9' });

  // A key that another command came with: that one is left with the rest of its keys.
  ({ table, from } = giveKey(table, 'note.duplicate', 'Mod-s', PC));
  assert.equal(from, 'compile.now');
  assert.deepEqual(table, { 'note.duplicate': 'Mod-Alt-d F9 Mod-s', 'compile.now': 'Mod-Enter' });
  assert.equal(owners(table).owner('Mod-s'), 'note.duplicate');
  assertNoKeyTwice(table);

  // The only key of another: that one has none then, and says so.
  ({ table, from } = giveKey(table, 'note.duplicate', 'Mod-p', PC));
  assert.equal(from, 'note.print');
  assert.equal(table['note.print'], '');
  assert.deepEqual(labels(keysView(table, PC), 'note.print'), []);

  // A key the command has already changes nothing, however it is written.
  const same = giveKey(table, 'note.duplicate', 'Ctrl-p', PC);
  assert.deepEqual(same.table, table);
  assert.equal(same.from, null);

  // An editor's key goes to a command of the application, and back.
  ({ table, from } = giveKey({}, 'note.new', 'Mod-/', PC));
  assert.equal(from, 'editor.comment');
  assert.deepEqual(table, { 'editor.comment': '', 'note.new': 'Mod-Alt-n Mod-/' });
  ({ table, from } = giveKey(table, 'editor.comment', 'Mod-/', PC));
  assert.equal(from, 'note.new');
  assert.deepEqual(table, {}, 'each has the keys it came with again, and the table says nothing');

  // A command that is not there changes nothing.
  assert.deepEqual(giveKey({ a: 1 }, 'nothing', 'F9', PC), { table: { a: 1 }, from: null });
});

test('a key is taken from every command that names it, also in a table written by hand', () => {
  // Two commands name Mod-k, and a third comes with it by the table's leave.
  const hand = { 'note.new': 'Mod-k', 'note.print': 'Mod-k', 'note.trash': 'Mod-k F9' };
  const { table, from } = giveKey(hand, 'note.duplicate', 'Mod-k', PC);
  assert.equal(from, 'note.new', 'the one that had it');
  assert.deepEqual(table, { 'note.new': '', 'note.print': '', 'note.trash': 'F9', 'note.duplicate': 'Mod-k' });
  assertNoKeyTwice(table);
  assert.equal(owners(table).owner('Mod-k'), 'note.duplicate');

  // Given to the one that named it and did not have it: now it has.
  const second = giveKey(hand, 'note.print', 'Mod-k', PC);
  assert.equal(second.from, 'note.new');
  assert.equal(owners(second.table).owner('Mod-k'), 'note.print');
  assertNoKeyTwice(second.table);
});

test('a key is taken away, and the keys a command came with are given back', () => {
  // One of two.
  let table = dropKey({}, 'compile.now', 'Mod-s', PC);
  assert.deepEqual(table, { 'compile.now': 'Mod-Enter' });
  // The last: a command with no key, which is not the same as one that was never changed.
  table = dropKey(table, 'compile.now', 'Ctrl-Enter', PC);
  assert.deepEqual(table, { 'compile.now': '' });
  assert.equal(keysView(table, PC).find((entry) => entry.id === 'compile.now').changed, true);
  // A key it does not have: nothing changes.
  assert.deepEqual(dropKey(table, 'compile.now', 'F9', PC), table);
  // A key that was added, taken away again: the row is gone.
  assert.deepEqual(dropKey({ 'note.print': 'Mod-p F9' }, 'note.print', 'F9', PC), {});

  // Back to what it came with.
  let back = resetKeys(table, 'compile.now', PC);
  assert.deepEqual(back, { table: {}, from: [] });
  // What it came with is taken back from whoever was given it meanwhile.
  const taken = giveKey({}, 'note.duplicate', 'Mod-s', PC).table;
  back = resetKeys(taken, 'compile.now', PC);
  assert.deepEqual(back.from, [['Mod-s', 'note.duplicate']]);
  assert.deepEqual(back.table, {}, 'the one that gave it up came with no key: it is as it came, too');
  assert.equal(owners(back.table).owner('Mod-s'), 'compile.now');
  assertNoKeyTwice(back.table);
  // A command that is as it came stays so.
  assert.deepEqual(resetKeys({}, 'note.print', PC), { table: {}, from: [] });
  assert.deepEqual(resetKeys({ a: 1 }, 'nothing', PC), { table: { a: 1 }, from: [] });
});

test('the same keys in another order are the keys a command came with', () => {
  let table = dropKey({}, 'compile.now', 'Mod-Enter', PC);
  ({ table } = giveKey(table, 'compile.now', 'Ctrl-Enter', PC));
  assert.deepEqual(table, {}, 'no row for what is as it came');
  // On a Mac a command's own keys are the Mac's.
  const mac = giveKey({}, 'editor.fold', 'Ctrl-Shift-[', MAC);
  assert.deepEqual(mac.table, { 'editor.fold': 'Meta-Alt-[ Ctrl-Shift-[' });
  assert.deepEqual(dropKey(mac.table, 'editor.fold', 'Ctrl-Shift-[', MAC), {});
});

test('whatever is done to the table, no key ends with two commands', () => {
  // A walk of givings, takings and puttings back, with a generator that repeats itself: thirty-two
  // bits, of which the high ones are used (the low ones of such a generator come round too soon,
  // and a product that leaves the whole numbers a double can hold is no generator at all).
  let seed = 20261229;
  const random = (below) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor((seed / 4294967296) * below);
  };
  const keys = ['Mod-k', 'Mod-s', 'Mod-p', 'F8', 'F9', 'Mod-Enter', 'Alt-ArrowUp', 'Mod-Shift-p', 'Ctrl-Space', 'Mod-/', 'Mod-Alt-n', 'Mod-,'];
  // Long enough to come by every command some eight times, however many there get to be.
  const steps = Math.max(600, 8 * COMMANDS.length);
  for (const mac of [false, true]) {
    let table = {};
    const done = { ids: new Set(), keys: new Set(), taken: 0, backFromOthers: 0, most: 0 };
    for (let step = 0; step < steps; step += 1) {
      let id = COMMANDS[random(COMMANDS.length)].id;
      const key = keys[random(keys.length)];
      const what = random(5);
      if (what < 3) {
        ({ table } = giveKey(table, id, key, { mac }));
        assert.equal(owners(table, mac).owner(key), id, `step ${step}: ${key} to ${id}`);
        done.keys.add(key);
      } else if (what === 3) {
        // A key the command has: one it does not have is no taking.
        const has = owners(table, mac).keys(id);
        const mine = has.length > 0 ? has[random(has.length)] : key;
        const next = dropKey(table, id, mine, { mac });
        if (has.length > 0) {
          assert.ok(!sameTable(next, table), `step ${step}: ${mine} from ${id}`);
          done.taken += 1;
        }
        table = next;
        assert.notEqual(owners(table, mac).owner(mine), id, `step ${step}: ${mine} from ${id}`);
      } else {
        // Mostly a command whose row was changed: for the others there is nothing to put back.
        const changed = Object.keys(table);
        if (changed.length > 0 && random(4) > 0) id = changed[random(changed.length)];
        let from;
        ({ table, from } = resetKeys(table, id, { mac }));
        if (from.length > 0) done.backFromOthers += 1;
        const commands = owners(table, mac);
        for (const own of commands.defaults(id)) assert.equal(commands.owner(own), id, `step ${step}: ${id} back`);
        assert.ok(!Object.hasOwn(table, id));
      }
      done.ids.add(id);
      done.most = Math.max(done.most, Object.keys(table).length);
      assertNoKeyTwice(table, mac);
      assert.equal(bindingsProblem(table), '', `step ${step}`);
    }
    // The walk went where it was meant to: over the commands and the keys, with rows that pile
    // up. How often exactly goes by how many commands there are and which of them come with
    // keys; a walk that has stopped walking (a generator that repeats itself) does none of it.
    assert.ok(done.ids.size >= COMMANDS.length - 3, `${done.ids.size} commands`);
    assert.equal(done.keys.size, keys.length);
    assert.ok(done.taken > 30, `${done.taken} takings`);
    assert.ok(done.backFromOthers > 5, `${done.backFromOthers} keys taken back from another command`);
    assert.ok(done.most > 8, `${done.most} rows at most`);
  }
});
