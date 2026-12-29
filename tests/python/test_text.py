import unittest

from _engine import codes, compile_tex, html

from texnotes.textdata import css_length, resolve_color, safe_image_src, safe_url


class ParagraphTest(unittest.TestCase):
    def test_blank_line_separates_paragraphs(self):
        self.assertEqual(html("one\n\ntwo"), "<p>one</p><p>two</p>")

    def test_line_breaks_and_runs_of_spaces_are_one_space(self):
        self.assertEqual(html("one\ntwo   three"), "<p>one two three</p>")

    def test_blocks_report_source_ranges(self):
        blocks = compile_tex("one\n\ntwo words")["blocks"]
        self.assertEqual([(b["from"], b["to"], b["line"], b["kind"]) for b in blocks],
                         [(0, 3, 1, "para"), (5, 14, 3, "para")])

    def test_html_is_escaped(self):
        self.assertEqual(html(r"a < b \& c > d"), "<p>a &lt; b &amp; c &gt; d</p>")

    def test_tex_ligatures(self):
        self.assertEqual(html("``quoted'' -- and --- it's"), "<p>\u201cquoted\u201d \u2013 and \u2014 it\u2019s</p>")

    def test_smart_quotes_can_be_turned_off(self):
        self.assertEqual(html("it's -- ok", smartQuotes=False), "<p>it's -- ok</p>")

    def test_special_characters(self):
        self.assertEqual(html(r"\$5 \& 10\% \#1 a\_b \{x\}"), "<p>$5 &amp; 10% #1 a_b {x}</p>")

    def test_tilde_is_a_non_breaking_space(self):
        self.assertEqual(html("Fig.~1"), "<p>Fig.\u00a01</p>")

    def test_symbols_swallow_the_space_after_them(self):
        self.assertEqual(html(r"a\dots b, c\dots{} d, \S 3, \copyright"), "<p>a\u2026b, c\u2026 d, \u00a73, \u00a9</p>")

    def test_accents(self):
        self.assertEqual(html(r"caf\'e na\"ive \c{c} \~n \v{s} \^{\i} \H{o}"),
                         "<p>caf\u00e9 na\u00efve \u00e7 \u00f1 \u0161 \u00ee \u0151</p>")

    def test_comments_are_invisible(self):
        self.assertEqual(html("one % two\nthree"), "<p>one three</p>")

    def test_line_break(self):
        self.assertEqual(html(r"a\\b\\[2pt] c \newline d"), "<p>a<br>b<br> c <br>d</p>")

    def test_bracket_after_line_break_that_is_not_a_length_is_kept(self):
        self.assertEqual(html(r"a\\[note]"), "<p>a<br>[note]</p>")

    def test_noindent(self):
        self.assertEqual(html(r"\noindent Hello"), '<p class="noindent">Hello</p>')

    def test_par_command(self):
        self.assertEqual(html(r"one\par two"), "<p>one</p><p>two</p>")

    def test_empty_source(self):
        result = compile_tex("")
        self.assertEqual(result["blocks"], [])
        self.assertEqual(result["diagnostics"], [])

    def test_word_count(self):
        self.assertEqual(compile_tex("Four short plain words.")["stats"]["words"], 4)


