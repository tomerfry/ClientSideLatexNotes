import json
import re
import time
import unittest
from html import unescape

from _engine import ROOT, codes, compile_tex, html

from texnotes import api, compiler
from texnotes.compiler import parse_note
from texnotes.knowledge import knowledge
from texnotes.lessons import (
    CHECKS, MAX_FORMULA, REFERS, SIGNS, SPELLED, Formula, Reading, check, lesson_problems, pattern_of, read_lesson,
)

LESSONS = ROOT / "lessons"


def met(source, **goal):
    return check(source, [goal])["goals"][0]["met"]


def found(source, **goal):
    return check(source, [goal])["goals"][0]["found"]


class WordsTest(unittest.TestCase):
    def test_a_word_in_a_style_is_found_however_the_style_was_typed(self):
        for source in (r"This is \textbf{important}.", r"This is {\bfseries important}.", r"This is \textbf{\emph{Important!}}",
                       r"\textbf{very important}", r"\section{This is \textbf{important}}"):
            with self.subTest(source):
                self.assertTrue(met(source, want=r"\textbf{important}"))

    def test_the_word_without_the_style_is_not(self):
        for source in ("This is important.", r"This is \emph{important}.", r"\textbf{unimportant}", ""):
            with self.subTest(source):
                self.assertFalse(met(source, want=r"\textbf{important}"))

    def test_words_are_compared_without_case_and_punctuation_and_in_their_order(self):
        self.assertTrue(met("The Neutral element, of a group: is unique!", want="the neutral element of a group is unique"))
        self.assertFalse(met("The element neutral", want="neutral element"))
        self.assertFalse(met(r"\textbf{very} important", want=r"\textbf{very important}"))

    def test_italics_however_they_are_asked_for_are_emphasis(self):
        for source in (r"\emph{x}", r"\textit{x}", r"{\itshape x}", r"{\em x}"):
            with self.subTest(source):
                self.assertTrue(met(source, want=r"\emph{x}"))

    def test_dots_stand_for_any_words(self):
        self.assertTrue(met("a b c", want="a ... c"))
        self.assertTrue(met("a c", want="a ... c"))
        self.assertFalse(met("a b", want="a ... c"))
        self.assertTrue(met(r"\emph{the limit exists}", want=r"\emph{... limit ...}"))
        self.assertTrue(met(r"\emph{limit}", want=r"\emph{... limit ...}"))
        self.assertFalse(met("the limit exists", want=r"\emph{... limit ...}"))

    def test_dots_alone_in_a_style_ask_for_something_in_that_style(self):
        self.assertTrue(met(r"\textbf{anything at all}", want=r"\textbf{...}"))
        self.assertFalse(met("nothing bold", want=r"\textbf{...}"))
        self.assertFalse(met(r"\textbf{}", want=r"\textbf{...}"))
        self.assertTrue(met(r"\textbf{\emph{both}}", want=r"\textbf{\emph{...}}"))
        self.assertFalse(met(r"\textbf{one} \emph{other}", want=r"\textbf{\emph{...}}"))

    def test_what_is_styled_together_is_counted_once(self):
        self.assertEqual(found(r"\textbf{anything at all}", want=r"\textbf{...}"), 1)
        self.assertEqual(found(r"\textbf{one}, \textbf{two}", want=r"\textbf{...}"), 2)
        self.assertEqual(found(r"\textbf{a \emph{b} c}", want=r"\textbf{...}"), 1)
        self.assertEqual(found(r"\textbf{a \emph{b} c} and \emph{d}", want=r"\emph{...}"), 2)
        self.assertEqual(found(r"\verb|a b| \verb|c|", want=r"\texttt{...}"), 2)

    def test_count_and_absent(self):
        self.assertTrue(met(r"A \emph{b} and \emph{c}.", want=r"\emph{...}", count=2))
        self.assertFalse(met(r"A \emph{b}.", want=r"\emph{...}", count=2))
        self.assertTrue(met("A b.", want=r"\emph{...}", absent=True))
        self.assertFalse(met(r"A \emph{b}.", want=r"\emph{...}", absent=True))

    def test_escaped_characters_are_words(self):
        self.assertTrue(met(r"Cost: 100\% of \$5 \& more", want=r"100\% of \$5 \& more"))
        self.assertFalse(met(r"Cost: 100% of \$5 \& more", want=r"100\% of \$5 \& more"))

    def test_references_links_and_footnotes(self):
        self.assertTrue(met(r"See \eqref{eq:1}.", want=r"\eqref{...}"))
        self.assertFalse(met(r"See \ref{eq:1}.", want=r"\eqref{...}"))
        self.assertTrue(met(r"See \eqref{eq:1}.", want=r"\ref{...}"))
        self.assertTrue(met(r"See \ref{a}.", want=r"\ref{a}"))
        self.assertFalse(met(r"See \ref{b}.", want=r"\ref{a}"))
        self.assertTrue(met(r"A\footnote{See \url{https://example.org}.}", want=r"\url{...}"))
        self.assertTrue(met(r"A\footnote{Aside.}", want=r"\footnote{...}"))
        self.assertFalse(met("A (aside).", want=r"\footnote{...}"))
        self.assertTrue(met(r"\href{https://example.org}{there}", want=r"\url{...}"))

    def test_words_in_the_other_direction_are_the_same_words(self):
        self.assertTrue(met("\\usepackage[hebrew]{babel}\nהמילה word כאן", want="word"))
        self.assertTrue(met("A word in עברית here", want="עברית"))


