# ⊢ Lemma

**Live LaTeX notes, compiled in your browser.**

Lemma is a note-taking app for mathematics. You type LaTeX on the left and the
typeset note appears on the right as you type. The compiler, the autocomplete
engine and the lesson checker are real Python, executed client-side by
[Pyodide](https://pyodide.org) (CPython compiled to WebAssembly) - there is no
server and nothing you write leaves your machine. The only things the page
downloads are its own files, once the Python runtime (about 6 MB, from the
jsDelivr CDN), and an image that a note itself names by a web address.

**Try it:** <https://tomerfry.github.io/ClientSideLatexNotes/>

> Status: version 0.1. Everything on the roadmap below has landed; what is
> known to be missing is under [Limits](#limits).

## Roadmap

| | Milestone |
|---|---|
| ✅ | Project scaffold, CI, GitHub Pages deployment |
| ✅ | LaTeX engine (Python): tokenizer, parser, HTML renderer, diagnostics ([how it works](docs/engine.md)) |
| ✅ | Editor with live preview: Pyodide in a worker, KaTeX math, problems marked as you type, preview ↔ source ([how it works](docs/frontend.md)) |
| ✅ | Context-aware autocomplete: commands with their symbols, environments, labels, the note's own macros; arguments as places to fill in, also one template inside another; environments that close themselves ([how it works](docs/frontend.md#suggestions-and-reflexes)) |
| ✅ | Notes library: kept in the browser, search, trash, an outline, `.tex` and zip import / export, print; safe with two tabs open ([how it works](docs/frontend.md#notes)) |
| ✅ | Math themes (chalkboard, blueprint, graph paper, manuscript, Monokai, midnight, daylight, or the system's day and night) and a setting for everything: searchable, with every colour, font and behaviour changeable, as JSON, and as a file to carry to another browser ([how it works](docs/frontend.md#settings)) |
| ✅ | Notes in Hebrew, and any text written from the right: each paragraph set from its own side with its formulas left as they are, the names Hebrew has for theorems, proofs and dates, a Hebrew typeface that comes with the page, and an editor that keeps commands in order inside a Hebrew line ([how it works](docs/frontend.md#text-written-from-the-right)) |
| ✅ | A command palette (one field that finds a note, a command, a heading, a theme or a setting by a few letters) and keys you can rebind: every command listed with its keys, a key taken from the command that had it and given back with Undo ([how it works](docs/frontend.md#commands-keys-and-the-palette)) |
| ✅ | Lessons: twenty-four short ones, from a first paragraph to tables and a note in Hebrew. Each shows one thing with examples you can change, then asks you to write it and ticks what it asks as it comes true, however you wrote it. Nothing is locked; hints and the answer are there when asked for ([how they work, and how to write one](docs/lessons.md)) |

## Limits

What is known, said plainly:

- **It is not TeX.** The engine reads the LaTeX that notes are written in:
  text and its structure, theorems, lists, tables, references, a list of
  references, commands and environments of your own, and the mathematics that
  KaTeX typesets. It does not run packages. A TikZ picture is shown as its
  source, a `.bib` file is not read, and a note is one file (`\input` is
  ignored). What it does not know it says, at the place. A note is saved as
  the `.tex` you wrote, so a full TeX can take it from there.
- **A few names are drawn here that LaTeX does not define** (`\R`, `\N`, `\Z`,
  for the sets of numbers). Define them yourself in a note that is to be
  compiled elsewhere too.
- **Images** are those a note names by a web address
  (`\includegraphics{https://…}`); a file cannot be attached to a note. Such an
  image is fetched from its server when the note is shown. Settings → Preview →
  Load web images turns that off.
- **What you write is kept in this browser**, on this device: notes, settings
  and what you did in the lessons. Clearing the site's data clears them, so
  export what matters (the menu of a note has “Download all notes”).
- **Hebrew** in a note is set in Frank Ruhl Libre, which comes with the page
  (19 kB, fetched when a note has Hebrew in it and not otherwise), so a note
  looks the same on every computer; Settings → Preview → Hebrew font has the
  computer's own instead. The face has no cantillation marks: a letter that
  carries one is set in a font of the computer. The source beside the note is
  set in a font the computer has, as its Latin is, and so is any other script
  written from the right.
- **Browsers.** Developed in Chromium (Chrome and Edge, on Windows, and on
  Linux in CI). Firefox and Safari use nothing that is known to be missing
  there, but neither has been tried, and neither have macOS, a phone itself
  or a screen reader itself.

## Architecture

```
index.html          app shell
src/                browser code - plain ES modules, no framework, no bundler (docs/frontend.md)
  core/             dom helpers, utilities, settings store and schema
  engine/           the worker that runs Python, and the client that talks to it
  editor/           LaTeX language, pairing, suggestions and reflexes, the CodeMirror wrapper
  preview/          rendering the compiled note: block diffing, KaTeX, source mapping
  notes/            the notes: storage, the library in memory, notes as files
  lessons/          the course, what is solved, what a lesson asks, examples that can be changed
  app/              live compilation, import / export, commands and their keys, the palette's pages, themes
  ui/               application frame and widgets, the settings dialog, the palette
  boot.js           puts the chosen theme on the page before it is drawn
styles/             design tokens, the themes (sets of token values), layout,
                    and document.css: the stylesheet of the typeset note
python/texnotes/    the engine - pure standard-library Python (docs/engine.md)
python/manifest.json  files the browser downloads into Pyodide's filesystem
lessons/            the lessons: one .tex file each, and the order they come in (docs/lessons.md)
assets/notes/       notes that ship with the app
vendor/             CodeMirror 6, KaTeX and the font of a note's Hebrew, pinned and rebuilt by `npm run vendor`
tests/python/       engine tests (run natively: no browser needed)
tests/js/           unit tests for the browser modules (node --test)
tests/e2e/          the engine on Pyodide, and the whole app in a real browser
tests/fixtures/     LaTeX notes used by the tests
tools/              dev server, static checks, site assembly, vendoring
```

The app is a static site: what is in the repository is what the browser runs.
The engine is written so the same files run under ordinary CPython (for fast
tests) and under Pyodide (in a Web Worker, so the UI never blocks).

## Develop

Requirements: Python 3.10+ and Node 22+ (Node is only used for tests and tools).

```sh
python tools/serve.py          # http://localhost:8000
npm test                       # static checks + Python tests + JS tests

npm run setup:e2e              # once: Pyodide for Node and a browser driver, into tests/e2e/
npm run test:wasm              # the Python tests again, on Pyodide
npm run test:e2e               # the app in your installed Chrome or Edge
```

Any static file server works, but `tools/serve.py` pins the MIME types module
scripts need (on Windows `python -m http.server` may serve `.js` as text/plain).

## Deploy

Every push to `main` runs the test suite and, if it passes, publishes the site
to GitHub Pages (`.github/workflows/deploy.yml`). `tools/build-site.mjs`
assembles the published folder and stamps it with the deployed commit.

See [CONTRIBUTING.md](CONTRIBUTING.md) for the workflow used in this repository.
