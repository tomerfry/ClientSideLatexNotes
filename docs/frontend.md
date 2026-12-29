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
| `src/notes/` | [The notes](#notes): where they are stored, the library in memory, notes as files |
| `src/app/` | Live compilation, import and export, the commands that menus and keys run |
| `src/ui/` | The frame around it all: top bar, sidebar, panes, splitter, status bar, and the menus, dialogs and messages |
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

## Notes

A note is one record in the browser's IndexedDB (database `lemma`, store
`notes`):

```
{ id, rev, title, name, text, created, updated, pinned, trashed, untitled, conflict }
```

`title` is what the engine calls the note (its `\title`, else its first
heading, else its first words): it follows the text and nobody types it.
`name` is the file a note was imported from, shown until the engine has read
the note (`untitled`). `trashed` is when the note was thrown away, or null.

| Module | What it does |
|---|---|
| `src/notes/store.js` | Where the records are: IndexedDB, or a `Map` where the browser gives no storage (the status bar then says that nothing is kept). A write is one transaction, all or nothing. |
| `src/notes/library.js` | The notes in memory, and keeping them: listing, sorting, search, the trash, other tabs, a page that closes. |
| `src/notes/files.js` | Notes as files: what to call them, reading what was picked or dropped, handing one to the browser to save. |
| `src/app/transfer.js` | Import and export, and naming imported notes with the engine. |
| `src/app/commands.js` | What menus, buttons and keys run, each under a name. |
| `src/ui/sidebar.js`, `notes-panel.js`, `outline-panel.js` | The sidebar and its two panels. |
| `src/ui/menu.js`, `dialog.js`, `toast.js` | A menu, a question that waits for its answer, a message that goes away. |

**Everything is in memory.** Notes are text: a thousand of them are a few
megabytes. So listing, sorting and searching never wait for storage, and a
change is made in memory first and written `notes.saveDelay` milliseconds
after the last one (`flush()` writes at once: when the tab is hidden, and on
Ctrl-S). The status bar says "Saving…" or "Saved"; a write that fails says
why, and that the note should be downloaded.

**The app opens on a note, always.** `#/note/<id>` is the address of a note,
so Back and Forward move between the notes that were open, and a link opens
its note. Without one, the note this tab had open last is opened, else the
one changed last. The cursor and the scroll position of each note are kept
for the visit.

### Several tabs

All tabs write to one store, and a tab that writes says which notes on a
`BroadcastChannel`; a tab that hears it reads them again. Three rules keep
the tabs from undoing each other:

* **Only typing writes a note's text.** Pinning, naming, throwing away and
  putting back are *patches*: fields laid over whatever is stored by then, in
  one transaction. A tab that is behind cannot put old text back.
* **A note being typed in is not replaced under the cursor.** Every write
  gives a record a new `rev`, and says which `rev` it believes it replaces.
  Where the store has another, the text this tab never saw is written as a
  note of its own (`conflict`), by the same transaction, so there is no
  moment at which it is nowhere. The tab says so, and offers to show it.
* **A note is deleted as the tab that deletes it knows it.** A delete says
  which `rev` it believes it deletes too. Where the store has another, the
  note goes only if its text is the text that was shown where it was
  deleted. Text that another tab has written since stays (the write answers
  `spared`): the note comes back in the tab that deleted it, and where it
  was deleted out of the trash, the tab says that it was kept. A pin or a
  name from another tab does not keep a note.

So two tabs can lose each other's pin, never text. `tests/js/library.model.test.js`
holds the library to that: random histories of several tabs (typing, pins,
the trash, deletes, writes that are held or fail, pages that close in the
middle of a write), after each of which no text that was typed may be
missing, or be there twice. A history is decided by its seed, and
`LEMMA_MODEL_RUNS` and `LEMMA_MODEL_SEED` run more of them. What another tab wrote
into the open note reaches the editor through `editor.syncText`, which
changes only the part that differs, keeps the cursor, and is no step of this
tab's undo history.

### A page that closes

A write to IndexedDB takes a moment that a closing page may not have. On
`pagehide` the library first leaves what is unsaved in a *journal*: in
`localStorage`, which is written before the call returns. That is the notes
that wait to be written, and those whose write is on its way and may never
land. Each entry carries what the page knew the store to hold for its note
(the `rev` and a digest of the text, of what was stored and of what was on
its way), and the id a copy would get.