class FormulaTest(unittest.TestCase):
    def same(self, pattern, formula, exact=False):
        return Formula(pattern, pattern=True).within(Formula(formula), exact)

    def test_spacing_and_braces_around_one_thing_say_nothing(self):
        for formula in ("x^2", "x^{2}", "x ^ 2", r"x^2\,", "{x}^{2}", r"\displaystyle x^2"):
            with self.subTest(formula):
                self.assertTrue(self.same("x^2", formula, exact=True))
        self.assertTrue(self.same(r"\frac{a}{b}", r"\frac ab", exact=True))
        self.assertTrue(self.same(r"\frac{a}{b}", r"\dfrac{a}{b}", exact=True))

    def test_grouping_that_changes_the_formula_does(self):
        self.assertFalse(self.same("x^{10}", "x^10"))
        self.assertFalse(self.same("a_{n+1}", "a_n+1"))
        self.assertFalse(self.same("x^2", "x^3"))
        self.assertFalse(self.same(r"\frac{a}{b}", "a/b"))

    def test_a_pattern_is_found_anywhere_unless_it_is_to_be_all(self):
        self.assertTrue(self.same("x^2", "y = x^2 + 1"))
        self.assertFalse(self.same("x^2", "y = x^2 + 1", exact=True))
        self.assertTrue(self.same(r"\frac{a}{b}", r"\sqrt{\frac{a}{b}}"))
        self.assertTrue(self.same(r"b^2 - 4ac", r"x = \frac{-b \pm \sqrt{b^2 - 4ac}}{2a}"))

    def test_dots_in_braces_are_one_argument_and_bare_dots_any_run(self):
        self.assertTrue(self.same(r"\frac{...}{...}", r"\frac{a+b}{2}"))
        self.assertTrue(self.same(r"\frac{...}{...}", r"\frac12"))
        self.assertFalse(self.same(r"\frac{...}{...}", r"\frac{a}"))
        self.assertTrue(self.same(r"\int_0^1 ...", r"\int_{0}^{1} x^2 \, dx"))
        self.assertTrue(self.same(r"\begin{pmatrix} ... & ... \\ ... & ... \end{pmatrix}", r"\begin{pmatrix} a & b \\ c & d \end{pmatrix}"))
        self.assertFalse(self.same(r"\begin{pmatrix} ... \end{pmatrix}", r"\begin{bmatrix} a \end{bmatrix}"))
        self.assertTrue(self.same("...", "anything"))

    def test_real_dots_in_a_note_are_not_the_command(self):
        self.assertTrue(self.same(r"1, \dots, n", r"1, \ldots, n"))
        self.assertFalse(self.same(r"1, \dots, n", "1, ..., n"))

    def test_an_index_and_a_power_go_in_either_order(self):
        self.assertTrue(self.same(r"\sum_{k=1}^{n}", r"\sum^{n}_{k=1} k"))
        self.assertTrue(self.same("x_1^2", "x^2_1", exact=True))

    def test_names_of_the_same_symbol_are_the_same(self):
        self.assertTrue(self.same(r"a \le b", r"a \leq b"))
        self.assertTrue(self.same(r"n \to \infty", r"n \rightarrow \infty"))
        self.assertTrue(self.same(r"|x|", r"\lvert x \rvert"))
        self.assertTrue(self.same(r"\varepsilon", r"\epsilon"))
        self.assertFalse(self.same(r"a \le b", r"a < b"))

    def test_a_sign_typed_as_it_looks_is_the_command_it_is(self):
        for typed, pattern in (("ε > 0", r"\varepsilon > 0"), ("x + 1/x ≥ 2", r"x + 1/x \ge 2"), ("n → ∞", r"n \to \infty"),
                               ("N ∈ ℕ", r"N \in \mathbb{N}"), ("a ≠ b", r"a \neq b"), ("∑_{k=0}^{∞} x^k", r"\sum_{k=0}^{\infty} x^k"),
                               ("a ≤ b", r"a \leq b"), ("a, …, z", r"a, \dots, z"), ("ϵ", r"\epsilon"), ("α × β", r"\alpha \times \beta")):
            with self.subTest(typed):
                self.assertTrue(self.same(pattern, typed))
                self.assertTrue(self.same(typed, pattern))
        self.assertFalse(self.same(r"a \le b", "a ≥ b"))
        self.assertFalse(self.same(r"N \in \mathbb{N}", "N ∈ ℤ"))

    def test_what_katex_reads_as_something_longer_is_that(self):
        for typed in (r"N \in \N", r"N \in \Bbb{N}", r"N \in \Bbb N", r"N\in{\mathbb N}", r"N \in \mathbb N", r"N \in \natnums",
                      r"N \in {\mathbb{N}}"):
            with self.subTest(typed):
                self.assertTrue(met(f"${typed}$", want=r"$N \in \mathbb{N}$"))
        self.assertTrue(met(r"$x \in \R$", want=r"$\mathbb{R}$"))
        self.assertTrue(met(r"$\mathbb{R}$", want=r"$\R$"), "in a pattern as in a note")
        self.assertFalse(met(r"$N \in \Z$", want=r"$N \in \mathbb{N}$"))
        self.assertFalse(met(r"$N \in \mathcal{N}$", want=r"$N \in \mathbb{N}$"))

    def test_a_name_the_note_gives_a_meaning_of_its_own_has_that_meaning(self):
        note = r"\newcommand{\N}{\mathcal{N}} $x \in \N$"
        self.assertFalse(met(note, want=r"$x \in \mathbb{N}$"))
        self.assertTrue(met(note, want=r"$x \in \mathcal{N}$"))

    def test_a_font_and_what_it_is_given_are_one_thing(self):
        self.assertTrue(self.same(r"\frac{...}{2}", r"\frac{\mathbb N}{2}"))
        self.assertTrue(self.same(r"\frac{...}{2}", r"\frac{\mathbb{N}}{2}"))
        self.assertTrue(self.same(r"x^{\mathrm{T}}", r"x^\mathrm{T}"))
        self.assertTrue(self.same(r"\mathbb{R}", r"\mathbb{R}^n"))
        self.assertTrue(self.same(r"\mathbb{...}", r"x \in \mathbb{R}"))
        self.assertFalse(self.same(r"\mathbb{R}", r"\mathbb{RP}"))
        self.assertFalse(self.same(r"\mathbb{R}", r"\mathcal{R}"))

    def test_the_signs_and_the_shorthand_are_the_ones_katex_reads_so(self):
        """Each sign is typed into a note as it looks: KaTeX has to read it as the command the checker takes it for."""
        katex = (ROOT / "vendor" / "katex" / "katex.js").read_text(encoding="utf-8")

        def typed(sign):
            code = ord(sign)
            forms = {sign, f"\\u{code:04X}", f"\\u{code:04x}"} | ({f"\\x{code:02X}", f"\\x{code:02x}"} if code < 256 else set())
            return "(?:" + "|".join(re.escape(form) for form in forms) + ")"

        self.assertGreater(len(SIGNS), 90)
        for sign, name in SIGNS.items():
            command = re.escape('"\\\\' + name + '"')
            # A symbol whose own character is read as well, a macro for the character, or a big operator by its character.
            ways = (f'"{typed(sign)}",{command},!0\\)', f'\\w\\("{typed(sign)}",{command}\\)', f'"{typed(sign)}":{command}')
            with self.subTest(sign):
                self.assertTrue(any(re.search(way, katex) for way in ways), f"KaTeX does not read {sign} as \\{name}")
        for name, (font, letter) in SPELLED.items():
            with self.subTest(name):
                if name.startswith("\\"):
                    self.assertIn('("\\' + name + '","\\' + font + "{" + letter + '}")', katex)
                else:
                    self.assertRegex(katex, '"%s","%s"\\)' % (letter, typed(name)))
        for short, long in (("Bbb", "mathbb"), ("bold", "mathbf"), ("frak", "mathfrak")):
            self.assertIn('"\\\\%s":"\\\\%s"' % (short, long), katex)

    def test_one_line_in_an_environment_that_aligns_is_that_line(self):
        self.assertTrue(Formula("a = b", pattern=True).within(Formula("a &= b")))
        self.assertFalse(Formula("a &= b", pattern=True).within(Formula("a = b")))
        self.assertTrue(met(r"\begin{align*} a^2 + b^2 &= c^2 \end{align*}", want=r"\[ a^2 + b^2 = c^2 \]"))
        self.assertTrue(met(r"\[ \begin{pmatrix} 1 & 0 \\ 0 & 1 \end{pmatrix} \]", want=r"\[ \begin{pmatrix} ... \\ ... \end{pmatrix} \]"))
        self.assertFalse(met(r"\[ \begin{pmatrix} 1 \\ 0 \end{pmatrix} \]", want=r"\[ \begin{pmatrix} ... & ... \\ ... \end{pmatrix} \]"))

    def test_a_line_that_is_ended_and_never_begun_is_no_line(self):
        cases = r"\[ \begin{cases} ... \\ ... \end{cases} \]"
        self.assertFalse(met(r"\[ f(x) = \begin{cases} 1 & x > 0 \\ \end{cases} \]", want=cases))
        self.assertTrue(met(r"\[ f(x) = \begin{cases} 1 & x > 0 \\ 0 & x \le 0 \end{cases} \]", want=cases))
        self.assertTrue(met(r"\[ f(x) = \begin{cases} 1 & x > 0 \\ 0 & x \le 0 \\ \end{cases} \]", want=cases))
        self.assertEqual(Formula(r"a \\").form(False), ["a"])

    def test_sizes_of_delimiters_say_nothing_unless_the_pattern_says_them(self):
        self.assertTrue(self.same(r"(\frac{a}{b})^2", r"\left( \frac{a}{b} \right)^2"))
        self.assertTrue(self.same(r"(\frac{a}{b})^2", r"\bigl( \frac{a}{b} \bigr)^2"))
        self.assertTrue(self.same(r"\left( \frac{...}{...} \right)", r"\left( \frac{a}{b} \right)^2"))
        self.assertFalse(self.same(r"\left( \frac{...}{...} \right)", r"( \frac{a}{b} )^2"))
        self.assertTrue(self.same(r"\frac{a}{b} |_0", r"\left. \frac{a}{b} \right|_0"))

    def test_the_frame_of_a_displayed_formula_and_its_number_are_not_the_formula(self):
        note = compile_note_formula(r"\begin{align} a &= b \label{x} \\ c &= d \end{align}")
        self.assertTrue(Formula(r"a &= b \\ c &= d", pattern=True).within(note, exact=True))

    def test_a_formula_too_long_or_too_deep_is_never_what_was_asked_and_never_an_error(self):
        deep = "{" * 900 + "x" + "}" * 900
        self.assertTrue(met(f"${deep}$", want="$x$"))
        self.assertFalse(met("$" + "{" * 5000 + "x" + "}" * 5000 + "$", want="$x$"))
        self.assertTrue(met("\\[" + "\\frac{1}{" * 300 + "x" + "}" * 300 + "\\]", want=r"\[ \frac{1}{x} \]"))
        self.assertFalse(met("$" + "x + " * MAX_FORMULA + "y$", want="$y$"))
        self.assertFalse(met("$" + "{" * 5000 + "$", want="$x$"))


def compile_note_formula(source):
    """The first displayed formula of a note, as the checker reads it."""
    return Reading(source).shapes[0].math


