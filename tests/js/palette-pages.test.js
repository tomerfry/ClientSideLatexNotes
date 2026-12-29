/* What the palette lists: commands, notes, headings, themes, settings, lessons. */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { COMMANDS } from '../../src/app/command-list.js';
import { createCommands } from '../../src/app/commands.js';
import {
  commandsPage, createRecent, helpPage, lessonsPage, notesPage, outlineLabel, outlinePage, settingsPage, themesPage,
} from '../../src/app/palette-pages.js';
import { THEMES } from '../../src/app/themes.js';
import { SCHEMA } from '../../src/core/settings-schema.js';
import { Settings } from '../../src/core/settings.js';
import { createCourse } from '../../src/lessons/course.js';
import { createProgress } from '../../src/lessons/progress.js';
import { Library } from '../../src/notes/library.js';
import { MemoryStore } from '../../src/notes/store.js';

const labels = (items) => items.map((item) => item.label);

function memory(initial = {}) {
  const kept = new Map(Object.entries(initial));
  return {
    getItem: (key) => (kept.has(key) ? kept.get(key) : null),
    setItem: (key, value) => kept.set(key, String(value)),
    removeItem: (key) => kept.delete(key),
    kept,
  };
}

test('the commands that were run last are kept, the latest first, and not twice', () => {
  const storage = memory();
  const recent = createRecent({ storage, limit: 3 });
  assert.deepEqual(recent.list(), []);
  recent.add('a');
  recent.add('b');
  recent.add('a');
  assert.deepEqual(recent.list(), ['a', 'b']);
  recent.add('c');
  recent.add('d');
  assert.deepEqual(recent.list(), ['d', 'c', 'a']);
  // They are there on the next visit.
  assert.deepEqual(createRecent({ storage, limit: 3 }).list(), ['d', 'c', 'a']);
  // What cannot be read, or is something else, is none.
  assert.deepEqual(createRecent({ storage: memory({ 'lemma.recent': '{' }) }).list(), []);
  assert.deepEqual(createRecent({ storage: memory({ 'lemma.recent': '{"a":1}' }) }).list(), []);
  assert.deepEqual(createRecent({ storage: memory({ 'lemma.recent': '["a",7,null,"b"]' }) }).list(), ['a', 'b']);
  // Without a place to keep them, and with one that refuses, they last as long as the page.
  const none = createRecent();
  none.add('a');
  assert.deepEqual(none.list(), ['a']);
  const full = createRecent({ storage: { getItem: () => null, setItem() { throw new Error('full'); } } });
  full.add('a');
  assert.deepEqual(full.list(), ['a']);
});

function registry(ran = []) {
  const commands = createCommands({ mac: false });
  for (const command of COMMANDS) commands.register({ ...command, run: () => ran.push(command.id) });
  return commands;
}

test('every command is listed under its group, and the ones run lately first', () => {
  const ran = [];
  const commands = registry(ran);
  const recent = createRecent();
  const page = commandsPage({ commands, recent });
  assert.equal(page.prefix, '>');

  const all = page.find('');
  assert.equal(all.length, COMMANDS.length - 1, 'all but the one that opens this list');
  assert.ok(!all.some((item) => item.id === 'palette.commands'));
  assert.equal(all[0].heading, 'Go to');
  assert.equal(all.find((item) => item.id === 'note.print').hint, 'Ctrl+P');
  assert.equal(all.find((item) => item.id === 'note.duplicate').hint, '');
  assert.equal(new Set(all.map((item) => item.id)).size, all.length, 'an item has an id of its own');

  // Choosing one runs it, and remembers it.
  all.find((item) => item.id === 'note.print').run();
  all.find((item) => item.id === 'editor.comment').run();
  assert.deepEqual(ran, ['note.print', 'editor.comment']);
  const again = page.find('  ');
  assert.deepEqual(again.slice(0, 2).map((item) => [item.heading, item.label]), [
    ['Used lately', 'Comment the lines out, or in again'], ['Used lately', 'Print, or save as PDF'],
  ]);
  assert.equal(again.length, all.length + 2, 'and it is in its group as well');
  assert.equal(new Set(again.map((item) => item.id)).size, again.length);
  again[1].run();
  assert.deepEqual(ran, ['note.print', 'editor.comment', 'note.print']);
  assert.equal(page.find('')[0].label, 'Print, or save as PDF');

  // A command that is no more is not listed as run lately.
  recent.add('gone');
  assert.ok(!page.find('').some((item) => item.id === 'lately:gone'));
});

