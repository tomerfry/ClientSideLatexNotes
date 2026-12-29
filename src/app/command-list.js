/* Every command there is: what it is called, where it belongs, and the keys
 * it comes with.
 *
 * In a file of its own, with nothing but data in it, because three places
 * read it: the application gives each command what it does (src/app.js, and
 * src/editor/commands.js for the editor's), the palette lists them, and the
 * settings show their keys and check a table of keys against them.
 *
 *   { id, title, group, keys, mac, scope, repeat, words }
 *
 *   keys    the keys it comes with (commands.js says how a key is written)
 *   mac     the keys it comes with on a Mac, where those are others
 *   scope   'editor' for a command of the source: its keys are keys of the
 *           editor, and mean nothing while the focus is elsewhere
 *   repeat  true for a command of the application that a key held down runs
 *           again and again (the editor's all do: a held Ctrl+Z goes on undoing)
 *   words   other words a person may look for it by, where its title has
 *           none of them: what the same thing is called elsewhere in Lemma
 *
 * Titles are sentences a person would say: they are what the palette is
 * searched by. A title that ends in … opens something that asks further.
 *
 * On a Mac no command comes with Option and a letter alone: that types a
 * character. The two that come with Option at all are the editor's own
 * choices, kept as they are: Option with ` for suggestions (Ctrl with Space,
 * which asks for them elsewhere, changes the keyboard's language there), and
 * Option with Shift and M for what Tab does.
 */

import { keyProblem, splitKeys } from './commands.js';

const EDITOR = 'editor';