class OwnCommandsTest(unittest.TestCase):
    def test_a_command_of_the_note_is_what_it_stands_for(self):
        self.assertTrue(met(r"\newcommand{\R}{\mathbb{R}} $x \in \R$", want=r"$x \in \mathbb{R}$"))
        self.assertTrue(met(r"\newcommand{\norm}[1]{\lVert #1 \rVert} $\norm{x + y}$", want=r"$\|x + y\|$"))
        self.assertTrue(met(r"\newcommand{\half}{\frac{1}{2}}\newcommand{\quarter}{\half \cdot \half} $\quarter$",
                            want=r"$\frac{1}{2} \cdot \frac{1}{2}$"))

    def test_defines_and_uses(self):
        note = r"\newcommand{\R}{\mathbb{R}} $x \in \R$"
        self.assertTrue(met(note, defines="R"))
        self.assertTrue(met(note, defines=r"\R", args=0))
        self.assertFalse(met(note, defines="R", args=1))
        self.assertFalse(met(r"$x \in \mathbb{R}$", defines="R"))
        self.assertTrue(met(note, uses=["R"]))
        self.assertFalse(met(r"\newcommand{\R}{\mathbb{R}} $x \in \mathbb{R}$", uses=["R"]))
        self.assertTrue(met(r"\newcommand{\imp}[1]{\textbf{#1}} This is \imp{key}.", uses=[r"\imp"], want=r"\textbf{key}"))
        self.assertFalse(met(r"\newcommand{\imp}[1]{\textbf{#1}} This is \textbf{key}.", uses=["imp"]))

    def test_a_formula_asked_for_with_commands_is_one_written_with_them(self):
        """Asked for together, ``uses`` and ``want`` are one question. The text a lesson begins with has the formula already."""
        abs_ = r"\newcommand{\abs}[1]{\left| #1 \right|} "
        goal = {"uses": ["abs"], "want": r"$|xy| = |x| |y|$"}
        self.assertTrue(met(abs_ + r"$\abs{xy} = \abs{x} \abs{y}$", **goal))
        self.assertTrue(met(abs_ + r"So $\abs{xy} = \abs{x} \, \abs{y}$, as is known.", **goal))
        for note in (r"$|xy| = |x| |y|$",                       # nothing is rewritten
                     r"$\abs{xy} = |x| |y|$",                  # one pair of three is
                     r"$|xy| = \abs{x} \abs{y}$",
                     r"$|xy| = |x| |y|$ and $\abs{z}$",          # the command is used, and somewhere else
                     r"$\abs{xy} = \abs{x} \abs{z}$"):          # another formula
            with self.subTest(note):
                self.assertFalse(met(abs_ + note, **goal))
                self.assertEqual(found(abs_ + note, **goal), 0)
        # Each asked by itself is met as it was: the formula is there, and the command is used.
        self.assertTrue(met(abs_ + r"$|xy| = |x| |y|$ and $\abs{z}$", want=goal["want"]))
        self.assertTrue(met(abs_ + r"$|xy| = |x| |y|$ and $\abs{z}$", uses=["abs"]))

    def test_written_with_a_command_whatever_the_command_is_made_of(self):
        goal = {"uses": [r"\abs"], "want": r"\[ |x + y| \le |x| + |y| \]"}
        for define in (r"\newcommand{\abs}[1]{|#1|}", r"\newcommand{\abs}[1]{\lvert #1 \rvert}", r"\def\abs#1{\left|#1\right|}",
                       r"\newcommand{\bars}[1]{\left| #1 \right|}\newcommand{\abs}[1]{\bars{#1}}"):
            with self.subTest(define):
                self.assertTrue(met(define + r"\[ \abs{x + y} \le \abs{x} + \abs{y} \]", **goal))
                self.assertFalse(met(define + r"\[ \abs{x + y} \le |x| + |y| \]", **goal))
        # What a command stands for may itself be written with another: typed out, that is by hand as well.
        sets = r"\newcommand{\Z}{\mathbb{Z}}\newcommand{\Zp}{\Z_{+}} "
        positive = {"uses": ["Zp"], "want": r"$\mathbb{Z}_+$"}
        self.assertTrue(met(sets + r"$n \in \Zp$", **positive))
        self.assertFalse(met(sets + r"$n \in \Z_+$", **positive))
        self.assertFalse(met(sets + r"$\Zp \ni n \in \Z_{+}$", **positive))
        self.assertFalse(met(sets + r"$\Zp \ni n \in \mathbb{Z}_+$", **positive))

    def test_one_of_the_commands_is_enough_for_a_formula_and_each_is_asked_of_the_note(self):
        sets = r"\newcommand{\Z}{\mathbb{Z}}\newcommand{\Q}{\mathbb{Q}} "
        goal = {"uses": ["Z", "Q"], "want": r"integers $\mathbb{Z}$ ... rationals $\mathbb{Q}$"}
        self.assertTrue(met(sets + r"The integers $\Z$ are among the rationals $\Q$.", **goal))
        self.assertFalse(met(sets + r"The integers $\Z$ are among the rationals $\mathbb{Q}$.", **goal))
        self.assertFalse(met(sets + r"The integers $\mathbb{Z}$ are among the rationals $\mathbb{Q}$. $\Z \Q$", **goal))
        self.assertFalse(met(sets + r"The integers $\Z$ are among the rationals.", **goal))

    def test_a_command_that_stands_in_the_text_writes_the_formula_it_stands_for(self):
        goal = {"uses": ["Z"], "want": r"integers $\mathbb{Z}$"}
        for define in (r"\newcommand{\Z}{\ensuremath{\mathbb{Z}}}", r"\newcommand{\Z}{$\mathbb{Z}$}", r"\newcommand{\Z}{\(\mathbb{Z}\)}"):
            with self.subTest(define):
                self.assertTrue(met(define + r" The integers \Z{} are a ring.", **goal))
                self.assertFalse(met(define + r" The integers $\mathbb{Z}$ are a ring, \Z{} is.", **goal))
        self.assertTrue(met(r"\newcommand{\Z}{\ensuremath{\mathbb{Z}}} The integers $\Z$ are a ring.", **goal))
        display = {"uses": ["law"], "want": r"\[ a + b = b + a \]"}
        self.assertTrue(met(r"\newcommand{\law}{\[ a + b = b + a \]} Thus \law", **display))
        self.assertFalse(met(r"\newcommand{\law}{\[ a + b = b + a \]} Thus \[ a + b = b + a \] \law", **display, count=2))

    def test_what_is_not_to_be_there_is_looked_for_however_it_is_written(self):
        abs_ = r"\newcommand{\abs}[1]{\left| #1 \right|} "
        self.assertTrue(met(abs_ + r"$\abs{z}$", uses=["abs"], want=r"$|x|$", absent=True))
        self.assertFalse(met(abs_ + r"$\abs{z}$ and $|x|$", uses=["abs"], want=r"$|x|$", absent=True))
        self.assertFalse(met(abs_ + r"$\abs{x}$", uses=["abs"], want=r"$|x|$", absent=True))

    def test_a_command_that_says_nothing_itself_cannot_be_typed_out(self):
        self.assertTrue(met(r"\newcommand{\same}[1]{#1} $\same{x} + y$", uses=["same"], want="$x + y$"))
        self.assertTrue(met(r"\newcommand{\none}{} $x \none + y$", uses=["none"], want="$x + y$"))

    def test_a_command_is_used_wherever_the_note_prints_it(self):
        define = r"\newcommand{\Z}{\mathbb{Z}} "
        self.assertTrue(met(define + r"\title{On $\Z$}\maketitle", uses=["Z"]))
        self.assertFalse(met(define + r"\title{On $\Z$}", uses=["Z"]), "a title that is not printed says nothing")
        self.assertTrue(met(define + r"\begin{description}\item[$\Z$] the integers \end{description}", uses=["Z"]))
        self.assertTrue(met(define + r"Text\footnote{In $\Z$.}", uses=["Z"]))
        self.assertTrue(met(define + r"\section{The ring $\Z$}", uses=["Z"]))

    def test_a_command_that_stands_for_itself_is_followed_only_so_far(self):
        for note in (r"\newcommand{\a}{\a} $\a$", r"\newcommand{\a}{\b\b}\newcommand{\b}{\a\a} $\a$",
                     r"\newcommand{\a}[1]{\a{#1#1}} $\a{x}$"):
            with self.subTest(note):
                self.assertFalse(met(note, want="$y$"))

    def test_a_command_that_is_given_too_little_stays_as_it_is(self):
        self.assertFalse(met(r"\newcommand{\norm}[1]{\lVert #1 \rVert} $\norm$", want=r"$\|x\|$"))


