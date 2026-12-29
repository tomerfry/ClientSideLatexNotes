/* Math shortcuts: a few characters that turn into a command as they are
 * typed in a formula. `->` becomes `\to `, `//` a fraction with the cursor in
 * its numerator.
 *
 * They only fire in math, never in text, `\text{...}`, a comment or verbatim,
 * and Backspace right afterwards gives back what was typed. The table is a
 * setting (`editor.mathShortcutTable`); shortcut-defaults.js has the one
 * Lemma starts with, and says what was left out of it and why.
 */

import {
  EditorSelection, EditorView, Prec, StateEffect, StateField, isolateHistory, keymap,
} from '../../vendor/codemirror/codemirror.js';
import { mathAt } from './latex-language.js';
import { afterBackslash } from './pairs.js';
import { DEFAULT_SHORTCUTS } from './shortcut-defaults.js';
import { hasFields, insertTemplate } from './snippets.js';

export { DEFAULT_SHORTCUTS };

const MAX_TRIGGER = 8;

/** The usable entries of a table, longest trigger first. */
export function shortcutList(table) {
  return Object.entries(table || {})
    .filter(([trigger, expansion]) => typeof expansion === 'string' && expansion !== ''
      && trigger.length >= 2 && trigger.length <= MAX_TRIGGER && !/[\s\\{}$%]/.test(trigger))
    .sort((a, b) => b[0].length - a[0].length || (a[0] < b[0] ? -1 : 1));
}

/**
 * What typing `typed` at the cursor expands: { from, to, trigger, expansion },
 * or null. `list` comes from shortcutList().
 */
export function shortcutAt(state, typed, list) {
  if (state.readOnly || typed.length !== 1 || state.selection.ranges.length !== 1 || !state.selection.main.empty) return null;
  const pos = state.selection.main.head;
  const { doc } = state;
  let inMath = null;
  for (const [trigger, expansion] of list) {
    if (!trigger.endsWith(typed)) continue;
    const from = pos - (trigger.length - 1);
    if (from < 0 || doc.sliceString(from, pos) !== trigger.slice(0, -1) || afterBackslash(doc, from)) continue;
    // A trigger that begins with a letter is a word of its own, not the end of a word or of a command's name.
    if (/[a-zA-Z]/.test(trigger[0]) && /[a-zA-Z@]/.test(doc.sliceString(Math.max(0, from - 1), from))) continue;
    if (inMath === null) inMath = mathAt(doc, pos);
    if (!inMath) return null;
    return { from, to: pos, trigger, expansion };
  }
  return null;
}

const expanded = StateEffect.define();

/* The expansion that Backspace would take back: { from, to, cursor, trigger }. */
const lastExpansion = StateField.define({
  create: () => null,
  update(value, tr) {
    for (const effect of tr.effects) if (effect.is(expanded)) return effect.value;
    return tr.docChanged || tr.selection ? null : value;
  },
});

function expand(view, found) {
  const { from, to, trigger, expansion } = found;
  let end = from + expansion.length;
  if (hasFields(expansion)) {
    insertTemplate({
      state: view.state,
      dispatch: (tr) => {
        end = tr.changes.mapPos(to, 1);
        view.dispatch(tr);
      },
    }, expansion, from, to);
  } else {
    view.dispatch({
      changes: { from, to, insert: expansion },
      selection: EditorSelection.cursor(end),
      scrollIntoView: true,
      userEvent: 'input.type',
      annotations: isolateHistory.of('full'),
    });
  }
  view.dispatch({ effects: expanded.of({ from, to: end, cursor: view.state.selection.main.head, trigger }) });
}

function takeBack(view) {
  const last = view.state.field(lastExpansion, false);
  const { main } = view.state.selection;
  if (!last || !main.empty || main.head !== last.cursor) return false;
  view.dispatch({
    changes: { from: last.from, to: last.to, insert: last.trigger },
    selection: EditorSelection.cursor(last.from + last.trigger.length),
    scrollIntoView: true,
    userEvent: 'delete.backward',
  });
  return true;
}

/** The shortcuts of `table` as an extension. */
export function mathShortcuts(table = DEFAULT_SHORTCUTS) {
  const list = shortcutList(table);
  if (list.length === 0) return [];
  return [
    lastExpansion,
    Prec.highest([
      EditorView.inputHandler.of((view, from, to, text) => {
        if (view.composing || from !== to) return false;
        const found = shortcutAt(view.state, text, list);
        if (!found) return false;
        expand(view, found);
        return true;
      }),
      keymap.of([{ key: 'Backspace', run: takeBack }]),
    ]),
  ];
}
