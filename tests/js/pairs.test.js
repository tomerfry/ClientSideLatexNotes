import assert from 'node:assert/strict';
import { test } from 'node:test';

import { EditorSelection, EditorState, Text, insertBracket } from '../../vendor/codemirror/codemirror.js';
import { latexLanguage } from '../../src/editor/latex-language.js';
import { afterBackslash, dollarMode, pairOnBackspace, pairOnInput } from '../../src/editor/pairs.js';

/** Build a state from text in which `|` marks the cursor (or two mark a selection). */
function at(marked) {
  const first = marked.indexOf('|');
  const second = marked.indexOf('|', first + 1);
  const doc = marked.replaceAll('|', '');
  const selection = second < 0 ? EditorSelection.cursor(first) : EditorSelection.range(first, second - 1);
  return EditorState.create({ doc, selection });
}

function show(state) {
  const { from, to } = state.selection.main;
  const text = state.doc.toString();
  return from === to ? `${text.slice(0, from)}|${text.slice(from)}` : `${text.slice(0, from)}|${text.slice(from, to)}|${text.slice(to)}`;
}

/** Type `text` at the cursor; the editor's own insertion stands in when the pairing declines. */
function type(marked, text) {
  const state = at(marked);
  const transaction = pairOnInput(state, text);
  return show(transaction ? transaction.state : state.update(state.replaceSelection(text)).state);
}

const handled = (marked, text) => pairOnInput(at(marked), text) !== null;

function backspace(marked) {
  const state = at(marked);
  const transaction = pairOnBackspace(state);
  return transaction ? show(transaction.state) : null;
}

test('dollarMode reads the paragraph up to the cursor', () => {
  const mode = (text) => dollarMode(Text.of(text.split('\n')), text.length);
  assert.equal(mode('a '), null);
  assert.equal(mode('a $x'), 'inline');
  assert.equal(mode('a $x$ b'), null);
  assert.equal(mode('a $$x'), 'display');
  assert.equal(mode('a $$x$'), 'closing');
  assert.equal(mode('a $$x$$ b'), null);
  assert.equal(mode('costs \\$5 and'), null);
  assert.equal(mode('a % $ in a comment\nb'), null);
  assert.equal(mode('a $x\ny'), 'inline');
  assert.equal(mode('a $x\n\ny'), null, 'a blank line ends the formula');
  assert.equal(mode('\\\\$x'), 'inline', 'a line break is not an escape');
});

test('afterBackslash counts backslashes', () => {
  const doc = Text.of(['a\\', 'b\\\\', '\\']);
  assert.equal(afterBackslash(doc, 2), true);
  assert.equal(afterBackslash(doc, 6), false);
  assert.equal(afterBackslash(doc, 8), true);
  assert.equal(afterBackslash(doc, 0), false);
});

test('a dollar opens a pair where there is room', () => {
  assert.equal(type('|', '$'), '$|$');
  assert.equal(type('let | be', '$'), 'let $|$ be');
  assert.equal(type('(|)', '$'), '($|$)');
  assert.equal(type('|x^2', '$'), '$|x^2', 'no closer is glued in front of existing text');
  assert.equal(type('|\\alpha', '$'), '$|\\alpha');
});

test('typing the closing dollar steps over it', () => {
  assert.equal(type('$x|$', '$'), '$x$|');
  assert.equal(type('$x| + y', '$'), '$x$| + y', 'closing by hand just inserts');
  assert.equal(type('a $x$ |$y$', '$'), 'a $x$ $|$y$', 'an opening dollar ahead is not stepped over');
});

test('a second dollar in an empty pair makes display math', () => {
  assert.equal(type('$|$', '$'), '$$|$$');
  assert.equal(type('$$x|$$', '$'), '$$x$|$');
  assert.equal(type('$$x$|$', '$'), '$$x$$|');
  assert.equal(type('$$x|', '$'), '$$x$|');
});

