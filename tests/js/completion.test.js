/* The editor's side of autocompletion: what it asks the engine, what it makes
 * of the answers, and what choosing a suggestion does to the note.
 *
 * The answers are the engine's own: these tests run python/texnotes with the
 * Python that is installed (see _engine.js), so they also hold the two halves
 * to each other.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { EditorSelection, EditorState, Transaction, indentUnit } from '../../vendor/codemirror/codemirror.js';
import {
  Knowledge, boostOf, buildResult, commandText, environmentChoice, environmentTemplate, infoOf, knownCommandTyped,
  nameEnd, openArgument, sentence, typedAlready, worthAsking,
} from '../../src/editor/completion.js';
import { hasFields, inTemplate, nextField, templates } from '../../src/editor/snippets.js';
import { ROOT, callEngine, engineMissing, knowledge } from './_engine.js';

const CURSOR = '\u2038';
const skip = engineMissing;
const CONFIG = { snippets: true, previews: true, docs: true, indent: true, renderMath: () => null };

let table = null;
const known = () => {
  table ??= new Knowledge(knowledge(), CONFIG);
  return table;
};

/** The engine's answers for notes in which ‸ marks the cursor. `compiled`: compile each note first. */
function answers(notes, { compiled = false, options = {} } = {}) {
  const calls = [];
  for (const marked of notes) {
    const pos = marked.indexOf(CURSOR);
    assert.ok(pos >= 0, `no cursor in ${JSON.stringify(marked)}`);
    const source = marked.replace(CURSOR, '');
    if (compiled) calls.push(['compile_note', [source, '{}']]);
    calls.push(['complete', [source, pos, JSON.stringify(options)]]);
  }
  return callEngine(calls).filter((_, index) => !compiled || index % 2 === 1);
}

const answer = (marked, settings) => answers([marked], settings)[0];
const labels = (result) => result.options.map((option) => option.label);
const optionOf = (result, label) => result.options.find((option) => option.label === label);

/** A stand-in for the editor view: a state, and dispatch. `|` marks the cursor. */
function viewAt(marked, extensions = []) {
  const pos = marked.indexOf('|');
  const view = {
    state: EditorState.create({ doc: marked.replace('|', ''), selection: EditorSelection.cursor(pos), extensions }),
    dispatch(...specs) {
      view.state = specs[0] instanceof Transaction ? specs[0].state : view.state.update(...specs).state;
    },
  };
  return view;
}

function show(state) {
  const { from, to } = state.selection.main;
  const text = state.doc.toString();
  return from === to ? `${text.slice(0, from)}|${text.slice(from)}` : `${text.slice(0, from)}|${text.slice(from, to)}|${text.slice(to)}`;
}

/** Ask the engine at the cursor of `marked` (`|`), choose `label`, and show the note. */
function choose(marked, label, { compiled = false, extensions = [], config = null } = {}) {
  const view = viewAt(marked, extensions);
  const pos = view.state.selection.main.head;
  const reply = answer(marked.replace('|', CURSOR), { compiled });
  assert.ok(reply, `the engine has nothing for ${JSON.stringify(marked)}`);
  const result = buildResult(reply, config ? new Knowledge(knowledge(), config) : known());
  const option = optionOf(result, label);
  assert.ok(option, `${label} is not offered in ${JSON.stringify(marked)}: ${labels(result).slice(0, 12).join(' ')}`);
  option.apply(view, option, result.from, pos);
  return show(view.state);
}

/* ── is there anything to ask? ────────────────────────────────────────── */

test('the argument at the end of a line is read as the engine reads it', () => {
  const { cases } = JSON.parse(readFileSync(join(ROOT, 'tests/fixtures/arguments.json'), 'utf8'));
  assert.ok(cases.length > 30);
  for (const { before, owner, index } of cases) {
    assert.deepEqual(openArgument(before), owner === null ? null : { owner, index }, JSON.stringify(before));
  }
});

test('a long line is read from its end only', () => {
  const long = `${'x '.repeat(400)}\\ref{eq:`;
  assert.deepEqual(openArgument(long), { owner: 'ref', index: 0 });
  assert.equal(openArgument(`\\ref{${'x'.repeat(400)}`), null, 'the command is out of sight');
});

