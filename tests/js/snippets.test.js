import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  EditorSelection, EditorState, Transaction, indentUnit, pickedCompletion,
} from '../../vendor/codemirror/codemirror.js';
import {
  hasFields, inTemplate, insertTemplate, leaveTemplate, nextField, parseTemplate, plainText, prevField, templates,
} from '../../src/editor/snippets.js';

const CURSOR = '\u2038';
const FRAC = '\\frac{${1:numerator}}{${2:denominator}}';
const SQRT = '\\sqrt{${1:radicand}}';

/** A stand-in for the editor view: a state, and dispatch. ‸ marks the cursor. */
function viewAt(marked, extensions = []) {
  const pos = marked.indexOf(CURSOR);
  const view = {
    transactions: [],
    state: EditorState.create({
      doc: marked.replace(CURSOR, ''),
      selection: EditorSelection.cursor(pos),
      extensions: [templates(), EditorState.allowMultipleSelections.of(true), indentUnit.of('  '), ...extensions],
    }),
    dispatch(...specs) {
      const transaction = specs[0] instanceof Transaction ? specs[0] : view.state.update(...specs);
      view.transactions.push(transaction);
      view.state = transaction.state;
    },
  };
  return view;
}

/** The note, with ‸ at a cursor and [brackets] around what is selected. */
function show({ state }) {
  const text = state.doc.toString();
  let out = '';
  let last = 0;
  for (const range of [...state.selection.ranges].sort((a, b) => a.from - b.from)) {
    out += text.slice(last, range.from) + (range.empty ? CURSOR : `[${text.slice(range.from, range.to)}]`);
    last = range.to;
  }
  return out + text.slice(last);
}

/** Type `text` over the selection, as the keyboard does. */
function type(view, text) {
  view.dispatch(view.state.update(view.state.replaceSelection(text), { userEvent: 'input.type' }));
}

/** Put a template in over the selection and the last `typed` characters before it (the word a suggestion completes). */
function put(view, template, typed = 0) {
  const { from, to } = view.state.selection.main;
  insertTemplate(view, template, from - typed, to);
}

test('a template is its text and the places Tab stops at', () => {
  assert.deepEqual(parseTemplate(FRAC), {
    lines: ['\\frac{numerator}{denominator}'],
    stops: [[{ line: 0, from: 6, to: 15 }], [{ line: 0, from: 17, to: 28 }], [{ line: 0, from: 29, to: 29 }]],
  });
  assert.deepEqual(parseTemplate('\\frac{${1}}{${2}}').stops.map(([place]) => place.from), [6, 8, 9], 'after the last field, Tab leaves the template');
  assert.deepEqual(parseTemplate('\\item[${1}] ').stops.map(([place]) => place.from), [6, 8]);
  assert.deepEqual(parseTemplate('width=${1:0.8}').stops, [[{ line: 0, from: 6, to: 9 }]], 'a field at the very end is the way out already');
  assert.deepEqual(parseTemplate('\\alpha'), { lines: ['\\alpha'], stops: [] });
});

test('braces of the text are text, and ${0} says where to end up', () => {
  const set = parseTemplate('\\left\\{ ${1} \\right\\}');
  assert.deepEqual(set.lines, ['\\left\\{  \\right\\}']);
  assert.deepEqual(set.stops.map(([place]) => place.from), [8, 17]);
  assert.deepEqual(parseTemplate('a${0}b${1:c}').stops.map(([place]) => [place.from, place.to]), [[2, 3], [1, 1]], '${0} is the last stop wherever it stands');
  assert.deepEqual(parseTemplate('${2:b}${1:a}').stops.map(([place]) => place.from), [1, 0, 2], 'the numbers give the order');
});

test('a number used twice is one stop in two places, and lines are counted', () => {
  const { lines, stops } = parseTemplate('\\begin{${1:name}}\n\t${2}\n\\end{${1:name}}');
  assert.deepEqual(lines, ['\\begin{name}', '\t', '\\end{name}']);
  assert.deepEqual(stops, [
    [{ line: 0, from: 7, to: 11 }, { line: 2, from: 5, to: 9 }],
    [{ line: 1, from: 1, to: 1 }],
    [{ line: 2, from: 10, to: 10 }],
  ]);
});

