/* What the application can be told to do, and the keys that say so. */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  createCommands, fieldRemark, keyLabel, keyOf, keyProblem, keyRemark, keysOf, normalizeKey, parseKey, portableKey, splitKeys,
} from '../../src/app/commands.js';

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

test('on another keyboard a key is what is written on it, or the key the system takes it for', () => {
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
  // Signs, where the system gives no number for the key: the key\u2019s own sign first, then its place.
  assert.deepEqual(keysOf(press('Backslash', '#', ctrl)), ['Ctrl-#', 'Ctrl-\\']);
  assert.deepEqual(keysOf(press('Quote', ',', ctrl)), ['Ctrl-,', "Ctrl-'"], 'the comma of a Hebrew keyboard');
  assert.deepEqual(keysOf(press('Digit1', '&', ctrl)), ['Ctrl-&', 'Ctrl-1'], 'a French keyboard types its digits with Shift');
  assert.deepEqual(keysOf(press('Digit1', '1', { ctrlKey: true, shiftKey: true })), ['Ctrl-Shift-1']);
  assert.deepEqual(keysOf(press('Backslash', '|', { ctrlKey: true, shiftKey: true })), ['Ctrl-Shift-\\'], 'a sign typed with Shift is not the key\u2019s own');
  assert.deepEqual(keysOf(press('KeyM', ',', ctrl)), ['Ctrl-,'], 'a place that is a letter\u2019s needs the system\u2019s word');
  // A sign in a letter\u2019s place is that letter only where the system says so.
  assert.deepEqual(keysOf({ ...press('KeyM', ',', ctrl), keyCode: 188 }), ['Ctrl-,'], 'the comma of a French keyboard is no M');
  assert.deepEqual(keysOf({ ...press('KeyQ', '/', ctrl), keyCode: 81 }), ['Ctrl-/', 'Ctrl-q'], 'the Q key of a Hebrew keyboard types a slash');
  assert.deepEqual(keysOf({ ...press('KeyM', '?', { ctrlKey: true, shiftKey: true }), keyCode: 188 }), ['Ctrl-Shift-,'], 'Shift and the comma of a French keyboard');
  // What Option makes of a key on a Mac is not the key.
  assert.deepEqual(keysOf(press('KeyL', '@', { altKey: true, metaKey: true })), ['Alt-Meta-l'], 'a German Mac');
  assert.deepEqual(keysOf(press('KeyN', 'Dead', { altKey: true, metaKey: true })), ['Alt-Meta-n']);
  assert.deepEqual(keysOf(press('Digit1', '\u00a1', { altKey: true })), ['Alt-1']);
  // With Shift held a key goes by its place, also where the sign reported is the one of the place:
  // a Mac may say [ and not { while Cmd is held.
  assert.deepEqual(keysOf(press('BracketLeft', '[', { metaKey: true, shiftKey: true })), ['Shift-Meta-[']);
  assert.deepEqual(keysOf(press('Slash', '/', { metaKey: true, shiftKey: true })), ['Shift-Meta-/']);
  assert.deepEqual(keysOf(press('BracketLeft', '{', { metaKey: true, shiftKey: true })), ['Shift-Meta-['], 'and where it says {');
});

