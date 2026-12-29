import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  EditorSelection, EditorState, IndentContext, Text, ensureSyntaxTree, indentSelection, indentUnit, insertNewlineAndIndent,
} from '../../vendor/codemirror/codemirror.js';
import {
  closesAtStart, foldRangeAt, indentDelta, latexIndent, latexIndentation, latexLanguage, stripComment,
} from '../../src/editor/latex-language.js';

/** [[token name, text], ...] for every highlighted token of `doc`. */
function tokens(doc) {
  const state = EditorState.create({ doc, extensions: [latexLanguage] });
  const tree = ensureSyntaxTree(state, doc.length, 5000);
  const out = [];
  tree.iterate({
    enter(node) {
      if (node.node.parent !== null) out.push([node.name.replace(/^tex/, ''), doc.slice(node.from, node.to)]);
    },
  });
  return out;
}

const named = (doc, name) => tokens(doc).filter(([type]) => type === name).map(([, text]) => text);

test('commands, braces and comments', () => {
  assert.deepEqual(tokens('\\emph{word} % note'), [
    ['Command', '\\emph'], ['Brace', '{'], ['Brace', '}'], ['Comment', '% note'],
  ]);
  assert.deepEqual(named('50\\% off % real comment', 'Comment'), ['% real comment']);
  assert.deepEqual(named('\\% \\$ \\& a~b', 'Escape'), ['\\%', '\\$', '\\&', '~']);
});

test('inline and display math in all four spellings', () => {
  assert.deepEqual(tokens('$x_1 + 2$'), [
    ['MathDelimiter', '$'], ['Math', 'x'], ['Operator', '_'], ['Number', '1'], ['Math', '+'], ['Number', '2'], ['MathDelimiter', '$'],
  ]);
  assert.deepEqual(named('a \\(b\\) c \\[d\\] e $$f$$ g', 'Math'), ['b', 'd', 'f']);
  assert.deepEqual(named('$\\alpha + \\frac{1}{2}$ \\alpha', 'MathCommand'), ['\\alpha', '\\frac']);
  assert.deepEqual(named('$\\alpha$ \\alpha', 'Command'), ['\\alpha']);
  assert.deepEqual(named('$3.14$ and 42', 'Number'), ['3.14']);
});

test('an escaped dollar is not math', () => {
  assert.deepEqual(named('costs \\$5 and \\$6', 'Math'), []);
});

test('unclosed inline math ends with the paragraph', () => {
  assert.deepEqual(named('a $b c\n\nd e $f$', 'Math'), ['b', 'c', 'f']);
});

test('a line of nothing but spaces ends the paragraph too', () => {
  assert.deepEqual(named('a $b c\n  \t \nd e $f$', 'Math'), ['b', 'c', 'f']);
  assert.deepEqual(named('\\section{open\n   \nplain', 'Heading'), ['open']);
  // ...but inside a verbatim environment it is just a line
  assert.deepEqual(named('\\begin{verbatim}\n$a\n   \nb$\n\\end{verbatim}', 'Math'), []);
  assert.deepEqual(named('\\begin{verbatim}\n$a\n   \nb$\n\\end{verbatim}', 'Verbatim'), ['$a', '   ', 'b$']);
});

test('math environments switch to math, their names are marked', () => {
  const doc = '\\begin{align*}\n  a &= b\n\\end{align*}\nafter';
  assert.deepEqual(named(doc, 'EnvKeyword'), ['\\begin', '\\end']);
  assert.deepEqual(named(doc, 'EnvName'), ['align*', 'align*']);
  assert.deepEqual(named(doc, 'Math'), ['a', '=', 'b']);
  assert.deepEqual(named(doc, 'Operator'), ['&']);
});

test('inner environments do not end the formula', () => {
  const doc = '\\begin{equation}\\begin{pmatrix}a\\end{pmatrix} b\\end{equation} c';
  assert.deepEqual(named(doc, 'Math'), ['a', 'b']);
});

test('text environments are not math', () => {
  assert.deepEqual(named('\\begin{theorem}\nx = y\n\\end{theorem}', 'Math'), []);
  assert.deepEqual(named('\\begin{theorem}\nx = y\n\\end{theorem}', 'EnvName'), ['theorem', 'theorem']);
});

test('\\text inside a formula reads as text', () => {
  assert.deepEqual(named('$a \\text{ if } b$', 'Math'), ['a', 'b']);
});

test('verbatim is left alone until its \\end', () => {
  const doc = '\\begin{verbatim}\n$x$ \\foo % not a comment\n\\end{verbatim} $y$';
  assert.deepEqual(named(doc, 'Verbatim'), ['$x$ \\foo % not a comment']);
  assert.deepEqual(named(doc, 'Math'), ['y']);
  assert.deepEqual(named('\\verb|$x$| $y$', 'Verbatim'), ['\\verb|$x$|']);
  assert.deepEqual(named('\\begin{comment}\nhidden $x$\n\\end{comment}', 'Comment'), ['hidden $x$']);
});

