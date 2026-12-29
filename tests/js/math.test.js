import assert from 'node:assert/strict';
import { test } from 'node:test';

import katex from '../../vendor/katex/katex.js';
import { MathRenderer } from '../../src/preview/math.js';
import { compileFile, compileSource, engineMissing, formulasOf } from './_engine.js';

test('formulas are typeset inline or displayed', () => {
  const math = new MathRenderer();
  const inline = math.render('a^2 + b^2', false);
  const display = math.render('a^2 + b^2', true);
  assert.equal(inline.error, null);
  assert.deepEqual(inline.unknown, []);
  assert.match(inline.html, /^<span class="katex">/);
  assert.match(display.html, /^<span class="katex-display">/);
  assert.match(inline.html, /<math /);          // MathML for screen readers, by default
});

test('results are cached until something they depend on changes', () => {
  const math = new MathRenderer();
  const first = math.render('x', false);
  assert.equal(math.render('x', false), first);
  assert.notEqual(math.render('x', true), first);

  const generation = math.generation;
  assert.equal(math.setDefinitions(''), false);
  assert.equal(math.generation, generation);
  assert.equal(math.setDefinitions('\\def\\x{y}'), true);
  assert.equal(math.generation, generation + 1);
  assert.notEqual(math.render('x', false), first);
  assert.equal(math.setDefinitions('\\def\\x{y}'), false);

  assert.equal(math.setOptions({ output: 'htmlAndMathml', leqno: false }), false);
  assert.equal(math.setOptions({ output: 'html', leqno: false }), true);
  assert.doesNotMatch(math.render('x', false).html, /<math /);
  assert.equal(math.generation, generation + 2);
});

test("the note's macros are available in every formula", () => {
  const math = new MathRenderer();
  math.setDefinitions('\\def\\R{\\mathbb{R}}\\def\\norm#1{\\lVert #1\\rVert}\\def\\pair#1#2{(#1, #2)}');
  assert.deepEqual(math.definitionErrors, []);
  for (const tex of ['x \\in \\R', '\\norm{x}', '\\pair{a}{\\norm{b}}']) {
    const { error, unknown } = math.render(tex, false);
    assert.equal(error, null, tex);
    assert.deepEqual(unknown, [], tex);
  }
  assert.match(math.render('\\R', false).html, /mathbb/);
});

test('one broken definition does not take the others with it', () => {
  const math = new MathRenderer();
  math.setDefinitions('\\def\\good{g}\\def\\bad#1#3{x}\\def\\fine{\\frac{1}{2}}');
  assert.equal(math.definitionErrors.length, 1);
  assert.match(math.definitionErrors[0].definition, /^\\def\\bad/);
  assert.equal(typeof math.definitionErrors[0].message, 'string');
  assert.equal(math.render('\\good + \\fine', false).error, null);
  assert.deepEqual(math.render('\\good + \\fine', false).unknown, []);
  assert.deepEqual(math.render('\\bad', false).unknown.map((u) => u.name), ['\\bad']);
});

test('a definition made inside one formula does not leak into the next', () => {
  const math = new MathRenderer();
  assert.equal(math.render('\\gdef\\leak{1} \\leak', false).error, null);
  assert.deepEqual(math.render('\\leak', false).unknown.map((u) => u.name), ['\\leak']);
});

test('an unknown command is shown in place and the rest is typeset', () => {
  const math = new MathRenderer();
  const { html, error, unknown } = math.render('\\alp + \\frac{1}{2} + \\bta', false);
  assert.equal(error, null);
  assert.deepEqual(unknown, [{ name: '\\alp', position: 0, length: 4 }, { name: '\\bta', position: 21, length: 4 }]);
  assert.match(html, /class="[^"]*tex-undefined/);
  assert.match(html, /mfrac/);
  assert.ok(html.includes('alp') && html.includes('bta'));
});

