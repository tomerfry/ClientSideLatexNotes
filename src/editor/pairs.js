/* LaTeX-aware pairing of delimiters, on top of CodeMirror's closeBrackets
 * (which handles plain `(`, `[` and `{`).
 *
 *   $        ->  $|$        and typing $ again in an empty pair  ->  $$|$$
 *   \( \[ \{ ->  \(|\)  \[|\]  \{|\}
 *   \left(   ->  \left(| \right)      (and \left[ \left| \left\{)
 *   typing a closer that is already there steps over it, and \right) typed
 *   by hand takes the place of the one that \left( was given
 *   Backspace inside an empty pair removes both halves
 *
 * The decisions are pure functions of the editor state, so they are tested
 * without a browser; `latexPairs()` wires them to the keyboard.
 */

import { EditorSelection, EditorView, Prec, keymap } from '../../vendor/codemirror/codemirror.js';
import { escapedAt, stripComment } from './latex-language.js';

const MAX_PARAGRAPH_LINES = 400;
const ESCAPED_CLOSERS = { '(': '\\)', '[': '\\]', '{': '\\}' };
const CLOSER_OF = { ')': '\\)', ']': '\\]', '}': '\\}' };
const RIGHT_OF = { '(': ')', '[': ']', '|': '|' };
const LEFT_OR_RIGHT = /\\(left|right)(?![a-zA-Z@])/g;
const GIVEN_RIGHT = /^ ?\\right(?:[)\]|]|\\\})/;
/* What follows \right: a delimiter, or the backslash that one starts with (\rangle, \}). */
const AFTER_RIGHT = /^[)\]|.>/\\]$/;

/** Does the text before `pos` end with the command `\left`? */
function afterLeft(doc, pos) {
  return pos >= 5 && doc.sliceString(pos - 5, pos) === '\\left' && !afterBackslash(doc, pos - 5);
}

/**
 * Which dollar math `pos` is inside, judging by the paragraph up to there:
 * null, 'inline' ($), 'display' ($$) or 'closing' (between the two dollars
 * that end a display).
 */
export function dollarMode(doc, pos) {
  const last = doc.lineAt(pos);
  let first = last.number;
  while (first > 1 && last.number - first < MAX_PARAGRAPH_LINES && doc.line(first - 1).text.trim() !== '') first -= 1;
  let mode = null;
  for (let n = first; n <= last.number; n += 1) {
    const line = n === last.number ? last : doc.line(n);
    const text = n === last.number ? line.text.slice(0, pos - line.from) : line.text;
    for (let i = 0; i < text.length; i += 1) {
      const ch = text[i];
      if (ch === '\\') i += 1;
      else if (ch === '%') break;
      else if (ch === '$') {
        const double = text[i + 1] === '$';
        if (mode === null) {
          mode = double ? 'display' : 'inline';
          if (double) i += 1;
        } else if (mode === 'inline') {
          mode = null;
        } else if (double) {
          mode = null;
          i += 1;
        } else if (n === last.number && i === text.length - 1) {
          mode = 'closing';
        }
      }
    }
  }
  return mode;
}

/** Is the character before `pos` a backslash that is not itself escaped? */
export function afterBackslash(doc, pos) {
  let count = 0;
  const line = doc.lineAt(pos);
  for (let i = pos - line.from - 1; i >= 0 && line.text[i] === '\\'; i -= 1) count += 1;
  return count % 2 === 1;
}

/* A closer is only added where it cannot glue itself to what follows. */
const roomToPair = (next) => next === '' || /[\s)\]}.,;:!?]/.test(next);
/* ...which for \( \[ \{ is also before what ends a formula or a cell, as for plain brackets. */
const roomForEscaped = (next) => roomToPair(next) || next === '$' || next === '&' || next === '>';

const insert = (pos, text, cursor) => ({ changes: { from: pos, insert: text }, range: EditorSelection.cursor(pos + cursor) });
const stepOver = (pos, count = 1) => ({ range: EditorSelection.cursor(pos + count) });

