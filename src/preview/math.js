/* Typesetting formulas with KaTeX.
 *
 * The engine hands over each formula as TeX, plus the note's own macros as a
 * string of \def's. This module turns a formula into HTML and remembers the
 * result: most keystrokes leave most formulas untouched, and a note often
 * repeats the same small formula many times.
 *
 * It needs no DOM (KaTeX renders to a string), so it also runs in the tests.
 *
 * A note is not trusted to be reasonable. What it may ask of KaTeX is limited
 * here: the lengths it names, how often its macros are expanded and how much
 * they produce. The last limit is this module's own (see `metered`).
 */

import katex from '../../vendor/katex/katex.js';
import { splitDefinitions } from './plan.js';

const MAX_CACHE = 6000;
const MAX_SIZE_EM = 60;       // the largest length a formula may name: \rule{9999em}{...} may not cover the page.
                              // It bounds sizes, not places: \hspace{-99em} still moves a formula, inside the preview.
const MAX_EXPAND = 2000;      // macro expansions per formula
const MAX_TOKENS = 20000;     // ...and the tokens the note's macros may produce in one
const ENDLESS = 'this never stops expanding: is a definition written in terms of itself?';
const TOO_LARGE = 'this expands to more than a formula can hold: is a definition written in terms of itself?';
const MAX_UNKNOWN = 12;       // unknown commands shown in place before the formula counts as broken
const UNDEFINED = /^Undefined control sequence: (\\[a-zA-Z@]+)$/;
const UNDEFINED_CLASS = 'tex-undefined';

/** Counts the tokens the note's macros produce while one formula is typeset. */
class Meter {
  spent = 0;

  charge(tokens) {
    this.spent += tokens;
    if (this.spent > MAX_TOKENS) throw new katex.ParseError(TOO_LARGE);
  }
}

/**
 * A macro of the note, made to count what it produces.
 *
 * KaTeX limits how often macros are expanded, not how much that produces:
 * \def\a#1{\a{#1#1}} doubles its argument each time, and has filled the
 * memory long before the count is reached.
 *
 * KaTeX keeps \def\name#1{...} as { tokens, numArgs, delimiters }, the body
 * in reverse, and takes a function in its place that says what the macro
 * expands to. This one does what KaTeX's own expansion does, having asked the
 * meter first. Anything else (a built-in macro copied by \let, the stand-in
 * for an unknown command) is left as it is: those cannot grow.
 */
function metered(definition, meter) {
  if (definition === null || typeof definition !== 'object' || !Array.isArray(definition.tokens) || definition.unexpandable) {
    return definition;
  }
  const { tokens, numArgs, delimiters } = definition;
  return (context) => {
    meter.charge(tokens.length);
    if (!numArgs) return definition;
    const args = context.consumeArgs(numArgs, delimiters);
    const out = [];
    for (let i = tokens.length - 1; i >= 0; i -= 1) {
      let token = tokens[i];
      if (token.text !== '#') {
        out.push(token);
        continue;
      }
      if (i === 0) throw new katex.ParseError('Incomplete placeholder at end of macro body', token);
      i -= 1;
      token = tokens[i];
      if (token.text === '#') {
        out.push(token);   // ## is one #
        continue;
      }
      const argument = /^[1-9]$/.test(token.text) ? args[Number(token.text) - 1] : undefined;
      if (argument === undefined) throw new katex.ParseError('Not a valid argument number', token);
      meter.charge(argument.length);
      for (let k = argument.length - 1; k >= 0; k -= 1) out.push(argument[k]);
    }
    return { tokens: out.reverse(), numArgs: 0 };
  };
}

/** `macros`, where every macro KaTeX stores from now on is a metered one. */
function metering(macros, meter) {
  return new Proxy(macros, {
    set(target, name, value) {
      target[name] = metered(value, meter);
      return true;
    },
  });
}

/**
 * Where in `tex` KaTeX gave up, as { position, length }, or null if it did
 * not say or the place is not in `tex` at all: a problem met inside a macro
 * is reported at an offset into the text that defined the macro. KaTeX quotes
 * the text around the place in its message, which tells the two apart.
 */