test('a command is found by a few letters of its name, or by its group', () => {
  const commands = registry();
  const page = commandsPage({ commands, recent: createRecent() });
  const found = page.find('new note');
  assert.equal(found[0].label, 'New note');
  assert.deepEqual(found[0].ranges, [[0, 3], [4, 8]]);
  assert.equal(found[0].detail, 'This note');
  assert.equal(found[0].heading, undefined, 'what is found is in the order it was found in');
  assert.equal(page.find('prin')[0].label, 'Print, or save as PDF');
  assert.equal(page.find('every fold')[0].label, 'Fold everything');
  assert.equal(page.find('theme')[0].label, 'Choose a theme\u2026');
  assert.deepEqual(page.find('zzzz'), []);
  // By what the same thing is called elsewhere: the layout's buttons say "Editor only" and "Preview only".
  assert.deepEqual(labels(page.find('preview')).slice(0, 2).sort(), ['Show the note only', 'Show the source and the note']);
  assert.ok(labels(page.find('editor')).includes('Show the source only'));
  assert.ok(labels(page.find('layout')).includes('Show the source and the note'));
  assert.equal(page.find('restart')[0].label, 'Start the Python engine again');
  assert.deepEqual(labels(page.find('export')).sort(), ['Download all notes (.zip)', 'Download this note (.tex)', 'Print, or save as PDF']);
  assert.equal(page.find('export')[0].ranges, undefined, 'nothing of its name was typed, so nothing of it is marked');
  // A name that has the word comes first; then those found by another word; then letters scattered in a name.
  assert.equal(page.find('set')[0].label, 'Settings');
  assert.equal(page.find('tab')[0].label, 'Let Tab leave the source, or indent again');
  const deleting = labels(page.find('delete'));
  assert.equal(deleting[0], 'Delete the line');
  assert.ok(deleting.indexOf('Move this note to the trash') > 0, 'by another word, after the name that says it');
  assert.equal(new Set(deleting).size, deleting.length, 'none twice');
  // A word of the name together with a word it is also found by: each alone finds it, and so do the two.
  for (const [typed, label] of [
    ['toggle sidebar', 'Show or hide the sidebar'], ['restart engine', 'Start the Python engine again'], ['export pdf', 'Print, or save as PDF'],
    ['dark theme', 'Choose a theme\u2026'], ['toggle comment', 'Comment the lines out, or in again'], ['show preview', 'Show the note only'],
    ['change shortcuts', 'Change the keys\u2026'], ['themes', 'Choose a theme\u2026'], ['side tog', 'Show or hide the sidebar'],
  ]) assert.ok(labels(page.find(typed)).includes(label), `${typed}: ${labels(page.find(typed)).join(' | ')}`);
  // What of the name was typed is marked, and what was found by another word is not.
  assert.deepEqual(page.find('toggle sidebar').find((item) => item.label === 'Show or hide the sidebar').ranges, [[17, 24]]);
  // The words begin with what was typed: "set" is not the "typeset" that compiling is also called.
  assert.ok(!labels(page.find('set')).includes('Compile now'));
  assert.ok(labels(page.find('typeset')).includes('Compile now'));
  assert.ok(labels(page.find('type')).includes('Compile now'));
  assert.deepEqual(labels(page.find('toggle zzz')), []);
  // So for every command: any word of its name with any word it is also found by, in either order.
  const split = (text) => String(text ?? '').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  let pairs = 0;
  for (const command of COMMANDS.filter((one) => one.id !== 'palette.commands')) {
    for (const inName of split(command.title)) {
      for (const other of split(`${command.words ?? ''} ${command.group}`)) {
        for (const typed of [`${other} ${inName}`, `${inName} ${other}`]) {
          assert.ok(page.find(typed).some((item) => item.id === command.id), `"${typed}" finds ${command.title}`);
          pairs += 1;
        }
      }
    }
  }
  assert.ok(pairs > 300, `${pairs} pairs`);
  // By its group, after the ones that have the letters in their names.
  const folding = page.find('folding');
  assert.deepEqual(labels(folding).sort(), ['Fold everything', 'Fold what the cursor is in', 'Unfold everything', 'Unfold what the cursor is in']);
  // The key it has now is the one that is shown.
  commands.bind({ 'note.print': 'Mod-Alt-p' });
  assert.equal(page.find('print')[0].hint, 'Ctrl+Alt+P');
  // A command that cannot run just now is not offered.
  const some = createCommands({ mac: false });
  let can = false;
  some.register({ id: 'a', title: 'Empty the trash', group: 'All notes', run() {}, enabled: () => can });
  some.register({ id: 'b', title: 'Empty words', group: 'All notes', run() {} });
  const listed = commandsPage({ commands: some, recent: createRecent() });
  assert.deepEqual(labels(listed.find('empty')), ['Empty words']);
  can = true;
  assert.deepEqual(labels(listed.find('empty')).sort(), ['Empty the trash', 'Empty words']);
});

