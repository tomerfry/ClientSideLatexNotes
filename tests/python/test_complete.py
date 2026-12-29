"""Completion: what can be typed at a position, and what the thing at a position is."""

import json
import time
import unittest
from unittest import mock

from _engine import ROOT, compile_tex

from texnotes import api
from texnotes import complete as completion
from texnotes.complete import Scan, argument_at, complete, describe, mode_at

CURSOR = "\u2038"
SAMPLE = (ROOT / "tests" / "fixtures" / "sample.tex").read_text(encoding="utf-8")
MODES = json.loads((ROOT / "tests" / "fixtures" / "modes.json").read_text(encoding="utf-8"))
ARGUMENTS = json.loads((ROOT / "tests" / "fixtures" / "arguments.json").read_text(encoding="utf-8"))

NOTE = r"""\newcommand{\R}{\mathbb{R}}
\newcommand{\norm}[1]{\lVert #1 \rVert}
\newcommand{\pair}[2][x]{\langle #1, #2 \rangle}
\DeclareMathOperator{\tr}{tr}
\def\half#1{\frac{#1}{2}}
\newtheorem{thm}{Theorem}
\newenvironment{boxed}[1]{\textbf{#1}}{}
\section{Intro}\label{sec:intro}
\begin{thm}\label{thm:main} Every $x \in \R$ is real. \end{thm}
\begin{equation}\label{eq:one} a^2 + b^2 = c^2 \end{equation}
\begin{align}
  x &= 1 \label{eq:x} \\
  y &= 2 \label{eq:y}
\end{align}
\begin{figure}\caption{A plot of $f$}\label{fig:plot}\end{figure}
\begin{enumerate}\item first \label{it:first} \item second\end{enumerate}
See HERE
\begin{thebibliography}{9}
\bibitem{knuth84} D. Knuth, \emph{The TeXbook}, 1984.
\bibitem[Lam94]{lamport} L. Lamport, LaTeX.
\end{thebibliography}
"""


def split(source: str) -> tuple[str, int]:
    pos = source.index(CURSOR)
    return source.replace(CURSOR, ""), pos


def ask(source: str, tables: dict | None = None, **options):
    """complete() at the cursor mark of ``source``."""
    text, pos = split(source)
    return complete(text, pos, options, tables)


def in_note(typed: str, **options):
    """complete() with ``typed`` in the place of HERE in the note, after compiling it as the app has."""
    tables = {"labels": compile_tex(NOTE.replace("HERE", ""))["labels"]}
    return ask(NOTE.replace("HERE", typed), tables, **options)


def labels(answer) -> list[str]:
    return [item["label"] for item in answer["items"]]


def item(answer, label: str) -> dict:
    return next(item for item in answer["items"] if item["label"] == label)


class CommandTest(unittest.TestCase):
    def test_a_backslash_asks_for_a_command_of_the_mode(self):
        for source, mode in (("$\\al\u2038$", "math"), ("words \\tex\u2038", "text"), ("\\[ \\\u2038 \\]", "math"),
                             ("\\newcommand{\\x}{\\al\u2038}", "any")):
            with self.subTest(source=source):
                answer = ask(source)
                self.assertEqual((answer["context"], answer["mode"]), ("command", mode))

    def test_the_range_is_the_command_being_typed(self):
        answer = ask("Let $x + \\alp\u2038$")
        self.assertEqual((answer["from"], answer["to"]), (9, 13))
        answer = ask("$\\\u2038$")
        self.assertEqual((answer["from"], answer["to"]), (1, 2))

    def test_the_fixed_commands_are_not_sent_only_the_notes_own(self):
        self.assertEqual(ask("$\\al\u2038$")["items"], [])
        self.assertEqual(labels(in_note("$\\\u2038$")), ["\\R", "\\norm", "\\pair", "\\tr", "\\half"])

    def test_plain_text_asks_for_nothing(self):
        for source in ("plain\u2038 text", "\u2038", "$x + y\u2038$", "a \\\\\u2038", "50\\%\u2038", "a \\\\al\u2038"):
            with self.subTest(source=source):
                self.assertIsNone(ask(source))

    def test_asked_for_outright_it_completes_the_word_as_a_command(self):
        answer = ask("some tex\u2038", explicit=True)
        self.assertEqual((answer["context"], answer["from"], answer["to"], answer["mode"]), ("command", 5, 8, "text"))
        self.assertEqual(ask("$\u2038$", explicit=True)["mode"], "math")

    def test_nothing_is_completed_in_a_comment_or_in_verbatim_text(self):
        for source in ("% \\al\u2038", "x % \\ref{\u2038}", "\\begin{verbatim}\n\\al\u2038\n\\end{verbatim}",
                       "\\begin{lstlisting}\n\n\\begin{\u2038", "\\verb|\\al\u2038|", "\\verb+\\ref{\u2038"):
            with self.subTest(source=source):
                self.assertIsNone(ask(source, explicit=True))

    def test_but_it_is_after_them(self):
        self.assertIsNotNone(ask("50\\% of \\al\u2038"))
        self.assertIsNotNone(ask("\\begin{verbatim}\n%\n\\end{verbatim}\n\\al\u2038"))
        self.assertIsNotNone(ask("\\verb|%| \\al\u2038"))
        self.assertIsNotNone(ask("% \\begin{verbatim}\n\n\\al\u2038"))

    def test_after_left_only_a_delimiter_makes_sense(self):
        for source in ("$\\left\\\u2038$", "$\\big\\la\u2038$", "$\\Biggr\\\u2038$"):
            with self.subTest(source=source):
                answer = ask(source)
                self.assertEqual((answer["only"], answer["items"]), ("delimiter", []))
        self.assertNotIn("only", ask("$\\left( \\\u2038$"))
        self.assertNotIn("only", ask("\\left\\\u2038"), "outside a formula \\left means nothing")

    def test_the_commands_the_note_uses_are_counted(self):
        used = ask("$\\alpha + \\alpha + \\beta$ \\textbf{x} \\begin{a}\\end{a} $\\\u2038$")["used"]
        self.assertEqual(used, {"alpha": 2, "beta": 1, "textbf": 1})
        many = ask("".join(f"\\cmd{chr(97 + i % 26)}{chr(97 + i // 26)} " for i in range(200)) + "\\\u2038")["used"]
        self.assertEqual(len(many), completion.MAX_USED)