test('an escaped dollar stays a dollar', () => {
  assert.equal(type('costs \\|', '$'), 'costs \\$|');
  assert.equal(type('\\\\|', '$'), '\\\\$|$', 'after a line break it is math again');
});

test('a selection is wrapped', () => {
  assert.equal(type('let |x^2| be', '$'), 'let $|x^2|$ be');
});

test('\\( \\[ and \\{ get their closers', () => {
  assert.equal(type('\\|', '('), '\\(|\\)');
  assert.equal(type('\\|', '['), '\\[|\\]');
  assert.equal(type('$\\|$', '{'), '$\\{|\\}$');
  assert.equal(handled('|', '('), false, 'a plain bracket is left to the editor');
  assert.equal(handled('\\\\|', '['), false, 'so is \\\\[2pt]');
});

test('an escaped bracket never gets a bare closer', () => {
  // Left to the editor's own bracket closing, "\\{" in front of "&" became "\\{}&".
  assert.equal(type('a \\|& b', '{'), 'a \\{|\\}& b');
  assert.equal(type('x \\|> y', '['), 'x \\[|\\]> y');
  assert.equal(type('\\|x', '('), '\\(|x', 'in front of text there is no room: only what was typed');
  assert.equal(type('\\|\\alpha', '{'), '\\{|\\alpha');
  assert.equal(handled('\\|x', '('), true, 'and the editor is not asked');
  assert.equal(type('\\|set| of', '{'), '\\{|set|\\} of', 'a selection is wrapped');
});

test('typing \\) before \\) steps over it', () => {
  assert.equal(type('\\(x\\|\\)', ')'), '\\(x\\)|');
  assert.equal(type('\\[x\\|\\]', ']'), '\\[x\\]|');
  assert.equal(handled('\\(x\\|', ')'), false);
  assert.equal(handled('(x|)', ')'), false);
});

test('Backspace removes an empty pair', () => {
  assert.equal(backspace('a $|$ b'), 'a | b');
  assert.equal(backspace('$$|$$'), '$|$');
  assert.equal(backspace('\\(|\\)'), '|');
  assert.equal(backspace('\\{|\\}'), '|');
  assert.equal(backspace('$x|$'), null);
  assert.equal(backspace('$x$|$y$'), null, 'two formulas side by side are not a pair');
  assert.equal(backspace('\\$|$'), null);
  assert.equal(backspace('|'), null);
});

test('nothing is paired in a read-only editor', () => {
  const state = EditorState.create({ doc: '', extensions: [EditorState.readOnly.of(true)] });
  assert.equal(pairOnInput(state, '$'), null);
  assert.equal(pairOnBackspace(state), null);
});

test('several cursors are handled together or not at all', () => {
  const state = EditorState.create({
    doc: 'a  b ',
    selection: EditorSelection.create([EditorSelection.cursor(2), EditorSelection.cursor(5)]),
    extensions: [EditorState.allowMultipleSelections.of(true)],
  });
  const transaction = pairOnInput(state, '$');
  assert.equal(transaction.state.doc.toString(), 'a $$ b $$');
  assert.deepEqual(transaction.state.selection.ranges.map((range) => range.head), [3, 8]);
});

test('a brace typed just before the closing dollar gets its partner', () => {
  // CodeMirror only closes a bracket in front of the characters the language lists.
  const bracket = (marked, open) => {
    const state = EditorState.create({ doc: marked.replace('|', ''), selection: EditorSelection.cursor(marked.indexOf('|')), extensions: latexLanguage });
    const transaction = insertBracket(state, open);
    return transaction ? show(transaction.state) : null;
  };
  assert.equal(bracket('$a^|$', '{'), '$a^{|}$');
  assert.equal(bracket('a_|& b', '{'), 'a_{|}& b');
  assert.equal(bracket('f|, g', '('), 'f(|), g');
  assert.equal(bracket('wrap |this', '{'), null);       // in front of text nothing is closed
});
