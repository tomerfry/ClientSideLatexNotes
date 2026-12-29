# The engine

`python/texnotes/` turns the LaTeX source of a note into HTML, and says what
can be typed at any place in it. It is plain standard-library Python: the
browser runs it inside Pyodide, the test suite runs it under ordinary CPython.

```
source ──lexer──▶ tokens ──parser──▶ document tree ──render──▶ HTML blocks
                              │                                  + outline, labels,
                              └── state: counters, labels,         diagnostics, stats
                                  macros, diagnostics
```

| Module | Role |
|---|---|
| `lexer.py` | One regular expression splits the source into `(kind, text, pos)` tokens. Comments, verbatim text and URL arguments are settled here. |
| `parser.py` | Recursive descent over a *mutable* token list. User macros and environments are expanded by splicing tokens, as TeX does. |
| `state.py` | Everything global to a compilation: options, counters, labels, definitions, diagnostics. |
| `textdata.py` | Tables for text mode (symbols, accents, colours, lengths) and the URL / image sanitisers. |
| `render.py` | Tree to HTML, one string per top-level block. |
| `compiler.py` | Runs the pipeline and assembles the result. |
| `knowledge.py` | What can be suggested: every command, environment and fixed value, with what it inserts, what it means and how common it is. |
| `complete.py` | [Completion](#completion): what is being typed at a position, and what the thing at a position is. |
| `api.py` | The functions JavaScript calls. Everything crosses the boundary as a JSON string. |

## Division of labour with the math renderer

The engine does not typeset formulas. It captures each formula as text and
emits a placeholder that the browser hands to KaTeX:

```html
<span class="tex" data-o="12">x^2</span>
<div class="tex tex-display" id="eq-3" data-env="align" data-o="0">\begin{align*} … \tag{3}\end{align*}</div>
```

What the engine does handle inside formulas is everything that needs knowledge
of the whole document: equation numbers (`\tag{n}` is written into each
numbered row), `\label`, `\ref` / `\eqref`, and macros with an optional
argument (which KaTeX cannot define). All other user macros are passed on as
`mathDefs`, a string of `\def`s: those of `\newcommand` and its relatives,
`\def`, `\let`, `\DeclareMathOperator`, and the paired delimiters of
mathtools (`\DeclarePairedDelimiter\abs{\lvert}{\rvert}` and
`\DeclarePairedDelimiterX`), which can be called as `\abs{x}`, `\abs*{x}`
(sized to fit) and `\abs[\big]{x}`.

## Result

`api.compile_note(source, options_json)` returns JSON:

| Field | Content |
|---|---|
| `blocks` | `[{html, from, to, line, kind}]`, one per top-level block. A block's HTML does not depend on its position, so the preview only touches blocks whose HTML changed: a formula says where it is in the source as an offset from the start of its block (`data-o`). A heading quoted in the table of contents carries no offset: it is a copy, and the heading itself is where its formulas are found and their problems reported. What a stylesheet would need a sibling selector for is a class instead (`cont` on a paragraph that continues after a displayed formula, `noindent` on the one after a heading): see [the preview's stylesheet](frontend.md#the-notes-stylesheet). |
| `mathDefs` | `\def…` for every user macro, for the math renderer. |
| `diagnostics` | `[{severity, code, message, from, to, line, col, hint?}]`, sorted by position. |
| `outline` | Sections and theorems: `{level, kind, title, html, number, id, pos, line}`. |
| `labels` | `{key: {kind, num, id, title, line, pos}}`. |
| `macros`, `environments`, `bib` | The names the note defines. |
| `title`, `stats` | A display title; words, formulas, lines, compile time. |

All offsets are **editor offsets** (UTF-16 code units), converted at the
boundary, so they can be used directly as positions in the editor.

Options (all optional): `numberSections`, `secNumDepth`, `numberEquations`,
`equationsWithin`, `theoremsWithin` (`"section"` or `"none"`),
`sharedTheoremCounter`, `smartQuotes`, `qedSymbol`, `today`, and `preamble`
(LaTeX whose definitions apply to the note without producing output).

## Completion

Three more functions of `api.py` serve the editor's suggestions and its hover
help. They read the source as it is, compiled or not: a note is rarely valid
LaTeX at the moment something is being completed in it.

`api.knowledge()` returns what never changes, once: about 750 commands, 70
environments and the closed sets some arguments are chosen from (colours,
packages, theorem styles, counters, lengths, label prefixes).

| Field | Content |
|---|---|
| `commands` | `[{label, kind, mode, rank, doc, detail?, snippet?, preview?, pkg?, glyph?}]`. `mode` is `math`, `text` or `any`; `rank` 0 to 9 says how common the command is; `snippet` is what is inserted when that is more than the name, with `${1:name}` for the places to fill in; `preview` is a formula that shows the command at work. |
| `environments` | `[{label, kind, mode, rank, doc, body, args?, preview?, pkg?}]`: `args` and `body` are what goes after `\begin{name}` and on the lines before `\end{name}`. |
| `values` | `{set: [{label, rank, doc, color?, snippet?}]}`. |
| `arguments` | `{command: [indexes]}`: which arguments of which command are chosen from a list (`-1` is the optional one). The editor uses it to ask only where there is something to complete. |
| `known` | The commands the compiler understands without their being suggested (`indent`, `vfill`, the old font switches: about 200). Typed in full, such a command is complete, and the editor does not offer a look-alike in its place. |

Only what the engine and KaTeX typeset is listed, so nothing is suggested
that the preview cannot show. Tests hold the tables to that: every text
command and environment must be one the compiler knows
(`tests/python/test_knowledge.py`), every preview and every math command must
be accepted by KaTeX, and every environment must compile and typeset just as
the editor inserts it (`tests/js/knowledge.test.js`).

`api.complete(source, pos, options_json)` says what is being typed at `pos`
and returns `null` or

```json
{ "from": 12, "to": 15, "context": "command", "mode": "math", "items": [], "used": { "alpha": 3 } }
```

| `context` | The cursor is in | The answer |
|---|---|---|
| `command` | `\fra` | `mode` (the commands of that mode are the editor's to add), `items`: the macros the note defines (by `\newcommand` and its relatives, `\def`, `\let`, `\DeclareMathOperator`, `\DeclarePairedDelimiter`), `used`: how often the note uses each command, `only`: a kind, after `\left` and the like |
| `environment` | `\begin{ali` | `mode`, `items`: the environments the note declares |
| `end` | `\end{` | `items`: the environments that are open, innermost first |
| `ref` | `\ref{`, `\eqref{`, … | `items`: the labels, each with its number, what it names and the formula or sentence it stands in |
| `cite` | `\cite{` | `items`: the keys of the bibliography |
| `value` | `\textcolor{`, `\usepackage{`, `\label{`, … | `set`: which of `values`, `prefer`: the value to put first (`thm:` for a label in a theorem) |

`from` and `to` are what a suggestion replaces. Options are `explicit` (the
list was asked for, so commands are offered before a backslash is typed) and
`preamble`. The numbers of labels are those of the last compilation.

Whether a position is in a formula is decided from the text alone: the
paragraph is read from its start, a formula environment that is closed is
read to its `\end` and one that is not ends at the next blank line, and
`\text{…}` inside a formula is text again. Comments, `\verb` and verbatim
environments complete nothing, and a dollar sign in one of them opens no
formula. The body of a definition is neither text nor formula (`any`): there
everything is offered. The editor answers the same question by
itself, in the keystroke, for its [reflexes](frontend.md#suggestions-and-reflexes);
`tests/fixtures/modes.json` and `tests/fixtures/arguments.json` are cases that
the tests of both sides read, so the two cannot drift apart.

`api.describe(source, pos, options_json)` says what the command, environment,
label or citation key at `pos` is: `{from, to, kind, title, doc, preview?,
display?, text?, definition?, pkg?, line?}`, or `null` for plain text.

Neither function raises on what it is given. If one fails all the same, it
answers `{"failed": traceback}` and the editor shows nothing. Both look no
further than they have to: three regular expressions pass over the note, and
only the paragraph around the cursor is read token by token. On Pyodide a
note of 90 000 characters is answered in a few milliseconds.

## Archives

`archive.py` turns a library of notes into one zip file and back. It is the
engine's because Python's standard library has `zipfile` and the browser has
nothing of the kind; three functions of `api.py` call it:

| Function | What it gives |
|---|---|
| `pack_notes(notes_json, exported)` | The bytes of an archive. Every note is a `.tex` file under `notes/` (or `trash/`), named by its title, that any LaTeX tool opens. `lemma.json` beside them holds what a file cannot: the note's id, when it was made and changed, whether it is pinned or in the trash. |
| `unpack_notes(bytes)` | `{notes, skipped, left, manifest}` as JSON: the notes of an archive, with their ids and dates where its `lemma.json` gives them. It reads any other zip too. In either, a note is a `.tex`, `.ltx` or `.latex` file, whatever a manifest calls it. |
| `note_titles(sources_json, options_json)` | What each of a list of notes is called, for notes that were imported and never opened. |

An archive comes from outside, so `unpack` believes nothing it says about
itself. It never raises: an archive that cannot be read at all gives
`{error, message}`, and every file that was left out is named with the
reason (the first 200; the rest are counted).

| Limit | |
|---|---|
| The archive | 96 MB |
| Its list of contents | 4 MB, read from the end of the file before the archive is opened: bounds how many entries it can name. A ZIP64 archive gives that size twice, and `zipfile` believes the second record whatever the first says, so the larger of the two counts. And whatever the archive says: every entry of the list begins with the same four bytes, and an archive with more of those than a list of 4 MB could hold is not opened |
| Notes | 5 000 |
| One note | 4 MB |
| Everything unpacked | 64 MB, counted whether a file is kept or not, and whether it could be read to its end or not (a member that turns out to be damaged at its last byte was unpacked all the same): an archive made to unpack into far more than it weighs is stopped by this, not by the clock |

Nothing is written to a file system, so a path in an archive is only ever a
name to show. Encrypted entries are left out. A file is text if it is UTF-8,
UTF-16 with a byte-order mark, or (for what is older) Windows-1252 without a
zero byte.

Names of files are made by `file_stem()`: no character a file system
refuses, no mark that turns the direction of the text after it (in a name,
those can make one file read as another), no name Windows keeps for itself
(`con`, `nul`, `com1`…), at most 80 characters, and two notes of one title
get `Title` and `Title (2)` whatever the case of their letters.

## Behaviour on bad input

A note is broken most of the time while it is being typed, so:

* The engine never raises. Problems become diagnostics; if the engine itself
  fails, the result carries `crashed: true` and one `engine-error` diagnostic.
* Damage is contained. An unclosed `$` or `{` ends with its paragraph, an
  unclosed formula environment at the next blank line, an unclosed theorem,
  list or table at the next section heading.
* One problem is reported once. After an unclosed `$` the rest of the
  paragraph is read as text, so its commands are not also reported as unknown.
* A formula with a `{` left open still ends at its closing delimiter
  (`math-brace`, reported at the brace). Deleting one brace therefore costs
  that formula, not every formula after it in the paragraph. A lone `$` inside
  a group (`\textbf{costs $5}`) is not treated this way: nothing suggests the
  formula was meant to run on to the next one.
* `$$` with nothing after it is an empty formula, not an error: it is what an
  editor leaves behind when it pairs a typed `$`.
* Nesting is capped (40 levels) and so is macro expansion: 200 levels deep and
  100 000 expansions in all, and, because a definition such as
  `\newcommand{\a}[1]{\a{#1#1}}` doubles its argument at every step,
  100 000 characters from one expansion and 2 000 000 from all of them. Past a
  limit the expansion is left out and reported (`expansion-limit`). No input
  can hang the engine or overflow its stack.

## Safety

The preview inserts this HTML into the page, so the engine must never emit
markup it did not intend. Text is escaped, links are limited to `http`,
`https`, `mailto` and in-page anchors, images to `http(s)` and `data:image`,
and colours and lengths are parsed rather than passed through.
`tests/python/test_safety.py` checks every tag and attribute produced for a
set of injection payloads in every context a note can put text in.

## Tests

```sh
python -m unittest discover -s tests/python     # on the installed Python
node tests/e2e/engine-in-pyodide.mjs            # the same tests on Pyodide (after npm run setup:e2e)
```

`tests/fixtures/sample.tex` is a note that uses most supported constructs and
must compile without diagnostics. Besides unit tests there is a seeded
random-input test and a test that compiles every prefix of the sample, which
is what the editor does as someone types it. Completion is asked at every
third position of the same note, and on text that is broken in every way a
half-typed note is.

`test_archive.py` packs and unpacks, and then unpacks what no library made: a
file that is no zip, a damaged member, an archive that unpacks into more than
the limits allow, one that lists more than a library could hold (and one
that says so only in its second end record), members that fail at their last
byte, an encrypted member, a manifest that lies.