class BlocksTest(unittest.TestCase):
    def test_a_formula_in_a_sentence_and_a_displayed_one_are_two_things(self):
        self.assertFalse(met(r"\[ x^2 \]", want="$x^2$"))
        self.assertFalse(met("$x^2$", want=r"\[ x^2 \]"))
        for source in (r"\[ x^2 \]", "$$ x^2 $$", r"\begin{equation} x^2 \end{equation}", r"\begin{equation*} x^2 \end{equation*}"):
            with self.subTest(source):
                self.assertTrue(met(source, want=r"\[ x^2 \]"))
        self.assertFalse(met(r"\[ x^2 \]", want=r"\begin{equation} ... \end{equation}"))
        self.assertTrue(met(r"\begin{equation} x^2 \end{equation}", want=r"\begin{equation} ... \end{equation}"))
        self.assertFalse(met("$x^2", want="$x^2$"))

    def test_equation_asks_for_a_number_whatever_gives_the_formula_one(self):
        numbered = (r"\begin{equation} a = b \end{equation}", r"\begin{align} a &= b \end{align}", r"\begin{gather} a = b \end{gather}",
                    r"\[ a = b \tag{1} \]", r"\begin{equation*} a = b \tag{$\ast$} \end{equation*}",
                    r"\begin{multline} a = b \end{multline}")
        plain = (r"\begin{equation*} a = b \end{equation*}", r"\[ a = b \]", r"\begin{align*} a &= b \end{align*}",
                 r"\begin{equation} a = b \nonumber \end{equation}", "$$ a = b $$", r"\begin{gather*} a = b \end{gather*}")
        for note in numbered:
            with self.subTest(note):
                self.assertTrue(met(note, want=r"\begin{equation} a = b \end{equation}"))
        for note in plain:
            with self.subTest(note):
                self.assertFalse(met(note, want=r"\begin{equation} a = b \end{equation}"))
        # A formula that is only displayed is asked for by \[ \], and by equation* as well.
        for note in (*numbered, *plain):
            with self.subTest(note):
                self.assertTrue(met(note, want=r"\[ a = b \]"))
                self.assertTrue(met(note, want=r"\begin{equation*} a = b \end{equation*}"))

    def test_an_equation_has_no_number_where_formulas_are_not_numbered(self):
        note, goals = r"\begin{equation} a = b \end{equation}", [{"want": r"\begin{equation} a = b \end{equation}"}]
        self.assertTrue(check(note, goals)["done"])
        self.assertFalse(check(note, goals, {"numberEquations": False})["done"])

    def test_the_other_frames_are_asked_for_by_their_names_numbered_or_not(self):
        self.assertTrue(met(r"\begin{align*} a &= b \\ c &= d \end{align*}", want=r"\begin{align} ... \\ ... \end{align}"))
        self.assertTrue(met(r"\begin{align} a &= b \\ c &= d \end{align}", want=r"\begin{align} ... \\ ... \end{align}"))
        self.assertFalse(met(r"\begin{gather} a = b \\ c = d \end{gather}", want=r"\begin{align} ... \\ ... \end{align}"))

    def test_what_comes_after_a_block_is_not_in_it(self):
        want = r"\begin{theorem} ... \end{theorem} \begin{proof} Clear \end{proof}"
        self.assertTrue(met(r"\begin{theorem} T \end{theorem} \begin{proof} Clear. \end{proof}", want=want))
        self.assertTrue(met(r"\begin{theorem} T \end{theorem} Words. \begin{itemize}\item \begin{proof} Clear. \end{proof}\end{itemize}",
                            want=want), "after it, at any depth")
        self.assertFalse(met(r"\begin{theorem} T \begin{proof} Clear. \end{proof} \end{theorem}", want=want))
        self.assertFalse(met(r"\begin{proof} Clear. \end{proof} \begin{theorem} T \end{theorem}", want=want))
        # What is asked for by itself is still found at every depth, and counted there.
        nested = r"\begin{itemize}\item a \begin{itemize}\item b \end{itemize}\end{itemize}"
        self.assertEqual(found(nested, want=r"\begin{itemize} \item ... \end{itemize}"), 2)
        self.assertTrue(met(nested, want=r"\begin{itemize} \item \begin{itemize} \item ... \end{itemize} \end{itemize}"))
        self.assertEqual(found(r"\section{A} \[ x \] \section{A} \[ x \]", want=r"\section{A} \[ x \]"), 2)

    def test_an_environment_of_the_note_s_own_is_what_it_is_declared_as(self):
        for note in (r"\begin{thm} Unique. \end{thm}", r"\newtheorem{satz}{Theorem} \begin{satz} Unique. \end{satz}",
                     r"\newtheorem{thm}{Theorem}[section] \begin{thm} Unique. \end{thm}",
                     r"\newtheorem*{main}{Theorem} \begin{main} Unique. \end{main}"):
            with self.subTest(note):
                self.assertTrue(met(note, want=r"\begin{theorem} unique \end{theorem}"))
                self.assertFalse(met(note, want=r"\begin{lemma} unique \end{lemma}"))
        self.assertTrue(met(r"\newtheorem{defn}{Definition} \begin{defn} A \emph{group}. \end{defn}",
                            want=r"\begin{definition} \emph{group} \end{definition}"))
        self.assertFalse(met(r"\newtheorem{satz}{Satz} \begin{satz} Unique. \end{satz}", want=r"\begin{theorem} unique \end{theorem}"))

    def test_headings_by_their_level_and_words(self):
        self.assertTrue(met(r"\section{Limits}", want=r"\section{Limits}"))
        self.assertTrue(met(r"\section*{On limits, and more}", want=r"\section{limits}"))
        self.assertFalse(met(r"\subsection{Limits}", want=r"\section{Limits}"))
        self.assertTrue(met(r"\section{Anything}", want=r"\section{...}"))

    def test_blocks_named_one_after_another_are_found_in_that_order(self):
        want = r"\section{...} \subsection{...}"
        self.assertTrue(met(r"\section{A} Words. \subsection{B}", want=want))
        self.assertFalse(met(r"\subsection{B}\section{A}", want=want))
        want = r"\begin{theorem} ... \end{theorem} \begin{proof} ... \end{proof}"
        self.assertTrue(met(r"\begin{theorem}[Fermat] T \end{theorem} Between. \begin{proof} P \end{proof}", want=want))
        self.assertFalse(met(r"\begin{proof} P \end{proof}\begin{theorem} T \end{theorem}", want=want))

    def test_a_list_has_at_least_the_items_asked_for_in_their_order(self):
        three = r"\begin{itemize} \item ... \item ... \item ... \end{itemize}"
        self.assertTrue(met(r"\begin{itemize}\item a \item b \item c \item d\end{itemize}", want=three))
        self.assertFalse(met(r"\begin{itemize}\item a \item b\end{itemize}", want=three))
        self.assertFalse(met(r"\begin{enumerate}\item a \item b \item c\end{enumerate}", want=three))
        second = r"\begin{enumerate} \item ... \item $x^2$ \end{enumerate}"
        self.assertTrue(met(r"\begin{enumerate}\item a \item $x^2$ here\end{enumerate}", want=second))
        self.assertFalse(met(r"\begin{enumerate}\item $x^2$ \item b\end{enumerate}", want=second))
        nested = r"\begin{enumerate} \item \begin{itemize} \item ... \end{itemize} \end{enumerate}"
        self.assertTrue(met(r"\begin{enumerate}\item a \begin{itemize}\item b\end{itemize}\end{enumerate}", want=nested))
        self.assertFalse(met(r"\begin{enumerate}\item a\end{enumerate}\begin{itemize}\item b\end{itemize}", want=nested))

    def test_theorems_by_their_environment_their_name_and_what_they_say(self):
        self.assertTrue(met(r"\begin{theorem} Every $x$. \end{theorem}", want=r"\begin{theorem} ... \end{theorem}"))
        self.assertFalse(met(r"\begin{lemma} Every $x$. \end{lemma}", want=r"\begin{theorem} ... \end{theorem}"))
        self.assertTrue(met(r"\begin{theorem}[Fermat, 1637] T \end{theorem}", want=r"\begin{theorem}[Fermat] ... \end{theorem}"))
        self.assertFalse(met(r"\begin{theorem} T \end{theorem}", want=r"\begin{theorem}[...] ... \end{theorem}"))
        definition = r"\begin{definition} \emph{...} \end{definition}"
        self.assertTrue(met(r"\begin{definition} A \emph{group} is a set. \end{definition}", want=definition))
        self.assertFalse(met(r"\begin{definition} A group is a set. \end{definition} \emph{x}", want=definition))

    def test_what_is_asked_for_may_stand_at_any_depth(self):
        self.assertTrue(met(r"\begin{proof} \begin{itemize} \item So \[ e = ef = f \] \end{itemize} \end{proof}",
                            want=r"\begin{proof} \[ e = ef = f \] \end{proof}"))
        self.assertTrue(met(r"\begin{center} \textbf{x} \end{center}", want=r"\textbf{x}"))

    def test_tables_by_their_rows_and_cells(self):
        two = r"\begin{tabular}{ll} ... & ... \\ ... & ... \end{tabular}"
        self.assertTrue(met(r"\begin{tabular}{|r|c|} \hline a & b \\ c & d \\ \hline \end{tabular}", want=two))
        self.assertFalse(met(r"\begin{tabular}{ll} a & b \end{tabular}", want=two))
        self.assertFalse(met(r"\begin{tabular}{l} a \\ b \end{tabular}", want=two))
        cell = r"\begin{tabular}{ll} $n$ & $2^n$ \end{tabular}"
        self.assertTrue(met(r"\begin{tabular}{rr} $n$ & $2^n$ \\ 1 & 2 \end{tabular}", want=cell))
        self.assertFalse(met(r"\begin{tabular}{rr} $2^n$ & $n$ \end{tabular}", want=cell))

    def test_figures_titles_contents(self):
        figure = r"\begin{figure}\includegraphics{a.png}\caption{The curve}\end{figure}"
        self.assertTrue(met(figure, want=r"\begin{figure} \caption{curve} \end{figure}"))
        self.assertFalse(met(figure, want=r"\begin{figure} \caption{line} \end{figure}"))
        self.assertTrue(met(r"\title{T}\maketitle\tableofcontents\section{A}", want=r"\maketitle \tableofcontents"))
        self.assertFalse(met(r"\tableofcontents\title{T}\maketitle", want=r"\maketitle \tableofcontents"))

    def test_verbatim_text(self):
        self.assertTrue(met("\\begin{verbatim}\n a  b\n\\end{verbatim}", want="\\begin{verbatim}\na b\n\\end{verbatim}"))
        self.assertFalse(met("\\begin{verbatim}\nc\n\\end{verbatim}", want="\\begin{verbatim}\na b\n\\end{verbatim}"))

    def test_a_pattern_is_read_once(self):
        self.assertIs(pattern_of(r"\textbf{once}"), pattern_of(r"\textbf{once}"))


