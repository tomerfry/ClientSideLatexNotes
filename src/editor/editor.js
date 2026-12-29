/* The source editor: CodeMirror 6 set up for LaTeX and driven by settings.
 *
 * Every `editor.*` setting maps to one reconfigurable piece (a Compartment),
 * so changing a setting never rebuilds the editor or loses its history.
 * OPTIONS are the pieces that follow one setting, COMBINED those that follow
 * several.
 *
 * Results that come back from the engine describe an older version of the
 * text. snapshot() / mapPos() / mapBack() translate positions between that
 * version and what is in the editor now, so problem markers and the preview
 * stay in the right place while you keep typing.
 */

import {
  Compartment, EditorSelection, EditorState, EditorView, Prec, Transaction, bracketMatching, closeBrackets, closeBracketsKeymap,
  crosshairCursor, drawSelection, dropCursor, foldGutter, highlightActiveLine,
  highlightActiveLineGutter, highlightSelectionMatches, highlightSpecialChars, history,
  indentOnInput, indentUnit, keymap, lineNumbers, lintGutter, placeholder,
  rectangularSelection, scrollPastEnd, setDiagnostics,
} from '../../vendor/codemirror/codemirror.js';
import { h } from '../core/dom.js';
import { EDITOR_COMMANDS, fieldKeys } from './commands.js';
import { lineDirection } from './direction.js';
import { environmentReflexes } from './environments.js';
import { latexFolding, latexIndent, latexLanguage } from './latex-language.js';
import { latexPairs } from './pairs.js';
import { literalSearch } from './search.js';
import { mathShortcuts } from './shortcuts.js';
import { templates } from './snippets.js';
import { editorTheme } from './theme.js';

/* setting -> extension. Order here is the order of the gutters. */
const OPTIONS = {
  'editor.lintGutter': (on) => (on ? lintGutter() : []),
  'editor.lineNumbers': (on) => (on ? lineNumbers() : []),
  'editor.foldGutter': (on) => (on ? foldGutter({ openText: '\u25be', closedText: '\u25b8' }) : []),
  'editor.wordWrap': (on) => (on ? EditorView.lineWrapping : []),
  'editor.tabSize': (size) => [EditorState.tabSize.of(size), indentUnit.of(' '.repeat(size))],
  'editor.indentEnvironments': (on) => (on ? latexIndent : []),
  'editor.highlightActiveLine': (on) => (on ? [highlightActiveLine(), highlightActiveLineGutter()] : []),
  'editor.bracketMatching': (on) => (on ? bracketMatching() : []),
  'editor.selectionMatches': (on) => (on ? highlightSelectionMatches() : []),
  'editor.scrollPastEnd': (on) => (on ? scrollPastEnd() : []),
  'editor.spellcheck': (on) => EditorView.contentAttributes.of({ spellcheck: on ? 'true' : 'false' }),
  'editor.direction': (mode) => lineDirection(mode),
};

/* Pieces that follow several settings: { keys, build(get) }. */
const COMBINED = [
  {
    keys: ['editor.closeBrackets', 'editor.pairLeftRight'],
    build: (get) => (get('editor.closeBrackets')
      ? [latexPairs({ leftRight: get('editor.pairLeftRight') }), closeBrackets(), keymap.of(closeBracketsKeymap)]
      : []),
  },
  {
    keys: ['editor.autoCloseEnvironments', 'editor.continueLists', 'editor.renameEnvironments', 'editor.indentEnvironments'],
    build: (get) => environmentReflexes({
      close: get('editor.autoCloseEnvironments'),
      lists: get('editor.continueLists'),
      rename: get('editor.renameEnvironments'),
      indent: get('editor.indentEnvironments'),
    }),
  },
  {
    keys: ['editor.mathShortcuts', 'editor.mathShortcutTable'],
    build: (get) => (get('editor.mathShortcuts') ? mathShortcuts(get('editor.mathShortcutTable')) : []),
  },
];

