import time
import unittest

from _engine import codes, compile_tex, html


class MacroTest(unittest.TestCase):
    def test_newcommand_in_text(self):
        self.assertEqual(html("\\newcommand{\\me}{Ada Lovelace}\nBy \\me."), "<p>By Ada Lovelace.</p>")

    def test_arguments(self):
        self.assertEqual(html("\\newcommand{\\pair}[2]{(#2, #1)}\n\\pair{a}{b}"), "<p>(b, a)</p>")

    def test_argument_can_be_markup(self):
        self.assertEqual(html("\\newcommand{\\hi}[1]{\\textbf{#1}!}\n\\hi{there \\emph{you}}"),
                         "<p><strong>there <em>you</em></strong>!</p>")

    def test_optional_argument_with_default(self):
        source = "\\newcommand{\\greet}[2][Hello]{#1, #2.}\n\\greet{Ada} \\greet[Bye]{Bob}"
        self.assertEqual(html(source), "<p>Hello, Ada. Bye, Bob.</p>")

    def test_def(self):
        self.assertEqual(html("\\def\\sw#1#2{#2#1}\n\\sw{a}{b}"), "<p>ba</p>")

    def test_renewcommand_overrides(self):
        self.assertEqual(html("\\newcommand{\\x}{old}\\renewcommand{\\x}{new}\\x"), "<p>new</p>")

    def test_providecommand_keeps_an_existing_definition(self):
        self.assertEqual(html("\\newcommand{\\x}{first}\\providecommand{\\x}{second}\\x"), "<p>first</p>")
        self.assertEqual(html("\\providecommand{\\y}{fresh}\\y"), "<p>fresh</p>")

    def test_let(self):
        self.assertEqual(html("\\newcommand{\\a}{one}\\let\\b\\a \\b, \\let\\e=\\emph \\e{x}"), "<p>one, <em>x</em></p>")

    def test_space_after_a_macro_without_arguments_is_dropped(self):
        self.assertEqual(html("\\newcommand{\\tex}{TeX}\n\\tex is, \\tex{} is"), "<p>TeXis, TeX is</p>")

    def test_definitions_are_passed_to_the_math_renderer(self):
        source = ("\\newcommand{\\R}{\\mathbb{R}}\n\\newcommand{\\norm}[1]{\\left\\lVert #1 \\right\\rVert}\n"
                  "\\DeclareMathOperator{\\rank}{rank}\n\\DeclareMathOperator*{\\argmax}{arg\\,max}\n$\\norm{x} \\in \\R$")
        result = compile_tex(source)
        self.assertEqual(result["mathDefs"],
                         "\\def\\R{\\mathbb{R}}\\def\\norm#1{\\left\\lVert #1 \\right\\rVert}"
                         "\\def\\rank{\\operatorname{rank}}\\def\\argmax{\\operatorname*{arg\\,max}}")
        self.assertIn(r"\norm{x} \in \R", result["blocks"][0]["html"])  # the formula itself is left alone
        self.assertEqual([m["name"] for m in result["macros"]], ["R", "norm", "rank", "argmax"])
        self.assertEqual(result["macros"][1]["nargs"], 1)

    def test_a_paired_delimiter_is_a_macro_with_three_ways_of_calling_it(self):
        result = compile_tex("\\DeclarePairedDelimiter\\abs{\\lvert}{\\rvert}\n$\\abs{x} \\abs*{y} \\abs[\\big]{z}$")
        self.assertEqual(result["diagnostics"], [])
        self.assertEqual(result["macros"], [{"name": "abs", "nargs": 1, "body": "\\lvert #1 \\rvert"}])
        self.assertEqual(result["mathDefs"],
                         "\\def\\abs{\\@ifstar{\\abs@star}{\\@ifnextchar[{\\abs@size}{\\abs@plain}}}"
                         "\\def\\abs@star#1{\\left\\lvert #1\\right\\rvert}"
                         "\\def\\abs@plain#1{\\mathopen{\\lvert}#1\\mathclose{\\rvert}}"
                         "\\def\\abs@size[#1]#2{\\mathopen{#1\\lvert}#2\\mathclose{#1\\rvert}}")
        self.assertIn("\\abs{x} \\abs*{y} \\abs[\\big]{z}", result["blocks"][0]["html"])
        braced = compile_tex("\\DeclarePairedDelimiter{\\set}{\\{}{\\}}")
        self.assertIn("\\def\\set@star#1{\\left\\{ #1\\right\\}}", braced["mathDefs"])

    def test_a_paired_delimiter_with_arguments_of_its_own(self):
        result = compile_tex("\\DeclarePairedDelimiterX{\\inner}[2]{\\langle}{\\rangle}{#1 \\delimsize\\vert #2}")
        self.assertEqual(result["diagnostics"], [])
        self.assertEqual(result["macros"], [{"name": "inner", "nargs": 2, "body": "\\langle #1 \\vert #2 \\rangle"}])
        defs = result["mathDefs"]
        self.assertIn("\\def\\inner@star#1#2{\\left\\langle #1 \\middle\\vert #2\\right\\rangle}", defs)
        self.assertIn("\\def\\inner@plain#1#2{\\mathopen{\\langle}#1 \\vert #2\\mathclose{\\rangle}}", defs)
        self.assertIn("\\def\\inner@size[#1]#2#3{\\mathopen{#1\\langle}#2 #1\\vert #3\\mathclose{#1\\rangle}}", defs)

    def test_a_paired_delimiter_that_is_half_typed_is_kept_from_the_math_renderer(self):
        self.assertEqual(compile_tex("\\DeclarePairedDelimiter\\abs{\\lvert}{}")["mathDefs"], "")
        self.assertEqual(compile_tex("\\DeclarePairedDelimiter\\abs")["mathDefs"], "")
        self.assertEqual(codes("\\DeclarePairedDelimiter{abs}{(}{)}"), ["bad-definition"])
        self.assertEqual(codes("\\DeclarePairedDelimiterX{\\a}[n]{(}{)}{#1}"), ["bad-definition"])
        nine = compile_tex("\\DeclarePairedDelimiterX{\\a}[9]{(}{)}{#1#9}")["mathDefs"]
        self.assertNotIn("@size", nine)            # no room for the size among nine arguments
        self.assertIn("\\def\\a{\\@ifstar{\\a@star}{\\a@plain}}", nine)

    def test_optional_argument_reaches_the_math_renderer_with_its_default(self):
        result = compile_tex("\\newcommand{\\pd}[2][x]{\\frac{\\partial #2}{\\partial #1}}")
        self.assertEqual(result["mathDefs"], "\\def\\pd#1{\\frac{\\partial #1}{\\partial x}}")

    def test_half_typed_definition_is_kept_from_the_math_renderer(self):
        result = compile_tex("\\newcommand{\\ok}{fine}\n\\newcommand{\\broken}{\\frac{a}{b")
        self.assertEqual(result["mathDefs"], "\\def\\ok{fine}")
        self.assertIn("unclosed-group", [d["code"] for d in result["diagnostics"]])

    def test_bad_definitions_are_reported(self):
        self.assertEqual(codes("\\newcommand{notacommand}{x}"), ["bad-definition"])
        self.assertEqual(codes("\\newcommand{\\x}[many]{y}"), ["bad-definition"])

    def test_macro_may_open_and_close_environments(self):
        source = "\\newcommand{\\bq}{\\begin{quote}}\\newcommand{\\eq}{\\end{quote}}\n\\bq wise \\eq"
        self.assertEqual(html(source), '<blockquote class="env env-quote"><p>wise</p></blockquote>')

    def test_recursive_macro_is_stopped(self):
        result = compile_tex("\\newcommand{\\loop}{a \\loop}\n\\loop\n\nstill here")
        self.assertEqual([d["code"] for d in result["diagnostics"]], ["expansion-limit"])
        self.assertIn("still here", result["blocks"][-1]["html"])

    def test_exponential_expansion_is_stopped(self):
        source = "\\newcommand{\\a}{x}" + "".join(
            f"\\newcommand{{\\{chr(98 + i)}}}{{\\{chr(97 + i)}\\{chr(97 + i)}\\{chr(97 + i)}}}" for i in range(20))
        result = compile_tex(source + "\\u")
        self.assertIn("expansion-limit", [d["code"] for d in result["diagnostics"]])

    def test_a_definition_that_doubles_its_argument_is_stopped_by_its_size(self):
        # Counting expansions is not enough here: thirty of these are a gigabyte of text.
        started = time.perf_counter()
        result = compile_tex("\\newcommand{\\a}[1]{\\a{#1#1}}\n\\a{xx}\n\nstill here")
        self.assertLess(time.perf_counter() - started, 3)
        (problem,) = result["diagnostics"]
        self.assertEqual((problem["code"], problem["line"]), ("expansion-limit", 2))
        self.assertIn("more text than a note can hold", problem["message"])
        self.assertIn("still here", result["blocks"][-1]["html"])

    def test_so_is_one_that_does_it_through_other_definitions(self):
        chain = "".join(f"\\newcommand{{\\{chr(97 + i)}}}[1]{{\\{chr(98 + i)}{{#1#1}}}}" for i in range(24))
        started = time.perf_counter()
        result = compile_tex(chain + "\\newcommand{\\y}[1]{#1}\n\\a{x}")
        self.assertLess(time.perf_counter() - started, 3)
        self.assertEqual([d["code"] for d in result["diagnostics"]], ["expansion-limit"])

    def test_one_expansion_may_be_large_but_not_huge(self):
        define = "\\newcommand{\\many}[1]{" + "#1" * 500 + "}"
        self.assertEqual(html(define + "\\many{" + "x" * 100 + "}"), "<p>" + "x" * 50000 + "</p>")
        result = compile_tex(define + "\\many{" + "x" * 300 + "} after")
        self.assertEqual([d["code"] for d in result["diagnostics"]], ["expansion-limit"])
        self.assertEqual(result["blocks"][0]["html"], "<p>after</p>")

    def test_the_text_all_expansions_produce_is_limited_too(self):
        source = "\\newcommand{\\many}[1]{" + "#1" * 500 + "}\n" + ("\\many{" + "x" * 100 + "}\n") * 60
        started = time.perf_counter()
        result = compile_tex(source)
        self.assertLess(time.perf_counter() - started, 5)
        self.assertEqual([d["message"] for d in result["diagnostics"]], ["this note expands too many macros"])

    def test_an_environment_that_doubles_its_argument_is_stopped(self):
        started = time.perf_counter()
        result = compile_tex("\\newenvironment{dbl}[1]{\\begin{dbl}{#1#1}}{}\n\\begin{dbl}{xx} a \\end{dbl}")
        self.assertLess(time.perf_counter() - started, 3)
        self.assertEqual([d["code"] for d in result["diagnostics"]], ["expansion-limit"])
        closing = compile_tex("\\newenvironment{big}[1]{}{" + "#1" * 500 + "}\\begin{big}{" + "x" * 300 + "}a\\end{big}")
        self.assertEqual([d["code"] for d in closing["diagnostics"]], ["expansion-limit"])
        self.assertEqual(closing["blocks"][0]["html"], "<p>a</p>")

    def test_a_doubling_definition_in_a_formula_is_left_to_the_math_renderer(self):
        # The engine expands a command with an optional argument itself, inside formulas too.
        started = time.perf_counter()
        result = compile_tex("\\newcommand{\\o}[2][x]{\\o[#1]{#2#2}} $\\o{yy}$")
        self.assertLess(time.perf_counter() - started, 3)
        self.assertNotIn("crashed", result)
        self.assertLess(len(result["blocks"][0]["html"]), 300000)

    def test_diagnostics_inside_an_expansion_point_at_the_call(self):
        result = compile_tex("\\newcommand{\\bad}{\\nosuchthing}\nUse \\bad here")
        diagnostic = result["diagnostics"][0]
        self.assertEqual((diagnostic["code"], diagnostic["line"], diagnostic["col"]), ("unknown-command", 2, 5))