test('the engine is asked where it has something to say, and only there', { skip }, () => {
  const { places } = known();
  const asked = (before) => worthAsking(before, places);
  for (const before of ['\\', 'a \\al', '$x + \\fr', '50\\% \\al', '\\\\\\al', '\\ref{', '\\ref{eq:', '\\eqref{', '\\cite{a, b',
    '\\begin{', '\\begin{ali', '\\end{', '\\textcolor{re', '\\fcolorbox{red}{bl', '\\includegraphics[wi', '\\usepackage{ams',
    '\\label{', '\\frac{\\al', '\\ref{a} \\al']) {
    assert.equal(asked(before), true, before);
  }
  for (const before of ['', 'plain text', 'a \\\\', '\\\\al', '\\ref{a}', '\\ref{a} b', '\\textcolor{red}{te', '\\frac{a', '\\textbf{bo',
    '\\includegraphics[width=2cm]{fi', '\\section{Intro', '$x_{i', '\\begin{tabular}{l', 'a % b']) {
    assert.equal(asked(before), false, before);
  }
});

/* ── the engine's tables as options ───────────────────────────────────── */

test('how common a command is decides where it stands', () => {
  assert.equal(boostOf(9), 30);
  assert.equal(boostOf(4), 0);
  assert.equal(boostOf(0), -24);
  assert.equal(boostOf(undefined), 0);
});