test('a sign key is the key the system takes it for, and never another by its place', () => {
  // The keys as Windows reports them for each keyboard: what is typed, where the key is, the system\u2019s number for it.
  const on = (code, key, keyCode, held = {}) => keysOf({ ...press(code, key, { ctrlKey: true, ...held }), keyCode });
  const shift = { shiftKey: true };
  const alt = { altKey: true };

  // German. The minus is where a US keyboard has the slash, and the plus where it has ]: with Ctrl they
  // are the browser\u2019s, which makes the page smaller and larger. They are no slash and no bracket.
  assert.deepEqual(on('Slash', '-', 189), ['Ctrl--']);
  assert.deepEqual(on('BracketRight', '+', 187), ['Ctrl-+', 'Ctrl-=']);
  // The slash is Shift and 7: that key, and then the sign it typed.
  assert.deepEqual(on('Digit7', '/', 55, shift), ['Ctrl-Shift-7', 'Ctrl-/']);
  // # is the key Windows has the slash on, as other editors show it ("Strg+#" comments a line out).
  assert.deepEqual(on('Backslash', '#', 191), ['Ctrl-#', 'Ctrl-/']);
  // \u00df and the accent beside it are its [ and ]; \u00fc, where a US keyboard has [, is its semicolon.
  assert.deepEqual(on('Minus', '\u00df', 219), ['Ctrl-[']);
  assert.deepEqual(on('Equal', 'Dead', 221), ['Ctrl-]']);
  assert.deepEqual(on('BracketLeft', '\u00fc', 186), ['Ctrl-;']);
  // The key beside the left Shift, which a US keyboard does not have, is called by what it types.
  assert.deepEqual(on('IntlBackslash', '<', 226), ['Ctrl-<']);
  assert.deepEqual(on('IntlBackslash', '>', 226, shift), [], 'with Shift it has no name: > is no key of a US keyboard');
  assert.deepEqual(keysOf({ ...press('IntlBackslash', '<', { altKey: true }), keyCode: 226 }), ['Alt-<']);
  assert.deepEqual(on('Slash', '-', 189, alt), ['Ctrl-Alt--'], 'with Alt it is the minus still');

  // French. The slash is Shift and the colon, which is where a US keyboard has the full stop.
  assert.deepEqual(on('Period', '/', 191, shift), ['Ctrl-Shift-/', 'Ctrl-/']);
  assert.deepEqual(on('Slash', '!', 223), ['Ctrl-!'], 'the key in the slash\u2019s place is no slash');
  assert.deepEqual(on('Slash', '\u00a7', 223, shift), [], 'nor with Shift, where it types a sign no US keyboard has');
  assert.deepEqual(on('Slash', '!', 223, alt), ['Ctrl-Alt-!'], 'with Alt it is the sign it types still');
  assert.deepEqual(on('Slash', '\u00a7', 223, { ...shift, ...alt }), []);
  assert.deepEqual(on('BracketRight', '$', 186), ['Ctrl-$', 'Ctrl-;']);
  assert.deepEqual(on('Digit1', '&', 49), ['Ctrl-&', 'Ctrl-1']);
  assert.deepEqual(on('Digit1', '1', 49, shift), ['Ctrl-Shift-1']);

  // Spanish, Italian, Swiss, Nordic: the same minus and plus.
  assert.deepEqual(on('Slash', '-', 189), ['Ctrl--']);
  assert.deepEqual(on('BracketLeft', '+', 187), ['Ctrl-+', 'Ctrl-='], 'the plus of a Portuguese keyboard');

  // British. The key beside the left Shift types the backslash.
  assert.deepEqual(on('IntlBackslash', '\\', 220), ['Ctrl-\\']);
  assert.deepEqual(on('IntlBackslash', '|', 220, shift), ['Ctrl-Shift-\\']);
  assert.deepEqual(on('Backslash', '#', 222), ['Ctrl-#', "Ctrl-'"]);

  // Dvorak. [ and ] are where a US keyboard has - and =, and = is where it has ].
  assert.deepEqual(on('Minus', '[', 219), ['Ctrl-[']);
  assert.deepEqual(on('Minus', '{', 219, shift), ['Ctrl-Shift-[']);
  assert.deepEqual(on('Minus', '[', 219, alt), ['Ctrl-Alt-[']);
  assert.deepEqual(on('BracketRight', '=', 187), ['Ctrl-=']);
  assert.deepEqual(on('BracketLeft', '/', 191), ['Ctrl-/']);
  assert.deepEqual(on('BracketLeft', '?', 191, shift), ['Ctrl-Shift-/']);

  // Hebrew. The full stop is where the slash is, and that key is the slash to the system and by what is printed on it.
  assert.deepEqual(on('Slash', '.', 191), ['Ctrl-.', 'Ctrl-/']);
  assert.deepEqual(on('KeyQ', '/', 81), ['Ctrl-/', 'Ctrl-q']);

  // A US keyboard is read as it always was, and so is the keypad.
  assert.deepEqual(on('Slash', '/', 191), ['Ctrl-/']);
  assert.deepEqual(on('Slash', '?', 191, shift), ['Ctrl-Shift-/']);
  assert.deepEqual(on('Minus', '-', 189), ['Ctrl--']);
  assert.deepEqual(on('Equal', '+', 187, shift), ['Ctrl-Shift-=']);
  assert.deepEqual(on('BracketLeft', '{', 219, shift), ['Ctrl-Shift-[']);
  assert.deepEqual(on('Backslash', '\\', 220), ['Ctrl-\\']);
  assert.deepEqual(on('NumpadDivide', '/', 111), ['Ctrl-/']);
  assert.deepEqual(on('NumpadSubtract', '-', 109), ['Ctrl--']);
  assert.deepEqual(on('NumpadAdd', '+', 107), ['Ctrl-+']);
  // Firefox has numbers of its own for three of the sign keys,
  assert.deepEqual(on('Minus', '_', 173, shift), ['Ctrl-Shift--']);
  assert.deepEqual(on('Equal', '+', 61, shift), ['Ctrl-Shift-=']);
  assert.deepEqual(on('Semicolon', ':', 59, shift), ['Ctrl-Shift-;']);
  // and numbers for signs that are no key of a US keyboard: the # and the + of a German one. Such a
  // key is the sign it types, and no other by its place: with Ctrl the plus is the browser's there too.
  assert.deepEqual(on('Backslash', '#', 163), ['Ctrl-#']);
  assert.deepEqual(on('BracketRight', '+', 171), ['Ctrl-+']);
  assert.deepEqual(on('BracketRight', '*', 171, shift), []);
  assert.deepEqual(on('Minus', '\u00df', 63), [], 'a key the system has no US name for, which types no plain sign, has no name');
  // A key the system gives no number for at all goes by its place.
  assert.deepEqual(on('BracketLeft', '\u00fc', 0), ['Ctrl-[']);
  assert.deepEqual(on('Equal', 'Dead', 0), ['Ctrl-=']);
  assert.deepEqual(on('KeyZ', '\u05d6', 0), ['Ctrl-z']);

  // So the commands the source comes with are reached as in other editors, and nothing is taken from the browser.
  const commands = createCommands({ mac: false });
  for (const [id, key] of [['comment', 'Mod-/'], ['less', 'Mod-['], ['more', 'Mod-]'], ['fold', 'Ctrl-Shift-['], ['foldAll', 'Ctrl-Alt-['], ['bracket', 'Shift-Mod-\\'], ['sidebar', 'Mod-\\']]) {
    commands.register({ id, title: id, keys: [key], scope: 'editor', run() {} });
  }
  const runs = (code, key, keyCode, held = {}) => commands.target({ ...press(code, key, { ctrlKey: true, ...held }), keyCode })?.id ?? null;
  assert.equal(runs('Slash', '-', 189), null, 'German Ctrl+- is the browser\u2019s');
  assert.equal(runs('BracketRight', '+', 187), null, 'German Ctrl++ is the browser\u2019s');
  assert.equal(runs('BracketRight', '=', 187), null, 'Dvorak Ctrl+= is the browser\u2019s');
  assert.equal(runs('BracketLeft', '+', 187), null, 'Portuguese Ctrl++ is the browser\u2019s');
  assert.equal(runs('Slash', '!', 223), null, 'French Ctrl+! is nobody\u2019s');
  assert.equal(runs('Digit7', '/', 55, shift), 'comment', 'German Ctrl+Shift+7 is Ctrl+/');
  assert.equal(runs('Period', '/', 191, shift), 'comment', 'French Ctrl+Shift+: is Ctrl+/');
  assert.equal(runs('Backslash', '#', 191), 'comment', 'German Ctrl+#');
  assert.equal(runs('Minus', '\u00df', 219), 'less', 'German Ctrl+\u00df');
  assert.equal(runs('Minus', '{', 219, shift), 'fold', 'Dvorak Ctrl+Shift+[');
  assert.equal(runs('Minus', '[', 219, alt), 'foldAll', 'Dvorak Ctrl+Alt+[');
  assert.equal(runs('BracketLeft', '?', 191, shift), null, 'Dvorak Ctrl+Shift+/ is not a bracket by its place');
  assert.equal(runs('IntlBackslash', '|', 220, shift), 'bracket', 'British Ctrl+Shift+\\');
  assert.equal(runs('IntlBackslash', '\\', 220), 'sidebar', 'British Ctrl+\\');
  assert.equal(runs('Slash', '.', 191), 'comment', 'Hebrew: the key that has the slash printed on it');
  // A key that was given to a command is that command\u2019s before it is another\u2019s by a second name.
  commands.register({ id: 'seven', title: 'seven', keys: ['Mod-Shift-7'], run() {} });
  assert.equal(runs('Digit7', '/', 55, shift), 'seven');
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
  assert.equal(commands.handle(refused), true, 'the key is the command\u2019s while the command cannot run, too');
  assert.equal(refused.prevented, true, 'and not the browser\u2019s: its own print dialog does not open instead');
  assert.equal(ran.length, 2);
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
  assert.equal(commands.handle(refused), true);
  assert.equal(refused.prevented, true);
  assert.equal(ran.length, 6, 'the command that has the key cannot run, and the one in its place is not run in its stead');
  settable = false;
  const kept = press('Quote', ',', ctrl);
  assert.equal(commands.handle(kept), true);
  assert.equal(kept.prevented, true);
  assert.equal(ran.length, 6, 'the comma\u2019s command cannot run, and the quote\u2019s is not run in its stead');
});

