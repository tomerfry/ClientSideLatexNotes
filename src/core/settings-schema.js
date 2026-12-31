/* Every setting Lemma has: the single source for defaults, validation and the
 * settings dialog, which is generated from this list.
 *
 * { key, type, default, label, description, category, section, ... }
 *   type 'boolean' | 'number' (min, max, step, unit, integer) | 'select' (options)
 *        | 'string' | 'text' (multi-line; `language` for the editor)
 *        | 'color' (#1a2b3c, or empty for "the theme's own")
 *        | 'object' (a table of "name": "value" pairs; `columns` names the two)
 *
 *   check(value)  what is wrong with a value of the right type ('' if nothing)
 *   asks(value, previous)
 *                 why a file or pasted text may not make this change without the person
 *                 being asked ('' if it may): the setting decides what the page loads
 *   control       a control of its own in the dialog, where the type's would not do
 *   found         (words) => whether a search for these words finds the setting by something
 *                 that is not in its own text: the keys are found by the name of a command
 *   describe      (value) => the value as a person reads it, where the type's way would not say it
 *   mend          (value) => what is left of a stored value that `check` refuses (or undefined):
 *                 for what another version of Lemma stored
 *   window        the setting describes this window, and is not taken from other tabs
 *
 * Categories and their sections appear in the dialog in the order they first
 * appear here.
 */

import {
  AUTO, COLOR_TOKENS, DEFAULT_DARK, DEFAULT_LIGHT, DEFAULT_THEME, THEMES, accentProblem, colorProblem, colorTableProblem,
} from '../app/themes.js';
import { COMMANDS, bindingsProblem, commandFound, usableBindings } from '../app/command-list.js';
import { DEFAULT_SHORTCUTS, shortcutProblem } from '../editor/shortcut-defaults.js';
import { DEFAULT_PYODIDE_URL, runtimeUrlProblem } from '../engine/client.js';

const choice = (value, label) => ({ value, label });
const themeChoices = (wanted) => THEMES.filter(wanted).map((theme) => choice(theme.id, theme.name));

