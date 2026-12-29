import assert from 'node:assert/strict';
import { test } from 'node:test';

import { units } from '../../src/preview/glue.js';
import { MathRenderer } from '../../src/preview/math.js';

const math = { math: true };
const text = (value) => ({ text: value });
const other = {};

/* What a run holds, written out: the formulas as $, the words as they are. */
function runs(items) {
  return units(items).map(({ from, to }) => {
    let held = '';
    for (let index = from[0]; index <= to[0]; index += 1) {
      const item = items[index];
      if (item.math) held += '$';
      else held += item.text.slice(index === from[0] ? from[1] : 0, index === to[0] ? to[1] : undefined);
    }
    return held;
  });
}

test('a formula keeps the full stop, the comma and the bracket written against it', () => {
  assert.deepEqual(runs([text('and let '), math, text('. No '), math, text(' divides '), math, text(',')]), ['$.', '$,']);
  assert.deepEqual(runs([text('see ('), math, text(') and')]), ['($)']);
  assert.deepEqual(runs([math, text('; then')]), ['$;']);
  assert.deepEqual(runs([text('is it '), math, text('?')]), ['$?']);
});

test('a formula with a space on either side is kept with nothing, and neither are words alone', () => {
  assert.deepEqual(units([text('a '), math, text(' b')]), []);
  assert.deepEqual(units([math]), []);
  assert.deepEqual(units([text('only words here')]), []);
  assert.deepEqual(units([text('word')]), []);
  assert.deepEqual(units([]), []);
});

test('a run says where it begins and where it ends, to the character', () => {
  assert.deepEqual(units([text('see ('), math, text(') and')]), [{ from: [0, 4], to: [2, 1] }]);
  assert.deepEqual(units([math, text('.')]), [{ from: [0, 0], to: [1, 1] }]);
  assert.deepEqual(units([text('x'), math]), [{ from: [0, 0], to: [1, 1] }]);
});

test('a suffix, a tie and a hyphen hold a formula as a space does not', () => {
  assert.deepEqual(runs([text('the '), math, text('-th term')]), ['$-th']);
  assert.deepEqual(runs([text('holds for\u00a0'), math, text(' and')]), ['for\u00a0$']);
  assert.deepEqual(runs([text('an '), math, text('-neighbourhood of '), math]), ['$-neighbourhood']);
  assert.deepEqual(runs([text('Theorem\u00a01 and\u00a0'), math]), ['and\u00a0$']);
});

test('formulas written against each other are one run, and a text may end one run and begin the next', () => {
  assert.deepEqual(runs([math, text('-'), math]), ['$-$']);
  assert.deepEqual(runs([text('a map '), math, text(':'), math, text('.')]), ['$:$.']);
  assert.deepEqual(runs([math, math]), ['$$']);
  assert.deepEqual(runs([math, text(', '), math, text(', '), math]), ['$,', '$,']);
  assert.deepEqual(units([math, text('-th of\u00a0'), math]), [{ from: [0, 0], to: [1, 3] }, { from: [1, 4], to: [2, 1] }]);
});

test('what is neither words nor a formula is kept with nothing', () => {
  assert.deepEqual(runs([text('x'), other, math, text('.')]), ['$.']);
  assert.deepEqual(units([text('see ('), other, math]), []);
  assert.deepEqual(units([math, other, text('.')]), []);
  assert.deepEqual(units([math, null, text('.')]), []);
});

test('an empty text neither joins nor parts', () => {
  assert.deepEqual(runs([math, text(''), text('.')]), ['$.']);
  assert.deepEqual(units([text(''), math, text('')]), []);
});

test('every kind of space parts, and so does a place marked for breaking', () => {
  for (const space of [' ', '\t', '\n', '\r', '\u200b']) {
    assert.deepEqual(units([text(`a${space}`), math, text(`${space}b`)]), [], JSON.stringify(space));
    assert.deepEqual(runs([text(`a${space}(`), math, text(`)${space}b`)]), ['($)'], JSON.stringify(space));
  }
});

test('writing without spaces parts at every character; its punctuation does not', () => {
  assert.deepEqual(units([text('\u8bbe'), math, text('\u4e3a\u5b9e\u6570')]), []);                  // Chinese
  assert.deepEqual(runs([text('\u8bbe'), math, text('\u3002\u4e3a')]), ['$\u3002']);              // ...and its full stop
  assert.deepEqual(units([text('\u3053\u3053\u3067'), math, text('\u306f')]), []);                // Japanese
  assert.deepEqual(units([text('\uc5ec\uae30\uc11c'), math, text('\ub294')]), []);                // Korean
  assert.deepEqual(units([text('\u0e43\u0e2b\u0e49'), math, text('\u0e40\u0e1b\u0e47\u0e19')]), []);   // Thai
  assert.deepEqual(units([text('\ud842\udfb7'), math, text('\ud842\udfb7')]), []);                // an ideograph of two code units
  assert.deepEqual(runs([text('\ud842\udfb7('), math, text(')\ud842\udfb7')]), ['($)']);
});

test('Hebrew and Greek are written with spaces: a letter written against a formula stays with it', () => {
  assert.deepEqual(runs([text('\u05e0\u05d6\u05db\u05d9\u05e8 \u05e9-'), math, text(' \u05e8\u05e6\u05d9\u05e4\u05d4')]), ['\u05e9-$']);
  assert.deepEqual(runs([text('\u03b3\u03b9\u03b1 '), math, text('.')]), ['$.']);
});

test('KaTeX still names the parts of a formula as glue.js looks for them', () => {
  // Between such parts a line may break: glue.js marks those places again inside what it keeps whole.
  const { html } = new MathRenderer().render('a = b + c', false);
  assert.equal((html.match(/<span class="katex-base">/g) ?? []).length, 3);
  assert.match(html, /<span class="katex-html" aria-hidden="true"><span class="katex-base">/);
  assert.doesNotMatch(html, /<wbr/);
});