class OwnDefinitionsTest(unittest.TestCase):
    def test_macros_say_how_they_are_called(self):
        answer = in_note("$\\\u2038$")
        self.assertEqual(item(answer, "\\R"), {
            "label": "\\R", "kind": "macro", "mode": "any", "rank": 8, "doc": "Defined on line 1.",
            "preview": "\\R", "definition": "\\mathbb{R}", "line": 1,
        })
        norm = item(answer, "\\norm")
        self.assertEqual((norm["detail"], norm["snippet"], norm["preview"]), ("{#1}", "\\norm{${1}}", "\\norm{a}"))
        pair = item(answer, "\\pair")       # its first argument is optional: only the second is asked for
        self.assertEqual((pair["detail"], pair["snippet"], pair["preview"]), ("[#1]{#2}", "\\pair{${1}}", "\\pair{a}"))
        half = item(answer, "\\half")
        self.assertEqual((half["detail"], half["snippet"], half["definition"]), ("{#1}", "\\half{${1}}", "\\frac{#1}{2}"))
        self.assertEqual(item(answer, "\\tr")["doc"], "An operator. Defined on line 4.")
        self.assertEqual(item(answer, "\\tr")["definition"], "\\operatorname{tr}")

    def test_every_way_of_defining_is_seen(self):
        source = ("\\renewcommand\\a{1} \\providecommand{\\b}{2} \\DeclareRobustCommand{\\c}[2]{3} \\newcommand*{\\d}{4}"
                  " \\gdef\\e#1#2{5} \\DeclareMathOperator*{\\f}{f} \\\u2038")
        answer = ask(source)
        self.assertEqual(labels(answer), ["\\a", "\\b", "\\c", "\\d", "\\e", "\\f"])
        self.assertEqual(item(answer, "\\c")["detail"], "{#1}{#2}")
        self.assertEqual(item(answer, "\\e")["snippet"], "\\e{${1}}{${2}}")

    def test_let_gives_a_command_another_name(self):
        answer = ask("\\newcommand{\\half}[1]{\\frac{#1}{2}}\n\\let\\eps\\varepsilon\n\\let\\h=\\half\n"
                     "\\let \\dd = \\partial\n$\\\u2038$")
        self.assertEqual(labels(answer), ["\\half", "\\eps", "\\h", "\\dd"])
        self.assertEqual(item(answer, "\\eps"), {
            "label": "\\eps", "kind": "macro", "mode": "any", "rank": 8, "doc": "Defined on line 2.",
            "preview": "\\eps", "definition": "\\varepsilon", "line": 2,
        })
        h = item(answer, "\\h")                   # the note's own macro, as it is so far: its arguments come along
        self.assertEqual((h["snippet"], h["definition"], h["line"]), ("\\h{${1}}", "\\frac{#1}{2}", 3))
        self.assertEqual(item(answer, "\\dd")["definition"], "\\partial")
        self.assertEqual(labels(ask("\\letter\\foo \\lettrine\\x \\\u2038")), [])     # other commands that start alike
        self.assertEqual(labels(ask("\\let\\a\n\\\u2038")), ["\\a"])                    # half typed: a name, no meaning yet

    def test_paired_delimiters_are_macros_of_the_note(self):
        answer = ask("\\DeclarePairedDelimiter\\abs{\\lvert}{\\rvert}\n"
                     "\\DeclarePairedDelimiter{\\norm}{\\lVert}{\\rVert}\n"
                     "\\DeclarePairedDelimiterX{\\inner}[2]{\\langle}{\\rangle}{#1, #2}\n$\\\u2038$")
        self.assertEqual(labels(answer), ["\\abs", "\\norm", "\\inner"])
        self.assertEqual(item(answer, "\\abs"), {
            "label": "\\abs", "kind": "macro", "mode": "any", "rank": 8, "doc": "Defined on line 1.",
            "preview": "\\abs{a}", "definition": "\\lvert #1 \\rvert", "line": 1, "detail": "{#1}", "snippet": "\\abs{${1}}",
        })
        self.assertEqual(item(answer, "\\norm")["definition"], "\\lVert #1 \\rVert")
        inner = item(answer, "\\inner")
        self.assertEqual((inner["snippet"], inner["definition"]), ("\\inner{${1}}{${2}}", "\\langle #1, #2 \\rangle"))

    def test_what_the_list_calls_a_macro_is_one_to_the_compiler(self):
        source = ("\\let\\eps\\varepsilon\n\\DeclarePairedDelimiter\\abs{\\lvert}{\\rvert}\n"
                  "\\DeclarePairedDelimiterX{\\inner}[2]{\\langle}{\\rangle}{#1, #2}\n")
        offered = labels(ask(source + "$\\\u2038$"))
        compiled = compile_tex(source)
        self.assertEqual(compiled["diagnostics"], [])
        self.assertEqual(["\\" + macro["name"] for macro in compiled["macros"]], offered)
        for label in offered:
            self.assertIn(f"\\def{label}", compiled["mathDefs"])

    def test_a_definition_in_a_comment_or_after_a_line_break_is_none(self):
        self.assertEqual(labels(ask("% \\newcommand{\\a}{1}\nx \\\\newcommand{\\b}{2} \\\u2038")), [])

    def test_the_shared_preamble_counts_as_the_notes_own(self):
        answer = ask("\\newcommand{\\R}{1} $\\\u2038$", preamble="\\newcommand{\\R}{0}\\newcommand{\\Z}{\\mathbb{Z}}")
        self.assertEqual(labels(answer), ["\\R", "\\Z"])
        self.assertEqual(item(answer, "\\R")["doc"], "Defined on line 1.")        # the note's own wins
        self.assertEqual(item(answer, "\\Z")["doc"], "Defined in the shared preamble.")

    def test_a_long_definition_is_cut(self):
        answer = ask("\\newcommand{\\a}{" + "x" * 5000 + "} \\\u2038")
        self.assertEqual(len(item(answer, "\\a")["definition"]), completion.MAX_CONTEXT)


