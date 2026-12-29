/* Environments in the source: which \begin goes with which \end.
 *
 * Three reflexes of the editor depend on it:
 *
 *   - Enter after \begin{name} adds the \end{name} that is missing;
 *   - Enter at the end of an \item starts the next one, and Enter again on
 *     the item it started takes that away and ends the list;
 *   - a change to the name in \begin{...} is made in its \end{...} too, and
 *     the other way round.
 *
 * They have to answer in the keystroke itself, so they are decided here, from
 * the text, and not by the engine. All three change text the user did not
 * type, so each acts only where the text leaves no doubt about what belongs
 * together, and otherwise leaves the keystroke to the editor.
 *
 * The decisions are pure functions of the editor state; `environmentReflexes`
 * wires them to the keyboard.
 */

import {
  EditorSelection, EditorState, Prec, StateEffect, StateField, getIndentUnit, indentString, keymap,
} from '../../vendor/codemirror/codemirror.js';
import {
  VERBATIM_ENVIRONMENTS, bracesOf, escapedAt, inert, openVerbatim, stateAt, stripComment,
} from './latex-language.js';

const ENV = /\\(begin|end)\s*\{([^{}\n]*)\}/g;
/* \begin{name}, its arguments, and the label that often follows on the same line. */
const OPENER = /\\begin\s*\{([^{}]*)\}(?:\s*(?:\[[^\]]*\]|\{(?:[^{}]|\{[^{}]*\})*\}))*(?:\s*\\label\s*\{[^{}]*\})?\s*$/;
const OPEN_NAME = /\\begin\s*\{[^{}]*$/;
const ITEM = /^(\s*)\\item(?![a-zA-Z@])\s*(\[[^\]]*\])?(.*)$/;
const END_LINE = /^\s*\\end\s*\{[^{}]*\}/;
const LISTS = new Set(['itemize', 'enumerate', 'description', 'compactitem', 'compactenum', 'tasks', 'checklist']);
const NOT_A_NAME = /[{}\\%\n]/;

/**
 * Every \begin{name} and \end{name} of `text`, in order, leaving out comments,
 * \verb and whatever a verbatim environment holds:
 * [{ kind: 'begin' | 'end', name, raw, from, to, nameFrom, nameTo }]
 * (`raw` is the name as written, spaces included).
 */
export function environmentTokens(text) {
  const tokens = [];
  ENV.lastIndex = 0;
  for (let m = ENV.exec(text); m; m = ENV.exec(text)) {
    if (escapedAt(text, m.index) || inert(text, m.index)) continue;
    const nameFrom = m.index + m[0].length - 1 - m[2].length;
    const name = m[2].trim();
    tokens.push({ kind: m[1], name, raw: m[2], from: m.index, to: m.index + m[0].length, nameFrom, nameTo: nameFrom + m[2].length });
    if (m[1] === 'begin' && VERBATIM_ENVIRONMENTS.has(name) && m[0] === `\\begin{${name}}`) {
      // Nothing is LaTeX until its own \end.
      const at = text.indexOf(`\\end{${name}}`, ENV.lastIndex);
      if (at < 0) break;
      ENV.lastIndex = at;
    }
  }
  return tokens;
}

/**
 * Which \end closes which \begin: an \end closes the nearest open \begin of
 * its name, and what was opened inside it and never closed stays unclosed.
 * Returns an array parallel to `tokens`: the index of the partner, or -1.
 */
export function pairTokens(tokens) {
  const partner = new Array(tokens.length).fill(-1);
  const stack = [];
  tokens.forEach((token, index) => {
    if (token.kind === 'begin') {
      stack.push(index);
      return;
    }
    for (let depth = stack.length - 1; depth >= 0; depth -= 1) {
      if (tokens[stack[depth]].name === token.name) {
        partner[index] = stack[depth];
        partner[stack[depth]] = index;
        stack.length = depth;
        return;
      }
    }
  });
  return partner;
}

/** Does `tokens` have more \begin{name} than \end{name}? */
export function lacksEnd(tokens, name) {
  let open = 0;
  for (const token of tokens) {
    if (token.name === name) open += token.kind === 'begin' ? 1 : -1;
  }
  return open > 0;
}

/**
 * The partner of token `index` when there is no doubt about it, otherwise -1.
 * Both names are written alike, and nothing without a partner of its own
 * could be the real one:
 *
 *   - nothing between the two is unpaired: an \end that is being typed for
 *     the inner \begin{aligned} reads \end{align} on the way, and is not the
 *     end of the \begin{align} around it;
 *   - no \begin of that name before the \end, and no \end of it after the
 *     \begin, is unpaired.
 */