function typedDollar(state, range) {
  const { doc } = state;
  if (!range.empty) {
    return {
      changes: [{ from: range.from, insert: '$' }, { from: range.to, insert: '$' }],
      range: EditorSelection.range(range.anchor + 1, range.head + 1),
    };
  }
  const pos = range.head;
  if (afterBackslash(doc, pos)) return insert(pos, '$', 1);
  const next = doc.sliceString(pos, Math.min(doc.length, pos + 1));
  const mode = dollarMode(doc, pos);
  if (mode === 'inline') {
    const empty = doc.sliceString(Math.max(0, pos - 1), pos) === '$' && next === '$';
    if (empty && doc.sliceString(pos + 1, Math.min(doc.length, pos + 2)) !== '$') return insert(pos, '$$', 1);
    return next === '$' ? stepOver(pos) : insert(pos, '$', 1);
  }
  if (mode === 'display' || mode === 'closing') return next === '$' ? stepOver(pos) : insert(pos, '$', 1);
  return roomToPair(next) ? insert(pos, '$$', 1) : insert(pos, '$', 1);
}

/* A bracket typed after a backslash: \( \[ \{. Its closer is escaped as well,
 * so this is settled here every time: left to the editor's own bracket
 * closing, \{ would be closed by a bare }. A delimiter typed after \left gets
 * its \right. */
function typedOpener(state, range, ch, leftRight) {
  const { doc } = state;
  const escaped = ch in ESCAPED_CLOSERS && afterBackslash(doc, range.from);
  if (!range.empty) {
    if (!escaped) return null;
    return {
      changes: [{ from: range.from, insert: ch }, { from: range.to, insert: ESCAPED_CLOSERS[ch] }],
      range: EditorSelection.range(range.anchor + 1, range.head + 1),
    };
  }
  const pos = range.head;
  const room = roomForEscaped(doc.sliceString(pos, Math.min(doc.length, pos + 1)));
  if (!escaped) {
    // \left( ... \right): the delimiter that has to follow sooner or later.
    return leftRight && room && ch in RIGHT_OF && afterLeft(doc, pos) ? insert(pos, `${ch} \\right${RIGHT_OF[ch]}`, 1) : null;
  }
  if (!room) return insert(pos, ch, 1);
  if (leftRight && ch === '{' && afterLeft(doc, pos - 1)) return insert(pos, '{ \\right\\}', 1);
  return insert(pos, ch + ESCAPED_CLOSERS[ch], 1);
}

/* How many more \right than \left the paragraph around `line` has. */
function surplusOfRight(doc, line) {
  let first = line.number;
  while (first > 1 && line.number - first < MAX_PARAGRAPH_LINES && doc.line(first - 1).text.trim() !== '') first -= 1;
  let surplus = 0;
  for (let n = first; n <= doc.lines && n - line.number < MAX_PARAGRAPH_LINES; n += 1) {
    const text = stripComment(n === line.number ? line.text : doc.line(n).text);
    if (n > line.number && text.trim() === '') break;
    LEFT_OR_RIGHT.lastIndex = 0;
    for (let m = LEFT_OR_RIGHT.exec(text); m; m = LEFT_OR_RIGHT.exec(text)) {
      if (!escapedAt(text, m.index)) surplus += m[1] === 'right' ? 1 : -1;
    }
  }
  return surplus;
}

/* The delimiter of a \right that was typed out, in front of the \right that
 * \left( was given: the formula now has one \right too many, and it is the
 * given one that goes. (It may close with another delimiter: [a, b), or with
 * none: \right.) */
function typedRight(state, range, ch) {
  if (!range.empty) return null;
  const { doc } = state;
  const pos = range.head;
  const line = doc.lineAt(pos);
  const before = line.text.slice(0, pos - line.from);
  const typed = /\\right$/.exec(before);
  if (!typed || escapedAt(before, typed.index)) return null;
  const given = GIVEN_RIGHT.exec(line.text.slice(pos - line.from));
  if (!given || surplusOfRight(doc, line) <= 0) return null;
  return { changes: { from: pos, to: pos + given[0].length, insert: ch }, range: EditorSelection.cursor(pos + 1) };
}

