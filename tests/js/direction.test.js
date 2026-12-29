import assert from 'node:assert/strict';
import { test } from 'node:test';

import { EditorState } from '../../vendor/codemirror/codemirror.js';
import { decorate, hasRtl, layoutOf, lineDirection } from '../../src/editor/direction.js';
import { startState, stateAt } from '../../src/editor/latex-language.js';

/** The layout of the last line of `text`, read from the start of its paragraph. */
function layout(text) {
  const { doc } = EditorState.create({ doc: text });
  const line = doc.line(doc.lines);
  const { dir, isolates } = layoutOf(line.text, stateAt(doc, line.from));
  return { dir, isolates: isolates.map(([from, to]) => line.text.slice(from, to)) };
}

const dir = (text) => layout(text).dir;
const isolated = (text) => layout(text).isolates;

/**
 * What the editor is told about `text` when `ranges` of it are in sight (all of it, if none are
 * given): the numbers of the lines that are turned, and the parts that are isolated, as text and
 * as [from, to]. `base` is the direction of the editor itself.
 */
function marked(text, ranges, base = 'ltr') {
  const { doc } = EditorState.create({ doc: text });
  const found = decorate({ state: { doc }, visibleRanges: ranges ?? [{ from: 0, to: doc.length }] }, base);
  const spansOf = (set) => {
    const spans = [];
    set.between(0, doc.length, (from, to) => { spans.push([from, to]); });
    return spans;
  };
  const spans = spansOf(found.isolates);
  return {
    lines: spansOf(found.lines).map(([from]) => doc.lineAt(from).number),
    isolates: spans.map(([from, to]) => doc.sliceString(from, to)),
    spans,
  };
}

test('which letters are written from the right', () => {
  assert.equal(hasRtl('abc 123 \u00e9 \u4e2d \u0431'), false);
  assert.equal(hasRtl('abc \u05d0'), true);          // Hebrew
  assert.equal(hasRtl('\u0645\u0631\u062d\u0628\u0627'), true);   // Arabic
  assert.equal(hasRtl('\ufb2a'), true);              // a Hebrew presentation form
  assert.equal(hasRtl(''), false);
});

test('a line is written the way most of its words are', () => {
  assert.equal(dir('Every continuous function is bounded.'), 'ltr');
  assert.equal(dir('כל פונקציה רציפה היא חסומה.'), 'rtl');
  assert.equal(dir('Lipschitz רציפה היא פונקציה שהנגזרת שלה חסומה'), 'rtl');
  assert.equal(dir('שלום means hello, peace and goodbye'), 'ltr');
  assert.equal(dir('אב ab'), 'rtl');     // as many of each: the way it begins
  assert.equal(dir('ab אב'), 'ltr');
  assert.equal(dir(''), 'ltr');
  assert.equal(dir('123 + 456'), 'ltr');
});

test('commands, keys and formulas are not words', () => {
  assert.equal(dir('\\item ראשון'), 'rtl');
  assert.equal(dir('\\section{מבוא}'), 'rtl');
  assert.equal(dir('\\textbf{חשוב}: זה'), 'rtl');
  assert.equal(dir('\\begin{theorem}[ויירשטראס]\\label{thm:weierstrass-extreme-value}'), 'rtl');
  assert.equal(dir('אם $abcdefghijklmnop = qrstuvwxyz$ אז'), 'rtl');
  assert.equal(dir('אז \\ref{a-very-long-key-of-a-theorem} נכון'), 'rtl');
  assert.equal(dir('\\includegraphics[width=3cm]{figures/long-file-name.png} איור'), 'rtl');
  // ... but the words a command is given are words.
  assert.equal(dir('אב \\emph{an English phrase}'), 'ltr');
  assert.equal(dir('% הערה בעברית'), 'rtl');
  assert.equal(dir('x = 1 % הערה'), 'rtl');
});

test('a line of a formula is written from the left, whatever words it holds', () => {
  assert.equal(dir('\\[\n  x = 1 \\quad \\text{אם ורק אם}'), 'ltr');
  assert.equal(dir('\\begin{align}\n  f(x) &= 0 && \\text{לכל הממשיים}'), 'ltr');
  assert.equal(dir('$$\nx \\text{ אם }'), 'ltr');
  // The paragraph ended, and the formula with it.
  assert.equal(dir('$x\n\nשלום'), 'rtl');
});

