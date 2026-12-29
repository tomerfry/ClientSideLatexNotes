import unittest

from _engine import codes, compile_tex, html


class InlineMathTest(unittest.TestCase):
    def test_dollar_math_is_a_placeholder_for_the_renderer(self):
        self.assertEqual(html("Let $x^2$ be"), '<p>Let <span class="tex" data-o="4">x^2</span> be</p>')

    def test_paren_math(self):
        self.assertEqual(html(r"\(a_1\)"), '<p><span class="tex" data-o="0">a_1</span></p>')

    def test_math_is_html_escaped_but_otherwise_untouched(self):
        self.assertEqual(html(r"$a < b \& c > \text{d}$"),
                         '<p><span class="tex" data-o="0">a &lt; b \\&amp; c &gt; \\text{d}</span></p>')

    def test_offsets_are_relative_to_the_block(self):
        blocks = compile_tex("first\n\nthen $y$")["blocks"]
        self.assertEqual(blocks[1]["from"], 7)
        self.assertIn('data-o="5"', blocks[1]["html"])

    def test_adjacent_formulas(self):
        self.assertEqual(html("$a$$b$").count('class="tex"'), 2)

    def test_dollar_inside_a_text_group_does_not_end_the_formula(self):
        self.assertIn(r"x \text{ if $y$ } z", html(r"$x \text{ if $y$ } z$"))

    def test_math_environment_is_inline(self):
        self.assertEqual(html(r"a \begin{math}x\end{math} b"), '<p>a <span class="tex" data-o="2">x</span> b</p>')

    def test_ensuremath(self):
        self.assertIn('<span class="tex"', html(r"\ensuremath{\alpha}"))

    def test_formula_count(self):
        self.assertEqual(compile_tex(r"$a$ and \[b\] and $c$")["stats"]["formulas"], 3)

    def test_empty_formula_renders_nothing(self):
        self.assertEqual(html("a $ $ b"), "<p>a  b</p>")


