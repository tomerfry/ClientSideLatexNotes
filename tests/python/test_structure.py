import re
import unittest

from _engine import codes, compile_tex, html


def item_labels(markup):
    return re.findall(r'<span class="item-label">(.*?)</span>', markup)


class SectionTest(unittest.TestCase):
    SOURCE = "\\section{One}\n\\subsection{Sub}\n\\subsection{Sub two}\n\\section{Two}\n\\subsubsection*{Loose}"

    def test_numbering(self):
        heads = [b["html"] for b in compile_tex(self.SOURCE)["blocks"]]
        self.assertEqual(heads[0], '<h2 class="sec sec-section" id="sec-1"><span class="sec-num">1</span>One</h2>')
        self.assertEqual(heads[2], '<h3 class="sec sec-subsection" id="sec-1-2"><span class="sec-num">1.2</span>Sub two</h3>')
        self.assertIn('id="sec-2"', heads[3])
        self.assertNotIn("sec-num", heads[4])
        self.assertIn("<h4 ", heads[4])

    def test_only_the_paragraph_after_a_heading_is_marked_unindented(self):
        # The stylesheet cannot say "after a heading" cheaply, so the engine does.
        blocks = [b["html"] for b in compile_tex("Intro.\n\n\\section{One}\nFirst.\n\nSecond.")["blocks"]]
        self.assertEqual(blocks[0], "<p>Intro.</p>")
        self.assertEqual(blocks[2:], ['<p class="noindent">First.</p>', "<p>Second.</p>"])
        nested = html("\\begin{theorem}\\paragraph{Case} one\n\ntwo\\end{theorem}")
        self.assertEqual(nested.count('class="noindent"'), 1)

    def test_outline(self):
        outline = compile_tex(self.SOURCE)["outline"]
        self.assertEqual([(e["level"], e["number"], e["title"], e["line"]) for e in outline],
                         [(1, "1", "One", 1), (2, "1.1", "Sub", 2), (2, "1.2", "Sub two", 3), (1, "2", "Two", 4),
                          (3, "", "Loose", 5)])
        self.assertEqual(outline[1]["pos"], 14)
        self.assertEqual(len({e["id"] for e in outline}), len(outline))

    def test_numbering_can_be_switched_off(self):
        self.assertNotIn("sec-num", html(self.SOURCE, numberSections=False))

    def test_secnumdepth(self):
        heads = [b["html"] for b in compile_tex(self.SOURCE, secNumDepth=1)["blocks"]]
        self.assertIn("sec-num", heads[0])
        self.assertNotIn("sec-num", heads[1])

    def test_appendix_uses_letters(self):
        result = compile_tex("\\section{A}\n\\appendix\n\\section{Extra}\\label{x}\n\\subsection{More}")
        self.assertEqual(result["labels"]["x"]["num"], "A")
        self.assertEqual(result["outline"][2]["number"], "A.1")

    def test_title_with_math_and_formatting(self):
        result = compile_tex(r"\section{The \emph{ring} $\mathbb{Z}$}")
        self.assertEqual(result["outline"][0]["title"], r"The ring $\mathbb{Z}$")
        self.assertIn("The <em>ring</em> <span class=\"tex\"", result["outline"][0]["html"])

    def test_table_of_contents(self):
        out = compile_tex("\\tableofcontents\n" + self.SOURCE)["blocks"][0]["html"]
        self.assertEqual(out.count("<li"), 5)
        self.assertIn('<li class="toc-l2"><a href="#sec-1-2"><span class="toc-num">1.2</span>Sub two</a></li>', out)

    def test_a_heading_quoted_in_the_contents_has_no_position_of_its_own(self):
        # The contents show a copy of each title. Where its formulas are in the source,
        # and what is wrong with them, is for the heading itself to say.
        source = "% c\n\\tableofcontents\n\\section{The $\\foo + x^2$ theorem \\nosuch}\nText."
        result = compile_tex(source)
        toc, heading = result["blocks"][:2]
        self.assertIn('<span class="tex">\\foo + x^2</span> theorem <span class="tex-unknown" title="unknown command">', toc["html"])
        self.assertIn('<span class="tex" data-o="13">\\foo + x^2</span>', heading["html"])
        self.assertEqual(source[heading["from"] + 13], "$")
        self.assertNotIn("data-o", result["outline"][0]["html"])
        # ...so text typed above the heading leaves the contents as they are
        self.assertEqual(compile_tex("New first line.\n\n" + source)["blocks"][1]["html"], toc["html"])

    def test_title_block(self):
        source = "\\title{Notes on $\\pi$}\n\\author{Ada \\and Emmy}\n\\date{1843}\n\\maketitle\nBody."
        result = compile_tex(source)
        block = result["blocks"][0]
        self.assertEqual(block["kind"], "titleblock")
        self.assertIn('<h1 class="doc-title">Notes on <span class="tex"', block["html"])
        self.assertIn('Ada <span class="author-sep"></span>Emmy', block["html"])
        self.assertIn('<div class="doc-date">1843</div>', block["html"])
        self.assertEqual(result["title"], r"Notes on $\pi$")

    def test_title_block_uses_today_without_a_date(self):
        self.assertIn('<div class="doc-date">Tuesday</div>', html("\\title{T}\\maketitle", today="Tuesday"))

    def test_note_title_falls_back_to_heading_then_text(self):
        self.assertEqual(compile_tex("\\section{Heading}\ntext")["title"], "Heading")
        self.assertEqual(compile_tex("Just some words.")["title"], "Just some words.")
        self.assertEqual(compile_tex("")["title"], "")
        self.assertTrue(compile_tex("word " * 40)["title"].endswith("\u2026"))

    def test_document_environment_drops_the_preamble(self):
        source = ("\\documentclass{article}\n\\usepackage{amsmath}\n\\newcommand{\\R}{\\mathbb{R}}\n"
                  "\\begin{document}\nHello $\\R$.\n\\end{document}\nignored")
        result = compile_tex(source)
        self.assertEqual([b["html"] for b in result["blocks"]], ['<p>Hello <span class="tex" data-o="6">\\R</span>.</p>'])
        self.assertEqual(result["diagnostics"], [])
        self.assertIn(r"\def\R{\mathbb{R}}", result["mathDefs"])

    def test_rules_and_spacing(self):
        kinds = [b["kind"] for b in compile_tex("a\n\n\\hrule\n\n\\vspace{1cm}\n\n\\newpage\nb")["blocks"]]
        self.assertEqual(kinds, ["para", "hr", "vspace", "pagebreak", "para"])


