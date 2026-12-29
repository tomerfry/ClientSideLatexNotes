import assert from 'node:assert/strict';
import { test } from 'node:test';

import { Settings, TABLE_LIMITS, coerce, problemWith } from '../../src/core/settings.js';
import { SCHEMA } from '../../src/core/settings-schema.js';
import { DEFAULT_PYODIDE_URL, runtimeUrlProblem } from '../../src/engine/client.js';

const schema = [
  { key: 'a.flag', type: 'boolean', default: true },
  { key: 'a.size', type: 'number', default: 14, min: 9, max: 32 },
  { key: 'a.count', type: 'number', default: 2, min: 1, max: 8, integer: true },
  { key: 'b.mode', type: 'select', default: 'x', options: [{ value: 'x' }, { value: 'y' }, { value: 3 }] },
  { key: 'b.name', type: 'string', default: '' },
];

class MemoryStorage {
  data = new Map();
  getItem(key) { return this.data.has(key) ? this.data.get(key) : null; }
  setItem(key, value) { this.data.set(key, String(value)); }
}

test('defaults apply until a value is set', () => {
  const settings = new Settings({ schema });
  assert.equal(settings.get('a.size'), 14);
  assert.equal(settings.isDefault('a.size'), true);
  assert.equal(settings.set('a.size', 18), true);
  assert.equal(settings.get('a.size'), 18);
  assert.equal(settings.isDefault('a.size'), false);
});

test('values are validated and clamped', () => {
  const settings = new Settings({ schema });
  settings.set('a.size', 500);
  assert.equal(settings.get('a.size'), 32);
  settings.set('a.size', '11');
  assert.equal(settings.get('a.size'), 11);
  assert.equal(settings.set('a.size', 'huge'), false);
  assert.equal(settings.get('a.size'), 11);
  settings.set('a.count', 2.6);
  assert.equal(settings.get('a.count'), 3);
  assert.equal(settings.set('b.mode', 'z'), false);
  assert.equal(settings.set('b.mode', 3), true);
  assert.equal(settings.set('a.flag', 'yes'), false);
  assert.equal(settings.set('a.flag', 'false'), true);
  assert.equal(settings.get('a.flag'), false);
  assert.throws(() => settings.get('nope'), /unknown setting/);
  assert.throws(() => settings.set('nope', 1), /unknown setting/);
});

test('coerce rejects what cannot be a value', () => {
  assert.equal(coerce({ type: 'number' }, null), undefined);
  assert.equal(coerce({ type: 'number' }, true), undefined);
  assert.equal(coerce({ type: 'number' }, ''), undefined);
  assert.equal(coerce({ type: 'number' }, Infinity), undefined);
  assert.equal(coerce({ type: 'string' }, 5), undefined);
  assert.equal(coerce({ type: 'mystery' }, 5), undefined);
});

test('a number is a number, or one written out in digits', () => {
  // Number() would make 0 of [] and " ", 16 of "0x10" and 5 of [5]: none of them is what anyone typed as a size.
  const size = { type: 'number', min: 8, max: 32 };
  for (const value of [[], [5], {}, ' ', ' \t ', '0x10', '1e3', '12px', 'NaN', '--1', '.', '+', NaN, -Infinity, () => 12, undefined]) {
    assert.equal(coerce(size, value), undefined, String(JSON.stringify(value) ?? value));
  }
  assert.equal(coerce(size, '11'), 11);
  assert.equal(coerce(size, ' 11 '), 11);
  assert.equal(coerce(size, '+12.5'), 12.5);
  assert.equal(coerce(size, '.5'), 8);
  assert.equal(coerce(size, '31.'), 31);
  assert.equal(coerce({ type: 'number' }, '-3'), -3);
  const settings = new Settings({ schema });
  assert.equal(settings.set('a.size', []), false);
  assert.equal(settings.set('a.size', ' '), false);
  assert.deepEqual(settings.overrides(), {});
});

test('only overrides are stored, and they survive a reload', () => {
  const storage = new MemoryStorage();
  const first = new Settings({ schema, storage });
  first.set('a.size', 20);
  first.set('b.name', 'x');
  first.set('b.name', '');
  assert.deepEqual(JSON.parse(storage.getItem('lemma.settings')), { 'a.size': 20 });
  const second = new Settings({ schema, storage });
  assert.equal(second.get('a.size'), 20);
  assert.deepEqual(second.overrides(), { 'a.size': 20 });
});