class DisplayMathTest(unittest.TestCase):
    def test_bracket_display(self):
        self.assertEqual(html(r"\[ E = mc^2 \]"),
                         '<div class="tex tex-display" data-env="displaymath" data-o="0">E = mc^2</div>')

    def test_double_dollar_display(self):
        self.assertEqual(html("$$ a+b $$"), '<div class="tex tex-display" data-env="displaymath" data-o="0">a+b</div>')

    def test_display_splits_the_paragraph(self):
        result = compile_tex("We have\n\\[ x \\]\nwhich is nice.\n\nNew one.")
        self.assertEqual([b["kind"] for b in result["blocks"]], ["para", "dmath", "para", "para"])
        self.assertIn('class="cont"', result["blocks"][2]["html"])
        self.assertNotIn("cont", result["blocks"][3]["html"])

    def test_equation_is_numbered(self):
        out = html("\\begin{equation}\n a = b\n\\end{equation}")
        self.assertIn('id="eq-1"', out)
        self.assertIn(r"\tag{1}", out)
        self.assertIn('data-env="equation"', out)

    def test_starred_equation_is_not_numbered(self):
        out = html(r"\begin{equation*} a = b \end{equation*}")
        self.assertNotIn(r"\tag", out)
        self.assertNotIn("id=", out)

    def test_numbering_can_be_switched_off(self):
        self.assertNotIn(r"\tag", html(r"\begin{equation} a \end{equation}", numberEquations=False))

    def test_nonumber_skips_the_counter(self):
        result = compile_tex("\\begin{equation} a \\nonumber \\end{equation}\n\\begin{equation} b \\label{b} \\end{equation}")
        self.assertNotIn(r"\tag", result["blocks"][0]["html"])
        self.assertNotIn(r"\nonumber", result["blocks"][0]["html"])
        self.assertEqual(result["labels"]["b"]["num"], "1")

    def test_align_rows_are_numbered_separately(self):
        source = "\\begin{align}\n a &= b \\label{one} \\\\\n c &= d \\nonumber \\\\\n e &= f \\label{three}\n\\end{align}"
        result = compile_tex(source)
        out = result["blocks"][0]["html"]
        self.assertIn(r"\begin{align*}", out)
        self.assertIn(r"\end{align*}", out)
        self.assertEqual(out.count(r"\tag{"), 2)
        self.assertNotIn(r"\label", out)
        self.assertNotIn(r"\nonumber", out)
        self.assertEqual(result["labels"]["one"]["num"], "1")
        self.assertEqual(result["labels"]["three"]["num"], "2")
        self.assertEqual(result["labels"]["one"]["id"], "eq-1")
        self.assertEqual(result["labels"]["three"]["id"], "eq-1")  # one anchor per formula block

    def test_trailing_row_separator_does_not_make_a_numbered_empty_row(self):
        out = html("\\begin{align}\n a &= b \\\\\n c &= d \\\\\n\\end{align}")
        self.assertEqual(out.count(r"\tag{"), 2)

    def test_custom_tag(self):
        result = compile_tex("\\begin{equation} a \\tag{$\\star$}\\label{s} \\end{equation}\nSee \\eqref{s}.\n"
                             "\\begin{equation} b \\label{n} \\end{equation}")
        self.assertIn(r"\tag{$\star$}", result["blocks"][0]["html"])
        self.assertEqual(result["labels"]["s"]["num"], r"$\star$")
        self.assertIn('(<span class="tex">\\star</span>)', result["blocks"][1]["html"])
        self.assertEqual(result["labels"]["n"]["num"], "1")  # the custom tag used no number

    def test_starred_tag(self):
        self.assertIn(r"\tag*{A}", html(r"\[ x \tag*{A} \]"))

    def test_multline_gets_one_number(self):
        out = html("\\begin{multline}\n a \\\\ b \\\\ c\n\\end{multline}")
        self.assertEqual(out.count(r"\tag{"), 1)
        self.assertIn(r"\begin{gather*}", out)

    def test_eqnarray_has_three_columns_folded_into_two(self):
        self.assertIn("x &amp;= 1", html("\\begin{eqnarray}\n x &=& 1 \\\\\n y &=& 2\n\\end{eqnarray}"))

    def test_row_separator_inside_a_nested_environment_is_kept(self):
        out = html("\\begin{align}\n A &= \\begin{pmatrix} 1 \\\\ 2 \\end{pmatrix}\n\\end{align}")
        self.assertEqual(out.count(r"\tag{"), 1)
        self.assertIn(r"1 \\ 2", out)

    def test_row_spacing_is_kept(self):
        self.assertIn(r"\\[4pt]", html("\\begin{gather*}\n a \\\\[4pt] b\n\\end{gather*}"))

    def test_alignat_keeps_its_argument(self):
        self.assertIn(r"\begin{alignat*}{2}", html("\\begin{alignat}{2}\n a &= b & c &= d\n\\end{alignat}"))

    def test_equations_numbered_within_sections(self):
        source = ("\\section{A}\n\\begin{equation} a \\end{equation}\n"
                  "\\section{B}\n\\begin{equation} b \\label{e} \\end{equation}")
        result = compile_tex(source, equationsWithin="section")
        self.assertEqual(result["labels"]["e"]["num"], "2.1")
        self.assertIn('id="eq-2-1"', result["blocks"][3]["html"])
        self.assertIn(r"\tag{2.1}", result["blocks"][3]["html"])

    def test_numberwithin_command(self):
        source = "\\numberwithin{equation}{section}\n\\section{A}\n\\begin{equation} a \\label{e} \\end{equation}"
        self.assertEqual(compile_tex(source)["labels"]["e"]["num"], "1.1")

    def test_inner_environment_met_in_text_is_shown_as_a_display(self):
        result = compile_tex(r"\begin{cases} 1 & x>0 \\ 0 & x \le 0 \end{cases}")
        self.assertEqual(result["blocks"][0]["kind"], "dmath")
        self.assertIn(r"\begin{cases}", result["blocks"][0]["html"])
        self.assertEqual([d["code"] for d in result["diagnostics"]], ["math-env-in-text"])

    def test_blank_line_in_math_is_reported(self):
        self.assertEqual(codes("\\begin{equation}\n a\n\n b\n\\end{equation}"), ["blank-line-in-math"])

    def test_display_reports_its_source_range(self):
        block = compile_tex("text\n\n\\begin{equation}\nx\n\\end{equation}\n\nmore")["blocks"][1]
        self.assertEqual((block["from"], block["to"], block["line"]), (6, 39, 3))


