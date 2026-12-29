import assert from 'node:assert/strict';
import { test } from 'node:test';

import { COMMANDS } from '../../src/app/command-list.js';
import { fuzzy, rank, signsOf } from '../../src/app/fuzzy.js';

const shown = (text, ranges) => ranges.map(([from, to]) => text.slice(from, to));
const order = (query, items) => rank(query, items).map((found) => found.item);

test('the letters have to be there, in order', () => {
  assert.ok(fuzzy('nn', 'New note'));
  assert.ok(fuzzy('prt', 'Print, or save as PDF'));
  assert.equal(fuzzy('tnn', 'New note'), null);
  assert.equal(fuzzy('xyz', 'New note'), null);
  assert.equal(fuzzy('new notes', 'New note'), null, 'a letter too many');
  assert.equal(fuzzy('newnotenewnote', 'New note'), null, 'longer than the text');
});

test('capitals count for nothing, and an empty query finds everything', () => {
  assert.ok(fuzzy('NEW', 'new note'));
  assert.ok(fuzzy('new', 'NEW NOTE'));
  assert.deepEqual(fuzzy('', 'anything'), { score: 0, ranges: [], whole: true });
  assert.deepEqual(fuzzy('   ', 'anything'), { score: 0, ranges: [], whole: true });
  assert.ok(fuzzy('', ''));
});

test('what was found says where', () => {
  const text = 'Show or hide the sidebar';
  assert.deepEqual(shown(text, fuzzy('side', text).ranges), ['side']);
  assert.deepEqual(shown(text, fuzzy('shs', text).ranges), ['S', 'h', 's'], 'the beginnings of three words');
  assert.deepEqual(shown('New note', fuzzy('nn', 'New note').ranges), ['N', 'n']);
  // Ranges are in order and do not touch: what stands together is one range.
  const { ranges } = fuzzy('hide side', text);
  assert.deepEqual(shown(text, ranges), ['hide', 'side']);
  for (let index = 1; index < ranges.length; index += 1) assert.ok(ranges[index][0] > ranges[index - 1][1]);
});

test('every word of the query has to be found, in whatever order', () => {
  assert.ok(fuzzy('note new', 'New note'));
  assert.ok(fuzzy('pdf print', 'Print, or save as PDF'));
  assert.equal(fuzzy('note old', 'New note'), null);
  assert.deepEqual(shown('New note', fuzzy('note new', 'New note').ranges), ['New', 'note']);
});

test('the beginnings of words and letters that stand together count for more', () => {
  // The same letters: where they begin words, they are worth more than in the middle of one.
  assert.ok(fuzzy('dn', 'Duplicate this note').score > fuzzy('dn', 'A sudden end').score);
  // A whole word beats its letters scattered.
  assert.ok(fuzzy('note', 'New note').score > fuzzy('note', 'Not on the list').score);
  // What begins with the query beats what has it later.
  assert.ok(fuzzy('set', 'Settings').score > fuzzy('set', 'Find a setting').score);
  // Of two that match alike, the shorter.
  assert.ok(fuzzy('print', 'Print').score > fuzzy('print', 'Print, or save as PDF').score);
});

test('a word that stands in the text in one piece is a better find than its letters from here and there', () => {
  // Among the commands as they are, and not among six that were picked for it.
  const titles = COMMANDS.map((command) => command.title);
  assert.equal(order('set', titles)[0], 'Settings', 'not "Select the line", which has se and a t that begins a word');
  assert.equal(order('tab', titles)[0], 'Let Tab leave the source, or indent again', 'not "Add a cursor on the line above"');
  assert.equal(order('note', titles)[0], 'New note', 'not "Download this note (.tex)", for no and the te of tex');
  assert.equal(order('fold', titles)[0], 'Fold everything');
  assert.equal(order('undo', titles)[0], 'Undo');
  // A whole word before the beginning of a longer one, and that before the middle of one.
  assert.deepEqual(order('note', ['Footnotes', 'Search notes', 'A note']), ['A note', 'Search notes', 'Footnotes']);
  // What is found says which kind of find it is.
  assert.equal(fuzzy('set', 'Settings').whole, true);
  assert.equal(fuzzy('new no', 'New note').whole, true, 'every word in one piece');
  assert.equal(fuzzy('nn', 'New note').whole, false);
  assert.equal(fuzzy('new nt', 'New note').whole, false, 'one word is not');
  // Letters at the beginnings of words still find a thing, and beat a piece in the middle of a word.
  assert.equal(order('nn', titles)[0], 'New note');
  assert.equal(order('sn', ['Unsnarl', 'Search notes'])[0], 'Search notes');
});