class ListTest(unittest.TestCase):
    def test_itemize(self):
        self.assertEqual(
            html("\\begin{itemize}\n\\item one\n\\item two\n\\end{itemize}"),
            '<ul class="list itemize lvl-1">'
            '<li><span class="item-label">\u2022</span><div class="item-body"><p>one</p></div></li>'
            '<li><span class="item-label">\u2022</span><div class="item-body"><p>two</p></div></li></ul>')

    def test_enumerate_numbers_and_nesting(self):
        out = html("\\begin{enumerate}\n\\item a\n\\begin{enumerate}\n\\item b\n\\item c\n\\end{enumerate}\n"
                   "\\item d\n\\end{enumerate}")
        self.assertEqual(item_labels(out), ["1.", "(a)", "(b)", "2."])
        self.assertIn('class="list enumerate lvl-2"', out)

    def test_nested_itemize_changes_bullet(self):
        out = html("\\begin{itemize}\\item a \\begin{itemize}\\item b\\end{itemize}\\end{itemize}")
        self.assertEqual(item_labels(out), ["\u2022", "\u2013"])

    def test_enumitem_label_and_start(self):
        out = html("\\begin{enumerate}[label=(\\roman*), start=3]\n\\item a\n\\item b\n\\end{enumerate}")
        self.assertEqual(item_labels(out), ["(iii)", "(iv)"])

    def test_short_label_form(self):
        self.assertEqual(item_labels(html("\\begin{enumerate}[(a)]\\item x\\item y\\end{enumerate}")), ["(a)", "(b)"])
        self.assertEqual(item_labels(html("\\begin{enumerate}[I.]\\item x\\item y\\end{enumerate}")), ["I.", "II."])

    def test_custom_item_label(self):
        out = html("\\begin{itemize}\\item[$\\star$] x \\item[--] y\\end{itemize}")
        self.assertEqual(item_labels(out)[1], "\u2013")
        self.assertIn('<span class="item-label"><span class="tex"', out)

    def test_custom_label_does_not_use_a_number(self):
        out = html("\\begin{enumerate}\\item a \\item[*] b \\item c\\end{enumerate}")
        self.assertEqual(item_labels(out), ["1.", "*", "2."])

    def test_description(self):
        out = html("\\begin{description}\\item[Term] meaning \\item[Other] thing\\end{description}")
        self.assertIn('<div class="desc-item"><p><strong class="desc-label">Term</strong> meaning</p></div>', out)
        self.assertEqual(out.count("desc-item"), 2)

    def test_item_with_several_paragraphs_and_a_formula(self):
        out = html("\\begin{itemize}\n\\item first\n\nsecond\n\\[ x \\]\n\\end{itemize}")
        self.assertIn("<p>first</p><p>second</p><div class=\"tex tex-display\"", out)

    def test_item_reference(self):
        out = html("\\begin{enumerate}\\item a \\item\\label{it} b\\end{enumerate} See \\ref{it}.")
        self.assertIn('<span class="ref" data-ref="it">2</span>', out)

    def test_content_before_the_first_item_is_reported(self):
        result = compile_tex("\\begin{itemize}\nloose\n\\item a\n\\end{itemize}")
        self.assertEqual([d["code"] for d in result["diagnostics"]], ["missing-item"])
        self.assertIn("loose", result["blocks"][0]["html"])

    def test_stray_item(self):
        self.assertEqual(codes(r"\item a"), ["stray-item"])
        self.assertEqual(html(r"\item a"), "<p>a</p>")

    def test_list_is_one_block(self):
        blocks = compile_tex("before\n\\begin{itemize}\n\\item a\n\\end{itemize}\nafter")["blocks"]
        self.assertEqual([b["kind"] for b in blocks], ["para", "list", "para"])
        self.assertEqual((blocks[1]["from"], blocks[1]["line"]), (7, 2))


