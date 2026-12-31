# What the projects have been told

The bundle of CodeMirror in `vendor/` is built from three corrected files.
`CORRECTIONS` in `tools/vendor.mjs` lists them, and
[Third-party code](frontend.md#third-party-code) says why each is there. A
correction is written for one version of one package, and it is to go when a
version of that package no longer needs it. This page keeps what the project
each one belongs to knows of the fault, and what a report would say where
none has been sent.

| Correction | Written for | Does the project know? |
|---|---|---|
| [The Emacs keys](#the-emacs-keys) | `@replit/codemirror-emacs` 6.1.0 | Yes, since July 2022: [pull request 2](https://github.com/replit/codemirror-emacs/pull/2) of that project, still open |
| [A selection in a line that is written both ways](#a-selection-in-a-line-that-is-written-both-ways) | `@codemirror/view` 6.44.5 | No. The report is below; it has not been sent |
| [The ends of a row](#the-ends-of-a-row) | `@codemirror/view` 6.44.5 | No. The report is below; it has not been sent. [Issue 1747](https://code.haverbeke.berlin/codemirror/dev/issues/1747) of CodeMirror mended the same for lines that are not wrapped |

All of this was looked at on 30 and 31 December 2026. The two versions were
then the newest of their packages. The functions of `@codemirror/view` that
the two reports name were the same in CodeMirror's repository as in 6.44.5,
and neither fault was in its tracker or on its forum.

**Why two reports have not been sent.** CodeMirror takes reports on a tracker
of its own, <https://code.haverbeke.berlin/codemirror/dev/issues> (its
repositories on GitHub are archived), and only from someone who has an
account there. This project has none, and in December 2026 it was decided
not to open one. So the reports are kept here as they would be sent: what
was found is not lost, and whoever does report has them ready.

**What they rest on.** The packages as they are published, at the versions
above, in pages with nothing of Lemma in them, in Chrome 159 on Windows 11.
Besides the pages of the reports, some 9,000 selections were painted in 15
settings: English with Hebrew, Hebrew with English, numbers, formulas kept
from the left, each line with its own direction, an editor from the right,
lines wrapped and not. The published code painted between 38 and 729 of them
wrongly in every setting that has a line written both ways, and none where
each line is written one way. With the two corrections of `@codemirror/view`
it painted none wrongly anywhere.

## When a correction can go

A new version of a package stops `npm run vendor` at the correction that was
written for the old one. Then:

1. Run what the section of that correction gives, against the new version.
   The two scripts for `@codemirror/view` run as they are in CodeMirror's
   sandbox (`codemirror.net/try`), and in any page that loads the packages
   as they are published; the check of the Emacs keymap needs Node and
   esbuild alone. Lemma's own bundle does not show the faults: it is built
   from the corrected files.
2. If it shows what is expected, take the correction out of `CORRECTIONS`
   and build again. `tests/e2e/browser.mjs` selects such text and presses
   these keys in the app itself, and has to pass without the correction.
3. If it does not, the correction is written again for the new version, as
   the build asks.

## The Emacs keys

`dist/index.js` of `@replit/codemirror-emacs` marks the two calls that fill
its table of keys and its table of commands as free of side effects
(`/*@__PURE__*/`), and the package says `"sideEffects": false` of itself. A
bundler may drop such calls, and the keymap is then left without its keys.

**Reported**, by someone else, in
<https://github.com/replit/codemirror-emacs/pull/2> (July 2022). It tells of
one bundler, Terser, dropping the call that fills the keys, and proposes to
change how the package is built, so that the marks are not written. On 31
December 2026 it was open, without an answer, and in conflict with the
branch it was made for. Nothing has been added to it from here.

**It is still so in 6.1.0**, the newest version (July 2024). The file has

```js
for (let i in emacsKeys) {
    /*@__PURE__*/EmacsHandler.bindKey(i, emacsKeys[i]);
}
/*@__PURE__*/EmacsHandler.addCommands({
```

and three lines show what a bundler makes of it (esbuild 0.28.2 here, which
drops the second call even where it does not minify):

```js
// entry.mjs
import {EmacsHandler} from "@replit/codemirror-emacs"
console.log(Object.keys(EmacsHandler.commands).length + " commands registered")
```

```
$ node entry.mjs
18 commands registered
$ npx esbuild entry.mjs --bundle --format=esm | node --input-type=module -
0 commands registered
$ npx esbuild entry.mjs --bundle --format=esm --ignore-annotations | node --input-type=module -
18 commands registered
```

In a page bundled that way (Chrome 159) the keys that are bound to a command
by its name do nothing: C-f, C-e, C-a, C-n, M-f, C-k, and C-Space … C-w.
Those bound straight to a command of CodeMirror still work (C-d, C-o).
Bundled and minified, as Lemma's bundle is, the call that fills the keys is
dropped as well, and no key does anything.

The correction can go when the published `dist/index.js` has neither mark.

## A selection in a line that is written both ways

Not reported. The report is given as it would be sent, from under the next
heading to the heading after it, in the words CodeMirror uses: a row is a
*visual line* there, and a piece of a line that is written one way is a
*bidi span*. Its lines are long because a tracker keeps the line breaks of
what is pasted into it.

### The report

**Title:** drawSelection draws wrong rectangles in lines with mixed text direction

`@codemirror/view` 6.44.5 (the code involved is the same on `main`), Chrome 159 on Windows 11.

In a line that mixes left-to-right and right-to-left text, the selection layer of `drawSelection()` leaves out selected text, or covers text that is not selected. Line wrapping is off. The script below creates four editors, each with a fixed selection:

```js
import {EditorView, drawSelection, Decoration} from "@codemirror/view"

// An editor with the given selection. What is drawn as selected should be what is selected.
function show(caption, doc, anchor, head, extensions = []) {
  document.body.appendChild(document.createElement("p")).textContent = caption
  let view = new EditorView({doc, selection: {anchor, head}, extensions: [drawSelection(), extensions], parent: document.body})
  view.dom.style.height = "auto" // (the sandbox makes editors as tall as its frame)
}

let numbered = "abc אבג 123 דהו xyz"
show("1. Selected: the first Hebrew word (4 to 7). Drawn: nothing.", numbered, 4, 7)
show("2. Selected: from the start into the number (0 to 10). Drawn: only 'abc '.", numbered, 0, 10)

show("3. Selected: the last word of line 1 and the line break (22 to 27). Drawn: also the first word of line 2.",
     "the word for peace is שלום\nשלום is the word for peace", 22, 27)

let dirAuto = Decoration.line({attributes: {dir: "auto"}})
show("4. Selected: line 1 and its line break (0 to 22). Drawn: also the whole of line 2.",
     "first line in english\nשורה שנייה בעברית", 0, 22, [
       EditorView.perLineTextDirection.of(true),
       EditorView.decorations.of(Decoration.set([dirAuto.range(0), dirAuto.range(22)]))
     ])
```

1. `abc אבג 123 דהו xyz`, selection 4 to 7 (the first Hebrew word): nothing is drawn.
2. The same line, selection 0 to 10: only `abc ` is drawn.
3. `the word for peace is שלום` followed by `שלום is the word for peace`, selection 22 to 27 (the last word of line 1 and the line break): the first word of line 2 is drawn as selected too.
4. An English line followed by a Hebrew one, both `dir="auto"`, with `perLineTextDirection`; selection 0 to 22 (line 1 and its line break): the whole of line 2 is drawn as selected.

Expected: the rectangles cover the selected text, and none of the rest.

As far as I can tell, all four come from `drawForLine` in `src/layer.ts`:

- Cases 1 and 2: the loop over `view.bidiSpans(docLine)` has `if (spanFrom >= endPos) break`, which takes the spans to be in document order. They are in visual order (here 0-4, 11-15, 8-11, 4-8, 15-19), so the loop stops at 11-15 and never gets to 4-8.
- Case 3: the range only touches line 2, at its start, so no span is added for that line and the fallback `addSpan(start, from == null, end, to == null, view.textDirection)` draws from the left side of the content to `coordsAtPos(27, 2)`. That is the right edge of the Hebrew word, not the left side of the line. (A range that starts at the end of a line that ends with such a word covers that word in the same way. In case 3 the highlight of line 1 also stops at the word, where after left-to-right text it runs on to the right side, as line 1 of case 4 shows.)
- Case 4: the same fallback, with the direction of the editor where that of the line is needed. The `ltr` that decides to which side an open end is extended is the editor's as well.

In the project where I ran into this I work around it by patching the bundled file: for a line that has more than one bidi span, or a single span that runs against the direction of the line, the rectangles of the selected part of each visual line are taken from `Range.getClientRects()`, and open ends are extended according to `view.textDirectionAt(line.from)`. Lines that are a single span in their own direction go through the existing code. That patch was written with an AI coding assistant, so I am not offering it as a pull request; it is [here](https://github.com/tomerfry/ClientSideLatexNotes/blob/db10e91f8ea45dd92ae6df977ceed2cf1b4099aa/tools/vendor.mjs#L49-L215) in case it helps to see what was needed.

### What this report leaves out

The note on this correction (`why`, in `tools/vendor.mjs`) names three ways
in which the reckoning fails. The report has the first (its cases 1 and 2)
and the third (case 4), and one that the note does not name (case 3: a
selection that only touches a line paints the word at that end of the line,
where the word is written the other way than the line).

It leaves out the second, that the painter "has the space at which a row is
broken stand where the browser does not put it". In a page without Lemma
(`EditorView.lineWrapping`, Chrome 159) the space at the end of a broken row
stood where CodeMirror reckons it, in a line of English broken inside Hebrew
and in a line of Hebrew broken inside English. Selections were painted
wrongly in such rows (100 of 456 in a line of English broken inside Hebrew),
but by the other fault: with [the ends of a row](#the-ends-of-a-row)
corrected and nothing else, none was. This was not tried inside Lemma, nor
in another browser, so the note stands as it was written.

## The ends of a row

Not reported. The report is given as it would be sent, from under the next
heading to the heading after it.

### The report

**Title:** With lineWrapping, Home/End and drawSelection misjudge the ends of bidirectional visual lines

`@codemirror/view` 6.44.5 and `@codemirror/commands` 6.11.2 (the code involved is the same on `main`), Chrome 159 on Windows 11.

This looks like what is left of #1747 when `EditorView.lineWrapping` is on. On a visual line that begins or ends with text that runs against the direction of its line:

- `cursorLineBoundaryForward` and `cursorLineBoundaryBackward` (End and Home) stop at the inner edge of that text (22 and 31 below) instead of at the end or the start of the visual line (26 and 27), and pressing the key again goes back and forth between the two;
- a selection of that text is not drawn by `drawSelection()`.

The lines do not have to be long enough to wrap. The script below uses the two lines `the word for peace is שלום` (0 to 26) and `שלום is the word for peace` (27 to 53). It shows the selection 22 to 26 without and with `lineWrapping`, and logs where End (from 3) and Home (from 40) go when pressed twice:

```js
import {EditorView, drawSelection} from "@codemirror/view"
import {cursorLineBoundaryForward, cursorLineBoundaryBackward} from "@codemirror/commands"

let doc = "the word for peace is שלום\nשלום is the word for peace"

for (let wrap of [false, true]) {
  let name = wrap ? "With lineWrapping" : "Without lineWrapping"
  document.body.appendChild(document.createElement("p")).textContent =
    name + ". Selected: the last word of line 1 (22 to 26)."
  let view = new EditorView({
    doc, selection: {anchor: 22, head: 26},
    extensions: [drawSelection(), wrap ? EditorView.lineWrapping : []],
    parent: document.body
  })
  view.dom.style.height = "auto" // (the sandbox makes editors as tall as its frame)

  // What End does from inside line 1 (0 to 26), and Home from inside line 2 (27 to 53)
  let probe = new EditorView({doc, extensions: wrap ? EditorView.lineWrapping : [], parent: document.body})
  probe.dom.style.height = "auto"
  let ends = []
  probe.dispatch({selection: {anchor: 3}})
  for (let i = 0; i < 2; i++) { cursorLineBoundaryForward(probe); ends.push(probe.state.selection.main.head) }
  let homes = []
  probe.dispatch({selection: {anchor: 40}})
  for (let i = 0; i < 2; i++) { cursorLineBoundaryBackward(probe); homes.push(probe.state.selection.main.head) }
  probe.destroy()
  console.log(`${name}: End from 3 goes to ${ends[0]}, then ${ends[1]}. Home from 40 goes to ${homes[0]}, then ${homes[1]}.`)
}
```

```
Without lineWrapping: End from 3 goes to 26, then 26. Home from 40 goes to 27, then 27.
With lineWrapping: End from 3 goes to 22, then 26. Home from 40 goes to 31, then 27.
```

Without `lineWrapping` the selected word is drawn as selected; with it, nothing is drawn.

Expected: the same with `lineWrapping` as without, since each of the two lines is one visual line.

As far as I can tell, both come from taking the document positions at the two edges of the editor for the ends of the visual line. `moveToLineBoundary` (`src/cursor.ts`) calls `posAndSideAtCoords` at `editorRect.right - 1` or `editorRect.left + 1`, and `wrappedLine` (`src/layer.ts`) takes the smaller and the larger of `posAtCoords` at those two points. On line 1 the position at the right edge is 22, where the Hebrew word starts, so the visual line is taken to be 0 to 22. On line 2 the position at the left edge is 31, so it is taken to be 31 to 53.

The same happens on the visual lines of a line that does wrap, when one of them begins or ends with such text, and in a right-to-left editor with Latin words in those places.

In the project where I ran into this I work around it by patching the bundled file: in a line that has more than one bidi span, or a single span that runs against the direction of the line, the two ends of the visual line are searched for among the positions of the line, starting from the two edge positions (a position comes before the visual line if `coordsAtPos` puts it above the middle of that line, and after it if below), and End and Home go to those ends. That patch was written with an AI coding assistant, so I am not offering it as a pull request; it is [here](https://github.com/tomerfry/ClientSideLatexNotes/blob/db10e91f8ea45dd92ae6df977ceed2cf1b4099aa/tools/vendor.mjs#L49-L215) in case it helps to see what was needed.

## If a report is sent

- It goes to <https://code.haverbeke.berlin/codemirror/dev/issues>. An
  account there is made by signing in with GitHub or with Codeberg, and the
  site then keeps the account and, in public, the report.
- CodeMirror's guide for contributors asks a report of a bug for the
  version, the browser, what was expected and what happened, and a script
  that runs in its sandbox. The two reports have these. A link to the
  sandbox can carry a script, and one can be put into a report when it is
  sent.
- The same guide does not welcome code that was written by AI models, and
  the corrections in `tools/vendor.mjs` were written with one. That is why
  each report says in words what its correction does, says how it was
  written, and offers no patch.
- The address of the report then goes into `upstream` of its correction in
  `tools/vendor.mjs`, from where `npm run vendor` writes it into
  `vendor/README.md`, and into the table at the top of this page.
