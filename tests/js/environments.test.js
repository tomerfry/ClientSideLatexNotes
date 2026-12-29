import assert from 'node:assert/strict';
import { test } from 'node:test';

import { EditorSelection, EditorState, indentUnit } from '../../vendor/codemirror/codemirror.js';
import {
  closeEnvironmentOnEnter, continueListOnEnter, environmentTokens, lacksEnd, orphanEnd, pairTokens, renameWithPartner,
  standsWith, startedItem, surePartner,
} from '../../src/editor/environments.js';

/** Build a state from text in which `|` marks the cursor (or two mark a selection). */
function at(marked, extensions = []) {
  const first = marked.indexOf('|');
  const second = marked.indexOf('|', first + 1);
  const doc = marked.replaceAll('|', '');
  const selection = second < 0 ? EditorSelection.cursor(first) : EditorSelection.range(first, second - 1);
  return EditorState.create({ doc, selection, extensions });
}

function show(state) {
  const { from, to } = state.selection.main;
  const text = state.doc.toString();
  return from === to ? `${text.slice(0, from)}|${text.slice(from)}` : `${text.slice(0, from)}|${text.slice(from, to)}|${text.slice(to)}`;
}

const names = (text) => environmentTokens(text).map((token) => `${token.kind}:${token.name}`);

/** For each \begin and \end of `text`, the index of its partner. */
const pairs = (text) => pairTokens(environmentTokens(text));

test('every \\begin and \\end is found, with where its name is', () => {
  const text = 'a \\begin{align*} x \\end {align*}';
  const [begin, end] = environmentTokens(text);
  assert.deepEqual(begin, { kind: 'begin', name: 'align*', raw: 'align*', from: 2, to: 16, nameFrom: 9, nameTo: 15 });
  assert.equal(text.slice(end.nameFrom, end.nameTo), 'align*');
  assert.deepEqual(names('\\begin{ a }\\end{}'), ['begin:a', 'end:']);
  assert.equal(environmentTokens('\\begin{ a }')[0].raw, ' a ');
});

test('what is not LaTeX holds no environment', () => {
  assert.deepEqual(names('% \\begin{a}\n\\begin{b} % \\end{b}'), ['begin:b']);
  assert.deepEqual(names('50\\% \\begin{a}'), ['begin:a'], 'an escaped percent sign starts no comment');
  assert.deepEqual(names('x \\\\begin{a} \\\\\\end{b}'), ['end:b'], 'after a line break, begin is a word');
  assert.deepEqual(names('\\verb|\\begin{a}| \\begin{b}'), ['begin:b']);
  assert.deepEqual(names('\\begin{verbatim}\n\\begin{a}\n\\end{b}\n\\end{verbatim}\n\\end{c}'), ['begin:verbatim', 'end:verbatim', 'end:c']);
  assert.deepEqual(names('\\begin{lstlisting}\n\\begin{a}'), ['begin:lstlisting'], 'verbatim text that never ends');
  assert.deepEqual(names('\\begin{a\nb}'), [], 'a name does not span lines');
});

test('an \\end closes the nearest \\begin of its name', () => {
  assert.deepEqual(pairs('\\begin{a}\\begin{b}\\end{b}\\end{a}'), [3, 2, 1, 0]);
  assert.deepEqual(pairs('\\begin{a}\\begin{a}\\end{a}'), [-1, 2, 1], 'the inner one');
  assert.deepEqual(pairs('\\begin{a}\\begin{b}\\end{a}'), [2, -1, 0], 'what was open inside stays unclosed');
  assert.deepEqual(pairs('\\end{a}\\begin{a}'), [-1, -1]);
  assert.deepEqual(pairs('\\begin{a}\\end{b}\\end{a}'), [2, -1, 0]);
});

test('lacksEnd counts', () => {
  const count = (text, name) => lacksEnd(environmentTokens(text), name);
  assert.equal(count('\\begin{a}', 'a'), true);
  assert.equal(count('\\begin{a}\\end{a}', 'a'), false);
  assert.equal(count('\\begin{a}\\begin{a}\\end{a}', 'a'), true);
  assert.equal(count('\\end{a}\\begin{a}', 'a'), false, 'one of each: where they stand is another question');
  assert.equal(count('\\begin{a}\\end{b}', 'a'), true);
});

