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
| `src/app/` | Live compilation, import and export, the commands that menus and keys run, [the themes](#themes) and how they are put on the page |
| `src/ui/` | The frame around it all: top bar, sidebar, panes, splitter, status bar, and the menus, dialogs, messages and [the settings](#the-dialog) |
| `src/app.js` | Wires the above together. `src/main.js` only starts it and reports a failure to start; `src/boot.js` runs before either, [for the theme](#themes) |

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

## Text written from the right

The engine says which way the note and each of its blocks is written
([engine.md](engine.md#languages-and-directions)). The page does the rest.

**The note.** The preview puts the note's direction on its page and its
language on its text (`dir` on `.page`, `lang` on `.doc`).
`styles/document.css` is written in logical properties
(`padding-inline-start`, `border-inline-start`, `margin-inline-start`), so
the rule beside a theorem, the indent of a list and the margin of a quotation
are on the side where the lines begin, in either direction, without a second
stylesheet. The number of an equation stands where the line ends, which is
the left in a note written from the right; `preview.equationNumbers` moves it
to where the line begins.

**What is too wide for its line.** A formula or a box that cannot be broken
sticks out where its line ends. In a line from the left that is the right,
and the pane scrolls to it. A line from the right ends on the left, where the
pane begins, and nothing scrolls to before its beginning: the formula would
be cut off for good. (The pane cannot simply be turned round: its scrollbar
would change sides with the note, and a Hebrew paragraph of an English note
would be no better off.) So a block of lines from the right that holds
something too wide for it is scrolled by itself. `Preview#fit` finds those
blocks (`scrollWidth > clientWidth`, in a block whose direction is `rtl`) and
gives them the class `wide`, after every change of the note, when its
formulas are typeset, when its fonts arrive and when the pane changes size;
`document.css` makes a `.wide` block scroll sideways. Only those blocks are
touched, because a block that scrolls cuts off whatever hangs out of it,
above and below as well, and that is not to happen to every paragraph of a
note in Hebrew. A marked block is not moved up or down either: the foot of a
tall formula hangs below the last line of many a paragraph, and a selection
dragged past the edge would scroll to it. Blocks written from the left are
left as they always were, in either kind of note.

The measuring is done in the frame in which the width changed, where that
can be known beforehand (the window is resized, a pane beside this one is
shown or hidden); the observer of the note's own size speaks after a frame
has been measured, and a block it reports is marked in the next one. A
block that is typed in is built again with every result: if it was scrolled
sideways, the one that takes its place is scrolled as far once it is marked
(`Preview#keepScroll`), so a reader at the far end of a long formula is not
thrown back to its beginning at every pause.

The label of a list item (`\item[…]`) is a line of its own beside the text
of the item. It is as wide as what it says, but leaves the text seven ems:
a label that would not is marked and scrolled in the same way, in either
direction, since it has no room to stick out into.

**The source.** Left to itself, the browser orders a line by its letters
alone. In a line of Hebrew the backslash of `\textbf` lands behind the name,
the last brace of `\ref{thm:main}` in front of the command, and `$[a,b)$`
comes out as `(a,b]$`. `src/editor/direction.js` tells the editor, line by
line, which way the line is written (from the right if most of the letters
of its own words are: commands, keys and formulas are not words), and which
parts of it keep their order from the left whatever is around them (a
formula, and a command with those of its arguments that hold no such
letter). The second holds in a line written from the left as well: a formula
between two Hebrew words of an English sentence would be turned with them. In
a line from the right, a part that stands between two words from the left is
one piece with them: `(Theorem \ref{thm:main} below)` is a single stretch
from the left, which is how the browser shows it in any case. The editor has
to be told, because it does not work that out for itself: given the command
alone it takes the three pieces in the order of the text, and the cursor then
goes through them the wrong way. A part at either end of such words belongs
to neither side and stays a piece of its own.

What is selected is painted by the editor, and Home and End are the editor's:
both are right in a line written both ways only with the two corrections of
the editor's code that *Third-party code* below describes. One limit is
CodeMirror's own: a line of more than 4,096 characters is treated as written
one way, so in such a line a selection among Hebrew words is painted as if
they were English ones.

A line that is commented out reads as it did before, since what follows its
`%` is laid out as the line it would be, and what follows a `%` in that as
well: one after the other, however many there are (an address with `%20` in
it has thousands). Each such line is read by itself, though: a formula that
began in the comment of the line above is not known to be one, and neither
is one that runs over several lines of a `comment` environment. (The other
choice, to read comments on from line to line, would let one `$` in a
remark about a price turn every commented line below it into a formula.)
A line without a letter written from
the right is left as it was, so a note in English costs one test for each
line shown. `editor.direction` puts every line on one side for those who
want that. `layoutOf()` is the reading and `decorate()` what the editor is
told; neither needs an editor, and the tests use them as they are.

Of a line too long to be shown whole the editor draws pieces, and names each
as a range of its own: such a line is laid out once, not once for each piece
(which told the editor every part twice, and it stopped asking). One limit
remains with `editor.wordWrap` off and a line longer than the pane: lines
from the left begin at the left end of what can be scrolled and lines from
the right at its right end, so the two kinds are not in sight together.

**Fonts.** Computer Modern has no Hebrew, and neither have the fixed-width
fonts of most systems. The font lists therefore end in two families of the
page's own, "Lemma Hebrew Book" for the note and "Lemma Hebrew Plain" for the
source, declared in `styles/tokens.css` from `local()` sources with a
`unicode-range` of Hebrew: the first installed font that is sure to have the
letters is used for them, and the Latin beside them keeps its own font.
Nothing is downloaded, so what Hebrew looks like depends on the fonts the
computer has.

**The interface** is in English, and written from the left. What it shows of
a note is written the note's way: its name in the list and the line a search
found (`dir="auto"`), and its outline. A name inside a sentence of the
interface is isolated (`isolate()` in `src/core/util.js`), so that the
question mark of "Delete “…” for good?" stays at the end of the question.
Search does not tell apart what most people do not type: capitals, and the
points of Hebrew and Arabic.

The settings are `document.language` and `document.direction` (passed to the
engine as its options), `editor.direction` and `preview.equationNumbers`.
"Open the example in Hebrew", in the notes menu, opens
`assets/notes/hebrew.tex`.

## Notes

A note is one record in the browser's IndexedDB (database `lemma`, store
`notes`):

```
{ id, rev, title, name, text, created, updated, pinned, trashed, keep, untitled, conflict }
```

`title` is what the engine calls the note (its `\title`, else its first
heading, else its first words): it follows the text and nobody types it.
`name` is the file a note was imported from, shown until the engine has read
the note (`untitled`). `trashed` is when the note was thrown away, or null,
and `keep` how many days the trash kept things at that moment. A note leaves
the trash when it has been there longer than that *and* longer than the trash
keeps things now: a shorter time (a new choice, settings put back to their
defaults, a settings file from elsewhere) counts for what is thrown away from
then on, and deletes nothing early. A note that was thrown away before `keep`
was written down is given the time there is when it is first read.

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
| `Mod-,` | Settings |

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
limits, and the label and description the settings dialog shows. The store
(`settings.js`) validates against it, keeps only what differs from the
defaults in `localStorage`, and notifies watchers. Nothing else in the app
reads `localStorage` for configuration, and nothing hard-codes a default.
`document.*` settings are passed to the engine as its options; a test checks
that every one of them is an option the engine reads.

| Type | A valid value |
|---|---|
| `boolean` | on or off |
| `number` | a number, held to `min` and `max` and rounded to whole if `integer` |
| `select` | one of `options` |
| `string`, `text` | text; `text` is several lines |
| `color` | `#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`, or empty for "the theme's own" |
| `object` | a table of `"name": "value"` pairs: text values only, 2000 rows at most, a name of 200 characters and a value of 2000. The same rows in another order are the same table |

A setting may add a `check(value)` of its own, which answers what is wrong
with a value of the right type. `settings.problem(key, value)` gives that
sentence to whoever wants to show it; `set()` refuses the value and keeps the
old one. A colour is hex and nothing else on purpose: it ends up in a custom
property of the page, and a hex colour cannot be anything but a colour.

A setting may also say `asks(value, previous)`: why a change to this value
should not be made unasked. Two do, the ones that decide what the page
downloads: where the Python runtime comes from (`engine.pyodideUrl`, which is
also held to `https://`, or `http://` on this computer) and whether a note
may fetch pictures from the web (`preview.remoteImages`, when it is switched
on). The store does not act on it: whoever types an address into its field
has decided. It is for values that somebody else wrote, which the dialog
takes from a file or from pasted text (below).

For many values at once the store checks everything before it changes
anything. `problems(object)` lists `[key, why]` for what cannot be set and
`changes(object, { merge, except })` lists `[key, value, previous]` for what
would change; `replaceOverrides` and `mergeOverrides` then do it. Replacing
puts back to its default what the object does not name; merging leaves it.

A write that the browser refuses (storage full, or closed to the page) is not
an error to whoever set the value: it holds until the page is closed.
`settings.kept` says whether the last write was stored, and `onKept(handler)`
reports when that changes, so that it is said once and not at every key.

### The dialog

`src/ui/settings-dialog.js` draws the schema: a category is a heading, a
section a group under it, a setting a row with its name, its explanation and
a control chosen by its type (a switch, a number field with a slider where
sliding can reach every value, a list of choices, a field, a text area, a
colour well with its hex beside it, a table). Three settings have a control
of their own, named by `control` in the schema: the theme gallery, the table
of single colours, and tables in general. A new setting needs a line in the
schema and nothing here.

What the dialog works out from the schema without a page is in
`src/app/settings-view.js` and tested there: the grouping, what a search
finds (every word must be in the name, the explanation, the key, the category
or one of the choices), how a value reads, and settings as a file.

- A change applies as it is made. There is no Save button and nothing to
  cancel: every row that differs from its default is marked, and has a button
  that puts it back. So has each category, and the whole.
- A number is taken when the field is left or Enter is pressed, not while it
  is typed: on the way to `120` there is `1`, and that is a font size too.
  What is refused is said under the row, and the field shows the value that
  stands.
- "Only what was changed" shows the rows that differ from the defaults, and
  how many there are. A row that is put back while it is on screen stays
  until the list is asked for again (the box is ticked again, a search is
  typed): a slider that passes its default on the way would otherwise go
  from under the pointer, and take the focus with it.
- A category's "Defaults" puts back the rows that are in sight: under a
  search that is what the search shows, and the button says so. Whatever is
  put back (a row, a category, everything) can be taken back with Undo.
- What the dialog has to say that is not about one row (what was put back,
  what a file changed, why it was refused, that the browser would not store
  the settings) it says in a line above its foot. Not in a toast: the dialog
  is modal, and what is drawn behind it can neither be read for certain nor
  reached. The line holds two live regions that are there from the start,
  `role="status"` and, for what went wrong, `role="alert"`.
- "As JSON" shows the same overrides as text, to read, edit or paste. Apply
  is all or nothing: with one key that is unknown or one value that cannot
  be, nothing changes, every such line is listed with its reason, and the
  text stays as it was typed. Text that somebody has written in is not
  written over when a setting changes meanwhile; a line says that it did,
  with a button to read the settings again.
- "Export" downloads the overrides as `lemma-settings-<date>.json`. "Import"
  sets what the file names and nothing else: a file that holds three colours
  changes three colours. What it could not take is named, with the reason.
- Neither Import nor Apply changes a setting that `asks` without a question.
  The question shows the value in full (an address is judged by reading it),
  says why it matters, and has "leave it as it is" as the answer at hand.
  After a no, Import takes the rest of the file; Apply applies nothing.
- A file of settings that is dropped on the window is not made a note: it is
  left out, with a word on where it belongs. While a dialog is open the
  window takes no drops at all.
- The list is a single scrolling column and the categories are places in it,
  so a search runs over everything at once. A category's button takes the
  keys there too: the heading gets the focus, as after a link into a page.

A table is edited in place: its rows are patched, not redrawn, because a
redraw would take the colour well away from under the pointer that is
dragging in it, and the focus out of the field that is being typed in. (That
is also why the order of rows is not part of a table: JavaScript lists a name
made of digits first, wherever it was typed.) What is on screen is what was
typed; what is set is every row that can be. A row that cannot (no name yet,
a name that a row above it has, a colour that is not one, more than a row
holds) stays as typed, marked, with the reason under the table, and is left
out until it is put right. A row that is set and does nothing (a shortcut of
one character) is marked in the same way. Nothing is dropped silently, and a
row that waits does not hold back the others.

A row of the colour table that is given another colour to replace starts
again from what the theme has for that one: the black that was chosen for the
background is not a colour for the text because the text was named. Colours
are solid (`#rrggbb`), since text on a background that is half there has a
contrast nobody can promise. The exceptions are the three that are laid over
other things (`selection`, `grid`, `grid-major`), and those stay as thin as
they were when another colour is chosen for them in the well.

### Themes

A theme is a set of values for the design tokens of `styles/tokens.css`,
declared for `[data-theme="…"]` (Chalkboard in `tokens.css`, the rest in
`styles/themes.css`). The root element names the theme that is on. Because
the declarations hang on the attribute and not on the root, any element that
names a theme is drawn in it: that is how each card of the theme gallery
shows its own theme, whichever is on.

| Theme | | Paper |
|---|---|---|
| Chalkboard | dark; chalk on green slate. The default | squares |
| Blueprint | dark; white lines on drafting blue | squares |
| Graph paper | light; an exercise book | squares |
| Manuscript | light; brown ink on parchment | none |
| Monokai | dark; the editor palette | none |
| Midnight | dark; near black | dots |
| Daylight | light; black on white | none |

"Match the system" (`appearance.theme: auto`) is the theme chosen for the day
while the system is light and the one chosen for the night while it is dark,
and follows the system when it changes.

`src/app/themes.js` says what the application has to know about a theme
besides its colours: its name, whether it is dark (the editor and the
browser's own controls ask), and its paper. `src/app/appearance.js` puts all
of it on the root element:

| On the root | From |
|---|---|
| `data-theme` | `appearance.theme`, or the system |
| `data-pattern` | `appearance.pattern`, or the theme's paper: `squares`, `dots`, `none` |
| `data-motion="reduced"` | `appearance.motion` |
| `--accent`, `--accent-ink`, `--doc-accent` | `appearance.accent`, or `accent` among the single colours; the ink is black or white, whichever reads better on it, unless an ink was chosen too |
| `--<token>` | each row of `appearance.colors` |
| `--ui-size`, `--font-ui` | `appearance.uiFontSize`, `appearance.uiFont` |

**Sizes.** `--u` is the chosen size of the interface's text over the 13 px
the interface was drawn for, and every font size of the interface is a
multiple of it (`calc(var(--u) * 12)`): in the stylesheets, and in what the
editor draws around the text (`src/editor/theme.js`: the suggestions, the
search, what a mark says). `tests/js/styles.test.js` reads them and fails on
a size written in pixels. Three are fixed on purpose, and listed there: the
name in the top bar and the two miniature pages inside a theme's card are
drawn, not read.

The note takes its colours from the same tokens (`--paper`, `--ink`,
`--doc-*`), which cross into its shadow root as custom properties do, so a
theme is the interface, the source and the note at once. On paper there is no
theme: `styles/print.css` prints black on white.

**Contrast.** `tests/js/themes.test.js` reads the two stylesheets and holds
every theme to the same rule: text at 7 : 1 on every background it stands
on; dim text, the accents, the state colours and every colour of the source
at 4.5 : 1; faint text at 4.5 : 1 too, except on the raised background, where
3.8 is accepted; the note's ink at 7 : 1 on its paper. The one exception is
written into the test: Monokai's pink is the published `#f92672`, which
reaches 3.3 to 4.4 : 1 on Monokai's backgrounds, and a Monokai without that
pink would not be Monokai. A theme that is added is held to all of this
without a line of test: the test reads the stylesheets, and fails if a theme
is in the list but not in a stylesheet, or lacks a token the others have.
Where text is laid on a tint of the accent (a word that was searched for, in
the dialog; the bracket that matches, in the source) the test works out the
tint and holds the text to 4.5 : 1 on it.

An accent of one's own is one colour for every theme, so the test cannot
vouch for it. Where it comes close to the background or to the paper of the
theme that is on (under 3 : 1), its row says so, and sets it all the same.

**Before the first paint.** The application is a module and starts after the
page is drawn. `src/boot.js` is a small classic script that `index.html`
loads in the head, ahead of the stylesheets: it reads the stored settings and
puts the theme, and any single colours, on the root, so a light theme does
not open with a dark flash. It repeats in small what `appearance.js` does; a
test runs both on the same settings and compares. It is a file, not an inline
script, because the page's content security policy allows no inline script.

### Motion

`appearance.motion: reduced` does what the system's "reduce motion" does, for
those who want it here only. Animations are cut to nothing rather than
removed, so that what waits for one to end still gets its turn. Transitions
are removed: one that is merely very short still starts from the old value,
and code that measures the page right after a change would measure what it
was. The note has the rule again in its own stylesheet, since nothing outside
a shadow root selects into it.

Two things stay, because neither is motion. A note that is being compiled
again dims only if that takes longer than 90 ms; the wait is kept (as a
transition of no duration, with a delay), or the note would blink at every
key. And the place a jump leads to is still marked: for as long as it would
have glowed, and then not, with no fading between.

### Several tabs

Every tab reads the same storage. When another tab stores its settings, the
`storage` event has this one take them (`settings.reload()`), so a theme
chosen in one tab is the theme of all, and the tab that saves next does not
write the old value back. A reload announces changes like any other, and
never saves: two tabs cannot send each other round in circles.

A tab only hears of changes that are made while it listens. So it listens
from the first moment, before the notes are opened: a change that came while
it was starting would otherwise be missed, and undone by the first thing it
stores. And it takes what is stored whenever it comes back: into view
(`visibilitychange`), or out of the browser's store of pages that it may show
again (`pageshow`), where no event reached it. While the browser refuses this
tab's own writes, what is stored is older than what is set here, and is left.

Settings marked `window: true` in the schema are left out of this: the layout
(which panes show, the split, the sidebar and its width) says how this window
is arranged just now, and each window keeps its own. A new tab starts from
whichever was stored last.

## Security

The page's Content-Security-Policy (in `index.html`) allows scripts, styles
and fonts from the site itself only, and `connect-src 'self'`. The Python
runtime is fetched by the worker. Notes are data, never code:

* the engine escapes text and whitelists URLs (`tests/python/test_safety.py`);
* KaTeX's `trust` allows nothing but the one class the renderer itself uses,
  so `\href`, `\includegraphics`, `\htmlId` and friends produce no markup
  (`tests/js/math.test.js`);
* images a note links to are loaded without a referrer, and can be turned off;
* what decides which code and which pictures are downloaded cannot be changed
  by a settings file or by pasted text without a question that shows the
  value (`asks` in the schema), and the address of the Python runtime has to
  be `https://`, or on this computer.

## Third-party code

`vendor/` holds CodeMirror 6 (one ES-module bundle, plus the Vim and Emacs
keymaps loaded on demand) and KaTeX with its fonts. The versions are pinned in
`tools/vendor/package.json`, and `npm run vendor` rebuilds the folder from
them, including `vendor/THIRD-PARTY-LICENSES.md`. Nothing is fetched from a
CDN at run time except the Python runtime.

A bundle is made from each package as it is published, with one kind of
exception: where a published file would not work once it is bundled, or does
something wrong that the app cannot get around, the bundle is made from a
corrected copy of that file. The corrections are listed
in `tools/vendor.mjs` (`CORRECTIONS`) and repeated in `vendor/README.md`; each
is written for one version of one package, and the build stops if that version
or the text it corrects has changed. There are three.

- **The Emacs keys.** The Emacs keymap marks the two calls that fill its
  table of keys as free of side effects, so a bundler drops them and the
  keymap is left without a single key. The marks are taken off.
- **A selection in a line that is written both ways.** CodeMirror paints a
  selection itself (the browser's own is hidden), and reckons where the
  selected text stands from the two ends of each piece of a line that is
  written one way. In a line with Hebrew and a formula in it the reckoning
  fails. It stops at the first piece that begins behind the selection, as if
  the pieces came in the order of the text; they come in the order of the
  screen, and Hebrew words with a number or a formula among them come last
  piece first. It has the space at which a row is broken stand where the
  browser does not put it, so a Hebrew word at the end of a broken row was
  not painted. And a selection that goes on into the next line is extended
  to the sides by the direction of the editor, not of the line: one that
  ended where a line of Hebrew begins (a line above it, selected whole)
  painted the whole of that line. In such a line the browser is now asked
  where the selected text of a row stands (`rowRects`, added to the file),
  and the sides are those of the line the selection is in.
- **The ends of a row.** Where long lines are wrapped, CodeMirror takes the
  positions at the two edges of a row on the screen for the two ends of the
  row in the text. In a row that begins or ends with a part written the
  other way they are not: a line of Hebrew that ends with a formula ends, on
  the screen, where the formula begins. End went there and not to the end of
  the line, Home stopped behind an `\item` that begins a line of Hebrew, and
  a selection that reached such a part was painted without it. In such a
  line the ends of a row are looked for by where the text stands (`rowInText`,
  added to the file: what comes before the row is above it, what comes after
  is below), for the keys and for the selection.

The last two are not about bundling. They are here because the app cannot
get around them: the painter and the motion of the cursor are not parts an
extension can replace, and without them a note in Hebrew cannot be selected
in with any confidence. Both leave a line from the left that is written from
the left to the code as it was published (the same rectangles, the same
places for Home and End: compared over some 1,200 selections), and
`tests/e2e/browser.mjs` selects text of the other kinds and presses the keys.
They are written to be given back: each is what a report to CodeMirror would
say. One thing follows for the app's own theme: a line has the same padding
on its two sides whichever way it is written, because the painter takes the
sides of all lines from the first line it finds.

`npm run vendor -- --workdir <dir> --no-install` builds from the packages that
are installed in `<dir>` already, after checking that they are the pinned
versions, and fetches nothing.

## Tests

| Command | What it runs |
|---|---|
| `npm run check` | Syntax of every module, that every imported or linked file exists, the engine manifest, one Pyodide version everywhere |
| `npm run test:js` | Unit tests in Node. The CodeMirror bundle and KaTeX need no DOM, so the language, the pairing rules, the reflexes, the diffing and the math renderer are tested directly. The stylesheets are read as text: the contrast of every theme, and that no size of the interface is fixed. Some tests run the Python engine: they feed its formulas to KaTeX, and choose from its real answers what the editor would insert. What the editor is told about lines of Hebrew is asked for as it is, with any pieces of the note in sight. The library is tested as several tabs on one store, with writes that fail and pages that close before, during and after a write, and against a model: two thousand random histories of several tabs, none of which may lose text |
| `npm run test:py` | The engine's tests on the installed Python |
| `npm run test:wasm` | The engine's tests again, on Pyodide in Node |
| `npm run test:e2e` | The app in the installed Chrome or Edge: boot, typeset, type, mark problems, jump, resize, suggestions taken with the keyboard, reflexes, hover help, reload, narrow screen, engine failure and recovery; notes made, found, thrown away, exported and imported, two tabs on one note (and one that deletes what the other is writing), a page that closes, print; every setting listed, searched, changed, put back and taken back again, themes chosen and there before the application starts, tables with rows that cannot be, settings as JSON and as a file (with the question a file has to pass), a second tab that follows; the keys of Emacs and of Vim; a note in Hebrew set from the right with the names Hebrew has for things, its source with commands and formulas in order inside a Hebrew line (and inside a comment, an English line, and a line too long to be shown whole), selections painted letter for letter and Home and End in lines written both ways and in rows broken inside a sentence of the other language, and the same note on a narrow screen, where nothing may be painted to the left of the pane and a formula too wide for its line has to be within reach. It serves the site under `/ClientSideLatexNotes/` as GitHub Pages does, and fails on any console error or any request to another server |

The last two need `npm run setup:e2e` once (it installs `pyodide` and
`playwright-core` into `tests/e2e/`; the app itself has no dependencies to
install).