test('hasFields and plainText', () => {
  assert.equal(hasFields('\\frac{${1}}{${2:den}}'), true);
  assert.equal(hasFields('\\to '), false);
  assert.equal(plainText('\\frac{${1}}{${2:den}}'), '\\frac{}{den}');
  assert.equal(plainText('a ${0} b'), 'a  b');
});

test('the cursor goes into the first field, and Tab from field to field', () => {
  const view = viewAt('$‸$');
  put(view, FRAC);
  assert.equal(show(view), '$\\frac{[numerator]}{denominator}$');
  assert.equal(inTemplate(view.state), true);
  assert.equal(nextField(view), true);
  assert.equal(show(view), '$\\frac{numerator}{[denominator]}$');
  assert.equal(nextField(view), true);
  assert.equal(show(view), '$\\frac{numerator}{denominator}‸$');
  assert.equal(inTemplate(view.state), false, 'arriving at the last stop is the end of the template');
  assert.equal(nextField(view), false, 'Tab is the editor\u2019s again');
});

test('what is typed in a field moves the stops after it', () => {
  const view = viewAt('$‸$');
  put(view, FRAC);
  type(view, 'a + b');
  assert.equal(show(view), '$\\frac{a + b‸}{denominator}$');
  nextField(view);
  type(view, '2');
  assert.equal(show(view), '$\\frac{a + b}{2‸}$');
  assert.equal(prevField(view), true, 'Shift-Tab goes back');
  assert.equal(show(view), '$\\frac{[a + b]}{2}$');
  assert.equal(prevField(view), false, 'there is none before the first');
});

test('the word a suggestion completes is replaced', () => {
  const view = viewAt('$x + \\fra‸$');
  put(view, FRAC, 4);
  assert.equal(show(view), '$x + \\frac{[numerator]}{denominator}$');
});

test('a template without a second stop just puts the cursor', () => {
  const view = viewAt('[‸]');
  put(view, 'width=${1:0.8}');
  assert.equal(show(view), '[width=[0.8]]');
  assert.equal(inTemplate(view.state), false);
  const plain = viewAt('$‸$');
  put(plain, '\\alpha ');
  assert.equal(show(plain), '$\\alpha ‸$');
});

test('lines after the first are indented like the line the template is put on', () => {
  const view = viewAt('  \\begin{‸');
  put(view, 'align}\n\t${1} &= ${2}\n\\end{align}');
  assert.equal(show(view), '  \\begin{align}\n    ‸ &= \n  \\end{align}');
  nextField(view);
  nextField(view);
  assert.equal(show(view), '  \\begin{align}\n     &= \n  \\end{align}‸');
});

test('a template in a field of another is filled in first, and the outer one goes on', () => {
  const view = viewAt('$‸$');
  put(view, FRAC);
  type(view, '\\sqr');
  put(view, SQRT, 4);
  assert.equal(show(view), '$\\frac{\\sqrt{[radicand]}}{denominator}$');
  type(view, '2');
  nextField(view);
  assert.equal(show(view), '$\\frac{\\sqrt{2}‸}{denominator}$', 'after the root, still in the numerator');
  type(view, ' + 1');
  nextField(view);
  assert.equal(show(view), '$\\frac{\\sqrt{2} + 1}{[denominator]}$', 'Tab reaches the denominator all the same');
  nextField(view);
  assert.equal(show(view), '$\\frac{\\sqrt{2} + 1}{denominator}‸$');
  assert.equal(inTemplate(view.state), false);
});

test('...to any depth, and Shift-Tab leads back out', () => {
  const view = viewAt('$‸$');
  put(view, '\\left( ${1} \\right)');
  put(view, '\\frac{${1}}{${2}}');
  put(view, '\\sqrt{${1}}');
  type(view, 'a');
  assert.equal(show(view), '$\\left( \\frac{\\sqrt{a‸}}{} \\right)$');
  nextField(view);
  nextField(view);
  type(view, 'b');
  assert.equal(show(view), '$\\left( \\frac{\\sqrt{a}}{b‸} \\right)$');
  nextField(view);
  assert.equal(show(view), '$\\left( \\frac{\\sqrt{a}}{b}‸ \\right)$');
  nextField(view);
  assert.equal(show(view), '$\\left( \\frac{\\sqrt{a}}{b} \\right)‸$', 'out of the brackets, not into the margin');
  assert.equal(inTemplate(view.state), false);

  const back = viewAt('$‸$');
  put(back, FRAC);
  put(back, SQRT);
  prevField(back);
  assert.equal(show(back), '$\\frac{[\\sqrt{radicand}]}{denominator}$', 'the field of the outer one, with all that was put into it');
});

