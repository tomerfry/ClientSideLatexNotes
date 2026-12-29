import assert from 'node:assert/strict';
import { test } from 'node:test';

import { Settings, coerce } from '../../src/core/settings.js';
import { SCHEMA } from '../../src/core/settings-schema.js';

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
  }
  assert.deepEqual(settings.overrides(), { 'a.size': 20 });
  assert.deepEqual(seen, []);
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
  }
});