test('corrupt or foreign storage is tolerated, unknown keys are kept', () => {
  const storage = new MemoryStorage();
  storage.setItem('lemma.settings', '{not json');
  assert.equal(new Settings({ schema, storage }).get('a.size'), 14);
  storage.setItem('lemma.settings', JSON.stringify({ 'a.size': 'bad', 'future.key': 7, 'b.mode': 'y' }));
  const settings = new Settings({ schema, storage });
  assert.equal(settings.get('a.size'), 14);
  assert.equal(settings.get('b.mode'), 'y');
  settings.set('a.flag', false);
  assert.deepEqual(JSON.parse(storage.getItem('lemma.settings')), { 'future.key': 7, 'a.flag': false, 'b.mode': 'y' });
});

test('changes are announced once, with the previous value', () => {
  const settings = new Settings({ schema });
  const seen = [];
  settings.onChange((key, value, previous) => seen.push([key, value, previous]));
  settings.set('a.size', 16);
  settings.set('a.size', 16);
  settings.reset('a.size');
  assert.deepEqual(seen, [['a.size', 16, 14], ['a.size', 14, 16]]);
});

test('watch follows a key, a list or a group', () => {
  const settings = new Settings({ schema });
  const group = [];
  const single = [];
  settings.watch('a.', (value, key) => group.push(key), { immediate: true });
  const stop = settings.watch(['b.mode'], (value) => single.push(value));
  assert.deepEqual(group, ['a.flag', 'a.size', 'a.count']);
  settings.set('b.mode', 'y');
  settings.set('a.count', 4);
  stop();
  settings.set('b.mode', 'x');
  assert.deepEqual(single, ['y']);
  assert.deepEqual(group.slice(3), ['a.count']);
});

test('replaceOverrides swaps everything and reports what it refused', () => {
  const settings = new Settings({ schema });
  settings.set('a.size', 20);
  const seen = [];
  settings.onChange((key, value) => seen.push([key, value]));
  const rejected = settings.replaceOverrides({ 'a.count': 5, 'b.mode': 'nope', 'who.knows': 1 });
  assert.deepEqual(rejected, ['b.mode', 'who.knows']);
  assert.deepEqual(settings.overrides(), { 'a.count': 5 });
  assert.deepEqual(seen, [['a.size', 14], ['a.count', 5]]);
  settings.resetAll();
  assert.deepEqual(settings.overrides(), {});
});

test('replaceOverrides refuses what is not a set of settings, and keeps what there is', () => {
  const settings = new Settings({ schema });
  settings.set('a.size', 20);
  const seen = [];
  settings.onChange((key) => seen.push(key));
  for (const value of [null, undefined, 'a.size', 5, true, [], [['a.size', 12]]]) {
    assert.throws(() => settings.replaceOverrides(value), TypeError, String(JSON.stringify(value)));
    assert.throws(() => settings.mergeOverrides(value), TypeError, String(JSON.stringify(value)));
    assert.throws(() => settings.problems(value), TypeError);
    assert.throws(() => settings.changes(value), TypeError);
  }
  assert.deepEqual(settings.overrides(), { 'a.size': 20 });
  assert.deepEqual(seen, []);
});

test('mergeOverrides takes the settings that are named, and leaves the rest as they are', () => {
  const settings = new Settings({ schema });
  settings.set('a.size', 20);
  settings.set('a.flag', false);
  const seen = [];
  settings.onChange((key, value, previous) => seen.push([key, value, previous]));
  // A file of two settings changes two settings: nothing goes back to its default for not being in it.
  assert.deepEqual(settings.mergeOverrides({ 'a.count': 5, 'b.mode': 'nope', 'who.knows': 1, 'a.flag': true }), ['b.mode', 'who.knows']);
  assert.deepEqual(settings.overrides(), { 'a.count': 5, 'a.size': 20 });
  assert.deepEqual(seen, [['a.flag', true, false], ['a.count', 5, 2]]);
  // What is refused leaves the setting as it was, not at its default.
  settings.set('b.mode', 'y');
  assert.deepEqual(settings.mergeOverrides({ 'b.mode': 'nope' }), ['b.mode']);
  assert.equal(settings.get('b.mode'), 'y');
});

test('some settings can be left as they are, whatever is taken', () => {
  const settings = new Settings({ schema });
  settings.set('a.size', 20);
  settings.set('b.name', 'mine');
  settings.mergeOverrides({ 'a.size': 12, 'b.name': 'theirs', 'a.count': 4 }, { except: ['b.name'] });
  assert.deepEqual(settings.overrides(), { 'a.count': 4, 'a.size': 12, 'b.name': 'mine' });
  // Replacing all of them: what is left out goes back to its default, but not what is kept.
  settings.replaceOverrides({ 'a.count': 6, 'b.name': 'theirs' }, { except: ['b.name', 'a.flag'] });
  assert.deepEqual(settings.overrides(), { 'a.count': 6, 'b.name': 'mine' });
  settings.replaceOverrides({}, { except: ['b.name'] });
  assert.deepEqual(settings.overrides(), { 'b.name': 'mine' });
});