class ReferenceTest(unittest.TestCase):
    def test_ref_and_eqref(self):
        result = compile_tex("\\begin{equation}\\label{eq:a} a \\end{equation}\nBy \\eqref{eq:a} and \\ref{eq:a}.")
        para = result["blocks"][1]["html"]
        self.assertIn('<a class="ref" href="#eq-1" data-ref="eq:a">(1)</a>', para)
        self.assertIn('<a class="ref" href="#eq-1" data-ref="eq:a">1</a>', para)

    def test_forward_references_resolve(self):
        self.assertIn('href="#sec-1"', html("See \\ref{s}.\n\\section{Later}\\label{s}"))

    def test_undefined_reference(self):
        result = compile_tex(r"See \ref{nope}.")
        self.assertIn('class="ref missing"', result["blocks"][0]["html"])
        self.assertEqual([d["code"] for d in result["diagnostics"]], ["undefined-ref"])
        self.assertEqual((result["diagnostics"][0]["from"], result["diagnostics"][0]["to"]), (4, 14))

    def test_duplicate_label(self):
        self.assertEqual(codes("\\section{A}\\label{x}\n\\section{B}\\label{x}"), ["duplicate-label"])

    def test_reference_inside_math(self):
        out = html("\\begin{equation}\\label{a} x \\end{equation}\n$y \\stackrel{\\eqref{a}}{=} z$ and $\\ref{zz}$")
        self.assertIn(r"\stackrel{(\text{1})}{=}", out)
        self.assertIn(r"\text{??}", out)

    def test_named_references(self):
        source = ("\\section{Intro}\\label{s}\n\\begin{equation}\\label{e} x \\end{equation}\n"
                  "\\cref{s}, \\Cref{s}, \\autoref{e}, \\cref{e}, \\nameref{s}")
        para = compile_tex(source)["blocks"][2]["html"]
        for expected in (">section&nbsp;1<", ">Section&nbsp;1<", ">Equation&nbsp;1<", ">eq.&nbsp;(1)<", ">Intro<"):
            self.assertIn(expected, para)

    def test_labels_know_what_they_point_at(self):
        source = ("\\section{S}\\label{sec}\n\\begin{theorem}\\label{thm} x \\end{theorem}\n"
                  "\\begin{equation}\\label{eq} y \\end{equation}\n"
                  "\\begin{figure}\\caption{c}\\label{fig}\\end{figure}\n"
                  "\\begin{enumerate}\\item a \\item\\label{it} b\\end{enumerate}")
        labels = compile_tex(source)["labels"]
        self.assertEqual({key: (info["kind"], info["num"]) for key, info in labels.items()},
                         {"sec": ("section", "1"), "thm": ("theorem", "1"), "eq": ("equation", "1"),
                          "fig": ("figure", "1"), "it": ("item", "2")})
        self.assertEqual(labels["thm"]["line"], 2)
        self.assertEqual(labels["sec"]["title"], "S")

    def test_a_label_in_a_heading_or_in_a_caption_names_what_that_heads(self):
        """As in LaTeX: the number is given before the words are set, so the label in them has it."""
        source = ("\\section{First}\n\\begin{theorem} x \\end{theorem}\n\\section{Groups\\label{sec}}\n"
                  "\\begin{figure}\\caption{A circle.\\label{fig}}\\end{figure}\n"
                  "\\begin{table}\\caption{Numbers.\\label{tab}}\\end{table}\n"
                  "\\subsection*{Aside\\label{aside}}\nSee \\ref{sec}, \\ref{fig} and \\ref{tab}.")
        result = compile_tex(source)
        self.assertEqual({key: (info["kind"], info["num"]) for key, info in result["labels"].items()},
                         {"sec": ("section", "2"), "fig": ("figure", "1"), "tab": ("table", "1"), "aside": ("section", "")})
        self.assertEqual(result["labels"]["sec"]["title"], "Groups")
        self.assertEqual(codes(source), [])
        last = result["blocks"][-1]["html"]
        for expected in ('href="#sec-2" data-ref="sec">2<', 'href="#fig-1" data-ref="fig">1<', 'href="#tab-1" data-ref="tab">1<'):
            self.assertIn(expected, last)

    def test_a_label_in_a_caption_that_heads_nothing_names_what_came_before(self):
        labels = compile_tex("\\section{S}\n\\caption{Alone.\\label{c}}")["labels"]
        self.assertEqual((labels["c"]["kind"], labels["c"]["num"]), ("section", "1"))

    def test_a_label_twice_in_headings_is_said_once(self):
        source = "\\section{A\\label{x}}\n\\section{B\\label{x}}"
        self.assertEqual(codes(source), ["duplicate-label"])
        self.assertEqual(compile_tex(source)["labels"]["x"]["num"], "2")


if __name__ == "__main__":
    unittest.main()