test('no letter of the text is found twice', () => {
  assert.equal(fuzzy('note note', 'New note'), null, 'it says note once');
  assert.ok(fuzzy('n n', 'New note'));
  assert.equal(fuzzy('n n n', 'New note'), null, 'it has two');
  const text = 'A note on notes';
  assert.deepEqual(shown(text, fuzzy('note note', text).ranges), ['note', 'note']);
  assert.ok(fuzzy('note', text).score < fuzzy('note note', text).score, 'two words found are worth more than one, and not the same one twice');
  // The longer word has first choice of where to stand, whichever was typed first.
  assert.deepEqual(shown('Notes on a note', fuzzy('note notes', 'Notes on a note').ranges), ['Notes', 'note']);
});

test('letters are compared without their marks, and shown with them', () => {
  // An accent, written as one letter or as a letter and a mark, in what is typed or in the text.
  const [one, two] = ['Caf\u00e9 notes', 'Cafe\u0301 notes'];
  for (const text of [one, two]) {
    for (const typed of ['cafe', 'caf\u00e9', 'cafe\u0301', 'CAF\u00c9']) {
      const found = fuzzy(typed, text);
      assert.ok(found, `${JSON.stringify(typed)} in ${JSON.stringify(text)}`);
      assert.deepEqual(shown(text, found.ranges), [text.slice(0, text.indexOf(' '))], 'the accent is shown with its letter');
    }
  }
  // A capital whose small form is two signs is one letter all the same.
  assert.deepEqual(shown('\u0130stanbul notes', fuzzy('istanbul', '\u0130stanbul notes').ranges), ['\u0130stanbul']);
  assert.deepEqual(shown('\u0130stanbul notes', fuzzy('notes', '\u0130stanbul notes').ranges), ['notes'], 'and what follows it is where it is');
  // Hebrew with its points, typed without them.
  const peace = '\u05e9\u05b8\u05c1\u05dc\u05d5\u05b9\u05dd \u05e2\u05d5\u05dc\u05dd';
  assert.deepEqual(shown(peace, fuzzy('\u05e9\u05dc\u05d5\u05dd', peace).ranges), ['\u05e9\u05b8\u05c1\u05dc\u05d5\u05b9\u05dd']);
  // A sign that takes two units of the text is one sign: it is not found by half of another, nor shown in halves.
  const party = '\ud83c\udf89\ud83c\udf82 party';
  assert.deepEqual(shown(party, fuzzy('\ud83c\udf82', party).ranges), ['\ud83c\udf82']);
  assert.equal(fuzzy('\ud83c\udf82', '\ud83c\udf89 party'), null);
  for (const [from, to] of fuzzy('\ud83c\udf82 party', party).ranges) {
    assert.ok(!/[\udc00-\udfff]/.test(party[from]) && !/[\ud800-\udbff]/.test(party[to - 1]), 'no half of a pair');
  }
  // Hangul is not taken apart into the letters it is built from.
  assert.equal(fuzzy('\u1112', '\ud55c\uae00'), null);
  assert.ok(fuzzy('\ud55c', '\ud55c\uae00'));
});

