"""The preview inserts the engine's HTML into the page, so the engine is the
only thing standing between a pasted note and script injection. These tests
pin down exactly which markup it may ever produce."""

import re
import unittest
from html.parser import HTMLParser

from _engine import ROOT, compile_tex, html

SAMPLE = (ROOT / "tests" / "fixtures" / "sample.tex").read_text(encoding="utf-8")

ALLOWED = {
    "p": {"class"}, "div": {"class", "id", "style", "data-env", "data-o", "role", "aria-label"},
    "span": {"class", "style", "title", "data-o", "data-ref"}, "a": {"class", "href", "target", "rel", "id", "data-ref", "aria-label"},
    "strong": {"class"}, "em": set(), "i": set(), "u": set(), "s": set(), "sup": {"class"}, "sub": set(), "mark": set(),
    "code": set(), "pre": {"class", "data-lang"}, "br": set(), "hr": {"class"},
    "h1": {"class", "id"}, "h2": {"class", "id"}, "h3": {"class", "id"}, "h4": {"class", "id"}, "h5": {"class", "id"},
    "h6": {"class", "id"}, "ul": {"class"}, "ol": {"class"}, "li": {"class", "id"},
    "table": {"class"}, "tr": {"class"}, "td": {"class", "colspan"},
    "figure": {"class", "id", "style"}, "blockquote": {"class", "style"}, "section": {"class"}, "nav": {"class"},
    "header": {"class"}, "img": {"class", "src", "alt", "loading", "decoding", "referrerpolicy", "style"},
}
STYLE_PREFIXES = ("color:", "background:", "border:", "width:", "height:", "text-align:")
SCHEME = re.compile(r"^([a-zA-Z][a-zA-Z0-9+.-]*):")  # how a browser recognises "scheme:"

PAYLOADS = (
    "<script>alert(1)</script>", "<img src=x onerror=alert(1)>", '"><svg onload=alert(1)>',
    "' onmouseover='alert(1)", "javascript:alert(1)", "</span><script>alert(1)</script>",
    "x\" style=\"background:url(javascript:alert(1))", "&lt;script&gt;", "<!-- --><iframe src=//evil>",
)

#: Every place a note can put text: {P} is replaced by each payload.
CONTEXTS = (
    "{P}", "\\textbf{{P}}", "\\section{{P}}", "\\section{A}\\label{{P}} \\ref{{P}}", "\\ref{{P}}", "\\eqref{{P}}",
    "\\cite{{P}}", "\\cite[{P}]{k}", "\\href{{P}}{link}", "\\href{https://example.org}{{P}}", "\\url{{P}}",
    "\\includegraphics{{P}}", "\\includegraphics[width={P}]{https://example.org/a.png}",
    "\\textcolor{{P}}{x}", "\\textcolor[HTML]{{P}}{x}", "\\colorbox{{P}}{x}", "\\fcolorbox{{P}}{{P}}{x}",
    "\\hspace{{P}}", "\\vspace{{P}}", "${P}$", "\\[{P}\\]", "\\begin{equation}\\label{{P}}{P}\\tag{{P}}\\end{equation}\\eqref{{P}}",
    "\\begin{{P}}x\\end{{P}}", "\\begin{theorem}[{P}]\\label{t}x\\end{theorem}\\cref{t}",
    "\\newtheorem{evil}{{P}}\\begin{evil}\\label{e}x\\end{evil}\\cref{e} \\Cref{e} \\autoref{e}",
    "\\theoremstyle{{P}}\\newtheorem{evil}{T}\\begin{evil}x\\end{evil}",
    "\\begin{proof}[{P}]x\\end{proof}", "\\begin{itemize}\\item[{P}] x\\end{itemize}",
    "\\begin{enumerate}[{P}]\\item x\\end{enumerate}", "\\begin{enumerate}[label={P}\\arabic*]\\item x\\end{enumerate}",
    "\\begin{description}\\item[{P}] x\\end{description}", "\\begin{tabular}{{P}}{P} & x\\end{tabular}",
    "\\begin{figure}\\caption{{P}}\\label{{P}}\\end{figure}", "\\footnote{{P}}", "\\verb|{P}|",
    "\\begin{verbatim}\n{P}\n\\end{verbatim}", "\\begin{lstlisting}[language={P}]\nx\n\\end{lstlisting}",
    "\\begin{minted}{{P}}\nx\n\\end{minted}", "\\begin{tikzpicture}{P}\\end{tikzpicture}",
    "\\title{{P}}\\author{{P}}\\date{{P}}\\maketitle", "\\tableofcontents\\section{{P}}",
    "\\begin{thebibliography}{9}\\bibitem[{P}]{{P}} {P}\\end{thebibliography}\\cite{{P}}",
    "\\newcommand{\\x}{{P}}\\x $\\x$", "\\nosuchcommand{P}", "\\begin{abstract}{P}\\end{abstract}",
    "\\begin{frame}{{P}}x\\end{frame}", "\\multicolumn{2}{{P}}{{P}}", "\\todo{{P}}",
)