export function surePartner(tokens, partner, index) {
  const other = partner[index];
  if (other < 0 || tokens[other].raw !== tokens[index].raw) return -1;
  const { name } = tokens[index];
  const begin = Math.min(index, other);
  const end = Math.max(index, other);
  for (let i = 0; i < tokens.length; i += 1) {
    if (partner[i] >= 0) continue;
    if (i > begin && i < end) return -1;
    if (tokens[i].name === name && (tokens[i].kind === 'begin' ? i < end : i > begin)) return -1;
  }
  return other;
}

/**
 * An \end that closes nothing and stands where the \end of the \begin at
 * `index` would: after it, inside whatever encloses it, and not claimed by a
 * \begin that is unclosed in between. Its index, or -1.
 */
export function orphanEnd(tokens, partner, index) {
  let unclosed = 0;
  for (let i = index + 1; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (partner[i] >= 0) {
      if (token.kind === 'end' && partner[i] < index) return -1;    // what encloses it ends here
    } else if (token.kind === 'begin') {
      unclosed += 1;
    } else if (unclosed === 0) {
      return i;
    } else {
      unclosed -= 1;
    }
  }
  return -1;
}

/* How far the line that `pos` is on is indented. */
const indentAt = (text, pos) => /^[ \t]*/.exec(text.slice(text.lastIndexOf('\n', pos - 1) + 1, pos))[0].length;

/**
 * Where the pairing is in doubt, the indentation says whose an \end is: one
 * that stands further left than the \begin at `begin` closes something
 * around it, one that stands where it does or further right is its own.
 */
export function standsWith(text, tokens, begin, end) {
  return indentAt(text, tokens[end].from) >= indentAt(text, tokens[begin].from);
}

const oneCursor = (state) => (!state.readOnly && state.selection.ranges.length === 1 && state.selection.main.empty
  ? state.selection.main.head : -1);

const indentationOf = (text) => /^\s*/.exec(text)[0];

/**
 * Enter right after \begin{name}: the transaction that opens a line inside
 * the environment and closes it, or null if it is closed already.
 */
export function closeEnvironmentOnEnter(state, { indent = true, items = true } = {}) {
  let pos = oneCursor(state);
  if (pos < 0) return null;
  const { doc } = state;
  const line = doc.lineAt(pos);
  let before = line.text.slice(0, pos - line.from);
  const after = line.text.slice(pos - line.from);
  if (/^\}\s*$/.test(after) && OPEN_NAME.test(before)) {
    // \begin{name|}: the brace was closed as it was typed. Enter says the name is complete.
    before += '}';
    pos += 1;
  } else if (after.trim() !== '') {
    return null;
  }
  const match = stripComment(before) === before ? OPENER.exec(before) : null;
  const name = match ? match[1].trim() : '';
  if (!name) return null;
  // The whole of a note goes between \begin{document} and its \end: not the next line.
  if (name === 'document' && doc.sliceString(line.to).trim() !== '') return null;

  const text = doc.toString();
  const tokens = environmentTokens(text);
  const index = tokens.findIndex((token) => token.kind === 'begin' && token.from === line.from + match.index);
  if (index < 0 || !lacksEnd(tokens, name)) return null;
  const closer = pairTokens(tokens)[index];
  // One \end{name} is missing somewhere in the note. If this \begin has one
  // that stands where it does, it is another \begin that lacks its \end.
  if (closer >= 0 && standsWith(text, tokens, index, closer)) return null;

  const base = indentationOf(line.text);
  const literal = VERBATIM_ENVIRONMENTS.has(name);
  const step = indent && !literal && name !== 'document' ? indentString(state, getIndentUnit(state)) : '';
  const inner = `${literal ? '' : base}${step}${items && LISTS.has(name) ? '\\item ' : ''}`;
  return state.update({
    changes: { from: pos, insert: `\n${inner}\n${base}\\end{${name}}` },
    selection: EditorSelection.cursor(pos + 1 + inner.length),
    scrollIntoView: true,
    userEvent: 'input',
  });
}

const itemStarted = StateEffect.define();

/**
 * Where the cursor was left in the empty \item that Enter started, for as
 * long as nothing else has happened: -1 after any change or move. It tells
 * the item the editor made from one the user typed, which Enter must not
 * take away.
 */
export const startedItem = StateField.define({
  create: () => -1,
  update(value, tr) {
    for (const effect of tr.effects) if (effect.is(itemStarted)) return effect.value;
    return tr.docChanged || tr.selection ? -1 : value;
  },
});