function placeOf(error, tex) {
  const position = error?.position;
  const length = error?.length;
  if (!Number.isInteger(position) || !Number.isInteger(length) || position < 0 || length < 0) return null;
  const end = position + length;
  if (end > tex.length) return null;
  const left = position > 15 ? `…${tex.slice(position - 15, position)}` : tex.slice(0, position);
  const right = end + 15 < tex.length ? `${tex.slice(end, end + 15)}…` : tex.slice(end);
  const quoted = left + tex.slice(position, end).replace(/[^]/g, '$&\u0332') + right;
  return String(error.message).endsWith(quoted) ? { position, length } : null;
}

export class MathRenderer {
  #cache = new Map();
  #meter = new Meter();
  #macros = {};
  #definitions = '';
  #options = { output: 'htmlAndMathml', leqno: false };
  #generation = 0;

  /** Changes whenever formulas rendered earlier may look different now. */
  get generation() {
    return this.#generation;
  }

  /** Problems in the note's macro definitions: [{ definition, message }]. */
  definitionErrors = [];

  setOptions({ output, leqno }) {
    const next = { output: output === 'html' ? 'html' : 'htmlAndMathml', leqno: Boolean(leqno) };
    if (next.output === this.#options.output && next.leqno === this.#options.leqno) return false;
    this.#options = next;
    this.#invalidate();
    return true;
  }

  /** Install the note's macros. Returns true if they changed. */
  setDefinitions(definitions) {
    const source = definitions || '';
    if (source === this.#definitions) return false;
    this.#definitions = source;
    this.#macros = {};
    this.definitionErrors = [];
    if (source) {
      try {
        this.#define(source, this.#macros);
      } catch {
        // One definition is broken: keep all the others.
        this.#macros = {};
        for (const definition of splitDefinitions(source)) {
          const attempt = { ...this.#macros };
          try {
            this.#define(definition, attempt);
            this.#macros = attempt;
          } catch (error) {
            this.definitionErrors.push({ definition, message: describe(error) });
          }
        }
      }
    }
    this.#invalidate();
    return true;
  }

  #define(source, macros) {
    this.#typeset(source, macros, { globalGroup: true });
  }

  #typeset(tex, macros, options) {
    this.#meter.spent = 0;
    return katex.renderToString(tex, {
      ...options, macros: metering(macros, this.#meter), throwOnError: true, strict: 'ignore', maxExpand: MAX_EXPAND,
    });
  }

  #invalidate() {
    this.#cache.clear();
    this.#generation += 1;
  }

  /**
   * Typeset one formula. Returns { html, error, unknown }.
   *
   * `error` is null, or { message, position, length } saying where in `tex`
   * KaTeX gave up; `html` is then empty. The position is -1 if KaTeX did not
   * say, or gave up inside a macro: the whole formula is then the place.
   *
   * A command KaTeX does not know is not an error: the formula is typeset
   * with the command's name shown in its place, and `unknown` lists those
   * commands as { name, position, length }. A half-typed \alp therefore
   * does not blank the formula it is typed in.
   */
  render(tex, display = false) {
    const key = (display ? 'D' : 'I') + tex;
    const cached = this.#cache.get(key);
    if (cached) return cached;
    const macros = { ...this.#macros };   // a copy: \gdef inside one formula must not leak into the next
    const unknown = [];
    let result = null;
    while (result === null) {
      try {
        const html = this.#typeset(tex, macros, {
          displayMode: display,
          output: this.#options.output,
          leqno: this.#options.leqno,
          errorColor: 'var(--err)',
          trust: (context) => context.command === '\\htmlClass' && context.class === UNDEFINED_CLASS,
          maxSize: MAX_SIZE_EM,
        });
        result = { html, error: null, unknown };
      } catch (error) {
        const { position, length } = placeOf(error, tex) || { position: -1, length: 0 };
        const name = UNDEFINED.exec(error?.rawMessage || '')?.[1];
        if (name && unknown.length < MAX_UNKNOWN && !(name in macros)) {
          unknown.push({ name, position, length: name.length });   // KaTeX's token takes the spaces after it along
          macros[name] = `\\htmlClass{${UNDEFINED_CLASS}}{\\texttt{\\textbackslash ${name.slice(1)}}}`;
        } else {
          result = { html: '', error: { message: describe(error), position, length }, unknown };
        }
      }
    }
    if (this.#cache.size >= MAX_CACHE) this.#cache.clear();
    this.#cache.set(key, result);
    return result;
  }
}

function describe(error) {
  const message = String(error?.rawMessage || error?.message || error || 'cannot typeset this formula');
  if (message.startsWith('Too many expansions')) return ENDLESS;
  return message.replace(/^KaTeX parse error:\s*/, '');
}
