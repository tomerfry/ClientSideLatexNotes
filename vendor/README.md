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

- **@replit/codemirror-emacs 6.1.0**, `dist/index.js`: the two calls that fill its table of keys and of commands are marked as free of side effects, so a bundler drops them and no Emacs key does anything. The marks are taken off, and nothing else is changed.