test('headings and keys are told apart from text', () => {
  assert.deepEqual(named('\\section{The $L^2$ norm} text', 'Heading'), ['The', 'norm']);
  assert.deepEqual(named('\\section*{Starred}', 'Heading'), ['Starred']);
  assert.deepEqual(named('\\section[Short]{Long title}', 'Heading'), ['Long', 'title']);
  assert.deepEqual(named('\\label{sec:a} \\ref{eq:b} \\cite[p.~3]{knuth}', 'Argument'), ['sec:a', 'eq:b', 'knuth']);
  assert.deepEqual(named('\\includegraphics[width=3cm]{a.png}', 'Argument'), ['a.png']);
  assert.deepEqual(named('\\begin{equation}\\label{eq:1} x\\end{equation}', 'Argument'), ['eq:1']);
  assert.deepEqual(named('\\href{https://a.b}{text}', 'Argument'), ['https://a.b']);
});

test('a command without its argument does not capture a later group', () => {
  assert.deepEqual(named('\\label text {group}', 'Argument'), []);
  assert.deepEqual(named('\\section\n\ntext {group}', 'Heading'), []);
});

test('every character is consumed, whatever the input', () => {
  for (const doc of ['\\', '$', '{', '}}}', '\\begin{', '\\end', '\\verb', '\\verb|x', '$$', '\\[', '%', '\\begin{verbatim}', '&^_~#', '\u00e9\u4e2d\ud83d\ude00 $\u03b1$']) {
    const state = EditorState.create({ doc, extensions: [latexLanguage] });
    assert.equal(ensureSyntaxTree(state, doc.length, 5000).length, doc.length, JSON.stringify(doc));
  }
});

test('stripComment keeps escaped percent signs', () => {
  assert.equal(stripComment('a 50\\% b % c'), 'a 50\\% b ');
  assert.equal(stripComment('no comment'), 'no comment');
  assert.equal(stripComment('\\\\% c'), '\\\\');
});

/* ── folding ───────────────────────────────────────────────── */

const lines = (...list) => Text.of(list);
const folded = (doc, number) => {
  const range = foldRangeAt(doc, number);
  return range && doc.sliceString(range.from, range.to);
};

test('an environment folds up to the line before its \\end', () => {
  const doc = lines('\\begin{proof}', 'a', '\\begin{proof}', 'b', '\\end{proof}', 'c', '\\end{proof}', 'after');
  assert.equal(folded(doc, 1), '\na\n\\begin{proof}\nb\n\\end{proof}\nc');
  assert.equal(folded(doc, 3), '\nb');
  assert.equal(folded(doc, 2), null);
});

test('an environment closed on its own or the next line has nothing to fold', () => {
  assert.equal(folded(lines('\\begin{x} a \\end{x}', 'b'), 1), null);
  assert.equal(folded(lines('\\begin{x}', '\\end{x}'), 1), null);
  assert.equal(folded(lines('\\begin{x}', 'never closed'), 1), null);
  assert.equal(folded(lines('% \\begin{x}', 'a', '\\end{x}'), 1), null);
});

test('a section folds up to the next heading of its level or above', () => {
  const doc = lines('\\section{A}', 'a', '\\subsection{A1}', 'b', '', '\\section{B}', 'c', '', '');
  assert.equal(folded(doc, 1), '\na\n\\subsection{A1}\nb');
  assert.equal(folded(doc, 3), '\nb');
  assert.equal(folded(doc, 6), '\nc');
  assert.equal(folded(lines('\\section{A}', '\\section{B}'), 1), null);
  assert.equal(folded(lines('\\section{A}', 'a', '\\end{document}'), 1), '\na');
});

/* ── indentation ───────────────────────────────────────────── */

test('indentDelta: what a line does to the one after it', () => {
  assert.equal(indentDelta('\\begin{itemize}'), 1);
  assert.equal(indentDelta('  \\begin{theorem}[Name]\\label{t}'), 1);
  assert.equal(indentDelta('\\begin{document}'), 0);
  assert.equal(indentDelta('\\begin{x} a \\end{x}'), 0);
  assert.equal(indentDelta('\\end{itemize}'), 0);
  assert.equal(indentDelta('\\end{itemize} \\begin{enumerate}'), 1);
  assert.equal(indentDelta('text \\end{itemize}'), -1);
  assert.equal(indentDelta('\\['), 1);
  assert.equal(indentDelta('\\[ x \\]'), 0);
  assert.equal(indentDelta('a \\\\[2pt]'), 0);
  assert.equal(indentDelta('% \\begin{itemize}'), 0);
  assert.equal(closesAtStart('  \\end{itemize}'), true);
  assert.equal(closesAtStart('\\]'), true);
  assert.equal(closesAtStart('\\end{document}'), false);
  assert.equal(closesAtStart('text \\end{x}'), false);
});