class TheoremTest(unittest.TestCase):
    def test_builtin_theorem(self):
        out = html("\\begin{theorem}[Pythagoras]\\label{t}\n$a^2+b^2=c^2$\n\\end{theorem}")
        self.assertIn('<div class="thm thm-plain" id="theorem-1" data-env="theorem">', out)
        self.assertIn('<span class="thm-head"><span class="thm-name">Theorem 1</span> '
                      '<span class="thm-note">(Pythagoras)</span>.</span> <span class="tex"', out)

    def test_counters_are_separate_by_default(self):
        source = ("\\begin{theorem} a \\end{theorem}\\begin{lemma} b \\end{lemma}"
                  "\\begin{theorem} c \\end{theorem}\\begin{definition} d \\end{definition}")
        names = re.findall(r'<span class="thm-name">(.*?)</span>', html(source))
        self.assertEqual(names, ["Theorem 1", "Lemma 1", "Theorem 2", "Definition 1"])

    def test_shared_counter_option(self):
        source = "\\begin{theorem} a \\end{theorem}\\begin{lemma} b \\end{lemma}\\begin{remark} c \\end{remark}"
        names = re.findall(r'<span class="thm-name">(.*?)</span>', html(source, sharedTheoremCounter=True))
        self.assertEqual(names, ["Theorem 1", "Lemma 2", "Remark 3"])

    def test_theorems_numbered_within_sections(self):
        source = ("\\section{A}\\begin{theorem} a \\end{theorem}\\begin{theorem} b \\end{theorem}"
                  "\\section{B}\\begin{theorem}\\label{t} c \\end{theorem}")
        result = compile_tex(source, theoremsWithin="section")
        self.assertEqual(result["labels"]["t"]["num"], "2.1")
        self.assertEqual(result["labels"]["t"]["id"], "theorem-2-1")

    def test_styles(self):
        out = html("\\begin{definition} d \\end{definition}\\begin{remark} r \\end{remark}")
        self.assertIn('class="thm thm-definition"', out)
        self.assertIn('class="thm thm-remark"', out)

    def test_newtheorem(self):
        source = ("\\newtheorem{satz}{Satz}[section]\n\\newtheorem{hilfssatz}[satz]{Hilfssatz}\n"
                  "\\theoremstyle{remark}\\newtheorem*{bem}{Bemerkung}\n"
                  "\\section{S}\n\\begin{satz} a \\end{satz}\\begin{hilfssatz} b \\end{hilfssatz}\\begin{bem} c \\end{bem}")
        result = compile_tex(source)
        names = re.findall(r'<span class="thm-name">(.*?)</span>', "".join(b["html"] for b in result["blocks"]))
        self.assertEqual(names, ["Satz 1.1", "Hilfssatz 1.2", "Bemerkung"])
        self.assertIn('class="thm thm-remark"', result["blocks"][-1]["html"])
        self.assertEqual(result["environments"], ["bem", "hilfssatz", "satz"])
        self.assertEqual(result["diagnostics"], [])

    def test_proof_ends_with_a_tombstone(self):
        out = html("\\begin{proof}\nFirst.\n\nLast.\n\\end{proof}")
        self.assertEqual(out, '<div class="proof"><p><span class="proof-head">Proof.</span> First.</p>'
                              '<p>Last. <span class="qed">\u25a1</span></p></div>')

    def test_proof_title_and_symbol_option(self):
        out = html("\\begin{proof}[Proof of the lemma] x \\end{proof}", qedSymbol="QED")
        self.assertIn('<span class="proof-head">Proof of the lemma.</span>', out)
        self.assertIn('<span class="qed">QED</span>', out)

    def test_qedhere_moves_the_tombstone(self):
        out = html("\\begin{proof} So \\[ x = y \\] done \\qedhere\n\nmore \\end{proof}")
        self.assertEqual(out.count('class="qed"'), 1)

    def test_proof_ending_in_a_formula_gets_its_own_tombstone_line(self):
        out = html("\\begin{proof} So \\[ x \\] \\end{proof}")
        self.assertIn('<p class="tail"> <span class="qed">', out)

    def test_theorem_reference_names(self):
        source = "\\begin{lemma}\\label{l} x \\end{lemma}\n\\ref{l}, \\cref{l}, \\Cref{l}, \\autoref{l}"
        para = compile_tex(source)["blocks"][1]["html"]
        for expected in (">1<", ">lemma&nbsp;1<", ">Lemma&nbsp;1<"):
            self.assertIn(expected, para)
        self.assertEqual(para.count('href="#lemma-1"'), 4)

    def test_theorems_appear_in_the_outline(self):
        outline = compile_tex("\\section{S}\n\\begin{theorem}[Main] x \\end{theorem}")["outline"]
        self.assertEqual([(e["kind"], e["title"]) for e in outline], [("section", "S"), ("theorem", "Theorem 1 (Main)")])