test('a formula keeps its order in a line written from the right', () => {
  assert.deepEqual(isolated('יהי $f$ פונקציה רציפה ב-$[a,b)$.'), ['$f$', '$[a,b)$']);
  assert.deepEqual(isolated('אז \\(x^2\\) וגם \\[y\\] כאן'), ['\\(x^2\\)', '\\[y\\]']);
  assert.deepEqual(isolated('אז $$x = \\frac{1}{2}$$ כאן'), ['$$x = \\frac{1}{2}$$']);
  assert.deepEqual(isolated('המטריצה $A = \\begin{pmatrix} 1 & 2 \\end{pmatrix}$ הפיכה'), ['$A = \\begin{pmatrix} 1 & 2 \\end{pmatrix}$']);
  // A formula that is still open runs to the end of the line; one that began above, from its start.
  assert.deepEqual(isolated('אם $x + y'), ['$x + y']);
  assert.deepEqual(isolated('אם $x +\ny = 0$ אז סיימנו'), ['y = 0$']);
  // Words inside a formula are part of it.
  assert.deepEqual(isolated('כאשר $x \\text{ אם } y$ מתקיים'), ['$x \\text{ אם } y$']);
});

test('the environment of a formula is not the formula', () => {
  assert.deepEqual(isolated('ולכן \\begin{equation} x = 1 \\end{equation} כנדרש'), ['\\begin{equation}', 'x = 1', '\\end{equation}']);
  assert.deepEqual(isolated('\\begin{equation}\n x = 1 \\end{equation} כנדרש'), ['x = 1', '\\end{equation}']);
});

test('a command keeps its order, with the arguments that are not words from the right', () => {
  assert.deepEqual(isolated('ראו \\ref{thm:main} וגם \\cite[p.~3]{knuth} שם'), ['\\ref{thm:main}', '\\cite[p.~3]{knuth}']);
  assert.deepEqual(isolated('\\begin{theorem}[ויירשטראס]\\label{thm:w}'), ['\\begin{theorem}', '\\label{thm:w}']);
  assert.deepEqual(isolated('זה \\textbf{חשוב} מאוד'), ['\\textbf']);
  assert.deepEqual(isolated('זה \\emph{really} חשוב'), ['\\emph{really}']);
  assert.deepEqual(isolated('\\item[א] ראשון'), ['\\item']);
  assert.deepEqual(isolated('\\item [1] ראשון'), ['\\item [1]']);
  assert.deepEqual(isolated('\\newcommand{\\R}{\\mathbb{R}} % הממשיים'), ['\\newcommand{\\R}{\\mathbb{R}}']);
  assert.deepEqual(isolated('\\section{המרחב $L^2$}'), ['\\section', '$L^2$']);
  assert.deepEqual(isolated('\\section{The space $L^2$} % מרחב'), ['\\section{The space $L^2$}']);
  assert.deepEqual(isolated('עשר \\% מהם, ושורה חדשה \\\\'), ['\\%', '\\\\']);
  assert.deepEqual(isolated('קוד: \\verb|a_b{c}| כאן'), ['\\verb|a_b{c}|']);
  // An argument that never closes is not taken along.
  assert.deepEqual(isolated('ראו \\ref{thm:main וגם'), ['\\ref']);
  assert.deepEqual(isolated('שלום ~ עולם'), []);
});