class GoalsTest(unittest.TestCase):
    def test_refers(self):
        equation = r"\begin{equation}\label{eq:a} a=b \end{equation}"
        self.assertTrue(met(equation + r" See \eqref{eq:a}.", refers="equation"))
        self.assertFalse(met(equation + r" See \eqref{eq:b}.", refers="equation"))
        self.assertFalse(met(equation, refers="equation"))
        self.assertTrue(met(r"\section{A}\label{s} See \ref{s}.", refers="section"))
        self.assertFalse(met(r"\section{A}\label{s} See \ref{s}.", refers="equation"))
        self.assertTrue(met(r"\begin{lemma}\label{l} L \end{lemma} By \cref{l}.", refers="theorem"))
        self.assertTrue(met(r"\section{A}\label{s} See \ref{s}.", refers="any"))
        self.assertFalse(met(r"See \ref{s}.", refers="any"))

    def test_what_is_referred_to_has_a_number(self):
        starred = r"\begin{equation*}\label{eq:a} a=b \end{equation*} By \eqref{eq:a}."
        self.assertFalse(met(starred, refers="equation"))
        self.assertFalse(met(starred, refers="any"))
        for frame in ("equation", "align", "gather"):
            with self.subTest(frame):
                self.assertTrue(met(r"\begin{%s}\label{eq:a} a=b \end{%s} By \eqref{eq:a}." % (frame, frame), refers="equation"))
        self.assertTrue(met(r"\[ a = b \tag{$\ast$}\label{eq:a} \] By \eqref{eq:a}.", refers="equation"))
        self.assertFalse(met(r"\section*{A}\label{s} See \ref{s}.", refers="section"))
        self.assertFalse(met(r"Words.\label{w} See \ref{w}.", refers="any"))
        self.assertTrue(met(r"\section{Groups\label{s}} See \ref{s}.", refers="section"))
        self.assertTrue(met(r"\begin{figure}\caption{A circle.\label{f}}\end{figure} See \ref{f}.", refers="figure"))

    def test_refers_to_a_theorem_or_to_the_environment_it_is(self):
        lemma = r"\begin{lemma}\label{l} L \end{lemma} \begin{theorem}\label{t} T \end{theorem} "
        self.assertTrue(met(lemma + r"By Lemma~\ref{l}.", refers="lemma"))
        self.assertTrue(met(lemma + r"By Lemma~\ref{l}.", refers="theorem"), "a lemma is a theorem in what it is")
        self.assertFalse(met(lemma + r"By Theorem~\ref{t}.", refers="lemma"))
        self.assertTrue(met(lemma + r"By Theorem~\ref{t}.", refers="theorem"))
        self.assertTrue(met(r"\newtheorem{hilfssatz}{Lemma} \begin{hilfssatz}\label{l} L \end{hilfssatz} By \ref{l}.", refers="lemma"))
        self.assertTrue(met(r"\begin{lem}\label{l} L \end{lem} By \ref{l}.", refers="lemma"))
        self.assertFalse(met(r"\newtheorem*{lem}{Lemma} \begin{lem}\label{l} L \end{lem} By \ref{l}.", refers="lemma"),
                         "one that has no number")
        self.assertIn("lemma", REFERS)
        self.assertIn("definition", REFERS)

    def test_words_and_paragraphs(self):
        self.assertTrue(met("one two three four five", words=5))
        self.assertFalse(met("one two three four", words=5))
        self.assertEqual(found("one two $x$ three", words=5), 3)
        self.assertTrue(met("One.\n\nTwo.", paragraphs=2))
        self.assertFalse(met("One.\nTwo.", paragraphs=2))

    def test_a_word_has_a_letter_or_a_figure_in_it(self):
        self.assertEqual(found("a\n\nb " + "- " * 30, words=20), 2)
        self.assertEqual(found("In 1905, at 26 - or so.", words=5), 6)

    def test_a_paragraph_begins_once(self):
        self.assertEqual(found("One.\n\\[ x \\]\nand it goes on.", paragraphs=2), 1)
        self.assertEqual(found("One.\n\\[ x \\]\n\nTwo.", paragraphs=2), 2)
        self.assertEqual(found("One.\n\\begin{itemize}\\item a \\end{itemize}\n\nTwo.", paragraphs=2), 2)
        self.assertEqual(found("One.\n\n\\begin{center} Two. \\end{center}", paragraphs=2), 2)
        self.assertEqual(found("One.\n\n\\begin{quote} Two.\n\nThree. \\end{quote}", paragraphs=2), 3)
        self.assertEqual(found("One.\n\\begin{itemize}\\item a\n\n b \\end{itemize}", paragraphs=2), 1, "an item is no paragraph")

    def test_text_is_what_is_on_the_page_punctuation_and_all(self):
        self.assertTrue(met("He said ``hello'' --- and left.", text=["\u201chello\u201d", "\u2014"]))
        self.assertFalse(met('He said "hello" - and left.', text=["\u201chello\u201d"]))
        self.assertFalse(met("He said ``hello'' - and left.", text=["\u201chello\u201d", "\u2014"]))
        self.assertTrue(met("pages 3--7", text=["3\u20137"]))

    def test_marks_that_a_command_prints_are_on_the_page_as_well(self):
        self.assertTrue(met(r"She called it \enquote{a triumph}.", text=["\u201ca triumph\u201d"]))
        self.assertTrue(met(r"She called it \enquote{a \emph{triumph}}.", text=["\u201ca triumph\u201d"]))
        self.assertFalse(met(r"She called it a triumph.", text=["\u201ca triumph\u201d"]))

    def test_has(self):
        note = r"\title{T}\author{A}\maketitle\tableofcontents \section{S}"
        self.assertTrue(met(note, has=["title", "author", "contents"]))
        self.assertFalse(met(r"\maketitle", has=["title"]))
        self.assertFalse(met(r"\title{T}", has=["title"]))
        self.assertFalse(met(note, has=["a pony"]))

    def test_a_title_block_has_a_date_unless_the_note_says_none(self):
        """As it is printed: without \\date, the day itself."""
        self.assertTrue(met(r"\title{T}\maketitle", has=["date"]))
        self.assertIn("doc-date", html(r"\title{T}\maketitle"))
        self.assertTrue(met(r"\title{T}\date{May 1905}\maketitle", has=["date"]))
        self.assertFalse(met(r"\title{T}\date{}\maketitle", has=["date"]))
        self.assertNotIn("doc-date", html(r"\title{T}\date{}\maketitle"))
        self.assertFalse(met(r"\title{T}\date{May 1905}", has=["date"]))

    def test_what_a_title_says_is_said_by_the_note(self):
        self.assertTrue(met(r"\title{On \emph{groups}}\author{N. N.}\maketitle", want=r"on \emph{groups}"))
        self.assertFalse(met(r"\title{On \emph{groups}}", want=r"\emph{groups}"))
        self.assertEqual(found(r"\title{On groups}\maketitle One two.", words=4), 4)

    def test_language(self):
        hebrew = "\\begin{theorem} לכל $n$ מתקיים $n < 2^n$. \\end{theorem}"
        self.assertTrue(met(hebrew, language="he"))
        self.assertFalse(met("Many English words around it, more than the Hebrew ones. " + hebrew, language="he"))
        self.assertTrue(met("\\usepackage[hebrew]{babel} Many English words around it. " + hebrew, language="he"))

    def test_clean(self):
        self.assertTrue(met("Fine.", clean=True))
        self.assertFalse(met(r"See \ref{nowhere}.", clean=True))
        self.assertFalse(met("a_1", clean=True))

    def test_every_key_of_a_goal_has_to_hold(self):
        note = r"\newcommand{\R}{\mathbb{R}} $x \in \R$"
        self.assertTrue(met(note, defines="R", uses=["R"], want=r"$\mathbb{R}$"))
        self.assertFalse(met(note, defines="R", uses=["R"], want=r"$\mathbb{Q}$"))
        self.assertFalse(met(note, defines="Q", uses=["R"], want=r"$\mathbb{R}$"))

    def test_done_when_all_that_is_asked_is_met_and_a_bonus_is_asked_of_nobody(self):
        goals = [{"want": r"\textbf{...}"}, {"want": r"\emph{...}", "bonus": True}]
        self.assertEqual(check(r"\textbf{b}", goals), {"goals": [{"met": True, "found": 1}, {"met": False, "found": 0}], "done": True})
        self.assertFalse(check(r"\emph{e}", goals)["done"])
        self.assertFalse(check("x", [])["done"])
        self.assertFalse(check("x", [{"want": r"\emph{...}", "bonus": True}])["done"])

    def test_what_is_no_goal_is_not_met(self):
        self.assertEqual(check("x", ["nonsense", None])["goals"], [{"met": False, "found": None}] * 2)
        self.assertEqual(check("x", "nonsense"), {"goals": [], "done": False})

    def test_the_shared_preamble_of_the_reader_counts_as_the_note_does(self):
        self.assertTrue(check("$\\R$", [{"defines": "R"}], {"preamble": "\\newcommand{\\R}{\\mathbb{R}}"})["done"])


