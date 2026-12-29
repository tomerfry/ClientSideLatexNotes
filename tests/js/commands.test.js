/* What the application can be told to do, and the keys that say so. */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createCommands, keyLabel, keyOf, keysOf, normalizeKey } from '../../src/app/commands.js';

/* A keyboard event, as far as a command looks at one. */
const press = (code, key, modifiers = {}) => ({
  code, key, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...modifiers,
  prevented: false,
  preventDefault() { this.prevented = true; },
});

test('a key press is named by what is written on the key, and Alt and Option do not change that', () => {
  assert.equal(keyOf(press('KeyN', 'n', { altKey: true })), 'Alt-n');
  assert.equal(keyOf(press('KeyN', '\u02dc', { altKey: true })), 'Alt-n', 'Option-n on a Mac types a tilde');
  assert.equal(keyOf(press('KeyF', 'F', { ctrlKey: true, shiftKey: true })), 'Ctrl-Shift-f');
  assert.equal(keyOf(press('Backslash', '\\', { ctrlKey: true })), 'Ctrl-\\');
  assert.equal(keyOf(press('Digit1', '!', { shiftKey: true, metaKey: true })), 'Shift-Meta-1');
  assert.equal(keyOf(press('Minus', '-', { ctrlKey: true })), 'Ctrl--');
  assert.equal(keyOf(press('Enter', 'Enter', { ctrlKey: true })), 'Ctrl-Enter');
  assert.equal(keyOf(press('Space', ' ')), 'Space');
  assert.equal(keyOf(press('F2', 'F2')), 'F2');
  for (const alone of ['Control', 'Alt', 'Shift', 'Meta', 'AltGraph', 'Dead']) assert.equal(keyOf(press('', alone)), null, alone);
  // AltGr reports itself as Ctrl+Alt, and types a character: \u0144 on a Polish keyboard.
  const altGr = { ...press('KeyN', '\u0144', { ctrlKey: true, altKey: true }), getModifierState: (name) => name === 'AltGraph' };
  assert.equal(keyOf(altGr), null);
  assert.equal(keyOf({ ...altGr, getModifierState: () => false }), 'Ctrl-Alt-n');
  // An input method that is composing a character has the key.
  assert.deepEqual(keysOf(press('KeyA', 'Process', { ctrlKey: true })), []);
  assert.deepEqual(keysOf({ ...press('KeyA', 'a', { ctrlKey: true }), isComposing: true }), []);
  assert.deepEqual(keysOf(press('KeyA', '\ud83d\ude00')), ['a'], 'a key that types something with no name is its place');
});