/* Does a line end in something it began (a group, an environment), or end something it did not begin? */
function leavesOpen(text) {
  let depth = 0;
  for (const [, step] of bracesOf(text)) {
    depth += step;
    if (depth < 0) return true;
  }
  if (depth !== 0) return true;
  ENV.lastIndex = 0;
  for (let m = ENV.exec(text); m; m = ENV.exec(text)) {
    depth += m[1] === 'begin' ? 1 : -1;
    if (depth < 0) return true;
  }
  return depth !== 0;
}

/**
 * Enter at the end of an \item line: the transaction that starts the next
 * item. Enter again in the item it started takes that away, to end the list.
 * Null where Enter is the editor's: in an empty item the user typed, and
 * after a line that goes on below (an open formula, group or environment).
 */
export function continueListOnEnter(state) {
  const pos = oneCursor(state);
  if (pos < 0) return null;
  const { doc } = state;
  const line = doc.lineAt(pos);
  const match = ITEM.exec(line.text);
  if (!match || openVerbatim(doc.sliceString(0, line.from)) !== null) return null;
  const [, indent, label, rest] = match;
  const empty = rest.trim() === '' && (!label || label === '[]');

  if (empty && state.field(startedItem, false) === pos) {
    const next = line.number < doc.lines ? doc.line(line.number + 1) : null;
    if (next && END_LINE.test(next.text)) {
      // The last item of the list: the line goes, and the cursor leaves the list.
      return state.update({
        changes: { from: line.from, to: next.from },
        selection: EditorSelection.cursor(line.from + next.text.length),
        scrollIntoView: true,
        userEvent: 'delete',
      });
    }
    return state.update({
      changes: { from: line.from + indent.length, to: line.to },
      selection: EditorSelection.cursor(line.from + indent.length),
      scrollIntoView: true,
      userEvent: 'delete',
    });
  }
  const before = line.text.slice(0, pos - line.from);
  if (empty || stripComment(before) !== before || line.text.slice(pos - line.from).trim() !== '') return null;
  if (leavesOpen(line.text) || stateAt(doc, pos).math !== null) return null;
  const next = `\n${indent}\\item${label ? '[] ' : ' '}`;
  const cursor = pos + next.length - (label ? 2 : 0);
  return state.update({
    changes: { from: pos, insert: next },
    selection: EditorSelection.cursor(cursor),
    effects: itemStarted.of(cursor),
    scrollIntoView: true,
    userEvent: 'input',
  });
}

/**
 * A transaction filter: typing in the name of \begin{...} or \end{...} makes
 * the same change in the name of its partner, in the same undo step.
 */
export function renameWithPartner(tr) {
  if (!tr.docChanged || tr.isUserEvent('input.complete') || !(tr.isUserEvent('input') || tr.isUserEvent('delete'))) return tr;
  let change = null;
  let count = 0;
  tr.changes.iterChanges((from, to, _fromB, _toB, inserted) => {
    count += 1;
    change = { from, to, text: inserted.toString() };
  });
  if (count !== 1 || NOT_A_NAME.test(change.text)) return tr;
  const doc = tr.startState.doc;
  const line = doc.lineAt(change.from);
  if (change.to > line.to || (!line.text.includes('\\begin') && !line.text.includes('\\end'))) return tr;
  ENV.lastIndex = 0;
  let inName = false;
  for (let m = ENV.exec(line.text); m && !inName; m = ENV.exec(line.text)) {
    const nameFrom = line.from + m.index + m[0].length - 1 - m[2].length;
    inName = nameFrom <= change.from && change.to <= nameFrom + m[2].length;
  }
  if (!inName) return tr;
  const tokens = environmentTokens(doc.toString());
  const index = tokens.findIndex((token) => token.nameFrom <= change.from && change.to <= token.nameTo);
  const other = index < 0 ? -1 : surePartner(tokens, pairTokens(tokens), index);
  if (other < 0) return tr;
  // The same edit, at the same place in the partner's name (the two are written alike, so it fits).
  const at = tokens[other].nameFrom + (change.from - tokens[index].nameFrom);
  return [tr, { changes: { from: at, to: at + (change.to - change.from), insert: change.text } }];
}

/** The reflexes as an extension. Each can be switched off. */
export function environmentReflexes({ close = true, lists = true, rename = true, indent = true } = {}) {
  const run = (view) => {
    const transaction = (close && closeEnvironmentOnEnter(view.state, { indent, items: lists }))
      || (lists && continueListOnEnter(view.state));
    if (!transaction) return false;
    view.dispatch(transaction);
    return true;
  };
  return [
    lists ? startedItem : [],
    close || lists ? Prec.high(keymap.of([{ key: 'Enter', run }])) : [],
    rename ? EditorState.transactionFilter.of(renameWithPartner) : [],
  ];
}
