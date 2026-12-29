/* Lines written from the right.
 *
 * Hebrew and Arabic are written from the right, LaTeX from the left, and a
 * note in Hebrew has both in every line. Left to itself the browser orders a
 * line by its letters alone: the backslash of \textbf lands behind the name,
 * the last brace of \ref{thm:main} in front of the command, and $[a,b)$ comes
 * out as (a,b]$. So the editor is told, line by line:
 *
 *   - which way the line is written: from the right if most of the letters
 *     of its own words are (commands, keys and formulas are not words);
 *   - which parts of it keep their order from the left, whatever is around
 *     them: a formula, and a command with those of its arguments that hold
 *     no letter written from the right.
 *
 * The second holds for every line with such a letter, also one that is
 * written from the left: a formula between two Hebrew words would be turned
 * with them. A line without such a letter is left as it was, so a note in
 * English costs one test for each line shown.
 *
 * In a line from the right, a part that stands between words written from
 * the left is one piece with them: "(Theorem \ref{thm:main} below)" is a
 * single stretch from the left, which is how the browser shows it anyway.
 * The editor has to be told, because it does not work that out: given the
 * command alone, it takes the three pieces in the order of the text, and the
 * cursor then goes through them the wrong way.
 *
 * layoutOf() is the reading, and needs no editor: the tests use it as it is.
 */

import { Decoration, Direction, EditorView, Prec, ViewPlugin } from '../../vendor/codemirror/codemirror.js';
import { readLine, startState, stateAt } from './latex-language.js';

/* Hebrew, Arabic, Syriac, Thaana, N'Ko, Samaritan and Mandaic, with their presentation forms (lang.py). */
const FROM_THE_RIGHT = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc]/;
const LETTER = /\p{L}/gu;

/** Does the text hold a letter that is written from the right? */
export function hasRtl(text) {
  return FROM_THE_RIGHT.test(text);
}

/* The tokens that are words of the note: its text and its headings. (A comment is read for what is in it.) */
const WORDS = new Set([null, 'texHeading']);
/* The tokens that begin something written from the left. */
const COMMANDS = new Set(['texCommand', 'texEnvKeyword', 'texEscape', 'texVerbatim']);
const CLOSER = { '{': '}', '[': ']' };