The next visit takes the journal back: as the note, if what is stored is
something the page knew, and as a note of its own otherwise. Where two
windows closed with text for one note, what was typed last is the note and
the other is kept beside it. An entry is dropped instead where its text has
been dealt with since by someone who saw it: written over by a tab that kept
it as a copy, or deleted in a tab that showed it. So the journal brings back
what was never stored, and not what was deliberately removed. Nothing is
ever written without looking at what it replaces.

### Files

A LaTeX file is read in the page (UTF-8, UTF-16 with a byte-order mark, and
Windows-1252 for what is older; a file with a zero byte is not text). All
notes go out as one zip archive, packed and unpacked by the engine
(`python/texnotes/archive.py`, see [the engine's page](engine.md#archives)):
every note as a `.tex` file that any LaTeX tool opens, and `lemma.json`
beside them with what a file cannot hold. A note whose text is here already
is not imported twice, so importing the same archive again changes nothing.
Files can also be dropped on the window. What came in is opened, unless the
person has typed or opened another note while it was read: then the message
offers to show it.

A file is called by its note: `fileStem()` in `files.js` and `file_stem()` in
`archive.py` make the same name, valid on every system, and
`tests/fixtures/filenames.json` holds the two to it. The rule spells out
which characters are spaces (JavaScript and Python do not agree on `\s`),
and takes out the marks that turn the direction of text: in a file's name
they can make it read as another name.

### Commands

`commands.register({ id, title, key, run })`: a menu entry, a button and a
key all run a command by its id, so an action is written once and a menu can
show the key beside it. Keys are written as CodeMirror writes them
(`Mod-Shift-f`). A keystroke that types a character is never a command:
AltGr with a letter is typing, which is why no command is bound to Alt and a
letter alone. A command's key is taken before the editor sees it, so it
means the same wherever the focus is. While a dialog or a menu waits for its
answer, the keys are theirs.

Which key was pressed is read as a person reads the keyboard (`keysOf()`):
by what is written on it. `Mod-z` is the key marked Z wherever a German or a
Dvorak keyboard has it, and whatever Caps Lock makes of the letter. A key
marked with no Latin letter (a Hebrew or a Russian keyboard) goes by its
place on a US keyboard, which is what those keyboards print beside the
letter, and what the editor does with its own keys. A sign goes by what the
key types without Shift, and then by its place: `Mod-\` is reachable on a
keyboard that has no key for `\` alone. What Option makes of a key on a Mac
is not the key.

| Key | Command |
|---|---|
| `Mod-Alt-n` | New note (`Mod-n` belongs to the browser) |
| `Mod-p` | Print, or save as PDF |
| `Mod-Shift-f` | Search the notes |
| `Mod-Shift-o` | Show the outline |
| `Mod-\` | Show or hide the sidebar |

### The sidebar

Two panels behind tabs: the notes (search, pinned first, an order to choose,
the trash) and the outline of the open note, which follows the cursor and
sets what stands under a heading further in. On a
screen up to 760 px wide the sidebar is a drawer over the workspace: it
opens when asked for and closes when something in it was chosen, so being
open is not a setting there.

### On paper

`styles/print.css` leaves only the note, black on white. Printing first
compiles what is written and typesets every formula (the preview normally
typesets in slices, nearest the cursor first).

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
| `npm run test:js` | Unit tests in Node. The CodeMirror bundle and KaTeX need no DOM, so the language, the pairing rules, the reflexes, the diffing and the math renderer are tested directly. Some tests run the Python engine: they feed its formulas to KaTeX, and choose from its real answers what the editor would insert. The library is tested as several tabs on one store, with writes that fail and pages that close before, during and after a write, and against a model: two thousand random histories of several tabs, none of which may lose text |
| `npm run test:py` | The engine's tests on the installed Python |
| `npm run test:wasm` | The engine's tests again, on Pyodide in Node |
| `npm run test:e2e` | The app in the installed Chrome or Edge: boot, typeset, type, mark problems, jump, resize, suggestions taken with the keyboard, reflexes, hover help, reload, narrow screen, engine failure and recovery; notes made, found, thrown away, exported and imported, two tabs on one note (and one that deletes what the other is writing), a page that closes, print. It serves the site under `/ClientSideLatexNotes/` as GitHub Pages does, and fails on any console error or any request to another server |

The last two need `npm run setup:e2e` once (it installs `pyodide` and
`playwright-core` into `tests/e2e/`; the app itself has no dependencies to
install).
