# The browser side

Everything under `src/` is plain ES modules that the browser loads as they
are. This page explains how the pieces fit together and why they are shaped
the way they are. The engine has [its own page](engine.md).

```
        keystroke
            │
   ┌────────▼────────┐  snapshot (text + id)   ┌──────────────────┐
   │ editor          ├────────────────────────▶│ LiveCompiler     │
   │ CodeMirror 6    │◀─ diagnostics, jump ────│ debounce, newest │
   └────────▲────────┘                         │ version wins     │
            │ cursor                           └───────┬──────────┘
            │                                          │ call('compile_note')
   ┌────────┴────────┐   blocks, diagnostics   ┌───────▼──────────┐
   │ preview         │◀────────────────────────│ EngineClient     │
   │ shadow root     │                         │  ⇅ postMessage   │
   │ KaTeX per block │                         │ worker: Pyodide  │
   └─────────────────┘                         │  + texnotes      │
                                               └──────────────────┘
```

| Folder | What is in it |
|---|---|
| `src/core/` | DOM helpers, utilities, an event emitter, the settings store and its schema |
| `src/engine/` | The worker that runs Python, and the client that talks to it |
| `src/editor/` | The LaTeX language for CodeMirror, pairing of `$…$` and `\(…\)`, [suggestions and reflexes](#suggestions-and-reflexes), the editor wrapper |
| `src/preview/` | Rendering of the compiled note: block diffing, KaTeX, source ↔ preview mapping |
| `src/app/` | Live compilation and the saved draft |
| `src/ui/` | The frame around it all: top bar, panes, splitter, status bar |
| `src/app.js` | Wires the above together. `src/main.js` only starts it and reports a failure to start |

## The engine in a worker

`src/engine/worker.js` is a module worker. On `boot` it imports Pyodide from
`engine.pyodideUrl` (the jsDelivr CDN by default), reads
`python/manifest.json`, writes the engine's files into Pyodide's file system
and imports `texnotes.api`. After that it answers `call` messages: a function
name and JSON-friendly arguments in, a string out. Python never touches the
DOM and the page never touches Python objects, so nothing has to be kept alive
or freed across the boundary.

`src/engine/client.js` wraps the worker in promises:

* **One call at a time, most urgent first.** Calls carry a `priority`.
* **The newest version wins.** Calls can carry a `key`; a queued call with the
  same key as a newer one resolves to the `SUPERSEDED` symbol instead of
  running. Holding a key down queues one compilation, not thirty.
* **Nothing runs before boot**, and a failed boot rejects everything queued.
* **No call is waited for for ever.** A running call cannot be interrupted
  (Python has the worker's only thread), so one that takes longer than the
  `engine.timeout` setting (30 s by default, 0 to switch it off) is given up
  on by ending the worker. It and everything queued behind it are rejected,
  the status becomes `error`, and the app offers to restart the engine.
  Starting the engine is exempt: how long the download takes is up to the
  connection. `start()` can be called again at any time, to retry or to
  restart with another runtime URL.

The first visit downloads about 6 MB of Python runtime; later visits start
from the browser's HTTP cache in about a second.

## Suggestions and reflexes

What can be typed at the cursor is the engine's to say
([Completion](engine.md#completion)): it reads the note, so it knows whether
the cursor is in a formula, which environments are open, and which macros,
labels and citation keys the note has. `src/editor/completion.js` asks it and
shows the answer.

* **The tables are fetched once.** `knowledge()` is about 1,000 entries that
  never change; they become ready-made options. An answer of `complete()`
  only says which part applies and adds what the note itself defines, so a
  keystroke moves a few hundred bytes, not the tables.
* **The engine is asked only where it has something to say.** A cheap look at
  the line (`worthAsking`) lets a command being typed through, and an
  argument only if the tables say it is chosen from a list: `\ref{` asks,
  `\textbf{` does not. `openArgument` reads the line the way the engine's
  `argument_at` does, and both are tested on the same cases.
* **One answer serves a whole word.** An answer says what may be typed on
  (`validFor`) before it has to be asked for again; CodeMirror filters and
  ranks in between. Order is the engine's `rank` plus how often the note
  already uses the command.
* **A suggestion shows what it is.** Symbols are typeset beside their
  commands by the preview's own math renderer, so a macro of the note looks
  as it will in the note; the panel beside the list and the hover tooltip
  (`describe()`) show a label's formula, a macro's definition, a colour.
* **Choosing does the obvious thing.** A command comes with its arguments as
  places to fill in; `\ref`, `\begin` and their like open the next list at
  once. An environment comes whole, at the depth it is begun at, unless it
  has an `\end` already: then only its name changes, in its `\end` too where
  there is no doubt whose `\end` that is. A label replaces the name the
  cursor is in and steps out of the braces. What follows the cursor counts
  as the rest of an old name only if that name is closed: `\ref{` typed in
  front of a word leaves the word alone (`nameEnd`).
* **The keys do nothing surprising.** Enter and Tab take the selected
  suggestion (`completion.acceptKey`), except where that would add nothing:
  with a command typed in full, Enter is the line break it would be without
  a list and Tab goes on to the next place of the template; in a name or a
  value that is complete, both leave the braces. The engine also names the
  commands it understands without suggesting them (`knowledge().known`:
  `\indent`, `\vfill`, the old font switches), so that Enter after `\indent`
  is not spent on `\noindent`. A command that is defined nowhere is another
  matter: there Enter takes the first suggestion, as it does in any editor.

### Templates

`snippets.js` puts in text that has places to fill in:
`\frac{${1:numerator}}{${2:denominator}}`. Tab goes to the next place,
Shift-Tab back, Escape forgets them, and a click in another place goes
there. Places with the same number are filled in together, and after the
last one Tab leaves the template.

It is our own, not CodeMirror's `snippet()`, for one reason: a template can
be put into a place of another. `\sqrt` chosen in the numerator of `\frac`
is filled in first, and Tab then goes on to the denominator. CodeMirror
keeps one template at a time and forgets the one around it. A place that is
typed over as a whole takes the places of what was put into it along, and a
cursor that leaves the place it is in ends the template.

The reflexes answer in the keystroke itself, so they are decided in the
editor, from the text:

| Module | What it does |
|---|---|
| `environments.js` | Enter after `\begin{name}` (and its arguments, and the `\label` that names it) writes the `\end{name}` that is missing. Enter at the end of an `\item` starts the next one; Enter again, on the item it started, takes that away and ends the list. A change to the name in `\begin{…}` is made in its `\end{…}` as well. |
| `shortcuts.js` | In a formula `->` becomes `\to`, `//` a fraction, and so on (the table is a setting). Backspace right afterwards gives back what was typed. A trigger that starts with a letter fires only as a word of its own. |
| `pairs.js` | A delimiter typed after `\left` gets its `\right`; a `\right` that is typed out all the same takes the place of the one that was given. |

All of them write text the user did not type, so each acts only where the
text leaves no doubt, and otherwise leaves the keystroke to the editor:

* An `\end` is the partner of a `\begin` beyond doubt (`surePartner`) only
  if nothing between the two is unpaired, no `\begin` of that name before
  the `\end` is open, and no `\end` of it after the `\begin` closes nothing.
  Only then is a name changed at both ends. `\end{aligned}` typed for the
  inner of two environments reads `\end{align}` on the way, and is not the
  end of the `\begin{align}` around it.
* Where the pairing is in doubt, the indentation decides whether a `\begin`
  has an `\end` of its own (`standsWith`): one that stands further left
  closes something around it. An environment that has its `\end` is never
  given a second one, by Enter or by the list.
* Only the empty `\item` that Enter itself started is taken away by the
  next Enter. One the writer typed is theirs, and after a line that leaves
  a group, a formula or an environment open, Enter starts no item at all.

Whether a position is in a formula is read by the editor's own tokenizer
(`mathAt`); `tests/fixtures/modes.json` holds it and the engine to the same
answers.

Every part of this is a setting (`completion.*`, and the reflexes under
`editor.*`), and each lives in its own compartment of the editor, so
switching one off or on takes effect in the open note.

## Positions: snapshots

A compilation takes time and the user keeps typing, so every position the
engine returns refers to text that may no longer be what the editor shows.
`editor.snapshot()` returns `{ id, text }` and from then on the editor
accumulates the changes made since. `mapPos(id, pos)` translates a position
in that snapshot to the document as it is now, `mapBack(id, pos)` goes the
other way (for the cursor), and `release(id)` forgets the snapshot. The
compiler keeps the snapshot of the result on screen until the next result
replaces it. Diagnostics, the click-to-source jump and the "block being
edited" marker all go through this mapping, which is why they stay on the
right text while a compilation is in flight.

## The preview

The engine returns the note as a list of independent HTML blocks.
`src/preview/preview.js` renders them into a **shadow root**: the note has its
own stylesheet (`styles/document.css`), its `id`s (targets of `\ref`) cannot
collide with the app's, and a note cannot restyle the app. Design tokens are
custom properties and inherit through the shadow boundary, so themes reach it.

* **Only what changed is touched.** `planUpdate` (in `plan.js`) matches new
  blocks to the ones on screen: equal prefix, equal suffix, then by content
  for blocks that only moved. A keystroke normally rebuilds one block.
* **Formulas are typeset in slices.** Each new block's formulas are queued,
  nearest to the cursor first, and typeset for a few milliseconds at a time,
  so a note with a thousand formulas appears at once and fills in.
  `MathRenderer` (`math.js`) caches by TeX source: recompiling a note re-runs
  KaTeX only for formulas whose source changed.
* **Half-typed input stays readable.** A command KaTeX does not know (`\alp`
  on the way to `\alpha`) is shown in place and the rest of the formula is
  typeset; a formula that cannot be parsed shows its source, underlined. While
  the cursor is in a block, its failures are drawn quietly.
* **Problems come from two places.** The engine reports structure; KaTeX
  reports what is wrong inside a formula. `preview.js` turns KaTeX's errors
  into the same diagnostic shape (`math-syntax`, `math-undefined`,
  `math-macro`), positioned in the source through each formula's `data-o`
  offset, and the app shows both lists together. A formula without an offset
  is a copy (a heading in the table of contents) and reports nothing. KaTeX
  places a problem it meets inside a macro in the text that defined the
  macro; `math.js` recognises that and blames the whole formula instead.
* **A note cannot make KaTeX work for ever.** KaTeX limits the lengths a
  formula may name (`maxSize`) and how often macros are expanded
  (`maxExpand`), but not how much an expansion produces, and
  `\def\a#1{\a{#1#1}}` doubles its argument every time. `math.js` therefore
  hands KaTeX each of the note's macros as a function that does the same
  expansion and counts the tokens: 20 000 per formula, then the formula fails
  with a message. `maxSize` bounds sizes, not places: `\hspace{-99em}` still
  moves a formula, though never out of the preview pane.
* **Preview → source.** A double click (configurable) finds the block, then
  the formula or the word that was clicked, and moves the editor there.
  **Source → preview.** The block the cursor is in is marked and kept in view.

### The note's stylesheet

`styles/document.css` styles what the engine emits, and has one rule about
itself: **no sibling combinators (`+`, `~`)**. With one in play the browser
re-styles every block of the note each time a block is inserted or removed,
which is what happens on every keystroke that splits or joins a paragraph. On
a note of 1 600 blocks that was the difference between 340 ms and 60 ms per
keystroke. "The paragraph after a heading" and the like are classes set by the
engine, and space between siblings comes from collapsing margins.

## Settings

`src/core/settings-schema.js` declares every option: key, type, default,
limits, and the label and description a settings screen shows. The store
(`settings.js`) validates against it, keeps only what differs from the
defaults in `localStorage`, and notifies watchers. Nothing else in the app
reads `localStorage` for configuration, and nothing hard-codes a default.
`document.*` settings are passed to the engine as its options; a test checks
that every one of them is an option the engine reads.

## Security

The page's Content-Security-Policy (in `index.html`) allows scripts, styles
and fonts from the site itself only, and `connect-src 'self'`. The Python
runtime is fetched by the worker. Notes are data, never code:

* the engine escapes text and whitelists URLs (`tests/python/test_safety.py`);
* KaTeX's `trust` allows nothing but the one class the renderer itself uses,
  so `\href`, `\includegraphics`, `\htmlId` and friends produce no markup
  (`tests/js/math.test.js`);
* images a note links to are loaded without a referrer, and can be turned off.

## Third-party code

`vendor/` holds CodeMirror 6 (one ES-module bundle, plus the Vim and Emacs
keymaps loaded on demand) and KaTeX with its fonts. The versions are pinned in
`tools/vendor/package.json`, and `npm run vendor` rebuilds the folder from
them, including `vendor/THIRD-PARTY-LICENSES.md`. Nothing is fetched from a
CDN at run time except the Python runtime.

## Tests

| Command | What it runs |
|---|---|
| `npm run check` | Syntax of every module, that every imported or linked file exists, the engine manifest, one Pyodide version everywhere |
| `npm run test:js` | Unit tests in Node. The CodeMirror bundle and KaTeX need no DOM, so the language, the pairing rules, the reflexes, the diffing and the math renderer are tested directly. Some tests run the Python engine: they feed its formulas to KaTeX, and choose from its real answers what the editor would insert |
| `npm run test:py` | The engine's tests on the installed Python |
| `npm run test:wasm` | The engine's tests again, on Pyodide in Node |
| `npm run test:e2e` | The app in the installed Chrome or Edge: boot, typeset, type, mark problems, jump, resize, suggestions taken with the keyboard, reflexes, hover help, reload, narrow screen, engine failure and recovery. It serves the site under `/ClientSideLatexNotes/` as GitHub Pages does, and fails on any console error or any request to another server |

The last two need `npm run setup:e2e` once (it installs `pyodide` and
`playwright-core` into `tests/e2e/`; the app itself has no dependencies to
install).