class ReadingALessonTest(unittest.TestCase):
    TEXT = """%! title Fractions and roots
%! about One thing over another.
%! needs powers display
A fraction is written \\verb|\\frac{top}{bottom}|.

% An ordinary comment stays in the guide.
\\begin{demo}
\\[ \\frac{a + b}{2} \\]
\\end{demo}

%! start
The mean of $a$ and $b$ is

%! goal A displayed formula with a fraction
%! want \\[ \\frac{...}{...} \\]
%! hint A displayed formula stands between `\\[` and `\\]`.
%! hint The top comes first.

%! goal Its own command, used
%! defines \\mean 2
%! uses \\mean \\half
%! text one
%! text two words
%! has title author
%! refers equation
%! language he
%! count 2
%! words 7
%! paragraphs 3
%! absent
%! exact
%! clean

%! bonus The cube root of 2
%! want $\\sqrt[3]{2}$

%! solution
The mean of $a$ and $b$ is
\\[ \\frac{a + b}{2} \\]

%! done You can now write any fraction.
"""

    def test_a_lesson_as_its_file_says_it(self):
        lesson = read_lesson(self.TEXT, "fractions")
        self.assertEqual(lesson["problems"], [])
        self.assertEqual((lesson["id"], lesson["title"], lesson["about"]), ("fractions", "Fractions and roots", "One thing over another."))
        self.assertEqual(lesson["needs"], ["powers", "display"])
        self.assertEqual(lesson["intro"], "A fraction is written \\verb|\\frac{top}{bottom}|.\n\n% An ordinary comment stays in the guide.\n"
                                          "\\begin{demo}\n\\[ \\frac{a + b}{2} \\]\n\\end{demo}")
        self.assertEqual(lesson["start"], "The mean of $a$ and $b$ is")
        self.assertEqual(lesson["solution"], "The mean of $a$ and $b$ is\n\\[ \\frac{a + b}{2} \\]")
        self.assertEqual(lesson["done"], "You can now write any fraction.")
        self.assertEqual(lesson["goals"][0], {
            "say": "A displayed formula with a fraction", "want": "\\[ \\frac{...}{...} \\]",
            "hints": ["A displayed formula stands between `\\[` and `\\]`.", "The top comes first."],
        })
        self.assertEqual(lesson["goals"][1], {
            "say": "Its own command, used", "hints": [], "defines": "mean", "args": 2, "uses": ["mean", "half"],
            "text": ["one", "two words"], "has": ["title", "author"], "refers": "equation", "language": "he", "count": 2, "words": 7,
            "paragraphs": 3, "absent": True, "exact": True, "clean": True,
        })
        self.assertEqual(lesson["goals"][2], {"say": "The cube root of 2", "hints": [], "bonus": True, "want": "$\\sqrt[3]{2}$"})
        json.dumps(lesson)

    def test_every_key_a_goal_can_have_is_one_the_checker_looks_at(self):
        keys = set(read_lesson(self.TEXT, "x")["goals"][1]) - {"say", "hints", "args", "count", "absent", "exact"}
        self.assertEqual(keys, set(CHECKS) - {"want"})

    def test_what_cannot_be_read_is_said_with_its_line(self):
        lesson = read_lesson("%! title T\n%! nonsense x\n%!\n%! want early\ntext\n%! goal G\nstray\n%! count x\n%! want a\n%! want b\n"
                             "%! refers a pony\n%! has a pony\n%! defines\n%! uses\n%! start\n%! solution now\n%! title Again\n", "bad")
        self.assertEqual(lesson["problems"], [
            "line 2: %! nonsense is not known",
            "line 3: %! is followed by nothing that is known",
            "line 4: %! want is not known here",
            "line 7: this text belongs to nothing (a goal is said in its %! lines)",
            "line 8: %! count needs a number",
            "line 10: this goal has a %! want already",
            "line 13: %! defines needs the name of a command, and may say how many arguments it takes",
            "line 14: %! uses needs to say what",
            "line 16: %! solution stands alone: what it holds begins on the next line",
            "line 17: %! title is said twice",
            "the goal \u201cG\u201d refers to a kind of thing that is not known: a pony",
            "the goal \u201cG\u201d asks for something that is not known: a",
            "the goal \u201cG\u201d asks for something that is not known: pony",
        ])

    def test_a_number_is_written_in_figures(self):
        """"²".isdigit() is true, and int("²") raises: the file is read all the same."""
        lesson = read_lesson("%! title T\n%! goal G\n%! want x\n%! count \u00b2\n%! goal H\n%! defines \\a \u00b2\n%! solution\nx\n", "t")
        self.assertEqual([problem for problem in lesson["problems"] if problem.startswith("line")],
                         ["line 4: %! count needs a number",
                          "line 6: %! defines needs the name of a command, and may say how many arguments it takes"])
        files = json.dumps([["t.tex", "%! title T\n%! goal G\n%! want x\n%! count \u00b2\n%! solution\nx\n"]])
        self.assertIn("line 4: %! count needs a number", json.loads(api.read_lessons(files))[0]["problems"])

    def test_a_lesson_with_nothing_in_it(self):
        self.assertEqual(read_lesson("", "")["problems"], [
            "the lesson has no name", "the lesson has no %! title", "the lesson has no %! solution",
            "the lesson asks for nothing: it has no %! goal",
        ])
        self.assertIn("the goal \u201cG\u201d does not say how it is met (%! want, %! defines, ...)",
                      read_lesson("%! title T\n%! goal G\n%! hint h\n%! solution\n", "x")["problems"])

    def test_what_is_wrong_with_a_lesson_that_reads(self):
        def problems(**parts):
            text = "%! title T\n{intro}\n%! start\n{start}\n%! goal G\n%! want {want}\n%! solution\n{solution}\n"
            defaults = {"intro": "Guide.", "start": "Words.", "want": r"\textbf{...}", "solution": r"\textbf{Words.}"}
            return lesson_problems(read_lesson(text.format(**{**defaults, **parts}), "x"))

        self.assertEqual(problems(), [])
        self.assertEqual(problems(start=r"a_1 \ref{nowhere}"), [])   # a start may be what is to be mended
        self.assertEqual(problems(solution="Words."), ["the solution does not meet the goal \u201cG\u201d"])
        self.assertEqual(problems(start=r"\textbf{Done.}"), ["the goal \u201cG\u201d is met before a word is typed"])
        self.assertEqual(problems(want="..."), ["the goal \u201cG\u201d wants nothing in particular: ...",
                                                "the goal \u201cG\u201d is met before a word is typed"])
        self.assertEqual(problems(intro=r"See \ref{nowhere}."),
                         ["its intro does not compile cleanly: reference to undefined label 'nowhere' (line 1)"])
        self.assertEqual(problems(solution=r"\textbf{a_1}"),
                         ["its solution does not compile cleanly: '_' is only allowed in math mode (line 1)"])

    def test_a_goal_that_is_only_offered_is_not_met_at_the_start_either(self):
        text = ("%! title T\nGuide.\n%! start\n$x$\n%! goal G\n%! want \\textbf{...}\n%! bonus B\n%! want $x$\n"
                "%! solution\n\\textbf{Words.} $x$\n")
        self.assertEqual(lesson_problems(read_lesson(text, "x")), ["the goal \u201cB\u201d is met before a word is typed"])