class FillTest(unittest.TestCase):
    """``\\hfill``: a line with one on it is a row of its sides, with the fills between them.

    A piece of a row loses the space at its ends. A word, a formula and an emphasised word are
    therefore not pieces of their own, or "Solve $x$ for" would be written without its spaces:
    what stands on one side of a fill is one piece.
    """

    @staticmethod
    def row(*sides, first=True):
        """A row as the engine writes it. ``None`` is a side with nothing on it."""
        between = '<span class="hfill"></span>'.join(
            "" if side is None else f'<span class="side">{side}</span>' for side in sides)
        return f'<span class="row{" first" if first else ""}">{between}</span>'

    def test_a_line_with_a_fill_is_a_row_of_its_sides(self):
        self.assertEqual(html(r"left \hfill right"),
                         '<p><span class="row first"><span class="side">left </span><span class="hfill"></span>'
                         '<span class="side">right</span></span></p>')
        self.assertEqual(html(r"left \hfill right"), f"<p>{self.row('left ', 'right')}</p>")

    def test_a_side_holds_its_words_formulas_and_emphasis(self):
        self.assertEqual(
            html(r"Solve $x$ for \textbf{real} $x$. \hfill (5 points)"),
            "<p>" + self.row('Solve <span class="tex" data-o="6">x</span> for <strong>real</strong> '
                             '<span class="tex" data-o="28">x</span>. ', "(5 points)") + "</p>")

    def test_a_side_with_nothing_on_it_is_not_written(self):
        self.assertEqual(html(r"\hfill right"), f"<p>{self.row(None, 'right')}</p>")
        self.assertEqual(html(r"left \hfill"), f"<p>{self.row('left ', None)}</p>")
        self.assertEqual(html(r"a \hfill\hfill c"), f"<p>{self.row('a ', None, 'c')}</p>")

    def test_two_fills_make_three_sides(self):
        self.assertEqual(html(r"a \hfill b \hfill c"), f"<p>{self.row('a ', 'b ', 'c')}</p>")

    def test_a_forced_break_ends_the_row(self):
        # The head of a sheet of homework: two lines, each with something at either margin.
        self.assertEqual(
            html(r"\textbf{Math 101} \hfill Homework 3\\ Name \hfill Friday"),
            "<p>" + self.row("<strong>Math 101</strong> ", "Homework 3")
            + self.row(" Name ", "Friday", first=False) + "</p>")
        self.assertEqual(html(r"a \hfill b \newline c \hfill d"),
                         "<p>" + self.row("a ", "b ") + self.row("c ", "d", first=False) + "</p>")

    def test_a_line_without_a_fill_is_as_it_always_was(self):
        self.assertEqual(html(r"Intro \\ a \hfill b \\ last"),
                         "<p>Intro <br>" + self.row(" a ", "b ", first=False) + " last</p>")

    def test_a_row_ends_its_line_by_itself(self):
        # <br> after a row would be a line with nothing on it: the row is a line already.
        self.assertEqual(html(r"a \hfill b \\ c"), "<p>" + self.row("a ", "b ") + " c</p>")
        self.assertEqual(html(r"a \hfill b \\"), "<p>" + self.row("a ", "b ") + "</p>")
        # Two breaks ask for an empty line, and get it.
        self.assertEqual(html(r"a \hfill b \\ \\ c"), "<p>" + self.row("a ", "b ") + " <br> c</p>")

    def test_only_the_row_that_begins_the_paragraph_is_first(self):
        # The indent of a paragraph is that of its first line (document.css).
        self.assertEqual(html(r"Intro \\ a \hfill b"), "<p>Intro <br>" + self.row(" a ", "b", first=False) + "</p>")
        self.assertEqual(html(r"\noindent a \hfill b"), '<p class="noindent">' + self.row("a ", "b") + "</p>")

    def test_what_a_paragraph_begins_and_ends_with_is_on_its_sides(self):
        # The name of a theorem is on the first side, the end of a proof on the last.
        self.assertIn("<p>" + self.row('<span class="thm-head"><span class="thm-name">Theorem 1</span>.</span> Claim. ',
                                       '<span class="tex" data-o="29">\\square</span>') + "</p>",
                      html(r"\begin{theorem}Claim. \hfill $\square$\end{theorem}"))
        self.assertIn("<p>" + self.row('<span class="proof-head">Proof.</span> Done. ',
                                       'ok <span class="qed">\u25a1</span>') + "</p>",
                      html(r"\begin{proof}Done. \hfill ok\end{proof}"))
        # Where a break has ended the last row, the end of the proof follows it.
        self.assertIn(self.row('<span class="proof-head">Proof.</span> a ', "b ") + ' <span class="qed">\u25a1</span></p>',
                      html("\\begin{proof}a \\hfill b \\\\\n\\end{proof}"))

    def test_a_blank_line_inside_a_group_ends_the_row(self):
        self.assertEqual(html("{a \\hfill b\n\nc \\hfill d}"),
                         "<p>" + self.row("a ", "b") + '<span class="parbreak"></span>'
                         + self.row("c ", "d", first=False) + "</p>")

    def test_a_space_of_a_given_width_is_part_of_its_side(self):
        self.assertEqual(html(r"A \hspace{1cm} B \hfill C"),
                         "<p>" + self.row('A <span class="hspace" style="width:1cm"></span> B ', "C") + "</p>")

    def test_a_paragraph_without_a_fill_is_as_it_was(self):
        self.assertEqual(html("no fill here"), "<p>no fill here</p>")
        self.assertEqual(html(r"no fill \\ here"), "<p>no fill <br> here</p>")
        self.assertEqual(html(r"A \hspace{1cm} B"), '<p>A <span class="hspace" style="width:1cm"></span> B</p>')
        # A fill inside emphasis is not on a line of the paragraph: no row is made of it.
        self.assertEqual(html(r"\emph{a \hfill b}"), '<p><em>a <span class="hfill"></span>b</em></p>')

    def test_the_words_are_counted_once(self):
        self.assertEqual(compile_tex(r"one two \hfill three four \\ five")["stats"]["words"],
                         compile_tex(r"one two three four \\ five")["stats"]["words"])