async function shelf() {
  let now = 1_000_000;
  const library = new Library({ store: new MemoryStore(), now: () => now });
  await library.ready;
  const make = (title, text, extra = {}) => {
    now += 60_000;
    const note = library.create({ text, ...extra });
    library.setTitle(note.id, title);
    return library.get(note.id);
  };
  return { library, make, clock: () => now };
}

test('a note is found by its name, and from two letters on by what is written in it', async () => {
  const { library, make, clock } = await shelf();
  const groups = make('Group theory', '\\section{Subgroups}\nA subgroup of index two is normal.');
  const basel = make('Basel problem', 'The sum of inverse squares, by a group of terms.');
  const hebrew = make('\u05d7\u05d1\u05d5\u05e8\u05d5\u05ea', '\u05d7\u05d1\u05d5\u05e8\u05d4 \u05d4\u05d9\u05d0 \u05e7\u05d1\u05d5\u05e6\u05d4');
  const settings = new Settings({ schema: SCHEMA });
  const opened = [];
  let current = basel.id;
  const page = notesPage({ library, settings, current: () => current, open: (id) => opened.push(id), now: clock });
  assert.equal(page.prefix, '');

  // With nothing typed: all of them, as the list has them (the one written in last first).
  const all = page.find('');
  assert.deepEqual(labels(all), ['\u05d7\u05d1\u05d5\u05e8\u05d5\u05ea', 'Basel problem', 'Group theory']);
  assert.equal(all[1].detail, 'open now');
  assert.match(all[2].detail, /ago|just now/);
  assert.equal(all[0].dir, 'auto', 'a name is written in its own direction');
  all[2].run();
  assert.deepEqual(opened, [groups.id]);

  // By name first, then by text.
  const found = page.find('group');
  assert.deepEqual(labels(found), ['Group theory', 'Basel problem']);
  // A name that only has the letters somewhere comes after a note that says the word: "prob" is
  // in the text of the first, and its letters are scattered through the name of another.
  const scattered = make('Proper orbits', 'Nothing of the kind.');
  const says = make('Measure', 'A probability space.');
  assert.deepEqual(labels(page.find('prob')), ['Basel problem', 'Measure', 'Proper orbits']);
  library.trash(scattered.id);
  library.trash(says.id);
  assert.deepEqual(found[0].ranges, [[0, 5]]);
  assert.match(found[1].detail, /by a group of terms/);
  assert.equal(found[1].ranges, undefined);
  assert.deepEqual(labels(page.find('bsl')), ['Basel problem']);
  assert.deepEqual(labels(page.find('\u05d7\u05d1')), ['\u05d7\u05d1\u05d5\u05e8\u05d5\u05ea']);
  assert.deepEqual(labels(page.find('\u05e7\u05d1\u05d5\u05e6\u05d4')), ['\u05d7\u05d1\u05d5\u05e8\u05d5\u05ea'], 'by a word of its text');
  // One letter is looked for in names only: every note has an "e" somewhere.
  assert.deepEqual(labels(page.find('y')), ['Group theory']);
  assert.deepEqual(page.find('zzzz'), []);

  // A pinned note is marked, and a note in the trash is not offered.
  library.pin(groups.id);
  assert.equal(page.find('group')[0].icon, 'pin');
  library.trash(hebrew.id);
  current = groups.id;
  assert.deepEqual(labels(page.find('')), ['Group theory', 'Basel problem']);
  assert.equal(page.find('')[0].detail, 'open now');
});

