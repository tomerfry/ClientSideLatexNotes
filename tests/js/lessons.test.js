/* The lessons, as far as they need neither the engine nor a page: the way
 * through the course, what is kept of what was done, the words said to a person. */

import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';

import { createCourse, headline, isLessonId, loadCourse } from '../../src/lessons/course.js';
import { MAX_DRAFT, PROGRESS_KEY, createProgress } from '../../src/lessons/progress.js';
import { richParts, richText } from '../../src/lessons/rich.js';
import { courseView, lessonOptions, lessonRoute, nextHint, routeOf, taskView } from '../../src/lessons/task.js';
import { SCHEMA } from '../../src/core/settings-schema.js';

const LESSONS = new URL('../../lessons/', import.meta.url);

function memory(initial = {}) {
  const kept = new Map(Object.entries(initial));
  return {
    getItem: (key) => (kept.has(key) ? kept.get(key) : null),
    setItem(key, value) {
      if (this.full) throw new Error('QuotaExceededError');
      kept.set(key, String(value));
    },
    full: false,        // set: nothing more goes in, and what is in can still be read
    kept,
  };
}

const lesson = (title, about = '') => `%! title ${title}\n${about ? `%! about ${about}\n` : ''}Words.\n%! goal G\n%! want x\n%! solution\nx\n`;
const INDEX = {
  title: 'A course',
  about: 'What it is about.',
  chapters: [
    { id: 'one', title: 'One', about: 'The first.', lessons: ['a', 'b'] },
    { id: 'two', title: 'Two', about: 'The second.', lessons: ['c'] },
  ],
};
const FILES = { a: lesson('Alpha', 'The first letter.'), b: lesson('Beta'), c: lesson('Gamma') };

/* ── the course ───────────────────────────────────────────── */

test('what a lesson is called is in the first lines of its file', () => {
  assert.deepEqual(headline('%! title  Fractions and roots \n%! about One thing over another.\nText.'), { title: 'Fractions and roots', about: 'One thing over another.' });
  // As the engine reads them: wherever the line is, with or without a space after the mark.
  assert.deepEqual(headline('Text.\n%! about Later.\n%!title Glued'), { title: 'Glued', about: 'Later.' });
  assert.deepEqual(headline('%! titles Not this\n%! title\n'), { title: '', about: '' });
  assert.deepEqual(headline(''), { title: '', about: '' });
  // Only a line of its own says it: not a line of the guide that quotes one.
  assert.deepEqual(headline('A line reads %! title Not this.'), { title: '', about: '' });
});

test('the name of a lesson is small letters, digits and hyphens', () => {
  for (const id of ['a', 'first-words', 'x2']) assert.equal(isLessonId(id), true, id);
  for (const id of ['', 'A', '2x', 'a b', '../a', 'a/b', 'a.tex', 'x'.repeat(65), 7, null]) assert.equal(isLessonId(id), false, String(id));
});

test('a course knows its chapters, its lessons in order, and each by its name', () => {
  const course = createCourse(INDEX, FILES);
  assert.equal(course.title, 'A course');
  assert.equal(course.about, 'What it is about.');
  assert.deepEqual(course.order, ['a', 'b', 'c']);
  assert.deepEqual(course.chapters.map((chapter) => [chapter.id, chapter.title, chapter.lessons.map((entry) => entry.id)]), [['one', 'One', ['a', 'b']], ['two', 'Two', ['c']]]);
  assert.deepEqual(course.get('a'), { id: 'a', title: 'Alpha', about: 'The first letter.', number: 1 });
  assert.deepEqual(course.get('c'), { id: 'c', title: 'Gamma', about: '', number: 3 });
  assert.equal(course.get('nowhere'), null);
  assert.equal(course.has('b'), true);
  assert.equal(course.has('nowhere'), false);
  assert.deepEqual(course.files(), Object.entries(FILES));
  // Files may come as a Map as well.
  assert.deepEqual(createCourse(INDEX, new Map(Object.entries(FILES))).order, ['a', 'b', 'c']);
});

test('a lesson knows where it is: its chapter, and what comes before and after', () => {
  const course = createCourse(INDEX, FILES);
  const first = course.place('a');
  assert.deepEqual([first.chapter.id, first.index, first.count, first.number, first.total, first.previous, first.next], ['one', 0, 2, 1, 3, null, 'b']);
  const last = course.place('c');
  assert.deepEqual([last.chapter.id, last.index, last.count, last.number, last.total, last.previous, last.next], ['two', 0, 1, 3, 3, 'b', null]);
  assert.equal(course.place('nowhere'), null);
});