test('a line that is commented out reads as it did before', () => {
  const lines = [
    'ראו \\ref{thm:main} וגם $x > 0$ כאן',
    'זה \\textbf{חשוב} מאוד',
    '\\item[א] ראשון $a$',
    'אם $x \\in \\R$ אז \\ref{a} ו-\\textbf{כך} \\\\ ועוד $y$',
    'Lipschitz רציפה היא \\emph{really} פונקציה',
    'An English line with $x$ and שלום',
  ];
  for (const line of lines) {
    for (const sign of ['% ', '%', '%%% ', '  % ', '%\t']) {
      assert.deepEqual(layout(sign + line), layout(line), sign + line);
    }
  }
  assert.deepEqual(isolated('% הערה בעברית עם \\command ו-$x$'), ['\\command', '$x$']);
  // What follows the words of a line, and a comment in a comment.
  assert.deepEqual(isolated('שלום $a$ % הערה עם \\ref{b} ועוד % ו-$c$'), ['$a$', '\\ref{b}', '$c$']);
  assert.deepEqual(isolated('%'), []);
  assert.deepEqual(isolated('%%%'), []);
  assert.deepEqual(isolated('% שלום'), []);
  // The name of a command is no more a word in a comment than out of one.
  assert.equal(dir('% \\includegraphics[width=3cm]{figures/long-file-name.png} איור'), 'rtl');
  // A line of a comment environment has no % to begin with, and reads the same.
  assert.deepEqual(layout('\\begin{comment}\nהערה עם \\command ו-$x$'), { dir: 'rtl', isolates: ['\\command', '$x$'] });
  // A formula that a comment leaves open is closed with the comment: the next line is not in it.
  assert.deepEqual(layout('% אם $x +\nשלום \\ref{a}'), { dir: 'rtl', isolates: ['\\ref{a}'] });
  // Which letter of a line is its first is a matter of where it stands, not of when it is read:
  // here the comment comes before the words, and decides where there are as many of each.
  assert.equal(dir('\\begin{comment}\nאב\\end{comment} ab'), 'rtl');
  assert.equal(dir('ab % אב'), 'ltr');
});

test('a line with thousands of % signs is read like any other', () => {
  // What follows a % is read as a line, and what follows a % in that: read each inside the one
  // before, a line with a long address in it ran out of stack, and the editor gave up on every line.
  const signs = 'שלום ' + '% a '.repeat(40000);
  assert.deepEqual(layoutOf(signs, startState()), { dir: 'ltr', isolates: [] });
  const address = `\\includegraphics[width=4cm]{data:image/svg+xml;charset=utf-8,${'%3Crect%20x%3D%221%22%2F%3E'.repeat(4000)}} איור`;
  const laid = layoutOf(address, startState());
  assert.equal(laid.dir, 'ltr');
  assert.deepEqual(laid.isolates.map(([from, to]) => address.slice(from, to)), ['\\includegraphics[width=4cm]']);
  // The last of them is still read for what it is.
  const last = `שלום ${'%20'.repeat(5000)} % ראו \\ref{a} ו-$x$`;
  assert.deepEqual(layoutOf(last, startState()).isolates.map(([from, to]) => last.slice(from, to)), ['\\ref{a}', '$x$']);
  // In an editor written from the right every line is read, with or without such letters.
  const plain = `a ${'%41'.repeat(30000)}`;
  assert.deepEqual(marked(plain, undefined, 'rtl'), { lines: [], isolates: [], spans: [] });
  assert.deepEqual(marked(`${'%'.repeat(100000)} \\ref{a}`, undefined, 'rtl').isolates, ['\\ref{a}']);
});