test('a sign that is several put together is found whole, and never cut', () => {
  const family = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}';          // a man, a woman and a girl, joined: one picture
  const flag = '\u{1F1EE}\u{1F1F1}';                                 // two letters that are one flag
  const thumb = '\u{1F44D}\u{1F3FD}';                                // a thumb and its colour
  const text = `a${family}b ${flag} c${thumb}d`;
  // What is found around them is marked around them.
  assert.deepEqual(fuzzy('ab', text).ranges, [[0, 1], [9, 10]]);
  assert.deepEqual(fuzzy('cd', text).ranges, [[16, 17], [21, 22]]);
  // Each is found as the one sign it is, from its first unit to its last.
  assert.deepEqual(fuzzy(family, text).ranges, [[1, 9]]);
  assert.deepEqual(fuzzy(flag, text).ranges, [[11, 15]]);
  assert.deepEqual(fuzzy(thumb, text).ranges, [[17, 21]]);
  // A part of one is not the sign: the man alone is not in the family, nor one letter in the flag.
  assert.equal(fuzzy('\u{1F468}', text), null);
  assert.equal(fuzzy('\u{1F1EE}', text), null);
  assert.equal(fuzzy('\u{1F44D}', text), null);
  // No range ends inside a sign, whatever is typed.
  const starts = new Set();
  let pos = 0;
  for (const sign of signsOf(text)) {
    starts.add(pos);
    pos += sign.length;
  }
  starts.add(pos);
  for (const typed of ['a', 'b', 'c', 'd', 'abcd', `${family}b`, `a${flag}`, `c ${thumb}`, 'a b c d']) {
    for (const [from, to] of fuzzy(typed, text)?.ranges ?? []) assert.ok(starts.has(from) && starts.has(to), `${typed}: ${from}\u2013${to}`);
  }
  // Where the browser cannot say what a sign is, letters are still whole: an accent with its letter, two units as one.
  assert.deepEqual(signsOf('cafe\u0301 \u{1F382}', null), ['c', 'a', 'f', 'e\u0301', ' ', '\u{1F382}']);
  assert.deepEqual(signsOf('cafe\u0301 \u{1F382}'), ['c', 'a', 'f', 'e\u0301', ' ', '\u{1F382}']);
  assert.deepEqual(signsOf(`x${flag}`), ['x', flag]);
  assert.deepEqual(signsOf('\u05e9\u05b8\u05c1\u05dc\u05d5\u05b9\u05dd'), ['\u05e9\u05b8\u05c1', '\u05dc', '\u05d5\u05b9', '\u05dd'], 'Hebrew with its points');
});

test('Greek is found whichever way its s is written', () => {
  // The s at the end of a word is another letter in small writing, and the same in capitals.
  assert.ok(fuzzy('\u03bf\u03b4\u03bf\u03c2', '\u039f\u0394\u039f\u03a3'), 'small letters find capitals');
  assert.ok(fuzzy('\u039f\u0394\u039f\u03a3', '\u03bf\u03b4\u03cc\u03c2'), 'capitals find small letters, with an accent');
  assert.ok(fuzzy('\u03c3\u03bf\u03c6\u03bf\u03c3', '\u03a3\u03bf\u03c6\u03cc\u03c2'));
  assert.deepEqual(fuzzy('\u03bf\u03b4\u03bf\u03c2', '\u039f\u0394\u039f\u03a3').ranges, [[0, 4]]);
  assert.equal(fuzzy('\u03bf\u03b4\u03bf\u03c2', '\u039f\u0394\u039f\u03a3').whole, true);
  assert.equal(fuzzy('\u03bf\u03b4\u03bf\u03c4', '\u039f\u0394\u039f\u03a3'), null);
});

test('rank puts the best first and leaves out what does not match', () => {
  const commands = ['New note', 'Duplicate this note', 'Print, or save as PDF', 'Settings', 'Search notes', 'Show the outline'];
  assert.deepEqual(order('nn', commands)[0], 'New note');
  assert.deepEqual(order('set', commands)[0], 'Settings');
  assert.deepEqual(order('sn', commands)[0], 'Search notes');
  assert.deepEqual(order('pdf', commands), ['Print, or save as PDF']);
  assert.deepEqual(order('zzz', commands), []);
  assert.deepEqual(order('', commands), commands, 'an empty query keeps the order');
  // Things that match alike stay in the order they came.
  assert.deepEqual(order('a', ['a', 'a', 'a']).length, 3);
  assert.deepEqual(rank('note', [{ name: 'New note' }, { name: 'Other' }], (item) => item.name).map((found) => found.item.name), ['New note']);
});

test('a text in another alphabet is found by its letters', () => {
  const text = 'רציפות במידה שווה';
  assert.deepEqual(shown(text, fuzzy('במידה', text).ranges), ['במידה']);
  assert.deepEqual(shown(text, fuzzy('רבש', text).ranges), ['ר', 'ב', 'ש']);
  assert.equal(fuzzy('abc', text), null);
});

test('a long text and a long query cost what their lengths multiply to, not more', () => {
  const text = 'ab'.repeat(2000);
  const started = performance.now();
  const found = fuzzy('ab'.repeat(40), text);
  assert.ok(found);
  assert.ok(performance.now() - started < 500);
  assert.equal(found.ranges.length, 1, 'the letters stand together where they can');
});
