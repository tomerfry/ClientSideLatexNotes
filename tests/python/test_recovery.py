"""Bad input: what is reported, and how much of the note survives."""

import random
import unittest

from _engine import ROOT, codes, compile_tex, html

SAMPLE = (ROOT / "tests" / "fixtures" / "sample.tex").read_text(encoding="utf-8")


class DiagnosticTest(unittest.TestCase):
    CASES = (
        (r"an $unclosed formula", "unclosed-math"),
        (r"\(x", "unclosed-math"),
        ("\\[ x\n\nmore", "unclosed-math"),
        (r"a } b", "unmatched-brace"),
        (r"\textbf{bold", "unclosed-group"),
        (r"x_1", "math-char-in-text"),
        (r"a & b", "misplaced-amp"),
        (r"\foo", "unknown-command"),
        (r"\end{itemize}", "unexpected-end"),
        (r"\begin{itemize} \item a", "unclosed-env"),
        (r"\begin{equation} x", "unclosed-env"),
        (r"\begin{nosuchenv} a \end{nosuchenv}", "unknown-env"),
        (r"\item a", "stray-item"),
        (r"a # b", "bare-hash"),
        (r"x \) y", "unexpected-math-end"),
        (r"\begin{itemize}\item a\end{enumerate}", "mismatched-end"),
        (r"\begin", "missing-arg"),
        (r"\end", "missing-arg"),
        (r"\textbf", "missing-arg"),
        (r"\ref{nowhere}", "undefined-ref"),
        (r"\input{chapter1}", "unsupported-input"),
    )

    def test_each_problem_has_its_code(self):
        for source, code in self.CASES:
            with self.subTest(source=source):
                self.assertEqual(codes(source), [code])

    def test_diagnostic_fields(self):
        diagnostic = compile_tex("fine\nthen $oops")["diagnostics"][0]
        self.assertEqual(diagnostic["severity"], "error")
        self.assertEqual((diagnostic["from"], diagnostic["to"]), (10, 11))
        self.assertEqual((diagnostic["line"], diagnostic["col"]), (2, 6))
        self.assertIn("never closed", diagnostic["message"])
        self.assertIn("\\$", diagnostic["hint"])

    def test_unknown_command_is_underlined_whole(self):
        diagnostic = compile_tex(r"a \nosuchcommand b")["diagnostics"][0]
        self.assertEqual((diagnostic["from"], diagnostic["to"], diagnostic["severity"]), (2, 16, "warning"))

    def test_unclosed_environment_is_reported_at_its_begin(self):
        diagnostic = compile_tex("text\n\n\\begin{proof}\nnever closed")["diagnostics"][0]
        self.assertEqual((diagnostic["code"], diagnostic["line"], diagnostic["from"], diagnostic["to"]),
                         ("unclosed-env", 3, 6, 19))

    def test_diagnostics_are_sorted_by_position(self):
        result = compile_tex("\\ref{later} and _ then \\foo\n\n$x")
        positions = [d["from"] for d in result["diagnostics"]]
        self.assertEqual(positions, sorted(positions))
        self.assertEqual(len(positions), 4)

    def test_the_number_of_diagnostics_is_capped(self):
        self.assertEqual(len(compile_tex("_ " * 1000)["diagnostics"]), 300)

    def test_a_clean_note_has_no_diagnostics(self):
        self.assertEqual(compile_tex(SAMPLE)["diagnostics"], [])

    def test_the_notes_that_ship_with_the_app_are_clean(self):
        notes = sorted((ROOT / "assets" / "notes").glob("*.tex"))
        self.assertTrue(notes)
        for note in notes:
            with self.subTest(note=note.name):
                result = compile_tex(note.read_text(encoding="utf-8"))
                self.assertEqual(result["diagnostics"], [])
                self.assertTrue(result["title"])