test('in a line from the right, a part between words from the left is one piece with them', () => {
  // The browser shows such a stretch as one piece anyway. The editor is told, because given the
  // command alone it takes the pieces in the order of the text, and its cursor goes the wrong way.
  assert.deepEqual(isolated('משפט (Theorem \\ref{thm:main} below) הוא העיקר של הפרק הזה כולו'), ['Theorem \\ref{thm:main} below']);
  assert.deepEqual(isolated('עברית ארוכה מאוד כאן then English $a+b$ more English עוד עברית ארוכה'), ['then English $a+b$ more English']);
  assert.deepEqual(
    isolated('לפי אי-שוויון Cauchy--Schwarz $|u \\cdot v| \\le 1$ inequality נקבל את הטענה המבוקשת'),
    ['Cauchy--Schwarz $|u \\cdot v| \\le 1$ inequality'],
  );
  // Only what stands between two such words: a part at either end of them belongs to neither side.
  assert.deepEqual(isolated('ראו את \\textbf{Theorem} A \\cite{rudin} B במאמר המקורי של המחבר'), ['\\textbf{Theorem}', 'A \\cite{rudin} B']);
  assert.deepEqual(
    isolated('נסמן ב-$f$ את הפונקציה (see Lemma \\ref{lem:a} and Lemma \\ref{lem:b}) מהסעיף הקודם'),
    ['$f$', 'see Lemma \\ref{lem:a} and Lemma', '\\ref{lem:b}'],
  );
  assert.deepEqual(isolated('זה $x$ word ועוד word $y$ וזהו ולא יותר'), ['$x$', '$y$']);
  // A number after such a word is written with it, and so is a part between the two.
  assert.deepEqual(isolated('מילים בעברית כאן word $x$ 5 ועוד מילים'), ['word $x$ 5']);
  assert.deepEqual(isolated('מילים בעברית כאן 5 $x$ word ועוד מילים'), ['$x$']);
  // A formula that holds a word from the right is still one part.
  assert.deepEqual(isolated('מילים בעברית כאן if $x \\text{אם} y$ then ועוד מילים'), ['if $x \\text{אם} y$ then']);
  // Between words from the right nothing is joined, and neither is a part with no word beside it.
  assert.deepEqual(isolated('כל פונקציה $f(x)$ רציפה בקטע \\ref{thm:main} היא חסומה'), ['$f(x)$', '\\ref{thm:main}']);
  assert.deepEqual(isolated('ראו \\ref{a}, \\ref{b} וגם $x$, $y$ כאן'), ['\\ref{a}', '\\ref{b}', '$x$', '$y$']);
  // A line from the left is left as it was: there the editor finds its way.
  const english = 'See \\ref{b} and $x$ here, and שלום too.';
  assert.deepEqual(layout(english), { dir: 'ltr', isolates: ['\\ref{b}', '$x$'] });
  // ... unless the editor shows every line from the right.
  const shown = layoutOf(english, startState(), 'rtl');
  assert.deepEqual(shown.isolates.map(([from, to]) => english.slice(from, to)), ['See \\ref{b} and $x$ here, and']);
  assert.deepEqual(marked('See \\ref{b} and $x$ here.', undefined, 'rtl').isolates, ['See \\ref{b} and $x$ here']);
});

test('the editor is told: the lines from the right, and the parts that keep their order', () => {
  const note = marked('An English line.\nיהי $f$ רציפה ב-\\ref{a}.\n\nSee \\ref{b} and $x$.\n% הערה עם $y$');
  assert.deepEqual(note.lines, [2, 5]);
  assert.deepEqual(note.isolates, ['$f$', '\\ref{a}', '$y$']);
  // A line with no letter from the right is not read at all.
  assert.deepEqual(marked('An English line with $x$ and \\ref{a}.'), { lines: [], isolates: [], spans: [] });
  // In an editor that is written from the right every line is laid out, and none is turned.
  const turned = marked('An English line with $x$.\nיהי $f$ רציפה.\nplain words', undefined, 'rtl');
  assert.deepEqual(turned.lines, []);
  assert.deepEqual(turned.isolates, ['$x$', '$f$']);
});

test('a formula between Hebrew words keeps its order in a line written from the left', () => {
  // Without it the browser turns the formula with the words around it: $-1$ is shown as 1$-$.
  const line = marked('We have שלום $-1$ עולם here in an English line.');
  assert.deepEqual(line.lines, []);
  assert.deepEqual(line.isolates, ['$-1$']);
  assert.deepEqual(marked('The word שלום and \\ref{thm:a} and \\textbf{עולם}.').isolates, ['\\ref{thm:a}', '\\textbf']);
});

test('a line too long to be in sight whole is laid out once', () => {
  // The editor shows such a line in pieces, each a range of its own. Laid out once for each, the
  // parts came twice and out of order, and the editor gave up on the whole plugin.
  const unit = 'לפי משפט \\ref{thm:a} מתקיים $x>0$ ולכן ';
  const long = unit.repeat(110);
  const text = `${long}\nשורה $y$ קצרה\n${long}`;
  const whole = marked(text);
  assert.equal(whole.isolates.length, 2 * 220 + 1);
  assert.deepEqual(whole.lines, [1, 2, 3]);
  const second = long.length + 1;
  const third = second + 'שורה $y$ קצרה'.length + 1;
  const cases = [
    [[{ from: 0, to: 900 }, { from: 2100, to: 3000 }], [1]],
    [[{ from: 10, to: 20 }, { from: 30, to: 40 }, { from: long.length - 5, to: long.length }], [1]],
    [[{ from: 0, to: 900 }, { from: 2100, to: second + 3 }], [1, 2]],
    [[{ from: 100, to: 200 }, { from: 300, to: third + 10 }, { from: third + 500, to: third + 600 }, { from: text.length - 9, to: text.length }], [1, 2, 3]],
    [[{ from: 5, to: 5 }, { from: 5, to: 5 }], [1]],
    [[{ from: second, to: second }, { from: second + 2, to: second + 4 }], [2]],
  ];
  for (const base of ['ltr', 'rtl']) {
    for (const [ranges, lines] of cases) {
      const seen = marked(text, ranges, base);
      assert.deepEqual(seen.lines, base === 'ltr' ? lines : [], JSON.stringify(ranges));
      const expected = whole.spans.filter(([from]) => lines.includes(from < second ? 1 : from < third ? 2 : 3));
      assert.deepEqual(seen.spans, expected, JSON.stringify(ranges));
    }
  }
});