test('a partner is sure only when nothing else could be it', () => {
  const sure = (text, index) => {
    const tokens = environmentTokens(text);
    return surePartner(tokens, pairTokens(tokens), index);
  };
  assert.equal(sure('\\begin{a} x \\end{a}', 0), 1);
  assert.equal(sure('\\begin{a} x \\end{a}', 1), 0);
  assert.equal(sure('\\begin{a}\\begin{a}\\end{a}\\end{a}', 0), 3);
  assert.equal(sure('\\begin{a} x', 0), -1);
  assert.equal(sure('\\begin{a}\\begin{a}\\end{a}', 1), -1, 'the \\end may be the outer one\'s');
  assert.equal(sure('\\begin{a}\\end{a}\\end{a}', 0), -1, 'a second \\end of that name closes nothing');
  assert.equal(sure('\\begin{a}\\end{a}\\begin{b}', 0), 1, 'another name does not matter');
  assert.equal(sure('\\begin{ a}\\end{a}', 0), -1, 'written differently: an edit would not fit');
});

test('...and what stands elsewhere is another matter', () => {
  const sure = (text, index) => {
    const tokens = environmentTokens(text);
    return surePartner(tokens, pairTokens(tokens), index);
  };
  assert.equal(sure('\\begin{a}\\end{a}\\begin{a}', 0), 1, 'one of its name that is opened later');
  assert.equal(sure('\\end{a}\\begin{a}\\end{a}', 1), 2, 'a stray \\end before it');
  assert.equal(sure('\\begin{b}\\begin{a}\\end{a}', 1), 2, 'an open one of another name around it');
  assert.equal(sure('\\begin{a}\\end{a}\\end{b}', 0), 1);
  // \end{aligned} is being typed for the inner one and reads \end{align} on the way.
  assert.equal(sure('\\begin{align}\\begin{aligned}\\end{align}', 0), -1, 'something is open in between');
  assert.equal(sure('\\begin{align}\\begin{aligned}\\end{align}', 2), -1);
  assert.equal(sure('\\begin{a}\\end{b}\\end{a}', 0), -1, 'or an \\end in between closes nothing');
});

test('where the pairing is in doubt, the indentation says whose an \\end is', () => {
  const stands = (text) => {
    const tokens = environmentTokens(text);
    return standsWith(text, tokens, tokens.length - 2, tokens.length - 1);
  };
  assert.equal(stands('\\begin{a}\n\\end{a}'), true);
  assert.equal(stands('  \\begin{a}\n  \\end{a}'), true);
  assert.equal(stands('\\begin{a}\n  \\begin{a}\n\\end{a}'), false, 'further left: it closes what is around');
  assert.equal(stands('\\begin{a}\n\t\\begin{a}\n\\end{a}'), false);
  assert.equal(stands('\\begin{a}\n\\begin{a}\n  \\end{a}'), true);
  assert.equal(stands('text \\begin{a} x \\end{a}'), true, 'on one line');
});

test('an \\end without a \\begin, where this one\'s would be', () => {
  const orphan = (text, index = 0) => {
    const tokens = environmentTokens(text);
    return orphanEnd(tokens, pairTokens(tokens), index);
  };
  assert.equal(orphan('\\begin{al} x \\end{align}'), 1);
  assert.equal(orphan('\\begin{al} \\begin{b}\\end{b} \\end{align}'), 3, 'past what is closed inside');
  assert.equal(orphan('\\begin{al} x'), -1);
  assert.equal(orphan('\\begin{al} \\begin{b} \\end{c}'), -1, 'that one may be the \\end of b');
  assert.equal(orphan('\\begin{al} \\begin{b} \\end{c} \\end{d}'), 3);
  assert.equal(orphan('\\begin{o} \\begin{al} \\end{o} \\end{x}', 1), -1, 'outside what encloses it');
  assert.equal(orphan('\\end{x} \\begin{al}', 1), -1, 'before it');
});