test('a formula with a great many unknown commands counts as broken', () => {
  const math = new MathRenderer();
  const names = 'abcdefghijklmnop'.split('').map((letter) => `\\zz${letter}`);
  const { error, unknown } = math.render(names.join(' '), false);
  assert.equal(unknown.length, 12);
  assert.match(error.message, /Undefined control sequence/);
});

test('a syntax error says what is wrong and where', () => {
  const math = new MathRenderer();
  const missing = math.render('x + \\frac{1}', false);
  assert.equal(missing.html, '');
  assert.equal(typeof missing.error.message, 'string');
  assert.doesNotMatch(missing.error.message, /^KaTeX parse error/);
  assert.ok(missing.error.position >= 0 && missing.error.position <= 'x + \\frac{1}'.length);

  const open = math.render('e^{i\\pi', false);
  assert.match(open.error.message, /Expected '}'/);
  assert.equal(math.render('a }', false).error.position, 2);
});

test('a problem met inside a macro is placed at the whole formula', () => {
  // KaTeX reports it at an offset into the text that defined the macro, which is not a place in the formula.
  const math = new MathRenderer();
  math.setDefinitions('\\def\\pad{aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa}\\def\\half{x^}\\def\\odd{\\nosuch}');
  const long = 'a + b + c + d + e + f + g + h + i + j + k + l + m + n + o + p + q + r + s + t + ';
  const broken = math.render(`${long}\\half`, false);
  assert.match(broken.error.message, /Expected group after/);
  assert.deepEqual([broken.error.position, broken.error.length], [-1, 0]);

  const unknown = math.render(`${long}\\odd + \\nosuchother`, false);
  assert.equal(unknown.error, null);
  assert.deepEqual(unknown.unknown, [
    { name: '\\nosuch', position: -1, length: 7 },
    { name: '\\nosuchother', position: long.length + 7, length: 12 },
  ]);

  // ...while one in the formula itself is still found, at its start, its end and far inside
  assert.equal(math.render('}', false).error.position, 0);
  assert.equal(math.render(`${long}\\frac{1}`, false).error.position, long.length + 8);
  assert.equal(math.render(`${long}x^ }${long}`, false).error.position, long.length + 1);   // the ^
});

test('runaway macros and absurd sizes are stopped', () => {
  const math = new MathRenderer();
  math.setDefinitions('\\def\\loop{\\loop x}');
  assert.match(math.render('\\loop', false).error.message, /never stops expanding/);
  const huge = math.render('\\rule{9999em}{9999em}', false);
  assert.equal(huge.error, null);
  assert.match(huge.html, /border-right-width:60em/);
  assert.doesNotMatch(huge.html, /width:9999em/);
});

test('macros that multiply what they are given are stopped by what they produce', () => {
  // KaTeX counts expansions: thirty of the first one are a gigabyte of tokens.
  const cases = {
    'doubles its argument': ['\\def\\a#1{\\a{#1#1}}', '\\a{xx}'],
    'defined in the formula': ['', '\\def\\a#1{\\a{#1#1}}\\a{xx}'],
    'defined in a group': ['', '{\\newcommand{\\a}[1]{\\a{#1#1}}\\a{xx}}'],
    'a chain of definitions': [
      Array.from({ length: 40 }, (_, i) => `\\def\\c${'abcdefghij'[Math.floor(i / 10)]}${'abcdefghij'[i % 10]}#1{`
        + `\\c${'abcdefghij'[Math.floor((i + 1) / 10)]}${'abcdefghij'[(i + 1) % 10]}{#1#1}}`).join('') + '\\def\\cea#1{#1}',
      '\\caa{x}',
    ],
    'a copy made by \\let': ['\\def\\a#1{\\b{#1#1}}\\let\\b\\a', '\\b{xx}'],
    'a large body, used often': [`\\def\\big{${'x'.repeat(5000)}}`, '\\big'.repeat(50)],
    'many copies of a long argument': [`\\def\\many#1{${'#1'.repeat(400)}}`, `\\many{${'y'.repeat(400)}}`],
    'through \\edef': ['\\def\\d#1{#1#1}', `\\edef\\e{${'\\d{'.repeat(24)}x${'}'.repeat(24)}}\\e`],
  };
  for (const [name, [definitions, tex]] of Object.entries(cases)) {
    const math = new MathRenderer();
    const started = performance.now();
    math.setDefinitions(definitions);
    assert.deepEqual(math.definitionErrors, [], name);
    const result = math.render(tex, false);
    assert.ok(performance.now() - started < 1500, `${name}: took ${Math.round(performance.now() - started)} ms`);
    assert.equal(result.html, '', name);
    assert.match(result.error.message, /more than a formula can hold|never stops expanding/, name);
  }
});