test('the lesson to go on with is the next one that is not done', () => {
  const course = createCourse(INDEX, FILES);
  const done = (...ids) => (id) => ids.includes(id);
  assert.equal(course.nextUp(done()), 'a');
  assert.equal(course.nextUp(done('a')), 'b');
  assert.equal(course.nextUp(done('b')), 'a');
  // After the one that was open last, if one there is left; else from the beginning.
  assert.equal(course.nextUp(done('b'), 'b'), 'c');
  assert.equal(course.nextUp(done('b', 'c'), 'b'), 'a');
  assert.equal(course.nextUp(done(), 'b'), 'b');
  assert.equal(course.nextUp(done(), 'nowhere'), 'a');
  assert.equal(course.nextUp(done('a', 'b', 'c'), 'b'), null);
});

test('a list that cannot be a course says what is wrong with it', () => {
  const broken = (index, files = FILES) => {
    try {
      createCourse(index, files);
    } catch (error) {
      return error.message;
    }
    return null;
  };
  assert.equal(broken(null), 'the list of lessons names no chapters');
  assert.equal(broken({ chapters: 'none' }), 'the list of lessons names no chapters');
  assert.equal(broken({ chapters: [] }), 'the list of lessons is empty');
  assert.equal(broken({ chapters: [{ id: 'One', lessons: ['a'] }] }), 'the list of lessons has a chapter that cannot be read');
  assert.equal(broken({ chapters: [{ id: 'one' }] }), 'the list of lessons has a chapter that cannot be read');
  assert.equal(broken({ chapters: [{ id: 'one', lessons: ['../a'] }] }), 'the chapter \u201cone\u201d names a lesson that cannot be one');
  assert.equal(broken({ chapters: [{ id: 'one', lessons: ['a', 'a'] }] }), 'the lesson \u201ca\u201d is listed twice');
  assert.equal(broken({ chapters: [{ id: 'one', lessons: ['a'] }, { id: 'two', lessons: ['a'] }] }), 'the lesson \u201ca\u201d is listed twice');
  assert.equal(broken({ chapters: [{ id: 'one', lessons: ['z'] }] }), 'the lesson \u201cz\u201d has no file');
  // A chapter or a lesson without a name of its own goes by its id.
  const bare = createCourse({ chapters: [{ id: 'one', lessons: ['a'] }] }, { a: 'No headline.' });
  assert.deepEqual([bare.title, bare.about, bare.chapters[0].title, bare.get('a').title], ['Lessons', '', 'one', 'a']);
});

test('the course is fetched: its list, then every lesson it names', async () => {
  const asked = [];
  const fetch = async (url) => {
    asked.push(`${url.pathname}${url.search}`);
    const name = url.pathname.split('/').pop();
    if (name === 'index.json') return { ok: true, text: async () => JSON.stringify(INDEX) };
    const id = name.replace(/\.tex$/, '');
    return id in FILES ? { ok: true, text: async () => FILES[id] } : { ok: false, status: 404 };
  };
  const course = await loadCourse({ base: new URL('https://example.org/app/lessons/'), cacheKey: 'abc', fetch });
  assert.deepEqual(course.order, ['a', 'b', 'c']);
  assert.deepEqual(asked, ['/app/lessons/index.json?v=abc', '/app/lessons/a.tex?v=abc', '/app/lessons/b.tex?v=abc', '/app/lessons/c.tex?v=abc']);
  asked.length = 0;
  await loadCourse({ base: new URL('https://example.org/app/lessons/'), fetch });
  assert.equal(asked[0], '/app/lessons/index.json');
});

test('a course that cannot be fetched says why, in words for a person', async () => {
  const base = new URL('https://example.org/lessons/');
  const failing = (fetch) => loadCourse({ base, fetch }).then(() => null, (error) => error.message);
  assert.equal(await failing(async () => { throw new TypeError('Failed to fetch'); }), 'The lessons could not be loaded (Failed to fetch). Are you online?');
  assert.equal(await failing(async () => ({ ok: false, status: 404 })), 'The lessons could not be loaded: index.json was not there (HTTP 404).');
  assert.equal(await failing(async () => ({ ok: true, text: async () => '{ not json' })), 'The list of lessons cannot be read.');
  assert.equal(await failing(async () => ({ ok: true, text: async () => '{"chapters":[]}' })), 'The lessons cannot be read: the list of lessons is empty.');
  const missing = async (url) => (url.pathname.endsWith('index.json')
    ? { ok: true, text: async () => JSON.stringify(INDEX) }
    : { ok: false, status: 500 });
  assert.equal(await failing(missing), 'The lessons could not be loaded: a.tex was not there (HTTP 500).');
  // A name that could lead out of the folder is never fetched: the list is refused.
  const asked = [];
  const sly = async (url) => {
    asked.push(url.pathname);
    return { ok: true, text: async () => JSON.stringify({ chapters: [{ id: 'one', lessons: ['../../secret'] }] }) };
  };
  assert.equal(await failing(sly), 'The lessons cannot be read: the chapter \u201cone\u201d names a lesson that cannot be one.');
  assert.deepEqual(asked, ['/lessons/index.json']);
});

