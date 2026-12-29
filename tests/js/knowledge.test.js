/* The engine's tables against KaTeX and against the engine's own compiler.
 *
 * The list of suggestions shows a command next to its symbol and inserts a
 * command with its arguments, an environment with its body. Whatever the
 * tables say, three things have to be true of it: the symbol can be typeset,
 * the command is one KaTeX knows, and the environment compiles as inserted.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { environmentTemplate } from '../../src/editor/completion.js';
import { MathRenderer } from '../../src/preview/math.js';
import { compileSource, engineMissing, formulasOf, knowledge } from './_engine.js';

const skip = engineMissing;

/** What a template leaves in the note once its fields are filled in. */
const filled = (template) => template.replace(/\$\{\d*(?::([^{}]*))?\}/g, (_, value) => value || 'x').replace(/\t/g, '  ');

/* Commands that are complete only with what follows them: KaTeX is right to refuse them alone. */
const SIZES = ['big', 'Big', 'bigg', 'Bigg'].flatMap((size) => ['', 'l', 'r', 'm'].map((side) => `\\${size}${side}`));
const NEEDS_MORE = new Set(['\\left', '\\right', '\\middle', '\\limits', '\\nolimits', '\\mod', ...SIZES]);
/* ...and those the engine deals with before KaTeX sees the formula, or that need a place or a real value. */
const ENGINE_ONLY = new Set(['\\label', '\\tag', '\\hspace']);

test('every preview of the tables is typeset', { skip }, () => {
  const { commands, environments } = knowledge();
  const math = new MathRenderer();
  let count = 0;
  for (const item of commands) {
    if (item.preview === undefined) continue;
    count += 1;
    const result = math.render(item.preview, false);
    assert.equal(result.error, null, `${item.label}: ${JSON.stringify(item.preview)} (${result.error?.message})`);
    assert.deepEqual(result.unknown, [], `${item.label}: ${JSON.stringify(item.preview)}`);
    assert.match(result.html, /class="katex"/);
  }
  for (const item of environments) {
    if (item.preview === undefined) continue;
    count += 1;
    const result = math.render(item.preview, true);
    assert.equal(result.error, null, `${item.label}: ${JSON.stringify(item.preview)} (${result.error?.message})`);
    assert.deepEqual(result.unknown, [], `${item.label}: ${JSON.stringify(item.preview)}`);
  }
  assert.ok(count > 500, `${count} previews`);
});

test('every command offered in a formula is one KaTeX knows', { skip }, () => {
  const { commands } = knowledge();
  const math = new MathRenderer();
  const offered = new Set();
  let count = 0;
  for (const item of commands) {
    if (item.mode !== 'math') continue;
    offered.add(item.label);
    if (ENGINE_ONLY.has(item.label)) continue;
    count += 1;
    const tex = filled(item.snippet ?? item.label);
    const result = math.render(tex, false);
    assert.deepEqual(result.unknown, [], `${item.label}: KaTeX does not know it`);
    if (NEEDS_MORE.has(item.label)) assert.notEqual(result.error, null, `${item.label} is complete after all: take it off the list`);
    else assert.equal(result.error, null, `${item.label}: ${JSON.stringify(tex)} (${result.error?.message})`);
  }
  for (const name of [...NEEDS_MORE, ...ENGINE_ONLY]) assert.ok(offered.has(name), `${name} is not in the tables any more`);
  assert.ok(count > 500, `${count} commands`);
});

test('every environment compiles as the list inserts it, and its formulas are typeset', { skip }, () => {
  const { environments } = knowledge();
  const notes = environments
    .filter((item) => item.label !== 'document')
    .map((item) => {
      const text = `\\begin{${filled(environmentTemplate(item))}`;
      return item.mode === 'math' ? `\\[\n${text}\n\\]` : text;
    });
  assert.ok(notes.length > 60);
  const result = compileSource(notes.join('\n\n'));
  assert.deepEqual(
    result.diagnostics.map((problem) => problem.code),
    ['unsupported-env'],
    JSON.stringify(result.diagnostics.map((problem) => `${problem.code}: ${problem.message} (line ${problem.line})`), null, 1),
  );
  const math = new MathRenderer();
  math.setDefinitions(result.mathDefs);
  const formulas = formulasOf(result);
  assert.ok(formulas.length > 20, `${formulas.length} formulas`);
  for (const { tex, display } of formulas) {
    const typeset = math.render(tex, display);
    assert.equal(typeset.error, null, `${JSON.stringify(tex)} (${typeset.error?.message})`);
    assert.deepEqual(typeset.unknown, [], JSON.stringify(tex));
  }
});

test('every value of a list is a name, and every colour one the engine can show', { skip }, () => {
  const { values } = knowledge();
  for (const [set, items] of Object.entries(values)) {
    assert.ok(items.length > 0, set);
    for (const item of items) {
      assert.match(item.label, set === 'length' ? /^\\?[^\s{}\\%]+$/ : /^[^\s{}\\%]+$/, `${set}: ${item.label}`);
      if (set === 'color') assert.match(item.color, /^#[0-9a-fA-F]{6}$/, item.label);
    }
  }
  const note = values.color.map((item) => `\\textcolor{${item.label}}{x}`).join(' ');
  assert.deepEqual(compileSource(note).diagnostics, [], 'the compiler knows every colour the list offers');
});
