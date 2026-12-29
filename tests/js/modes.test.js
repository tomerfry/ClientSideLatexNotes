/* Where a formula is being typed.
 *
 * The editor answers this in the keystroke (latex-language.js: mathAt), the
 * engine when it completes (complete.py: mode_at). tests/fixtures/modes.json
 * holds both to the same answers; the Python tests read the same file.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { EditorState, Text, ensureSyntaxTree } from '../../vendor/codemirror/codemirror.js';
import {
  bracesOf, escapedAt, groupsClosed, inert, latexLanguage, mathAt, openVerbatim, stateAt,
} from '../../src/editor/latex-language.js';
import { ROOT } from './_engine.js';

const { cursor: CURSOR, cases: CASES } = JSON.parse(readFileSync(join(ROOT, 'tests/fixtures/modes.json'), 'utf8'));

/** Is the cursor (‸) of `marked` in a formula? */
function inMath(marked) {
  const pos = marked.indexOf(CURSOR);
  assert.ok(pos >= 0, `no cursor in ${JSON.stringify(marked)}`);
  return mathAt(Text.of(marked.replace(CURSOR, '').split('\n')), pos);
}

/** Is the last occurrence of `needle` in `text` inert? */
const inertAt = (text, needle) => inert(text, text.lastIndexOf(needle));

test('the editor finds formulas where the engine does', () => {
  assert.ok(CASES.length > 40);
  for (const { source, mode, shows } of CASES) {
    // "any" is the body of a definition: the engine offers everything there, the editor's reflexes stay out of it.
    assert.equal(inMath(source), mode === 'math', `${shows}: ${JSON.stringify(source)}`);
  }
});

test('a formula is where it is typed, not what merely stands in one', () => {
  assert.equal(inMath(`$a + ${CURSOR}$`), true);
  assert.equal(inMath(`$a \\text{so ${CURSOR}}$`), false, 'words in a formula');
  assert.equal(inMath(`$a \\text{so $b ${CURSOR}$}$`), true, 'a formula in the words in a formula');
  assert.equal(inMath(`$a \\text{so $b$ ${CURSOR}}$`), false, 'and the words again');
  assert.equal(inMath(`\\section{On $L^2 ${CURSOR}$}`), true, 'a formula in a heading');
  assert.equal(inMath(`\\section{On ${CURSOR}}`), false);
  assert.equal(inMath(`\\begin{equation}\\label{eq:${CURSOR}}`), false, 'a name is no formula');
  assert.equal(inMath(`\\begin{equation}\n  a ${CURSOR}\n\\end{equation}`), true);
  assert.equal(inMath(`\\begin{equation}\n  ${CURSOR}a\n\\end{equation}`), true, 'at the start of an indented line');
  assert.equal(inMath(`\\begin{equation}\n  a\n\\end{equation}\n${CURSOR}`), false);
});

test('reading starts at the paragraph, and verbatim text is seen across paragraphs', () => {
  assert.equal(inMath(`$a\n\nb ${CURSOR}`), false, 'a blank line ends an unclosed formula');
  assert.equal(inMath(`\\begin{verbatim}\n$a\n\n$b ${CURSOR}`), false);
  assert.equal(inMath(`\\begin{verbatim}\n$a\n\\end{verbatim}\n\n$b ${CURSOR}$`), true);
  const doc = Text.of(['\\begin{lstlisting}', 'x', '', 'y $'].concat(['']));
  assert.equal(stateAt(doc, doc.length - 1).verbatim, 'lstlisting');
  const long = Text.of(['$x', ...Array.from({ length: 3000 }, () => 'more words'), 'still $ here']);
  const started = performance.now();
  mathAt(long, long.length);
  assert.ok(performance.now() - started < 500, 'a paragraph without end is read in part');
});

test('escapedAt counts the backslashes before a character', () => {
  assert.equal(escapedAt('a%', 1), false);
  assert.equal(escapedAt('\\%', 1), true);
  assert.equal(escapedAt('\\\\%', 2), false, 'a line break, then the character');
  assert.equal(escapedAt('\\\\\\%', 3), true);
  assert.equal(escapedAt('%', 0), false);
});

test('inert: in a comment, or in what \\verb holds', () => {
  assert.equal(inertAt('a % b', 'b'), true);
  assert.equal(inertAt('a \\% b', 'b'), false, 'an escaped percent sign');
  assert.equal(inertAt('a \\\\% b', 'b'), true, 'a line break, then a comment');
  assert.equal(inertAt('% a\nb', 'b'), false, 'a comment ends with its line');
  assert.equal(inertAt('\\verb|a%b| c', 'b'), true);
  assert.equal(inertAt('\\verb|a%b| c', 'c'), false, 'what \\verb holds is no comment');
  assert.equal(inertAt('\\verb*+a+ c', 'a'), true);
  assert.equal(inertAt('\\verb|abc', 'c'), true, 'still being typed');
  assert.equal(inertAt('% \\verb|a\nb| c', 'c'), false, 'a \\verb in a comment holds nothing');
  assert.equal(inertAt('\\verbatim x', 'x'), false, 'another command');
  assert.equal(inert('abc', 0), false);
  assert.equal(inert('', 0), false);
});