test('the lessons that come with Lemma make a course', () => {
  const index = JSON.parse(readFileSync(new URL('index.json', LESSONS), 'utf8'));
  const files = new Map(readdirSync(LESSONS).filter((name) => name.endsWith('.tex')).map((name) => [name.slice(0, -4), readFileSync(new URL(name, LESSONS), 'utf8')]));
  const course = createCourse(index, files);
  assert.deepEqual([...course.order].sort(), [...files.keys()].sort());
  for (const id of course.order) {
    const entry = course.get(id);
    assert.notEqual(entry.title, id, `${id} has no title`);
    assert.notEqual(entry.about, '', `${id} does not say what it is about`);
    assert.equal(isLessonId(id), true);
  }
  assert.equal(new Set(course.order.map((id) => course.get(id).title)).size, course.order.length, 'two lessons are called the same');
});

/* ── what was done ────────────────────────────────────────── */

test('a lesson that was solved stays solved, with when and how', () => {
  const storage = memory();
  let time = 1000;
  const progress = createProgress({ storage, now: () => time });
  assert.equal(progress.isDone('a'), false);
  assert.equal(progress.get('a'), null);
  assert.equal(progress.solve('a'), true);
  assert.deepEqual(progress.get('a'), { at: 1000, helped: false, starred: false });
  time = 2000;
  assert.equal(progress.solve('a'), false, 'solved again as before: no news');
  assert.deepEqual(progress.get('a'), { at: 1000, helped: false, starred: false });
  assert.equal(progress.count(['a', 'b', 'c']), 1);
  // It is there on the next visit.
  assert.deepEqual(createProgress({ storage }).get('a'), { at: 1000, helped: false, starred: false });
});

test('solved with the answer shown, then without: it counts as done alone; the rest, once done, stays done', () => {
  const progress = createProgress({ storage: memory(), now: () => 5 });
  progress.solve('a', { helped: true });
  assert.deepEqual(progress.get('a'), { at: 5, helped: true, starred: false });
  assert.equal(progress.solve('a', { helped: true }), false);
  assert.equal(progress.solve('a', { helped: false, starred: true }), true);
  assert.deepEqual(progress.get('a'), { at: 5, helped: false, starred: true });
  // Not the other way round.
  assert.equal(progress.solve('a', { helped: true, starred: false }), false);
  assert.deepEqual(progress.get('a'), { at: 5, helped: false, starred: true });
});

test('what is written in a lesson is kept, to come back to', () => {
  const storage = memory();
  const progress = createProgress({ storage });
  assert.equal(progress.draft('a'), null);
  assert.equal(progress.keep('a', 'Some words.'), true);
  assert.equal(progress.draft('a'), 'Some words.');
  assert.equal(createProgress({ storage }).draft('a'), 'Some words.');
  progress.drop('a');
  assert.equal(progress.draft('a'), null);
  assert.equal(createProgress({ storage }).draft('a'), null);
  // What is too long for a lesson is not kept, and neither is what was kept of it before: an
  // older text is not what was written last, and the lesson would open with it.
  progress.keep('a', 'short');
  assert.equal(progress.keep('a', 'x'.repeat(MAX_DRAFT + 1)), false);
  assert.equal(progress.draft('a'), null);
  assert.equal(createProgress({ storage }).draft('a'), null);
  assert.equal(progress.keep('a', 'x'.repeat(MAX_DRAFT)), true);
  assert.equal(progress.keep('Not A Lesson', 'x'), false);
  assert.equal(progress.keep('a', 7), false);
  assert.equal(progress.draft('a'), 'x'.repeat(MAX_DRAFT), 'what is no text changes nothing');
});