test('on another keyboard a key is what is written on it, or its place where that is no Latin letter', () => {
  const ctrl = { ctrlKey: true };
  // Latin letters elsewhere: the key marked Z, wherever it is. Its place is not asked.
  assert.deepEqual(keysOf(press('KeyY', 'z', ctrl)), ['Ctrl-z'], 'a German keyboard has Z where Y is');
  assert.deepEqual(keysOf(press('KeyS', 'o', ctrl)), ['Ctrl-o'], 'Dvorak');
  assert.deepEqual(keysOf(press('Semicolon', 'm', ctrl)), ['Ctrl-m'], 'a French keyboard has M beside L');
  assert.deepEqual(keysOf(press('KeyZ', 'W', { ctrlKey: true, shiftKey: true })), ['Ctrl-Shift-w']);
  // Another alphabet: the place, which is what is printed beside the letter.
  assert.deepEqual(keysOf(press('KeyN', '\u05de', { ctrlKey: true, altKey: true })), ['Ctrl-Alt-n'], 'Hebrew');
  assert.deepEqual(keysOf(press('KeyF', '\u05db', { ctrlKey: true, shiftKey: true })), ['Ctrl-Shift-f']);
  assert.deepEqual(keysOf(press('KeyP', '\u0437', ctrl)), ['Ctrl-p'], 'Russian');
  assert.deepEqual(keysOf(press('Comma', '\u05ea', ctrl)), ['Ctrl-,'], 'the comma\u2019s place types a letter on a Hebrew keyboard');
  assert.deepEqual(keysOf(press('Semicolon', '\u00f6', ctrl)), ['Ctrl-;'], 'a Latin letter that is not in ASCII, too');
  // Signs: the key\u2019s own sign first, then its place.
  assert.deepEqual(keysOf(press('Backslash', '#', ctrl)), ['Ctrl-#', 'Ctrl-\\'], 'a German keyboard has no key for \\ alone');
  assert.deepEqual(keysOf(press('Quote', ',', ctrl)), ['Ctrl-,', "Ctrl-'"], 'the comma of a Hebrew keyboard');
  assert.deepEqual(keysOf(press('Digit1', '&', ctrl)), ['Ctrl-&', 'Ctrl-1'], 'a French keyboard types its digits with Shift');
  assert.deepEqual(keysOf(press('Digit1', '1', { ctrlKey: true, shiftKey: true })), ['Ctrl-Shift-1']);
  assert.deepEqual(keysOf(press('Backslash', '|', { ctrlKey: true, shiftKey: true })), ['Ctrl-Shift-\\'], 'a sign typed with Shift is not the key\u2019s own');
  // A sign in a letter\u2019s place is that letter only where the system says so.
  assert.deepEqual(keysOf({ ...press('KeyM', ',', ctrl), keyCode: 188 }), ['Ctrl-,'], 'the comma of a French keyboard is no M');
  assert.deepEqual(keysOf({ ...press('KeyQ', '/', ctrl), keyCode: 81 }), ['Ctrl-/', 'Ctrl-q'], 'the Q key of a Hebrew keyboard types a slash');
  assert.deepEqual(keysOf({ ...press('KeyM', '?', { ctrlKey: true, shiftKey: true }), keyCode: 188 }), []);
  // What Option makes of a key on a Mac is not the key.
  assert.deepEqual(keysOf(press('KeyL', '@', { altKey: true, metaKey: true })), ['Alt-Meta-l'], 'a German Mac');
  assert.deepEqual(keysOf(press('KeyN', 'Dead', { altKey: true, metaKey: true })), ['Alt-Meta-n']);
  assert.deepEqual(keysOf(press('Digit1', '\u00a1', { altKey: true })), ['Alt-1']);
});

test('a binding is written one way however its modifiers were ordered', () => {
  assert.equal(normalizeKey('Mod-Shift-f', false), 'Ctrl-Shift-f');
  assert.equal(normalizeKey('Shift-Mod-F', false), 'Ctrl-Shift-f');
  assert.equal(normalizeKey('Mod-Shift-f', true), 'Shift-Meta-f');
  assert.equal(normalizeKey('Cmd-k', true), 'Meta-k');
  assert.equal(normalizeKey('Alt-n', true), 'Alt-n');
  assert.equal(normalizeKey('Mod-\\', false), 'Ctrl-\\');
  assert.equal(normalizeKey('Mod--', false), 'Ctrl--');
  assert.equal(normalizeKey('-', false), '-');
  assert.equal(normalizeKey('Ctrl-Enter', false), 'Ctrl-Enter');
  assert.equal(normalizeKey('F2', false), 'F2');
});

test('a binding is shown as the machine\u2019s keyboard shows it', () => {
  assert.equal(keyLabel('Mod-Shift-f', false), 'Ctrl+Shift+F');
  assert.equal(keyLabel('Mod-Shift-f', true), '\u21e7\u2318F');
  assert.equal(keyLabel('Alt-n', false), 'Alt+N');
  assert.equal(keyLabel('Alt-n', true), '\u2325N');
  assert.equal(keyLabel('Mod-\\', false), 'Ctrl+\\');
  assert.equal(keyLabel('Mod--', false), 'Ctrl+-');
  assert.equal(keyLabel('Mod-Enter', true), '\u2318Enter');
});

