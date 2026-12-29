/* How the editor looks. Every colour is one of the design tokens of
 * styles/tokens.css, so the editor follows the app theme without knowing it. */

import { EditorView, HighlightStyle, syntaxHighlighting } from '../../vendor/codemirror/codemirror.js';
import { texTags as t } from './latex-language.js';

const highlightStyle = HighlightStyle.define([
  { tag: t.command, color: 'var(--syn-command)' },
  { tag: t.mathCommand, color: 'var(--syn-math-command)' },
  { tag: t.math, color: 'var(--syn-math)' },
  { tag: t.mathDelimiter, color: 'var(--syn-math)', fontWeight: '700' },
  { tag: t.envKeyword, color: 'var(--syn-env)' },
  { tag: t.envName, color: 'var(--syn-env)', fontStyle: 'italic' },
  { tag: t.brace, color: 'var(--syn-brace)' },
  { tag: t.argument, color: 'var(--syn-arg)' },
  { tag: t.number, color: 'var(--syn-number)' },
  { tag: t.operator, color: 'var(--syn-operator)' },
  { tag: t.escape, color: 'var(--syn-operator)' },
  { tag: t.comment, color: 'var(--syn-comment)', fontStyle: 'italic' },
  { tag: t.heading, color: 'var(--syn-heading)', fontWeight: '700' },
  { tag: t.verbatim, color: 'var(--syn-verbatim)' },
]);

const tint = (token, amount) => `color-mix(in srgb, var(${token}) ${amount}%, transparent)`;
const squiggle = (token) => ({
  backgroundImage: 'none',
  textDecoration: `underline wavy var(${token})`,
  textDecorationSkipInk: 'none',
  textUnderlineOffset: '3px',
});
const marker = (token) => ({ content: '""', backgroundColor: `var(${token})` });