test('a text that was written after a look at the answer is kept as that', () => {
  const storage = memory();
  const progress = createProgress({ storage });
  assert.equal(progress.sawAnswer('a'), false);
  progress.keep('a', 'copied', { helped: true });
  assert.equal(progress.sawAnswer('a'), true);
  assert.equal(createProgress({ storage }).sawAnswer('a'), true, 'on the next visit as well');
  assert.deepEqual(JSON.parse(storage.kept.get(PROGRESS_KEY)).seen, { a: true });
  // The same text kept again says nothing new, and what is typed on is still after that look.
  assert.equal(progress.keep('a', 'copied', { helped: true }), true);
  progress.keep('a', 'copied, and more', { helped: true });
  assert.equal(progress.sawAnswer('a'), true);
  // Begun again, and written alone: no look at the answer is in it.
  progress.drop('a');
  assert.equal(progress.sawAnswer('a'), false);
  progress.keep('a', 'my own');
  assert.equal(createProgress({ storage }).sawAnswer('a'), false);
  // Another tab's look at the answer comes with its text, and goes with it.
  const other = createProgress({ storage });
  other.keep('a', 'theirs', { helped: true });
  progress.reload();
  assert.deepEqual([progress.draft('a'), progress.sawAnswer('a')], ['theirs', true]);
  other.keep('a', 'theirs, alone now');
  progress.keep('b', 'something else');     // this tab writes, and has not heard of that yet
  assert.deepEqual([progress.draft('a'), progress.sawAnswer('a')], ['theirs, alone now', false]);
  // What is stored about a text that is not there is not taken.
  storage.setItem(PROGRESS_KEY, JSON.stringify({ drafts: { a: 'x' }, seen: { a: true, b: true, c: 'yes', 'Not A Lesson': true } }));
  progress.reload();
  assert.deepEqual(['a', 'b', 'c'].map((id) => progress.sawAnswer(id)), [true, false, false]);
});

test('the lesson that was open last is remembered', () => {
  const storage = memory();
  const progress = createProgress({ storage });
  assert.equal(progress.last, null);
  progress.last = 'b';
  assert.equal(createProgress({ storage }).last, 'b');
  progress.last = 'Not A Lesson';
  assert.equal(progress.last, 'b');
  progress.last = null;
  assert.equal(createProgress({ storage }).last, null);
});

test('two tabs in the lessons do not undo each other', () => {
  const storage = memory();
  const here = createProgress({ storage, now: () => 10 });
  const there = createProgress({ storage, now: () => 20 });
  here.solve('a');
  there.keep('b', 'written there');       // this tab has not heard of what the other did
  assert.equal(createProgress({ storage }).isDone('a'), true, 'what the other tab solved is still solved');
  here.keep('c', 'written here');
  const stored = createProgress({ storage });
  assert.equal(stored.draft('b'), 'written there');
  assert.equal(stored.draft('c'), 'written here');
  // Each learns of the other when it is told that the storage changed.
  there.reload();
  assert.equal(there.isDone('a'), true);
  assert.equal(there.draft('c'), 'written here');
  // Both solved the same lesson: it was solved when it first was, and alone if either did it alone.
  here.solve('d', { helped: true });
  there.solve('d', { starred: true });
  assert.deepEqual(createProgress({ storage }).get('d'), { at: 10, helped: false, starred: true });
  // A draft dropped here is not brought back by what is stored.
  there.keep('e', 'one');
  here.reload();
  here.drop('e');
  assert.equal(createProgress({ storage }).draft('e'), null);
});

test('everything can be forgotten', () => {
  const storage = memory();
  const progress = createProgress({ storage });
  const other = createProgress({ storage });
  progress.solve('a');
  progress.keep('a', 'text');
  progress.last = 'a';
  let told = 0;
  progress.onChange(() => { told += 1; });
  progress.reset();
  assert.equal(told, 1);
  assert.deepEqual([progress.isDone('a'), progress.draft('a'), progress.last], [false, null, null]);
  assert.deepEqual(JSON.parse(storage.kept.get(PROGRESS_KEY)), { done: {}, drafts: {}, seen: {}, last: null });
  other.reload();
  assert.equal(other.isDone('a'), false);
});

test('those who listen are told when a lesson is solved, and when another tab wrote', () => {
  const progress = createProgress({ storage: memory() });
  const told = [];
  const stop = progress.onChange((why) => { told.push(why); });
  progress.solve('a');
  progress.solve('a');
  progress.keep('a', 'a draft is no news for the map');
  progress.reload();
  assert.deepEqual(told, ['solved', 'read']);
  progress.reset();
  assert.deepEqual(told, ['solved', 'read', 'forgotten']);
  stop();
  progress.solve('b');
  assert.equal(told.length, 3);
});

