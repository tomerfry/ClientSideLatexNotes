# ⊢ Lemma

**Live LaTeX notes, compiled in your browser.**

Lemma is a note-taking app for mathematics. You type LaTeX on the left and the
typeset note appears on the right as you type. The compiler, the autocomplete
engine and the lesson checker are real Python, executed client-side by
[Pyodide](https://pyodide.org) (CPython compiled to WebAssembly) - there is no
server and nothing you write leaves your machine.

**Try it:** <https://tomerfry.github.io/ClientSideLatexNotes/>

> Status: under active development. The roadmap below tracks what has landed.

## Roadmap

| | Milestone |
|---|---|
| ✅ | Project scaffold, CI, GitHub Pages deployment |
| ✅ | LaTeX engine (Python): tokenizer, parser, HTML renderer, diagnostics ([how it works](docs/engine.md)) |
| ⬜ | Editor with live preview (Pyodide worker, KaTeX math) |
| ⬜ | Context-aware autocomplete with symbol previews and snippets |
| ⬜ | Notes library: local storage, import / export |
| ⬜ | Math themes and a setting for everything |
| ⬜ | Interactive lessons |

## Architecture

```
index.html          app shell
src/                browser code - plain ES modules, no framework, no bundler
  core/             dom helpers, utilities
  ui/               application frame and widgets
styles/             design tokens (themes are sets of token values) and layout
python/texnotes/    the engine - pure standard-library Python (docs/engine.md)
python/manifest.json  files the browser downloads into Pyodide's filesystem
tests/python/       engine tests (run natively: no browser needed)
tests/fixtures/     LaTeX notes used by the tests
tests/js/           unit tests for the browser modules (node --test)
tools/              dev server, static checks, site assembly
```

The app is a static site: what is in the repository is what the browser runs.
The engine is written so the same files run under ordinary CPython (for fast
tests) and under Pyodide (in a Web Worker, so the UI never blocks).

## Develop

Requirements: Python 3.10+ and Node 22+ (Node is only used for tests and tools).

```sh
python tools/serve.py          # http://localhost:8000
npm test                       # static checks + Python tests + JS tests
```

Any static file server works, but `tools/serve.py` pins the MIME types module
scripts need (on Windows `python -m http.server` may serve `.js` as text/plain).

## Deploy

Every push to `main` runs the test suite and, if it passes, publishes the site
to GitHub Pages (`.github/workflows/deploy.yml`). `tools/build-site.mjs`
assembles the published folder and stamps it with the deployed commit.

See [CONTRIBUTING.md](CONTRIBUTING.md) for the workflow used in this repository.
