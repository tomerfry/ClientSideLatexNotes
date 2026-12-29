# Lessons

Lemma teaches LaTeX the way it is learnt: by writing some. A lesson shows one
thing, asks for a short piece of text that uses it, and looks at the text
while it is written. This page says how the lessons work, and how to write
one.

## What a lesson is

Three things side by side. A narrow screen shows one at a time, and the tab
of the text says how far the lesson has come:

```
 the lesson              your text               what it gives
 a note, typeset.        the editor the          the page, as the
 Its examples are        notes have, with        notes have it
 fields: change one      its suggestions
 and what it gives       ─────────────────
 follows                 what is asked  ✓ ✓ ○
```

The rules the lessons are built on:

- **A lesson is solved by what the text is, not by how it was typed.** The
  engine reads what was written, as it reads any note, and looks in the result
  for what the lesson asks: a second paragraph, a fraction in a displayed
  formula, a theorem that a later sentence refers to. `{\bfseries important}`
  is bold as much as `\textbf{important}` is, `x^{2}` is `x^2`, a command of
  one's own is what it stands for, and more than was asked for is never wrong.
  There is no list of accepted answers.
- **Nothing is locked.** Every lesson opens at any time. A lesson says what it
  builds on, with a link, and the map suggests the one to go on with.
- **Nothing is lost by trying.** The examples are there to be broken; a hint is
  given when it is asked for, one at a time; the answer can be looked at, put
  into the editor and taken back with Undo; what was written in a lesson is
  there when the lesson is opened again.
- **What is asked is ticked as it comes true**, in any order. Most lessons also
  offer something *beyond the lesson*: asked of nobody, and worth a star on the
  map.
- **What moves, says something.** A tick is drawn when a goal is met; on the
  map the stone of a lesson fills, and the path to the next is drawn, when the
  lesson was solved since the map was last seen. With motion turned down,
  nothing moves.

The course that comes with Lemma has twenty-four lessons in eight chapters,
from a first paragraph to commands with arguments, tables and a note in
Hebrew. They are plain files in [`lessons/`](../lessons).

## The pieces

| Where | What |
|---|---|
| `lessons/index.json` | The course: its chapters, and the lessons of each in order |
| `lessons/<id>.tex` | A lesson: a note with a few `%!` lines |
| `python/texnotes/lessons.py` | Reads a lesson file; looks for what a goal asks in a note (`check`); says what is wrong with a lesson (`lesson_problems`) |
| `python/texnotes/api.py` | `read_lessons`, `compile_lesson`, `compile_aside`: what the browser calls |
| `src/lessons/course.js` | The course in the browser: order, chapters, the lesson to go on with |
| `src/lessons/progress.js` | What is solved and what was written, kept in the browser's storage |
| `src/lessons/task.js` | What a lesson asks, as a list to show; the hint to give next; the addresses |
| `src/lessons/demos.js` | Makes the examples of a lesson fields that can be changed |
| `src/lessons/rich.js` | The words of a goal: `` `code` `` and `$formulas$` in a sentence |
| `src/ui/lesson-map.js`, `src/ui/lesson-room.js` | The map, and the room of one lesson |
| `styles/lessons.css`, and `.env-demo` in `styles/document.css` | How they look |

The lessons are a place of their own beside the notes: `#/lessons` is the map
and `#/lesson/<id>` a lesson, so that Back leads out the way one came, and a
link to a lesson opens it. The note that was open stays open behind them.

The room has its own editor and its own two pages, and asks the same engine.
A lesson is always compiled with the settings Lemma comes with (no shared
preamble, the default numbering): what a lesson asks means the same for
everybody, whatever is set for the notes.

## Writing a lesson

A lesson is a file `lessons/<id>.tex`, listed in a chapter of
`lessons/index.json`. The id begins with a lower-case letter and goes on with
such letters, digits and hyphens, 64 characters at most. The file is a note;
every line that is not for LaTeX begins with `%!`, which LaTeX reads as a
comment.

```latex
%! title Fractions and roots
%! about One thing over another, and what stands under a root.
%! needs powers-indices display-math
A fraction is \verb|\frac{top}{bottom}|: two arguments, each in braces of its
own.

\begin{demo}
\[ \frac{a + b}{2} \]
\end{demo}

%! start
The solutions of $ax^2 + bx + c = 0$ are

%! goal A displayed formula with a fraction in it
%! want \[ \frac{...}{...} \]
%! hint A displayed formula stands between `\[` and `\]`.
%! hint `\frac` takes the top first: `\frac{top}{bottom}`.

%! bonus The cube root of 2, in a sentence
%! want $\sqrt[3]{2}$

%! solution
The solutions of $ax^2 + bx + c = 0$ are
\[ x = \frac{-b \pm \sqrt{b^2 - 4ac}}{2a}. \]

%! done In a sentence a fraction is set small. `\dfrac` sets it at full size there.
```