test('what is stored and cannot be read is left out, and the rest is taken', () => {
  const stored = (value) => createProgress({ storage: memory({ [PROGRESS_KEY]: typeof value === 'string' ? value : JSON.stringify(value) }) });
  for (const nonsense of ['{ not json', 'null', '[]', '7', '"text"']) {
    const progress = stored(nonsense);
    assert.deepEqual([progress.isDone('a'), progress.draft('a'), progress.last], [false, null, null], nonsense);
  }
  const progress = stored({
    done: { a: { at: 3, helped: true, starred: 'yes' }, 'Not A Lesson': { at: 1 }, b: null, c: { at: 'then' }, __proto__: { at: 1 } },
    drafts: { a: 'kept', b: 7, c: 'x'.repeat(MAX_DRAFT + 1), '../d': 'x' },
    last: '../../etc',
  });
  assert.deepEqual(progress.get('a'), { at: 3, helped: true, starred: false });
  assert.equal(progress.isDone('b'), false);
  assert.deepEqual(progress.get('c'), { at: 0, helped: false, starred: false });
  assert.equal(progress.isDone('constructor'), false);
  assert.equal(progress.isDone('__proto__'), false);
  assert.deepEqual([progress.draft('a'), progress.draft('b'), progress.draft('c')], ['kept', null, null]);
  assert.equal(progress.last, null);
  assert.deepEqual(stored({ done: [], drafts: 'none' }).count(['a']), 0);
  // A list is no record of a lesson that was solved.
  assert.equal(stored({ done: { a: [], b: 'yes', c: 7 } }).count(['a', 'b', 'c']), 0);
  // Rubbish, however much of it, does not take the place of what can be read.
  const rubbish = Object.fromEntries(Array.from({ length: 600 }, (_, at) => [`Not A Lesson ${at}`, { at }]));
  const among = stored({ done: { ...rubbish, a: { at: 1 } }, drafts: { ...rubbish, a: 'kept' } });
  assert.deepEqual([among.isDone('a'), among.draft('a')], [true, 'kept']);
  // And what can be read is not without end.
  const many = stored({ done: Object.fromEntries(Array.from({ length: 600 }, (_, at) => [`l${at}`, { at }])) });
  assert.equal(many.count(Array.from({ length: 600 }, (_, at) => `l${at}`)), 500);
});

test('a lesson may be called what every object has: it is not solved for that', () => {
  const named = createCourse({ chapters: [{ id: 'one', lessons: ['constructor'] }] }, { constructor: '%! title Built\n' });
  assert.equal(named.get('constructor').title, 'Built');
  assert.throws(() => createCourse({ chapters: [{ id: 'one', lessons: ['constructor'] }] }, {}), /has no file/);
  const storage = memory();
  const progress = createProgress({ storage, now: () => 7 });
  for (const id of ['constructor', 'tostring', 'valueof']) {
    assert.deepEqual([progress.get(id), progress.isDone(id), progress.draft(id)], [null, false, null], id);
  }
  assert.equal(progress.solve('constructor', { helped: true }), true);
  assert.deepEqual(progress.get('constructor'), { at: 7, helped: true, starred: false });
  assert.equal(progress.keep('constructor', 'text'), true);
  // And it is read back as it was written, in this tab and in another.
  const other = createProgress({ storage });
  assert.deepEqual([other.get('constructor'), other.draft('constructor')], [{ at: 7, helped: true, starred: false }, 'text']);
  other.drop('constructor');
  progress.reload();
  assert.equal(progress.draft('constructor'), null);
  // What is stored under a name that is no lesson's is not taken for one.
  storage.setItem(PROGRESS_KEY, '{"done":{"__proto__":{"at":1},"constructor":{"at":2}},"drafts":{"__proto__":"x"}}');
  progress.reload();
  assert.deepEqual([progress.get('__proto__'), progress.draft('__proto__'), progress.get('constructor')], [null, null, { at: 2, helped: false, starred: false }]);
});

test('without storage, or with storage that refuses, it holds for the visit', () => {
  const closed = () => ({ getItem: () => { throw new Error('closed'); }, setItem: () => { throw new Error('closed'); } });
  for (const [name, storage] of [['none', null], ['closed', closed()], ['full', Object.assign(memory(), { full: true })]]) {
    const progress = createProgress({ storage });
    // Everything a visit does, one thing after another: each of them tries to store all of it.
    assert.equal(progress.keep('a', 'a text', { helped: true }), true, name);
    assert.equal(progress.solve('a'), true, name);
    progress.last = 'b';
    assert.equal(progress.keep('b', 'another'), true, name);
    assert.equal(progress.solve('b', { starred: true }), true, name);
    progress.drop('c');
    const all = () => [progress.draft('a'), progress.sawAnswer('a'), progress.draft('b'), progress.isDone('a'), progress.get('b')?.starred, progress.last];
    assert.deepEqual(all(), ['a text', true, 'another', true, true, 'b'], name);
    // The tab was behind another and is shown again: what is only here is not given up for what is stored.
    progress.reload();
    assert.deepEqual(all(), ['a text', true, 'another', true, true, 'b'], name);
    // A text can still be dropped, and everything forgotten.
    progress.drop('a');
    progress.reload();
    assert.deepEqual([progress.draft('a'), progress.sawAnswer('a'), progress.draft('b')], [null, false, 'another'], name);
    progress.reset();
    progress.reload();
    assert.deepEqual([progress.isDone('a'), progress.draft('b'), progress.last], [false, null, null], name);
  }
});