class CourseTest(unittest.TestCase):
    """The lessons that come with Lemma."""

    @classmethod
    def setUpClass(cls):
        cls.index = json.loads((LESSONS / "index.json").read_text(encoding="utf-8"))
        cls.order = [name for chapter in cls.index["chapters"] for name in chapter["lessons"]]
        cls.lessons = {name: read_lesson((LESSONS / f"{name}.tex").read_text(encoding="utf-8"), name) for name in cls.order}

    def test_the_index_lists_the_files_that_are_there_each_once(self):
        self.assertEqual(sorted(self.order), sorted(path.stem for path in LESSONS.glob("*.tex")))
        self.assertEqual(len(self.order), len(set(self.order)))
        self.assertEqual(sorted(path.name for path in LESSONS.iterdir() if path.suffix != ".tex"), ["index.json"])

    def test_the_course_and_every_chapter_say_what_they_are(self):
        self.assertTrue(self.index["title"] and self.index["about"])
        ids = [chapter["id"] for chapter in self.index["chapters"]]
        self.assertEqual(len(ids), len(set(ids)))
        for chapter in self.index["chapters"]:
            with self.subTest(chapter["id"]):
                self.assertRegex(chapter["id"], r"^[a-z][a-z0-9-]*$")
                self.assertTrue(chapter["title"] and chapter["about"] and chapter["lessons"])

    def test_every_lesson_reads_and_can_be_solved_and_is_not_solved_at_the_start(self):
        for name, lesson in self.lessons.items():
            with self.subTest(name):
                self.assertRegex(name, r"^[a-z][a-z0-9-]*$")
                self.assertEqual(lesson_problems(lesson), [])
                self.assertTrue(lesson["about"] and lesson["done"] and lesson["intro"])

    def met_of(self, name, text):
        return [goal["met"] for goal in check(text, self.lessons[name]["goals"])["goals"]]

    def changed(self, text, old, new):
        self.assertIn(old, text)
        return text.replace(old, new)

    def test_a_formula_that_was_there_from_the_start_is_not_yet_written_with_the_command(self):
        """Every step a learner takes on the way, and what was once solved by adding a use somewhere else."""
        start = self.lessons["arguments"]["start"]
        define = "\\newcommand{\\abs}[1]{\\left| #1 \\right|}\n"
        self.assertEqual(self.met_of("arguments", define + start), [True, False, False])
        one_pair = self.changed(start, "$|xy| = |x| |y|$", "$\\abs{xy} = |x| |y|$")
        self.assertEqual(self.met_of("arguments", define + one_pair), [True, False, False])
        product = self.changed(start, "$|xy| = |x| |y|$", "$\\abs{xy} = \\abs{x} \\abs{y}$")
        self.assertEqual(self.met_of("arguments", define + product), [True, True, False])
        self.assertEqual(self.met_of("arguments", define + start + " $\\abs{z}$"), [True, False, False])

        start = self.lessons["new-commands"]["start"]
        define = "\\newcommand{\\Q}{\\mathbb{Q}}\n\\newcommand{\\C}{\\mathbb{C}}\n"
        self.assertEqual(self.met_of("new-commands", define + start), [True, True, False])
        self.assertEqual(self.met_of("new-commands", define + start + " $\\Q \\C$"), [True, True, False])
        rationals = self.changed(start, "$\\mathbb{Q}$", "$\\Q$")
        self.assertEqual(self.met_of("new-commands", define + rationals), [True, True, False])
        both = self.changed(rationals, "$\\mathbb{C}$", "$\\C$")
        self.assertEqual(self.met_of("new-commands", define + both), [True, True, True])

    def test_a_lesson_on_commands_of_one_s_own_asks_for_names_the_page_does_not_draw_by_itself(self):
        """A name the renderer knows would be drawn before it is defined, and nothing would say why to define it."""
        drawn = {name[1:] for name in SPELLED if name.startswith("\\")}
        self.assertLessEqual({"N", "Z", "R"}, drawn)
        asked = [goal["defines"] for goal in self.lessons["new-commands"]["goals"] if goal.get("defines")]
        self.assertEqual(len(asked), 2)
        for name in asked:
            self.assertNotIn(name, drawn)
        self.assertNotIn("F", drawn)   # the example of that lesson: taking its first line out is to break it

    def test_a_formula_without_a_number_has_none_and_any_frame_that_numbers_gives_one(self):
        solution = self.lessons["numbers-references"]["solution"]
        self.assertEqual(self.met_of("numbers-references", self.changed(solution, "{equation}", "{equation*}")), [False, False])
        for frame in ("align", "gather"):
            with self.subTest(frame):
                self.assertEqual(self.met_of("numbers-references", self.changed(solution, "{equation}", "{%s}" % frame)), [True, True])
        displayed = self.lessons["display-math"]["solution"]
        self.assertEqual(self.met_of("display-math", displayed), [True, False])
        self.assertEqual(self.met_of("display-math", self.changed(displayed, "\\[ a^2 + b^2 = c^2. \\]",
                                                                  "\\begin{equation*} a^2 + b^2 = c^2. \\end{equation*}")), [True, False])
        self.assertEqual(self.met_of("display-math", self.changed(displayed, "\\[ a^2 + b^2 = c^2. \\]",
                                                                  "\\begin{gather} a^2 + b^2 = c^2. \\end{gather}")), [True, True])

    def test_what_a_lesson_offers_does_not_undo_what_it_asks(self):
        """The proof, rewritten as its bonus invites, is still the proof."""
        solution = self.lessons["proofs"]["solution"]
        chain = self.changed(solution, "Then $e = ef$ because $f$ is neutral, and $ef = f$ because $e$ is. Hence $e = f$.",
                             "Then \\[ e = ef = f \\] because $f$ is neutral and $e$ is.")
        self.assertEqual(self.met_of("proofs", chain), [True, True])
        inside = self.changed(solution, "\\end{theorem}\n\n\\begin{proof}", "\n\\begin{proof}").replace("\\end{proof}", "\\end{proof}\n\\end{theorem}")
        self.assertEqual(self.met_of("proofs", inside), [False, False])

    def test_a_reference_leads_to_what_the_goal_names(self):
        solution = self.lessons["cross-references"]["solution"]
        self.assertEqual(self.met_of("cross-references", solution), [True, True])
        on_the_theorem = self.changed(self.changed(solution, "\\begin{lemma}\\label{lem:neutral}", "\\begin{lemma}"),
                                      "\\begin{theorem}", "\\begin{theorem}\\label{lem:neutral}")
        self.assertEqual(self.met_of("cross-references", on_the_theorem), [False, True])
        in_the_heading = self.changed(solution, "\\section{Groups}\\label{sec:groups}", "\\section{Groups\\label{sec:groups}}")
        self.assertEqual(self.met_of("cross-references", in_the_heading), [True, True])

    def test_another_way_to_the_same_page_is_right(self):
        """Answers that a review typed in, and that print what the lesson's own answer prints."""
        def other(name, old, new):
            return self.met_of(name, self.changed(self.lessons[name]["solution"], old, new))

        asked = lambda name: [not goal.get("bonus") for goal in self.lessons[name]["goals"]]  # noqa: E731
        self.assertEqual(other("special-characters", "``a triumph''", "\\enquote{a triumph}"), asked("special-characters"))
        self.assertEqual(other("symbols", "\\mathbb{N}", "\\N"), asked("symbols"))
        self.assertEqual(other("symbols", "\\mathbb{N}", "ℕ"), asked("symbols"))
        self.assertEqual(other("symbols", "\\varepsilon > 0", "ε > 0"), asked("symbols"))
        self.assertEqual(other("inline-math", "\\ge 2", "≥ 2"), asked("inline-math"))
        self.assertEqual(other("display-math", "\\[ a^2 + b^2 = c^2. \\]", "\\begin{align*} a^2 + b^2 &= c^2. \\end{align*}"),
                         asked("display-math"))
        theorems = self.lessons["theorems"]["solution"]
        own = "\\newtheorem{thm}{Theorem}\n\\newtheorem{defn}{Definition}\n" + self.changed(
            self.changed(theorems, "{definition}", "{defn}"), "{theorem}", "{thm}")
        self.assertEqual(self.met_of("theorems", own), asked("theorems"))

    def test_a_lesson_builds_on_lessons_that_come_before_it(self):
        seen = set()
        for name in self.order:
            with self.subTest(name):
                self.assertLessEqual(set(self.lessons[name]["needs"]), seen)
            seen.add(name)
        self.assertEqual(self.lessons[self.order[0]]["needs"], [])

    def test_the_guide_of_a_lesson_shows_what_it_talks_about(self):
        for name, lesson in self.lessons.items():
            with self.subTest(name):
                self.assertIn('class="env env-demo"', html(lesson["intro"]))

    def test_every_example_of_a_lesson_stands_by_itself(self):
        """An example can be changed, and is then compiled alone: without the rest of the lesson
        it has to be what it was, with nothing to complain about."""
        for name, lesson in self.lessons.items():
            shown = re.findall(r'<pre class="demo-source"[^>]*><code>(.*?)</code></pre>', html(lesson["intro"]), re.S)
            self.assertTrue(shown, name)
            for source in map(unescape, shown):
                with self.subTest(name, source=source):
                    self.assertEqual([(problem["code"], problem["message"]) for problem in compile_tex(source)["diagnostics"]], [])

    def test_what_is_said_about_a_goal_can_be_typeset(self):
        """Words for a person, with `code` and $formulas$ in them: each has to be closed."""
        for name, lesson in self.lessons.items():
            said = [lesson["about"], lesson["done"]]
            for goal in lesson["goals"]:
                said += [goal["say"], *goal["hints"]]
            for text in said:
                with self.subTest(name, text=text):
                    self.assertEqual(text.count("`") % 2, 0)
                    outside = "".join(text.split("`")[0::2])
                    self.assertEqual(outside.count("$") % 2, 0)
                    for formula in outside.split("$")[1::2]:
                        self.assertEqual(codes(f"${formula}$"), [])

    def test_a_goal_that_is_asked_has_a_hint_or_needs_none(self):
        for name, lesson in self.lessons.items():
            asked = [goal for goal in lesson["goals"] if not goal.get("bonus")]
            with self.subTest(name):
                self.assertTrue(any(goal["hints"] for goal in asked))