/* ── Enter after \begin{...} ──────────────────────────────────────────── */

const two = indentUnit.of('  ');

function enter(marked, options) {
  const state = at(marked, [two]);
  const transaction = closeEnvironmentOnEnter(state, options);
  return transaction ? show(transaction.state) : null;
}

test('Enter after \\begin{name} closes the environment', () => {
  assert.equal(enter('\\begin{align}|'), '\\begin{align}\n  |\n\\end{align}');
  assert.equal(enter('  \\begin{align}|'), '  \\begin{align}\n    |\n  \\end{align}');
  assert.equal(enter('text \\begin{center}|'), 'text \\begin{center}\n  |\n\\end{center}');
  assert.equal(enter('\\begin{align}  |  '), '\\begin{align}  \n  |\n\\end{align}  ');
});

test('...after its arguments too', () => {
  assert.equal(enter('\\begin{tabular}{cc}|'), '\\begin{tabular}{cc}\n  |\n\\end{tabular}');
  assert.equal(enter('\\begin{theorem}[Euclid]|'), '\\begin{theorem}[Euclid]\n  |\n\\end{theorem}');
  assert.equal(enter('\\begin{minipage}[t]{0.5\\linewidth}|'), '\\begin{minipage}[t]{0.5\\linewidth}\n  |\n\\end{minipage}');
  assert.equal(enter('\\begin{tabular}{@{}l@{}}|'), '\\begin{tabular}{@{}l@{}}\n  |\n\\end{tabular}', 'braces in an argument');
});

test('...and after the label that names it', () => {
  assert.equal(enter('\\begin{align}\\label{eq:x}|'), '\\begin{align}\\label{eq:x}\n  |\n\\end{align}');
  assert.equal(enter('\\begin{theorem}[Euclid] \\label{thm:primes}|'), '\\begin{theorem}[Euclid] \\label{thm:primes}\n  |\n\\end{theorem}');
  assert.equal(enter('\\begin{equation}\\label{eq:x} a|'), null, 'not after its first words');
  assert.equal(enter('\\begin{equation}\\label{eq:x|}'), null, 'not from inside the label');
});

test('...and from inside the braces, when Enter says the name is complete', () => {
  assert.equal(enter('\\begin{align|}'), '\\begin{align}\n  |\n\\end{align}');
  assert.equal(enter('\\begin{|}'), null, 'no name yet');
  assert.equal(enter('\\begin{tabular}{c|}'), null, 'that brace closes an argument, not the name');
});

test('a list starts with its first item', () => {
  assert.equal(enter('\\begin{itemize}|'), '\\begin{itemize}\n  \\item |\n\\end{itemize}');
  assert.equal(enter('\\begin{enumerate}[a)]|'), '\\begin{enumerate}[a)]\n  \\item |\n\\end{enumerate}');
  assert.equal(enter('\\begin{itemize}|', { items: false }), '\\begin{itemize}\n  |\n\\end{itemize}');
});

test('the inside is indented only if environments are', () => {
  assert.equal(enter('  \\begin{align}|', { indent: false }), '  \\begin{align}\n  |\n  \\end{align}');
  assert.equal(enter('\\begin{document}|'), '\\begin{document}\n|\n\\end{document}');
});

test('verbatim text starts at the margin', () => {
  assert.equal(enter('  \\begin{verbatim}|'), '  \\begin{verbatim}\n|\n  \\end{verbatim}');
});

test('an environment that has its \\end is left alone', () => {
  assert.equal(enter('\\begin{align}|\n  x\n\\end{align}'), null);
  assert.equal(enter('\\begin{a}|\n\\begin{b}\nx\n\\end{b}\n\\end{a}'), null);
  assert.equal(enter('\\begin{align}| x'), null, 'text follows on the line');
  assert.equal(enter('\\begin{align} x|'), null);
  assert.equal(enter('% \\begin{align}|'), null);
  assert.equal(enter('\\begin{verbatim}\n\\begin{align}|\n\\end{verbatim}'), null);
  assert.equal(enter('\\\\begin{align}|'), null);
  assert.equal(enter('\\begin{align}|', undefined), '\\begin{align}\n  |\n\\end{align}');
});