test('what could not be stored is stored as soon as it can be, with what another tab stored meanwhile', () => {
  const storage = memory();
  const here = createProgress({ storage, now: () => 1 });
  const there = createProgress({ storage, now: () => 2 });
  here.keep('a', 'first');
  storage.full = true;
  here.keep('a', 'second');
  here.solve('a');
  assert.equal(createProgress({ storage }).draft('a'), 'first', 'nothing went in');
  // There is room again (the other tab made some): the next thing to store takes the rest along.
  storage.full = false;
  there.keep('b', 'theirs');
  there.solve('c');
  here.last = 'a';
  const stored = createProgress({ storage });
  assert.deepEqual([stored.draft('a'), stored.isDone('a'), stored.draft('b'), stored.isDone('c'), stored.last], ['second', true, 'theirs', true, 'a']);
  assert.deepEqual([here.draft('b'), here.isDone('c')], ['theirs', true], 'and this tab has heard of the other');
  // Or the tab is shown again, and that is when it is stored.
  storage.full = true;
  here.keep('a', 'third');
  storage.full = false;
  here.reload();
  assert.equal(createProgress({ storage }).draft('a'), 'third');
  // Forgotten while nothing could be stored: forgotten for good once it can be.
  storage.full = true;
  here.reset();
  assert.equal(createProgress({ storage }).isDone('a'), true);
  storage.full = false;
  here.keep('d', 'afterwards');
  const after = createProgress({ storage });
  assert.deepEqual([after.isDone('a'), after.isDone('c'), after.draft('a'), after.draft('d')], [false, false, null, 'afterwards']);
});

/* ── the words said to a person ───────────────────────────── */

test('code is between backticks and a formula between dollar signs', () => {
  assert.deepEqual(richParts('Write `\\frac{a}{b}` for $\\frac{a}{b}$.'), [
    { kind: 'text', text: 'Write ' }, { kind: 'code', text: '\\frac{a}{b}' }, { kind: 'text', text: ' for ' },
    { kind: 'math', text: '\\frac{a}{b}' }, { kind: 'text', text: '.' },
  ]);
  assert.deepEqual(richParts('Plain words.'), [{ kind: 'text', text: 'Plain words.' }]);
  assert.deepEqual(richParts(''), []);
  assert.deepEqual(richParts(null), []);
  assert.deepEqual(richParts('$x$'), [{ kind: 'math', text: 'x' }]);
  assert.deepEqual(richParts('`a``b`'), [{ kind: 'code', text: 'a' }, { kind: 'code', text: 'b' }]);
});

test('what is in code is as it is typed, dollar signs and all', () => {
  assert.deepEqual(richParts('Type `$x^2$` to get $x^2$'), [
    { kind: 'text', text: 'Type ' }, { kind: 'code', text: '$x^2$' }, { kind: 'text', text: ' to get ' }, { kind: 'math', text: 'x^2' },
  ]);
  assert.deepEqual(richParts('A `$` begins a formula, a `\\$` is the sign.'), [
    { kind: 'text', text: 'A ' }, { kind: 'code', text: '$' }, { kind: 'text', text: ' begins a formula, a ' },
    { kind: 'code', text: '\\$' }, { kind: 'text', text: ' is the sign.' },
  ]);
});

test('a mark that is never closed is the character it is', () => {
  assert.deepEqual(richParts('It costs $5.'), [{ kind: 'text', text: 'It costs $5.' }]);
  assert.deepEqual(richParts('$a$ and $b'), [{ kind: 'math', text: 'a' }, { kind: 'text', text: ' and $b' }]);
  assert.deepEqual(richParts('A ` alone'), [{ kind: 'text', text: 'A ` alone' }]);
  assert.deepEqual(richParts('`a` and ` $x$'), [{ kind: 'code', text: 'a' }, { kind: 'text', text: ' and ` ' }, { kind: 'math', text: 'x' }]);
  assert.deepEqual(richParts('Two $$ signs'), [{ kind: 'text', text: 'Two $$ signs' }]);
});

test('a dollar sign that is meant as one is written with a backslash', () => {
  assert.deepEqual(richParts('It costs \\$5 or \\$6.'), [{ kind: 'text', text: 'It costs $5 or $6.' }]);
  assert.deepEqual(richParts('\\$5 for $x$'), [{ kind: 'text', text: '$5 for ' }, { kind: 'math', text: 'x' }]);
});

test('the same words, plainly', () => {
  assert.equal(richText('Write `\\frac{a}{b}` for $\\frac{a}{b}$.'), 'Write \\frac{a}{b} for \\frac{a}{b}.');
  assert.equal(richText('It costs \\$5.'), 'It costs $5.');
});

