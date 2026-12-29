/* Typesetting formulas with KaTeX.
 *
 * The engine hands over each formula as TeX, plus the note's own macros as a
 * string of \def's. This module turns a formula into HTML and remembers the
 * result: most keystrokes leave most formulas untouched, and a note often
 * repeats the same small formula many times.
 *
 * It needs no DOM (KaTeX renders to a string), so it also runs in the tests.
 */

import katex from '../../vendor/katex/katex.js';
import { splitDefinitions } from './plan.js';

const MAX_CACHE = 6000;
const MAX_SIZE_EM = 60;       // \rule{9999em}{...} may not cover the page
const MAX_EXPAND = 2000;      // macro expansions per formula
const MAX_UNKNOWN = 12;       // unknown commands shown in place before the formula counts as broken
const UNDEFINED = /^Undefined control sequence: (\\[a-zA-Z@]+)$/;
const UNDEFINED_CLASS = 'tex-undefined';

export class MathRenderer {
  #cache = new Map();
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
    katex.renderToString(source, { macros, globalGroup: true, throwOnError: true, strict: 'ignore', maxExpand: MAX_EXPAND });
  }

  #invalidate() {
    this.#cache.clear();
    this.#generation += 1;
  }

  /**
   * Typeset one formula. Returns { html, error, unknown }.
   *
   * `error` is null, or { message, position, length } saying where in `tex`
   * KaTeX gave up (position -1 if unknown); `html` is then empty.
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
        const html = katex.renderToString(tex, {
          displayMode: display,
          output: this.#options.output,
          leqno: this.#options.leqno,
          macros,
          throwOnError: true,
          errorColor: 'var(--err)',
          strict: 'ignore',
          trust: (context) => context.command === '\\htmlClass' && context.class === UNDEFINED_CLASS,
          maxSize: MAX_SIZE_EM,
          maxExpand: MAX_EXPAND,
        });
        result = { html, error: null, unknown };
      } catch (error) {
        const position = Number.isInteger(error?.position) ? error.position : -1;
        const length = Number.isInteger(error?.length) ? error.length : 0;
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
  return message.replace(/^KaTeX parse error:\s*/, '');
}
