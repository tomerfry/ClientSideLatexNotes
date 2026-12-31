# vendor/

Third-party code, committed so the app can be served without a build step.
**Do not edit these files by hand**: they are produced by `node tools/vendor.mjs`
from the versions pinned in `tools/vendor/package.json`.

| File | Contents |
|---|---|
| `codemirror/codemirror.js` | CodeMirror 6: state, view, commands, language, autocomplete, search, lint |
| `codemirror/vim.js`, `codemirror/emacs.js` | optional key bindings, loaded on demand |
| `codemirror/shared-*.js` | code shared by the modules above |
| `katex/katex.js` | KaTeX (ES module, minified) |
| `katex/katex.css`, `katex/fonts/` | KaTeX stylesheet and fonts (WOFF2 only) |

## Bundled packages

| Package | Version | Licence |
|---|---|---|
| @codemirror/autocomplete | 6.20.4 | MIT |
| @codemirror/commands | 6.11.2 | MIT |
| @codemirror/language | 6.13.1 | MIT |
| @codemirror/lint | 6.9.8 | MIT |
| @codemirror/search | 6.7.3 | MIT |
| @codemirror/state | 6.7.6 | MIT |
| @codemirror/streamparser | 6.0.0 | MIT |
| @codemirror/view | 6.44.5 | MIT |
| @lezer/common | 1.5.7 | MIT |
| @lezer/highlight | 1.2.5 | MIT |
| @marijn/find-cluster-break | 1.0.4 | MIT |
| @replit/codemirror-emacs | 6.1.0 | MIT |
| @replit/codemirror-vim | 6.4.0 | MIT |
| @replit/codemirror-vim-core | 0.1.0 | MIT |
| crelt | 1.0.7 | MIT |
| katex | 0.19.4 | MIT |
| style-mod | 4.1.5 | MIT |
| w3c-keyname | 2.2.8 | MIT |

Licence texts: [THIRD-PARTY-LICENSES.md](THIRD-PARTY-LICENSES.md).

## Corrections

A bundle is made from the package as it is published, but for these (see `CORRECTIONS` in `tools/vendor.mjs`):

- **@replit/codemirror-emacs 6.1.0**, `dist/index.js`: the two calls that fill its table of keys and of commands are marked as free of side effects, so a bundler drops them and no Emacs key does anything. The marks are taken off, and nothing else is changed. Reported to the project in July 2022, in https://github.com/replit/codemirror-emacs/pull/2, which was still open, without an answer, at the end of 2026 (docs/upstream.md).
- **@codemirror/view 6.44.5**, `dist/index.js`: where it paints a selection, it reckons the place of the selected text from the two ends of each piece of a line that is written one way. In a line that is written both ways the reckoning fails in three ways: it stops at the first piece that begins behind the selection, as if the pieces came in the order of the text (they come in the order of the screen: words from the right with a number or a formula among them come last piece first); it has the space at which a row is broken stand where the browser does not put it; and a selection that goes on beyond the row is extended to the sides by the direction of the editor, not of the line. Hebrew words beside a formula were painted in part or not at all, a Hebrew word at the end of a broken row was not painted, and a selection that ended where a line of Hebrew begins painted the whole of that line (tests/e2e/browser.mjs selects such text). In a line that is written both ways, or the other way than the line itself, the browser is asked where the selected text of a row stands (a function `rowRects` is added), and the sides a selection is extended to are those of the line it is in; a line from the left that is written from the left is painted as before, and nothing else is changed. Not reported to CodeMirror: the report is written and kept in docs/upstream.md, with a page that shows the fault without this app, and with why it was not sent. It has the first and the third of the three ways, and one more (a selection that only touches a line paints the word at that end of the line, where the word is written the other way). The second did not show in such a page, and is left out of it.
- **@codemirror/view 6.44.5**, `dist/index.js`: where long lines are wrapped, it takes the positions at the two edges of a row on the screen for the two ends of the row in the text. In a row that begins or ends with a part written the other way they are not: a line of English that ends with a Hebrew word ends, on the screen, where that word begins. A selection that reached such a part was painted without it or not at all (a command at the beginning of a line of Hebrew, a formula at its end), and End went to the beginning of a formula that ends a line of Hebrew instead of the end of the line (tests/e2e/browser.mjs does both). In a line that is written both ways, or the other way than the line itself, the ends of a row are looked for by where the text stands (a function `rowInText` is added, and called where a selection is painted and where the cursor goes to the end of a row), and the row of the end of a line is that of its last character, as the row of its beginning is that of its first; a line written one way, its own, is read as before, and nothing else is changed. Not reported to CodeMirror: the report is written and kept in docs/upstream.md, with a page that shows the fault without this app, and with why it was not sent. The fault is what is left, where lines are wrapped, of https://code.haverbeke.berlin/codemirror/dev/issues/1747, which was mended in September 2026 for lines that are not.