class EnvironmentTest(unittest.TestCase):
    def test_begin_asks_for_an_environment(self):
        answer = ask("\\begin{ali\u2038}")
        self.assertEqual((answer["context"], answer["mode"], answer["from"], answer["to"]), ("environment", "text", 7, 10))
        self.assertEqual(ask("$\\begin{\u2038}$")["mode"], "math")
        self.assertEqual(ask("\\begin{align} \\begin{\u2038")["mode"], "math")

    def test_the_notes_own_environments_and_theorems_are_sent(self):
        answer = in_note("\\begin{\u2038}")
        self.assertEqual(item(answer, "boxed"), {
            "label": "boxed", "kind": "environment", "mode": "any", "rank": 8, "body": "\t${2}",
            "doc": "Defined on line 7.", "args": "{${1}}",
        })
        self.assertEqual(item(answer, "thm"), {
            "label": "thm", "kind": "theorem", "mode": "text", "rank": 8, "body": "\t${1}",
            "doc": "Theorem, defined on line 6.",
        })

    def test_a_theorem_is_not_offered_inside_a_formula(self):
        self.assertEqual(labels(ask("\\newtheorem{thm}{Theorem}\\newenvironment{mine}{}{} $\\begin{\u2038}$")), ["mine"])

    def test_one_that_only_renames_a_built_in_environment_is_not_sent_twice(self):
        self.assertEqual(labels(ask("\\newtheorem{theorem}{Theorem}\\renewenvironment{quote}{}{} \\begin{\u2038}")), [])

    def test_end_asks_for_what_is_open_innermost_first(self):
        answer = ask("\\begin{itemize}\n\\item a\n\\begin{enumerate}\n\\item b\n\\end{\u2038")
        self.assertEqual(answer["context"], "end")
        self.assertEqual([(i["label"], i["rank"]) for i in answer["items"]], [("enumerate", 9), ("itemize", 8)])
        self.assertEqual(answer["items"][0]["doc"], "Closes \\begin{enumerate} of line 3.")

    def test_what_has_its_end_already_comes_last(self):
        answer = ask("\\begin{a}\n\\begin{b}\n\\end{\u2038}\n\\end{a}")
        self.assertEqual([(i["label"], i["rank"]) for i in answer["items"]], [("b", 9), ("a", 3)])

    def test_with_nothing_open_there_is_nothing_to_end(self):
        self.assertEqual(ask("\\begin{a}\\end{a} \\end{\u2038")["items"], [])
        self.assertEqual(ask("\\begin{a}\\begin{b}\\end{a} \\end{\u2038")["items"], [])

    def test_a_begin_after_a_line_break_or_in_verbatim_opens_nothing(self):
        self.assertEqual(ask("x \\\\begin{a} \\end{\u2038")["items"], [])
        self.assertEqual(labels(ask("\\begin{a}\n\\begin{verbatim}\n\\begin{b}\n\\end{verbatim}\n\\end{\u2038")), ["a"])
        self.assertEqual(labels(ask("\\begin{a} % \\begin{b}\n\\end{\u2038")), ["a"])

    def test_spans_know_where_they_end(self):
        scan = Scan("\\begin{a}\\begin{b}x\\end{a} y \\begin{c}")
        a, b, c = scan.spans
        self.assertEqual((a.closed, b.closed, c.closed), (True, False, False))
        self.assertEqual(b.close_start, a.close_start)        # b ends where a is closed
        self.assertIsNone(c.close_start)
        self.assertEqual([span.name for span in scan.stack_at(19)], ["a", "b"])
        self.assertEqual(scan.stack_at(28), [])
        self.assertEqual([span.name for span in scan.stack_at(40)], ["c"])