class TableTest(unittest.TestCase):
    SOURCE = "\\begin{tabular}{|l|c|r|}\n\\hline\na & b & c \\\\\n\\hline\n1 & $x$ & 3\\% \\\\\n\\hline\n\\end{tabular}"

    def test_cells_alignment_and_rules(self):
        out = html(self.SOURCE)
        self.assertTrue(out.startswith('<div class="table-wrap"><table class="tabular">'))
        self.assertEqual(out.count("<tr"), 2)
        self.assertEqual(out.count("<td"), 6)
        self.assertIn('<tr class="rule-thin"><td class="al-l bl br">a</td><td class="al-c br">b</td>'
                      '<td class="al-r br">c</td></tr>', out)
        self.assertIn('<tr class="rule-thin rule-below-thin">', out)
        self.assertIn('<td class="al-r br">3%</td>', out)
        self.assertEqual(codes(self.SOURCE), [])

    def test_multicolumn(self):
        out = html("\\begin{tabular}{lcr}\n\\multicolumn{2}{c}{wide} & z \\\\\n a & b & c\n\\end{tabular}")
        self.assertIn('<td class="al-c" colspan="2">wide</td><td class="al-r">z</td>', out)

    def test_booktabs(self):
        out = html("\\begin{tabular}{ll}\n\\toprule\nA & B \\\\\n\\midrule\n1 & 2 \\\\\n\\bottomrule\n\\end{tabular}")
        self.assertIn('<tr class="rule-thick">', out)
        self.assertIn('<tr class="rule-thin rule-below-thick">', out)

    def test_column_specification(self):
        out = html("\\begin{tabular}{@{}p{3cm}*{2}{c}@{}}\n a & b & c\n\\end{tabular}")
        self.assertIn('<td class="al-p">a</td><td class="al-c">b</td><td class="al-c">c</td>', out)

    def test_table_cell_keeps_escaped_ampersand(self):
        self.assertIn("<td class=\"al-l\">R&amp;D</td>", html("\\begin{tabular}{l}\nR\\&D\n\\end{tabular}"))

    def test_missing_cells_do_not_break_the_table(self):
        out = html("\\begin{tabular}{lll}\n a & b \\\\\n c\n\\end{tabular}")
        self.assertEqual(out.count("<tr"), 2)
        self.assertEqual(out.count("<td"), 3)