| Line | Meaning |
|---|---|
| `%! title …` | What the lesson is called. Required |
| `%! about …` | One sentence for the map |
| `%! needs id id …` | The lessons it builds on. They have to come before it in the course. Said in the room, with links, for those that are not solved; never enforced |
| *(text up to `%! start`)* | The lesson itself: a note. Keep it to what one screen shows |
| `%! start` | The lines after it are what the editor begins with. It may hold what is to be mended |
| `%! goal …` | Something the lesson asks, in words. The `%!` lines after it say how it is met |
| `%! bonus …` | A goal that is offered and asked of nobody |
| `%! hint …` | A hint for the goal above. Several are given one at a time, in this order |
| `%! solution` | The lines after it are one way to write it: what “Show the answer” shows. Required |
| `%! done …` | Said when the lesson is solved: what to take away, or what there is beyond it |

In `title`, `about`, `goal`, `bonus`, `hint` and `done`, text between
backticks is shown as code and text between dollar signs is typeset as a
formula (`\$` is a dollar sign).

### How a goal is met

Every line of a goal has to hold.

| Line | Holds when |
|---|---|
| `%! want <pattern>` | the pattern is found in the note (see below) |
| `%! count n` | …at least `n` times |
| `%! absent` | …not at all: for what a lesson asks to be taken out |
| `%! exact` | a formula of the note is the pattern from end to end, not just somewhere in it |
| `%! defines \name [n]` | the note defines the command, with `n` arguments if that is said |
| `%! uses \name …` | the note uses these commands of its own. Beside a `want` it asks more: the formulas the pattern finds are *written with* one of them (see below) |
| `%! refers kind` | a reference of the note leads to a thing of this kind that has a number: `equation`, `section`, `theorem`, `figure`, `table`, `item`, a kind of theorem by its name (`lemma`, `definition`, `corollary`, …), or `any` |
| `%! words n`, `%! paragraphs n` | the note has that many, at least. A word has a letter or a digit in it; a paragraph that goes on after a displayed formula is still that paragraph |
| `%! text …` | this is on the page as it is written here, punctuation and all, the marks a command prints (`\enquote{…}`) among them; only the case of the letters and the spacing do not count (one per line) |
| `%! has title author date contents` | the note prints these. A title block prints the day itself where the note says no date, and none where it says `\date{}` |
| `%! language he` | the note is in that language |
| `%! clean` | the engine has no error and no warning to report |

A **pattern** is LaTeX, with `...` where anything may stand:

```latex
\textbf{important}                          words in bold, whatever else they are
\section{...}                               a heading of that level
\begin{enumerate} \item ... \item ... \item ... \end{enumerate}
                                            a numbered list of three items or more
\[ \frac{...}{...} \]                       a displayed formula with a fraction in it
$\sqrt[3]{2}$                               that root, in a sentence
\begin{theorem} ... \end{theorem}           a theorem
```

It is read by the parser that reads the note, and compared with what the note
is:

- *Blocks.* A heading is a heading of that level, a list a list of that kind
  with at least those items in that order, a theorem a theorem. An environment
  that the note declares is what it is declared as: after
  `\newtheorem{thm}{Theorem}`, a `thm` is a theorem. Blocks that a pattern
  names one after another are looked for in that order, at any depth, each
  after the one before it and not inside it: a proof that is asked for after a
  theorem is not one written into the theorem.
- *Words.* Compared without their case and without the punctuation around
  them, each with the styles it is written in. The words of a title block and
  of the label of an item (`\item[…]`) are words of the note.
- *Formulas.* Spacing, the sizes of delimiters and braces around a single
  thing say nothing; `\le` is `\leq`, `\dfrac` is `\frac`. A sign typed as it
  looks is the command it is (`≤` is `\le`, `ε` is `\varepsilon`, `ℕ` is
  `\mathbb{N}`), and so is what KaTeX reads as something longer (`\N`, `\R`,
  `\Bbb`); a font and what it is given are one thing, however the braces
  stand (`{\mathbb N}`). A `&` says nothing where the pattern aligns nothing,
  and a line that is ended and never begun (`\\` before `\end`) is no line.
  What is left is looked for anywhere in a formula of the note, also inside a
  fraction or under a root, unless the goal is `exact`. A pattern that says
  `\left` asks for it.
- *Displayed formulas.* `\[ … \]` in a pattern is any displayed formula.
  `\begin{equation}` is one that has a number, whatever gives it the number
  (`equation`, `align`, `gather`, a `\tag`): `equation*` has none. Any other
  environment asks for itself, starred or not.

**Written with a command.** A lesson that teaches a command of one's own often
begins with the formulas already there, typed out by hand, and asks for them
to be written with the command. `want` alone would hold from the start, and
`uses` alone by one use anywhere. Together they ask for what is meant:

```latex
%! goal The triangle inequality, written with it
%! want $|x + y| \le |x| + |y|$
%! uses \abs
```

holds when a formula of the note shows that, was written with `\abs`, and has
nothing typed out in it that `\abs` would have written. `$\abs{x + y} \le |x|
+ |y|$` is not there yet. With several commands in `uses`, one of them in the
formula is enough, and each is still asked of the note.

Write the goal for what should be on the page, and no narrower: a learner who
finds another way to the same page is right. Where the way is the lesson (a
matrix with `pmatrix`, brackets that grow with `\left`), say so in the words
of the goal.

The checker reads a page and not a mind. It takes `\begin{cases}` with two
cases for a definition by cases whatever the cases say, `$2x > 0$` where
`$x > 0$` is asked, since the one is in the other, and three empty `\item`s
for a list of three. A lesson asks for enough that what passes is what was
taught.

### Examples that can be tried

A `demo` environment shows what was typed and, beside it, what that gives:

```latex
\begin{demo}
$\sqrt{2}$, \quad $\sqrt[3]{x + 1}$
\end{demo}
```

In the room the typed half is a field. Changing it compiles that piece by
itself (`compile_aside`) and shows the result; a mistake is said under the
field; ↺ puts the example back. An example knows only what it defines itself,
so write each to stand alone. In a note, and on paper, a `demo` is the text as
it stands, next to its result.

### What the tests ask of every lesson

`tests/python/test_lessons.py` reads every file in `lessons/` and fails if

- the index names a file that is not there, a file is in no chapter or in two,
  or the folder holds anything besides the lessons and their index;
- a line cannot be read, or a goal does not say how it is met;
- the lesson's own text or its solution does not compile cleanly;
- the solution does not meet a goal that is asked (a bonus need not be met);
- a goal, asked or offered, is met before a word is typed;
- a goal wants nothing in particular (`%! want ...`);
- a lesson builds on one that does not come before it;
- the lesson has no `about`, no `done`, no example (`demo`) in its text, or no
  hint for anything it asks;
- an example does not compile cleanly by itself: once a reader changes it, it
  is compiled alone, so it cannot use a command or a label of the text around
  it;
- a backtick or a dollar sign in what is said to the reader is never closed, or
  a formula there cannot be typeset.

So a new lesson is checked by `npm test` as soon as its file is there. The
browser test opens lessons through the interface, changes an example, writes
an answer and looks at what is kept.

## What is kept

Under `lemma.lessons` in the browser's storage, beside the settings:

```json
{
  "done":   { "first-words": { "at": 1798572672199, "helped": false, "starred": true } },
  "drafts": { "fractions-roots": "The solutions of …" },
  "seen":   { "fractions-roots": true },
  "last":   "fractions-roots"
}
```

`helped` says that the answer was looked at before the lesson was solved,
`starred` that everything beyond the lesson was done as well. A lesson that
was solved stays solved, whatever is written in it afterwards, and one that
was once solved without a look at the answer stays so.

`seen` marks a draft that was written after a look at the answer. A lesson
that opens again with such a text is not solved alone by it: opening a lesson
does nothing, so it changes nothing. Begun again (“Start over”) and written
without the answer, the lesson is solved alone.

A draft that is the text the lesson began with is not kept. Neither is one of
more than 20,000 characters, and what was kept of that lesson before goes
with it: the lesson does not open with an older text than the last.

Two tabs write to it without undoing each other, and one shows on its map what
the other solved. Where both have the same lesson open, a tab with nothing of
its own in it shows what the other wrote, so that it does not put its older
text back. “Forget what I did”, on the map, empties everything after a
question, in every tab. Where the browser stores nothing (its storage is
closed to the page, or full), all of this holds until the tab is closed.
Nothing of it leaves the browser.

## Settings and commands

| Setting | |
|---|---|
| Lessons → Check as you type (`lessons.live`) | Off: the text is looked at when asked, with the Check button or the key of “Compile now” |
| Lessons → Keep what you wrote (`lessons.drafts`) | Off: a lesson opens as it came |

The room's editor is the notes' editor: every setting of the editor, the
suggestions, the theme and the keys counts there too, Vim and Emacs included.

| Command | Key |
|---|---|
| Show the lessons, or go back to the notes | Ctrl+Alt+L |
| Go on with the lessons where you were | |
| Go to a lesson… (a page of the palette) | |
| Show all the lessons | |
| Give a hint for this lesson | |
| Show or hide the answer of this lesson | |
| Start this lesson over… | |
| Open the next lesson, Open the lesson before this one | |

Like every command they are in the palette and can be given keys in the
settings. In a lesson the commands of the source go to the lesson's text, and
what is about the open note (print, download, the panes) is not offered.
