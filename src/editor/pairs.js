/* LaTeX-aware pairing of delimiters, on top of CodeMirror's closeBrackets
 * (which handles plain `(`, `[` and `{`).
 *
 *   $        ->  $|$        and typing $ again in an empty pair  ->  $$|$$
 *   \( \[ \{ ->  \(|\)  \[|\]  \{|\}
 *   typing a closer that is already there steps over it
 *   Backspace inside an empty pair removes both halves
 *
 * The decisions are pure functions of the editor state, so they are tested
 * without a browser; `latexPairs` wires them to the keyboard.
 */

import { EditorSelection, EditorView, Prec, keymap } from '../../vendor/codemirror/codemirror.js';

const MAX_PARAGRAPH_LINES = 400;
const ESCAPED_CLOSERS = { '(': '\\)', '[': '\\]', '{': '\\}' };
const CLOSER_OF = { ')': '\\)', ']': '\\]', '}': '\\}' };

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
 * closing, \{ would be closed by a bare }. */
function typedOpener(state, range, ch) {
  const { doc } = state;
  if (!afterBackslash(doc, range.from)) return null;
  const closer = ESCAPED_CLOSERS[ch];
  if (!range.empty) {
    return {
      changes: [{ from: range.from, insert: ch }, { from: range.to, insert: closer }],
      range: EditorSelection.range(range.anchor + 1, range.head + 1),
    };
  }
  const pos = range.head;
  const next = doc.sliceString(pos, Math.min(doc.length, pos + 1));
  return roomForEscaped(next) ? insert(pos, ch + closer, 1) : insert(pos, ch, 1);
}

function typedCloser(state, range, ch) {
  const { doc } = state;
  if (!range.empty) return null;
  const pos = range.head;
  // "\" was typed just before, and "\)" is what follows: land after it instead of doubling it.
  if (!afterBackslash(doc, pos) || doc.sliceString(pos, Math.min(doc.length, pos + 2)) !== CLOSER_OF[ch]) return null;
  return { changes: { from: pos - 1, to: pos }, range: EditorSelection.cursor(pos + 1) };
}

/** The transaction for typing `text` LaTeX-style, or null to let the editor handle it. */
export function pairOnInput(state, text) {
  if (state.readOnly) return null;
  let handler;
  if (text === '$') handler = typedDollar;
  else if (text in ESCAPED_CLOSERS) handler = typedOpener;
  else if (text in CLOSER_OF) handler = typedCloser;
  else return null;
  let declined = false;
  const spec = state.changeByRange((range) => {
    const result = handler(state, range, text);
    if (result) return result;
    declined = true;
    return { range };
  });
  if (declined) return null;
  return state.update(spec, { scrollIntoView: true, userEvent: 'input.type' });
}

/** The transaction for Backspace inside an empty pair, or null. */
export function pairOnBackspace(state) {
  if (state.readOnly) return null;
  const { doc } = state;
  let declined = false;
  const spec = state.changeByRange((range) => {
    const pos = range.head;
    if (range.empty) {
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

export const latexPairs = Prec.high([
  EditorView.inputHandler.of((view, from, to, text) => {
    if (view.composing) return false;
    const { main } = view.state.selection;
    if (from !== main.from || to !== main.to) return false;
    const transaction = pairOnInput(view.state, text);
    if (!transaction) return false;
    view.dispatch(transaction);
    return true;
  }),
  keymap.of([{
    key: 'Backspace',
    run(view) {
      const transaction = pairOnBackspace(view.state);
      if (!transaction) return false;
      view.dispatch(transaction);
      return true;
    },
  }]),
]);