const CSS_VARIABLES = {
  'editor.fontSize': ['--editor-font-size', (value) => `${value}px`],
  'editor.lineHeight': ['--editor-line-height', (value) => String(value)],
  'editor.fontFamily': ['--editor-font', (value) => value.trim()],
};

async function loadKeymap(name) {
  if (name === 'vim') return (await import('../../vendor/codemirror/vim.js')).vim({ status: true });
  if (name === 'emacs') return (await import('../../vendor/codemirror/emacs.js')).emacs();
  return [];
}

function diagnosticNode(diagnostic) {
  return h(
    'div',
    h('span', diagnostic.message),
    diagnostic.code ? h('span', { class: 'diag-code' }, diagnostic.code) : null,
    diagnostic.hint ? h('div', { class: 'diag-hint' }, diagnostic.hint) : null,
  );
}

/**
 * `completion`: what createCompletion() returns (completion.js), or null for
 * an editor without suggestions. `onKey(event)` is asked about every key
 * pressed in the text, after Vim or Emacs have had it and before the editor's
 * own keys: true means that it was dealt with. `commandFor(event)` is then
 * asked which of the editor's commands the key stands for: its id (commands.js)
 * or null. That is the table of keys speaking, so the editor's commands and
 * the application's are found by one reading of the keyboard.
 */