class DemoTest(unittest.TestCase):
    def test_what_was_typed_next_to_what_it_gives(self):
        page = html("\\begin{demo}\n  A fraction: $\\frac{a}{b}$ % a comment\n\n  \\textbf{bold} & <\n\\end{demo}")
        self.assertIn('<div class="env env-demo"><pre class="demo-source" dir="ltr"><code>A fraction: $\\frac{a}{b}$ % a comment\n\n'
                      "\\textbf{bold} &amp; &lt;</code></pre>", page)
        self.assertIn('<div class="demo-result"><p>A fraction: <span class="tex"', page)
        self.assertIn("<strong>bold</strong>", page)

    def test_it_is_an_environment_like_another(self):
        self.assertEqual(codes("\\begin{demo}\nx\n\\end{demo}"), [])
        self.assertEqual(codes("\\begin{demo}\nx"), ["unclosed-env"])
        self.assertIn("x", html("\\begin{demo}\nx"))
        numbered = html("\\begin{demo}\n\\begin{equation} a \\end{equation}\n\\end{demo}\n\\begin{equation} b \\end{equation}")
        self.assertIn("\\tag{2}", numbered)

    def test_the_source_of_a_demo_that_a_command_stands_for_is_what_it_became(self):
        page = html("\\newcommand{\\show}{\\begin{demo} $x$ \\end{demo}}\\show")
        self.assertIn('<pre class="demo-source" dir="ltr"><code>$x$</code></pre>', page)

    def test_the_source_is_written_from_the_left_in_a_note_from_the_right(self):
        page = html("\\usepackage[hebrew]{babel}\n\\begin{demo}\nמילים בעברית\n\\end{demo}")
        self.assertIn('<pre class="demo-source" dir="ltr"><code>מילים בעברית</code></pre>', page)

    def test_the_editor_suggests_it(self):
        self.assertIn("demo", [entry["label"] for entry in knowledge()["environments"]])


class ApiTest(unittest.TestCase):
    def test_lessons_cross_as_json(self):
        lessons = json.loads(api.read_lessons(json.dumps([["a", "%! title A\n%! goal G\n%! want x\n%! solution\nx\n"], ["b", ""]])))
        self.assertEqual([lesson["id"] for lesson in lessons], ["a", "b"])
        self.assertEqual(lessons[0]["problems"], [])
        self.assertIn("the lesson has no %! title", lessons[1]["problems"])

    def test_what_is_not_a_list_of_lessons_is_none(self):
        for text in ("", "nonsense", "{}", "[[1, 2, 3]]", "[null]"):
            with self.subTest(text):
                for lesson in json.loads(api.read_lessons(text)):
                    self.assertTrue(lesson["problems"])

    def test_what_is_written_in_a_lesson_is_compiled_and_checked_at_once(self):
        goals = json.dumps([{"want": r"\textbf{...}"}, {"want": "$x^2$", "bonus": True}])
        result = json.loads(api.compile_lesson(r"\textbf{b}", goals))
        self.assertEqual(result["lesson"], {"goals": [{"met": True, "found": 1}, {"met": False, "found": 0}], "done": True})
        self.assertEqual([block["html"] for block in result["blocks"]], [compile_tex(r"\textbf{b}")["blocks"][0]["html"]])
        self.assertGreaterEqual(result["stats"]["ms"], 0)
        self.assertEqual(json.loads(api.compile_lesson("x", "nonsense"))["lesson"], {"goals": [], "done": False})
        self.assertEqual(json.loads(api.compile_lesson("x", goals, "nonsense"))["lesson"]["done"], False)

    def test_a_check_never_raises(self):
        goals = json.dumps([{"want": "\\begin{itemize}" * 400}, {"want": "{" * 3000}, {"want": 7}, {"count": "x", "want": "a"}])
        for source in ("", "{" * 4000, "\\begin{itemize}\\item " * 300, "$" * 999, "\x00\ud83d"):
            with self.subTest(source[:20]):
                answer = json.loads(api.compile_lesson(source, goals))
                self.assertEqual(len(answer["lesson"]["goals"]), 4)
                self.assertNotIn("failed", answer["lesson"])

    def test_a_checker_that_fails_meets_nothing_and_the_text_is_shown_all_the_same(self):
        broken = api._lessons.check
        api._lessons.check = lambda *args, **more: 1 / 0
        try:
            result = json.loads(api.compile_lesson("Words.", json.dumps([{"want": "x"}])))
        finally:
            api._lessons.check = broken
        self.assertEqual(result["lesson"]["goals"], [{"met": False, "found": None}])
        self.assertFalse(result["lesson"]["done"])
        self.assertIn("ZeroDivisionError", result["lesson"]["failed"])
        self.assertIn("Words.", result["blocks"][0]["html"])

    def test_the_text_of_a_lesson_is_read_once(self):
        """What is ticked is what is shown: both are of one reading, and a long text is not read twice."""
        source = "\\newcommand{\\abs}[1]{|#1|} So $\\abs{x}$.\n\n\\begin{equation}\\label{e} a \\end{equation} By \\eqref{e}."
        goals = [{"uses": ["abs"], "want": "$|x|$"}, {"refers": "equation"}, {"words": 2}, {"want": "$y$"}, {"clean": True}]
        read, calls = compiler.parse_note, []

        def counted(*args):
            calls.append(args)
            return read(*args)

        compiler.parse_note = counted
        try:
            result = json.loads(api.compile_lesson(source, json.dumps(goals)))
        finally:
            compiler.parse_note = read
        self.assertEqual(len(calls), 1)
        self.assertEqual(result["lesson"], check(source, goals))
        self.assertEqual([goal["met"] for goal in result["lesson"]["goals"]], [True, True, True, False, True])
        self.assertEqual([block["html"] for block in result["blocks"]], [block["html"] for block in compile_tex(source)["blocks"]])

    def test_the_engine_fails_before_the_note_is_read(self):
        read = compiler.parse_note
        compiler.parse_note = lambda *args: 1 / 0
        try:
            result = json.loads(api.compile_lesson("Words.", json.dumps([{"want": "x"}])))
        finally:
            compiler.parse_note = read
        self.assertTrue(result["crashed"])
        self.assertEqual(result["lesson"]["goals"], [{"met": False, "found": None}])
        self.assertFalse(result["lesson"]["done"])
        self.assertIn("failed", result["lesson"])

    def test_what_is_not_text_is_an_empty_note(self):
        """The page sends text. Whoever calls with less is answered all the same."""
        for answer in (api.compile_lesson(None, "[]"), api.compile_lesson("x", "[]", 5), api.compile_note(None),
                       api.compile_note("x", 5), api.compile_lesson(7, None, [])):
            with self.subTest(answer[:40]):
                self.assertNotIn("crashed", json.loads(answer))

    def test_what_is_suggested_goes_by_the_labels_of_the_text_being_written(self):
        """In a note and in a lesson. What is shown beside it (a guide, an example) does not change that."""
        labelled = "\\begin{equation}\\label{eq:%s} a \\end{equation}"
        api.compile_note(labelled % "note")
        self.assertEqual(list(api._tables["labels"]), ["eq:note"])
        api.compile_aside(labelled % "guide")
        self.assertEqual(list(api._tables["labels"]), ["eq:note"])
        api.compile_lesson(labelled % "lesson", "[]")
        self.assertEqual(list(api._tables["labels"]), ["eq:lesson"])
        aside = json.loads(api.compile_aside(labelled % "guide"))
        self.assertEqual(list(aside["labels"]), ["eq:guide"])
        self.assertNotIn("lesson", aside)

    def test_lists_in_lists_are_looked_for_in_lists_in_lists_in_good_time(self):
        """Every depth of the one at every depth of the other: asked once each, or it takes for ever."""
        nested = "\\begin{itemize}\\item x \\begin{enumerate}\\item y " * 40
        goals = json.dumps([{"want": "\\begin{itemize}\\item " * 400}, {"want": "\\begin{itemize}\\item ... \\begin{enumerate}\\item ..." * 30}])
        started = time.perf_counter()
        answer = json.loads(api.compile_lesson(nested, goals))["lesson"]
        self.assertLess(time.perf_counter() - started, 20)
        self.assertNotIn("failed", answer)


class ReadingANoteTest(unittest.TestCase):
    def test_reading_a_note_is_what_compiling_it_begins_with(self):
        source = "\\section{A}\\label{a} See \\ref{a} and \\ref{b}.\n\n\\newcommand{\\x}{y} \\x"
        state, nodes = parse_note(source)
        result = compile_tex(source)
        self.assertEqual([item["code"] for item in state.diagnostics], [item["code"] for item in result["diagnostics"]])
        self.assertEqual(len(nodes), len(result["blocks"]))
        self.assertEqual(state.used_macros, {"x"})


if __name__ == "__main__":
    unittest.main()