class EnvironmentDefinitionTest(unittest.TestCase):
    def test_newenvironment(self):
        source = "\\newenvironment{loud}{\\begin{center}\\bfseries}{\\end{center}}\n\\begin{loud} hey \\end{loud}"
        self.assertEqual(html(source), '<div class="env env-center"><p><strong>hey </strong></p></div>')

    def test_arguments(self):
        source = ("\\newenvironment{named}[2][Note]{\\textbf{#1 (#2).} }{ \\emph{end #2}}\n"
                  "\\begin{named}{A} body \\end{named}\n\n\\begin{named}[Hint]{B} more \\end{named}")
        self.assertEqual(html(source), "<p><strong>Note (A).</strong> body <em>end A</em></p>"
                                       "<p><strong>Hint (B).</strong> more <em>end B</em></p>")

    def test_user_environments_are_listed(self):
        result = compile_tex("\\newenvironment{loud}{}{}\\newtheorem{fact2}{Fact}")
        self.assertEqual(result["environments"], ["fact2", "loud"])


class SharedPreambleTest(unittest.TestCase):
    PREAMBLE = "\\newcommand{\\R}{\\mathbb{R}}\n\\newcommand{\\hi}[1]{\\textbf{#1}}\n\\newtheorem{obs}{Observation}"

    def test_definitions_apply_to_the_note(self):
        result = compile_tex("\\hi{x} in $\\R$ \\begin{obs} y \\end{obs}", preamble=self.PREAMBLE)
        markup = "".join(b["html"] for b in result["blocks"])
        self.assertIn("<strong>x</strong>", markup)
        self.assertIn("Observation 1", markup)
        self.assertIn(r"\def\R{\mathbb{R}}", result["mathDefs"])
        self.assertEqual(result["diagnostics"], [])

    def test_the_note_can_override_the_preamble(self):
        result = compile_tex("\\renewcommand{\\R}{\\mathbf{R}}", preamble=self.PREAMBLE)
        self.assertIn(r"\def\R{\mathbf{R}}", result["mathDefs"])
        self.assertNotIn(r"\mathbb{R}", result["mathDefs"])

    def test_preamble_problems_and_content_stay_out_of_the_note(self):
        result = compile_tex("text", preamble="stray words \\nosuch $ { \\section{X}\\label{a}")
        self.assertEqual(result["diagnostics"], [])
        self.assertEqual([b["html"] for b in result["blocks"]], ["<p>text</p>"])
        self.assertEqual(result["outline"], [])
        self.assertEqual(result["labels"], {})


if __name__ == "__main__":
    unittest.main()