const OUTLINE = [
  { kind: 'section', level: 1, number: '1', title: 'Groups', id: 'sec-1', pos: 10, line: 2 },
  { kind: 'theorem', level: 9, number: '1.1', title: 'Theorem 1.1 (Lagrange)', id: 'thm-1', pos: 40, line: 4 },
  { kind: 'section', level: 2, number: '1.1', title: 'Subgroups', id: 'sec-2', pos: 90, line: 9 },
  { kind: 'theorem', level: 9, number: '1.2', title: 'Lemma 1.2', id: 'thm-2', pos: 120, line: 12 },
  { kind: 'section', level: 1, number: '', title: '', id: 'sec-3', pos: 200, line: 20 },
];

test('the headings of the note are listed as the note has them, and found by their letters', () => {
  const went = [];
  let outline = OUTLINE;
  const page = outlinePage({ outline: () => outline, dir: () => 'rtl', go: (entry) => went.push(entry.id) });
  assert.equal(page.prefix, '@');
  const all = page.find('');
  assert.deepEqual(labels(all), ['1 Groups', 'Theorem 1.1 (Lagrange)', '1.1 Subgroups', 'Lemma 1.2', 'Untitled section']);
  assert.deepEqual(all.map((item) => item.depth), [0, 1, 1, 2, 0], 'a theorem stands under its heading');
  assert.deepEqual(all.map((item) => item.detail), ['line 2', 'line 4', 'line 9', 'line 12', 'line 20']);
  assert.ok(all.every((item) => item.dir === 'rtl'), 'in the direction the note is written in');
  assert.equal(new Set(all.map((item) => item.id)).size, all.length);
  all[2].run();
  assert.deepEqual(went, ['sec-2']);

  const found = page.find('lagr');
  assert.deepEqual(labels(found), ['Theorem 1.1 (Lagrange)']);
  assert.equal(found[0].depth, 0, 'found, it stands by itself');
  assert.deepEqual(found[0].ranges, [[13, 17]]);
  assert.deepEqual(labels(page.find('1.1')), ['1.1 Subgroups', 'Theorem 1.1 (Lagrange)']);
  assert.equal(page.empty, 'No heading is called that.');

  // The line can be asked of the editor, where the text has moved since.
  const moved = outlinePage({ outline: () => OUTLINE, lineOf: (entry) => entry.line + 3, go() {} });
  assert.equal(moved.find('')[0].detail, 'line 5');
  assert.equal(moved.find('')[0].dir, 'ltr');

  // A note that begins below \section has its topmost headings at the edge.
  outline = [{ kind: 'section', level: 3, number: '', title: 'Only', id: 'a', pos: 0, line: 1 }];
  assert.deepEqual(page.find('').map((item) => item.depth), [0]);
  outline = [];
  assert.deepEqual(page.find(''), []);
  assert.match(page.empty, /no headings yet/);

  assert.equal(outlineLabel({ kind: 'theorem', title: '' }), 'Theorem');
  assert.equal(outlineLabel({ kind: 'section', number: '2', title: '' }), '2 Untitled section');
});