class ReferenceTest(unittest.TestCase):
    def test_ref_asks_for_a_label_and_says_what_each_names(self):
        answer = in_note("\\ref{\u2038}")
        self.assertEqual(answer["context"], "ref")
        self.assertEqual(labels(answer), ["sec:intro", "thm:main", "eq:one", "eq:x", "eq:y", "fig:plot", "it:first"])
        self.assertEqual(item(answer, "sec:intro"), {
            "label": "sec:intro", "kind": "label", "what": "section", "line": 8, "rank": 5, "detail": "\u00a71 Intro",
            "text": "Intro",
        })
        self.assertEqual((item(answer, "thm:main")["detail"], item(answer, "thm:main")["text"]), ("Theorem 1", "Every x is real."))
        self.assertEqual((item(answer, "eq:one")["detail"], item(answer, "eq:one")["tex"]), ("(1)", "a^2 + b^2 = c^2"))
        self.assertEqual((item(answer, "fig:plot")["detail"], item(answer, "fig:plot")["text"]), ("Figure 1", "A plot of f"))
        self.assertEqual((item(answer, "it:first")["detail"], item(answer, "it:first")["text"]), ("item 1", "first"))

    def test_a_label_in_a_row_of_a_display_names_that_row(self):
        answer = in_note("\\ref{\u2038}")
        self.assertEqual((item(answer, "eq:x")["detail"], item(answer, "eq:x")["tex"].split()), ("(2)", ["x", "=", "1"]))
        self.assertEqual((item(answer, "eq:y")["detail"], item(answer, "eq:y")["tex"].split()), ("(3)", ["y", "=", "2"]))

    def test_eqref_prefers_equations(self):
        ranks = {i["label"]: i["rank"] for i in in_note("\\eqref{\u2038}")["items"]}
        self.assertEqual((ranks["eq:one"], ranks["eq:x"], ranks["sec:intro"], ranks["fig:plot"]), (7, 7, 5, 5))

    def test_before_the_note_is_compiled_the_source_says_what_a_label_names(self):
        answer = ask(NOTE.replace("HERE", "\\ref{\u2038}"))
        self.assertEqual((item(answer, "eq:one")["detail"], item(answer, "eq:one")["what"]), ("Equation", "equation"))
        self.assertEqual((item(answer, "sec:intro")["detail"], item(answer, "sec:intro")["text"]), ("Section", "Intro"))
        self.assertEqual(item(answer, "thm:main")["detail"], "Thm")
        self.assertEqual(item(answer, "fig:plot")["detail"], "Figure")

    def test_the_range_is_the_one_key_being_typed(self):
        answer = ask("\\label{a}\\label{b} \\cref{a,  b\u2038}")
        self.assertEqual((answer["from"], answer["to"]), (29, 30))
        answer = ask("\\label{a} \\ref{ \u2038}")
        self.assertEqual((answer["from"], answer["to"]), (16, 16))

    def test_every_kind_of_reference_asks(self):
        for command in ("ref", "eqref", "pageref", "autoref", "cref", "Cref", "nameref", "vref"):
            self.assertEqual(ask(f"\\label{{a}} \\{command}{{\u2038}}")["context"], "ref", command)
        for command in ("cite", "citep", "citet", "citeauthor", "parencite", "textcite", "nocite"):
            self.assertEqual(ask(f"\\{command}{{\u2038}}")["context"], "cite", command)

    def test_cite_asks_for_a_key_of_the_bibliography(self):
        answer = in_note("\\cite[p.~3]{knuth84, \u2038}")
        self.assertEqual(answer["context"], "cite")
        self.assertEqual(answer["items"], [
            {"label": "knuth84", "kind": "cite", "rank": 5, "line": 19, "text": "D. Knuth, The TeXbook, 1984."},
            {"label": "lamport", "kind": "cite", "rank": 5, "line": 20, "text": "L. Lamport, LaTeX."},
        ])

    def test_a_key_is_not_completed_once_it_stops_being_one(self):
        self.assertIsNone(ask("\\ref{a b\u2038}"))
        self.assertEqual(ask("\\ref{a\\b\u2038}")["context"], "command")      # a command can be typed anywhere