class RecoveryTest(unittest.TestCase):
    def test_unclosed_math_only_damages_its_paragraph(self):
        result = compile_tex("Broken $x + y here.\n\nFine $z$ there.")
        self.assertEqual(len(result["blocks"]), 2)
        self.assertIn('<span class="tex-error" data-o="7">$</span>x + y here.', result["blocks"][0]["html"])
        self.assertEqual(result["blocks"][1]["html"], '<p>Fine <span class="tex" data-o="5">z</span> there.</p>')

    def test_unclosed_math_reports_one_problem_not_one_per_command(self):
        # The formula's commands are read as text; flagging each as unknown would bury the cause.
        self.assertEqual(codes("Half typed $\\alpha + \\beta"), ["unclosed-math"])
        self.assertEqual(codes("Half typed \\(\\alpha"), ["unclosed-math"])
        # ...but only in that paragraph
        self.assertEqual(codes("Half $\\alpha\n\nNext \\nosuchthing here"), ["unclosed-math", "unknown-command"])
        self.assertEqual(codes("\\begin{itemize}\\item a $\\alpha\n\n\\item \\nosuch\\end{itemize}"),
                         ["unclosed-math", "unknown-command"])

    def test_a_brace_left_open_costs_one_formula_not_the_paragraph(self):
        source = "like $e^{i\\pi + 1 = 0$, or $x$ and \\(\\frac{a}{b\\) too"
        result = compile_tex(source)
        markup = result["blocks"][0]["html"]
        self.assertEqual(markup.count('class="tex"'), 3)
        self.assertNotIn("tex-error", markup)
        self.assertIn('<span class="tex" data-o="5">e^{i\\pi + 1 = 0</span>, or <span class="tex" data-o="27">x</span>', markup)
        problems = result["diagnostics"]
        self.assertEqual([d["code"] for d in problems], ["math-brace", "math-brace"])
        self.assertEqual([source[d["from"]:d["to"]] for d in problems], ["{", "{"])
        self.assertEqual([d["from"] for d in problems], [8, source.rindex("{")])

    def test_a_brace_left_open_in_a_displayed_formula(self):
        for source in ("\\[ \\frac{a}{b \\] after", "$$ \\frac{a}{b $$ after"):
            with self.subTest(source=source):
                result = compile_tex(source)
                self.assertEqual([b["kind"] for b in result["blocks"]], ["dmath", "para"])
                self.assertIn(">\\frac{a}{b</div>", result["blocks"][0]["html"])
                self.assertEqual([(d["code"], d["from"]) for d in result["diagnostics"]], [("math-brace", 11)])

    def test_a_dollar_sign_in_a_group_is_still_an_unclosed_formula(self):
        # "costs $5": nothing suggests the formula was meant to end at the next one's "$"
        result = compile_tex("\\textbf{costs $5} and then $x$ more")
        self.assertEqual([d["code"] for d in result["diagnostics"]], ["unclosed-math"])
        self.assertIn('<span class="tex" data-o="27">x</span>', result["blocks"][0]["html"])
        self.assertEqual(codes("no close $\\frac{a}{b here"), ["unclosed-math"])
        self.assertEqual(codes("\\begin{itemize}\\item $\\frac{a}{b \\end{itemize} $x$"), ["unclosed-math"])

    def test_auto_paired_dollars_are_harmless(self):
        result = compile_tex("Typing $$ right now")
        self.assertEqual(result["diagnostics"], [])
        self.assertEqual(result["blocks"][0]["html"], "<p>Typing  right now</p>")

    def test_lone_double_dollar_line_is_dropped(self):
        result = compile_tex("before\n\n$$\n\nafter")
        self.assertEqual([b["html"] for b in result["blocks"]], ["<p>before</p>", "<p>after</p>"])

    def test_unclosed_argument_ends_with_its_paragraph(self):
        result = compile_tex("\\textbf{bold\n\nplain")
        self.assertEqual([b["html"] for b in result["blocks"]], ["<p><strong>bold</strong></p>", "<p>plain</p>"])

    def test_unclosed_formula_environment_ends_with_its_paragraph(self):
        result = compile_tex("\\begin{equation}\n x = 1\n\nplain")
        self.assertEqual([b["kind"] for b in result["blocks"]], ["dmath", "para"])

    def test_unclosed_environment_stops_at_the_next_section(self):
        result = compile_tex("\\begin{proof}\nstill typing\n\n\\section{Next}\ntext")
        self.assertEqual([b["kind"] for b in result["blocks"]], ["proof", "heading", "para"])
        self.assertEqual([d["code"] for d in result["diagnostics"]], ["unclosed-env"])

    def test_unclosed_list_and_table_stop_at_the_next_section(self):
        for opener in ("\\begin{itemize}\n\\item a", "\\begin{tabular}{ll}\n a & b \\\\", "\\begin{theorem} x",
                       "\\begin{figure}\\caption{c}", "\\begin{enumerate}\\item \\begin{itemize}\\item deep"):
            with self.subTest(opener=opener):
                result = compile_tex(opener + "\n\n\\subsection{Next}\nafter")
                self.assertEqual([b["kind"] for b in result["blocks"]][1:], ["heading", "para"])
                self.assertEqual(result["blocks"][2]["html"], '<p class="noindent">after</p>')
                self.assertEqual({d["code"] for d in result["diagnostics"]}, {"unclosed-env"})

    def test_sections_inside_plain_containers_are_fine(self):
        self.assertEqual(codes("\\begin{multicols}{2}\n\\section{In columns}\ntext\n\\end{multicols}"), [])

    def test_paragraph_headings_do_not_close_a_proof(self):
        result = compile_tex("\\begin{proof}\n\\paragraph{Step 1.} easy\n\\end{proof}")
        self.assertEqual(result["diagnostics"], [])
        self.assertEqual(len(result["blocks"]), 1)

    def test_wrong_end_name_closes_the_innermost_environment(self):
        result = compile_tex("\\begin{itemize}\n\\item a\n\\end{enumerate}\nafter")
        self.assertEqual([b["kind"] for b in result["blocks"]], ["list", "para"])
        self.assertEqual([d["code"] for d in result["diagnostics"]], ["mismatched-end"])
        self.assertEqual(result["diagnostics"][0]["hint"], "Write \\end{itemize} here.")

    def test_end_of_an_outer_environment_closes_the_inner_ones(self):
        result = compile_tex("\\begin{center}\n\\begin{theorem}\nx\n\\end{center}\nafter")
        self.assertEqual([b["kind"] for b in result["blocks"]], ["env", "para"])
        self.assertEqual([d["code"] for d in result["diagnostics"]], ["unclosed-env"])

    def test_stray_end_is_skipped(self):
        self.assertEqual(html("a \\end{proof} b"), "<p>a</p><p>b</p>")

    def test_error_in_one_place_keeps_numbering_elsewhere(self):
        source = "\\section{A}\n$broken\n\n\\section{B}\\label{b}\n\\begin{equation}\\label{e} x \\end{equation}"
        labels = compile_tex(source)["labels"]
        self.assertEqual((labels["b"]["num"], labels["e"]["num"]), ("2", "1"))