test('bracesOf: the braces of a line that are braces to TeX', () => {
  const braces = (text) => [...bracesOf(text)].map(([index, step]) => `${index}${step > 0 ? '{' : '}'}`).join(' ');
  assert.equal(braces('a{b}c'), '1{ 3}');
  assert.equal(braces('\\{ {x} \\}'), '3{ 5}', 'escaped ones are characters');
  assert.equal(braces('{a} % {b}'), '0{ 2}', 'a comment holds none');
  assert.equal(braces('50\\% {a}'), '5{ 7}', 'an escaped percent sign starts no comment');
  assert.equal(braces('\\verb|{| {a}'), '9{ 11}', 'nor does \\verb');
  assert.equal(braces('\\verb*+}+ {'), '10{');
  assert.equal(braces('\\verb|{ never closed'), '');
  assert.equal(braces('\\verbatiminput{file}'), '14{ 19}', 'a longer command that starts with verb');
  assert.equal(braces('\\\\{a}'), '2{ 4}', 'after a line break, a brace is a brace');
  assert.equal(braces(''), '');
});

test('groupsClosed: is the brace that follows beyond doubt the one of this group?', () => {
  const closed = (marked) => {
    const pos = marked.indexOf(CURSOR);
    return groupsClosed(Text.of(marked.replace(CURSOR, '').split('\n')), pos);
  };
  assert.equal(closed(`\\ref{${CURSOR}name}`), true);
  assert.equal(closed(`\\ref{${CURSOR}name`), false, 'never closed');
  assert.equal(closed(`${CURSOR}name}`), false, 'in no group at all');
  assert.equal(closed(`\\textbf{see \\ref{${CURSOR}name} more`), false, 'one brace for two groups');
  assert.equal(closed(`\\textbf{see \\ref{${CURSOR}name}} more`), true);
  assert.equal(closed(`\\ref{${CURSOR}a {b} c}`), true, 'what opens after the cursor closes first');
  assert.equal(closed(`\\ref{${CURSOR}a {b c}`), false);
  assert.equal(closed(`\\ref{${CURSOR}name\n}`), true, 'on a later line of the paragraph');
  assert.equal(closed(`\\ref{${CURSOR}name\n\n}`), false, 'not beyond a blank line');
  assert.equal(closed(`\\ref{${CURSOR}name \\} % }`), false, 'neither by an escaped brace nor by one in a comment');
  assert.equal(closed(`a } \\ref{${CURSOR}name}`), true, 'a stray closing brace before it opens nothing');
  assert.equal(closed(`{a\n\nb \\ref{${CURSOR}name}`), true, 'a group left open in another paragraph is not counted');
  assert.equal(closed(`\\ref{a}${CURSOR} {b}`), false, 'after a group, not in one');
});

test('openVerbatim: the verbatim environment a text ends in', () => {
  assert.equal(openVerbatim('plain'), null);
  assert.equal(openVerbatim('\\begin{verbatim}\nx'), 'verbatim');
  assert.equal(openVerbatim('\\begin{verbatim}\nx\n\\end{verbatim}\n'), null);
  assert.equal(openVerbatim('\\begin{verbatim}\n\\end{verbatim}\n\\begin{minted}{python}\nx'), 'minted');
  assert.equal(openVerbatim('\\begin {verbatim}\nx'), null, 'written exactly so, or it is an environment like any other');
  assert.equal(openVerbatim('\\begin{verbatim}\nx\n\\end {verbatim}\n'), 'verbatim');
  assert.equal(openVerbatim('\\begin{verbatim}\n\\end{verbatim}\n\\begin{lstlisting}\nx'), 'lstlisting');
  assert.equal(openVerbatim('\\begin{verbatim}\n\\end{lstlisting}\n'), 'verbatim', 'only its own \\end closes it');
  assert.equal(openVerbatim('% \\begin{verbatim}\nx'), null, 'named in a comment');
  assert.equal(openVerbatim('\\\\begin{verbatim}\nx'), null, 'after a line break, begin is a word');
  assert.equal(openVerbatim('\\verb|\\begin{verbatim}|\nx'), null);
  assert.equal(openVerbatim('\\begin{verbatim*}\nx'), 'verbatim*');
});

/** [[token name, text], ...] for every highlighted token of `doc`. */
function tokens(doc) {
  const state = EditorState.create({ doc, extensions: [latexLanguage] });
  const out = [];
  ensureSyntaxTree(state, doc.length, 5000).iterate({
    enter(node) {
      if (node.node.parent !== null) out.push([node.name.replace(/^tex/, ''), doc.slice(node.from, node.to)]);
    },
  });
  return out;
}

test('a formula inside \\text{...} is coloured as one, and the outer formula goes on after it', () => {
  const found = tokens('$a \\text{if $x > 0$ holds} + b$ c');
  const texts = (name) => found.filter(([type]) => type === name).map(([, text]) => text).join('');
  assert.match(texts('Math'), /a/);
  assert.match(texts('Math'), /x/, 'the inner formula');
  assert.match(texts('Math'), /b/, 'the outer one, after the words');
  assert.ok(!/holds|if/.test(texts('Math')), 'the words are not math');
  assert.ok(!/c/.test(texts('Math')), 'after the closing dollar it is text again');
  assert.equal(found.filter(([type]) => type === 'MathDelimiter').length, 4);
});
