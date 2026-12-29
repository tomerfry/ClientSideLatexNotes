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

test('a delimiter typed after \\left gets its \\right', () => {
  assert.equal(type('$\\left|$', '('), '$\\left(| \\right)$');
  assert.equal(type('$\\left|$', '['), '$\\left[| \\right]$');
  assert.equal(type('$\\left|$', '|'), '$\\left|| \\right|$', 'a bar, then the cursor');
  assert.equal(type('$\\left\\|$', '{'), '$\\left\\{| \\right\\}$');
  assert.equal(type('\\[ \\left| \\]', '('), '\\[ \\left(| \\right) \\]');
});

test('...but only there, and only where there is room for it', () => {
  assert.equal(handled('$\\left|x$', '('), false, 'text follows: the editor decides');
  assert.equal(handled('$\\leftarrow|$', '('), false);
  assert.equal(handled('$\\\\left|$', '('), false, 'a line break, then the word left');
  assert.equal(handled('$left|$', '('), false);
  assert.equal(handled('$\\left|$', ')'), false);
});

test('...and not at all when that is switched off', () => {
  const off = (marked, text) => pairOnInput(at(marked), text, { leftRight: false });
  assert.equal(off('$\\left|$', '('), null);
  assert.equal(off('$\\left|$', '|'), null);
  assert.equal(show(off('$\\left\\|$', '{').state), '$\\left\\{|\\}$', 'an escaped brace is still closed by one');
  assert.equal(pairOnBackspace(at('$\\left(| \\right)$'), { leftRight: false }), null);
});

test('Backspace takes the \\right back with its delimiter', () => {
  assert.equal(backspace('$\\left(| \\right)$'), '$\\left|$');
  assert.equal(backspace('$\\left[| \\right]$'), '$\\left|$');
  assert.equal(backspace('$\\left\\{| \\right\\}$'), '$\\left|$');
  assert.equal(backspace('$\\left(| \\right]$'), null, 'not the one it was given');
  assert.equal(backspace('$\\left(a| \\right)$'), null, 'no longer empty');
  assert.equal(backspace('$\\\\left(| \\right)$'), null);
});

test('a \\right that is typed out takes the place of the one that was given', () => {
  assert.equal(type('$\\left( x \\right| \\right)$', ')'), '$\\left( x \\right)|$');
  assert.equal(type('$\\left( x\\right|\\right)$', ')'), '$\\left( x\\right)|$', 'with or without the space');
  assert.equal(type('$\\left[ a, b \\right| \\right]$', ')'), '$\\left[ a, b \\right)|$', 'it may close with another delimiter');
  assert.equal(type('$\\left\\{ x \\right| \\right\\}$', '\\'), '$\\left\\{ x \\right\\|$', 'a delimiter that is a command: at its backslash');
  assert.equal(type('$\\left\\{ x \\right\\|$', '}'), '$\\left\\{ x \\right\\}|$', '...and the rest of it is typed as ever');
  assert.equal(type('$f(x) = \\left\\{ a \\right| \\right\\}$', '.'), '$f(x) = \\left\\{ a \\right.|$', 'or none at all');
  assert.equal(type('$\\left( x \\right| \\right)$', '>'), '$\\left( x \\right>|$');
  assert.equal(type('\\[\n  \\left( a\n  \\right| \\right)\n\\]', ')'), '\\[\n  \\left( a\n  \\right)|\n\\]', 'the \\left stands on a line above');
  // A bar is both the mark of the cursor above and a delimiter, so this one is built by hand.
  const doc = '$\\left| x \\right \\right|$';
  const state = EditorState.create({ doc, selection: EditorSelection.cursor(doc.indexOf(' \\right|')) });
  assert.equal(pairOnInput(state, '|').state.doc.toString(), '$\\left| x \\right|$');
});

test('...but only where there is one \\right too many', () => {
  assert.equal(
    type('$\\left( \\left( x \\right| \\right) \\right)$', ')'), '$\\left( \\left( x \\right)| \\right)$',
    'two were given, one is typed: one of the given goes',
  );
  assert.equal(
    type('$\\left( \\left( x \\right| \\right)$', ')'), '$\\left( \\left( x \\right)| \\right)$',
    'as many as there are \\left: the one that follows closes the outer pair',
  );
  assert.equal(handled('$\\left( x \\right|$', ')'), false, 'nothing was given');
  assert.equal(handled('$a|$', '.'), false, 'a full stop is a full stop');
  assert.equal(handled('$a|$', '\\'), false);
  assert.equal(handled('$\\left( x \\right| \\right)$', 'a'), false, 'a letter goes on with the command: \\rightarrow');
  assert.equal(handled('$\\left( x \\right| + \\right)$', ')'), false, 'what follows is not at the cursor');
  assert.equal(handled('$\\left( x \\\\right| \\right)$', ')'), false, 'a line break, then the word right');
  assert.equal(handled('$\\left( x \\rightarrow| \\right)$', ')'), false);
  assert.equal(handled('$\\left( x \\right| \\right)$', '('), false, 'an opening one is another matter');
  assert.equal(
    type('$\\left( \\left( x$\n\n$\\left( y \\right| \\right)$', ')'), '$\\left( \\left( x$\n\n$\\left( y \\right)|$',
    'what another paragraph lacks does not count',
  );
  assert.equal(handled('$x % \\left(\n \\left( y \\right| \\right)$', ')'), true, 'nor does a \\left in a comment');
  assert.equal(pairOnInput(at('$\\left( x \\right| \\right)$'), ')', { leftRight: false }), null);
});