class InlineStyleTest(unittest.TestCase):
    def test_font_commands(self):
        self.assertEqual(
            html(r"\textbf{b} \textit{i} \emph{e} \texttt{t} \underline{u} \textsc{s}"),
            '<p><strong>b</strong> <i>i</i> <em>e</em> <span class="tt">t</span> <u>u</u> <span class="sc">s</span></p>')

    def test_nested_styles(self):
        self.assertEqual(html(r"\textbf{a \emph{b} c}"), "<p><strong>a <em>b</em> c</strong></p>")

    def test_declarations_last_until_the_group_ends(self):
        self.assertEqual(html(r"{\bfseries bold} plain"), "<p><strong>bold</strong> plain</p>")
        self.assertEqual(html(r"a {\large big \itshape slanted} b"),
                         '<p>a <span class="sz-large">big <i>slanted</i></span> b</p>')

    def test_argument_without_braces_is_a_single_character(self):
        self.assertEqual(html(r"\textbf xyz"), "<p><strong>x</strong>yz</p>")

    def test_plain_groups_vanish(self):
        self.assertEqual(html(r"a{b}{}c"), "<p>abc</p>")

    def test_colours(self):
        self.assertIn('style="color:var(--tex-red,#e53935)"', html(r"\textcolor{red}{x}"))
        self.assertIn('style="color:#1a2b3c"', html(r"\textcolor[HTML]{1A2B3C}{x}"))
        self.assertIn('style="color:#ff8000"', html(r"\textcolor[rgb]{1,0.5,0}{x}"))
        self.assertEqual(html(r"{\color{blue} sea} land"), '<p><span style="color:var(--tex-blue,#2f6fdb)">sea</span> land</p>')

    def test_unknown_colour_is_reported_and_ignored(self):
        self.assertEqual(codes(r"\textcolor{nosuchcolour}{x}"), ["unknown-color"])
        self.assertEqual(html(r"\textcolor{nosuchcolour}{x}"), "<p>x</p>")

    def test_logos(self):
        self.assertIn('class="tex-logo"', html(r"\LaTeX"))

    def test_today_comes_from_the_options(self):
        self.assertEqual(html(r"\today", today="1 April 2030"), "<p>1 April 2030</p>")


class ColourTest(unittest.TestCase):
    def test_mixes(self):
        self.assertEqual(resolve_color("red!50"), "#f29c9a")
        self.assertEqual(resolve_color("black!50!white"), "#808080")

    def test_named_and_hex(self):
        self.assertEqual(resolve_color("ForestGreen"), "#009b55")
        self.assertEqual(resolve_color("#ABC"), "#abc")
        self.assertEqual(resolve_color("[RGB]"), None)
        self.assertEqual(resolve_color("255,128,0", "RGB"), "#ff8000")
        self.assertEqual(resolve_color("0.5", "gray"), "#808080")

    def test_garbage_is_rejected(self):
        for spec, model in (("1,2", "rgb"), ("x,y,z", "RGB"), ("inf,0,0", "RGB"), ("nan,0,0", "rgb"),
                            ("zz", "HTML"), ("1,1,1", "cmyk")):
            with self.subTest(spec=spec, model=model):
                self.assertIsNone(resolve_color(spec, model))
        for spec in ("", "url(http://x)", "red;background:blue", "red!x", "nope!50", "red!50!nope"):
            with self.subTest(spec=spec):
                self.assertIsNone(resolve_color(spec))


class LengthTest(unittest.TestCase):
    def test_units(self):
        self.assertEqual(css_length("2cm"), "2cm")
        self.assertEqual(css_length(" 1.5 em "), "1.5em")
        self.assertEqual(css_length("0.5\\textwidth"), "50%")
        self.assertEqual(css_length("\\linewidth"), "100%")
        self.assertEqual(css_length("-3pt"), "-3pt")
        self.assertEqual(css_length("18mu"), "1em")

    def test_garbage_is_rejected(self):
        for spec in ("2 parsecs", "9" * 400 + "pt", "expression(alert(1))", "", "1cm;color:red", None):
            with self.subTest(spec=spec):
                self.assertIsNone(css_length(spec))