export const SCHEMA = [
  /* ── Appearance ─────────────────────────────────────────── */
  {
    key: 'appearance.theme', type: 'select', default: DEFAULT_THEME, control: 'themes',
    options: [...themeChoices(() => true), choice(AUTO, 'Match the system')],
    label: 'Theme', description: 'The colours of the whole application: the interface, the source and the note.', category: 'Appearance', section: 'Theme',
  },
  {
    key: 'appearance.themeLight', type: 'select', default: DEFAULT_LIGHT, options: themeChoices((theme) => !theme.dark),
    label: 'By day', description: 'With “Match the system”: the theme while the system is light.', category: 'Appearance', section: 'Theme',
  },
  {
    key: 'appearance.themeDark', type: 'select', default: DEFAULT_DARK, options: themeChoices((theme) => theme.dark),
    label: 'By night', description: 'With “Match the system”: the theme while the system is dark.', category: 'Appearance', section: 'Theme',
  },
  {
    key: 'appearance.pattern', type: 'select', default: 'theme',
    options: [choice('theme', 'As the theme has it'), choice('squares', 'Squares'), choice('dots', 'Dots'), choice('none', 'Plain')],
    label: 'Paper', description: 'What is drawn behind the note.', category: 'Appearance', section: 'Theme',
  },
  {
    key: 'appearance.accent', type: 'color', default: '', token: 'accent', check: accentProblem,
    label: 'Accent colour', description: 'Replaces the accent of whichever theme is chosen: the cursor, what is selected, the headings’ numbers. Empty leaves the theme its own.',
    category: 'Appearance', section: 'Colours',
  },
  {
    key: 'appearance.colors', type: 'object', default: {}, control: 'colors', columns: ['Colour', 'Value'],
    names: COLOR_TOKENS, check: colorTableProblem, rowRefused: colorProblem,
    label: 'Single colours', description: 'Any colour of the theme, replaced by one of your own. They stay when the theme changes.',
    category: 'Appearance', section: 'Colours',
  },
  {
    key: 'appearance.uiFontSize', type: 'number', default: 13, min: 11, max: 18, step: 0.5, unit: 'px',
    label: 'Interface text size', description: 'Size of the text of menus, lists and this dialog. The source and the note have sizes of their own.',
    category: 'Appearance', section: 'Interface',
  },
  {
    key: 'appearance.uiFont', type: 'string', default: '',
    label: 'Interface font', description: 'A CSS font list for the interface. Empty uses the system’s.',
    placeholder: 'Inter, system-ui, sans-serif', category: 'Appearance', section: 'Interface',
  },
  {
    key: 'appearance.motion', type: 'select', default: 'system',
    options: [choice('system', 'As the system asks'), choice('reduced', 'Keep still')],
    label: 'Motion', description: 'Panels slide and fade into place. “Keep still” shows them at once, as a system set to reduce motion does.',
    category: 'Appearance', section: 'Interface',
  },

  /* ── Editor ─────────────────────────────────────────────── */
  {
    key: 'editor.fontSize', type: 'number', default: 14, min: 9, max: 32, step: 1, unit: 'px',
    label: 'Font size', description: 'Size of the LaTeX source text.', category: 'Editor', section: 'Text',
  },
  {
    key: 'editor.lineHeight', type: 'number', default: 1.6, min: 1.1, max: 2.4, step: 0.05,
    label: 'Line height', description: 'Space between lines, as a multiple of the font size.', category: 'Editor', section: 'Text',
  },
  {
    key: 'editor.fontFamily', type: 'string', default: '',
    label: 'Font family', description: 'A CSS font list for the source text. Empty uses the theme\u2019s monospace font.',
    placeholder: '"Fira Code", monospace', category: 'Editor', section: 'Text',
  },
  {
    key: 'editor.wordWrap', type: 'boolean', default: true,
    label: 'Wrap long lines', description: 'Break lines at the edge of the editor instead of scrolling sideways.', category: 'Editor', section: 'Text',
  },
  {
    key: 'editor.direction', type: 'select', default: 'auto',
    options: [choice('auto', 'Each line by its words'), choice('ltr', 'Every line from the left'), choice('rtl', 'Every line from the right')],
    label: 'Direction of writing', description: 'A line of Hebrew or Arabic is written from the right. Commands and formulas keep their own order inside it.',
    category: 'Editor', section: 'Text',
  },
  {
    key: 'editor.tabSize', type: 'number', default: 2, min: 1, max: 8, step: 1, integer: true,
    label: 'Indent width', description: 'Spaces inserted by Tab and used to indent environments.', category: 'Editor', section: 'Text',
  },
  {
    key: 'editor.lineNumbers', type: 'boolean', default: true,
    label: 'Line numbers', description: 'Show line numbers in the gutter.', category: 'Editor', section: 'Gutter',
  },
  {
    key: 'editor.lintGutter', type: 'boolean', default: true,
    label: 'Problem markers', description: 'Mark lines that have an error or a warning in the gutter.', category: 'Editor', section: 'Gutter',
  },
  {
    key: 'editor.foldGutter', type: 'boolean', default: false,
    label: 'Fold markers', description: 'Show arrows to collapse environments and sections.', category: 'Editor', section: 'Gutter',
  },
  {
    key: 'editor.highlightActiveLine', type: 'boolean', default: true,
    label: 'Highlight current line', description: 'Tint the line the cursor is on.', category: 'Editor', section: 'Display',
  },
  {
    key: 'editor.bracketMatching', type: 'boolean', default: true,
    label: 'Highlight matching brackets', description: 'Mark the bracket that pairs with the one next to the cursor.', category: 'Editor', section: 'Display',
  },
  {
    key: 'editor.selectionMatches', type: 'boolean', default: true,
    label: 'Highlight other occurrences', description: 'Mark other occurrences of the selected text.', category: 'Editor', section: 'Display',
  },
  {
    key: 'editor.scrollPastEnd', type: 'boolean', default: true,
    label: 'Scroll past the end', description: 'Allow the last line to scroll up to the top of the editor.', category: 'Editor', section: 'Display',
  },
  {
    key: 'editor.closeBrackets', type: 'boolean', default: true,
    label: 'Close brackets and dollars', description: 'Typing {, [, ( or $ also inserts its partner.', category: 'Editor', section: 'Typing',
  },
  {
    key: 'editor.indentEnvironments', type: 'boolean', default: true,
    label: 'Indent environments', description: 'Indent the lines between \\begin and \\end when you press Enter. When off, a new line starts where the last one did.', category: 'Editor', section: 'Typing',
  },
  {
    key: 'editor.spellcheck', type: 'boolean', default: false,
    label: 'Browser spell check', description: 'Let the browser underline misspelled words (it does not know LaTeX commands).', category: 'Editor', section: 'Typing',
  },
  {
    key: 'editor.pairLeftRight', type: 'boolean', default: true,
    label: 'Pair \\left with \\right', description: 'Typing a delimiter after \\left also inserts its \\right: \\left( becomes \\left( \\right).', category: 'Editor', section: 'Typing',
  },
  {
    key: 'editor.autoCloseEnvironments', type: 'boolean', default: true,
    label: 'Close environments', description: 'Enter after \\begin{name} also inserts the \\end{name} that is missing.', category: 'Editor', section: 'Environments',
  },
  {
    key: 'editor.renameEnvironments', type: 'boolean', default: true,
    label: 'Rename both ends', description: 'Changing the name in \\begin{...} changes it in its \\end{...} as well, and the other way round.', category: 'Editor', section: 'Environments',
  },
  {
    key: 'editor.continueLists', type: 'boolean', default: true,
    label: 'Continue lists', description: 'Enter at the end of an \\item starts the next one. Enter again, on the item it started, ends the list.', category: 'Editor', section: 'Environments',
  },
  {
    key: 'editor.mathShortcuts', type: 'boolean', default: true,
    label: 'Math shortcuts', description: 'In a formula, turn -> into \\to, <= into \\le, // into a fraction, and so on, as they are typed. Backspace right afterwards gives back what you typed.', category: 'Editor', section: 'Math shortcuts',
  },
  {
    key: 'editor.mathShortcutTable', type: 'object', default: DEFAULT_SHORTCUTS, columns: ['Typed', 'Becomes'], rowProblem: shortcutProblem,
    label: 'Shortcut table', description: 'What is typed, and what it becomes. ${1} and ${2} mark where the cursor goes first and after Tab. A trigger is 2 to 8 characters without spaces, braces, backslashes, $ or %; one that starts with a letter fires only as a word of its own.', category: 'Editor', section: 'Math shortcuts',
  },

  /* ── Autocomplete ───────────────────────────────────────── */
  {
    key: 'completion.enabled', type: 'boolean', default: true,
    label: 'Autocomplete', description: 'Suggest commands, environments, labels, citation keys and the note\u2019s own macros.', category: 'Autocomplete', section: 'Suggestions',
  },
  {
    key: 'completion.whileTyping', type: 'boolean', default: true,
    label: 'Suggest while typing', description: 'Open the list as soon as a command is started. When off, Ctrl+Space opens it.', category: 'Autocomplete', section: 'Suggestions',
  },
  {
    key: 'completion.delay', type: 'number', default: 60, min: 0, max: 1000, step: 10, unit: 'ms', integer: true,
    label: 'Delay', description: 'How long to wait after a keystroke before the list opens.', category: 'Autocomplete', section: 'Suggestions',
  },
  {
    key: 'completion.maxItems', type: 'number', default: 60, min: 5, max: 300, step: 5, integer: true,
    label: 'Suggestions shown', description: 'How many suggestions the list holds at once. The rest appear as you type more.', category: 'Autocomplete', section: 'Suggestions',
  },
  {
    key: 'completion.selectFirst', type: 'boolean', default: true,
    label: 'Preselect the first suggestion', description: 'When off, a suggestion has to be chosen with the arrow keys before it can be accepted.', category: 'Autocomplete', section: 'Accepting',
  },
  {
    key: 'completion.acceptKey', type: 'select', default: 'both',
    options: [choice('both', 'Tab or Enter'), choice('tab', 'Tab only'), choice('enter', 'Enter only')],
    label: 'Accept with', description: 'The key that takes the selected suggestion. Enter still breaks the line when the suggestion is what you typed already.', category: 'Autocomplete', section: 'Accepting',
  },
  {
    key: 'completion.snippets', type: 'boolean', default: true,
    label: 'Insert arguments', description: 'Accepting \\frac inserts \\frac{numerator}{denominator} with the numerator selected, to be typed over; Tab moves to the next argument.', category: 'Autocomplete', section: 'Accepting',
  },
  {
    key: 'completion.previews', type: 'boolean', default: true,
    label: 'Symbol previews', description: 'Show each symbol typeset next to its command.', category: 'Autocomplete', section: 'Help',
  },
  {
    key: 'completion.docs', type: 'boolean', default: true,
    label: 'Explanations', description: 'Show what the selected suggestion does in a panel beside the list.', category: 'Autocomplete', section: 'Help',
  },
  {
    key: 'completion.hover', type: 'boolean', default: true,
    label: 'Hover help', description: 'Explain the command, environment, label or citation under the pointer.', category: 'Autocomplete', section: 'Help',
  },

  /* ── Keys ───────────────────────────────────────────────── */
  {
    key: 'editor.keymap', type: 'select', default: 'default',
    options: [choice('default', 'Standard'), choice('vim', 'Vim'), choice('emacs', 'Emacs')],
    label: 'Editing keys', description: 'The keys the source is edited with. Vim and Emacs are loaded when first chosen. In the source their keys come first: a key that Vim or Emacs has a use for does not run a command there. The command is still run from the list of commands, and by its key anywhere else.',
    category: 'Keys', section: 'The source',
  },
  {
    key: 'keys.bindings', type: 'object', default: {}, control: 'keys', check: bindingsProblem, mend: usableBindings,
    found: (words) => COMMANDS.some((command) => commandFound(command, words)),
    describe: (table) => {
      const changed = Object.keys(table).length;
      return changed === 0 ? 'the keys each command came with' : `other keys for ${changed} ${changed === 1 ? 'command' : 'commands'}`;
    },
    label: 'Keys of the commands',
    description: 'Every command, with the keys that run it. Give a command another key and it is taken from the command that had it. A few keys are the browser\u2019s own and never reach the page: those for a new tab, a new window, and closing one.',
    category: 'Keys', section: 'Commands',
  },

  /* ── Preview ────────────────────────────────────────────── */
  {
    key: 'preview.delay', type: 'number', default: 120, min: 0, max: 3000, step: 10, unit: 'ms', integer: true,
    label: 'Update delay', description: 'How long to wait after a keystroke before the note is compiled again.', category: 'Preview', section: 'Live compile',
  },
  {
    key: 'preview.live', type: 'boolean', default: true,
    label: 'Compile while typing', description: 'When off, the preview only updates when you press the compile key.', category: 'Preview', section: 'Live compile',
  },
  {
    key: 'preview.fontSize', type: 'number', default: 17, min: 10, max: 34, step: 0.5, unit: 'px',
    label: 'Font size', description: 'Size of the typeset note.', category: 'Preview', section: 'Page',
  },
  {
    key: 'preview.lineHeight', type: 'number', default: 1.6, min: 1.1, max: 2.4, step: 0.05,
    label: 'Line height', description: 'Space between lines of the typeset note.', category: 'Preview', section: 'Page',
  },
  {
    key: 'preview.width', type: 'number', default: 46, min: 24, max: 120, step: 1, unit: 'rem',
    label: 'Page width', description: 'Maximum width of the text column.', category: 'Preview', section: 'Page',
  },
  {
    key: 'preview.justify', type: 'boolean', default: false,
    label: 'Justify paragraphs', description: 'Align text to both margins, with hyphenation, as LaTeX does.', category: 'Preview', section: 'Page',
  },
  {
    key: 'preview.indent', type: 'boolean', default: false,
    label: 'Indent paragraphs', description: 'Indent the first line of a paragraph instead of leaving a gap between paragraphs.', category: 'Preview', section: 'Page',
  },
  {
    key: 'preview.fontFamily', type: 'string', default: '',
    label: 'Font family', description: 'A CSS font list for the note. Empty uses Computer Modern, the font of the formulas.',
    placeholder: 'Georgia, serif', category: 'Preview', section: 'Page',
  },
  {
    key: 'preview.hebrewFont', type: 'select', default: 'bundled',
    options: [choice('bundled', 'Lemma\u2019s own: Frank Ruhl Libre'), choice('system', 'One this computer has')],
    label: 'Hebrew font',
    description: 'What the Hebrew letters of the note are set in: Computer Modern has none. Lemma\u2019s own face looks the same on every computer. It is fetched from this site when a note with Hebrew is opened, and never for a note without. The computer\u2019s is the first book face that is installed, and nothing is fetched for it. A font named under \u201cFont family\u201d that has Hebrew comes before either.',
    category: 'Preview', section: 'Page',
  },
  {
    key: 'preview.followCursor', type: 'boolean', default: true,
    label: 'Follow the cursor', description: 'Scroll the preview to the part of the note being edited.', category: 'Preview', section: 'Navigation',
  },
  {
    key: 'preview.markActiveBlock', type: 'boolean', default: true,
    label: 'Mark the block being edited', description: 'Show a bar beside the paragraph or formula the cursor is in.', category: 'Preview', section: 'Navigation',
  },
  {
    key: 'preview.jump', type: 'select', default: 'double',
    options: [choice('double', 'Double click'), choice('single', 'Single click'), choice('off', 'Off')],
    label: 'Jump to source', description: 'Clicking in the preview moves the cursor to that place in the source. Ctrl+click always does.', category: 'Preview', section: 'Navigation',
  },
  {
    key: 'preview.mathOutput', type: 'select', default: 'htmlAndMathml',
    options: [choice('htmlAndMathml', 'HTML with MathML for screen readers'), choice('html', 'HTML only (faster)')],
    label: 'Formula output', description: 'What the math renderer produces for each formula.', category: 'Preview', section: 'Formulas',
  },
  {
    key: 'preview.equationNumbers', type: 'select', default: 'right',
    options: [choice('right', 'Where the line ends'), choice('left', 'Where the line begins')],
    label: 'Equation numbers', description: 'The side on which equation numbers are placed. A line ends on the right, and on the left in a note written from the right.',
    category: 'Preview', section: 'Formulas',
  },
  {
    key: 'preview.remoteImages', type: 'boolean', default: true,
    label: 'Load web images', description: 'Fetch images that \\includegraphics points to on the web.', category: 'Preview', section: 'Formulas',
    asks: (on, was) => (on && !was ? 'A note can then fetch pictures from any server it names, and that server learns that the note was opened.' : ''),
  },

  /* ── Document ───────────────────────────────────────────── */
  {
    key: 'document.language', type: 'select', default: 'auto',
    options: [choice('auto', 'By the words of the note'), choice('en', 'English'), choice('he', 'Hebrew \u2014 \u05e2\u05d1\u05e8\u05d9\u05ea')],
    label: 'Language', description: 'What theorems, proofs, figures and the date are called, and the letters lists are counted with. A note that names its language (\\usepackage[hebrew]{babel}) is in that one, whatever is chosen here.',
    category: 'Document', section: 'Language',
  },
  {
    key: 'document.direction', type: 'select', default: 'auto',
    options: [choice('auto', 'Each paragraph by its words'), choice('ltr', 'Everything from the left'), choice('rtl', 'Everything from the right')],
    label: 'Direction of writing', description: 'A paragraph in Hebrew is set from the right and one in English from the left, whichever note they are in. Formulas are always set from the left, and a part of a note that says which way it is written (\\begin{RTL}, \\begin{hebrew}) is written that way.',
    category: 'Document', section: 'Language',
  },
  {
    key: 'document.numberSections', type: 'boolean', default: true,
    label: 'Number sections', description: 'Print section numbers.', category: 'Document', section: 'Numbering',
  },
  {
    key: 'document.secNumDepth', type: 'select', default: 3,
    options: [choice(1, 'Sections'), choice(2, 'Subsections'), choice(3, 'Subsubsections'), choice(5, 'Everything')],
    label: 'Number down to', description: 'The deepest heading level that gets a number.', category: 'Document', section: 'Numbering',
  },
  {
    key: 'document.numberEquations', type: 'boolean', default: true,
    label: 'Number equations', description: 'Number equation, align and similar environments (their starred forms never are).', category: 'Document', section: 'Numbering',
  },
  {
    key: 'document.equationsWithin', type: 'select', default: 'none',
    options: [choice('none', 'Through the whole note: (1), (2), \u2026'), choice('section', 'Per section: (2.1), (2.2), \u2026')],
    label: 'Equation numbers', description: 'Whether equation numbers restart in every section.', category: 'Document', section: 'Numbering',
  },
  {
    key: 'document.theoremsWithin', type: 'select', default: 'none',
    options: [choice('none', 'Through the whole note'), choice('section', 'Per section')],
    label: 'Theorem numbers', description: 'Whether theorem numbers restart in every section.', category: 'Document', section: 'Numbering',
  },
  {
    key: 'document.sharedTheoremCounter', type: 'boolean', default: false,
    label: 'One counter for all theorems', description: 'Theorem 1, Lemma 2, Definition 3 instead of Theorem 1, Lemma 1, Definition 1.', category: 'Document', section: 'Numbering',
  },
  {
    key: 'document.smartQuotes', type: 'boolean', default: true,
    label: 'TeX ligatures', description: 'Turn `` \'\' into curly quotes and -- --- into dashes.', category: 'Document', section: 'Typography',
  },
  {
    key: 'document.qedSymbol', type: 'string', default: '\u25a1',
    label: 'End-of-proof symbol', description: 'Printed at the end of every proof.', category: 'Document', section: 'Typography',
  },
  {
    key: 'document.preamble', type: 'text', default: '', language: 'latex',
    label: 'Shared preamble', description: 'LaTeX definitions (\\newcommand, \\newtheorem, \u2026) available in every note.',
    placeholder: '\\newcommand{\\R}{\\mathbb{R}}', category: 'Document', section: 'Preamble',
  },

  /* ── Layout ─────────────────────────────────────────────── */
  {
    key: 'layout.mode', type: 'select', default: 'split', window: true,
    options: [choice('split', 'Editor and preview'), choice('editor', 'Editor only'), choice('preview', 'Preview only')],
    label: 'Panes', description: 'Which panes are shown.', category: 'Layout', section: 'Workspace',
  },
  {
    key: 'layout.split', type: 'number', default: 50, min: 15, max: 85, step: 1, unit: '%', window: true,
    label: 'Editor width', description: 'Share of the workspace given to the editor when both panes are shown.', category: 'Layout', section: 'Workspace',
  },
  {
    key: 'layout.previewSide', type: 'select', default: 'right',
    options: [choice('right', 'Right of the editor'), choice('left', 'Left of the editor'), choice('below', 'Below the editor')],
    label: 'Preview position', description: 'Where the preview sits relative to the editor.', category: 'Layout', section: 'Workspace',
  },
  {
    key: 'layout.sidebar', type: 'boolean', default: true, window: true,
    label: 'Show the sidebar', description: 'The notes and the outline, beside the workspace. On a narrow screen the sidebar opens over the workspace instead, and closes again by itself.',
    category: 'Layout', section: 'Sidebar',
  },
  {
    key: 'layout.sidebarPanel', type: 'select', default: 'notes', window: true,
    options: [choice('notes', 'Notes'), choice('outline', 'Outline')],
    label: 'Sidebar shows', description: 'Which panel of the sidebar is open.', category: 'Layout', section: 'Sidebar',
  },
  {
    key: 'layout.sidebarWidth', type: 'number', default: 272, min: 200, max: 520, step: 4, unit: 'px', integer: true, window: true,
    label: 'Sidebar width', description: 'How wide the sidebar is beside the workspace.', category: 'Layout', section: 'Sidebar',
  },

  /* ── Notes ──────────────────────────────────────────────── */
  {
    key: 'notes.sort', type: 'select', default: 'updated',
    options: [choice('updated', 'Last changed first'), choice('created', 'Newest first'), choice('title', 'By name')],
    label: 'Order', description: 'How the list of notes is ordered. Pinned notes always come first.', category: 'Notes', section: 'List',
  },
  {
    key: 'notes.saveDelay', type: 'number', default: 600, min: 100, max: 10000, step: 100, unit: 'ms', integer: true,
    label: 'Save after', description: 'How long after the last keystroke a note is written to the browser\u2019s storage. Leaving the tab writes it at once.',
    category: 'Notes', section: 'Keeping',
  },
  {
    key: 'notes.trashDays', type: 'number', default: 30, min: 0, max: 3650, step: 1, unit: 'days', integer: true,
    label: 'Empty the trash after',
    description: 'Notes in the trash are deleted for good once they have been there this long. 0 keeps them until you empty the trash. A shorter time counts for what is thrown away from then on: what is in the trash already stays as long as it was given.',
    category: 'Notes', section: 'Keeping',
  },

  /* ── Lessons ────────────────────────────────────────────── */
  {
    key: 'lessons.live', type: 'boolean', default: true,
    label: 'Check as you type',
    description: 'What a lesson asks for is ticked while you write. When off, your text is looked at when you ask: with the Check button of the lesson, or with the key of \u201cCompile now\u201d.',
    category: 'Lessons', section: 'In a lesson',
  },
  {
    key: 'lessons.drafts', type: 'boolean', default: true,
    label: 'Keep what you wrote',
    description: 'What you wrote in a lesson is there when you open the lesson again, in this browser. When off, a lesson opens as it came. Which lessons are solved is kept either way.',
    category: 'Lessons', section: 'In a lesson',
  },

  /* ── Engine ─────────────────────────────────────────────── */
  {
    key: 'engine.pyodideUrl', type: 'string', default: DEFAULT_PYODIDE_URL, check: runtimeUrlProblem,
    label: 'Python runtime URL',
    description: 'Where Pyodide is downloaded from. Change it to use a mirror or a copy you host; takes effect when the engine restarts. What comes from this address runs in the page and can read your notes: give it only an address you trust.',
    category: 'Engine', section: 'Runtime',
    asks: (url) => (url === DEFAULT_PYODIDE_URL ? '' : 'What is downloaded from this address runs in the page, and can read every note.'),
  },
  {
    key: 'engine.timeout', type: 'number', default: 30, min: 0, max: 600, step: 5, unit: 's', integer: true,
    label: 'Give up after', description: 'How long the engine may work on one request before it is stopped, so that a note it cannot finish does not keep it busy for ever. 0 waits for as long as it takes.',
    category: 'Engine', section: 'Runtime',
  },
];