export const COMMANDS = Object.freeze([
  /* ── Go to ──────────────────────────────────────────────── */
  { id: 'palette.commands', title: 'Show every command\u2026', group: 'Go to', keys: ['Mod-Shift-p', 'F1'] },
  { id: 'palette.notes', title: 'Go to a note\u2026', group: 'Go to', keys: ['Mod-o'] },
  { id: 'palette.outline', title: 'Go to a heading of this note\u2026', group: 'Go to', keys: ['Mod-Alt-o'] },
  { id: 'palette.themes', title: 'Choose a theme\u2026', group: 'Go to', keys: ['Mod-Alt-t'], words: 'themes colours colors dark light appearance' },
  { id: 'palette.settings', title: 'Find a setting\u2026', group: 'Go to', keys: [], words: 'preferences options configure' },
  { id: 'notes.search', title: 'Search notes', group: 'Go to', keys: ['Mod-Shift-f'], words: 'find' },
  { id: 'outline.show', title: 'Show the outline', group: 'Go to', keys: ['Mod-Shift-o'], words: 'contents headings sections' },
  { id: 'focus.source', title: 'Go to the source', group: 'Go to', keys: ['Mod-Alt-e'], words: 'editor focus latex' },
  { id: 'note.next', title: 'Open the next note in the list', group: 'Go to', keys: ['Alt-PageDown'], repeat: true },
  { id: 'note.previous', title: 'Open the previous note in the list', group: 'Go to', keys: ['Alt-PageUp'], repeat: true },

  /* ── This note ──────────────────────────────────────────── */
  { id: 'note.new', title: 'New note', group: 'This note', keys: ['Mod-Alt-n'], words: 'create add' },
  { id: 'note.duplicate', title: 'Duplicate this note', group: 'This note', keys: [], words: 'copy clone' },
  { id: 'note.download', title: 'Download this note (.tex)', group: 'This note', keys: [], words: 'export save file latex' },
  { id: 'note.print', title: 'Print, or save as PDF', group: 'This note', keys: ['Mod-p'], words: 'export' },
  { id: 'note.trash', title: 'Move this note to the trash', group: 'This note', keys: [], words: 'delete remove' },
  { id: 'compile.now', title: 'Compile now', group: 'This note', keys: ['Mod-Enter', 'Mod-s'], words: 'render typeset build refresh update save' },

  /* ── All notes ──────────────────────────────────────────── */
  { id: 'notes.import', title: 'Import files\u2026', group: 'All notes', keys: [], words: 'open upload load restore' },
  { id: 'notes.export', title: 'Download all notes (.zip)', group: 'All notes', keys: [], words: 'export backup save archive' },
  { id: 'notes.welcome', title: 'Open the welcome note', group: 'All notes', keys: [] },
  { id: 'notes.hebrew', title: 'Open the example in Hebrew', group: 'All notes', keys: [] },
  { id: 'notes.emptyTrash', title: 'Empty the trash\u2026', group: 'All notes', keys: [], words: 'delete forever' },

  /* ── Lessons ────────────────────────────────────────────── */
  { id: 'lessons.open', title: 'Show the lessons, or go back to the notes', group: 'Lessons', keys: ['Mod-Alt-l'], words: 'learn tutorial course exercises practice leave close' },
  { id: 'lessons.continue', title: 'Go on with the lessons where you were', group: 'Lessons', keys: [], words: 'learn tutorial course resume continue begin start next' },
  { id: 'palette.lessons', title: 'Go to a lesson\u2026', group: 'Lessons', keys: [], words: 'learn tutorial course chapter' },
  { id: 'lessons.map', title: 'Show all the lessons', group: 'Lessons', keys: [], words: 'map overview chapters course list' },
  { id: 'lesson.hint', title: 'Give a hint for this lesson', group: 'Lessons', keys: [], words: 'help clue stuck' },
  { id: 'lesson.answer', title: 'Show or hide the answer of this lesson', group: 'Lessons', keys: [], words: 'solution reveal' },
  { id: 'lesson.reset', title: 'Start this lesson over\u2026', group: 'Lessons', keys: [], words: 'reset again clear' },
  { id: 'lesson.next', title: 'Open the next lesson', group: 'Lessons', keys: [], words: 'forward following' },
  { id: 'lesson.previous', title: 'Open the lesson before this one', group: 'Lessons', keys: [], words: 'back previous' },

  /* ── The window ─────────────────────────────────────────── */
  { id: 'sidebar.toggle', title: 'Show or hide the sidebar', group: 'The window', keys: ['Mod-\\'], words: 'panel notes list toggle' },
  { id: 'view.editor', title: 'Show the source only', group: 'The window', keys: ['Mod-Alt-1'], words: 'editor only layout' },
  { id: 'view.split', title: 'Show the source and the note', group: 'The window', keys: ['Mod-Alt-2'], words: 'split editor and preview side by side layout' },
  { id: 'view.preview', title: 'Show the note only', group: 'The window', keys: ['Mod-Alt-3'], words: 'preview only layout' },
  { id: 'settings.open', title: 'Settings', group: 'The window', keys: ['Mod-,'], words: 'preferences options configure' },
  { id: 'settings.keys', title: 'Change the keys\u2026', group: 'The window', keys: [], words: 'keyboard shortcuts bindings keymap' },
  { id: 'engine.restart', title: 'Start the Python engine again', group: 'The window', keys: [], words: 'restart reload pyodide' },

  /* ── Editing: the editor's own ──────────────────────────── */
  { id: 'editor.undo', title: 'Undo', group: 'Editing', scope: EDITOR, keys: ['Mod-z'] },
  { id: 'editor.redo', title: 'Redo', group: 'Editing', scope: EDITOR, keys: ['Mod-y', 'Mod-Shift-z'], mac: ['Mod-Shift-z'] },
  { id: 'editor.undoSelection', title: 'Put the cursor back where it was', group: 'Editing', scope: EDITOR, keys: ['Mod-u'] },
  { id: 'editor.redoSelection', title: 'Put the cursor forward again', group: 'Editing', scope: EDITOR, keys: ['Alt-u'], mac: ['Mod-Shift-u'] },
  { id: 'editor.comment', title: 'Comment the lines out, or in again', group: 'Editing', scope: EDITOR, keys: ['Mod-/'], words: 'toggle percent' },
  { id: 'editor.moveLineUp', title: 'Move the line up', group: 'Editing', scope: EDITOR, keys: ['Alt-ArrowUp'] },
  { id: 'editor.moveLineDown', title: 'Move the line down', group: 'Editing', scope: EDITOR, keys: ['Alt-ArrowDown'] },
  { id: 'editor.copyLineUp', title: 'Copy the line up', group: 'Editing', scope: EDITOR, keys: ['Shift-Alt-ArrowUp'] },
  { id: 'editor.copyLineDown', title: 'Copy the line down', group: 'Editing', scope: EDITOR, keys: ['Shift-Alt-ArrowDown'] },
  { id: 'editor.deleteLine', title: 'Delete the line', group: 'Editing', scope: EDITOR, keys: ['Mod-Shift-k'] },
  { id: 'editor.indentMore', title: 'Indent the lines more', group: 'Editing', scope: EDITOR, keys: ['Mod-]'] },
  { id: 'editor.indentLess', title: 'Indent the lines less', group: 'Editing', scope: EDITOR, keys: ['Mod-['] },
  { id: 'editor.indentSelection', title: 'Reindent the selection', group: 'Editing', scope: EDITOR, keys: ['Mod-Alt-\\'] },
  { id: 'editor.selectLine', title: 'Select the line', group: 'Editing', scope: EDITOR, keys: ['Alt-l'], mac: ['Ctrl-l'] },
  { id: 'editor.selectParent', title: 'Widen the selection', group: 'Editing', scope: EDITOR, keys: ['Mod-i'] },
  { id: 'editor.selectNext', title: 'Select the next occurrence', group: 'Editing', scope: EDITOR, keys: ['Mod-d'] },
  { id: 'editor.selectMatches', title: 'Select every occurrence', group: 'Editing', scope: EDITOR, keys: ['Mod-Shift-l'] },
  { id: 'editor.cursorAbove', title: 'Add a cursor on the line above', group: 'Editing', scope: EDITOR, keys: ['Mod-Alt-ArrowUp'] },
  { id: 'editor.cursorBelow', title: 'Add a cursor on the line below', group: 'Editing', scope: EDITOR, keys: ['Mod-Alt-ArrowDown'] },
  { id: 'editor.matchingBracket', title: 'Go to the matching bracket', group: 'Editing', scope: EDITOR, keys: ['Mod-Shift-\\'] },
  { id: 'editor.complete', title: 'Suggest completions here', group: 'Editing', scope: EDITOR, keys: ['Ctrl-Space'], mac: ['Ctrl-Space', 'Alt-`'], words: 'autocomplete' },
  { id: 'editor.tabFocus', title: 'Let Tab leave the source, or indent again', group: 'Editing', scope: EDITOR, keys: ['Ctrl-m'], mac: ['Shift-Alt-m'] },

  /* ── Finding ────────────────────────────────────────────── */
  { id: 'editor.find', title: 'Find and replace in this note', group: 'Finding', scope: EDITOR, keys: ['Mod-f'], words: 'search' },
  { id: 'editor.findNext', title: 'Find the next match', group: 'Finding', scope: EDITOR, keys: ['F3', 'Mod-g'] },
  { id: 'editor.findPrevious', title: 'Find the previous match', group: 'Finding', scope: EDITOR, keys: ['Shift-F3', 'Mod-Shift-g'] },
  { id: 'editor.gotoLine', title: 'Go to a line\u2026', group: 'Finding', scope: EDITOR, keys: ['Mod-Alt-g'] },
  { id: 'editor.problems', title: 'List the problems of this note', group: 'Finding', scope: EDITOR, keys: ['Mod-Shift-m'], words: 'errors warnings diagnostics' },
  { id: 'editor.nextProblem', title: 'Go to the next problem', group: 'Finding', scope: EDITOR, keys: ['F8'], words: 'error warning diagnostic' },

  /* ── Folding ────────────────────────────────────────────── */
  { id: 'editor.fold', title: 'Fold what the cursor is in', group: 'Folding', scope: EDITOR, keys: ['Ctrl-Shift-['], mac: ['Meta-Alt-['], words: 'collapse' },
  { id: 'editor.unfold', title: 'Unfold what the cursor is in', group: 'Folding', scope: EDITOR, keys: ['Ctrl-Shift-]'], mac: ['Meta-Alt-]'], words: 'expand' },
  { id: 'editor.foldAll', title: 'Fold everything', group: 'Folding', scope: EDITOR, keys: ['Ctrl-Alt-['], words: 'collapse all' },
  { id: 'editor.unfoldAll', title: 'Unfold everything', group: 'Folding', scope: EDITOR, keys: ['Ctrl-Alt-]'], words: 'expand all' },
].map((command) => Object.freeze(command)));