class FloatTest(unittest.TestCase):
    def test_figure_caption_and_label(self):
        source = ("\\begin{figure}[h]\n\\centering\n\\includegraphics{https://example.org/a.png}\n"
                  "\\caption{A \\emph{picture}}\\label{fig:a}\n\\end{figure}\nSee Figure~\\ref{fig:a}.")
        result = compile_tex(source)
        figure = result["blocks"][0]["html"]
        self.assertTrue(figure.startswith('<figure class="float float-figure" id="fig-1" style="text-align:center">'))
        self.assertIn('<div class="caption"><span class="cap-label">Figure 1.</span> A <em>picture</em></div>', figure)
        self.assertIn('<a class="ref" href="#fig-1" data-ref="fig:a">1</a>', result["blocks"][1]["html"])

    def test_tables_and_figures_count_separately(self):
        source = ("\\begin{figure}\\caption{f}\\end{figure}"
                  "\\begin{table}\\caption{t}\\label{t}\\begin{tabular}{l} x \\end{tabular}\\end{table}")
        result = compile_tex(source)
        self.assertEqual(result["labels"]["t"]["num"], "1")
        self.assertIn("Table 1.", result["blocks"][1]["html"])
        self.assertIn('id="tab-1"', result["blocks"][1]["html"])

    def test_caption_outside_a_float_has_no_number(self):
        self.assertEqual(html(r"\caption{lonely}"), '<div class="caption">lonely</div>')


class BibliographyTest(unittest.TestCase):
    SOURCE = ("As shown in \\cite{knuth} and \\cite[p.~3]{lamport,nobody}.\n"
              "\\begin{thebibliography}{9}\n\\bibitem{knuth} D. Knuth, \\emph{The \\TeX book}.\n"
              "\\bibitem[L94]{lamport} L. Lamport.\n\\end{thebibliography}")

    def test_citations_link_to_the_entries(self):
        result = compile_tex(self.SOURCE)
        para = result["blocks"][0]["html"]
        self.assertIn('<span class="cite">[<a class="ref" href="#bib-knuth">1</a>]</span>', para)
        self.assertIn('<a class="ref" href="#bib-lamport">L94</a>, <span class="cite-key">nobody</span>, p.\u00a03]', para)
        self.assertEqual(result["bib"], ["knuth", "lamport"])

    def test_bibliography_block(self):
        block = compile_tex(self.SOURCE)["blocks"][1]
        self.assertEqual(block["kind"], "bibliography")
        self.assertIn('<li id="bib-knuth"><span class="item-label">[1]</span>', block["html"])
        self.assertIn('<li id="bib-lamport"><span class="item-label">[L94]</span>', block["html"])


class ContainerTest(unittest.TestCase):
    def test_quote_and_center(self):
        self.assertEqual(html("\\begin{quote}\nwise words\n\\end{quote}"),
                         '<blockquote class="env env-quote"><p>wise words</p></blockquote>')
        self.assertEqual(html("\\begin{center} mid \\end{center}"), '<div class="env env-center"><p>mid</p></div>')

    def test_abstract(self):
        self.assertIn('<div class="env-title">Abstract</div><p>short', html("\\begin{abstract} short \\end{abstract}"))

    def test_unknown_environment_keeps_its_content(self):
        result = compile_tex("\\begin{mystery} still \\textbf{shown} \\end{mystery}")
        self.assertIn('<div class="env env-unknown" data-env="mystery"><div class="env-label">mystery</div>',
                      result["blocks"][0]["html"])
        self.assertIn("still <strong>shown</strong>", result["blocks"][0]["html"])
        self.assertEqual([d["code"] for d in result["diagnostics"]], ["unknown-env"])

    def test_picture_environments_show_their_source(self):
        result = compile_tex("\\begin{tikzpicture}\n\\draw (0,0) -- (1,1);\n\\end{tikzpicture}")
        self.assertEqual(result["blocks"][0]["kind"], "unsupported")
        self.assertIn("<pre><code>\\draw (0,0) -- (1,1);</code></pre>", result["blocks"][0]["html"])
        self.assertEqual([(d["code"], d["severity"]) for d in result["diagnostics"]], [("unsupported-env", "info")])

    def test_nested_environments(self):
        out = html("\\begin{quote}\\begin{itemize}\\item \\begin{center} x \\end{center}\\end{itemize}\\end{quote}")
        self.assertIn("<blockquote", out)
        self.assertIn('<div class="item-body"><div class="env env-center"><p>x</p></div></div>', out)


if __name__ == "__main__":
    unittest.main()