test('a theme is shown when it is come to, set when it is chosen, and taken off when it is not', () => {
  const settings = new Settings({ schema: SCHEMA });
  const tried = [];
  const appearance = { tryTheme: (id) => tried.push(id) };
  let dark = true;
  const page = themesPage({ settings, appearance, prefersDark: () => dark });
  assert.equal(page.prefix, null, 'come to from a command, not by a character');
  assert.equal(page.first(), settings.get('appearance.theme'));

  const all = page.find('');
  assert.equal(all.length, THEMES.length + 1);
  assert.deepEqual(labels(all).slice(0, THEMES.length), THEMES.map((theme) => theme.name));
  const chosen = all.find((item) => item.id === settings.get('appearance.theme'));
  assert.equal(chosen.icon, 'check');
  assert.equal(all.filter((item) => item.icon === 'check').length, 1);
  assert.ok(all.every((item) => item.detail));

  const monokai = page.find('mono')[0];
  assert.equal(monokai.label, 'Monokai');
  monokai.preview();
  assert.deepEqual(tried, ['monokai']);
  assert.notEqual(settings.get('appearance.theme'), 'monokai', 'looking at it does not choose it');
  page.leave();
  assert.deepEqual(tried, ['monokai', null]);
  monokai.run();
  assert.equal(settings.get('appearance.theme'), 'monokai');
  assert.equal(page.find('').find((item) => item.icon === 'check').id, 'monokai');

  // "Match the system" shows the theme the system would get just now.
  const system = all[all.length - 1];
  assert.equal(system.label, 'Match the system');
  system.preview();
  assert.equal(tried.at(-1), settings.get('appearance.themeDark'));
  dark = false;
  const light = page.find('system')[0];
  light.preview();
  assert.equal(tried.at(-1), settings.get('appearance.themeLight'));
  assert.match(light.detail, /just now$/);
  light.run();
  assert.equal(settings.get('appearance.theme'), 'auto');
});

test('a setting is found by its name or by what it does, and says what it is set to', () => {
  const settings = new Settings({ schema: SCHEMA });
  const opened = [];
  const page = settingsPage({ settings, open: (key) => opened.push(key) });
  const all = page.find('');
  assert.equal(all.length, SCHEMA.length);
  assert.equal(all[0].heading, SCHEMA[0].category);

  const size = page.find('font size')[0];
  assert.equal(size.id, 'editor.fontSize');
  assert.match(size.detail, /^Editor \u00b7 \d+ px$/);
  size.run();
  assert.deepEqual(opened, ['editor.fontSize']);
  settings.set('editor.lineNumbers', false);
  assert.match(page.find('line numbers').find((item) => item.id === 'editor.lineNumbers').detail, /\u00b7 off$/);
  // By one of its choices, before the settings that have a v, an i and an m somewhere in their names.
  const byWords = page.find('vim');
  assert.equal(byWords[0].id, 'editor.keymap');
  assert.equal(byWords[0].ranges, undefined);
  assert.ok(byWords.length > 1 && byWords.slice(1).every((item) => item.ranges), 'those come after, with their letters marked');
  // A command's name leads to the keys.
  assert.ok(page.find('comment the lines').some((item) => item.id === 'keys.bindings'));
  // A table says where it is, not all that is in it.
  assert.equal(page.find('keys of the commands')[0].detail, 'Keys');
  assert.deepEqual(page.find('zzzzzz'), []);
});

test('what can be typed is listed, and leads to its page', () => {
  const went = [];
  const pages = [
    { id: 'notes', prefix: '', name: 'Notes' },
    { id: 'commands', prefix: '>', name: 'Commands' },
    { id: 'outline', prefix: '@', name: 'Headings of this note' },
    { id: 'themes', prefix: null, name: 'Theme' },
  ];
  const help = helpPage({ pages: () => [...pages, help], go: (id) => went.push(id), hint: (id) => ({ notes: 'Ctrl+O', themes: 'Ctrl+Alt+T' })[id] ?? '' });
  assert.equal(help.prefix, '?');
  const all = help.find('');
  assert.deepEqual(all.map((item) => [item.label, item.detail, item.hint]), [
    ['Notes', 'type a name, or words of the text', 'Ctrl+O'], ['Commands', 'begin with >', ''],
    ['Headings of this note', 'begin with @', ''], ['Theme', 'from the commands', 'Ctrl+Alt+T'],
  ]);
  assert.deepEqual(helpPage({ pages: () => pages, go() {} }).find('').map((item) => item.hint), ['', '', '', ''], 'without keys to name');
  assert.ok(all.every((item) => item.stays), 'choosing one stays in the palette');
  all[1].run();
  assert.deepEqual(went, ['commands']);
  assert.deepEqual(labels(help.find('head')), ['Headings of this note']);
});

