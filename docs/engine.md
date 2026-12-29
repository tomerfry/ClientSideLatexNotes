# The engine

`python/texnotes/` turns the LaTeX source of a note into HTML. It is plain
standard-library Python: the browser runs it inside Pyodide, the test suite
runs it under ordinary CPython.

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
`mathDefs`, a string of `\def`s.

## Result

`api.compile_note(source, options_json)` returns JSON:

| Field | Content |
|---|---|
| `blocks` | `[{html, from, to, line, kind}]`, one per top-level block. A block's HTML does not depend on its position, so the preview only touches blocks whose HTML changed: a formula says where it is in the source as an offset from the start of its block (`data-o`). A heading quoted in the table of contents carries no offset: it is a copy, and the heading itself is where its formulas are found and their problems reported. What a stylesheet would need a sibling selector for is a class instead (`cont` on a paragraph that continues after a displayed formula, `noindent` on the one after a heading): see [the preview's stylesheet](frontend.md#the-notes-stylesheet). |
| `mathDefs` | `\def…` for every user macro, for the math renderer. |
| `diagnostics` | `[{severity, code, message, from, to, line, col, hint?}]`, sorted by position. |
| `outline` | Sections and theorems: `{level, kind, title, html, number, id, pos, line}`. |
| `labels` | `{key: {kind, num, id, title, line, pos}}`. |
| `macros`, `environments`, `bib` | Names defined by the note, for autocomplete. |
| `title`, `stats` | A display title; words, formulas, lines, compile time. |

All offsets are **editor offsets** (UTF-16 code units), converted at the
boundary, so they can be used directly as positions in the editor.

Options (all optional): `numberSections`, `secNumDepth`, `numberEquations`,
`equationsWithin`, `theoremsWithin` (`"section"` or `"none"`),
`sharedTheoremCounter`, `smartQuotes`, `qedSymbol`, `today`, and `preamble`
(LaTeX whose definitions apply to the note without producing output).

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
is what the editor does as someone types it.