test('counting what macros produce does not change what they expand to', () => {
  const definitions = [
    '\\def\\R{\\mathbb{R}}', '\\def\\norm#1{\\lVert #1\\rVert}', '\\def\\pair#1#2{(#1, #2)}',
    '\\def\\swap#1#2{#2#1}', '\\def\\ip(#1,#2){\\langle #1, #2\\rangle}',
    '\\def\\until#1.{\\mathbf{#1}}', '\\def\\twice#1{#1\\,#1}', '\\def\\set#1{\\{#1\\}}', '\\let\\eps\\varepsilon',
    '\\let\\normcopy\\norm', '\\def\\nine#1#2#3#4#5#6#7#8#9{#9#8#7#6#5#4#3#2#1}', '\\def\\empty{}',
    '\\def\\nest#1{\\twice{\\twice{#1}}}',
  ].join('');
  const formulas = [
    '\\R^n', '\\norm{x} + \\norm{\\pair{a}{b}}', '\\swap ab + \\swap{\\alpha}{\\frac{1}{2}}', '\\ip(u,v)',
    '\\until abc. d', '\\twice{\\twice{x}}', '\\set{x \\mid x > 0}', '\\eps + \\normcopy{y}', '\\nine abcdefghi',
    '\\empty x\\empty', '\\nest{\\R}', '\\def\\local#1{#1^2}\\local{q} + {\\def\\local{w}\\local}\\local3',
    '\\newcommand{\\opt}[2]{#1_{#2}}\\opt{a}{b}', '\\begin{aligned} \\norm{x} &= \\twice{1} \\\\ &= \\R \\end{aligned}',
    '\\gdef\\g#1{(#1)}\\g{\\g{x}}', '\\edef\\e{\\twice{y}}\\e', '\\text{a \\twice{b} $\\norm{c}$}',
  ];
  const plain = {};
  katex.renderToString(definitions, { macros: plain, globalGroup: true, throwOnError: true });
  const math = new MathRenderer();
  math.setDefinitions(definitions);
  assert.deepEqual(math.definitionErrors, []);
  for (const tex of formulas) {
    for (const display of [false, true]) {
      const expected = katex.renderToString(tex, { macros: { ...plain }, displayMode: display, throwOnError: true });
      const result = math.render(tex, display);
      assert.equal(result.error, null, tex);
      assert.equal(result.html, expected, tex);
    }
  }
  // and KaTeX's own complaints about a macro's use are still KaTeX's
  for (const tex of ['\\ip[u,v]', '\\norm', '\\until abc']) {
    let expected = '';
    try {
      katex.renderToString(tex, { macros: { ...plain }, throwOnError: true });
    } catch (error) {
      expected = error.rawMessage;
    }
    assert.notEqual(expected, '', tex);
    assert.equal(math.render(tex, false).error.message, expected, tex);
  }
});