class ValueTest(unittest.TestCase):
    def test_arguments_chosen_from_a_set_name_the_set(self):
        for source, name in (
            ("\\textcolor{re\u2038}{x}", "color"), ("\\color{\u2038}", "color"), ("\\fcolorbox{red}{\u2038}{x}", "color"),
            ("\\usepackage{\u2038}", "package"), ("\\usepackage[utf8]{\u2038}", "package"),
            ("\\documentclass[12pt]{\u2038}", "class"), ("\\theoremstyle{\u2038}", "theoremstyle"),
            ("\\setcounter{\u2038}{1}", "counter"), ("\\numberwithin{equation}{\u2038}", "counter"),
            ("\\vspace{\u2038}", "length"), ("\\hspace*{1\u2038}", "length"),
        ):
            with self.subTest(source=source):
                answer = ask(source)
                self.assertEqual((answer["context"], answer["set"], answer["items"]), ("value", name, []))

    def test_the_other_arguments_of_those_commands_ask_for_nothing(self):
        for source in ("\\textcolor{red}{te\u2038}", "\\setcounter{equation}{\u2038}", "\\colorbox{red}{x} {\u2038}",
                       "\\usepackage[\u2038]{x}", "\\textbf{\u2038}", "{\u2038}", "[\u2038]"):
            with self.subTest(source=source):
                self.assertIsNone(ask(source))

    def test_packages_are_completed_one_by_one(self):
        answer = ask("\\usepackage{amsmath, ams\u2038}")
        self.assertEqual((answer["from"], answer["to"]), (21, 24))

    def test_the_notes_theorems_have_counters(self):
        answer = ask("\\newtheorem{thm}{Theorem} \\setcounter{\u2038}")
        self.assertEqual(answer["items"], [{"label": "thm", "kind": "value", "rank": 5, "doc": "The numbers of Theorem."}])

    def test_a_new_label_is_given_the_prefix_of_what_it_names(self):
        for source, prefix in (
            ("\\begin{align}\\label{\u2038}", "eq:"), ("\\begin{equation*} x \\label{\u2038}", "eq:"),
            ("\\section{A}\\label{\u2038}", "sec:"), ("\\subsection*{A}\n\\label{\u2038}", "sec:"),
            ("\\begin{figure}\\caption{x}\\label{\u2038}", "fig:"), ("\\begin{lemma}\\label{\u2038}", "lem:"),
        ):
            with self.subTest(source=source):
                answer = ask(source)
                self.assertEqual((answer["set"], answer.get("prefer")), ("label", prefix))
        self.assertNotIn("prefer", ask("words \\label{\u2038}"))

    def test_a_label_with_its_prefix_is_the_writers_to_finish(self):
        self.assertIsNone(ask("\\begin{align}\\label{eq:\u2038}"))

    def test_the_keys_of_an_image_and_the_lengths_they_take(self):
        answer = ask("\\includegraphics[wi\u2038]{a.png}")
        self.assertEqual((answer["set"], answer["from"], answer["to"]), ("graphics", 17, 19))
        answer = ask("\\includegraphics[width=3cm, sc\u2038]{a.png}")
        self.assertEqual((answer["set"], answer["from"], answer["to"]), ("graphics", 28, 30))
        answer = ask("\\includegraphics[width=0.5\\li\u2038]{a.png}")
        self.assertEqual((answer["set"], answer["from"], answer["to"]), ("length", 26, 29))
        answer = ask("\\includegraphics[width=\u2038]{a.png}")
        self.assertEqual((answer["set"], answer["from"], answer["to"]), ("length", 23, 23))
        self.assertIsNone(ask("\\includegraphics[scale=\u2038]{a.png}"))
        self.assertIsNone(ask("\\includegraphics{\u2038}"))


