import assert from 'node:assert/strict';
import { test } from 'node:test';

import { EditorSelection, EditorState } from '../../vendor/codemirror/codemirror.js';
import { DEFAULT_SHORTCUTS, shortcutAt, shortcutList } from '../../src/editor/shortcuts.js';
import { plainText } from '../../src/editor/snippets.js';

const LIST = shortcutList(DEFAULT_SHORTCUTS);

const CURSOR = '\u2038';     // not "|": that is part of a trigger

/** What typing the last character before the cursor mark of `marked` would expand. */
function typed(marked, list = LIST) {
  const pos = marked.indexOf(CURSOR);
  const doc = marked.replace(CURSOR, '');
  const state = EditorState.create({ doc: doc.slice(0, pos - 1) + doc.slice(pos), selection: EditorSelection.cursor(pos - 1) });
  const found = shortcutAt(state, doc[pos - 1], list);
  return found && `${doc.slice(0, found.from)}${plainText(found.expansion)}${doc.slice(pos)}`;
}

test('the table is read longest trigger first', () => {
  assert.deepEqual(shortcutList({ '->': 'a', '|->': 'b', '=>': 'c' }).map(([trigger]) => trigger), ['|->', '->', '=>']);
});

test('entries that cannot work are left out', () => {
  const list = shortcutList({ a: 'one character', '->': '', '=>': 7, 'a b': 'space', '\\x': 'backslash', '{}': 'braces', '%%': 'comment', '$$': 'dollars', 'much too long': 'x', '::': '\\colon ' });
  assert.deepEqual(list, [['::', '\\colon ']]);
  assert.deepEqual(shortcutList(null), []);
  assert.deepEqual(shortcutList('->'), []);
});

test('a shortcut expands in a formula', () => {
  assert.equal(typed('$a ->‸$'), '$a \\to $');
  assert.equal(typed('$a =>‸$'), '$a \\implies $');
  assert.equal(typed('$x <=‸ y$'), '$x \\le  y$');
  assert.equal(typed('$x >=‸$'), '$x \\ge $');
  assert.equal(typed('$a ==‸$'), '$a \\equiv $');
  assert.equal(typed('$a <<‸$'), '$a \\ll $');
  assert.equal(typed('$a >>‸$'), '$a \\gg $');
  assert.equal(typed('$1, 2, ...‸$'), '$1, 2, \\dots $');
  assert.equal(typed('\\[ a //‸ \\]'), '\\[ a \\frac{}{} \\]');
  assert.equal(typed('\\begin{align}\n  f: x ->‸\n\\end{align}'), '\\begin{align}\n  f: x \\to \n\\end{align}');
});

test('the longest one that fits wins', () => {
  assert.equal(typed('$a -->‸$'), '$a \\longrightarrow $');
  assert.equal(typed('$a <->‸$'), '$a \\leftrightarrow $');
  const list = shortcutList({ ...DEFAULT_SHORTCUTS, '|->': '\\mapsto ' });
  assert.equal(typed('$x |->‸$', list), '$x \\mapsto $');
});

test('a bar is left to the absolute value it closes', () => {
  assert.equal(typed('$|x|->‸ 0$'), '$|x|\\to  0$');
  assert.equal(typed('$x |->‸ y$'), '$x |\\to  y$', 'which is why |-> is not in the table Lemma starts with');
  assert.equal('|->' in DEFAULT_SHORTCUTS, false);
});

test('a trigger of letters is a word of its own', () => {
  const list = shortcutList({ oo: '\\infty ', xx: '\\times ', 'o+': '\\oplus ' });
  assert.equal(typed('$a oo‸$', list), '$a \\infty $');
  assert.equal(typed('$oo‸$', list), '$\\infty $', 'at the start of the formula');
  assert.equal(typed('$2xx‸ 3$', list), '$2\\times  3$', 'after a digit');
  assert.equal(typed('$\\foo‸$', list), null, 'the end of a command\u2019s name');
  assert.equal(typed('$\\boxx‸$', list), null);
  assert.equal(typed('$zoo‸$', list), null, 'the end of a word');
  assert.equal(typed('$a@oo‸$', list), null);
  assert.equal(typed('$fo+‸$', list), null);
  assert.equal(typed('$f o+‸$', list), '$f \\oplus $');
  assert.equal(typed('$f(->‸$'), '$f(\\to $', 'one that starts with a sign fires anywhere');
  assert.equal(typed('$f->‸$'), '$f\\to $');
});

test('nothing expands outside a formula', () => {
  for (const text of ['a ->‸', 'see =>‸ this', '$a$ ->‸', '% $a ->‸', '\\verb|$a ->‸',
    '$a \\text{so ->‸}$', '\\begin{verbatim}\n$a ->‸\n\\end{verbatim}', '\\begin{verbatim}\n\n$a ->‸', '$a\n\nb ->‸',
    '\\begin{equation}\\label{a->‸}', '\\texttt{a ->‸}', '$a % so b ->‸\n$', '\\begin{align}\n  a % b ->‸\n\\end{align}']) {
    assert.equal(typed(text), null, text);
  }
});

test('...but does in a formula among words', () => {
  assert.equal(typed('$a \\text{if $x ->‸$}$'), '$a \\text{if $x \\to $}$');
  assert.equal(typed('\\section{Maps $A ->‸$}'), '\\section{Maps $A \\to $}');
  assert.equal(typed('\\begin{verbatim}\nx\n\\end{verbatim}\n\n$a ->‸$'), '\\begin{verbatim}\nx\n\\end{verbatim}\n\n$a \\to $');
});

test('what looks like a trigger but is not one', () => {
  assert.equal(typed('$a -‸$'), null, 'half of it');
  assert.equal(typed('$a >‸$'), null);
  assert.equal(typed('$a \\->‸$'), null, 'it starts with an escaped character');
  assert.equal(typed('$n!=‸$'), null, 'a factorial, then an equals sign');
  assert.equal(typed('$x<-‸$'), null, 'less than minus one');
  assert.equal(typed('$a ~~‸$'), null, 'two ties');
});

test('nothing expands with a selection, several cursors or a read-only note', () => {
  const state = (selection, extensions = []) => EditorState.create({ doc: '$a -$ $b -$', selection, extensions });
  assert.equal(shortcutAt(state(EditorSelection.range(1, 4)), '>', LIST), null);
  const several = EditorSelection.create([EditorSelection.cursor(4), EditorSelection.cursor(10)]);
  assert.equal(shortcutAt(state(several, [EditorState.allowMultipleSelections.of(true)]), '>', LIST), null);
  assert.equal(shortcutAt(state(EditorSelection.cursor(4), [EditorState.readOnly.of(true)]), '>', LIST), null);
  assert.notEqual(shortcutAt(state(EditorSelection.cursor(4)), '>', LIST), null);
  assert.equal(shortcutAt(state(EditorSelection.cursor(4)), '->', LIST), null, 'pasted text is not typing');
});

test('a table of one\'s own', () => {
  const list = shortcutList({ ...DEFAULT_SHORTCUTS, '!=': '\\ne ', '->': '\\rightarrow ' });
  assert.equal(typed('$a !=‸$', list), '$a \\ne $');
  assert.equal(typed('$a ->‸$', list), '$a \\rightarrow $');
});
