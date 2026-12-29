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