export function createEditor({
  parent, text = '', settings, keys: extraKeys = [], completion = null, dark: startsDark = true,
  onChange = () => {}, onCursor = () => {}, onKey = () => false, commandFor = () => null,
}) {
  const compartments = Object.fromEntries(Object.keys(OPTIONS).map((key) => [key, new Compartment()]));
  const combined = COMBINED.map((piece) => ({ ...piece, compartment: new Compartment() }));
  const get = (key) => settings.get(key);
  const keys = new Compartment();
  const dark = new Compartment();
  let keymapExtension = [];
  let isDark = Boolean(startsDark);
  let view = null;

  /*
   * Run the command of the editor's that a pressed key stands for. True if it was such a key,
   * whether or not the command found something to do: the key is the command's alone, and does
   * not go on to what the editor or the browser had on it. In the search panel only the keys of
   * finding are keys.
   */
  const commandKey = (event, inPanel = false) => {
    const id = commandFor(event);
    const command = id !== null && Object.hasOwn(EDITOR_COMMANDS, id) ? EDITOR_COMMANDS[id] : null;
    if (!command || (inPanel && !command.panel)) return false;
    command.run(view);
    return true;
  };

  /* Changes made since each snapshot that is still in use. */
  const tracked = new Map();
  let nextSnapshot = 1;

  const listener = EditorView.updateListener.of((update) => {
    if (update.docChanged) {
      for (const [id, changes] of tracked) tracked.set(id, changes ? changes.compose(update.changes) : update.changes);
      onChange(update);
    }
    if (update.docChanged || update.selectionSet) onCursor(update.state.selection.main.head, update);
  });

  const extensions = () => [
    keys.of(keymapExtension),
    // Next after the keys of Vim or Emacs, and before any that CodeMirror has: the application's
    // commands, then the editor's.
    EditorView.domEventHandlers({ keydown: (event) => onKey(event) || commandKey(event) }),
    Prec.high(keymap.of(extraKeys)),
    ...Object.entries(OPTIONS).map(([key, build]) => compartments[key].of(build(settings.get(key)))),
    ...combined.map((piece) => piece.compartment.of(piece.build(get))),
    completion ? completion.extension() : [],
    templates(),
    highlightSpecialChars(),
    history(),
    drawSelection(),
    dropCursor(),
    EditorState.allowMultipleSelections.of(true),
    rectangularSelection(),
    crosshairCursor(),
    indentOnInput(),
    latexLanguage,
    latexFolding,
    literalSearch(),
    placeholder('Write LaTeX here \u2014 the preview follows as you type.'),
    EditorView.contentAttributes.of({ 'aria-label': 'LaTeX source', autocapitalize: 'off', autocorrect: 'off' }),
    // The keys every text field has, and Tab. Those of the commands are not CodeMirror's to read (commandKey).
    keymap.of(fieldKeys()),
    dark.of(EditorView.darkTheme.of(isDark)),
    editorTheme,
    listener,
  ];

  view = new EditorView({ parent, state: EditorState.create({ doc: text, extensions: extensions() }) });
  // In the search panel the keys of finding are keys as well: before the panel hears of one.
  view.dom.addEventListener('keydown', (event) => {
    if (event.defaultPrevented || view.contentDOM.contains(event.target) || !event.target.closest?.('.cm-search')) return;
    if (!commandKey(event, true)) return;
    event.preventDefault();
    event.stopPropagation();
  }, true);
  // The panel takes what its fields say when a key is released or a field is left. What got into
  // a field some other way (pasted with the mouse, dropped, dictated) is taken as it arrives, so
  // that a key of finding finds what the field shows.
  view.dom.addEventListener('input', (event) => {
    if (event.target.closest?.('.cm-search')) event.target.dispatchEvent(new Event('change'));
  });

  const applyVariable = (key) => {
    const [name, format] = CSS_VARIABLES[key];
    const value = format(settings.get(key));
    if (value) view.dom.style.setProperty(name, value);
    else view.dom.style.removeProperty(name);
    view.requestMeasure();
  };
  Object.keys(CSS_VARIABLES).forEach(applyVariable);

  let keymapRequest = 0;
  const applyKeymap = async (name) => {
    const request = ++keymapRequest;
    let extension = [];
    try {
      extension = await loadKeymap(name);
    } catch (error) {
      console.error(`could not load the ${name} key bindings`, error);
    }
    if (request !== keymapRequest) return;
    keymapExtension = extension;
    view.dispatch({ effects: keys.reconfigure(extension) });
  };
  if (settings.get('editor.keymap') !== 'default') applyKeymap(settings.get('editor.keymap'));

  const stopWatching = settings.watch('editor.', (value, key) => {
    const effects = combined.filter((piece) => piece.keys.includes(key))
      .map((piece) => piece.compartment.reconfigure(piece.build(get)));
    if (key in OPTIONS) effects.push(compartments[key].reconfigure(OPTIONS[key](value)));
    if (effects.length) view.dispatch({ effects });
    if (key in CSS_VARIABLES) applyVariable(key);
    else if (key === 'editor.keymap') applyKeymap(value);
  });
  const stopCompletion = completion ? completion.attach(view) : () => {};

  const clamp = (pos) => Math.max(0, Math.min(view.state.doc.length, pos));

  return {
    view,

    get text() {
      return view.state.doc.toString();
    },

    get cursor() {
      return view.state.selection.main.head;
    },

    /** Replace the whole document (another note): history and snapshots start over. */
    setText(next) {
      tracked.clear();
      view.setState(EditorState.create({ doc: next, extensions: extensions() }));
    },

    /**
     * Make the text `next` by changing only the part that differs: for a
     * change that was made elsewhere (in another tab). The cursor stays where
     * it is, the change is no step of this editor's undo history, and the
     * transaction is marked `Transaction.remote`.
     */
    syncText(next) {
      const now = view.state.doc.toString();
      if (now === next) return;
      const shortest = Math.min(now.length, next.length);
      let start = 0;
      while (start < shortest && now.charCodeAt(start) === next.charCodeAt(start)) start += 1;
      let end = now.length;
      let nextEnd = next.length;
      while (end > start && nextEnd > start && now.charCodeAt(end - 1) === next.charCodeAt(nextEnd - 1)) {
        end -= 1;
        nextEnd -= 1;
      }
      view.dispatch({
        changes: { from: start, to: end, insert: next.slice(start, nextEnd) },
        annotations: [Transaction.remote.of(true), Transaction.addToHistory.of(false)],
      });
    },

    /**
     * Make the text `next` as one step, which Undo takes back: for a change a person asked for
     * with a button (the answer of a lesson put in, a lesson begun again). The cursor goes to
     * the end of what was put in.
     */
    replaceText(next) {
      if (view.state.doc.toString() === next) return;
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: next },
        selection: { anchor: next.length },
        scrollIntoView: true,
        userEvent: 'input.replace',
      });
    },

    /** Where the cursor is and how far the text is scrolled, to come back to. */
    get place() {
      return { selection: view.state.selection.toJSON(), scroll: view.scrollDOM.scrollTop };
    },

    set place(place) {
      if (!place) return;
      try {
        const selection = EditorSelection.fromJSON(place.selection);
        const end = view.state.doc.length;
        if (selection.ranges.every((range) => range.from <= end && range.to <= end)) view.dispatch({ selection });
      } catch {
        // A place in a text that has changed since: the top will do.
      }
      // The text is laid out after this returns: scroll once it is.
      view.requestMeasure({ read: () => null, write: () => { view.scrollDOM.scrollTop = place.scroll ?? 0; } });
    },

    focus() {
      view.focus();
    },

    /** Whether the cursor is in the source (or in a panel of the editor's, such as its search). */
    get hasFocus() {
      return view.dom.contains(view.root.activeElement);
    },

    /** Run one of the editor's commands (commands.js), as its key would. Returns false if there is none of that id. */
    run(id) {
      const command = EDITOR_COMMANDS[id];
      if (!command) return false;
      if (!this.hasFocus) view.focus();
      command.run(view);
      return true;
    },

    /** The current text, and an id under which later edits are remembered. */
    snapshot() {
      const id = nextSnapshot++;
      tracked.set(id, null);
      return { id, text: view.state.doc.toString() };
    },

    release(id) {
      tracked.delete(id);
    },

    /** A position in the snapshot's text -> the same place in the current text. */
    mapPos(id, pos, assoc = 1) {
      const changes = tracked.get(id);
      return clamp(changes ? changes.mapPos(Math.max(0, Math.min(changes.length, pos)), assoc) : pos);
    },

    /** A position in the current text -> where it was in the snapshot's text. */
    mapBack(id, pos) {
      const changes = tracked.get(id);
      return changes ? changes.invertedDesc.mapPos(clamp(pos), -1) : pos;
    },

    /** Show problems found in the snapshot `id` (or in the current text if null). */
    setDiagnostics(id, diagnostics) {
      const list = [];
      for (const diagnostic of diagnostics) {
        const from = id === null ? clamp(diagnostic.from) : this.mapPos(id, diagnostic.from, 1);
        const to = Math.max(from, id === null ? clamp(diagnostic.to) : this.mapPos(id, diagnostic.to, -1));
        list.push({
          from,
          to,
          severity: diagnostic.severity,
          message: diagnostic.message,
          renderMessage: () => diagnosticNode(diagnostic),
        });
      }
      list.sort((a, b) => a.from - b.from || a.to - b.to);
      view.dispatch(setDiagnostics(view.state, list));
    },

    /** Put the cursor at `pos` and bring it into view. */
    reveal(pos, { focus = true, select = 0 } = {}) {
      const anchor = clamp(pos);
      view.dispatch({
        selection: EditorSelection.range(anchor, clamp(anchor + select)),
        effects: EditorView.scrollIntoView(anchor, { y: 'center' }),
        userEvent: 'select',
      });
      if (focus) view.focus();
    },

    /** Whether the theme is a dark one: the editor's own parts (its panels, its scrollbars) follow. */
    setDark(value) {
      if (Boolean(value) === isDark) return;
      isDark = Boolean(value);
      view.dispatch({ effects: dark.reconfigure(EditorView.darkTheme.of(isDark)) });
    },

    destroy() {
      stopWatching();
      stopCompletion();
      view.destroy();
    },
  };
}