test('what the lessons that come with Lemma say can be split', () => {
  // Every mark is closed: a goal does not show a stray backtick or dollar sign.
  for (const name of readdirSync(LESSONS).filter((entry) => entry.endsWith('.tex'))) {
    const text = readFileSync(new URL(name, LESSONS), 'utf8');
    for (const line of text.split('\n')) {
      const said = /^%!\s*(?:about|goal|bonus|hint|done)\s+(.*)$/.exec(line)?.[1];
      if (!said) continue;
      for (const part of richParts(said)) {
        if (part.kind === 'text') assert.doesNotMatch(part.text, /[`$]/, `${name}: ${said}`);
      }
    }
  }
});

/* ── what a lesson asks, and how far one is ───────────────── */

const ASKS = {
  id: 'asks',
  goals: [
    { say: 'A fraction', want: '\\frac{...}{...}', hints: ['It is `\\frac`.', 'Top first.'] },
    { say: 'Three items', want: '\\item', count: 3, hints: [] },
    { say: 'A root', want: '\\sqrt{...}', hints: ['`\\sqrt`.'] },
    { say: 'A cube root', want: '\\sqrt[3]{...}', bonus: true, hints: ['In square brackets.'] },
  ],
};
const said = (...met) => ({ goals: met.map((value) => (typeof value === 'number' ? { met: false, found: value } : { met: value, found: value ? 1 : 0 })), done: false });

test('the goals of a lesson, as the engine found them', () => {
  // Before the engine has said anything: nothing is ticked, and it is known that nothing was looked at.
  const before = taskView(ASKS);
  assert.deepEqual([before.asked, before.met, before.extra, before.extraMet, before.done, before.starred, before.checked], [3, 0, 1, 0, false, false, false]);
  assert.deepEqual(before.goals.map((goal) => [goal.index, goal.say, goal.bonus, goal.met, goal.more]), [
    [0, 'A fraction', false, false, 2], [1, 'Three items', false, false, 0], [2, 'A root', false, false, 1], [3, 'A cube root', true, false, 1],
  ]);

  // Some of it is there. A thing that is wanted three times says how many there are.
  const some = taskView(ASKS, said(true, 2, false, false));
  assert.deepEqual([some.met, some.done, some.checked], [1, false, true]);
  assert.deepEqual(some.goals.map((goal) => goal.times), ['', '2 of 3', '', '']);
  assert.equal(taskView(ASKS, said(true, 0, false, false)).goals[1].times, '', 'none yet is not "0 of 3"');
  assert.equal(taskView(ASKS, said(true, 7, false, false)).goals[1].times, '3 of 3', 'never more than are wanted');

  // All that is asked for: solved. What is offered beyond it is not asked for.
  const solved = taskView(ASKS, said(true, true, true, false));
  assert.deepEqual([solved.met, solved.done, solved.starred, solved.extraMet], [3, true, false, 0]);
  assert.equal(solved.goals[1].times, '', 'a goal that holds needs no count');
  const all = taskView(ASKS, said(true, true, true, true));
  assert.deepEqual([all.done, all.starred, all.extraMet], [true, true, 1]);
  // What lies beyond does not solve a lesson, and a lesson with nothing beyond has no star to earn.
  assert.equal(taskView(ASKS, said(true, false, true, true)).done, false);
  const plain = { goals: ASKS.goals.slice(0, 1) };
  assert.deepEqual([taskView(plain, said(true)).done, taskView(plain, said(true)).starred], [true, false]);

  // The engine could not check the text: nothing holds, and that is known.
  const failed = taskView(ASKS, { goals: ASKS.goals.map(() => ({ met: false, found: null })), done: false, failed: 'Traceback' });
  assert.deepEqual([failed.failed, failed.met, failed.checked], [true, 0, true]);
  // What is no lesson asks for nothing, and is never solved.
  for (const nothing of [null, undefined, {}, { goals: 'x' }, { goals: [] }]) {
    assert.deepEqual([taskView(nothing).asked, taskView(nothing, said()).done], [0, false]);
  }
  // An answer for other goals than these (a lesson was changed under it) ticks what it can.
  assert.equal(taskView(ASKS, said(true)).met, 1);
  assert.equal(taskView(ASKS, { goals: 'x' }).met, 0);
});

test('hints are given one at a time, for the first thing that is not there yet', () => {
  const none = said(false, false, false, false);
  assert.deepEqual(nextHint(ASKS, none, []), { goal: 0, hint: 0 });
  assert.deepEqual(nextHint(ASKS, null, []), { goal: 0, hint: 0 }, 'before anything was checked, too');
  assert.deepEqual(nextHint(ASKS, none, [1]), { goal: 0, hint: 1 });
  // Its hints are used up, and the next goal has none: on to the one after.
  assert.deepEqual(nextHint(ASKS, none, [2]), { goal: 2, hint: 0 });
  assert.equal(nextHint(ASKS, none, [2, 0, 1]), null, 'nothing is left to say about what is asked for');
  // What is there needs no hint.
  assert.deepEqual(nextHint(ASKS, said(true, false, false, false), []), { goal: 2, hint: 0 });
  // What lies beyond the lesson is hinted at only when the lesson is solved.
  assert.equal(nextHint(ASKS, said(true, false, true, false), []), null);
  assert.deepEqual(nextHint(ASKS, said(true, true, true, false), []), { goal: 3, hint: 0 });
  assert.equal(nextHint(ASKS, said(true, true, true, false), [0, 0, 0, 1]), null);
  assert.equal(nextHint(ASKS, said(true, true, true, true), []), null);

  // The view shows the hints that were given, and how many are left. A number that cannot be one is none.
  const view = taskView(ASKS, none, [1, 5, -2, 'x']);
  assert.deepEqual(view.goals.map((goal) => [goal.hints, goal.more]), [[['It is `\\frac`.'], 1], [[], 0], [[], 1], [[], 1]]);
  assert.deepEqual(taskView(ASKS, none, [9]).goals[0].hints, ASKS.goals[0].hints, 'never more than there are');
});

test('a lesson is checked with the settings Lemma comes with, whatever a person has set', () => {
  const options = lessonOptions(SCHEMA);
  const documents = SCHEMA.filter((entry) => entry.key.startsWith('document.'));
  assert.ok(documents.length > 5);
  assert.deepEqual(Object.keys(options).sort(), documents.map((entry) => entry.key.slice('document.'.length)).sort());
  for (const entry of documents) assert.deepEqual(options[entry.key.slice('document.'.length)], entry.default, entry.key);
  assert.equal(options.preamble, '', 'nobody\u2019s preamble');
  assert.equal(JSON.stringify(options), JSON.stringify(lessonOptions(SCHEMA)), 'the same every time');
});

test('how far a person is in the course', () => {
  const course = createCourse(INDEX, FILES);
  const progress = createProgress({ storage: memory(), now: () => 5 });
  assert.deepEqual(courseView(course, progress), { done: 0, total: 3, next: 'a', chapters: [0, 0] });
  progress.solve('a');
  progress.last = 'a';
  assert.deepEqual(courseView(course, progress), { done: 1, total: 3, next: 'b', chapters: [1, 0] });
  // Any lesson opens: one that was solved out of turn is solved, and the one to go on with is the next that is not.
  progress.solve('c');
  progress.last = 'c';
  assert.deepEqual(courseView(course, progress), { done: 2, total: 3, next: 'b', chapters: [1, 1] });
  progress.solve('b');
  assert.deepEqual(courseView(course, progress), { done: 3, total: 3, next: null, chapters: [2, 1] });
  // A lesson that is no longer in the course does not count.
  progress.solve('gone');
  assert.equal(courseView(course, progress).done, 3);
});

test('the lessons have their addresses', () => {
  assert.deepEqual(lessonRoute('#/lessons'), { lesson: null });
  assert.deepEqual(lessonRoute('#/lesson/fractions-roots'), { lesson: 'fractions-roots' });
  for (const other of ['', '#', '#/note/abc', '#/lessons//', '#/lessonsx', '#/lesson/', '#/lesson//', '#/lesson/a b', '#/lesson/a/b', '#/lesson/a//', '#/lesson/-a', `#/lesson/${'a'.repeat(65)}`, null, undefined]) {
    assert.equal(lessonRoute(other), null, String(other));
  }
  // An address as somebody may type it, or as a program may pass it on: a slash at the end, capitals.
  assert.deepEqual(lessonRoute('#/lessons/'), { lesson: null });
  assert.deepEqual(lessonRoute('#/Lessons'), { lesson: null });
  assert.deepEqual(lessonRoute('#/lesson/lists/'), { lesson: 'lists' });
  assert.deepEqual(lessonRoute('#/lesson/Fractions-Roots'), { lesson: 'fractions-roots' });
  assert.deepEqual(lessonRoute('#/LESSON/LISTS/'), { lesson: 'lists' });
  assert.equal(routeOf(), '#/lessons');
  assert.equal(routeOf(null), '#/lessons');
  assert.equal(routeOf('lists'), '#/lesson/lists');
  for (const id of ['lists', 'a', 'x1-y2']) assert.deepEqual(lessonRoute(routeOf(id)), { lesson: id });
  // Every lesson that comes with Lemma has an address that leads back to it.
  const index = JSON.parse(readFileSync(new URL('index.json', LESSONS), 'utf8'));
  for (const id of index.chapters.flatMap((chapter) => chapter.lessons)) assert.deepEqual(lessonRoute(routeOf(id)), { lesson: id }, id);
});