test('what a set of settings would change, and what is wrong with it, can be asked first', () => {
  const settings = new Settings({ schema });
  settings.set('a.size', 20);
  const seen = [];
  settings.onChange((key) => seen.push(key));
  const incoming = { 'a.count': 5, 'a.size': 20, 'b.mode': 'nope', 'who.knows': 1, 'a.flag': 'maybe' };
  assert.deepEqual(settings.problems(incoming), [
    ['b.mode', 'It has to be one of the choices.'], ['who.knows', 'There is no setting of this name.'], ['a.flag', 'It is either on or off.'],
  ]);
  assert.deepEqual(settings.problems({ 'a.count': 5 }), []);
  assert.deepEqual(settings.changes(incoming, { merge: true }), [['a.count', 5, 2]]);
  // Without `merge` it is the whole set: what it does not name goes back to its default.
  assert.deepEqual(settings.changes({ 'a.count': 5 }), [['a.size', 14, 20], ['a.count', 5, 2]]);
  assert.deepEqual(settings.changes({ 'a.count': 5 }, { except: ['a.size'] }), [['a.count', 5, 2]]);
  assert.deepEqual(settings.changes({}, { merge: true }), []);
  assert.deepEqual(settings.overrides(), { 'a.size': 20 }, 'asking changes nothing');
  assert.deepEqual(seen, []);
});

test('a write that storage refuses is said, once, and so is the write that goes through again', () => {
  const storage = new MemoryStorage();
  let full = false;
  const write = storage.setItem.bind(storage);
  storage.setItem = (key, value) => {
    if (full) throw new Error('QuotaExceededError');
    write(key, value);
  };
  const settings = new Settings({ schema, storage });
  const said = [];
  settings.onKept((kept) => said.push(kept));
  settings.set('a.size', 20);
  assert.equal(settings.kept, true);
  full = true;
  settings.set('a.size', 21);
  settings.set('a.size', 22);
  assert.equal(settings.get('a.size'), 22, 'the setting holds for as long as the page is open');
  assert.equal(settings.kept, false);
  assert.deepEqual(said, [false]);
  // While it cannot write, what is stored is older than what is set: it is not taken back from there.
  assert.deepEqual(settings.reload(), []);
  assert.equal(settings.get('a.size'), 22);
  full = false;
  settings.set('a.size', 23);
  assert.deepEqual(said, [false, true]);
  assert.equal(new Settings({ schema, storage }).get('a.size'), 23);
  assert.deepEqual(settings.reload(), []);

  // And with no storage at all there is nothing to take, and nothing is lost by asking.
  const loose = new Settings({ schema });
  loose.set('a.size', 20);
  assert.deepEqual(loose.reload(), []);
  assert.equal(loose.get('a.size'), 20);
  assert.equal(loose.kept, true);
});