class Audit(HTMLParser):
    """Collects everything in a piece of markup that is not on the allow-list."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.problems = []

    def handle_starttag(self, tag, attrs):
        allowed = ALLOWED.get(tag)
        if allowed is None:
            self.problems.append(f"tag <{tag}>")
            return
        for name, value in attrs:
            value = value or ""
            if name not in allowed:
                self.problems.append(f"attribute {name} on <{tag}>")
            elif any(ch < " " for ch in value):
                self.problems.append(f"control character in {name}")
            elif name == "href" and SCHEME.match(value) and SCHEME.match(value).group(1).lower() not in ("http", "https", "mailto"):
                self.problems.append(f"href {value!r}")
            elif name == "src" and not value.lower().startswith(("http://", "https://", "data:image/")):
                self.problems.append(f"src {value!r}")
            elif name == "style":
                for declaration in filter(None, value.split(";")):
                    if not declaration.startswith(STYLE_PREFIXES) or "url(" in declaration or "expression" in declaration:
                        self.problems.append(f"style {declaration!r}")

    def handle_comment(self, data):
        self.problems.append("comment")

    def handle_decl(self, decl):
        self.problems.append("declaration")

    def handle_pi(self, data):
        self.problems.append("processing instruction")


def audit(markup):
    parser = Audit()
    parser.feed(markup)
    parser.close()
    return parser.problems


class SafetyTest(unittest.TestCase):
    def test_the_audit_itself_catches_bad_markup(self):
        self.assertTrue(audit("<script>x</script>"))
        self.assertTrue(audit('<p onclick="x">'))
        self.assertTrue(audit('<a href="javascript:x">'))
        self.assertTrue(audit('<a href="JavaScript:x">'))
        self.assertTrue(audit('<a href="java\tscript:x">'))
        self.assertTrue(audit('<img src="x.png">'))
        self.assertEqual(audit('<a href="x&quot; style=&quot;y:z">'), [])  # no scheme: a relative link
        self.assertTrue(audit('<span style="background:url(x)">'))
        self.assertEqual(audit('<p class="a">x <a href="#b">c</a></p>'), [])

    def test_ordinary_notes_use_only_allowed_markup(self):
        self.assertEqual(audit(html(SAMPLE)), [])

    def test_payloads_cannot_escape_from_any_context(self):
        for context in CONTEXTS:
            for payload in PAYLOADS:
                source = context.replace("{P}", payload)
                with self.subTest(source=source):
                    result = compile_tex(source)
                    self.assertNotIn("crashed", result)
                    markup = "".join(block["html"] for block in result["blocks"])
                    markup += "".join(entry.get("html", "") for entry in result["outline"])
                    self.assertEqual(audit(markup), [])

    def test_payloads_in_the_shared_preamble(self):
        for payload in PAYLOADS:
            preamble = "\\newcommand{\\x}{" + payload + "}\\newtheorem{evil}{" + payload + "}"
            markup = html("\\x \\begin{evil}\\label{e} y \\end{evil} \\cref{e}", preamble=preamble)
            self.assertEqual(audit(markup), [])

    def test_options_are_escaped(self):
        markup = html("\\today \\maketitle \\begin{proof}x\\end{proof}", today="<script>1</script>", qedSymbol="<b onclick=x>")
        self.assertEqual(audit(markup), [])

    def test_text_is_shown_not_interpreted(self):
        self.assertEqual(html("<script>alert(1)</script>"), "<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>")


if __name__ == "__main__":
    unittest.main()