test('a new one gets its \\end though others of its name are closed', () => {
  assert.equal(
    enter('\\begin{align}|\ntext\n\\begin{align}\n  x\n\\end{align}'),
    '\\begin{align}\n  |\n\\end{align}\ntext\n\\begin{align}\n  x\n\\end{align}',
  );
});

test('a nested one of the same name: the indentation says whose \\end that is', () => {
  assert.equal(
    enter('\\begin{itemize}\n  \\item a\n  \\begin{itemize}|\n\\end{itemize}'),
    '\\begin{itemize}\n  \\item a\n  \\begin{itemize}\n    \\item |\n  \\end{itemize}\n\\end{itemize}',
  );
  // Here the \end stands where this \begin does: it is the outer one that lacks its \end.
  assert.equal(enter('\\begin{itemize}\n\\item a\n\\begin{itemize}|\n\\end{itemize}'), null);
});

test('\\begin{document} is closed at once only in an empty note', () => {
  assert.equal(enter('\\begin{document}|\n\nwords'), null);
  assert.equal(enter('\\documentclass{article}\n\\begin{document}|\n'), '\\documentclass{article}\n\\begin{document}\n|\n\\end{document}\n');
});

test('nothing is closed with a selection, several cursors or a read-only note', () => {
  assert.equal(enter('|\\begin{align}|'), null);
  const several = EditorState.create({
    doc: '\\begin{a}\n\\begin{b}',
    selection: EditorSelection.create([EditorSelection.cursor(9), EditorSelection.cursor(19)]),
    extensions: [EditorState.allowMultipleSelections.of(true)],
  });
  assert.equal(closeEnvironmentOnEnter(several), null);
  assert.equal(closeEnvironmentOnEnter(at('\\begin{a}|', [EditorState.readOnly.of(true)])), null);
});

/* ── Enter in a list ──────────────────────────────────────────────────── */

function item(marked, extensions = [startedItem]) {
  const transaction = continueListOnEnter(at(marked, extensions));
  return transaction ? show(transaction.state) : null;
}

/** Enter, `times` over. Where the reflex declines, a plain line break stands in for the editor's. */
function enters(marked, times) {
  let state = at(marked, [startedItem]);
  for (let i = 0; i < times; i += 1) {
    state = (continueListOnEnter(state) ?? state.update(state.replaceSelection('\n'))).state;
  }
  return show(state);
}

test('Enter at the end of an item starts the next', () => {
  assert.equal(item('\\item first|'), '\\item first\n\\item |');
  assert.equal(item('  \\item first|  '), '  \\item first\n  \\item |  ');
  assert.equal(item('\t\\item $a$|'), '\t\\item $a$\n\t\\item |');
});

test('...with a label of its own if the last one had one', () => {
  assert.equal(item('\\item[Term] meaning|'), '\\item[Term] meaning\n\\item[|] ');
});

test('Enter again, on the item it started, ends the list', () => {
  assert.equal(enters('\\begin{itemize}\n  \\item a|\n\\end{itemize}', 2), '\\begin{itemize}\n  \\item a\n\\end{itemize}|');
  assert.equal(enters('\\begin{itemize}\n  \\item a|\n\\end{itemize}\nafter', 2), '\\begin{itemize}\n  \\item a\n\\end{itemize}|\nafter');
  assert.equal(
    enters('  \\item[Term] meaning|\n  \\end{description}', 2), '  \\item[Term] meaning\n  \\end{description}|',
    'one with a label goes whole, brackets and all',
  );
});

test('...and in the middle of one just takes the item away', () => {
  assert.equal(enters('  \\item a|\n  \\item c', 2), '  \\item a\n  |\n  \\item c');
  assert.equal(enters('\\item a|', 2), '\\item a\n|');
  assert.equal(enters('\\item[x] a|\n\\item[y] b', 2), '\\item[x] a\n|\n\\item[y] b');
  assert.equal(enters('\\item a|', 3), '\\item a\n\n|', 'after that, Enter is a line break again');
});