class RobustnessTest(unittest.TestCase):
    PATHOLOGICAL = {
        "declarations": "\\large " * 3000 + "x",
        "arguments without braces": "\\textbf" * 3000 + "x",
        "sections without braces": "\\section" * 3000,
        "nested optional arguments": "\\cite[" * 500 + "]" * 500 + "{k}",
        "nested groups": "{" * 3000 + "x" + "}" * 3000,
        "unclosed groups": "{" * 1500,
        "nested environments": "\\begin{quote}" * 500 + "x" + "\\end{quote}" * 500,
        "unclosed environments": "\\begin{itemize}\\item " * 300,
        "dollars": "$" * 5001,
        "items": "\\item[" * 500,
        "nested footnotes": "\\footnote{" * 500 + "}" * 500,
        "unclosed definitions": "\\newcommand{\\a}{" * 300,
        "unclosed links": "\\href{a}{" * 500,
        "unclosed captions": "\\caption{" * 400,
        "unclosed cells": "\\multicolumn{2}{c}{" * 400,
        "theorem notes": "\\begin{theorem}[" * 300,
        "stray ends": "\\end{x}" * 3000,
        "backslashes": "\\" * 9999,
        "title in title": "\\title{\\maketitle\\title{\\maketitle}}\\maketitle",
        "left recursion": "\\newcommand{\\n}{\\n x}\\n",
        "right recursion": "\\newcommand{\\n}{x \\n}\\n",
        "mutual recursion": "\\newcommand{\\a}{\\b}\\newcommand{\\b}{\\a}\\a",
        "recursive environment": "\\newenvironment{e}{\\begin{e}}{\\end{e}}\\begin{e}x\\end{e}",
        "recursive math macro": "\\newcommand{\\o}[1][x]{\\o[#1]}$\\o$",
        "doubling recursion": "\\newcommand{\\a}[1]{\\a{#1#1}}\\a{xx} $\\a{xx}$",
        "doubling recursion in a formula": "\\newcommand{\\o}[2][x]{\\o[#1]{#2#2}}$\\o{yy}$",
        "doubling environment": "\\newenvironment{e}[1]{\\begin{e}{#1#1}}{\\end{e}}\\begin{e}{xx}x\\end{e}",
    }

    def test_pathological_input_is_survived(self):
        for name, source in self.PATHOLOGICAL.items():
            with self.subTest(name=name):
                result = compile_tex(source)
                self.assertNotIn("crashed", result, result.get("trace"))

    def test_deep_nesting_is_reported(self):
        self.assertIn("too-deep", codes("{" * 100 + "x" + "}" * 100))
        self.assertIn("too-deep", codes("\\begin{quote}" * 100 + "x" + "\\end{quote}" * 100))

    def test_reasonable_nesting_is_not(self):
        self.assertEqual(codes("\\textbf{" * 12 + "x" + "}" * 12), [])
        self.assertEqual(codes("\\begin{quote}" * 12 + "x" + "\\end{quote}" * 12), [])

    def test_large_finite_expansions_are_not_mistaken_for_recursion(self):
        source = "\\newcommand{\\w}{word }\\newcommand{\\all}{" + "\\w" * 3000 + "}\\all"
        result = compile_tex(source)
        self.assertEqual(result["diagnostics"], [])
        self.assertEqual(result["stats"]["words"], 3000)

    def test_random_input_never_crashes_and_keeps_its_invariants(self):
        fragments = (
            "\\begin{itemize}", "\\end{itemize}", "\\begin{enumerate}", "\\end{enumerate}", "\\item", "\\item[", "]",
            "\\begin{theorem}", "\\end{theorem}", "\\begin{proof}", "\\end{proof}", "\\begin{align}", "\\end{align}",
            "\\begin{equation}", "\\end{equation}", "\\begin{tabular}{lc|r}", "\\end{tabular}", "\\begin{figure}",
            "\\end{figure}", "\\begin{center}", "\\end{center}", "\\begin{", "\\end{", "\\begin", "\\end", "{", "}",
            "[", "]", "$", "$$", "\\[", "\\]", "\\(", "\\)", "&", "\\\\", "~", "^", "_", "#", "#1", "%", "\n", "\n\n",
            " ", "text", "word ", "\\textbf", "\\textbf{", "\\emph{", "\\section{", "\\subsection", "\\section*",
            "\\label{a}", "\\ref{a}", "\\eqref{b}", "\\cite{k}", "\\cite[", "\\footnote{", "\\caption{",
            "\\newcommand{\\m}[1]{", "\\newcommand{\\n}{\\n x}", "\\m", "\\n", "\\def\\q#1#2", "\\q",
            "\\newenvironment{e}{\\begin{quote}}{\\end{quote}}", "\\begin{e}", "\\end{e}", "\\newtheorem{t}{T}[section]",
            "\\begin{t}", "\\end{t}", "\\verb|x|", "\\verb", "\\begin{verbatim}", "\\end{verbatim}", "\\url{",
            "\\href{x}{", "\\includegraphics[width=", "\\color{red}", "\\textcolor{", "\\hline",
            "\\multicolumn{2}{c}{", "\\tag{", "\\nonumber", "\\qedhere", "\\maketitle", "\\tableofcontents",
            "\\title{", "\\appendix", "\\par", "\\bibitem{k}", "\\begin{thebibliography}{9}",
            "\\end{thebibliography}", "\\begin{document}", "\\end{document}", "\\frac{a}{b}", "\\'", "\\c", "\\",
            "\u00e9", "\U0001d53d", "<b>", "&amp;", '"', "\\begin{cases}", "\\end{cases}", "\\begin{tikzpicture}",
            "\\end{tikzpicture}", "\\begin{description}", "\\end{description}", "\\hspace{", "1cm}", "\\vspace",
            "\\today", "\\and", "\\setcounter{section}{", "\\let\\z\\textbf", "\\z", "\\item\\label{i}",
            "\\newcommand{\\w}{\\begin{itemize}}", "\\w", "\\newcommand{\\o}[2][d]{", "\\o", "\\large", "\\bfseries",
            "\\centering", "\\\\[2pt]", "\\begin{table}", "\\end{table}", "\\cmidrule(lr){1-2}", "\\mbox{",
            "\\ensuremath{", "\\begin{comment}", "\\end{comment}", "\\begin{abstract}", "\\end{abstract}", "\\date{",
        )
        rng = random.Random(20261229)
        for _ in range(1500):
            source = "".join(rng.choice(fragments) for _ in range(rng.randint(1, 60)))
            result = compile_tex(source)
            self.assertNotIn("crashed", result, source)
            units = len(source.encode("utf-16-le")) // 2
            last = 0
            for block in result["blocks"]:
                self.assertTrue(last <= block["from"] <= block["to"] <= units, source)
                last = block["from"]
            for diagnostic in result["diagnostics"]:
                self.assertTrue(0 <= diagnostic["from"] <= diagnostic["to"] <= units, source)

    def test_every_keystroke_of_a_note_compiles(self):
        # Typing the sample from start to end: each prefix is a state the
        # editor really shows, and none of them may bring the engine down.
        for end in range(0, len(SAMPLE) + 1, 7):
            result = compile_tex(SAMPLE[:end])
            self.assertNotIn("crashed", result, SAMPLE[max(0, end - 80):end])

    def test_deleting_any_line_of_a_note_compiles(self):
        lines = SAMPLE.split("\n")
        for index in range(len(lines)):
            result = compile_tex("\n".join(lines[:index] + lines[index + 1:]))
            self.assertNotIn("crashed", result, lines[index])


if __name__ == "__main__":
    unittest.main()
