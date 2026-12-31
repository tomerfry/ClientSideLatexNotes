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
| `src/lessons/` | [The lessons](#lessons): the course, what is solved, what a lesson asks as a list to show, examples that can be changed |
| `src/app/` | Live compilation, import and export, [the commands](#commands-keys-and-the-palette) that menus, keys and the palette run, the table of keys, what the palette lists, [the themes](#themes) and how they are put on the page |
| `src/ui/` | The frame around it all: top bar, sidebar, panes, splitter, status bar, and the menus, dialogs, messages, [the palette](#the-palette) and [the settings](#the-dialog) |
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
* **A formula keeps what is written against it.** TeX ends a line at a space
  and nowhere else near a formula. A browser would end one on either side of
  a typeset formula, which is a box to it, whatever stands there: the full
  stop of `$x$.` could begin the next line, and a tie (`for~$x$`) did not
  hold. `glue.js` therefore puts a formula and what is written against it
  with no space between (a full stop, a bracket, `-th`, the word before a
  tie, another formula, the number of a footnote) into one element that does
  not break, `.tex-word`.
  Where the words themselves may part is a space, or any character of a
  script written without spaces, so a Chinese sentence is not made one word.
  Inside `.tex-word` the formula would not break either, where KaTeX lets a
  long one break after a relation or an operator: those places are marked
  again with `<wbr>`, once the formula is typeset; the stylesheet gives each
  `white-space: normal`, as the HTML standard's own does for a `wbr` in a
  `nobr`, since a browser may ask that of a `<wbr>`. Nothing is done inside
  `\mbox{...}` or the label of an item, which are one line already. The
  words a lesson says (`lessons/rich.js`) keep their formulas the same way.
  Measured on one sentence at 561 widths, the full stop began a line at 14
  of them before, and at none now; only Chromium was tried.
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

`\hfill` pushes apart what stands on either side of it on its line. The
engine writes such a line as a row (`.row`, a flex container) of its sides
(`.side`) with the fills between them, and the fills grow. A row ends where
the paragraph does and at `\\`, so the head of a sheet,
`Course \hfill Date \\ Name \hfill Term`, is two rows; a line without a fill
is written as it always was. Every piece of a flex row loses the space at
its ends, which is why a side is one element: when the paragraph itself was
the row, each word, formula and emphasised word was a piece of it, and
"Solve $x$ for real $x$." on a line with `\hfill` was written without its
spaces, and `\\` did not end the row. The indent of the paragraph belongs to
the side it begins with (`.row.first`). Two things are not TeX's: where a
side takes more than one line, what follows the fill is on a line of its
own, at the far margin; and a fill inside an emphasised or coloured group
does nothing, since it is not on a line of the paragraph.

The end-of-proof mark is a float at the end of the proof's last paragraph:
beside its last line where the line has room, under it where it has not.
The paragraph that holds the mark is a flow root (`:has(> .qed)`), so the
mark is inside it either way. Left to itself a mark under the last line hung
out below the proof and over what follows, and cut the first line of that
short where the line reached so far. It hung out at 31 of 501 widths after a
sentence, and at every width after a displayed formula or a list, where the
mark has a paragraph to itself.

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
fonts of most systems. The font lists therefore name families of the page's
own for it, declared in `styles/tokens.css` with a `unicode-range` of Hebrew:
each is used for Hebrew letters only, and the Latin beside them keeps its own
font.

The Hebrew of a note is set in "Lemma Hebrew", which is Frank Ruhl Libre
6.004 (SIL Open Font License): a book face, so that a note looks the same on
every computer. The file is the Hebrew part of it as Google Fonts serves it,
one font of 18,748 bytes that holds every weight from 300 to 900, so the bold
of a heading or of a theorem's name is the face's own and not the browser's
thickening of the regular letters. It has the letters and their points, the
maqaf, geresh and gershayim, the sheqel sign, and the letters written in one
piece. It has no cantillation marks: a letter that carries one is set, with
its marks, in a font of the computer. And it is upright only: where a note
asks for italics (the statement of a theorem, `\emph`), the browser slants
it. It is in
`vendor/fonts/frank-ruhl-libre/` beside its licence, and `tools/vendor.mjs`
names the address it was fetched from and its SHA-256 (*Third-party code*
below). The page neither links nor preloads it. A browser fetches a face
that has a `unicode-range` when it has a letter of the range to draw in that
family, and not before, so a visitor whose notes have no Hebrew is never sent
the file. `tests/e2e/browser.mjs` holds the page to that: the note a visitor
meets asks for no file of `vendor/fonts/`, and the example in Hebrew asks for
it once.

The range is therefore what is Hebrew and nothing else: the Hebrew block
(the letters with their points and marks, the maqaf, geresh and gershayim),
the letters written in one piece (U+FB1D to U+FB4F), and the sheqel sign.
Google's own rule for the same file names a few signs more that belong to no
script: U+0307 and U+0308 (a dot and two dots over a letter), U+200C to
U+2010 (the marks that join letters or turn a line round, and a hyphen) and
U+25CC (a circle for a mark to stand on). They are left out. KaTeX's text
font has none of them, so "Lemma Hebrew" would be the first family of the
list to claim them, and the file would be fetched for a note without a Hebrew
letter in it. Tried in Edge with that wider rule, a note in English asked for
the file because of a hyphen as a text pasted from a PDF may have it (U+2010
in "co-operate"), because of an accent written as a letter and a mark (an
`i` and U+0308 in "naive"), and because of a dotted circle; with the rule as
it is, none of the three does. The signs are drawn by the fonts that drew
them before.

Fetched that way alone, the file would arrive after the note: the note would
be drawn in the next font of the list, and again a moment later
(`font-display: swap`, since letters in another font are better than none
while a file is on its way). So the page asks for the face itself as soon as
a text with Hebrew is on its way to the engine: `hebrewAhead()` in
`src/preview/fonts.js`, which the live compiler calls with every text it
sends. On a visit that begins at a note in Hebrew the file is there while the
engine is still starting. A lesson is not compiled that way, and has the
stylesheet's fetch alone.

Behind that face in the list are two families made of the fonts the computer
has (`local()` sources, for which nothing is fetched): "Lemma Hebrew Book"
for the note and "Lemma Hebrew Plain" for the source, each the first
installed font that is sure to have the letters. The note is set in the first
while the file is on its way, or where it cannot be had, and altogether where
`preview.hebrewFont` is `system` ("One this computer has").
`src/app/appearance.js` then puts `--font-hebrew` on the root without the
page's face; no list names "Lemma Hebrew" any more, and the file is not asked
for. The property is on the root, not on the note, because the interface
shows words of a note in the note's font as well (the name of a theorem in
the outline).

A list of fonts of one's own (`preview.fontFamily`) names its fonts and says
nothing of Hebrew. `noteFonts()` puts `var(--font-hebrew)` into it: before
the `serif` it ends with, or at its end if it ends with no kind of font at
all. The fonts the list names come first, so Hebrew is set in one of them
that has it. A list that ends with another kind (`sans-serif`, `monospace`)
is left as it is written, since the note's Hebrew face is a book face. Words
inside a formula (`\text{…}`) are set in the note's Hebrew face too.

The source has no font of the page's. Its Latin is set in a font of the
computer (`--font-mono` is a list of installed ones), every system has a
plain Hebrew face, and a book face would stand among the code as a stranger.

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

## Commands, keys and the palette

### Commands

Everything the application can be told to do is a command with a name. A menu
entry, a button, a key and the palette all run it by its id, so an action is
written once, and a menu can show the key beside it.

`src/app/command-list.js` is the list (`COMMANDS`): for each command its id,
its title, its group, the keys it comes with (`mac`, where a Mac has others),
its scope and, where they apply, that a held key `repeat`s it and the other
`words` it is looked for by. The list holds no code and needs no page, so the settings and
the tests read it as it is. `src/app.js` gives each of the application's
commands its action, and `src/editor/commands.js` gives the editor's theirs;
a command without an action, or an action without a command, stops the
application as it starts. `createCommands()` in `src/app/commands.js` is the
registry: `run(id)`, `keys(id)`, `hint(id)` (the first key as a person reads
it: "Ctrl+Shift+P", or "⇧⌘P" on a Mac), `bind(table)`, `target(event)` (the
command that has the key of a keyboard event) and `handle(event)`.

A command has one of two scopes.

- **The application's** (`scope: 'app'`, which is the default). Its key means
  the same wherever the focus is: it is taken at the window, before the editor
  or a field hears of it (`handle(event)`). Such a key is its command's alone
  and never the browser's as well, also where the command does not run: while
  it cannot (the trash is empty), on the repeats of a key that is held down (a
  command runs once for a press, unless the list says that it `repeat`s, as
  the two that go to the next and the previous note do), and while a dialog
  or a menu waits for its answer. No command runs behind those, and Ctrl+P
  does not print the page behind a question either; the dialog still hears
  the key, which is how the settings can listen for one. The palette is the
  exception, for the keys that lead to its pages: the one that opened it
  closes it, another shows its own page.
- **The editor's** (`scope: 'editor'`): undo, comment, move a line, find,
  fold. Its key is for the source, and for the search panel where it is a key
  of finding. Which command a key stands for is not CodeMirror's to say: the
  editor asks the registry (`target(event)`), so the application's commands
  and the editor's are found by one reading of the keyboard, and a key does
  in the source what its row in the settings says. CodeMirror reads a key by
  the character it makes, which is another character with Caps Lock on, on a
  German keyboard or on a Hebrew one. The keys CodeMirror ships are therefore
  taken out of its lists (`unbound()`): those of the functions that are
  commands here, and whatever else it has on a key that a command comes with.
  Ctrl+Enter compiles; taken from that, it does nothing, and does not put a
  blank line into the note, which is what CodeMirror has on it and no row
  shows. A key that is a command's is that command's alone: it does not go on
  to what the editor had on it when the command finds nothing to do. A
  command of the source that is run from the palette or a menu shows the
  source first, where only the note was shown.

In the source a key is offered in this order: to Vim or Emacs, if one of them
is chosen; to the application's commands; to the editor's commands; and then
to the keys every text field has (the arrows, Enter, Backspace, select all),
which are not commands and stay as CodeMirror has them (`fieldKeys()`). Tab
is one of those: it indents the lines and Shift+Tab indents them less. Two
commands do the same, and Tab is still not their key, because Tab alone can
be no command's (every list and dialog needs it), so no row could give it
back once it was taken out with their other keys. Ctrl+M lets Tab leave the
source, for someone who moves with the keyboard, and gives it back. So someone who edits
with Emacs has Ctrl+P for the line above while in the source; anywhere else
it prints, and printing is still in the palette. With the standard keys there
is no Vim or Emacs to ask, and the application's keys come first everywhere.

A keystroke that types a character is never a command, in either scope.
AltGr with a key is typing (ń on a Polish keyboard, `[` on a German one),
also where a browser reports AltGr as Ctrl and Alt. Option with a letter
types on a Mac, which is why no command comes with Alt and a letter alone
there.

One press does one thing (`src/core/press.js`). A key that is held down is
one press, which the keyboard sends again and again, and what it sends
belongs where the press began. When that place is gone, the rest of the
press is nobody's: Enter on what the palette offers chooses it, and the key
that is still down types no lines into the source that has the focus
afterwards; a key that was given to a command in the settings is not also
the browser's while it is held (F5 would load the page again); Escape that
ended the listening for a key does not go on to close the settings. Whoever
takes a key can say so (`press.spend(event)`), and apart from that a repeat
is nobody's once the focus has moved since the key went down. Tab and the
arrows are left out of that, since moving the focus is what they are held
for. It is kept at the window, before anything else hears a key.

Which key was pressed is read as a person reads the keyboard (`keysOf()`):
by what is written on it. `Mod-z` is the key marked Z wherever a German or a
Dvorak keyboard has it, and whatever Caps Lock makes of the letter.

- **A sign that a key types without Shift is that key's own.** The key that
  types `-` is the minus key wherever it is. On a German keyboard it is
  where a US keyboard has the slash, and Ctrl with it is still the browser's
  (it makes the page smaller), not `Mod-/`: nothing is done to the note.
- **Where what a key types says nothing, the key is the one the system takes
  it for** (`event.keyCode`, the virtual key of Windows, which browsers give
  on the other systems too). That holds for a letter of another alphabet
  (on a Hebrew or a Russian keyboard the system's key is what is printed
  beside the letter), for a letter with a mark of its own (`ß`), for an
  accent that waits for its letter, and for what Alt or Option made of a key.
- **Where it types a sign that a US keyboard has no key for, it is that
  sign and then the system's key.** The digits of a French keyboard are
  digits without Shift, and `#` on a German keyboard is where Windows has
  the slash: Ctrl+# comments a line out there, as other editors have it.
- **A sign that needs Shift is that key with Shift, and then the sign.** `/`
  is Shift and 7 on a German keyboard: Ctrl+Shift+7 is `Mod-Shift-7` if a
  command has that, and `Mod-/` otherwise. (Only for the signs a US keyboard
  types without Shift, which are the ones commands are written with.)
- A key's place on a US keyboard (`event.code`) is asked only where the
  system gives no number for the key. A number that is none of a US
  keyboard's is the system's word too: the key beside the left Shift of a
  German keyboard, and the `!` of a French one, are the plain signs they
  type without Shift, and have no name where they type none.

This is the order in which CodeMirror reads its own keys, so a key does in
the source what it did before commands had rows, and what it does in other
editors; and the one reading serves every command, the application's and the
editor's. Not every key a command comes with is on every keyboard: a German
keyboard types `\` and the brackets with AltGr, which is typing. Any command
can be given another key. The tests press the keys as a German, a French, a
British, a Dvorak and a Hebrew keyboard report them on Windows; none of
those keyboards was pressed by hand, and a Mac was not tried.

The search panel of the source looks for what is typed in it, character by
character: `\nabla` is a backslash and five letters, and what replaces a
match is put in as it was typed. CodeMirror reads `\n`, `\r` and `\t` in a
query as a line break, a return and a tab unless the query is "literal", and
its panel never makes a literal one, which finds nothing of what is most
looked for in a text where commands begin with a backslash. `src/editor/search.js`
follows every query that is set with the same one, literal. A regular
expression is left as it is: there a line break can be looked for, and put
in, as `\n`.

Every command and its keys are listed in the settings, under Keys, where they
can be changed. Some of what they come with:

| Key | Command |
|---|---|
| `Mod-Shift-p`, `F1` | Show every command |
| `Mod-o` | Go to a note |
| `Mod-Alt-o` | Go to a heading of this note |
| `Mod-Alt-t` | Choose a theme |
| `Mod-Enter`, `Mod-s` | Compile now |
| `Mod-Alt-n` | New note (`Mod-n` belongs to the browser) |
| `Mod-p` | Print, or save as PDF |
| `Mod-Shift-f` | Search the notes |
| `Mod-Shift-o` | Show the outline |
| `Mod-\` | Show or hide the sidebar |
| `Mod-Alt-1`, `2`, `3` | The source alone, both, the note alone |
| `Mod-,` | Settings |

### Keys of one's own

The setting `keys.bindings` is the table of what was changed:
`{ "note.print": "Mod-Shift-y", "editor.comment": "" }`. A row is a command's
keys as one text with spaces between them, and `""` is a command that is to
have no key. Only what differs from what the commands came with is kept, so a
later version can give a command another key without undoing anybody's
choice. Keys are written with `Mod` (Cmd on a Mac, Ctrl elsewhere), so the
table means the same on another machine.

The setting's `check` refuses a table with a row that cannot be, and says
which row and why: a name that is no command's; a key that types, like `p`; a
key of the text itself, like Enter or an arrow; `Mod-P`, which is written
`Mod-Shift-p`. A table that is already stored is treated more gently. A row
that another version of the application wrote, for a command this one does
not have, must not cost the rows that are fine: the schema's `mend` keeps
what can be kept when the settings are read. A row of more than 400
characters is a row that cannot be (a dozen keys are written in less), so one
such row is one row lost: the settings keep no row of more than 2000
characters, and would refuse the table whole for it.

What a person does to the table is in `src/app/key-table.js`, and needs no
page: `giveKey` (which takes the key from every command that has it),
`dropKey`, `resetKeys` (which takes the keys a command came with back from
whoever has them now), and `keysView`, the rows as the settings show them.
After each of these no key is named by two commands, so what the table says
is what holds; a test takes six hundred random steps, on a PC and on a Mac,
looks after each, and checks at the end that the walk went over the commands
and the keys. A table written by hand, as JSON, can still name a key
twice. Then the command that a person gave the key to has it before one that
came with it, and of two that are alike the one earlier in the list; the row
of the one that lost says who has the key.

In the dialog (`src/ui/keys-control.js`) every command is a row with its
keys. "Add a key" listens for the next key that is pressed, and hears it
before the dialog does, so that nothing else happens meanwhile. A key that
cannot be a command's is refused with the reason, and the listening goes on;
so is a key that has no name on the keyboard in use, and AltGr with a key,
which types. Escape or Tab ends it. What the key runs now is said in the
dialog's line, with Undo, and so is the command it was taken from. A press
can go by two names (on a German keyboard Ctrl+# is also Ctrl+/, the
system's name for that key, which is how it comments a line out): where a
key is given that reached another command by its second name, the line says
that this command needs another key on this keyboard, since its own row
does not change. A row holds a few dozen keys (400 characters); one key too
many is not taken, the listening ends, and the row says why. Undo
takes back the rows that the change made other than they were (`putBack`)
and leaves what another tab changed meanwhile. A few keys never reach a
page, because the browser keeps them (a new tab, a new window, closing one,
going from one tab to the next): the recorder cannot hear those, since the
browser has acted by then; written into the table as JSON they are accepted,
and the row says what to expect. A key that every text field has a use for
(copy, paste, undo, select all) can be given to a command, and its row says
what that costs.

A search of the settings finds this setting by the name of a command as well
as by its own (`found` in the schema), and the rows it then shows are those
commands, not every row there is. That holds where the words are also in
the setting's explanation ("new" is, and is the name of one command). The
words that say what the setting is called are not asked of the commands
(`wordsApart`): "keys new" shows the row of "New note", and "keys fold" the
four that fold. Every row is shown where all the words say what the setting
is called (`titlesSetting`), and where the rest of them name no command (a
word that only the explanation has, such as "browser").

### The palette

One field that leads everywhere (`src/ui/palette.js`). What it lists is a
page's business (`src/app/palette-pages.js`, which needs no page of the
browser), and the first character of the field says which page:

| The field begins with | Page |
|---|---|
| none of these | notes, by their names and, from two letters on, by their text |
| `>` | commands |
| `@` | the headings and theorems of the open note |
| `?` | what can be typed |

Themes and settings are pages with no character of their own. They are come
to from a command, their name stands before the field, and Backspace in the
empty field leads back to the commands. The page of themes shows a theme when
the list comes to it and takes it off again when the palette is left without
choosing, or when nothing is found (`appearance.tryTheme`): the setting
changes on Enter and not before.

Letters are found in their order, not side by side (`src/app/fuzzy.js`): `nn`
finds "New note". The beginning of a word, letters in a row and a short name
count for more, and a word that stands in the name in one piece counts for
more than the same letters picked from two words: `set` is "Settings" before
it is "Select the line". Every word that is typed has to be found, and no
letter of the name is found twice. Letters are compared as a person reads
them, small or capital, with or without the marks on them (`cafe` finds
"café", however that é is written, and Greek is found whichever way its s is
written), and what was found is marked in whole signs as a person sees them
(`Intl.Segmenter`): an accent with its letter, and a flag or a family, which
are several signs put together, as the one picture. The commands that were
run from the palette last are listed first the next time (five of them, kept
in the browser).

A page puts the surest finds first (`surestFirst`): the names in which every
word that was typed stands in one piece; then what was found by something
else (a note by its text, a setting by its explanation or its choices, a
command by the other `words` the list gives it: "preview" finds "Show the
note only", which is what the buttons of the layout call it); and last the
names that only have the letters somewhere. A command's other words and its
group are taken together with the words of its name, and each word that is
typed has to begin one of them: "toggle sidebar" finds "Show or hide the
sidebar", of which one word is in the name and one is not, and "set" does
not find what is also called "typeset". A test types every such pair for
every command.

The field is a combobox. The focus never leaves it: Tab does nothing there
(the buttons of the foot are for the pointer), and a press on any part of
the palette leaves the focus where it is. The list is a listbox whose active
option the field names (`aria-activedescendant`). How many were found, or
that nothing was, is said to a screen reader a moment after the typing
stops, in a place that is there from the start (`.spoken`, `role="status"`):
a place that appears together with its words is not listened to yet. The
palette is a modal `<dialog>`: Escape, a click beside it, or the key that
opened it closes it, and the focus is back where it was before the chosen
command runs. It is as high as the window allows below its top margin, so
its foot is on the screen in a low window too.

## Lessons

What a lesson is, and how one is written, is on [the lessons' page](lessons.md).
This is how they sit in the application.

**Two places.** The notes and the lessons are two places of one application
(`data-place` on its root). The lessons have addresses, `#/lessons` for the
map and `#/lesson/<id>` for a lesson, so Back leads out the way one came and a
link opens a lesson. The note that was open stays open behind them: its
editor, its page and where both were scrolled are as they were on the way
back. A lesson that is left for the notes stays as it is, too: the text with
what Undo knows of it, the cursor, the hints that were given, an example that
was being tried. One that was still opening goes on opening behind the notes,
and is the one to come back to. What belongs to a note (its panes, its menu, the switch between them,
its place in the status bar) is put away in the lessons; the commands that
act on a note are not offered there, and their keys do nothing rather than
fall through to the browser.

**Made when first needed.** `createLessonRoom` builds an empty frame. The
course (`lessons/index.json` and the files it names) is fetched the first
time the lessons are shown or the palette lists them. The map needs nothing
more than that: what a lesson is called is read from the first lines of its
file, so the map is there before Python is. The engine reads the lessons
(`read_lessons`) when the first one is opened, and the room's editor and
pages are made then. A visit that never opens the lessons pays for none of
it.

**The same parts.** The room's editor is `createEditor` and its two pages are
`Preview`, as the notes have them, so every setting of the editor, the
suggestions, the theme, the keys and the page counts there, and so do Vim and
Emacs. The text of the lesson is a `Preview` made as an *aside*: it follows
no cursor and offers no jump to a source that is not there. `LiveCompiler`
takes what is asked of the engine as an option; in the room it asks
`compile_lesson` under a key of its own, so a lesson being checked and a
note being compiled do not replace each other in the queue.

**What a lesson asks means the same for everybody.** A lesson is compiled
with every `document.*` setting as Lemma comes with it (`lessonOptions`),
and the editor's suggestions there know no shared preamble: a command that a
lesson asks to define is not already defined by somebody's settings.

**Examples that can be changed.** `liveDemos` goes over the `.env-demo`
blocks of the lesson's page and puts a field over the typed half. A change is
compiled by itself with `compile_aside` (under a key of that example: a text
that is still waiting is replaced by a later one) and its blocks are built by
`Preview#fill` with a math renderer of their own, so the definitions of an
example never reach the page around it. The page is diffed block by block; a
block that is drawn again gets its field again, with what was typed in it.

**What is kept.** `createProgress` keeps what is solved, the drafts and the
lesson last open under `lemma.lessons`. Before writing it reads what is
stored and writes both: what another tab solved stays solved, and of the
drafts only those this tab touched are its own to say: a tab that has a
lesson open and writes nothing in it never writes that lesson's draft, so it
cannot take away what another tab wrote there. A `storage` event brings
another tab's work onto this tab's map, and into a lesson that is open in
both: a tab whose text is what was kept before, unchanged, takes the text
that is kept now (`syncText`, which is no step of its Undo), and a tab with
something of its own in it keeps that and writes it. A window that is left
(`blur`) keeps its text at once, so that a second window beside it has it
before a word is typed there; only two windows written in within the same
half second end with the text of the later one. A write that the
browser refuses (storage that is full, or closed to the page) changes
nothing in memory and is tried again with the next one; what is only in
memory is never given up for what is stored. The room is a function of
three things (the lesson, the engine's last answer, the hints asked for;
`taskView` in `src/lessons/task.js`), so there is one place where "solved"
is decided, and it is tested without a browser. A lesson is recorded as
solved when the engine has looked at a text and found it so, and at no other
redraw.

**When the engine stops.** A lesson that is open says so where its result
would be, with a button that starts the engine again. What is written
meanwhile is kept as ever, and its ticks are drawn as those of an earlier
text. When the engine runs again the room asks it to look at the text as it
is, and to typeset the lesson if it had not been.

**Said aloud, and reached by keyboard.** A goal that comes true, one that
no longer holds, a hint, and "Solved" are put in a live region that belongs
to the lesson and not to one of its parts, so it speaks whichever part a
narrow screen shows. The first look at a text says nothing: a lesson that
opens with what was written in it before is where it stands, and nothing in
it has just happened. On a narrow screen a lesson opens on its text and the
focus goes to its title, so that no keyboard covers what is to be read. The
parts are tab panels where tabs choose among them and plain parts of the page
where they stand side by side; where the text is always in sight, going to
the text leaves the lesson or the result beside it as it is. A hint or the
answer asked for by its command turns to the part that shows it. The button
that gave the last hint keeps the focus (`aria-disabled`, not `disabled`);
the answer, which stands before its button, takes the focus when it was asked
for with the button; the map that is drawn again for another tab's work puts
the focus back on the button or the lesson it was on.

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

Three more things a setting may say, and one setting says all three (the
keys of the commands, above). `found(words)`: that a search for these words
finds it by something that is not in its own text. `describe(value)`: how its
value reads to a person, where the type alone does not say ("other keys for 2
commands"). `mend(value)`: what is left of a stored value that `check`
refuses. It is used when the settings are read from the browser and from
another tab, never by `set()`: what somebody sets now is refused whole, with
the reason, while what an earlier or a later version stored keeps the part
that still means something.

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
colour well with its hex beside it, a table). Four settings have a control
of their own, named by `control` in the schema: the theme gallery, the table
of single colours, tables in general, and the keys of the commands. A new
setting needs a line in the schema and nothing here.

What the dialog works out from the schema without a page is in
`src/app/settings-view.js` and tested there: the grouping, what a search
finds (every word must be in the name, the explanation, the key, the category
or one of the choices, unless the setting has a `found` of its own), how a
value reads, and settings as a file.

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
| `--font-hebrew` | `preview.hebrewFont`: the faces of a note's Hebrew, without the one that comes with the page where the computer's own is asked for |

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
keymaps loaded on demand), KaTeX with its fonts, and the font of a note's
Hebrew (`vendor/fonts/`). The versions are pinned in
`tools/vendor/package.json`, and `npm run vendor` rebuilds the folder from
them, including `vendor/THIRD-PARTY-LICENSES.md`. Nothing is fetched from a
CDN at run time except the Python runtime.

The font is no npm package. It is pinned in `tools/vendor.mjs` (`FONTS`) by
the address of each of its files and the SHA-256 of what was found there,
and a file that is not the one that was pinned stops the build. Its licence
is kept beside it, as the licence asks, and repeated in
`vendor/THIRD-PARTY-LICENSES.md`. `tools/check.mjs` holds every stylesheet to
fetching files of the site only: named by a path beside the stylesheet, there
on disk, and in a folder that `tools/build-site.mjs` publishes.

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
They are written to be given back, and have not been yet: neither fault has
been reported to CodeMirror. What a report of each would say is kept in
[upstream.md](upstream.md), with a page that shows the fault without this
app; what the Emacs keymap was told of its own, in 2022, is there as well.
One thing follows for the app's own theme: a line has the same padding
on its two sides whichever way it is written, because the painter takes the
sides of all lines from the first line it finds.

`npm run vendor -- --workdir <dir> --no-install` builds from the packages that
are installed in `<dir>` already, and the fonts in `<dir>/fonts/`, after
checking that they are the pinned versions, and fetches nothing.

## Tests

| Command | What it runs |
|---|---|
| `npm run check` | Syntax of every module, that every imported or linked file exists, the engine manifest, one Pyodide version everywhere, and that what a stylesheet fetches is a file the site publishes |
| `npm run test:js` | Unit tests in Node. The CodeMirror bundle and KaTeX need no DOM, so the language, the pairing rules, the reflexes, the diffing and the math renderer are tested directly. The stylesheets are read as text: the contrast of every theme, that no size of the interface is fixed, and that the face of a note's Hebrew is declared for Hebrew alone, from a file of the site that is the one pinned. Some tests run the Python engine: they feed its formulas to KaTeX, and choose from its real answers what the editor would insert. What the editor is told about lines of Hebrew is asked for as it is, with any pieces of the note in sight. The library is tested as several tabs on one store, with writes that fail and pages that close before, during and after a write, and against a model: two thousand random histories of several tabs, none of which may lose text. The table of keys is walked at random as well: after no step may a key belong to two commands. The lessons' course, what is kept of them (two tabs on one store), and what a lesson shows of the engine's answer are tested as plain functions |
| `npm run test:py` | The engine's tests on the installed Python |
| `npm run test:wasm` | The engine's tests again, on Pyodide in Node |
| `npm run test:e2e` | The app in the installed Chrome or Edge: boot, typeset, type, mark problems, jump, resize, suggestions taken with the keyboard, reflexes, hover help, reload, narrow screen, engine failure and recovery; notes made, found, thrown away, exported and imported, two tabs on one note (and one that deletes what the other is writing), a page that closes, print; every setting listed, searched, changed, put back and taken back again, themes chosen and there before the application starts, tables with rows that cannot be, settings as JSON and as a file (with the question a file has to pass), a second tab that follows; the keys of Emacs and of Vim; a note in Hebrew set from the right with the names Hebrew has for things, its source with commands and formulas in order inside a Hebrew line (and inside a comment, an English line, and a line too long to be shown whole), selections painted letter for letter and Home and End in lines written both ways and in rows broken inside a sentence of the other language, the face that comes with the page for its Hebrew, which draws its letters, its points and its bold, fetched for a note with Hebrew and for no other, ahead of the engine, and not at all where the computer's own is asked for; the same note on a narrow screen, where nothing may be painted to the left of the pane and a formula too wide for its line has to be within reach, and at every width from 260 to 1000 pixels, where nothing may be past the page, no formula parted from what is written against it, and nothing scrolled by itself but a displayed formula on a screen narrower than a phone's; the palette finding a command, a note, a heading, a setting, and showing a theme before it is chosen; a command given another key, which is taken from the one that had it, said, undone, kept over a reload and put back; the keys of Vim and Emacs before the application's in the source; a key that AltGr types running no command; the lessons on their map, one opened and solved by writing, an example changed and put back, hints, the answer and Undo, a draft over a reload, their addresses with Back and Forward, one part at a time on a narrow screen, and another tab's work on the map. It serves the site under `/ClientSideLatexNotes/` as GitHub Pages does, and fails on any console error or any request to another server |

The last two need `npm run setup:e2e` once (it installs `pyodide` and
`playwright-core` into `tests/e2e/`; the app itself has no dependencies to
install).