function typedCloser(state, range, ch) {
  const { doc } = state;
  if (!range.empty) return null;
  const pos = range.head;
  // "\" was typed just before, and "\)" is what follows: land after it instead of doubling it.
  if (!afterBackslash(doc, pos) || doc.sliceString(pos, Math.min(doc.length, pos + 2)) !== CLOSER_OF[ch]) return null;
  return { changes: { from: pos - 1, to: pos }, range: EditorSelection.cursor(pos + 1) };
}

/**
 * The transaction for typing `text` LaTeX-style, or null to let the editor
 * handle it. With `leftRight`, a delimiter typed after \left gets its \right.
 */
export function pairOnInput(state, text, { leftRight = true } = {}) {
  if (state.readOnly) return null;
  let handler = null;
  if (text === '$') handler = typedDollar;
  else if (text in ESCAPED_CLOSERS || (leftRight && text in RIGHT_OF)) handler = typedOpener;
  else if (text in CLOSER_OF) handler = typedCloser;
  const closesRight = leftRight && AFTER_RIGHT.test(text);
  if (!handler && !closesRight) return null;
  let declined = false;
  const spec = state.changeByRange((range) => {
    const result = (closesRight ? typedRight(state, range, text) : null) ?? (handler ? handler(state, range, text, leftRight) : null);
    if (result) return result;
    declined = true;
    return { range };
  });
  if (declined) return null;
  return state.update(spec, { scrollIntoView: true, userEvent: 'input.type' });
}

const LEFT_OPENER = /\\left(\(|\[|\||\\\{)$/;

/** The transaction for Backspace inside an empty pair, or null. */
export function pairOnBackspace(state, { leftRight = true } = {}) {
  if (state.readOnly) return null;
  const { doc } = state;
  let declined = false;
  const spec = state.changeByRange((range) => {
    const pos = range.head;
    if (range.empty) {
      const left = leftRight ? LEFT_OPENER.exec(doc.sliceString(Math.max(0, pos - 7), pos)) : null;
      if (left && !afterBackslash(doc, pos - left[0].length)) {
        // \left(| \right): the delimiter goes, and the \right it was given goes with it.
        const closer = ` \\right${left[1] === '\\{' ? '\\}' : RIGHT_OF[left[1]]}`;
        if (doc.sliceString(pos, Math.min(doc.length, pos + closer.length)) === closer) {
          const from = pos - left[1].length;
          return { changes: { from, to: pos + closer.length }, range: EditorSelection.cursor(from) };
        }
      }
      const before = doc.sliceString(Math.max(0, pos - 2), pos);
      const after = doc.sliceString(pos, Math.min(doc.length, pos + 2));
      const escaped = Object.entries(ESCAPED_CLOSERS).find(([open, close]) => before === `\\${open}` && after === close);
      if (escaped && !afterBackslash(doc, pos - 2)) {
        return { changes: { from: pos - 2, to: pos + 2 }, range: EditorSelection.cursor(pos - 2) };
      }
      if (before.endsWith('$') && after.startsWith('$') && !afterBackslash(doc, pos - 1)) {
        const mode = dollarMode(doc, pos);
        const emptyInline = mode === 'inline' && !before.startsWith('$$');
        const emptyDisplay = mode === 'display' && before === '$$' && after === '$$';
        if (emptyInline || emptyDisplay) {
          return { changes: { from: pos - 1, to: pos + 1 }, range: EditorSelection.cursor(pos - 1) };
        }
      }
    }
    declined = true;
    return { range };
  });
  if (declined) return null;
  return state.update(spec, { scrollIntoView: true, userEvent: 'delete.backward' });
}

/** The pairing as an extension. `leftRight`: also give \left( its \right). */
export function latexPairs(options = {}) {
  return Prec.high([
    EditorView.inputHandler.of((view, from, to, text) => {
      if (view.composing) return false;
      const { main } = view.state.selection;
      if (from !== main.from || to !== main.to) return false;
      const transaction = pairOnInput(view.state, text, options);
      if (!transaction) return false;
      view.dispatch(transaction);
      return true;
    }),
    keymap.of([{
      key: 'Backspace',
      run(view) {
        const transaction = pairOnBackspace(view.state, options);
        if (!transaction) return false;
        view.dispatch(transaction);
        return true;
      },
    }]),
  ]);
}
