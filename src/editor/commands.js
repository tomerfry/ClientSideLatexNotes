/* What the editor does for each of its commands.
 *
 * The commands are named in src/app/command-list.js (those with `scope:
 * 'editor'`), where their keys are too. Here each gets the function of the
 * editor that does it. Which command a key stands for is not CodeMirror's to
 * say: the editor asks the table of keys (`commandFor` in editor.js), so that
 * a key means in the source what its row in the settings says, on every
 * keyboard. The keys CodeMirror ships are therefore taken out of its own
 * lists (unbound): those of the functions below, and whatever else it has on
 * a key that a command comes with. A key that was taken from its command does
 * nothing, then, and not something that no row shows.
 *
 * What is not a command stays as CodeMirror has it: the arrows, Home and End,
 * Enter, Backspace, select all. Those are the keys of every text field. Tab
 * is one of them here: it indents (fieldKeys).
 */

import {
  addCursorAbove, addCursorBelow, copyLineDown, copyLineUp, cursorMatchingBracket, defaultKeymap, deleteLine, findNext,
  findPrevious, foldAll, foldCode, foldKeymap, gotoLine, historyKeymap, indentLess, indentMore, indentSelection, indentWithTab,
  lintKeymap, moveLineDown, moveLineUp, nextDiagnostic, openLintPanel, openSearchPanel, redo, redoSelection, searchKeymap,
  selectLine, selectNextOccurrence, selectParentSyntax, selectSelectionMatches, startCompletion, toggleComment,
  toggleTabFocusMode, undo, undoSelection, unfoldAll, unfoldCode,
} from '../../vendor/codemirror/codemirror.js';
import { COMMANDS } from '../app/command-list.js';
import { isMac, normalizeKey } from '../app/commands.js';

/* A key of finding is a key in the search panel as well as in the text. */
const SEARCH = { panel: true };

/** id -> { run, panel }: `run(view)` is a CodeMirror command. */
export const EDITOR_COMMANDS = Object.freeze({
  'editor.undo': { run: undo },
  'editor.redo': { run: redo },
  'editor.undoSelection': { run: undoSelection },
  'editor.redoSelection': { run: redoSelection },
  'editor.comment': { run: toggleComment },
  'editor.moveLineUp': { run: moveLineUp },
  'editor.moveLineDown': { run: moveLineDown },
  'editor.copyLineUp': { run: copyLineUp },
  'editor.copyLineDown': { run: copyLineDown },
  'editor.deleteLine': { run: deleteLine },
  'editor.indentMore': { run: indentMore },
  'editor.indentLess': { run: indentLess },
  'editor.indentSelection': { run: indentSelection },
  'editor.selectLine': { run: selectLine },
  'editor.selectParent': { run: selectParentSyntax },
  'editor.selectNext': { run: selectNextOccurrence },
  'editor.selectMatches': { run: selectSelectionMatches },
  'editor.cursorAbove': { run: addCursorAbove },
  'editor.cursorBelow': { run: addCursorBelow },
  'editor.matchingBracket': { run: cursorMatchingBracket },
  'editor.complete': { run: startCompletion },
  'editor.tabFocus': { run: toggleTabFocusMode },
  'editor.find': { run: openSearchPanel, ...SEARCH },
  'editor.findNext': { run: findNext, ...SEARCH },
  'editor.findPrevious': { run: findPrevious, ...SEARCH },
  'editor.gotoLine': { run: gotoLine },
  'editor.problems': { run: openLintPanel },
  'editor.nextProblem': { run: nextDiagnostic },
  'editor.fold': { run: foldCode },
  'editor.unfold': { run: unfoldCode },
  'editor.foldAll': { run: foldAll },
  'editor.unfoldAll': { run: unfoldAll },
});

const OURS = new Set(Object.values(EDITOR_COMMANDS).map((command) => command.run));

/* A key as CodeMirror writes it, as normalizeKey reads one: its "Alt-A" is Alt with Shift and A. */
const written = (key) => key.replace(/(^|-)([A-Z])$/, '$1Shift-$2');

/**
 * A list of CodeMirror's key bindings without what the table of keys is to say:
 * the bindings that do one of the commands above, and those on a key that a
 * command comes with on this kind of machine, whichever command and whoever has
 * the key now (Ctrl+Enter compiles; once it is taken from that, it does not put
 * a blank line in the note, which is what CodeMirror has on it). A binding
 * that is two, one of them with Shift held, loses the half that is so.
 */
export function unbound(bindings, mac = isMac()) {
  const taken = new Set(COMMANDS.flatMap((command) => (mac && command.mac ? command.mac : command.keys)).map((key) => normalizeKey(key, mac)));
  const rest = [];
  for (const binding of bindings) {
    const { run, shift, ...other } = binding;
    // The keys it is on here: one of its own for this kind of machine, else the one it has everywhere.
    const keys = (mac ? [binding.mac] : [binding.win, binding.linux]).filter(Boolean);
    if (keys.length === 0 && binding.key) keys.push(binding.key);
    const free = (held) => !keys.some((key) => taken.has(normalizeKey(held + written(key), mac)));
    const kept = { ...other };
    if (run && !OURS.has(run) && free('')) kept.run = run;
    if (shift && !OURS.has(shift) && free('Shift-')) kept.shift = shift;
    if (kept.run || kept.shift || kept.any) rest.push(kept);
  }
  return rest;
}

/**
 * The keys of the text that are no command's: what CodeMirror ships, without
 * what the table of keys is to say (unbound), and Tab. Tab indents the lines
 * and Shift+Tab indents them less, until the command that lets Tab leave the
 * source says otherwise. They do what two of the commands do and are still
 * not keys of those commands: Tab alone cannot be a command's key, since
 * every list and every dialog needs it, so no row could give it back once it
 * was taken out with the rest.
 */
export const fieldKeys = (mac = isMac()) => [
  ...unbound([...defaultKeymap, ...searchKeymap, ...historyKeymap, ...foldKeymap, ...lintKeymap], mac),
  indentWithTab,
];