test('the lessons are listed in the order of the course once they are fetched, and found by what they teach', async () => {
  const lesson = (title, about) => `%! title ${title}\n%! about ${about}\nWords.\n%! goal G\n%! want x\n%! solution\nx\n`;
  const index = {
    title: 'A course',
    chapters: [
      { id: 'one', title: 'Formulas', lessons: ['frac', 'roots'] },
      { id: 'two', title: 'Structure', lessons: ['lists'] },
    ],
  };
  const files = { frac: lesson('Fractions with `\\frac`', 'One thing over another: $a/b$.'), roots: lesson('Roots', 'A radical sign.'), lists: lesson('Lists', 'Items, bulleted or numbered.') };
  const progress = createProgress({ storage: memory() });
  let course = null;
  let fetched = 0;
  let fails = true;
  const opened = [];
  const page = lessonsPage({
    course: () => course,
    load: async () => {
      fetched += 1;
      await null;           // as a fetch does: not there at once
      if (fails) throw new Error('offline');
      course = createCourse(index, files);
      return course;
    },
    progress,
    open: (id) => opened.push(id),
  });

  // Not fetched yet: nothing to list, and the page says why. When the fetching fails it says that.
  assert.deepEqual([page.find(''), page.first(), page.empty], [[], null, 'Fetching the lessons\u2026']);
  await page.ready();
  assert.deepEqual([fetched, page.find(''), page.empty], [1, [], 'The lessons could not be loaded. Are you online?']);
  // Shown again, it tries again.
  fails = false;
  const waiting = page.ready();
  assert.equal(page.empty, 'Fetching the lessons\u2026');
  await waiting;
  assert.equal(page.ready(), null, 'there is nothing to wait for any more');
  assert.equal(fetched, 2);

  // All of them, under their chapters, named without the marks of code and formulas.
  const all = page.find('');
  assert.deepEqual(all.map((item) => [item.id, item.label, item.heading, item.icon]), [
    ['frac', 'Fractions with \\frac', 'Formulas', 'blank'],
    ['roots', 'Roots', 'Formulas', 'blank'],
    ['lists', 'Lists', 'Structure', 'blank'],
  ]);
  assert.equal(all[0].detail, 'One thing over another: a/b.');
  assert.equal(page.empty, 'No lesson is called that.');
  // The one to begin on is the one to go on with; a solved one has its tick.
  assert.equal(page.first(), 'frac');
  progress.solve('frac');
  progress.last = 'frac';
  assert.equal(page.first(), 'roots');
  assert.deepEqual(page.find('').map((item) => item.icon), ['check', 'blank', 'blank']);
  progress.solve('roots');
  progress.solve('lists');
  assert.equal(page.first(), null, 'every one is solved: the list begins at its top');

  // By its name first, then by what it teaches or by its chapter.
  assert.deepEqual(labels(page.find('root')), ['Roots']);
  assert.deepEqual(page.find('root')[0].ranges, [[0, 4]]);
  assert.deepEqual(labels(page.find('radical')), ['Roots']);
  assert.deepEqual(labels(page.find('bulleted')), ['Lists']);
  assert.deepEqual(labels(page.find('formulas')), ['Fractions with \\frac', 'Roots'], 'by the chapter');
  // A word of its name with a word of what it teaches, or of its chapter; and what of the name was typed is marked.
  assert.deepEqual(labels(page.find('roots radical')), ['Roots']);
  assert.deepEqual(page.find('roots radical')[0].ranges, [[0, 5]]);
  assert.deepEqual(labels(page.find('formulas fractions')), ['Fractions with \\frac']);
  assert.deepEqual(labels(page.find('numbered lists')), ['Lists']);
  // The words begin with what was typed: "rad" is the radical, "ical" is nothing.
  assert.deepEqual(labels(page.find('rad')), ['Roots']);
  assert.deepEqual(page.find('ical'), []);
  assert.deepEqual(page.find('roots zzz'), []);
  assert.deepEqual(page.find('zzz'), []);
  assert.equal(page.find('radical')[0].heading, undefined, 'what is found is not under chapters');
  // Choosing one opens it.
  page.find('lists')[0].run();
  assert.deepEqual(opened, ['lists']);
});
