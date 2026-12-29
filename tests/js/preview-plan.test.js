import assert from 'node:assert/strict';
import { test } from 'node:test';

import { blockIndexAt, formulaRange, locateWord, planUpdate, splitDefinitions, wordAt } from '../../src/preview/plan.js';

const plan = (before, after) => planUpdate([...before], [...after]);

test('identical lists reuse everything in place', () => {
  assert.deepEqual(plan('abc', 'abc'), [0, 1, 2]);
  assert.deepEqual(plan('', ''), []);
});

test('typing in one block rebuilds only that block', () => {
  assert.deepEqual(plan('abcde', 'abXde'), [0, 1, -1, 3, 4]);
});

test('insertions and deletions keep the rest', () => {
  assert.deepEqual(plan('abc', 'aXbc'), [0, -1, 1, 2]);
  assert.deepEqual(plan('abc', 'ac'), [0, 2]);
  assert.deepEqual(plan('abc', 'Xabc'), [-1, 0, 1, 2]);
  assert.deepEqual(plan('abc', 'abcX'), [0, 1, 2, -1]);
  assert.deepEqual(plan('', 'ab'), [-1, -1]);
  assert.deepEqual(plan('ab', ''), []);
});

test('blocks that moved are found by key', () => {
  // A new section renumbers the headings (H -> J) but the paragraphs between them survive.
  assert.deepEqual(plan('HpqHrs', 'XJpqJrs'), [-1, -1, 1, 2, -1, 4, 5]);
  assert.deepEqual(plan('abcd', 'dcba'), [3, 2, 1, 0]);
});

test('equal blocks are matched one to one, in order', () => {
  assert.deepEqual(plan('xaxbx', 'yxxxz'), [-1, 0, 2, 4, -1]);
  const reuse = plan('aaa', 'aaaaa');
  assert.equal(new Set(reuse.filter((index) => index >= 0)).size, 3, 'no old block is used twice');
  assert.equal(reuse.filter((index) => index < 0).length, 2);
});

test('blockIndexAt finds the block around a position', () => {
  const blocks = [{ from: 0, to: 10 }, { from: 12, to: 20 }, { from: 20, to: 30 }, { from: 40, to: 40 }];
  assert.equal(blockIndexAt([], 5), -1);
  assert.equal(blockIndexAt(blocks, 0), 0);
  assert.equal(blockIndexAt(blocks, 9), 0);
  assert.equal(blockIndexAt(blocks, 11), 0, 'between two blocks: the one above');
  assert.equal(blockIndexAt(blocks, 12), 1);
  assert.equal(blockIndexAt(blocks, 20), 2);
  assert.equal(blockIndexAt(blocks, 35), 2);
  assert.equal(blockIndexAt(blocks, 1000), 3);
  assert.equal(blockIndexAt([{ from: 5, to: 9 }], 0), 0, 'before the first block: the first');
  // the footnote list sits at the end of the note without covering any of it
  assert.equal(blockIndexAt([{ from: 0, to: 40 }, { from: 40, to: 40 }], 40), 0);
});

test('wordAt picks the word under an offset', () => {
  assert.equal(wordAt('the quick fox', 5), 'quick');
  assert.equal(wordAt('the quick fox', 4), 'quick');
  assert.equal(wordAt('the quick fox', 9), 'quick');
  assert.equal(wordAt('a , b', 2), '');
  assert.equal(wordAt('na\u00efve caf\u00e9', 8), 'caf\u00e9');
  assert.equal(wordAt('', 0), '');
});

test('locateWord prefers the occurrence nearest to where it was clicked', () => {
  const source = 'xx the cat and the dog and the end';
  assert.equal(locateWord(source, 3, source.length, 'the', 0), 3);
  assert.equal(locateWord(source, 3, source.length, 'the', 0.5), 15);
  assert.equal(locateWord(source, 3, source.length, 'the', 1), 27);
  assert.equal(locateWord(source, 3, source.length, 'cat', 0.9), 7);
  assert.equal(locateWord(source, 3, source.length, 'bird', 0.5), -1);
  assert.equal(locateWord(source, 3, source.length, 'x', 0.5), -1, 'single characters are not looked up');
  assert.equal(locateWord(source, 10, 20, 'cat', 0.5), -1, 'only the block is searched');
});

test('splitDefinitions separates \\def by \\def', () => {
  assert.deepEqual(
    splitDefinitions('\\def\\R{\\mathbb{R}}\\def\\norm#1{\\lVert #1\\rVert}\\def\\x{\\def\\y{1}}'),
    ['\\def\\R{\\mathbb{R}}', '\\def\\norm#1{\\lVert #1\\rVert}', '\\def\\x{\\def\\y{1}}'],
  );
  assert.deepEqual(splitDefinitions(''), []);
  assert.deepEqual(splitDefinitions('\\def\\default{d}\\def\\b{\\default}'), ['\\def\\default{d}', '\\def\\b{\\default}']);
});

test('formulaRange maps a formula back to its source', () => {
  const source = 'Let $x^2$ and \\(y\\) then\n\\begin{equation}\\label{e}\n  a = b\n\\end{equation}\n\\[\n  c + d\n\\]';
  assert.deepEqual(formulaRange(source, 4, 'x^2'), { from: 4, to: 9, content: 5 });
  assert.deepEqual(formulaRange(source, 14, 'y'), { from: 14, to: 19, content: 16 });
  // a numbered formula: the engine's \tag is not in the note, the rest is
  const numbered = formulaRange(source, 25, 'a = b\n\\tag{1}');
  assert.equal(source.slice(numbered.content, numbered.content + 5), 'a = b');
  assert.equal(source.slice(numbered.from, numbered.to), '\\begin{equation}\\label{e}\n  a = b\n\\end{equation}');
  // delimiters on lines of their own
  const displayed = formulaRange(source, source.indexOf('\\['), 'c + d');
  assert.equal(source.slice(displayed.content, displayed.content + 5), 'c + d');
  assert.equal(source.slice(displayed.from, displayed.to), '\\[\n  c + d\n\\]');
});

test('formulaRange falls back to the first line when the engine rewrote the formula', () => {
  const source = 'x\n\\begin{align}\n  a &= b \\\\\n  c &= d\n\\end{align}\nlater a = b';
  assert.deepEqual(formulaRange(source, 2, 'a &= b \\tag{1}\\\\\nc &= d \\tag{2}'), { from: 2, to: 15, content: -1 });
  assert.deepEqual(formulaRange('$x', 0, 'y'), { from: 0, to: 2, content: -1 });
  assert.deepEqual(formulaRange('$$', 0, ''), { from: 0, to: 2, content: -1 });
  // the same text much further on is not this formula
  const far = `$a$${' '.repeat(400)}zz`;
  assert.equal(formulaRange(far, 0, 'zz').content, -1);
  // a formula left open ends where its text does
  assert.deepEqual(formulaRange('see $x^{2', 4, 'x^{2'), { from: 4, to: 9, content: 5 });
});