class ArgumentTest(unittest.TestCase):
    def at(self, source: str):
        text, pos = split(source)
        return argument_at(text, pos)

    def test_the_arguments_the_editor_agrees_on(self):
        self.assertGreater(len(ARGUMENTS["cases"]), 30)
        for case in ARGUMENTS["cases"]:
            with self.subTest(before=case["before"]):
                found = argument_at(case["before"], len(case["before"]))
                expected = None if case["owner"] is None else (case["owner"], case["index"])
                self.assertEqual(None if found is None else found[:2], expected)

    def test_which_argument_of_which_command(self):
        self.assertEqual(self.at("\\ref{\u2038"), ("ref", 0, 5))
        self.assertEqual(self.at("\\ref{ab\u2038c}"), ("ref", 0, 5))
        self.assertEqual(self.at("\\frac{a}{b\u2038}"), ("frac", 1, 9))
        self.assertEqual(self.at("\\frac{a} {\u2038}"), ("frac", 1, 10))
        self.assertEqual(self.at("\\sqrt[\u2038]{x}"), ("sqrt", -1, 6))
        self.assertEqual(self.at("\\cite[p. 3]{\u2038}"), ("cite", 0, 12))
        self.assertEqual(self.at("\\section*{\u2038}"), ("section", 0, 10))
        self.assertEqual(self.at("\\textcolor{red}{a {b} \u2038}"), ("textcolor", 1, 16))

    def test_what_is_no_argument(self):
        for source in ("{\u2038}", "x {\u2038}", "\\\\{\u2038}", "\\{\u2038", "\\ref{a}\u2038", "\\ref{a} b\u2038", "\\ref\n\n{\u2038}",
                       "\\ref{a\n\nb\u2038}", "\\ref x{\u2038}"):
            with self.subTest(source=source):
                self.assertIsNone(self.at(source))

    def test_it_looks_no_further_back_than_it_has_to(self):
        self.assertIsNone(self.at("\\ref{" + "a" * (completion.MAX_ARGUMENT + 10) + "\u2038"))
        self.assertEqual(self.at("\\ref{" + "a" * 100 + "\u2038")[0], "ref")