const theme = EditorView.theme({
  '&': {
    height: '100%',
    color: 'var(--text)',
    backgroundColor: 'transparent',
    fontSize: 'var(--editor-font-size, 14px)',
  },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': {
    fontFamily: 'var(--editor-font, var(--font-mono))',
    lineHeight: 'var(--editor-line-height, 1.6)',
    overflow: 'auto',
  },
  '.cm-content': { caretColor: 'var(--accent)', padding: '14px 0' },
  // The same on both sides whichever way a line is written: where the editor paints a selection
  // to the edge of a line, it takes the edges from the first line it finds.
  '.cm-line': { padding: '0 18px 0 10px' },
  // A formula or a command in a line written from the right (direction.js).
  '.cm-ltr': { direction: 'ltr', unicodeBidi: 'isolate' },
  '.cm-placeholder': { color: 'var(--text-faint)', fontStyle: 'italic' },

  '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--accent)', borderLeftWidth: '2px' },
  '.cm-fat-cursor': { background: 'var(--accent) !important', color: 'var(--accent-ink) !important' },
  '&:not(.cm-focused) .cm-fat-cursor': { background: 'none !important', outline: '1px solid var(--accent) !important', color: 'inherit !important' },
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground': {
    backgroundColor: 'var(--selection)',
  },
  '.cm-content ::selection': { backgroundColor: 'var(--selection)' },
  '.cm-activeLine': { backgroundColor: tint('--text', 4) },
  '.cm-selectionMatch': { backgroundColor: tint('--accent-2', 18) },
  '.cm-searchMatch': { backgroundColor: tint('--accent', 28), borderRadius: '2px' },
  '.cm-searchMatch.cm-searchMatch-selected': { backgroundColor: tint('--accent', 55) },
  // The pair of brackets at the cursor: a tint and a line of the accent, the bracket itself in the
  // colour of text. The accent on its own tint cannot be read in every theme (tests/js/themes.test.js).
  '&.cm-focused .cm-matchingBracket, .cm-matchingBracket': {
    backgroundColor: tint('--accent', 22), color: 'var(--text)', borderRadius: '2px', boxShadow: 'inset 0 -1px 0 var(--accent)',
  },
  '&.cm-focused .cm-nonmatchingBracket': { backgroundColor: tint('--err', 25) },

  '.cm-gutters': { backgroundColor: 'transparent', color: 'var(--text-faint)', border: 'none', userSelect: 'none' },
  '.cm-lineNumbers .cm-gutterElement': { padding: '0 6px 0 14px', minWidth: '2.6em' },
  '.cm-activeLineGutter': { backgroundColor: 'transparent', color: 'var(--text)' },
  '.cm-foldGutter .cm-gutterElement': { padding: '0 2px', cursor: 'pointer', color: 'var(--text-faint)' },
  '.cm-foldGutter .cm-gutterElement:hover': { color: 'var(--accent)' },
  '.cm-foldPlaceholder': {
    backgroundColor: 'var(--bg-3)', border: '1px solid var(--line)', color: 'var(--text-dim)',
    borderRadius: '4px', padding: '0 6px', margin: '0 4px',
  },
  '.cm-gutter-lint': { width: '14px' },
  '.cm-gutter-lint .cm-gutterElement': { padding: '0 0 0 5px', display: 'flex', alignItems: 'center' },
  '.cm-lint-marker': { width: '8px', height: '8px', borderRadius: '50%', cursor: 'pointer' },
  '.cm-lint-marker-error': marker('--err'),
  '.cm-lint-marker-warning': marker('--warn'),
  '.cm-lint-marker-info': marker('--info'),
  '.cm-lint-marker-hint': marker('--text-faint'),

  '.cm-lintRange-error': squiggle('--err'),
  '.cm-lintRange-warning': squiggle('--warn'),
  '.cm-lintRange-info': { backgroundImage: 'none', textDecoration: 'underline dotted var(--info)', textUnderlineOffset: '3px' },
  '.cm-lintRange-hint': { backgroundImage: 'none', textDecoration: 'underline dotted var(--text-faint)', textUnderlineOffset: '3px' },
  '.cm-lintRange-active': { backgroundColor: tint('--text', 8) },
  '.cm-lintPoint:after': { borderBottomColor: 'var(--err)' },
  '.cm-lintPoint-warning:after': { borderBottomColor: 'var(--warn)' },
  '.cm-lintPoint-info:after': { borderBottomColor: 'var(--info)' },

  '.cm-tooltip': {
    backgroundColor: 'var(--bg-3)', color: 'var(--text)',
    border: '1px solid var(--line-strong)', borderRadius: 'var(--radius-s)',
    boxShadow: 'var(--shadow)', fontFamily: 'var(--font-ui)', fontSize: 'calc(var(--u) * 12.5)',
    overflow: 'hidden',
  },
  '.cm-tooltip-lint': { padding: '0' },

  /* Suggestions: a typeset symbol, the command, what it takes. */
  '.cm-tooltip.cm-tooltip-autocomplete': {
    overflow: 'visible',            // the explanation hangs beside the list
    '& > ul': {
      fontFamily: 'var(--font-mono)', fontSize: 'calc(var(--u) * 12.5)',
      minWidth: '17em', maxWidth: 'min(30em, 92vw)',
      maxHeight: 'min(calc(10.5 * 1.95em + 3px), 46vh)',      // ten rows and half of the next: there is more
      borderRadius: 'var(--radius-s)', padding: '3px 0', scrollbarWidth: 'thin',
    },
    '& > ul > li': {
      display: 'flex', alignItems: 'center', gap: '8px',
      padding: '0 12px 0 4px', lineHeight: '1.95', borderLeft: '2px solid transparent',
    },
  },
  '.cm-tooltip-autocomplete ul li[aria-selected]': {
    backgroundColor: tint('--accent', 20), color: 'var(--text)', borderLeftColor: 'var(--accent)',
  },
  '.cm-tooltip-autocomplete-disabled ul li[aria-selected]': { backgroundColor: tint('--text', 10) },
  '.cm-completionLabel': { flex: 'none' },
  '.cm-completionMatchedText': { textDecoration: 'none', color: 'var(--accent)', fontWeight: '700' },
  '.cm-completionDetail': {
    flex: '1 1 0', minWidth: '0', marginLeft: '0', overflow: 'hidden', textOverflow: 'ellipsis',
    fontStyle: 'normal', color: 'var(--text-faint)',
  },
  '.cm-lemma-glyph': {
    flex: 'none', width: '40px', height: '24px', display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
    fontFamily: 'var(--font-doc)', fontSize: 'calc(var(--u) * 13)', lineHeight: '1', color: 'var(--syn-math)', overflow: 'hidden',
  },
  '.cm-lemma-formula': { display: 'inline-block', whiteSpace: 'nowrap', transformOrigin: 'center' },
  '.cm-lemma-glyph-text': { color: 'var(--text-faint)', fontSize: 'calc(var(--u) * 14)' },
  '.cm-lemma-kind-section .cm-lemma-glyph-text': { color: 'var(--syn-heading)' },
  '.cm-lemma-kind-macro .cm-lemma-glyph-text, .cm-lemma-kind-define .cm-lemma-glyph-text': { color: 'var(--accent)' },
  '.cm-lemma-kind-label .cm-lemma-glyph-text, .cm-lemma-kind-cite .cm-lemma-glyph-text, .cm-lemma-kind-reference .cm-lemma-glyph-text': {
    color: 'var(--accent-2)',
  },
  '.cm-lemma-kind-environment .cm-lemma-glyph-text, .cm-lemma-kind-display .cm-lemma-glyph-text, .cm-lemma-kind-theorem .cm-lemma-glyph-text, .cm-lemma-kind-matrix .cm-lemma-glyph-text, .cm-lemma-kind-list .cm-lemma-glyph-text': {
    color: 'var(--syn-env)',
  },
  '.cm-lemma-kind-unsupported .cm-completionLabel': { color: 'var(--text-dim)' },
  '.cm-lemma-kind-unsupported .cm-lemma-glyph-text': { color: 'var(--warn)' },
  '.cm-lemma-swatch': {
    width: '1.15em', height: '1.15em', borderRadius: '3px', border: '1px solid var(--line-strong)', boxSizing: 'border-box',
  },

  /* The explanation of a suggestion, and of what the pointer is on. */
  '.cm-tooltip.cm-completionInfo': { padding: '0', maxWidth: 'min(26em, 80vw)', whiteSpace: 'normal' },
  '.cm-completionInfo.cm-completionInfo-right': { marginLeft: '4px' },
  '.cm-completionInfo.cm-completionInfo-left': { marginRight: '4px' },
  '.cm-tooltip-hover': { maxWidth: 'min(28em, 90vw)' },
  '.cm-lemma-info': { display: 'grid', gap: '6px', padding: '10px 12px', lineHeight: '1.45' },
  '.cm-lemma-info-formula': {
    padding: '9px 8px', textAlign: 'center', fontSize: 'calc(var(--u) * 16)', color: 'var(--text)',
    backgroundColor: 'var(--bg-inset)', borderRadius: 'var(--radius-s)', overflow: 'auto hidden',
  },
  '.cm-lemma-info-formula .katex-display': { margin: '0' },
  '.cm-lemma-info-color': { height: '26px', borderRadius: 'var(--radius-s)', border: '1px solid var(--line-strong)' },
  '.cm-lemma-info-title': { fontFamily: 'var(--font-mono)', fontWeight: '700', overflowWrap: 'anywhere' },
  '.cm-lemma-info-quote': {
    paddingLeft: '8px', borderLeft: '2px solid var(--line-strong)', color: 'var(--text-dim)', fontFamily: 'var(--font-doc)',
    fontStyle: 'italic', overflowWrap: 'anywhere',
  },
  '.cm-lemma-info-code': {
    display: 'block', padding: '5px 7px', fontFamily: 'var(--font-mono)', fontSize: 'calc(var(--u) * 12)', whiteSpace: 'pre-wrap',
    overflowWrap: 'anywhere', color: 'var(--syn-math)', backgroundColor: 'var(--bg-inset)', borderRadius: 'var(--radius-s)',
  },
  '.cm-lemma-info-doc': { color: 'var(--text-dim)' },
  '.cm-lemma-info-meta': { color: 'var(--text-faint)', fontSize: 'calc(var(--u) * 11)', letterSpacing: '.02em' },

  /* The arguments of a command that was just inserted, to be filled in. */
  '.cm-snippetField': {
    backgroundColor: tint('--accent-2', 16), borderRadius: '2px', outline: `1px solid ${tint('--accent-2', 38)}`,
  },
  '.cm-snippetFieldPosition': {
    display: 'inline-block', width: 0, height: '1.15em', margin: '0 -0.7px -0.7em', verticalAlign: 'text-top',
    borderLeft: '1.4px dotted var(--accent-2)',
  },
  '.cm-diagnostic': { padding: '6px 10px 6px 9px', borderLeftWidth: '3px', maxWidth: '34em' },
  '.cm-diagnostic-error': { borderLeftColor: 'var(--err)' },
  '.cm-diagnostic-warning': { borderLeftColor: 'var(--warn)' },
  '.cm-diagnostic-info': { borderLeftColor: 'var(--info)' },
  '.cm-diagnostic-hint': { borderLeftColor: 'var(--text-faint)' },
  '.cm-diagnostic .diag-hint': { marginTop: '3px', color: 'var(--text-dim)' },
  '.cm-diagnostic .diag-code': { marginLeft: '.6em', color: 'var(--text-faint)', fontFamily: 'var(--font-mono)', fontSize: 'calc(var(--u) * 11)' },

  '.cm-panels': { backgroundColor: 'var(--bg-2)', color: 'var(--text)', fontFamily: 'var(--font-ui)', fontSize: 'calc(var(--u) * 12.5)' },
  '.cm-panels.cm-panels-top': { borderBottom: '1px solid var(--line)' },
  '.cm-panels.cm-panels-bottom': { borderTop: '1px solid var(--line)' },
  '.cm-panel.cm-search': { padding: '6px 30px 6px 10px', display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '4px 6px' },
  '.cm-panel.cm-search label': { display: 'inline-flex', alignItems: 'center', gap: '4px', color: 'var(--text-dim)', fontSize: 'calc(var(--u) * 12)' },
  '.cm-panel.cm-search br': { flexBasis: '100%', height: '0', content: '""' },
  '.cm-panel.cm-search [name=close]': { color: 'var(--text-dim)', cursor: 'pointer', fontSize: 'calc(var(--u) * 18)', top: '4px', right: '8px' },
  '.cm-textfield': {
    backgroundColor: 'var(--bg-inset)', color: 'var(--text)', border: '1px solid var(--line)',
    borderRadius: 'var(--radius-s)', padding: '3px 7px', fontSize: 'calc(var(--u) * 12.5)', margin: '0',
  },
  '.cm-textfield:focus': { borderColor: 'var(--accent)', outline: 'none', boxShadow: 'none' },
  '.cm-button': {
    backgroundImage: 'none', backgroundColor: 'var(--bg-3)', color: 'var(--text-dim)',
    border: '1px solid var(--line)', borderRadius: 'var(--radius-s)', padding: '3px 9px',
    fontSize: 'calc(var(--u) * 12)', margin: '0', cursor: 'pointer', textTransform: 'none',
  },
  '.cm-button:hover': { color: 'var(--text)', borderColor: 'var(--line-strong)' },
  '.cm-button:active': { backgroundImage: 'none', backgroundColor: 'var(--bg-inset)' },
  '.cm-panel.cm-panel-lint ul': { backgroundColor: 'var(--bg-2)' },
  '.cm-panel.cm-panel-lint ul [aria-selected]': { backgroundColor: 'var(--bg-3)', color: 'var(--text)' },
  '.cm-panel.cm-panel-lint ul:focus [aria-selected]': { backgroundColor: tint('--accent', 22), color: 'var(--text)' },
  '.cm-panel.cm-panel-lint [name=close]': { color: 'var(--text-dim)', cursor: 'pointer' },
  '.cm-vim-panel': { padding: '2px 10px', fontFamily: 'var(--font-mono)', minHeight: '1.6em' },
  '.cm-vim-panel input': { color: 'inherit' },
});

export const editorTheme = [theme, syntaxHighlighting(highlightStyle)];