const BY_ID = new Map(COMMANDS.map((command) => [command.id, command]));

/** The command of this id (undefined if there is none). */
export const commandById = (id) => BY_ID.get(id);

/**
 * Whether these words (in small letters) find a command: every one of them is
 * in its name or in the name of its group.
 */
export function commandFound(command, words) {
  const text = `${command.title} ${command.group}`.toLowerCase();
  return words.length > 0 && words.every((word) => text.includes(word));
}

/** The groups, in the order they first appear. */
export const COMMAND_GROUPS = Object.freeze([...new Set(COMMANDS.map((command) => command.group))]);

/* How long a row of the table of keys may be. A dozen keys are written in less; and a table
   holds no row longer than the settings keep (TABLE_LIMITS), or the whole table would be lost
   for one row that is. */
const MAX_ROW = 400;

/**
 * Why a row of the table of keys cannot be ('' if it can): `id` names no
 * command, the row is longer than one can be, or one of the keys in `value`
 * is no key a command can have.
 */
export function bindingProblem(id, value) {
  const command = BY_ID.get(id);
  if (!command) return `\u201c${id}\u201d is not a command.`;
  if (value.length > MAX_ROW) return `\u201c${command.title}\u201d has more keys than a command can have: its row is ${value.length} characters long, and ${MAX_ROW} are the most.`;
  for (const key of splitKeys(value)) {
    const wrong = keyProblem(key);
    if (wrong) return `\u201c${key}\u201d cannot be a key of \u201c${command.title}\u201d: ${wrong}`;
  }
  return '';
}

/**
 * What is left of a table of keys that has something wrong with it: the rows
 * that can be. For a table that another version of Lemma stored, with a
 * command this one does not have.
 */
export function usableBindings(table) {
  if (table === null || typeof table !== 'object' || Array.isArray(table)) return undefined;
  return Object.fromEntries(Object.entries(table).filter(([id, value]) => typeof value === 'string' && bindingProblem(id, value) === ''));
}

/** What is wrong with a table of keys ('' if nothing is). */
export function bindingsProblem(table) {
  for (const [id, value] of Object.entries(table)) {
    const wrong = bindingProblem(id, value);
    if (wrong) return wrong;
  }
  return '';
}