test('an empty item the writer typed is theirs', () => {
  assert.equal(item('\\item |'), null);
  assert.equal(item('\\begin{itemize}\n  \\item a\n  \\item|\n\\end{itemize}'), null);
  assert.equal(item('  \\item[] |\n  \\end{description}'), null);
  assert.equal(enters('\\begin{itemize}\n  \\item|\n\\end{itemize}', 1), '\\begin{itemize}\n  \\item\n|\n\\end{itemize}', 'Enter is a line break there');
});

test('the item is taken away only right after it was started', () => {
  let state = continueListOnEnter(at('\\item a|', [startedItem])).state;
  const pos = state.selection.main.head;
  assert.equal(state.field(startedItem), pos);

  // Something was typed in it and deleted again.
  let typed = state.update(state.replaceSelection('x')).state;
  assert.equal(typed.field(startedItem), -1);
  typed = typed.update({ changes: { from: pos, to: pos + 1 } }).state;
  assert.equal(show(typed), '\\item a\n\\item |');
  assert.equal(continueListOnEnter(typed), null);

  // The cursor went elsewhere and came back.
  state = state.update({ selection: EditorSelection.cursor(0) }).state;
  state = state.update({ selection: EditorSelection.cursor(pos) }).state;
  assert.equal(continueListOnEnter(state), null);

  // Without the field nothing is ever taken away.
  assert.equal(item('\\item |', []), null);
});

test('the first item of a new list stays', () => {
  const state = closeEnvironmentOnEnter(at('\\begin{itemize}|', [two, startedItem])).state;
  assert.equal(show(state), '\\begin{itemize}\n  \\item |\n\\end{itemize}');
  assert.equal(continueListOnEnter(state), null, 'a list without an item is an error');
});

test('no item follows a line that goes on below', () => {
  assert.equal(item('\\item \\textbf{a|'), null, 'an open group');
  assert.equal(item('\\item see \\[ x|'), null, 'an open formula');
  assert.equal(item('\\item $a|'), null);
  assert.equal(item('\\item \\begin{tabular}{cc} a & b|'), null, 'an open environment');
  assert.equal(item('  \\item a \\end{itemize}|'), null, 'the list ends on this line');
  assert.equal(item('\\item a}|'), null, 'a group that was opened above ends here');
  assert.equal(item('\\item $a$ and \\textbf{b}|'), '\\item $a$ and \\textbf{b}\n\\item |');
  assert.equal(item('\\item \\begin{center} x \\end{center}|'), '\\item \\begin{center} x \\end{center}\n\\item |');
  assert.equal(item('\\item the set \\{ a|'), '\\item the set \\{ a\n\\item |', 'an escaped brace opens nothing');
  assert.equal(item('\\item write \\verb+{+ for it|'), '\\item write \\verb+{+ for it\n\\item |', 'nor does one in \\verb');
});

test('other lines are left to the editor', () => {
  assert.equal(item('\\item first| and more'), null, 'in the middle of a line');
  assert.equal(item('text \\item first|'), null, 'the item does not start the line');
  assert.equal(item('\\itemsep 2pt|'), null);
  assert.equal(item('% \\item first|'), null);
  assert.equal(item('\\item first % note|'), null);
  assert.equal(item('\\begin{verbatim}\n\\item first|\n\\end{verbatim}'), null);
  assert.equal(item('|\\item first|'), null);
});

/* ── renaming both ends ───────────────────────────────────────────────── */

const renaming = EditorState.transactionFilter.of(renameWithPartner);

/** Apply a change to `doc` as the user would type it; the text afterwards. */
function edit(doc, change, userEvent = 'input.type') {
  const state = EditorState.create({ doc, extensions: [renaming] });
  return state.update({ changes: change, userEvent }).state.doc.toString();
}