function indentAfterEnter(doc, pos, unit = 2) {
  const state = EditorState.create({ doc, extensions: [indentUnit.of(' '.repeat(unit))] });
  return latexIndentation(new IndentContext(state, { simulateBreak: pos }), pos);
}

function reindent(doc, lineNumber) {
  const state = EditorState.create({ doc, extensions: [indentUnit.of('  ')] });
  const pos = state.doc.line(lineNumber).from;
  return latexIndentation(new IndentContext(state), pos);
}

test('Enter indents after \\begin and keeps the level otherwise', () => {
  assert.equal(indentAfterEnter('\\begin{itemize}', 15), 2);
  assert.equal(indentAfterEnter('  \\begin{itemize}', 17), 4);
  assert.equal(indentAfterEnter('  \\item one', 11), 2);
  assert.equal(indentAfterEnter('    \\end{itemize}', 17), 4);
  assert.equal(indentAfterEnter('\\begin{itemize}', 15, 4), 4);
  assert.equal(indentAfterEnter('\\[', 2), 2);
  // Enter between \begin{x} and \end{x}: the closing line goes back out
  assert.equal(indentAfterEnter('\\begin{x}\\end{x}', 9), 0);
});

/** The document after a command ran with the cursor at `pos`, or with `selection`. */
function after(command, doc, selection) {
  let state = EditorState.create({
    doc, selection: typeof selection === 'number' ? { anchor: selection } : selection,
    extensions: [latexIndent, indentUnit.of('  ')],
  });
  command({ state, dispatch: (transaction) => { state = transaction.state; } });
  return state.doc.toString();
}

test('Enter inside a line\u2019s indentation leaves the line indented as it was', () => {
  // The editor drops the spaces around the cursor and asks how far to indent what follows.
  assert.equal(after(insertNewlineAndIndent, '\\begin{a}\n    deep', 10), '\\begin{a}\n\n    deep');
  assert.equal(after(insertNewlineAndIndent, '\\begin{a}\n    deep', 12), '\\begin{a}\n  \n    deep');
  assert.equal(after(insertNewlineAndIndent, '\\begin{a}\n    deep', 14), '\\begin{a}\n    \n    deep');
  assert.equal(after(insertNewlineAndIndent, '    \\end{a}', 0), '\n    \\end{a}');
  assert.equal(after(insertNewlineAndIndent, '  \\item a', 2), '\n  \\item a');
  // ...while Enter after some text still indents by what that text opens
  assert.equal(after(insertNewlineAndIndent, '  \\begin{a}x', 11), '  \\begin{a}\n    x');
  assert.equal(after(insertNewlineAndIndent, '  one two', 5), '  one\n  two');
  // an empty line inside an environment keeps its level
  assert.equal(after(insertNewlineAndIndent, '\\begin{a}\n  \n\\end{a}', 12), '\\begin{a}\n\n  \n\\end{a}');
});

test('re-indenting several lines at once gets each one right the first time', () => {
  const messy = '\\begin{a}\n\\begin{b}\nx\n\\[\ny\n\\]\n\\end{b}\n        \\end{a}\nafter';
  const tidy = '\\begin{a}\n  \\begin{b}\n    x\n    \\[\n      y\n    \\]\n  \\end{b}\n\\end{a}\nafter';
  const all = EditorSelection.single(0, messy.length);
  assert.equal(after(indentSelection, messy, all), tidy);
  assert.equal(after(indentSelection, tidy, EditorSelection.single(0, tidy.length)), tidy);
  // a part of the note follows the line above the selection
  const part = '    \\begin{a}\nx\ny\n\\end{a}';
  assert.equal(after(indentSelection, part, EditorSelection.single(14, part.length)), '    \\begin{a}\n      x\n      y\n    \\end{a}');
});

test('typing \\end re-indents its line', () => {
  assert.equal(reindent('\\begin{itemize}\n  \\item a\n  \\end{itemize}', 3), 0);
  assert.equal(reindent('\\begin{itemize}\n\\end{itemize}', 2), 0);
  assert.equal(reindent('  \\begin{a}\n    x\n\n    \\end{a}', 4), 2);
  assert.equal(reindent('\\end{a}', 1), null);
  assert.equal(reindent('\\[\n  x\n  \\]', 3), 0);
});