test('a held key runs its command once, and a key that may not run is not the browser\u2019s', () => {
  const commands = createCommands({ mac: false });
  const ran = [];
  commands.register({ id: 'palette', title: 'Palette', keys: ['Mod-Shift-p'], run: () => ran.push('palette') });
  commands.register({ id: 'next', title: 'Next', keys: ['Alt-PageDown'], repeat: true, run: () => ran.push('next') });
  const held = (code, key, modifiers) => ({ ...press(code, key, modifiers), repeat: true });
  const shiftP = { ctrlKey: true, shiftKey: true };

  assert.equal(commands.handle(press('KeyP', 'P', shiftP)), true);
  const again = held('KeyP', 'P', shiftP);
  assert.equal(commands.handle(again), true, 'the key is taken');
  assert.equal(again.prevented, true);
  assert.deepEqual(ran, ['palette'], 'and the command is not run a second time: what it opened would close again');
  assert.equal(commands.handle(press('PageDown', 'PageDown', { altKey: true })), true);
  assert.equal(commands.handle(held('PageDown', 'PageDown', { altKey: true })), true);
  assert.deepEqual(ran, ['palette', 'next', 'next'], 'a command that repeats is');

  // Behind a question no command may run. Its key does nothing there, and is not the browser\u2019s either.
  const behind = press('KeyP', 'P', shiftP);
  assert.equal(commands.handle(behind, () => false), true);
  assert.equal(behind.prevented, true);
  assert.equal(ran.length, 3);
  const asked = [];
  assert.equal(commands.handle(press('KeyP', 'P', shiftP), (command) => asked.push(command.id) > 0), true);
  assert.deepEqual([asked, ran.length], [['palette'], 4]);
  // A key that is no command\u2019s is nobody\u2019s business here.
  const other = press('KeyQ', 'q', { ctrlKey: true });
  assert.equal(commands.handle(other, () => false), false);
  assert.equal(other.prevented, false);
});