test('typing in the name of \\begin changes its \\end too', () => {
  assert.equal(edit('\\begin{align} x \\end{align}', { from: 12, insert: '*' }), '\\begin{align*} x \\end{align*}');
  assert.equal(edit('\\begin{align} x \\end{align}', { from: 7, to: 12, insert: 'gather' }), '\\begin{gather} x \\end{gather}');
  assert.equal(edit('\\begin{align} x \\end{align}', { from: 11, to: 12 }, 'delete.backward'), '\\begin{alig} x \\end{alig}');
  assert.equal(edit('\\begin{} x \\end{}', { from: 7, insert: 'a' }), '\\begin{a} x \\end{a}');
});

test('...and the other way round', () => {
  assert.equal(edit('\\begin{align} x \\end{align}', { from: 26, insert: '*' }), '\\begin{align*} x \\end{align*}');
  assert.equal(edit('\\begin{a}\\begin{b}\\end{b}\\end{a}', { from: 31, insert: 'x' }), '\\begin{ax}\\begin{b}\\end{b}\\end{ax}');
});

test('a paste into the name counts as typing', () => {
  assert.equal(edit('\\begin{} x \\end{}', { from: 7, insert: 'theorem' }, 'input.paste'), '\\begin{theorem} x \\end{theorem}');
});

test('it is one step to undo', () => {
  const state = EditorState.create({ doc: '\\begin{a} x \\end{a}', extensions: [renaming] });
  const transaction = state.update({ changes: { from: 8, insert: 'b' }, userEvent: 'input.type' });
  let changes = 0;
  transaction.changes.iterChanges(() => { changes += 1; });
  assert.equal(changes, 2);
  assert.equal(transaction.state.selection.main.head, 0, 'the selection stays the transaction\'s own');
});

test('only a sure partner is touched', () => {
  const same = (doc, change, userEvent) => assert.equal(edit(doc, change, userEvent), EditorState.create({ doc }).update({ changes: change }).state.doc.toString());
  same('\\begin{align} x', { from: 12, insert: '*' });
  same('\\begin{a}\n\\begin{a}\n\\end{a}', { from: 18, insert: 'b' });        // the \end may be the outer one's
  same('\\begin{a}\\end{a}\\end{a}', { from: 8, insert: 'b' });
  same('\\begin{ a} x \\end{a}', { from: 9, insert: 'b' });                    // written differently
});

test('an \\end typed for the inner one does not rename the outer one on the way', () => {
  const same = (doc, change) => assert.equal(edit(doc, change), EditorState.create({ doc }).update({ changes: change }).state.doc.toString());
  const doc = '\\begin{align}\n  \\begin{aligned}\n    x\n  \\end{align}';
  same(doc, { from: doc.length - 1, insert: 'e' });                              // on its way to \end{aligned}
  const closed = `${doc}\n\\end{align}`;
  same(closed, { from: doc.length - 1, insert: 'e' });
  assert.equal(
    edit('\\begin{a} x \\end{a} \\begin{a}', { from: 8, insert: 'b' }), '\\begin{ab} x \\end{ab} \\begin{a}',
    'one that is opened further down is no reason to hold back',
  );
});

test('only typing in a name counts', () => {
  const same = (doc, change, userEvent) => assert.equal(edit(doc, change, userEvent), EditorState.create({ doc }).update({ changes: change }).state.doc.toString());
  same('\\begin{align} x \\end{align}', { from: 14, insert: 'y' });           // not in a name
  same('\\begin{align} x \\end{align}', { from: 12, insert: '}' });           // ends the name
  same('\\begin{align} x \\end{align}', { from: 12, insert: '\n' });
  same('\\begin{align} x \\end{align}', { from: 10, to: 14 });                 // reaches out of the name
  same('\\begin{align} x \\end{align}', { from: 12, insert: '*' }, 'input.complete');   // the completion renames both itself
  same('\\begin{align} x \\end{align}', { from: 12, insert: '*' }, 'undo');
  same('\\begin{align} x \\end{align}', [{ from: 12, insert: '*' }, { from: 15, insert: 'y' }]);
  same('% \\begin{a} x\n\\end{a}', { from: 10, insert: 'b' });
});
