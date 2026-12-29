/* One press does one thing: what a held key repeats after it was taken is nobody's. */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createPress, keepPresses } from '../../src/core/press.js';

const field = { id: 'field' };
const source = { id: 'source' };
const down = (code, key, target, more = {}) => ({ code, key, target, repeat: false, ...more });
const again = (code, key, target, more = {}) => ({ code, key, target, repeat: true, ...more });

test('a key that is held where it went down repeats as it always did', () => {
  const press = createPress();
  assert.equal(press.rest(down('KeyX', 'x', source)), false);
  for (let count = 0; count < 3; count += 1) assert.equal(press.rest(again('KeyX', 'x', source)), false);
  assert.equal(press.rest(down('Enter', 'Enter', source)), false);
  assert.equal(press.rest(again('Enter', 'Enter', source)), false);
});

test('what a key repeats once the focus has gone elsewhere is nobody\u2019s', () => {
  const press = createPress();
  // Enter on what a question offers: the question closes, and the focus is in the source.
  assert.equal(press.rest(down('Enter', 'Enter', field)), false);
  assert.equal(press.rest(again('Enter', 'Enter', source)), true);
  assert.equal(press.rest(again('Enter', 'Enter', source)), true);
  // The next press is a press.
  assert.equal(press.rest(down('Enter', 'Enter', source)), false);
  assert.equal(press.rest(again('Enter', 'Enter', source)), false);
  // Escape, a letter, F5: the same.
  for (const [code, key] of [['Escape', 'Escape'], ['KeyA', 'a'], ['F5', 'F5'], ['Space', ' '], ['Backspace', 'Backspace']]) {
    assert.equal(press.rest(down(code, key, field)), false);
    assert.equal(press.rest(again(code, key, source)), true, key);
  }
  // Back where it began, it repeats again: whoever took the key has to say so if it must not.
  assert.equal(press.rest(down('Enter', 'Enter', field)), false);
  assert.equal(press.rest(again('Enter', 'Enter', source)), true);
  assert.equal(press.rest(again('Enter', 'Enter', field)), false);
});

test('the keys that move the focus go on moving it while they are held', () => {
  const press = createPress();
  const items = [{ id: 1 }, { id: 2 }, { id: 3 }];
  for (const key of ['Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown']) {
    assert.equal(press.rest(down(key, key, items[0])), false);
    assert.equal(press.rest(again(key, key, items[1])), false, key);
    assert.equal(press.rest(again(key, key, items[2])), false, key);
  }
});

test('a key that was taken is spent wherever the focus is, until it is pressed again', () => {
  const press = createPress();
  const f5 = down('F5', 'F5', field);
  assert.equal(press.rest(f5), false);
  press.spend(f5);
  assert.equal(press.rest(again('F5', 'F5', field)), true, 'where it was pressed');
  assert.equal(press.rest(again('F5', 'F5', source)), true, 'and anywhere else');
  assert.equal(press.rest(down('F5', 'F5', field)), false, 'pressed again');
  assert.equal(press.rest(again('F5', 'F5', field)), false);
  // A key that moves the focus is spent like any other.
  const tab = down('Tab', 'Tab', field);
  press.rest(tab);
  press.spend(tab);
  assert.equal(press.rest(again('Tab', 'Tab', source)), true);
  // Another key that goes down ends it.
  const enter = down('Enter', 'Enter', field);
  press.rest(enter);
  press.spend(enter);
  assert.equal(press.rest(down('KeyX', 'x', source)), false);
  assert.equal(press.rest(again('KeyX', 'x', source)), false);
  // Spent before anything was asked about (nothing keeps the rule yet): it holds all the same.
  const lone = createPress();
  lone.spend(down('Enter', 'Enter', field));
  assert.equal(lone.rest(again('Enter', 'Enter', source)), true);
});

test('a press that began somewhere else, and a character that is being composed, are left alone', () => {
  const press = createPress();
  assert.equal(press.rest(again('KeyX', 'x', source)), false, 'nothing went down here');
  assert.equal(press.rest(down('KeyA', 'a', field)), false);
  assert.equal(press.rest(again('KeyX', 'x', source)), false, 'another key than the one that went down');
  assert.equal(press.rest(down('KeyA', 'a', field)), false);
  assert.equal(press.rest(again('KeyA', 'Process', source, { isComposing: true })), false);
  // A keyboard that gives no place for a key is known by what the key is called.
  assert.equal(press.rest(down('', 'Enter', field)), false);
  assert.equal(press.rest(again('', 'Enter', source)), true);
});

test('what is nobody\u2019s goes no further, and is not the browser\u2019s', () => {
  const heard = [];
  const target = {
    listeners: [],
    addEventListener(type, listener, capture) { this.listeners.push([type, listener, capture]); },
    removeEventListener(type, listener, capture) { this.listeners = this.listeners.filter((one) => one[0] !== type || one[1] !== listener || one[2] !== capture); },
  };
  const press = createPress();
  const remove = keepPresses(target, press);
  assert.deepEqual(target.listeners.map(([type, , capture]) => [type, capture]), [['keydown', true]]);
  const send = (event) => {
    const sent = { ...event, preventDefault() { heard.push('prevented'); }, stopPropagation() { heard.push('stopped'); } };
    for (const [, listener] of target.listeners) listener(sent);
  };
  send(down('Enter', 'Enter', field));
  assert.deepEqual(heard, []);
  send(again('Enter', 'Enter', source));
  assert.deepEqual(heard, ['prevented', 'stopped']);
  remove();
  assert.deepEqual(target.listeners, []);
});