test('what replaces a field takes the stops in it away, and the rest go on', () => {
  const view = viewAt('$‸$');
  put(view, FRAC);
  put(view, SQRT);
  prevField(view);
  type(view, 'x');
  assert.equal(show(view), '$\\frac{x‸}{denominator}$');
  nextField(view);
  assert.equal(show(view), '$\\frac{x}{[denominator]}$');
});

test('a template with one stop, put into another, hands back to it', () => {
  const view = viewAt('‸');
  put(view, '\\includegraphics[${1}]{${2:file}}');
  put(view, 'width=${1:0.8}\\linewidth');
  assert.equal(show(view), '\\includegraphics[width=[0.8]\\linewidth]{file}');
  nextField(view);
  assert.equal(show(view), '\\includegraphics[width=0.8\\linewidth‸]{file}');
  nextField(view);
  assert.equal(show(view), '\\includegraphics[width=0.8\\linewidth]{[file]}');
});

test('fields with the same number are filled in together', () => {
  const view = viewAt('‸');
  put(view, '\\begin{${1:name}}\n\t${2}\n\\end{${1:name}}');
  assert.equal(show(view), '\\begin{[name]}\n  \n\\end{[name]}');
  type(view, 'proof');
  assert.equal(view.state.doc.toString(), '\\begin{proof}\n  \n\\end{proof}');
  nextField(view);
  assert.equal(show(view), '\\begin{proof}\n  ‸\n\\end{proof}');
});

test('a cursor that leaves the field leaves the template', () => {
  const view = viewAt('$‸$ and more');
  put(view, FRAC);
  view.dispatch({ selection: EditorSelection.cursor(view.state.doc.length) });
  assert.equal(inTemplate(view.state), false);
  assert.equal(nextField(view), false);
  assert.equal(view.state.doc.toString(), '$\\frac{numerator}{denominator}$ and more', 'what was put in stays');
});

test('...and so does Escape', () => {
  const view = viewAt('$‸$');
  put(view, FRAC);
  assert.equal(leaveTemplate(view), true);
  assert.equal(inTemplate(view.state), false);
  assert.equal(show(view), '$\\frac{[numerator]}{denominator}$');
  assert.equal(leaveTemplate(view), false);
});

test('a template elsewhere does not belong to the one that was being filled in', () => {
  const view = viewAt('$‸$ $$');
  put(view, FRAC);
  insertTemplate(view, SQRT, view.state.doc.length - 1, view.state.doc.length - 1);
  assert.equal(show(view), '$\\frac{numerator}{denominator}$ $\\sqrt{[radicand]}$');
  nextField(view);
  assert.equal(show(view), '$\\frac{numerator}{denominator}$ $\\sqrt{radicand}‸$');
  assert.equal(inTemplate(view.state), false);
});

test('chosen from the list, it is marked as that choice', () => {
  const completion = { label: '\\frac' };
  const view = viewAt('$\\fr‸$');
  insertTemplate(view, FRAC, 1, 4, completion);
  const [transaction] = view.transactions;
  assert.equal(transaction.annotation(pickedCompletion), completion);
  assert.equal(transaction.isUserEvent('input.complete'), true);
  const typed = viewAt('$‸$');
  put(typed, FRAC);
  assert.equal(typed.transactions[0].annotation(Transaction.userEvent), undefined);
});

test('undo takes the template out in one step and Tab is the editor\u2019s again', async () => {
  const { history, undo } = await import('../../vendor/codemirror/codemirror.js');
  const view = viewAt('$‸$', [history()]);
  put(view, FRAC);
  undo(view);
  assert.equal(view.state.doc.toString(), '$$');
  assert.equal(inTemplate(view.state), false);
});