test('a command runs by its id, by its key, and not when it is disabled', () => {
  const commands = createCommands({ mac: false });
  const ran = [];
  let enabled = true;
  const remove = commands.register({ id: 'note.new', title: 'New note', key: 'Mod-Alt-n', run: (...args) => ran.push(['new', ...args]) });
  commands.register({ id: 'note.print', title: 'Print', key: 'Mod-p', run: () => ran.push(['print']), enabled: () => enabled });
  commands.register({ id: 'plain', title: 'No key', run: () => ran.push(['plain']) });
  assert.throws(() => commands.register({ id: 'plain', title: 'Again', run() {} }), /duplicate command/);

  assert.equal(commands.run('note.new', 1, 2), true);
  assert.equal(commands.run('nothing'), false);
  assert.deepEqual(ran, [['new', 1, 2]]);
  assert.equal(commands.hint('note.new'), 'Ctrl+Alt+N');
  assert.equal(commands.hint('plain'), '');
  assert.equal(commands.hint('nothing'), '');
  assert.deepEqual(commands.list().map((command) => command.id), ['note.new', 'note.print', 'plain']);
  assert.equal(commands.get('note.print').title, 'Print');
  assert.equal(commands.get('nothing'), null);

  const print = press('KeyP', 'p', { ctrlKey: true });
  assert.equal(commands.handle(print), true);
  assert.equal(print.prevented, true, 'the browser\u2019s own print dialog does not open as well');
  assert.deepEqual(ran.at(-1), ['print']);

  enabled = false;
  const refused = press('KeyP', 'p', { ctrlKey: true });
  assert.equal(commands.handle(refused), false);
  assert.equal(refused.prevented, false, 'a command that cannot run leaves the key to the browser');
  assert.equal(commands.run('note.print'), false);

  const other = press('KeyQ', 'q', { ctrlKey: true });
  assert.equal(commands.handle(other), false);
  assert.equal(other.prevented, false);
  assert.equal(commands.handle(press('', 'Shift', { shiftKey: true })), false);

  remove();
  assert.equal(commands.get('note.new'), null);
  assert.equal(commands.handle(press('KeyN', 'n', { ctrlKey: true, altKey: true })), false);
  assert.equal(ran.length, 2);
});

test('a command\u2019s key is found on a keyboard of another language', () => {
  const commands = createCommands({ mac: false });
  const ran = [];
  let printing = true;
  let settable = true;
  commands.register({ id: 'settings', title: 'Settings', key: 'Mod-,', run: () => ran.push('settings'), enabled: () => settable });
  commands.register({ id: 'sidebar', title: 'Sidebar', key: 'Mod-\\', run: () => ran.push('sidebar') });
  commands.register({ id: 'search', title: 'Search', key: 'Mod-Shift-f', run: () => ran.push('search') });
  commands.register({ id: 'print', title: 'Print', key: 'Mod-p', run: () => ran.push('print'), enabled: () => printing });
  commands.register({ id: 'quote', title: 'Quote', key: "Mod-'", run: () => ran.push('quote') });
  const ctrl = { ctrlKey: true };

  assert.equal(commands.handle(press('KeyF', '\u05db', { ctrlKey: true, shiftKey: true })), true, 'Hebrew: by the key\u2019s place');
  assert.equal(commands.handle(press('Comma', '\u05ea', ctrl)), true);
  assert.equal(commands.handle({ ...press('KeyM', ',', ctrl), keyCode: 188 }), true, 'French: by the comma that is written on the key');
  assert.equal(commands.handle(press('Backslash', '#', ctrl)), true, 'German: by the place, since no key is marked \\');
  assert.deepEqual(ran, ['search', 'settings', 'settings', 'sidebar']);

  // What is written on the key comes first: on a Hebrew keyboard the key in the quote\u2019s place is marked with a comma.
  assert.equal(commands.handle(press('Quote', ',', ctrl)), true);
  assert.equal(ran.at(-1), 'settings');
  // And a key that is one command\u2019s by what is written on it is not another\u2019s by its place, even when the first cannot run.
  commands.register({ id: 'other', title: 'Other', key: 'Mod-r', run: () => ran.push('other') });
  assert.equal(commands.handle(press('KeyR', 'p', ctrl)), true, 'Dvorak: P is where R was');
  assert.equal(ran.at(-1), 'print');
  printing = false;
  const refused = press('KeyR', 'p', ctrl);
  assert.equal(commands.handle(refused), false);
  assert.equal(refused.prevented, false);
  assert.equal(ran.at(-1), 'print');
  settable = false;
  const kept = press('Quote', ',', ctrl);
  assert.equal(commands.handle(kept), false, 'the comma\u2019s command cannot run, and the quote\u2019s is not run in its stead');
  assert.equal(kept.prevented, false);
  assert.equal(ran.length, 6);
});

test('Mod is Cmd on a Mac and Ctrl elsewhere', () => {
  const ran = [];
  const mac = createCommands({ mac: true });
  mac.register({ id: 'print', title: 'Print', key: 'Mod-p', run: () => ran.push('mac') });
  assert.equal(mac.handle(press('KeyP', 'p', { ctrlKey: true })), false);
  assert.equal(mac.handle(press('KeyP', 'p', { metaKey: true })), true);
  assert.equal(mac.hint('print'), '\u2318P');
  assert.deepEqual(ran, ['mac']);
});