class DescribeTest(unittest.TestCase):
    def what(self, source: str, tables: dict | None = None, **options):
        text, pos = split(source)
        return describe(text, pos, options, tables)

    def test_a_command(self):
        self.assertEqual(self.what("Let $\\al\u2038pha + 1$"), {
            "from": 5, "to": 11, "kind": "greek", "title": "\\alpha", "doc": "Greek letter alpha.", "preview": "\\alpha",
        })
        answer = self.what("$\\fr\u2038ac{1}{2}$")
        self.assertEqual((answer["title"], answer["preview"]), ("\\frac{numerator}{denominator}", "\\frac{a}{b}"))
        self.assertEqual(self.what("\\sec\u2038tion*{A}")["title"], "\\section*{title}")
        self.assertEqual(self.what("\u2038\\alpha")["title"], "\\alpha", "at its first character")
        self.assertEqual(self.what("\\alpha\u2038")["title"], "\\alpha", "and right after its last")

    def test_a_command_with_several_forms_shows_them_all(self):
        self.assertEqual(self.what("$\\su\u2038m_i$")["title"], "\\sum  \u00b7  \\sum_{i=1}^{n}")

    def test_what_it_does_not_know_it_does_not_describe(self):
        for source in ("plain \u2038text", "$\\nosuch\u2038$", "$x + \u2038y$", "% \\al\u2038pha", "\\verb|\\al\u2038pha|",
                       "\\begin{verbatim}\n\\al\u2038pha\n\\end{verbatim}", "\\\\al\u2038pha", "\\textbf{wor\u2038ds}"):
            with self.subTest(source=source):
                self.assertIsNone(self.what(source))

    def test_a_macro_of_the_note(self):
        answer = self.what(NOTE.replace("HERE", "$\\no\u2038rm{x}$"))
        self.assertEqual((answer["kind"], answer["title"], answer["doc"], answer["definition"], answer["preview"], answer["line"]),
                         ("macro", "\\norm{#1}", "Defined on line 2.", "\\lVert #1 \\rVert", "\\norm{a}", 2))
        answer = self.what("$\\Z\u2038$", preamble="\\newcommand{\\Z}{\\mathbb{Z}}")
        self.assertEqual(answer["doc"], "Defined in the shared preamble.")
        self.assertNotIn("line", answer)

    def test_a_macro_that_redefines_a_command_is_described_as_the_macro(self):
        self.assertEqual(self.what("\\renewcommand{\\phi}{\\varphi} $\\ph\u2038i$")["kind"], "macro")

    def test_an_environment(self):
        answer = self.what("\\begin{ali\u2038gn} x \\end{align}")
        self.assertEqual((answer["from"], answer["to"], answer["kind"]), (7, 12, "environment"))
        self.assertEqual(answer["title"], "\\begin{align} \u2026 \\end{align}")
        self.assertEqual(self.what("\\begin{align} x \\en\u2038d{align}")["title"], answer["title"])
        self.assertEqual(self.what("\\be\u2038gin{align} x \\end{align}")["title"], answer["title"])
        self.assertTrue(self.what("$\\begin{pmat\u2038rix} a \\end{pmatrix}$")["preview"])

    def test_an_environment_of_the_note(self):
        self.assertEqual(self.what(NOTE.replace("HERE", "\\begin{th\u2038m} x \\end{thm}"))["doc"],
                         "Theorem: a theorem-like environment defined on line 6.")
        self.assertEqual(self.what(NOTE.replace("HERE", "\\begin{box\u2038ed}{a} x \\end{boxed}"))["doc"],
                         "An environment defined on line 7.")
        self.assertIsNone(self.what("\\begin{nosu\u2038ch} x \\end{nosuch}"))

    def test_a_reference(self):
        tables = {"labels": compile_tex(NOTE.replace("HERE", ""))["labels"]}
        answer = self.what(NOTE.replace("HERE", "\\eqref{eq:\u2038x}"), tables)
        self.assertEqual((answer["kind"], answer["title"], answer["doc"], answer["display"], answer["line"]),
                         ("label", "(2)", "Labelled eq:x on line 12.", True, 12))
        self.assertEqual(answer["preview"].split(), ["x", "=", "1"])
        answer = self.what(NOTE.replace("HERE", "\\ref{sec:int\u2038ro}"), tables)
        self.assertEqual((answer["title"], answer["text"]), ("\u00a71 Intro", "Intro"))

    def test_one_of_several_references(self):
        tables = {"labels": compile_tex(NOTE.replace("HERE", ""))["labels"]}
        answer = self.what(NOTE.replace("HERE", "\\cref{eq:one, eq\u2038:y}"), tables)
        self.assertEqual((answer["title"], answer["to"] - answer["from"]), ("(3)", 4))

    def test_a_reference_to_nothing(self):
        answer = self.what("\\ref{no\u2038pe}")
        self.assertEqual((answer["title"], answer["doc"]), ("Unknown label", "Nothing in this note is labelled nope."))

    def test_a_citation(self):
        answer = self.what(NOTE.replace("HERE", "\\cite{knu\u2038th84}"))
        self.assertEqual((answer["kind"], answer["title"], answer["doc"], answer["line"]),
                         ("cite", "[knuth84]", "D. Knuth, The TeXbook, 1984.", 19))
        self.assertEqual(self.what("\\cite{no\u2038pe}")["title"], "Unknown key")


class ModeTest(unittest.TestCase):
    def test_the_modes_the_editor_agrees_on(self):
        mark = MODES["cursor"]
        self.assertGreater(len(MODES["cases"]), 40)
        for case in MODES["cases"]:
            with self.subTest(shows=case["shows"], source=case["source"]):
                pos = case["source"].index(mark)
                scan = Scan(case["source"].replace(mark, ""))
                self.assertEqual("text" if scan.skipped(pos) else mode_at(scan, pos), case["mode"])

    def test_it_reads_no_further_back_than_the_paragraph(self):
        source = "$" + "x " * 200_000 + "\n\n$a\u2038$"
        text, pos = split(source)
        started = time.perf_counter()
        self.assertEqual(mode_at(Scan(text), pos), "math")
        self.assertLess(time.perf_counter() - started, 1.0)