test('the tables are sorted by where a command can be used', { skip }, () => {
  const names = (options) => new Set(options.map((option) => option.label));
  const math = names(known().commands('math'));
  const text = names(known().commands('text'));
  const any = names(known().commands('any'));
  assert.ok(math.has('\\alpha') && math.has('\\frac') && !math.has('\\section'));
  assert.ok(text.has('\\section') && text.has('\\emph') && !text.has('\\alpha'));
  assert.ok(math.has('\\label') && text.has('\\label'), 'in both: a formula and a heading are named alike');
  assert.ok(any.has('\\alpha') && any.has('\\section'));
  assert.ok(any.size > 600);
  const twice = known().commands('any').filter((option) => option.label === '\\quad' || option.label === '\\label');
  assert.deepEqual(twice.map((option) => option.label).sort(), ['\\label', '\\label', '\\quad'], 'listed twice only where it inserts two different things');
  assert.ok(known().commands('math', 'delimiter').every((option) => option.type === 'delimiter'));
  assert.ok(known().commands('math', 'delimiter').length > 10);

  const environments = names(known().environments('text'));
  assert.ok(environments.has('align') && environments.has('theorem') && environments.has('itemize'));
  const inner = names(known().environments('math'));
  assert.ok(inner.has('pmatrix') && inner.has('aligned') && !inner.has('theorem') && !inner.has('align'));

  const red = known().values('color').find((option) => option.label === 'red');
  assert.equal(red.type, 'color');
  assert.match(red.item.color, /^#[0-9a-f]{6}$/i);
  assert.deepEqual(known().values('no such set'), []);
  assert.deepEqual([...known().places.get('fcolorbox')], [0, 1]);
  assert.deepEqual([...known().places.get('includegraphics')], [-1]);
});

test('an option carries what the list shows and what choosing it does', { skip }, () => {
  const alpha = known().commands('math').find((option) => option.label === '\\alpha');
  assert.equal(alpha.type, 'greek');
  assert.equal(alpha.boost, boostOf(alpha.item.rank));
  assert.equal(alpha.context, 'command');
  assert.equal(typeof alpha.apply, 'function');
  assert.equal(typeof alpha.info, 'function');
  assert.equal(alpha.reopen, undefined);
  const frac = known().commands('math').find((option) => option.label === '\\frac');
  assert.equal(frac.detail, '{numerator}{denominator}');
  // What goes into these is chosen from a list, which opens once the command is in.
  for (const name of ['\\ref', '\\eqref', '\\cite', '\\begin', '\\end', '\\usepackage', '\\textcolor']) {
    const options = known().commands('any').filter((option) => option.label === name);
    assert.ok(options.length > 0 && options.every((option) => option.reopen || !/\$\{1/.test(option.item.snippet ?? '')), name);
    assert.ok(options.some((option) => option.reopen), name);
  }
});

test('every command and environment of the tables can be inserted', { skip }, () => {
  let withFields = 0;
  for (const option of known().commands('any')) {
    const view = viewAt('\\|');
    option.apply(view, option, 0, 1);
    const text = view.state.doc.toString();
    assert.ok(text.startsWith(option.label.replace(/[({[|].*$/, '')), `${option.label} gave ${JSON.stringify(text)}`);
    assert.ok(!/\$\{|\\\\[{}]/.test(text), `${option.label} left template syntax behind: ${JSON.stringify(text)}`);
    const { from, to } = view.state.selection.main;
    assert.ok(from >= option.label.length - 1 && to <= text.length, option.label);
    if (hasFields(commandText(option, CONFIG))) withFields += 1;
  }
  assert.ok(withFields > 150, `commands with arguments get them (${withFields})`);
  for (const option of known().environments('any')) {
    const view = viewAt('\\begin{|}');
    option.apply(view, option, 7, 7);
    const text = view.state.doc.toString();
    assert.ok(text.startsWith(`\\begin{${option.label}}`) && text.endsWith(`\n\\end{${option.label}}`), `${option.label} gave ${JSON.stringify(text)}`);
    assert.ok(!text.includes('${'), option.label);
  }
});

/* ── answers of the engine ────────────────────────────────────────────── */

test('in a formula the commands of math are offered, and what the note defines comes with them', { skip }, () => {
  const [plain, own] = answers([
    `$\\al${CURSOR}$`,
    `\\newcommand{\\R}{\\mathbb{R}}\n\\renewcommand{\\phi}{\\varphi}\n\n$\\beta + \\beta + \\beta + \\R + \\${CURSOR}$`,
  ]);
  const result = buildResult(plain, known());
  assert.equal(result.from, 1);
  assert.equal(result.to, 4);
  assert.ok(labels(result).includes('\\alpha') && !labels(result).includes('\\section'));
  assert.ok(result.validFor.test('\\alp') && result.validFor.test('\\') && result.validFor.test(''));
  assert.ok(!result.validFor.test('\\alpha ') && !result.validFor.test('\\alpha{') && !result.validFor.test('\\\\'));
  assert.equal(optionOf(result, '\\alpha').boost, boostOf(optionOf(result, '\\alpha').item.rank), 'not used in the note: as common as the table says');

  const mine = buildResult(own, known());
  assert.equal(mine.options[0].label, '\\R', 'what the note defines comes first in the list');
  assert.equal(mine.options[0].type, 'macro');
  assert.equal(labels(mine).filter((label) => label === '\\phi').length, 1, 'a redefined command is offered once');
  assert.equal(optionOf(mine, '\\phi').type, 'macro');
  const beta = optionOf(mine, '\\beta');
  assert.equal(beta.boost, boostOf(beta.item.rank) + 6 + 2 * 3, 'used three times in the note');
  assert.ok(beta.boost > optionOf(mine, '\\gamma').boost);
  assert.equal(known().commands('math').find((option) => option.label === '\\beta').boost, boostOf(beta.item.rank), 'the table itself is left alone');
});

test('in text the commands of text are offered; after \\left only delimiters', { skip }, () => {
  const [text, delimiters, explicit] = answers([`Some \\se${CURSOR}`, `$\\left\\l${CURSOR}$`, `Some te${CURSOR}`]);
  const result = buildResult(text, known());
  assert.ok(labels(result).includes('\\section') && !labels(result).includes('\\alpha'));
  const only = buildResult(delimiters, known());
  assert.ok(only.options.length > 10 && only.options.every((option) => option.type === 'delimiter'), labels(only).join(' '));
  assert.ok(labels(only).includes('\\langle'));
  assert.equal(explicit, null, 'nothing is offered for plain words');
  const asked = buildResult(answer(`Some te${CURSOR}`, { options: { explicit: true } }), known());
  assert.equal(asked.from, 5);
  assert.ok(labels(asked).includes('\\textbf'));
});

test('environments, and the ones a note declares', { skip }, () => {
  const [plain, own, inner, end] = answers([
    `\\begin{ali${CURSOR}}`,
    `\\newtheorem{puzzle}{Puzzle}\n\\newenvironment{boxed}[1]{}{}\n\n\\begin{${CURSOR}}`,
    `\\[ \\begin{${CURSOR}} \\]`,
    `\\begin{theorem}\n\\begin{align}\n x\n\\end{${CURSOR}`,
  ]);
  const result = buildResult(plain, known());
  assert.equal(result.from, 7);
  assert.ok(labels(result).includes('align') && labels(result).includes('align*') && labels(result).includes('theorem'));
  assert.ok(result.validFor.test('align*') && !result.validFor.test('align}') && !result.validFor.test('a b'));
  const mine = buildResult(own, known());
  assert.deepEqual(labels(mine).slice(0, 2), ['boxed', 'puzzle'], 'what the note declares comes first in the list');
  assert.equal(optionOf(mine, 'puzzle').type, 'theorem');
  assert.equal(environmentTemplate(optionOf(mine, 'boxed').item), 'boxed}{${1}}\n\t${2}\n\\end{boxed}', 'with the argument it was declared with');
  const within = labels(buildResult(inner, known()));
  assert.ok(within.includes('pmatrix') && within.includes('cases') && !within.includes('theorem'));
  const closing = buildResult(end, known());
  assert.deepEqual(labels(closing), ['align', 'theorem'], 'the innermost open environment first');
  assert.ok(closing.options[0].boost > closing.options[1].boost);
});

test('labels come with what they name, in the order of the note', { skip }, () => {
  const note = [
    '\\section{Sums}\\label{sec:sums}', '',
    '\\begin{equation}\\label{eq:gauss}', '  1 + 2 + \\dots + n = \\frac{n(n+1)}{2}', '\\end{equation}', '',
    '\\begin{theorem}\\label{thm:main}', 'It holds.', '\\end{theorem}', '',
    `See \\ref{${CURSOR}}.`,
  ].join('\n');
  const result = buildResult(answer(note, { compiled: true }), known());
  assert.deepEqual(labels(result), ['sec:sums', 'eq:gauss', 'thm:main']);
  assert.ok(result.options.every((option) => option.type === 'label' && option.context === 'ref'));
  assert.deepEqual(result.options.map((option) => option.sortText).sort(), result.options.map((option) => option.sortText));
  assert.match(optionOf(result, 'eq:gauss').detail, /1/);
  const info = infoOf(optionOf(result, 'eq:gauss'));
  assert.match(info.preview, /\\frac\{n\(n\+1\)\}\{2\}/);
  assert.equal(info.display, true);
  assert.equal(info.line, 3);
  assert.match(infoOf(optionOf(result, 'thm:main')).text, /It holds/);
  assert.ok(result.validFor.test('eq:ga') && !result.validFor.test('eq:ga}') && !result.validFor.test('a,b'));
});

test('citation keys, values, and the prefix a label should have', { skip }, () => {
  const [cite, color, label, style] = answers([
    `\\cite{${CURSOR}}\n\n\\begin{thebibliography}{9}\n\\bibitem{knuth84} D. Knuth, The TeXbook.\n\\bibitem{lamport94} L. Lamport, LaTeX.\n\\end{thebibliography}`,
    `\\textcolor{bl${CURSOR}}{x}`,
    `\\begin{theorem}\\label{${CURSOR}}\n\\end{theorem}`,
    `\\theoremstyle{${CURSOR}}`,
  ]);
  const keys = buildResult(cite, known());
  assert.deepEqual(labels(keys), ['knuth84', 'lamport94']);
  assert.match(infoOf(keys.options[0]).text, /Knuth/);
  assert.equal(infoOf(keys.options[0]).title, '[knuth84]');

  const colors = buildResult(color, known());
  assert.equal(colors.from, 11);
  assert.ok(labels(colors).includes('blue') && labels(colors).includes('black'));
  assert.equal(optionOf(colors, 'blue').type, 'color');

  const prefixes = buildResult(label, known());
  assert.equal(optionOf(prefixes, 'thm:').boost, 99, 'in a theorem, thm: comes first');
  assert.ok(optionOf(prefixes, 'eq:').boost < 99);
  assert.ok(prefixes.validFor.test('th') && !prefixes.validFor.test('thm:'), 'after the prefix the name is the writer\u2019s own');
  assert.ok(known().values('label').every((option) => option.boost < 99), 'the table itself is left alone');

  assert.deepEqual(labels(buildResult(style, known())).sort(), ['definition', 'plain', 'remark']);
});

/* ── what choosing does ───────────────────────────────────────────────── */

test('a command is inserted with its arguments to fill in', { skip }, () => {
  assert.equal(choose('$\\al|$', '\\alpha'), '$\\alpha|$');
  assert.equal(choose('$\\fr|$', '\\frac'), '$\\frac{|numerator|}{denominator}$');
  assert.equal(choose('$\\lef|$', '\\left('), '$\\left( | \\right)$');
  assert.equal(choose('$\\lef|$', '\\left\\{'), '$\\left\\{ | \\right\\}$');
  assert.equal(choose('Some \\emp|', '\\emph'), 'Some \\emph{|text|}');
  assert.equal(choose('$x \\al|pha$', '\\aleph'), '$x \\aleph|pha$', 'only what was typed is replaced');
});

test('...or bare, when arguments are switched off', { skip }, () => {
  const config = { ...CONFIG, snippets: false };
  assert.equal(choose('$\\fr|$', '\\frac', { config }), '$\\frac|$');
  assert.equal(choose('See \\re|', '\\ref', { config }), 'See \\ref|');
  const frac = known().commands('math').find((option) => option.label === '\\frac');
  assert.equal(commandText(frac, config), '\\frac');
  assert.equal(commandText(frac, CONFIG), '\\frac{${1:numerator}}{${2:denominator}}');
});

test('a command whose argument is chosen from a list leaves it empty', { skip }, () => {
  assert.equal(choose('See \\re|', '\\ref'), 'See \\ref{|}');
  assert.equal(choose('\\beg|', '\\begin'), '\\begin{|}');
  assert.equal(choose('\\textc|', '\\textcolor'), '\\textcolor{|}{text}');
  const ref = known().commands('text').find((option) => option.label === '\\ref');
  assert.equal(commandText(ref, CONFIG), '\\ref{${1}}');
});

test('an environment comes whole: arguments, body and \\end', { skip }, () => {
  const two = [indentUnit.of('  ')];
  assert.equal(choose('\\begin{ali|}', 'align', { extensions: two }), '\\begin{align}\n  | &= \n\\end{align}');
  assert.equal(choose('\\begin{ali|', 'align', { extensions: two }), '\\begin{align}\n  | &= \n\\end{align}', 'no closing brace yet');
  assert.equal(choose('  \\begin{item|}', 'itemize', { extensions: two }), '  \\begin{itemize}\n    \\item |\n  \\end{itemize}', 'at the depth it is begun at');
  assert.equal(choose('\\begin{tabu|}', 'tabular', { extensions: two }), '\\begin{tabular}{|lcr|}\n  a & b & c \\\\\n\\end{tabular}');
  assert.equal(choose('\\begin{verb|}', 'verbatim', { extensions: two }), '\\begin{verbatim}\n|\n\\end{verbatim}', 'verbatim text is not indented');
  assert.equal(choose('\\begin{ali|}', 'align', { extensions: two, config: { ...CONFIG, indent: false } }), '\\begin{align}\n| &= \n\\end{align}');
  assert.equal(choose('\\[ \\begin{pm|} \\]', 'pmatrix', { extensions: two }), '\\[ \\begin{pmatrix}\n  |a| & b \\\\\n  c & d\n\\end{pmatrix} \\]');
});

test('the skeleton is the template of the tables', { skip }, () => {
  const item = (name) => known().environments('any').find((option) => option.label === name).item;
  assert.equal(environmentTemplate(item('align')), 'align}\n\t${1} &= ${2}\n\\end{align}');
  assert.equal(environmentTemplate(item('align'), { indent: false }), 'align}\n${1} &= ${2}\n\\end{align}');
  assert.match(environmentTemplate(item('tabular')), /^tabular\}\{\$\{1:[^}]+\}\}\n/);
  assert.equal(environmentTemplate({ label: 'x' }), 'x}\n\t${1}\n\\end{x}');
});

test('an environment that is there already is only renamed', { skip }, () => {
  assert.equal(choose('\\begin{ali|}\n  x\n\\end{ali}', 'align*'), '\\begin{align*}|\n  x\n\\end{align*}', 'both ends');
  assert.equal(choose('\\begin{ali|}\n  x\n\\end{align}', 'align*'), '\\begin{align*}|\n  x\n\\end{align}', 'the \\end keeps the name it had');
  assert.equal(choose('\\begin{ali|gn}\n  x\n\\end{align}', 'align*'), '\\begin{align*}|\n  x\n\\end{align*}', 'the rest of the old name goes too');
  assert.equal(
    choose('\\begin{ali|}\n\\end{ali}\n\\begin{ali}\n\\end{ali}\n\\end{ali}', 'align'),
    '\\begin{align}|\n\\end{ali}\n\\begin{ali}\n\\end{ali}\n\\end{ali}',
    'whose \\end that is cannot be told: it is left alone, and no second one is added',
  );
});

test('...also when another of its name is open elsewhere', { skip }, () => {
  const two = [indentUnit.of('  ')];
  assert.equal(
    choose('\\begin{align|}\n  x\n\\end{align}\n\n\\begin{align}\n  y', 'gather', { extensions: two }),
    '\\begin{gather}|\n  x\n\\end{gather}\n\n\\begin{align}\n  y',
    'an open one further down has nothing to do with it',
  );
  assert.equal(
    choose('\\begin{align}\n  y\n\n\\begin{align|}\n  x\n\\end{align}', 'gather', { extensions: two }),
    '\\begin{align}\n  y\n\n\\begin{gather}|\n  x\n\\end{align}',
    'an open one above may claim the \\end: it keeps its name, and no second one is added',
  );
});

test('a new one inside another of its name gets its \\end: the indentation says so', { skip }, () => {
  const two = [indentUnit.of('  ')];
  assert.equal(
    choose('\\begin{itemize}\n  \\item a\n  \\begin{itemize|}\n\\end{itemize}', 'itemize', { extensions: two }),
    '\\begin{itemize}\n  \\item a\n  \\begin{itemize}\n    \\item |\n  \\end{itemize}\n\\end{itemize}',
  );
  assert.equal(
    choose('\\begin{itemize}\n\\item a\n\\begin{itemize|}\n\\end{itemize}', 'enumerate', { extensions: two }),
    '\\begin{itemize}\n\\item a\n\\begin{enumerate}|\n\\end{itemize}',
    'here the \\end stands where this \\begin does',
  );
});

test('environmentChoice says which of the two it is', () => {
  const choice = (marked) => {
    const to = marked.indexOf('|');
    const text = marked.replace('|', '');
    return environmentChoice(text, text.lastIndexOf('{', to) + 1, to);
  };
  assert.deepEqual(choice('\\begin{ali|}'), { skeleton: 11 });
  assert.deepEqual(choice('\\begin{ali|'), { skeleton: 10 });
  assert.deepEqual(choice('\\begin{ali| x}'), { skeleton: 10 }, 'the brace belongs to something else');
  assert.deepEqual(choice('\\begin{ali|}\n\\end{ali}'), { rename: [{ from: 7, to: 10 }, { from: 17, to: 20 }] });
  assert.deepEqual(choice('\\begin{a|bc}\n\\end{abc}'), { rename: [{ from: 7, to: 10 }, { from: 17, to: 20 }] });
  assert.deepEqual(choice('\\begin{ali|}\n\\end{align}'), { rename: [{ from: 7, to: 10 }] });
  assert.deepEqual(choice('\\begin{ali|}\n\\begin{b}\n\\end{b}'), { skeleton: 11 });
  assert.deepEqual(choice('\\begin{a|}\n\\end{a}\n\\begin{a}'), { rename: [{ from: 7, to: 8 }, { from: 15, to: 16 }] }, 'an open one after it');
  assert.deepEqual(choice('\\begin{a}\n\\begin{a|}\n\\end{a}'), { rename: [{ from: 17, to: 18 }] }, 'an open one before it');
  assert.deepEqual(choice('\\begin{a}\n  \\begin{a|}\n\\end{a}'), { skeleton: 21 }, 'that \\end stands further left: it is the outer one\u2019s');
  assert.deepEqual(choice('\\begin{a|}\n\\end{a}\n\\end{a}'), { rename: [{ from: 7, to: 8 }] }, 'one \\end too many');
  assert.deepEqual(choice('% \\begin{ali|}\n\\end{ali}'), { skeleton: 13 }, 'in a comment nothing is paired');
});

test('a label replaces the name it is put in and steps out of the braces', { skip }, () => {
  const note = (line) => `\\begin{equation}\\label{eq:gauss}\n  x\n\\end{equation}\n\\begin{equation}\\label{eq:euler}\n  y\n\\end{equation}\n\n${line}`;
  const last = (shown) => shown.split('\n').pop();
  assert.equal(last(choose(note('See \\ref{eq|}.'), 'eq:gauss')), 'See \\ref{eq:gauss}|.');
  assert.equal(last(choose(note('See \\ref{|eq:euler}.'), 'eq:gauss')), 'See \\ref{eq:gauss}|.', 'the old name goes');
  assert.equal(last(choose(note('See \\eqref{eq|'), 'eq:euler')), 'See \\eqref{eq:euler|', 'no brace to step over');
  assert.equal(choose('\\begin{theorem}\n\\begin{align}\n\\end{al|', 'align'), '\\begin{theorem}\n\\begin{align}\n\\end{align|');
  assert.equal(choose('\\begin{theorem}\n\\begin{align}\n\\end{|}', 'align'), '\\begin{theorem}\n\\begin{align}\n\\end{align}|');
});

test('a citation key leaves room for the next one', { skip }, () => {
  const book = '\n\n\\begin{thebibliography}{9}\n\\bibitem{knuth84} D. Knuth.\n\\bibitem{lamport94} L. Lamport.\n\\end{thebibliography}';
  const first = (shown) => shown.split('\n')[0];
  assert.equal(first(choose(`\\cite{kn|}${book}`, 'knuth84')), '\\cite{knuth84|}');
  assert.equal(first(choose(`\\cite{knuth84, l|}${book}`, 'lamport94')), '\\cite{knuth84, lamport94|}');
  assert.equal(first(choose(`\\cite{kn|uth, lamport94}${book}`, 'knuth84')), '\\cite{knuth84|, lamport94}', 'one key of several');
});

test('a value is put in as it is', { skip }, () => {
  assert.equal(choose('\\textcolor{re|}{x}', 'red'), '\\textcolor{red|}{x}');
  assert.equal(choose('\\usepackage{ams|}', 'amsmath'), '\\usepackage{amsmath|}');
  assert.equal(choose('\\begin{theorem}\\label{|}\n\\end{theorem}', 'thm:').split('\n')[0], '\\begin{theorem}\\label{thm:|}');
});

/* ── Enter on what is typed already ───────────────────────────────────── */

test('Enter breaks the line when the suggestion is what was typed', { skip }, () => {
  const option = (mode, label) => known().commands(mode).find((entry) => entry.label === label);
  const stateAt = (marked) => viewAt(marked).state;
  assert.equal(typedAlready(stateAt('$\\alpha|$'), option('math', '\\alpha'), CONFIG), true);
  assert.equal(typedAlready(stateAt('  \\newpage|'), option('text', '\\newpage'), CONFIG), true);
  assert.equal(typedAlready(stateAt('  \\item|'), option('text', '\\item'), CONFIG), true, 'the space it ends with is nothing to wait for');
  assert.equal(typedAlready(stateAt('  \\item|'), option('text', '\\item'), CONFIG, { exact: true }), false, '...but Tab still gives it');
  assert.equal(typedAlready(stateAt('$\\alpha|$'), option('math', '\\alpha'), CONFIG, { exact: true }), true);
  assert.equal(typedAlready(stateAt('$\\alph|$'), option('math', '\\alpha'), CONFIG), false, 'not all of it yet');
  assert.equal(typedAlready(stateAt('$\\alpha|b$'), option('math', '\\alpha'), CONFIG), false, 'in the middle of a longer word');
  assert.equal(typedAlready(stateAt('$\\frac|$'), option('math', '\\frac'), CONFIG), false, 'its arguments are still to come');
  assert.equal(typedAlready(stateAt('$\\frac|$'), option('math', '\\frac'), { ...CONFIG, snippets: false }), true);
  assert.equal(typedAlready(stateAt('$\\alpha|$'), null, CONFIG), false);
  const label = { label: 'eq:a', context: 'ref', item: { label: 'eq:a', kind: 'label' } };
  assert.equal(typedAlready(stateAt('\\ref{eq:a|}'), label, CONFIG), false, 'choosing a label also closes the argument');
});

test('a key or a value that is typed in full has nothing to add either', { skip }, () => {
  const stateAt = (marked) => viewAt(marked).state;
  const value = (set, label) => known().values(set).find((entry) => entry.label === label);
  const amsmath = value('package', 'amsmath');
  assert.equal(amsmath.context, 'value');
  assert.equal(typedAlready(stateAt('\\usepackage{amsmath|}'), amsmath, CONFIG), true);
  assert.equal(typedAlready(stateAt('\\usepackage{amsmath|}'), amsmath, CONFIG, { exact: true }), true);
  assert.equal(typedAlready(stateAt('\\usepackage{amsthm, amsmath|}'), amsmath, CONFIG), true, 'one of several');
  assert.equal(typedAlready(stateAt('\\usepackage{amsmath|, amsthm}'), amsmath, CONFIG), true);
  assert.equal(typedAlready(stateAt('\\usepackage{amsmat|}'), amsmath, CONFIG), false, 'not all of it yet');
  assert.equal(typedAlready(stateAt('\\usepackage{amsmath|x}'), amsmath, CONFIG), false, 'the name goes on');
  assert.equal(typedAlready(stateAt('\\usepackage{xamsmath|}'), amsmath, CONFIG), false, 'the end of a longer name');
  const key = { label: 'knuth84', context: 'cite', item: { label: 'knuth84', kind: 'cite' } };
  assert.equal(typedAlready(stateAt('\\cite{knuth84|}'), key, CONFIG), true);
  assert.equal(typedAlready(stateAt('\\cite{knuth8|}'), key, CONFIG), false);
  const width = value('graphics', 'width=');
  assert.ok(width.item.snippet, 'width= comes with a value to fill in');
  assert.equal(typedAlready(stateAt('\\includegraphics[width=|]{a}'), width, CONFIG), false, 'it has more to give');
});

test('a command the engine knows but does not suggest is left as it was typed', { skip }, () => {
  const names = known().known;
  assert.ok(names.has('indent') && names.has('vfill') && names.has('let'));
  assert.ok(!names.has('noindent') && !names.has('alpha'), 'what is suggested is not among them');
  const typed = (marked, list) => knownCommandTyped(viewAt(marked).state, names, list);
  assert.equal(typed('\\indent|', ['\\noindent']), true, 'the list holds a look-alike only');
  assert.equal(typed('text \\vfill|', ['\\hfill', '\\fill']), true);
  assert.equal(typed('\\indent|', ['\\noindent', '\\indentation']), false, 'something goes on from what is typed');
  assert.equal(typed('\\inden|', ['\\noindent']), false, 'not the whole of it');
  assert.equal(typed('\\indent|ed', ['\\noindent']), false, 'in the middle of a word');
  assert.equal(typed('\\\\indent|', ['\\noindent']), false, 'after a line break it is a word');
  assert.equal(typed('\\qqq|', ['\\quad']), false, 'the engine does not know it either');
  assert.equal(typed('indent|', ['\\noindent']), false);
});

test('the rest of a name is replaced only where the name is closed', () => {
  const end = (marked) => {
    const { state } = viewAt(marked);
    const cursor = state.selection.main.head;
    return state.doc.sliceString(cursor, nameEnd(state.doc, cursor));
  };
  assert.equal(end('\\ref{eq|:old}'), ':old');
  assert.equal(end('See \\ref{|eq:old}, and more'), 'eq:old');
  assert.equal(end('\\cite{kn|uth, lamport}'), 'uth', 'one key of several');
  assert.equal(end('\\ref{eq|}'), '');
  assert.equal(end('\\ref{|some words follow'), '', 'no brace: these are the writer\u2019s words');
  assert.equal(end('\\ref{|word and more}'), '', 'a name has no spaces');
  assert.equal(end('See \\ref{|words that\nfollow on the next line}'), '');
  assert.equal(end('\\textbf{see \\ref{|word} more'), '', 'that brace closes the group around it');
  assert.equal(end('\\textbf{see \\ref{|word}} more'), 'word');
  assert.equal(end('\\ref{|word \\}'), '', 'an escaped brace closes nothing');
});

test('a label put in front of words leaves them be', { skip }, () => {
  const note = (line) => `\\begin{equation}\\label{eq:gauss}\n  x\n\\end{equation}\n\n${line}`;
  const last = (shown) => shown.split('\n').pop();
  assert.equal(last(choose(note('See \\ref{|the sum of Gauss.'), 'eq:gauss')), 'See \\ref{eq:gauss|the sum of Gauss.');
  assert.equal(last(choose(note('See \\ref{|sum'), 'eq:gauss')), 'See \\ref{eq:gauss|sum');
  assert.equal(last(choose(note('\\emph{See \\ref{|sum} of Gauss'), 'eq:gauss')), '\\emph{See \\ref{eq:gauss|sum} of Gauss', 'that brace is \\emph\u2019s');
  assert.equal(last(choose(note('See \\ref{|eq:old} there'), 'eq:gauss')), 'See \\ref{eq:gauss}| there', 'a name that is closed is replaced');
});

test('a template chosen in a field of another keeps the stops of both', { skip }, () => {
  const extensions = [templates()];
  const view = viewAt('$\\fr|$', extensions);
  const pick = (label) => {
    const text = view.state.doc.toString();
    const pos = view.state.selection.main.head;
    const result = buildResult(answer(`${text.slice(0, pos)}${CURSOR}${text.slice(pos)}`), known());
    const option = optionOf(result, label);
    option.apply(view, option, result.from, pos);
  };
  const type = (text) => view.dispatch(view.state.update(view.state.replaceSelection(text), { userEvent: 'input.type' }));
  pick('\\frac');
  assert.equal(show(view.state), '$\\frac{|numerator|}{denominator}$');
  type('\\sq');
  pick('\\sqrt');
  assert.equal(show(view.state), '$\\frac{\\sqrt{|radicand|}}{denominator}$');
  type('2');
  assert.equal(nextField(view), true);
  assert.equal(show(view.state), '$\\frac{\\sqrt{2}|}{denominator}$');
  assert.equal(nextField(view), true);
  assert.equal(show(view.state), '$\\frac{\\sqrt{2}}{|denominator|}$', 'the denominator is still a stop');
  assert.equal(nextField(view), true);
  assert.equal(show(view.state), '$\\frac{\\sqrt{2}}{denominator}|$');
  assert.equal(inTemplate(view.state), false);
});

/* ── the explanation ──────────────────────────────────────────────────── */

test('the panel says what an option is', { skip }, () => {
  const command = (mode, label) => known().commands(mode).find((entry) => entry.label === label);
  assert.deepEqual(infoOf(command('math', '\\frac')), {
    kind: 'construct', doc: 'Fraction', pkg: undefined, line: undefined, color: undefined,
    title: '\\frac{numerator}{denominator}', preview: '\\frac{a}{b}', definition: undefined,
  });
  assert.equal(infoOf(command('math', '\\alpha')).title, '\\alpha');
  const align = infoOf(known().environments('text').find((entry) => entry.label === 'align'));
  assert.equal(align.title, '\\begin{align} \u2026 \\end{align}');
  assert.equal(align.kind, 'display');
  const red = infoOf(known().values('color').find((entry) => entry.label === 'red'));
  assert.equal(red.title, 'red');
  assert.match(red.color, /^#/);
  const own = buildResult(answer(`\\newcommand{\\norm}[1]{\\lVert #1 \\rVert}\n\n$\\no${CURSOR}$`), known());
  const norm = infoOf(optionOf(own, '\\norm'));
  assert.equal(norm.kind, 'macro');
  assert.match(norm.definition, /\\lVert #1 \\rVert/);
  assert.equal(norm.line, 1);
  assert.equal(sentence('Fraction'), 'Fraction.');
  assert.equal(sentence('Greek letter pi.'), 'Greek letter pi.');
  assert.equal(sentence('Closes \\begin{a} (line 3)'), 'Closes \\begin{a} (line 3)');
});