test('whose a key is, is asked the same way for the editor\u2019s commands as for the application\u2019s', () => {
  const commands = createCommands({ mac: false });
  commands.register({ id: 'print', title: 'Print', keys: ['Mod-p'], run() {} });
  commands.register({ id: 'editor.undo', title: 'Undo', scope: 'editor', keys: ['Mod-z'], run() {} });
  commands.register({ id: 'editor.redo', title: 'Redo', scope: 'editor', keys: ['Mod-y', 'Mod-Shift-z'], run() {} });
  commands.register({ id: 'editor.less', title: 'Indent less', scope: 'editor', keys: ['Mod-['], run() {} });
  commands.register({ id: 'editor.line', title: 'Go to a line', scope: 'editor', keys: ['Mod-Alt-g'], run() {} });
  const ctrl = { ctrlKey: true };
  const whose = (event) => commands.target(event)?.id ?? null;

  assert.equal(whose(press('KeyZ', 'z', ctrl)), 'editor.undo');
  assert.equal(whose(press('KeyY', 'z', ctrl)), 'editor.undo', 'a German keyboard: the key marked Z');
  assert.equal(whose(press('KeyZ', '\u05d6', ctrl)), 'editor.undo', 'a Hebrew keyboard: the place');
  // Caps Lock turns the letter over, and does not change the key.
  assert.equal(whose(press('KeyZ', 'Z', ctrl)), 'editor.undo');
  assert.equal(whose(press('KeyZ', 'z', { ctrlKey: true, shiftKey: true })), 'editor.redo');
  // A key without a Latin letter or sign on it: \u00fc is where [ is on a US keyboard.
  assert.equal(whose(press('BracketLeft', '\u00fc', ctrl)), 'editor.less');
  assert.equal(whose(press('KeyG', '\u05e2', { ctrlKey: true, altKey: true })), 'editor.line');
  assert.equal(whose(press('KeyP', 'p', ctrl)), 'print');
  assert.equal(whose(press('KeyQ', 'q', ctrl)), null);
  // AltGr with a key types a character, whatever the browser says is held.
  assert.equal(whose({ ...press('KeyG', '\u014b', { ctrlKey: true, altKey: true }), getModifierState: (name) => name === 'AltGraph' }), null);
  // A key given to another command is that command\u2019s, across the two kinds.
  commands.bind({ 'editor.undo': 'Mod-p' });
  assert.equal(whose(press('KeyP', 'p', ctrl)), 'editor.undo');
  assert.equal(whose(press('KeyZ', 'z', ctrl)), null);
  assert.equal(commands.handle(press('KeyP', 'p', ctrl)), false, 'and a key of the editor\u2019s is the editor\u2019s to take');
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

test('a key is written as modifiers and one key, and taken apart the same way', () => {
  assert.deepEqual(parseKey('Mod-Shift-f'), { mod: true, ctrl: false, alt: false, shift: true, meta: false, key: 'f' });
  assert.deepEqual(parseKey('Cmd-k'), { mod: false, ctrl: false, alt: false, shift: false, meta: true, key: 'k' });
  assert.equal(parseKey('F8').key, 'F8');
  assert.equal(parseKey('Alt-ArrowUp').key, 'ArrowUp');
  assert.equal(parseKey('Mod--').key, '-');
  assert.equal(parseKey('-').key, '-');
  assert.equal(parseKey('Ctrl-Space').key, 'Space');
  for (const wrong of ['', 'Mod-', 'Mod', 'ctrl-p', 'Mod-Mod-p', 'Mod+p', 'Hyper-p', 'Mod-enter', 'Mod-pp', 'Mod- ', 'Mod-\u05e9', 'F25', 'Mod-p Mod-k']) {
    assert.equal(parseKey(wrong), null, wrong);
  }
});

test('a key that types, or that every list needs, cannot be a command\u2019s', () => {
  for (const fine of ['Mod-p', 'Mod-Shift-p', 'Ctrl-Alt-[', 'Alt-ArrowUp', 'Shift-Alt-ArrowDown', 'F8', 'Shift-F3', 'Mod-Enter', 'Ctrl-Space', 'Meta-Alt-[', 'Mod-,', 'Mod--', "Mod-'"]) {
    assert.equal(keyProblem(fine), '', fine);
  }
  assert.match(keyProblem('p'), /types/);
  assert.match(keyProblem('Shift-p'), /types/);
  assert.match(keyProblem('Space'), /types/);
  assert.match(keyProblem('Enter'), /belongs to the text/);
  assert.match(keyProblem('Shift-Tab'), /belongs to the text/);
  assert.match(keyProblem('ArrowUp'), /belongs to the text/);
  assert.match(keyProblem('Escape'), /belongs to the text/);
  assert.match(keyProblem('Mod-P'), /Mod-Shift-p/, 'a capital says how it is written');
  assert.match(keyProblem('Mod+p'), /not written as a key is/);
  assert.match(keyProblem(''), /not written as a key is/);
});

test('a key the browser keeps, or one that types on a Mac, is remarked on', () => {
  assert.match(keyRemark('Mod-t', false), /keep Ctrl\+T for themselves/);
  assert.match(keyRemark('Ctrl-Shift-n', false), /keep Ctrl\+Shift\+N/);
  assert.match(keyRemark('Mod-w', true), /keep \u2318W/);
  assert.match(keyRemark('Mod-q', true), /keep \u2318Q/);
  assert.equal(keyRemark('Mod-q', false), '');
  assert.equal(keyRemark('Ctrl-t', true), '', 'Ctrl is not Cmd on a Mac');
  assert.match(keyRemark('Alt-l', true), /types a character/);
  assert.equal(keyRemark('Alt-l', false), '');
  assert.equal(keyRemark('Alt-ArrowUp', true), '');
  assert.equal(keyRemark('Mod-p', false), '');
  assert.equal(keyRemark('p', false), '', 'what cannot be a key at all has its problem said, not a remark');
  // The keys that go from one tab to the next, and the one that closes a tab.
  assert.match(keyRemark('Mod-PageDown', false), /keep Ctrl\+PageDown for themselves/);
  assert.match(keyRemark('Ctrl-Shift-PageUp', false), /keep/);
  assert.match(keyRemark('Mod-F4', false), /keep Ctrl\+F4/);
  assert.equal(keyRemark('Mod-PageDown', true), '');
  assert.equal(keyRemark('Alt-PageDown', false), '');
});

test('a key that every text field has a use for is remarked on', () => {
  assert.match(fieldRemark('Mod-c', false), /this key copies, which it no longer does where this command has it/);
  assert.match(fieldRemark('Ctrl-v', false), /pastes/);
  assert.match(fieldRemark('Mod-z', true), /undoes/);
  assert.match(fieldRemark('Meta-a', true), /selects everything/);
  assert.equal(fieldRemark('Ctrl-c', true), '', 'Ctrl is not Cmd on a Mac');
  assert.equal(fieldRemark('Mod-Shift-c', false), '');
  assert.equal(fieldRemark('Mod-p', false), '');
  assert.equal(fieldRemark('c', false), '');
});

test('a pressed key is written so that it means the same on another machine', () => {
  assert.equal(portableKey('Ctrl-Shift-p', false), 'Mod-Shift-p');
  assert.equal(portableKey('Shift-Meta-p', true), 'Mod-Shift-p');
  assert.equal(portableKey('Ctrl-p', true), 'Ctrl-p', 'Ctrl on a Mac is not the main modifier');
  assert.equal(portableKey('Ctrl-Alt-n', false), 'Mod-Alt-n');
  assert.equal(portableKey('Alt-ArrowUp', false), 'Alt-ArrowUp');
  assert.equal(portableKey('F8', false), 'F8');
  assert.equal(portableKey('Ctrl--', false), 'Mod--');
  assert.equal(portableKey('nonsense', false), '');
  // What a key event is called here is what the written key is read as again.
  for (const mac of [false, true]) {
    for (const pressed of ['Ctrl-Shift-p', 'Alt-Meta-n', 'Ctrl-Alt-Shift-Meta-x', 'Shift-F3']) {
      assert.equal(normalizeKey(portableKey(pressed, mac), mac), normalizeKey(pressed, mac), `${pressed} ${mac}`);
    }
  }
  assert.deepEqual(splitKeys('  Mod-k   F2 '), ['Mod-k', 'F2']);
  assert.deepEqual(splitKeys(''), []);
  assert.deepEqual(splitKeys(undefined), []);
});

test('a command comes with keys, and a person can give it others or none', () => {
  const commands = createCommands({ mac: false });
  const ran = [];
  commands.register({ id: 'new', title: 'New', keys: ['Mod-Alt-n'], run: () => ran.push('new') });
  commands.register({ id: 'print', title: 'Print', keys: ['Mod-p'], run: () => ran.push('print') });
  commands.register({ id: 'compile', title: 'Compile', keys: ['Mod-Enter', 'Mod-s'], run: () => ran.push('compile') });
  commands.register({ id: 'bare', title: 'Bare', run: () => ran.push('bare') });
  const heard = [];
  const stop = commands.onBindings(() => heard.push(commands.hint('print')));

  assert.deepEqual(commands.keys('compile'), ['Mod-Enter', 'Mod-s']);
  assert.deepEqual(commands.defaults('compile'), ['Mod-Enter', 'Mod-s']);
  assert.equal(commands.hint('compile'), 'Ctrl+Enter', 'the first of its keys');
  assert.equal(commands.owner('Ctrl-s'), 'compile');
  assert.equal(commands.owner('Mod-s'), 'compile');
  assert.equal(commands.owner('Mod-q'), null);
  assert.deepEqual(commands.keys('nothing'), []);

  commands.bind({ print: 'Mod-Shift-p F2', bare: 'Mod-b', new: '' });
  assert.deepEqual(heard, ['Ctrl+Shift+P']);
  assert.deepEqual(commands.keys('print'), ['Mod-Shift-p', 'F2']);
  assert.deepEqual(commands.defaults('print'), ['Mod-p'], 'what it came with is not forgotten');
  assert.deepEqual(commands.keys('new'), []);
  assert.equal(commands.hint('new'), '');
  assert.equal(commands.handle(press('KeyP', 'p', { ctrlKey: true })), false, 'the key it had is no longer its key');
  assert.equal(commands.handle(press('KeyP', 'P', { ctrlKey: true, shiftKey: true })), true);
  assert.equal(commands.handle(press('F2', 'F2')), true);
  assert.equal(commands.handle(press('KeyB', 'b', { ctrlKey: true })), true);
  assert.equal(commands.handle(press('KeyN', 'n', { ctrlKey: true, altKey: true })), false);
  assert.deepEqual(ran, ['print', 'print', 'bare']);

  // Back to what they came with.
  commands.bind({});
  assert.equal(commands.hint('print'), 'Ctrl+P');
  assert.equal(commands.handle(press('KeyN', 'n', { ctrlKey: true, altKey: true })), true);
  stop();
  commands.bind({ print: 'F9' });
  assert.equal(heard.length, 2, 'a listener that was removed hears no more');
  // A row that names no command, and a key that cannot be one, change nothing.
  commands.bind({ nothing: 'Mod-k', print: 'p Mod-Shift-p nonsense' });
  assert.deepEqual(commands.keys('print'), ['Mod-Shift-p']);
  assert.equal(commands.owner('Mod-k'), null);
});

test('where two commands name one key, the one a person gave it to has it', () => {
  const commands = createCommands({ mac: false });
  const ran = [];
  commands.register({ id: 'first', title: 'First', keys: ['Mod-k'], run: () => ran.push('first') });
  commands.register({ id: 'second', title: 'Second', keys: ['Mod-k', 'Mod-j'], run: () => ran.push('second') });
  commands.register({ id: 'third', title: 'Third', keys: ['Mod-l'], run: () => ran.push('third') });
  // As they come: the one that was registered first.
  assert.equal(commands.owner('Mod-k'), 'first');
  assert.equal(commands.hint('second'), 'Ctrl+J', 'the key it does have');
  assert.deepEqual(commands.keys('second'), ['Mod-k', 'Mod-j'], 'what it is to have is not what it has');
  assert.deepEqual(commands.bindings('app'), [['Mod-k', 'first'], ['Mod-j', 'second'], ['Mod-l', 'third']]);

  // Given by a person, a key leaves the command that only came with it.
  commands.bind({ third: 'Mod-k' });
  assert.equal(commands.owner('Mod-k'), 'third');
  assert.equal(commands.hint('first'), '');
  assert.equal(commands.handle(press('KeyK', 'k', { ctrlKey: true })), true);
  assert.deepEqual(ran, ['third']);
  assert.equal(commands.owner('Mod-l'), null, 'and what it came with is no longer its own');

  // Given to two: the first of them.
  commands.bind({ third: 'Mod-k', second: 'Mod-k' });
  assert.equal(commands.owner('Mod-k'), 'second');
  // One key written twice for one command is one key.
  commands.bind({ third: 'Mod-m Ctrl-m' });
  assert.deepEqual(commands.bindings('app').filter(([, id]) => id === 'third'), [['Mod-m', 'third']]);
});

test('the editor\u2019s commands have their keys in the same table, and are the editor\u2019s to run', () => {
  const commands = createCommands({ mac: false });
  const ran = [];
  commands.register({ id: 'print', title: 'Print', keys: ['Mod-p'], run: () => ran.push('print') });
  commands.register({ id: 'editor.comment', title: 'Comment', scope: 'editor', keys: ['Mod-/'], run: () => ran.push('comment') });
  commands.register({ id: 'editor.fold', title: 'Fold', scope: 'editor', keys: ['Ctrl-Shift-['], mac: ['Meta-Alt-['], run: () => ran.push('fold') });
  assert.equal(commands.get('print').scope, 'app');
  assert.deepEqual(commands.bindings('editor'), [['Mod-/', 'editor.comment'], ['Ctrl-Shift-[', 'editor.fold']]);
  assert.deepEqual(commands.bindings('app'), [['Mod-p', 'print']]);

  // Its key is not handled here: the editor sees it, where the text is.
  const slash = press('Slash', '/', { ctrlKey: true });
  assert.equal(commands.handle(slash), false);
  assert.equal(slash.prevented, false);
  assert.deepEqual(ran, []);
  // By its id it runs like any other: that is how the palette runs it.
  assert.equal(commands.run('editor.comment'), true);
  assert.deepEqual(ran, ['comment']);

  // A key of the application's given to the editor is the editor's from then on, and the other way round.
  commands.bind({ 'editor.comment': 'Mod-p' });
  assert.equal(commands.handle(press('KeyP', 'p', { ctrlKey: true })), false);
  assert.deepEqual(commands.bindings('editor')[0], ['Mod-p', 'editor.comment']);
  assert.deepEqual(commands.bindings('app'), []);
  commands.bind({ print: 'Mod-/' });
  assert.equal(commands.handle(press('Slash', '/', { ctrlKey: true })), true);
  assert.deepEqual(commands.bindings('editor'), [['Ctrl-Shift-[', 'editor.fold']]);

  // On a Mac a command comes with the keys a Mac has for it.
  const mac = createCommands({ mac: true });
  mac.register({ id: 'editor.fold', title: 'Fold', scope: 'editor', keys: ['Ctrl-Shift-['], mac: ['Meta-Alt-['], run() {} });
  assert.deepEqual(mac.defaults('editor.fold'), ['Meta-Alt-[']);
  assert.equal(mac.hint('editor.fold'), '\u2325\u2318[');
  assert.throws(() => mac.register({ id: 'bad', title: 'Bad', keys: ['p'], run() {} }), /bad: p: a key that types/);
});