/* Where the group that opens at `at` closes on this line, or -1. */
function closing(text, at) {
  const open = text[at];
  const close = CLOSER[open];
  let depth = 0;
  for (let i = at; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '\\') i += 1;
    else if (ch === '%') return -1;
    else if (ch === open) depth += 1;
    else if (ch === close) {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/**
 * How one line is laid out: { dir, isolates }.
 *
 * `dir` is 'rtl' if the line is written from the right. `isolates` are the
 * parts that are written from the left in any case, as [from, to] pairs of
 * offsets into the line, in order and apart from each other.
 *
 * `state` is the tokenizer's state at the start of the line (see stateAt in
 * latex-language.js); it is advanced to the end of the line.
 *
 * `shown` is the direction the line is shown in, where that is not its own:
 * 'rtl' in an editor in which every line is laid out from the right.
 */
export function layoutOf(text, state, shown = null) {
  const found = { rtl: 0, ltr: 0, first: null, firstAt: Infinity, isolates: [], comments: [] };
  read(text, state, 0, found);
  // What follows a % is read as the line it would be, and what follows a % in that as well: one
  // after the other, and not one inside the other. A line may hold thousands of them (an address
  // with %20 in it), and reading each inside the one before ran out of stack.
  for (let i = 0; i < found.comments.length; i += 1) {
    const [from, to] = found.comments[i];
    read(text.slice(from, to), startState(), from, found);
  }
  const dir = found.rtl > found.ltr || (found.rtl === found.ltr && found.first === 'rtl') ? 'rtl' : 'ltr';
  const isolates = tidy(found.isolates, text);
  return { dir, isolates: (shown ?? dir) === 'rtl' ? joined(isolates, text) : isolates };
}

/* Reads `text`, which begins `shift` characters into its line, and adds to `found` the letters
   of its words, the parts of it that are written from the left, and what it comments out. */
function read(text, state, shift, found) {
  const isolates = [];
  let formula = state.math !== null ? 0 : -1;   // where the formula that is open began
  let keyword = -1;                             // the last \begin or \end
  let command = null;                           // the command whose arguments may still follow

  const count = (from, to) => {
    for (const match of text.slice(from, to).matchAll(LETTER)) {
      const right = FROM_THE_RIGHT.test(match[0]);
      if (right) found.rtl += 1;
      else found.ltr += 1;
      // The first letter of the line, wherever in it the reading is.
      const at = shift + from + match.index;
      if (at < found.firstAt) {
        found.firstAt = at;
        found.first = right ? 'rtl' : 'ltr';
      }
    }
  };

  readLine(text, state, (type, from, to, math) => {
    if (type === 'texEnvKeyword') keyword = from;
    if (math === null && state.math !== null) {
      // A formula opens: at its $ or \[, or behind the name of its environment.
      formula = type === 'texBrace' ? to : from;
      command = null;
      return;
    }
    if (math !== null) {
      if (state.math === null) {
        // ...and closes: with its $ or \], or in front of the \end of its environment.
        const end = type === 'texBrace' ? Math.max(keyword, formula) : to;
        if (formula >= 0 && end > formula) isolates.push([formula, end]);
        if (type === 'texBrace' && keyword >= formula) isolates.push([keyword, to]);
        formula = -1;
      }
      return;
    }
    if (command && from < command[1]) {
      // Inside an argument that went with its command: \emph{word} is a word, \ref{key} is not,
      // and neither is what stands in [brackets], which is a key more often than not.
      if (from >= command.quiet && (type === null || type === 'texHeading')) count(from, to);
      return;
    }
    if (command && to > from && (text[from] === '{' || text[from] === '[') && from === command[1]) {
      const end = closing(text, from);
      if (end >= 0 && !hasRtl(text.slice(from, end))) {
        command[1] = end + 1;
        if (text[from] === '[') command.quiet = end + 1;
        return;
      }
    }
    if (type === null && text.slice(from, to).trim() === '' && command && from === command[1] && /^\s*[[{]/.test(text.slice(to))
        && command.spaced) {
      command[1] = to;   // \newcommand {\R}: the space before an argument goes with it
      return;
    }
    command = null;
    if (COMMANDS.has(type)) {
      command = [from, to];
      command.quiet = 0;
      command.spaced = type === 'texCommand' || type === 'texEnvKeyword';
      isolates.push(command);
      if (type !== 'texCommand' && type !== 'texEnvKeyword') command = null;
    } else if (type === 'texComment') {
      // A line that is commented out reads as it did before: what follows its % is laid out
      // as the line it would be, with its own commands and formulas kept in order. (So is a
      // line of a comment environment, which has no % to begin with.) It is read by itself:
      // a formula that began in the comment of the line above is not known here.
      const lead = text.slice(from, to).search(/[^%]/);
      if (lead >= 0) found.comments.push([shift + from + lead, shift + to]);
    } else if (WORDS.has(type)) {
      count(from, to);
    }
  });
  if (formula >= 0 && state.math !== null && text.length > formula) isolates.push([formula, text.length]);
  for (const [from, to] of isolates) found.isolates.push([from + shift, to + shift]);
}

/* In order, apart, without the spaces at their ends, and none of a single sign. */
function tidy(isolates, text) {
  const out = [];
  let reached = 0;
  for (const [start, stop] of isolates.map(([from, to]) => [from, to]).sort((a, b) => a[0] - b[0] || b[1] - a[1])) {
    let from = Math.max(start, reached);
    let to = stop;
    while (from < to && /\s/.test(text[from])) from += 1;
    while (to > from && /\s/.test(text[to - 1])) to -= 1;
    if (to - from < 2) continue;
    out.push([from, to]);
    reached = to;
  }
  return out;
}

const DIGIT = /[0-9]/;
const A_LETTER = /\p{L}/u;

/*
 * The parts of a line that is shown from the right, with each part that stands between words
 * from the left made one piece with those words.
 *
 * Such a piece runs from the first letter written from the left to the last one, or to a number
 * that follows it (which is written with it), as long as no letter from the right comes between
 * that is not inside a part. What stands before the first letter or behind the last is left as
 * it was: a formula between a Hebrew word and an English one belongs to neither.
 */
function joined(isolates, text) {
  if (isolates.length === 0) return isolates;
  const out = [];
  let first = -1;       // where the stretch from the left that is being read began
  let last = -1;        // and where it ends, as far as it is read
  let held = [];        // the parts met since it began
  const close = () => {
    const within = held.findIndex(([, to]) => to > last);
    const inside = within < 0 ? held.length : within;
    if (inside > 0) out.push([first, last], ...held.slice(inside));
    else out.push(...held);
    first = -1;
    last = -1;
    held = [];
  };
  let next = 0;
  for (let pos = 0; pos < text.length;) {
    if (next < isolates.length && pos === isolates[next][0]) {
      if (first >= 0) held.push(isolates[next]);
      else out.push(isolates[next]);
      pos = isolates[next][1];
      next += 1;
      continue;
    }
    const letter = String.fromCodePoint(text.codePointAt(pos));
    if (FROM_THE_RIGHT.test(letter)) {
      if (first >= 0) close();
    } else if (A_LETTER.test(letter)) {
      if (first < 0) first = pos;
      last = pos + letter.length;
    } else if (first >= 0 && DIGIT.test(letter)) {
      last = pos + 1;
    }
    pos += letter.length;
  }
  if (first >= 0) close();
  return out;
}

const RTL_LINE = Decoration.line({ attributes: { dir: 'rtl' } });
const ISOLATE = Decoration.mark({ class: 'cm-ltr', bidiIsolate: Direction.LTR });

/*
 * The decorations for what is on screen: the lines that are written the
 * other way than the editor, and the parts that are isolated.
 *
 * `base` is the direction of the editor itself. With 'ltr' only the lines
 * that hold a letter from the right are read; with 'rtl' every line is laid
 * out from the right, so every line with a command in it is.
 *
 * `view` is asked for its document and for what is in sight, and for nothing
 * else: the tests hand over just those.
 */
export function decorate(view, base) {
  const { doc } = view.state;
  const lines = [];
  const marks = [];
  let done = -1;         // where the last line that was laid out ends
  for (const { from, to } of view.visibleRanges) {
    let state = null;
    let next = -1;       // the number of the line `state` is at the start of
    // Of a very long line only pieces are in sight, each a range of its own: the line is laid out once.
    for (let pos = Math.max(from, done + 1); pos <= to;) {
      const line = doc.lineAt(pos);
      pos = line.to + 1;
      done = line.to;
      const wanted = base === 'rtl' ? line.text.includes('\\') || line.text.includes('$') || hasRtl(line.text) : hasRtl(line.text);
      if (!wanted) continue;
      if (state === null || next !== line.number) {
        if (state !== null && next < line.number && line.number - next < 40) {
          // A few lines without such letters lie between: read on through them.
          for (let n = next; n < line.number; n += 1) readLine(doc.line(n).text, state, () => {});
        } else {
          state = stateAt(doc, line.from);
        }
      }
      const { dir, isolates } = layoutOf(line.text, state, base === 'rtl' ? 'rtl' : null);
      next = line.number + 1;
      if (base === 'ltr' && dir === 'rtl') lines.push(RTL_LINE.range(line.from));
      for (const [start, end] of isolates) marks.push(ISOLATE.range(line.from + start, line.from + end));
    }
  }
  return { lines: Decoration.set(lines), isolates: Decoration.set(marks) };
}

function directionPlugin(base) {
  const plugin = ViewPlugin.fromClass(class {
    constructor(view) {
      Object.assign(this, decorate(view, base));
    }

    update(update) {
      if (update.docChanged || update.viewportChanged) Object.assign(this, decorate(update.view, base));
    }
  });
  const lines = (view) => view.plugin(plugin)?.lines ?? Decoration.none;
  const isolates = (view) => view.plugin(plugin)?.isolates ?? Decoration.none;
  // The lowest precedence: the isolating spans are then the outer ones, and the colours of the
  // highlighter lie inside them. A span that isolates only half a command isolates nothing.
  return [plugin, EditorView.decorations.of(lines), Prec.lowest([EditorView.decorations.of(isolates), EditorView.bidiIsolatedRanges.of(isolates)])];
}

/**
 * The extension for the setting editor.direction:
 *   'auto'  each line by its own words;
 *   'rtl'   every line from the right;
 *   'ltr'   every line from the left, in the order the browser gives it (as an editor without this module).
 */
export function lineDirection(mode) {
  if (mode === 'rtl') {
    return [EditorView.contentAttributes.of({ dir: 'rtl' }), EditorView.perLineTextDirection.of(true), directionPlugin('rtl')];
  }
  if (mode === 'auto') return [EditorView.perLineTextDirection.of(true), directionPlugin('ltr')];
  return [];
}