class LinkTest(unittest.TestCase):
    def test_href(self):
        self.assertEqual(
            html(r"\href{https://example.org/a_b}{the \emph{site}}"),
            '<p><a class="link" href="https://example.org/a_b" target="_blank" rel="noopener noreferrer">'
            "the <em>site</em></a></p>")

    def test_url_keeps_special_characters(self):
        self.assertIn('href="https://example.org/?a=1&amp;b=2#c%20d"', html(r"\url{https://example.org/?a=1&b=2#c%20d}"))

    def test_internal_link_stays_in_the_page(self):
        self.assertEqual(html(r"\href{#sec-1}{up}"), '<p><a class="link" href="#sec-1">up</a></p>')

    def test_script_urls_are_disabled(self):
        for url in ("javascript:alert(1)", "JaVaScRiPt:alert(1)", " javascript:alert(1)", "java\tscript:alert(1)",
                    "\x01javascript:alert(1)", "data:text/html,x", "vbscript:x", "file:///etc/passwd"):
            with self.subTest(url=url):
                result = compile_tex("\\href{" + url + "}{x}")
                self.assertNotIn("href", result["blocks"][0]["html"])
                self.assertEqual([d["code"] for d in result["diagnostics"]], ["unsafe-url"])

    def test_safe_url(self):
        self.assertEqual(safe_url("https://a.b/c"), "https://a.b/c")
        self.assertEqual(safe_url("mailto:me@example.org"), "mailto:me@example.org")
        self.assertEqual(safe_url("notes/other.html"), "notes/other.html")
        self.assertIsNone(safe_url("javascript:void(0)"))


class ImageTest(unittest.TestCase):
    def test_remote_image(self):
        out = html(r"\includegraphics[width=0.5\textwidth]{https://example.org/a.png}")
        self.assertIn('<img class="graphic" src="https://example.org/a.png"', out)
        self.assertIn('style="width:50%"', out)

    def test_local_image_is_a_placeholder(self):
        result = compile_tex(r"\includegraphics{figs/plot.pdf}")
        self.assertIn("graphic-missing", result["blocks"][0]["html"])
        self.assertNotIn("<img", result["blocks"][0]["html"])
        self.assertEqual(result["diagnostics"][0]["code"], "image-not-loaded")
        self.assertEqual(result["diagnostics"][0]["severity"], "info")

    def test_image_sources(self):
        self.assertEqual(safe_image_src("data:image/png;base64,AAAA"), "data:image/png;base64,AAAA")
        self.assertIsNone(safe_image_src("data:text/html;base64,AAAA"))
        self.assertIsNone(safe_image_src("javascript:alert(1)"))
        self.assertIsNone(safe_image_src("C:/pictures/a.png"))


class VerbatimTest(unittest.TestCase):
    def test_verb(self):
        self.assertEqual(html(r"\verb|a_b^c & <x>|"), "<p><code>a_b^c &amp; &lt;x&gt;</code></p>")

    def test_verbatim_environment(self):
        self.assertEqual(html("\\begin{verbatim}\n$x$ \\foo % kept\n  <b>\n\\end{verbatim}"),
                         '<pre class="verbatim"><code>$x$ \\foo % kept\n  &lt;b&gt;</code></pre>')

    def test_listing_language(self):
        self.assertIn('data-lang="Python"', html("\\begin{lstlisting}[language=Python]\nprint(1)\n\\end{lstlisting}"))
        self.assertIn('data-lang="c"', html("\\begin{minted}{c}\nint x;\n\\end{minted}"))
        self.assertIn("<code>print(1)</code>", html("\\begin{lstlisting}[language=Python]\nprint(1)\n\\end{lstlisting}"))

    def test_comment_environment_is_dropped(self):
        self.assertEqual(html("a\n\\begin{comment}\nhidden\n\\end{comment}\nb"), "<p>a b</p>")

    def test_verbatim_ends_the_paragraph(self):
        kinds = [b["kind"] for b in compile_tex("before\n\\begin{verbatim}\nx\n\\end{verbatim}\nafter")["blocks"]]
        self.assertEqual(kinds, ["para", "verbatim", "para"])


class FootnoteTest(unittest.TestCase):
    def test_footnotes_are_collected_at_the_end(self):
        result = compile_tex(r"Text\footnote{First \emph{note}.} more\footnote{Second.}")
        self.assertEqual([b["kind"] for b in result["blocks"]], ["para", "footnotes"])
        self.assertIn('<sup class="fn-ref"><a href="#fn-1" id="fnref-1">1</a></sup>', result["blocks"][0]["html"])
        self.assertIn('<li id="fn-2">', result["blocks"][1]["html"])
        self.assertIn("First <em>note</em>.", result["blocks"][1]["html"])


if __name__ == "__main__":
    unittest.main()