class ApiTest(unittest.TestCase):
    def test_answers_are_json(self):
        self.assertEqual(api.complete("plain", 3), "null")
        self.assertEqual(api.describe("plain", 3), "null")
        answer = json.loads(api.complete("$\\al$", 4))
        self.assertEqual((answer["context"], answer["from"], answer["to"]), ("command", 1, 4))
        self.assertEqual(json.loads(api.describe("$\\alpha$", 3))["title"], "\\alpha")

    def test_positions_are_the_editors(self):
        # "😀" is one character for Python and two UTF-16 units for the editor.
        source = "\U0001f600 $\\al$ \U0001d53d \\ref{ab}\\label{ab}"
        answer = json.loads(api.complete(source, 7))
        self.assertEqual((answer["from"], answer["to"]), (4, 7))
        answer = json.loads(api.complete(source, 19))
        self.assertEqual((answer["context"], answer["from"], answer["to"]), ("ref", 17, 19))
        answer = json.loads(api.describe(source, 18))
        self.assertEqual((answer["from"], answer["to"]), (17, 19))

    def test_options_are_optional_and_bad_ones_are_ignored(self):
        for options in (None, "", "{}", "not json", "[1]", '{"preamble": 3}', '{"explicit": "yes"}'):
            with self.subTest(options=options):
                self.assertEqual(json.loads(api.complete("$\\al$", 4, options))["context"], "command")

    def test_a_position_outside_the_note_is_brought_inside(self):
        self.assertEqual(api.complete("x", 99), "null")
        self.assertEqual(api.complete("x", -5), "null")
        self.assertEqual(json.loads(api.complete("\\al", 99))["to"], 3)
        self.assertEqual(json.loads(api.complete("\\al", "3"))["to"], 3)

    def test_the_numbers_of_labels_come_from_the_last_compilation(self):
        source = "\\begin{equation}\\label{eq:a} x \\end{equation} \\ref{}"
        api.compile_note("another note")
        self.assertEqual(json.loads(api.complete(source, len(source) - 1))["items"][0]["detail"], "Equation")
        api.compile_note(source)
        self.assertEqual(json.loads(api.complete(source, len(source) - 1))["items"][0]["detail"], "(1)")

    def test_a_failure_is_an_answer_too(self):
        with mock.patch.object(completion, "_complete", side_effect=RuntimeError("boom")):
            answer = json.loads(api.complete("\\al", 3))
        self.assertEqual(list(answer), ["failed"])
        self.assertIn("RuntimeError: boom", answer["failed"])
        with mock.patch.object(completion, "_describe", side_effect=RuntimeError("boom")):
            self.assertIn("boom", json.loads(api.describe("\\al", 3))["failed"])
        self.assertIn("failed", json.loads(api.complete("\\al", "three")))


class RobustnessTest(unittest.TestCase):
    def test_every_position_of_a_real_note_has_an_answer(self):
        tables = {"labels": compile_tex(SAMPLE)["labels"]}
        asked = 0
        for pos in range(0, len(SAMPLE) + 1, 3):
            for explicit in (False, True):
                answer = complete(SAMPLE, pos, {"explicit": explicit}, tables)
                if answer is not None:
                    asked += 1
                    self.assertLessEqual(answer["from"], pos)
                    self.assertEqual(answer["to"], pos)
                    self.assertIn(answer["context"], ("command", "environment", "end", "ref", "cite", "value"))
            described = describe(SAMPLE, pos, {}, tables)
            if described is not None:
                self.assertLessEqual(described["from"], pos)
                self.assertGreaterEqual(described["to"], pos)
        self.assertGreater(asked, 100)

    def test_broken_notes_have_answers_too(self):
        for source in (
            "\\begin{", "\\begin{a", "\\end{", "\\end{}", "}}}{{{", "$$$$$", "\\ref{" * 50, "\\begin{a}" * 300 + "\\end{",
            "\\newcommand", "\\newcommand{", "\\newcommand{\\a}[", "\\def", "\\def\\", "\\label{", "\\bibitem[", "[" * 3000,
            "{" * 3000, "\\" * 3001, "\\begin{verbatim}", "\\verb", "\\verb|", "%", "\\includegraphics[width=", "\x00\\al",
            "\\begin{align}\\label{", "\\newtheorem{", "\\newtheorem{a}{", "\\newenvironment{a}[", "a\r\n\\al", "\u2028\\al",
        ):
            with self.subTest(source=source[:40]):
                for pos in {0, len(source) // 2, len(source)}:
                    complete(source, pos, {"explicit": True, "preamble": source})
                    describe(source, pos, {"preamble": source})

    def test_a_long_note_is_answered_quickly(self):
        note = (SAMPLE + "\n\n") * 60                      # a few hundred kilobytes
        self.assertGreater(len(note), 200_000)
        started = time.perf_counter()
        for typed in ("$\\al\u2038$", "\\ref{\u2038}", "\\begin{\u2038}", "\\end{\u2038}"):
            text, pos = split(note + typed)
            self.assertIsNotNone(complete(text, pos))
        self.assertLess(time.perf_counter() - started, 5.0)


if __name__ == "__main__":
    unittest.main()