test('a colour is written as hex, or left empty for the theme\u2019s own', () => {
  const color = { type: 'color' };
  assert.equal(coerce(color, ''), '');
  assert.equal(coerce(color, '#ABC'), '#abc');
  assert.equal(coerce(color, ' #a1B2c3 '), '#a1b2c3');
  assert.equal(coerce(color, '#a1b2c3d4'), '#a1b2c3d4');
  for (const value of ['red', '#12', '#12345', '#1234567', 'rgb(1, 2, 3)', 'url(x)', '#12345g', 7, null, ['#abc']]) {
    assert.equal(coerce(color, value), undefined, String(value));
  }
  assert.match(problemWith(color, 'red'), /#1a2b3c/);
  assert.equal(problemWith(color, '#abc'), '');
});

test('a table holds names and texts, and what its own rule allows', () => {
  const table = { type: 'object' };
  assert.deepEqual(coerce(table, { a: 'b' }), { a: 'b' });
  assert.deepEqual(coerce(table, {}), {});
  for (const value of [null, [], 'x', 5, { a: 1 }, { a: null }, { a: { b: 'c' } }, { a: 'x'.repeat(2001) }]) {
    assert.equal(coerce(table, value), undefined, JSON.stringify(value)?.slice(0, 40));
  }
  assert.equal(coerce(table, Object.fromEntries(Array.from({ length: 2001 }, (unused, index) => [`k${index}`, 'v']))), undefined);
  // A name has a length too: a table is stored whole, and one row must not fill the storage.
  assert.deepEqual(TABLE_LIMITS, { name: 200, value: 2000 });
  assert.deepEqual(coerce(table, { ['n'.repeat(200)]: 'v'.repeat(2000) }), { ['n'.repeat(200)]: 'v'.repeat(2000) });
  assert.equal(coerce(table, { ['n'.repeat(201)]: 'v' }), undefined);

  const even = { type: 'object', check: (value) => (Object.keys(value).length % 2 ? 'An even number of rows, please.' : '') };
  assert.deepEqual(coerce(even, { a: '1', b: '2' }), { a: '1', b: '2' });
  assert.equal(coerce(even, { a: '1' }), undefined);
  assert.equal(problemWith(even, { a: '1' }), 'An even number of rows, please.');
  assert.match(problemWith(even, 'no'), /table/);
  assert.equal(problemWith(even, {}), '');

  const settings = new Settings({ schema: [{ key: 't.rows', default: {}, ...even }] });
  assert.equal(settings.set('t.rows', { a: '1' }), false);
  assert.equal(settings.problem('t.rows', { a: '1' }), 'An even number of rows, please.');
  assert.deepEqual(settings.replaceOverrides({ 't.rows': { a: '1' } }), ['t.rows']);
  assert.throws(() => settings.problem('nope', 1), /unknown setting/);
});

test('a table is the same table whatever order its rows are in', () => {
  const rows = { type: 'object', key: 't.rows', default: { a: '1', b: '2', 12: 'x' } };
  const settings = new Settings({ schema: [rows] });
  const seen = [];
  settings.onChange((key) => seen.push(key));
  assert.equal(settings.set('t.rows', { b: '2', 12: 'x', a: '1' }), true);
  assert.equal(settings.isDefault('t.rows'), true);
  assert.deepEqual(seen, []);
  settings.set('t.rows', { a: '1', b: '3', 12: 'x' });
  settings.set('t.rows', { 12: 'x', b: '3', a: '1' });
  assert.deepEqual(seen, ['t.rows'], 'the same rows in another order are not a change');
  // A row more, a row less, another value: each is another table.
  for (const other of [{ a: '1', b: '3' }, { a: '1', b: '3', 12: 'x', c: '' }, { a: '1', b: '3', 12: 'y' }, {}]) {
    assert.deepEqual(settings.changes({ 't.rows': other }).length, 1, JSON.stringify(other));
  }
  // A name the table lacks is not a value it has: nothing is taken from Object.prototype.
  settings.set('t.rows', { a: '1' });
  assert.deepEqual(settings.changes({ 't.rows': { constructor: '1' } }).length, 1);
});

test('the address of the Python runtime is an address, over https or on this computer', () => {
  for (const good of [DEFAULT_PYODIDE_URL, 'https://example.org/pyodide/', 'https://example.org/py', 'http://127.0.0.1:8137/pyodide/', 'http://localhost/py/',
    'http://[::1]:9000/', 'http://lemma.localhost/py/']) {
    assert.equal(runtimeUrlProblem(good), '', good);
  }
  for (const bad of ['', 'pyodide/', '/pyodide/', 'http://10.0.0.5/py/', 'http://example.org/py/', 'data:text/javascript,export const loadPyodide=()=>0;//',
    'javascript:alert(1)', 'blob:https://example.org/1', 'file:///C:/pyodide/', 'ftp://example.org/', 'http://localhost.example.org/']) {
    assert.notEqual(runtimeUrlProblem(bad), '', bad);
  }
  const settings = new Settings({ schema: SCHEMA });
  assert.equal(settings.set('engine.pyodideUrl', 'data:text/javascript,0'), false);
  assert.equal(settings.set('engine.pyodideUrl', ''), false);
  assert.match(settings.problem('engine.pyodideUrl', 'http://10.0.0.5/py/'), /https:\/\//);
  assert.equal(settings.set('engine.pyodideUrl', 'https://mirror.example.org/pyodide/'), true);
});

test('settings that decide what the page loads say why a file may not change them unasked', () => {
  const asking = SCHEMA.filter((def) => def.asks).map((def) => def.key);
  assert.deepEqual(asking, ['preview.remoteImages', 'engine.pyodideUrl']);
  const def = (key) => SCHEMA.find((entry) => entry.key === key);
  assert.match(def('engine.pyodideUrl').asks('https://mirror.example.org/pyodide/', DEFAULT_PYODIDE_URL), /runs in the page/);
  assert.equal(def('engine.pyodideUrl').asks(DEFAULT_PYODIDE_URL, 'https://mirror.example.org/pyodide/'), '', 'back to the one Lemma comes with');
  assert.match(def('preview.remoteImages').asks(true, false), /server/);
  assert.equal(def('preview.remoteImages').asks(false, true), '');
});

test('what another tab stored is taken, and announced as a change', () => {
  const storage = new MemoryStorage();
  const here = new Settings({ schema, storage });
  const there = new Settings({ schema, storage });
  const seen = [];
  here.onChange((key, value, previous) => seen.push([key, value, previous]));

  there.set('a.size', 20);
  there.set('b.mode', 'y');
  assert.equal(here.get('a.size'), 14, 'not before it is told');
  assert.deepEqual(here.reload(), ['a.size', 'b.mode']);
  assert.deepEqual(seen, [['a.size', 20, 14], ['b.mode', 'y', 'x']]);
  assert.deepEqual(here.reload(), [], 'nothing twice');

  // Put back to its default there: back to its default here.
  there.reset('a.size');
  assert.deepEqual(here.reload(), ['a.size']);
  assert.equal(here.isDefault('a.size'), true);

  // What was the trouble without it: the tab that saves next wrote the other's change away.
  here.set('a.flag', false);
  assert.deepEqual(JSON.parse(storage.getItem('lemma.settings')), { 'a.flag': false, 'b.mode': 'y' });
});

test('reloading takes no nonsense from storage, and keeps what it does not know', () => {
  const storage = new MemoryStorage();
  const settings = new Settings({ schema, storage });
  settings.set('a.size', 20);
  storage.setItem('lemma.settings', '{not json');
  assert.deepEqual(settings.reload(), ['a.size'], 'unreadable storage holds no overrides');
  assert.equal(settings.get('a.size'), 14);
  storage.setItem('lemma.settings', JSON.stringify({ 'a.size': 'huge', 'a.count': 4, 'future.key': [1] }));
  assert.deepEqual(settings.reload(), ['a.count']);
  settings.set('a.flag', false);
  assert.deepEqual(JSON.parse(storage.getItem('lemma.settings')), { 'future.key': [1], 'a.count': 4, 'a.flag': false });
});

test('how a window is laid out is its own: it is not taken from other tabs', () => {
  const layout = [...schema, { key: 'w.open', type: 'boolean', default: true, window: true }];
  const storage = new MemoryStorage();
  const here = new Settings({ schema: layout, storage });
  const there = new Settings({ schema: layout, storage });
  there.set('w.open', false);
  there.set('a.size', 20);
  assert.deepEqual(here.reload(), ['a.size']);
  assert.equal(here.get('w.open'), true);
  // It is stored all the same: the window opened next begins as the one that was changed last.
  here.set('a.count', 3);
  assert.equal(JSON.parse(storage.getItem('lemma.settings'))['w.open'], undefined);
  assert.equal(new Settings({ schema: layout, storage }).get('w.open'), true);
  there.set('a.count', 4);
  assert.equal(new Settings({ schema: layout, storage }).get('w.open'), false);
});

test('a schema with a bad default or a duplicate key is refused', () => {
  assert.throws(() => new Settings({ schema: [{ key: 'x', type: 'number', default: 'no' }] }), /invalid default/);
  assert.throws(() => new Settings({ schema: [schema[0], schema[0]] }), /duplicate setting/);
});

test('the real schema is well formed', () => {
  const settings = new Settings({ schema: SCHEMA });
  assert.ok(SCHEMA.length > 20);
  for (const def of SCHEMA) {
    assert.match(def.key, /^[a-z]+\.[a-zA-Z]+$/, def.key);
    for (const field of ['label', 'description', 'category', 'section']) {
      assert.equal(typeof def[field], 'string', `${def.key} needs a ${field}`);
      assert.ok(def[field].length > 0, `${def.key} needs a ${field}`);
    }
    assert.ok(def.description.endsWith('.'), `${def.key}: descriptions are sentences`);
    assert.deepEqual(settings.get(def.key), def.default);
    if (def.type === 'select') assert.ok(def.options.every((option) => option.label), `${def.key}: every choice has a name`);
    if (def.type === 'number' && def.min !== undefined && def.max !== undefined) assert.ok(def.min < def.max, def.key);
    if (def.control) assert.ok(['themes', 'colors', 'keys'].includes(def.control), `${def.key}: the dialog has no control "${def.control}"`);
  }
  // Which panes, how wide: of the window, not of every tab. Nothing else is.
  assert.deepEqual(
    SCHEMA.filter((def) => def.window).map((def) => def.key),
    ['layout.mode', 'layout.split', 'layout.sidebar', 'layout.sidebarPanel', 'layout.sidebarWidth'],
  );
});