/** The tags of some HTML as [{ name, attrs }]; fails if anything looks like a tag but is not read as one. */
function tagsOf(html) {
  const tags = [];
  for (const match of html.matchAll(/<([a-zA-Z][\w:-]*)((?:\s+[\w:-]+(?:="[^"]*")?)*)\s*\/?>/g)) {
    const attrs = {};
    for (const attr of match[2].matchAll(/([\w:-]+)(?:="([^"]*)")?/g)) attrs[attr[1].toLowerCase()] = attr[2] ?? '';
    tags.push({ name: match[1].toLowerCase(), attrs });
  }
  assert.equal(tags.length, (html.match(/<[a-zA-Z]/g) || []).length, html);
  return tags;
}

test('formulas cannot bring links, scripts, styles or images into the page', () => {
  const math = new MathRenderer();
  const attempts = [
    '\\href{javascript:alert(1)}{x}',
    '\\href{https://example.com}{x}',
    '\\url{https://example.com}',
    '\\htmlClass{app-danger}{x}',
    '\\htmlId{app}{x}',
    '\\htmlStyle{position:fixed;inset:0}{x}',
    '\\htmlData{x=1}{x}',
    '\\includegraphics{https://example.com/pixel.png}',
    '\\text{<img src=x onerror=alert(1)>}',
    '\\text{</span><script>alert(1)</script>}',
    '\\text{" onmouseover="alert(1)}',
  ];
  const allowed = new Set(['span', 'math', 'semantics', 'annotation', 'mrow', 'mi', 'mo', 'mn', 'mtext', 'mstyle', 'mspace', 'mpadded', 'svg', 'path']);
  for (const tex of attempts) {
    for (const { name, attrs } of tagsOf(math.render(tex, false).html)) {
      assert.ok(allowed.has(name), `${tex} made a <${name}>`);
      for (const [attr, value] of Object.entries(attrs)) {
        assert.ok(!/^(?:href|src|id|action|formaction|srcdoc|data-.*|on.*)$/.test(attr), `${tex} set ${attr}`);
        if (attr === 'class') assert.doesNotMatch(value, /app-danger/, tex);
        if (attr === 'style') assert.doesNotMatch(value, /position|inset|url\(/, tex);
      }
    }
  }
  // the one class the renderer itself uses is all \htmlClass can set
  const marked = tagsOf(math.render('\\htmlClass{tex-undefined}{x}', false).html);
  assert.ok(marked.some(({ attrs }) => /\btex-undefined\b/.test(attrs.class || '')));
});

test('equation numbers go left when asked', () => {
  const math = new MathRenderer();
  assert.doesNotMatch(math.render('a \\tag{1}', true).html, /leqno/);
  math.setOptions({ output: 'htmlAndMathml', leqno: true });
  assert.match(math.render('a \\tag{1}', true).html, /leqno/);
});

/* ── the engine and KaTeX, together ────────────────────────────────────── */

function typesetAll(result) {
  const math = new MathRenderer();
  math.setDefinitions(result.mathDefs);
  const problems = [];
  for (const { tex, display } of formulasOf(result)) {
    const { error, unknown } = math.render(tex, display);
    if (error) problems.push(`${tex}: ${error.message}`);
    for (const { name } of unknown) problems.push(`${tex}: unknown ${name}`);
  }
  return { definitionErrors: math.definitionErrors, problems, count: formulasOf(result).length };
}

for (const path of ['assets/notes/welcome.tex', 'tests/fixtures/sample.tex']) {
  test(`KaTeX typesets every formula the engine makes of ${path}`, { skip: engineMissing }, () => {
    const result = compileFile(path);
    assert.deepEqual(result.diagnostics, []);
    const { definitionErrors, problems, count } = typesetAll(result);
    assert.deepEqual(definitionErrors, []);
    assert.deepEqual(problems, []);
    assert.equal(count, result.stats.formulas);
    assert.ok(count > 10);
  });
}

test('KaTeX accepts the display environments as the engine rewrites them', { skip: engineMissing }, () => {
  const environments = {
    equation: 'a = b',
    'equation*': 'a = b',
    align: 'a &= b \\\\ c &= d \\nonumber \\\\ e &= f \\tag{$\\ast$}',
    'align*': 'a &= b \\\\ c &= d',
    gather: 'a = b \\\\ c = d',
    'gather*': 'a = b \\\\ c = d',
    multline: 'a + b \\\\ + c',
    'multline*': 'a + b \\\\ + c',
    alignat: '{2} a &= b & c &= d',
    'alignat*': '{2} a &= b & c &= d',
    flalign: 'a &= b',
    eqnarray: 'a &=& b \\\\ c &=& d',
    displaymath: 'a = b',
    math: 'a = b',
  };
  const inner = ['\\begin{cases} 1 & x > 0 \\\\ 0 & \\text{otherwise} \\end{cases}', '\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}',
    '\\begin{aligned} a &= b \\\\ c &= d \\end{aligned}', '\\begin{split} a &= b \\\\ &= c \\end{split}', '\\begin{array}{c|c} a & b \\\\ \\hline c & d \\end{array}'];
  const source = [
    '\\newcommand{\\R}{\\mathbb{R}} \\newcommand{\\abs}[1]{\\lvert #1 \\rvert} \\DeclareMathOperator{\\rank}{rank}',
    ...Object.entries(environments).map(([name, body]) => `\\begin{${name}}\n${body} \\label{l:${name}}\n\\end{${name}}`),
    ...inner.map((body) => `\\[ f(x) = ${body} \\]`),
    'Inline $\\abs{x} \\in \\R$, \\(\\rank A\\), see \\eqref{l:equation} and $\\text{by \\eqref{l:align}}$.',
    '\\begin{subequations}\\begin{align} a &= b \\\\ c &= d \\end{align}\\end{subequations}',
  ].join('\n\n');
  const result = compileSource(source);
  assert.deepEqual(result.diagnostics.filter((d) => d.severity === 'error'), []);
  const { definitionErrors, problems, count } = typesetAll(result);
  assert.deepEqual(definitionErrors, []);
  assert.deepEqual(problems, []);
  assert.ok(count >= Object.keys(environments).length + inner.length);
});

test('KaTeX takes the paired delimiters of mathtools in all the ways they are called', { skip: engineMissing }, () => {
  const source = [
    '\\DeclarePairedDelimiter\\abs{\\lvert}{\\rvert} \\DeclarePairedDelimiter{\\set}{\\{}{\\}} \\DeclarePairedDelimiter\\paren{(}{)}',
    '\\DeclarePairedDelimiterX{\\inner}[2]{\\langle}{\\rangle}{#1 \\delimsize\\vert #2}',
    '$\\abs{x} + \\abs*{\\frac{1}{2}} + \\abs[\\Big]{y} + \\abs{\\abs{z}}$',
    '$\\set{1, 2} \\set*{\\frac12} \\set[\\big]{3} \\paren*{\\sum_i a_i} \\paren[\\bigg]{b}$',
    '\\[ \\inner{a}{b} = \\inner*{\\frac{a}{2}}{b} = \\inner[\\big]{a}{b} \\]',
  ].join('\n\n');
  const result = compileSource(source);
  assert.deepEqual(result.diagnostics, []);
  const { definitionErrors, problems, count } = typesetAll(result);
  assert.deepEqual(definitionErrors, []);
  assert.deepEqual(problems, []);
  assert.equal(count, 3);

  const math = new MathRenderer();
  math.setDefinitions(result.mathDefs);
  const classes = (tex) => math.render(tex, false).html;
  assert.match(classes('\\abs*{\\frac{1}{2}}'), /delimsizing|delimcenter/, 'the starred one is sized to fit');
  assert.doesNotMatch(classes('\\abs{x}'), /delimsizing|delimcenter/);
  assert.match(classes('\\abs[\\Big]{x}'), /delimsizing/);
  assert.match(classes('\\inner*{\\frac{a}{2}}{b}'), /delimsizing|delimcenter/);
});

test('equation numbers survive the options that move them around', { skip: engineMissing }, () => {
  const source = '\\section{A}\n\\begin{equation}a\\end{equation}\n\\begin{align} b &= c \\\\ d &= e \\end{align}\n\\section{B}\n\\begin{equation}f\\end{equation}';
  for (const options of [{}, { equationsWithin: 'section' }, { numberEquations: false }, { numberSections: false, equationsWithin: 'section' }]) {
    const { problems } = typesetAll(compileSource(source, options));
    assert.deepEqual(problems, [], JSON.stringify(options));
  }
});