test('whatever is in sight, the parts lie in order and none comes twice', () => {
  let seed = 20261229;
  const random = (below) => {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    return seed % below;
  };
  const pieces = ['שלום ', 'עולם ', 'word ', '$x^2$ ', '\\ref{a} ', '\\textbf{חשוב} ', '% הערה $y$ ', '\\begin{equation} ', '\\end{equation} ',
    '$', '{', '}', '\\[ ', '\\] ', 'ארוך '.repeat(40)];
  for (let round = 0; round < 300; round += 1) {
    const lines = [];
    for (let n = 1 + random(6); n > 0; n -= 1) {
      let line = '';
      for (let k = random(9); k > 0; k -= 1) line += pieces[random(pieces.length)];
      lines.push(line);
    }
    const text = lines.join('\n');
    const points = [];
    for (let k = 2 * (1 + random(4)); k > 0; k -= 1) points.push(random(text.length + 1));
    points.sort((a, b) => a - b);
    const ranges = [];
    for (let k = 0; k < points.length; k += 2) ranges.push({ from: points[k], to: points[k + 1] });
    for (const base of ['ltr', 'rtl']) {
      const { spans, lines: turned } = marked(text, ranges, base);   // throws, if they are out of order
      let reached = 0;
      for (const [from, to] of spans) {
        assert.ok(from >= reached && to > from, `${JSON.stringify(text)} ${JSON.stringify(ranges)}`);
        reached = to;
      }
      assert.equal(new Set(turned).size, turned.length);
    }
  }
});

test('the parts never overlap and lie in the order of the line', () => {
  const lines = [
    'אם $x \\in \\R$ אז \\ref{a} ו-\\textbf{כך} \\\\ ועוד $y$',
    '\\begin{equation} x \\end{equation} שלום \\begin{equation} y \\end{equation}',
    '\\section{א $x$ ב \\emph{c} ד}\\label{sec:a}',
    '$a$$b$ $$c$$ \\(d\\) שלום',
  ];
  for (const text of lines) {
    const { doc } = EditorState.create({ doc: text });
    const { isolates } = layoutOf(text, stateAt(doc, 0));
    let reached = 0;
    for (const [from, to] of isolates) {
      assert.ok(from >= reached && to > from && to <= text.length, text);
      assert.ok(!/^\s|\s$/.test(text.slice(from, to)), text);
      reached = to;
    }
  }
});

test('reading a line leaves the state where the next line begins', () => {
  const text = 'אם $x +\ny = 0$ אז\n\\begin{align}\nx &= \\text{שלום}\n\\end{align}\nסוף';
  const { doc } = EditorState.create({ doc: text });
  const state = stateAt(doc, 0);
  const seen = [];
  for (let n = 1; n <= doc.lines; n += 1) {
    const line = doc.line(n);
    assert.deepEqual(state.math, stateAt(doc, line.from).math, `line ${n}`);
    seen.push(layoutOf(line.text, state).dir);
  }
  assert.deepEqual(seen, ['rtl', 'rtl', 'ltr', 'ltr', 'ltr', 'rtl']);
});

test('the setting: nothing at all for an editor written from the left', () => {
  assert.deepEqual(lineDirection('ltr'), []);
  assert.deepEqual(lineDirection('nonsense'), []);
  assert.ok(lineDirection('auto').length > 0);
  assert.ok(lineDirection('rtl').length > lineDirection('auto').length);
  // Both make a state the editor accepts.
  for (const mode of ['auto', 'rtl']) EditorState.create({ doc: 'שלום $x$', extensions: lineDirection(mode) });
});
