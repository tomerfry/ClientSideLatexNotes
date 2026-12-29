import datetime
import re
import unittest

from _engine import codes, compile_tex, html

from texnotes.lang import (
    LANGUAGE_NAMES, LANGUAGE_TAGS, NAMES, direction_of, facing, format_date, language_named, letters,
    main_language_of, name_of, tag_named, to_hebrew,
)
from texnotes.lexer import tokenize
from texnotes.parser import closing_braces, measure_words

HEBREW = "כל פונקציה רציפה בקטע סגור היא חסומה."
IN_HEBREW = "\\usepackage[hebrew]{babel}"
ENGLISH = "Every continuous function on a closed interval is bounded."


def blocks(source, **options):
    return [block["html"] for block in compile_tex(source, **options)["blocks"]]


def said(source, **options):
    result = compile_tex(source, **options)
    return result["language"], result["dir"]


class LanguageOfANoteTest(unittest.TestCase):
    def test_a_note_is_in_the_language_most_of_its_words_are_in(self):
        self.assertEqual(said(ENGLISH), ("en", "ltr"))
        self.assertEqual(said(HEBREW), ("he", "rtl"))
        self.assertEqual(said(HEBREW + "\n\n" + ENGLISH + " " + ENGLISH), ("en", "ltr"))
        self.assertEqual(said(HEBREW + " " + HEBREW + "\n\n" + ENGLISH), ("he", "rtl"))
        self.assertEqual(said(""), ("en", "ltr"))
        self.assertEqual(said("$x^2$ 1 2 3"), ("en", "ltr"))

    def test_names_of_environments_labels_and_formulas_are_not_words(self):
        # Eight Hebrew letters, and Latin ones only where LaTeX wants them.
        source = ("\\begin{theorem}\\label{thm:main}\nאם $x > 0$ אז $x^2 > 0$.\n\\end{theorem}\n"
                  "\\begin{proof}\nברור.\n\\end{proof}\n\\begin{equation}\\label{eq:long-name} abcdefgh = ijklmnop \\end{equation}")
        self.assertEqual(said(source), ("he", "rtl"))
        self.assertIn("משפט 1", html(source))

    def test_what_is_counted(self):
        def words(source):
            return measure_words(tokenize(source))

        self.assertEqual(words("abc שלום"), (4, 4, 3))
        self.assertEqual(words("$abc$ \\(abc\\) \\[abc\\] $$abc$$ שלום"), (4, 4, 0))
        self.assertEqual(words("\\begin{align*} abc &= d \\end{align*} שלום"), (4, 4, 0))
        self.assertEqual(words("\\label{abc}\\ref{abc}\\cite[abc]{abc}\\usepackage[abc]{abc} שלום"), (4, 4, 0))
        self.assertEqual(words("\\includegraphics[width=3cm]{https://example.org/a.png}\\url{https://example.org}"), (0, 0, 0))
        self.assertEqual(words("\\newcommand{\\abc}[1]{abc #1}\\def\\abc#1{abc}\\newcommand\\abc{abc} שלום"), (4, 4, 0))
        self.assertEqual(words("\\begin{tabular}{lcr} שלום \\end{tabular}\\begin{minipage}{3cm}\\end{minipage}"), (4, 4, 0))
        self.assertEqual(words("\\section{abc} \\textbf{abc} \\emph{שלום}"), (4, 4, 6))
        self.assertEqual(words("% abc\nשלום \\verb|abc|"), (4, 4, 0))
        self.assertEqual(words("abc \\end{document} שלום"), (0, 0, 3))
        # A formula that is never closed ends with its paragraph, as it does for the parser.
        self.assertEqual(words("$abc\n\nשלום"), (4, 4, 0))
        self.assertEqual(words("مرحبا שלום abc"), (9, 4, 3))
        # What is opened and never closed is passed over where it stands; the words after it are still words.
        self.assertEqual(words("\\label{abc שלום"), (4, 4, 3))
        self.assertEqual(words("\\cite[abc שלום"), (4, 4, 3))
        self.assertEqual(words("\\cite[abc\n\nשלום] {abc}"), (4, 4, 6))
        self.assertEqual(words("\\begin{abc שלום"), (4, 4, 3))
        self.assertEqual(words("\\begin{align} abc \\end{abc} abc \\end{align} שלום"), (4, 4, 0))
        self.assertEqual(words("\\label{a{b}c}{abc} שלום"), (4, 4, 3))

    def test_groups_are_matched_in_one_pass(self):
        self.assertEqual(closing_braces(tokenize("a{b{c}d}e")), {1: 7, 3: 5})
        self.assertEqual(closing_braces(tokenize("}{a}{{b}")), {1: 3, 5: 7})
        self.assertEqual(closing_braces(tokenize("{{{")), {})

    def test_a_note_that_closes_nothing_is_still_read_once(self):
        class Counted(list):
            """The tokens of a note, counting how often one of them is looked at: one by one, in a
            slice (each token of it is one look) or in a walk over all of them."""
            looks = 0

            def __getitem__(self, index):
                found = list.__getitem__(self, index)
                self.looks += len(found) if isinstance(index, slice) else 1
                return found

            def __iter__(self):
                for token in list.__iter__(self):
                    self.looks += 1
                    yield token

        shapes = ("\\label{", "\\cite[", "\\begin{", "\\ref{", "\\href{", "\\url{", "\\newcommand{", "\\def\\a{",
                  "\\includegraphics{", "\\usepackage{", "\\begin{minipage}{", "\\begin{otherlanguage}{",
                  "\\begin{tabular}{", "\\begin{align}\\end{", "\\begin{align}", "\\cite[a]{", "\\textbf{", "$", "\\(")
        for shape in shapes:
            with self.subTest(shape=shape):
                tokens = Counted(tokenize("שלום " + shape * 3000))
                self.assertEqual(measure_words(tokens)[:2], (4, 4))
                self.assertLess(tokens.looks, 12 * len(tokens))
        # ... and one that closes everything at the very end, group inside group.
        tokens = Counted(tokenize("שלום \\begin{align}" + "\\end{" * 3000 + "}" * 3000))
        measure_words(tokens)
        self.assertLess(tokens.looks, 12 * len(tokens))

    def test_arabic_is_written_from_the_right_and_named_in_english(self):
        result = compile_tex("\\begin{theorem}مرحبا بالعالم\\end{theorem}")
        self.assertEqual((result["language"], result["dir"]), ("en", "rtl"))
        self.assertIn("Theorem 1", result["blocks"][0]["html"])

    def test_babel_says_the_language(self):
        hebrew = "\\usepackage[english,hebrew]{babel}\n"
        self.assertEqual(said(hebrew + ENGLISH), ("he", "rtl"))
        self.assertEqual(said("\\usepackage[hebrew,english]{babel}\n" + HEBREW), ("en", "ltr"))
        self.assertEqual(said("\\usepackage[main=hebrew,english]{babel}\n" + ENGLISH), ("he", "rtl"))
        self.assertEqual(said("\\usepackage[bidi=basic]{babel}\n" + ENGLISH), ("en", "ltr"))
        self.assertEqual(said("\\documentclass[hebrew]{article}\\usepackage{babel}\n" + ENGLISH), ("he", "rtl"))
        self.assertEqual(said("\\documentclass[hebrew]{article}\n" + ENGLISH), ("en", "ltr"))  # nothing reads it
        self.assertEqual(said("\\usepackage[french]{babel}\n" + HEBREW), ("en", "ltr"))
        self.assertEqual(said("\\usepackage[arabic]{babel}\n" + ENGLISH), ("en", "rtl"))

    def test_polyglossia_says_the_language(self):
        self.assertEqual(said("\\usepackage{polyglossia}\\setmainlanguage{hebrew}\\setotherlanguage{english}\n" + ENGLISH),
                         ("he", "rtl"))
        self.assertEqual(said("\\setdefaultlanguage[numerals=hebrew]{hebrew}\n" + ENGLISH), ("he", "rtl"))
        self.assertEqual(codes("\\usepackage{polyglossia}\\setmainlanguage{hebrew}\\setotherlanguages{english,french}"
                               "\\newfontfamily\\hebrewfont[Script=Hebrew]{David CLM}\\setmainfont{Libertinus Serif}"), [])

    def test_selectlanguage_before_the_first_word_says_the_language(self):
        self.assertEqual(said("\\selectlanguage{hebrew}\n" + ENGLISH), ("he", "rtl"))
        self.assertEqual(said("\\begin{document}\\selectlanguage{hebrew} " + ENGLISH + "\\end{document}"), ("he", "rtl"))
        self.assertEqual(said("\n% a comment\n\n  \\selectlanguage{hebrew} " + ENGLISH), ("he", "rtl"))
        self.assertEqual(said("\\usepackage[hebrew]{babel}\n\\selectlanguage{english}\n" + ENGLISH), ("en", "ltr"))

    def test_selectlanguage_after_the_first_word_changes_the_language_from_there(self):
        # The note began in English, and is an English note: what follows the command is in Hebrew.
        for opening in ("Words in English. ", "$x$ ", "\\emph{Words} "):
            source = opening + "\\selectlanguage{hebrew} More words, and more of them still.\n\n\\begin{proof}x\\end{proof}"
            self.assertEqual(said(source), ("en", "ltr"), opening)
            self.assertIn("הוכחה.", blocks(source)[1], opening)
        self.assertEqual(said(ENGLISH + "\n\nMore \\selectlanguage{hebrew} words."), ("en", "ltr"))
        # After it, the note has been begun: what follows is named in the new language, the note is not.
        source = ENGLISH + "\n\n\\selectlanguage{hebrew}\n\\begin{proof}x\\end{proof}"
        self.assertEqual(said(source), ("en", "ltr"))
        self.assertIn("הוכחה", html(source))

    def test_a_language_chosen_in_a_group_or_an_argument_ends_with_it(self):
        # After words, in a group that begins with it: the note began in English all the same.
        for inside in ("{\\selectlanguage{hebrew} more words here.}", "\\textbf{\\selectlanguage{hebrew} more}",
                       "\\emph{\\selectlanguage{hebrew} more}", "\\footnote{\\selectlanguage{hebrew} הערה}",
                       "\\mbox{\\selectlanguage{hebrew} more}", "\\href{https://example.org}{\\selectlanguage{hebrew} more}",
                       "\\textcolor{red}{\\selectlanguage{hebrew} more}"):
            with self.subTest(inside=inside):
                self.assertEqual(said(ENGLISH + " " + inside), ("en", "ltr"))
        # ... and in the first thing of a note that is not its text: a heading, the title.
        self.assertEqual(said("\\section{{\\selectlanguage{hebrew} כותרת}}\n" + ENGLISH), ("en", "ltr"))
        self.assertEqual(said("\\title{{\\selectlanguage{hebrew} כותרת}}\\maketitle\n" + ENGLISH), ("en", "ltr"))
        # At the very beginning of a note, a group is a group: what it says is not the note's.
        self.assertEqual(said("{\\selectlanguage{hebrew} שלום} " + ENGLISH), ("en", "ltr"))
        # What follows the group is named in the language of the note again.
        for opening in ("{\\selectlanguage{hebrew} שלום} text", "Text\\footnote{\\selectlanguage{hebrew} הערה} goes on."):
            with self.subTest(opening=opening):
                self.assertIn("Proof.", html(opening + "\n\n\\begin{proof}x\\end{proof}"))
        # Inside it, things are named in the language that was chosen there.
        markup = html(ENGLISH + " \\footnote{\\selectlanguage{hebrew} ראו \\autoref{f}.}"
                      "\n\n\\begin{figure}x\\caption{c}\\label{f}\\end{figure}")
        self.assertIn("איור&nbsp;1", markup)
        self.assertIn("Figure 1", markup)

    def test_the_language_of_the_note_is_the_one_its_text_begins_in(self):
        source = ("\\usepackage[hebrew,english]{babel}\\begin{document}"
                  "\\begin{otherlanguage}{hebrew}" + HEBREW + "\\end{otherlanguage}\n\n" + ENGLISH + "\\end{document}")
        self.assertEqual(said(source), ("en", "ltr"))

    def test_the_options_say_the_language_unless_the_note_does(self):
        self.assertEqual(said(HEBREW, language="en"), ("en", "ltr"))
        self.assertEqual(said(ENGLISH, language="he"), ("he", "rtl"))
        self.assertEqual(said("\\usepackage[english]{babel}\n" + ENGLISH, language="he"), ("en", "ltr"))
        self.assertEqual(said(ENGLISH, language="auto"), ("en", "ltr"))
        self.assertEqual(said(HEBREW, language="klingon"), ("he", "rtl"))
        self.assertEqual(said(HEBREW, direction="ltr"), ("he", "ltr"))
        self.assertEqual(said(ENGLISH, direction="rtl"), ("en", "rtl"))
        self.assertEqual(said(ENGLISH, direction="sideways"), ("en", "ltr"))

    def test_the_preamble_of_every_note_can_say_the_language(self):
        self.assertEqual(said(ENGLISH, preamble="\\usepackage[hebrew]{babel}"), ("he", "rtl"))
        self.assertEqual(said("\\usepackage[english]{babel}\n" + ENGLISH, preamble="\\usepackage[hebrew]{babel}"),
                         ("en", "ltr"))
        self.assertIn("משפט", html("\\begin{theorem}x\\end{theorem}", preamble="\\usepackage[hebrew]{babel}"))

    def test_names_of_languages(self):
        self.assertEqual(language_named(" Hebrew "), ("he", "rtl"))
        self.assertEqual(language_named("british"), ("en", "ltr"))
        self.assertEqual(language_named("farsi"), ("en", "rtl"))
        self.assertIsNone(language_named("bidi=basic"))
        self.assertIsNone(language_named(""))
        self.assertEqual(main_language_of("english, hebrew"), ("he", "rtl"))
        self.assertEqual(main_language_of("hebrew, main = english"), ("en", "ltr"))
        self.assertIsNone(main_language_of("provide=*, shorthands=off"))
        self.assertTrue(all(direction in ("ltr", "rtl") for _language, direction in LANGUAGE_NAMES.values()))

    def test_what_a_page_calls_each_language(self):
        self.assertEqual(set(LANGUAGE_TAGS), set(LANGUAGE_NAMES))
        for name, tag in LANGUAGE_TAGS.items():
            with self.subTest(language=name):
                self.assertRegex(tag, r"^[a-z]{2,3}(-[A-Z][a-z]{3})?(-[A-Z]{2})?$")
                # The two languages the engine has names in are called what the result calls them.
                self.assertEqual(tag.split("-")[0] in ("en", "he"), LANGUAGE_NAMES[name][0] == "he" or name in (
                    "english", "american", "usenglish", "british", "ukenglish", "canadian", "australian", "newzealand"))
        self.assertEqual([tag_named(name) for name in (" Hebrew ", "british", "farsi", "polish", "klingon", "")],
                         ["he", "en-GB", "fa", "pl", None, None])


class NamesTest(unittest.TestCase):
    def test_every_name_has_its_hebrew(self):
        self.assertEqual(set(NAMES["he"]), set(NAMES["en"]))
        for key, name in NAMES["he"].items():
            with self.subTest(name=key):
                self.assertEqual(direction_of(name), "rtl")
                self.assertEqual(direction_of(NAMES["en"][key]), "ltr")

    def test_theorems_and_proofs(self):
        source = ("\\begin{theorem}[פיתגורס]\\label{t}x\\end{theorem}\\begin{lemma}y\\end{lemma}\\begin{defn}z\\end{defn}"
                  "\\begin{proof}w\\end{proof}\\begin{solution}v\\end{solution}")
        markup = html(HEBREW + "\n\n" + source)
        for name in ("משפט 1", "למה 1", "הגדרה 1", "הוכחה.", "פתרון."):
            self.assertIn(name, markup)
        result = compile_tex(HEBREW + "\n\n" + source)
        self.assertEqual(result["labels"]["t"]["title"], "משפט")
        self.assertEqual([entry["title"] for entry in result["outline"]], ["משפט 1 (פיתגורס)", "למה 1", "הגדרה 1"])
        english = html(ENGLISH + "\n\n" + source)
        for name in ("Theorem 1", "Lemma 1", "Definition 1", "Proof.", "Solution."):
            self.assertIn(name, english)

    def test_a_theorem_the_note_declares_keeps_the_title_it_was_given(self):
        markup = html("\\newtheorem{theorem}{Theorem}\\newtheorem{klal}{כלל}\n" + HEBREW
                      + "\\begin{theorem}x\\end{theorem}\\begin{klal}y\\end{klal}\\begin{lemma}z\\end{lemma}")
        self.assertIn("Theorem 1", markup)
        self.assertIn("כלל 1", markup)
        self.assertIn("למה 1", markup)

    def test_figures_tables_contents_references_and_the_abstract(self):
        source = ("\\tableofcontents\\begin{abstract}" + HEBREW + "\\end{abstract}\\section{מבוא}"
                  "\\begin{figure}\\caption{ציור}\\label{f}\\end{figure}\\begin{table}\\caption{לוח}\\end{table}"
                  "\\begin{thebibliography}{9}\\bibitem{a} ספר\\end{thebibliography}")
        markup = html(source)
        self.assertIn('<div class="toc-title">תוכן העניינים</div>', markup)
        self.assertIn('<div class="env-title">תקציר</div>', markup)
        self.assertIn('<span class="cap-label">איור 1.</span>', markup)
        self.assertIn('<span class="cap-label">טבלה 1.</span>', markup)
        self.assertIn('<h2 class="sec sec-section">מקורות</h2>', markup)
        self.assertEqual(compile_tex(source)["labels"]["f"]["title"], "איור")
        english = html(source, language="en")
        for name in ("Contents", "Abstract", "Figure 1.", "Table 1.", "References"):
            self.assertIn(name, english)

    def test_references_that_name_their_kind(self):
        source = (HEBREW + "\\section{א}\\label{s}\\begin{equation}\\label{e}x\\end{equation}"
                  "\\begin{theorem}\\label{t}x\\end{theorem}\\begin{figure}\\caption{c}\\label{f}\\end{figure}\n\n"
                  "\\autoref{s} \\cref{e} \\Cref{t} \\cref{f} \\autoref{e}")
        last = blocks(source)[-1]
        self.assertEqual(re.findall(r">([^<>]+)</a>", last),
                         ["סעיף&nbsp;1", "משוואה&nbsp;(1)", "משפט&nbsp;1", "איור&nbsp;1", "משוואה&nbsp;1"])

    def test_a_reference_is_named_in_the_language_of_the_place_it_is_made(self):
        source = ("\\usepackage[english,hebrew]{babel}\\section{א}\\label{s}\n"
                  "\\cref{s} \\begin{otherlanguage}{english}\\cref{s}\\end{otherlanguage}")
        self.assertEqual(re.findall(r">([^<>]+)</a>", html(source)), ["סעיף&nbsp;1", "section&nbsp;1"])

    def test_the_date(self):
        self.assertEqual(format_date(datetime.date(2030, 4, 1), "he"), "1 באפריל 2030")
        self.assertEqual(format_date(datetime.date(2030, 4, 1), "en"), "April 1, 2030")
        self.assertEqual(format_date(datetime.date(2031, 12, 31), "he"), "31 בדצמבר 2031")
        self.assertEqual(html("\\today", date="2030-04-01"), "<p>April 1, 2030</p>")
        self.assertIn('<div class="doc-date">1 באפריל 2030</div>', html("\\title{כותרת}\\maketitle", date="2030-04-01"))
        self.assertEqual(html("היום \\today", date="2030-04-01", today="now"), "<p>היום now</p>")
        self.assertRegex(html("\\today", date="not a date"), r"^<p>[A-Z][a-z]+ \d+, \d{4}</p>$")

    def test_a_date_in_hebrew_is_one_thing_written_from_the_right(self):
        # Left to the line it is in, "1 באפריל 2030" is read as "1 2030 באפריל" wherever the line
        # is written from the left: the year would come to stand before the month.
        day = {"date": "2030-04-01"}
        self.assertEqual(html("היום \\today", **day), '<p>היום <span dir="rtl">1 באפריל 2030</span></p>')
        self.assertEqual(blocks(HEBREW + "\n\nIt was written on \\today, as it says.", **day)[1],
                         '<p dir="ltr">It was written on <span dir="rtl">1 באפריל 2030</span>, as it says.</p>')
        self.assertEqual(html("The day is \\today.", language="he", direction="ltr", **day),
                         '<p>The day is <span dir="rtl">1 באפריל 2030</span>.</p>')
        self.assertEqual(blocks(ENGLISH + "\n\n\\selectlanguage{hebrew} The day is \\today.", **day)[1],
                         '<p>The day is <span dir="rtl">1 באפריל 2030</span>.</p>')
        # A date in English needs nothing: its numbers follow its month whichever way the line goes.
        self.assertEqual(blocks(HEBREW + " \\today", language="en", **day), [f'<p dir="rtl">{HEBREW} April 1, 2030</p>'])
        self.assertNotIn("dir=", html(ENGLISH + " \\today", **day))

    def test_the_lines_of_a_title_are_each_written_their_own_way(self):
        day = {"date": "2030-04-01"}
        hebrew = HEBREW + " " + HEBREW
        # A title in English over a note in Hebrew: the name and the date are Hebrew still.
        self.assertEqual(blocks("\\title{Functional Analysis}\\author{דנה כהן}\\maketitle\n\n" + hebrew, **day)[0],
                         '<header class="title-block" dir="ltr"><h1 class="doc-title">Functional Analysis</h1>'
                         '<div class="doc-author" dir="rtl">דנה כהן</div>'
                         '<div class="doc-date" dir="rtl">1 באפריל 2030</div></header>')
        self.assertEqual(blocks("\\title{Functional Analysis}\\author{Dana Cohen}\\date{\\today}\\maketitle\n\n" + hebrew,
                                **day)[0],
                         '<header class="title-block" dir="ltr"><h1 class="doc-title">Functional Analysis</h1>'
                         '<div class="doc-author">Dana Cohen</div>'
                         '<div class="doc-date" dir="rtl"><span dir="rtl">1 באפריל 2030</span></div></header>')
        self.assertEqual(blocks("\\title{אנליזה פונקציונלית}\\author{Dana Cohen}\\date{Spring 2030}\\maketitle\n\n" + hebrew)[0],
                         '<header class="title-block"><h1 class="doc-title">אנליזה פונקציונלית</h1>'
                         '<div class="doc-author" dir="ltr">Dana Cohen</div>'
                         '<div class="doc-date" dir="ltr">Spring 2030</div></header>')
        # The date the engine writes, in English under a Hebrew title.
        self.assertIn('<div class="doc-date" dir="ltr">April 1, 2030</div>',
                      html("\\title{אנליזה פונקציונלית}\\maketitle\n\n" + hebrew, language="en", **day))
        # A note in one direction says nothing, and one that is told its direction says only what is the engine's.
        self.assertNotIn("dir=", html("\\title{A}\\author{B}\\date{C}\\maketitle " + ENGLISH))
        self.assertNotIn("dir=", html("\\title{כותרת}\\author{דנה}\\maketitle " + HEBREW, **day))
        forced = html("\\title{Functional Analysis}\\author{דנה כהן}\\maketitle\n\n" + hebrew, direction="ltr", **day)
        self.assertEqual(re.findall(r'<(\w+) class="doc-(\w+)"( dir="rtl")?>', forced),
                         [("h1", "title", ""), ("div", "author", ""), ("div", "date", ' dir="rtl"')])

    def test_names_change_with_the_language(self):
        source = ("\\usepackage[english,hebrew]{babel}\\begin{proof}x\\end{proof}\\selectlanguage{english}"
                  "\\begin{proof}y\\end{proof}\\begin{otherlanguage}{hebrew}\\begin{proof}z\\end{proof}\\end{otherlanguage}"
                  "\\begin{proof}w\\end{proof}")
        self.assertEqual(re.findall(r'<span class="proof-head"[^>]*>(.*?)\.</span>', html(source)),
                         ["הוכחה", "Proof", "הוכחה", "Proof"])

    def test_a_name_can_be_asked_for_and_changed(self):
        self.assertEqual(html("\\proofname, \\figurename, \\tablename, \\contentsname, \\refname, \\abstractname"),
                         "<p>Proof, Figure, Table, Contents, References, Abstract</p>")
        self.assertEqual(html("\\usepackage[hebrew]{babel}\\proofname, \\figurename"), "<p>הוכחה, איור</p>")
        markup = html("\\renewcommand{\\proofname}{Demonstration}\\renewcommand{\\figurename}{Fig.}"
                      "\\renewcommand{\\contentsname}{Inside}\\renewcommand{\\refname}{Sources}"
                      "\\renewcommand{\\abstractname}{Summary}\\tableofcontents\\begin{abstract}a\\end{abstract}"
                      "\\begin{proof}x\\end{proof}\\begin{figure}\\caption{c}\\end{figure}"
                      "\\begin{thebibliography}{9}\\bibitem{a} b\\end{thebibliography}\\proofname")
        for name in ("Demonstration.", "Fig. 1.", ">Inside<", ">Sources<", ">Summary<", "<p>Demonstration</p>"):
            self.assertIn(name, markup)
        # A name is a word or two: what is not, is not believed.
        self.assertIn("Proof.", html("\\renewcommand{\\proofname}{\\textbf{P}}\\begin{proof}x\\end{proof}"))
        self.assertIn("Proof.", html("\\renewcommand{\\proofname}[1]{P}\\begin{proof}x\\end{proof}"))
        self.assertEqual(name_of("nothing", "he"), "nothing")
        self.assertEqual(name_of("proof", "xx"), "Proof")


class CountingTest(unittest.TestCase):
    def test_hebrew_numerals(self):
        self.assertEqual([to_hebrew(n) for n in (1, 2, 9, 10, 11, 14, 15, 16, 17, 19, 20, 21, 30, 99)],
                         ["א", "ב", "ט", "י", "יא", "יד", "טו", "טז", "יז", "יט", "כ", "כא", "ל", "צט"])
        self.assertEqual([to_hebrew(n) for n in (100, 115, 116, 400, 500, 900, 999, 1000, 5786)],
                         ["ק", "קטו", "קטז", "ת", "תק", "תתק", "תתקצט", "א׳", "ה׳תשפו"])
        self.assertEqual([to_hebrew(n, True) for n in (1, 11, 15, 100, 115)], ["א׳", "י״א", "ט״ו", "ק׳", "קט״ו"])
        self.assertEqual([to_hebrew(n) for n in (0, -3, 10000)], ["0", "-3", "10000"])
        self.assertEqual(len({to_hebrew(n) for n in range(1, 1000)}), 999)

    def test_a_list_in_a_hebrew_note_counts_with_hebrew_letters(self):
        nested = "\\begin{enumerate}\\item a\\begin{enumerate}\\item b\\label{x}\\item c\\end{enumerate}\\end{enumerate}"
        labels = re.findall(r'<span class="item-label">(.*?)</span>', html(HEBREW + nested))
        self.assertEqual(labels, ["1.", "(א)", "(ב)"])
        self.assertEqual(compile_tex(HEBREW + nested)["labels"]["x"]["num"], "א")
        self.assertEqual(re.findall(r'<span class="item-label">(.*?)</span>', html(ENGLISH + nested)), ["1.", "(a)", "(b)"])

    def test_labels_a_list_asks_for(self):
        def labels(options, text=HEBREW):
            markup = html(text + "\\begin{enumerate}[" + options + "]" + "\\item x" * 3 + "\\end{enumerate}")
            return re.findall(r'<span class="item-label">(.*?)</span>', markup)

        self.assertEqual(labels("label=\\alph*)"), ["א)", "ב)", "ג)"])
        self.assertEqual(labels("label=\\Alph*."), ["א׳.", "ב׳.", "ג׳."])
        self.assertEqual(labels("label=\\arabic*."), ["1.", "2.", "3."])
        self.assertEqual(labels("label=\\roman*."), ["i.", "ii.", "iii."])
        self.assertEqual(labels("(א)", ENGLISH), ["(א)", "(ב)", "(ג)"])      # asked for by its first letter
        self.assertEqual(labels("label=\\alph*), start=15"), ["טו)", "טז)", "יז)"])
        self.assertEqual(labels("label=\\alph*)", ENGLISH), ["a)", "b)", "c)"])

    def test_appendices_of_a_hebrew_note(self):
        source = (HEBREW + "\\section{א}\\appendix\\section{ראשון}\\label{a}\\subsection{תת}\\label{b}"
                  "\\section{שני}\\label{c}")
        result = compile_tex(source, equationsWithin="section")
        self.assertEqual([result["labels"][key]["num"] for key in "abc"], ["א", "א.1", "ב"])
        ids = [entry["id"] for entry in result["outline"]]
        self.assertEqual(ids, ["sec-1", "sec-h1", "sec-h1-1", "sec-h2"])
        self.assertTrue(all(ident.isascii() for ident in ids))
        english = compile_tex(source, language="en")
        self.assertEqual([english["labels"][key]["num"] for key in "abc"], ["A", "A.1", "B"])


class DirectionTest(unittest.TestCase):
    def test_a_note_of_one_kind_says_nothing_about_direction(self):
        source = ("\\title{T}\\maketitle\\tableofcontents\\section{One}Text.\\footnote{Note.}\n\n"
                  "\\begin{theorem}[N]x\\end{theorem}\\begin{proof}y\\end{proof}\\begin{itemize}\\item a\\end{itemize}"
                  "\\begin{tabular}{l}a\\end{tabular}\\begin{figure}\\caption{c}\\end{figure}")
        self.assertNotIn("dir=", html(source))
        self.assertNotIn("dir=", html(source.replace("Text", "Tex\u00e9 \u2192 \u4e2d")))
        hebrew = ("\\title{כותרת}\\maketitle\\tableofcontents\\section{אחת}טקסט.\\footnote{הערה.}\n\n"
                  "\\begin{theorem}[שם]אבג\\end{theorem}\\begin{proof}דהו\\end{proof}\\begin{itemize}\\item זחט\\end{itemize}"
                  "\\begin{tabular}{l}יכל\\end{tabular}\\begin{figure}\\caption{מנס}\\end{figure}")
        self.assertEqual(said(hebrew), ("he", "rtl"))
        self.assertNotIn("dir=", html(hebrew))

    def test_a_paragraph_in_the_other_language_is_written_its_own_way(self):
        self.assertEqual(blocks(HEBREW + "\n\n" + ENGLISH + "\n\n" + HEBREW),
                         [f"<p>{HEBREW}</p>", f'<p dir="ltr">{ENGLISH}</p>', f"<p>{HEBREW}</p>"])
        self.assertEqual(blocks(ENGLISH + "\n\n" + HEBREW + "\n\n" + ENGLISH),
                         [f"<p>{ENGLISH}</p>", f'<p dir="rtl">{HEBREW}</p>', f"<p>{ENGLISH}</p>"])

    def test_a_sentence_that_borrows_words_keeps_its_direction(self):
        hebrew = HEBREW + "\n\n"
        for sentence in ("Lipschitz רציפה היא פונקציה שהנגזרת שלה חסומה", "ראו [Rudin, Theorem 3.2].",
                         "המילה function פירושה פונקציה", "$f$ היא Lipschitz", "12345", "$x$", "TeX ו-LaTeX הן תוכנות"):
            with self.subTest(sentence=sentence):
                self.assertNotIn("dir=", blocks(hebrew + sentence)[1])
        english = ENGLISH + "\n\n"
        for sentence in ("The word שלום means peace", "שלום means hello and also peace and goodbye",
                         "$f$ is רציפה, that is, continuous", "12345", "$x$"):
            with self.subTest(sentence=sentence):
                self.assertNotIn("dir=", blocks(english + sentence)[1])

    def test_a_block_goes_against_its_note_only_if_it_begins_that_way_and_most_of_it_agrees(self):
        # In a note written from the left the same holds as in one written from the right. So the lines
        # of a list of words and their translations do not turn one by one, with the length of each word.
        english = ENGLISH + " " + ENGLISH + "\n\n"
        items = "\\begin{itemize}\\item cat חתול\\item house בית\\item to go ללכת ברגל\\item שלום hello\\end{itemize}"
        self.assertEqual(re.findall(r'<li( dir="rtl")?>', html(english + items)), ["", "", "", ""])
        self.assertEqual(blocks(english + "Lipschitz רציפה היא פונקציה שהנגזרת שלה חסומה בכל הקטע הסגור.")[1],
                         "<p>Lipschitz רציפה היא פונקציה שהנגזרת שלה חסומה בכל הקטע הסגור.</p>")
        self.assertEqual(blocks(english + "פונקציה Lipschitz רציפה היא פונקציה שהנגזרת שלה חסומה.")[1],
                         '<p dir="rtl">פונקציה Lipschitz רציפה היא פונקציה שהנגזרת שלה חסומה.</p>')
        # The note can say it: the part is then written as it says, however it begins.
        for said_so in ("\\begin{hebrew}%s\\end{hebrew}", "\\begin{RTL}%s\\end{RTL}", "\\setRTL %s"):
            with self.subTest(said=said_so):
                self.assertEqual(blocks(english + said_so % "Lipschitz רציפה היא פונקציה.")[1],
                                 '<p dir="rtl">Lipschitz רציפה היא פונקציה.</p>')
        self.assertEqual(blocks("\\usepackage[hebrew]{babel}\n" + english + "Lipschitz רציפה היא פונקציה.")[1],
                         "<p>Lipschitz רציפה היא פונקציה.</p>")

    def test_what_decides(self):
        # The other way only when it begins the other way and most of it agrees.
        self.assertEqual(facing("rtl", 3, 12, "rtl"), "rtl")
        self.assertEqual(facing("rtl", 14, 9, "ltr"), "rtl")
        self.assertEqual(facing("rtl", 0, 9, "ltr"), "ltr")
        self.assertEqual(facing("rtl", 5, 5, "ltr"), "rtl")
        self.assertEqual(facing("ltr", 12, 3, "ltr"), "ltr")
        self.assertEqual(facing("ltr", 9, 14, "rtl"), "ltr")
        self.assertEqual(facing("ltr", 9, 0, "rtl"), "rtl")
        self.assertEqual(facing("ltr", 0, 0, None), "ltr")
        self.assertEqual(facing("rtl", 0, 0, None), "rtl")
        self.assertEqual(letters("Lipschitz רציפה"), (5, 9, "ltr"))
        self.assertEqual(letters("שָׁלוֹם 123 world"), (4, 5, "rtl"))
        self.assertEqual(letters("123 + 4 = ?"), (0, 0, None))
        self.assertEqual(letters("\u00e9\u0431\u4e2d"), (0, 3, "ltr"))
        self.assertEqual(letters("مرحبا"), (5, 0, "rtl"))

    def test_formulas_code_and_commands_are_not_letters(self):
        hebrew = HEBREW + "\n\n"
        for sentence in ("$abcdefghijklmnop$ שלום", "\\verb|abcdefghijklmnop| שלום", "\\undefinedcommandname שלום",
                         "\\url{https://example.org/abcdefgh} שלום", "\\ref{abcdefghijklmnop} שלום",
                         "\\cite{abcdefghijklmnop} שלום", "\\LaTeX{} שלום"):
            with self.subTest(sentence=sentence):
                self.assertNotIn("dir=", blocks(hebrew + sentence)[1])

    def test_a_block_holds_blocks_and_each_decides(self):
        # A list is written the way most of it is; an entry the other way says so itself.
        markup = html(ENGLISH + "\\begin{itemize}\\item ראשון ושני\\item שלישי ורביעי\\item third\\end{itemize}")
        self.assertIn('<ul class="list itemize lvl-1" dir="rtl">', markup)
        self.assertEqual(markup.count('<li dir="ltr">'), 1)
        self.assertEqual(markup.count("<li>"), 2)
        self.assertEqual(markup.count("dir="), 2)
        markup = html(IN_HEBREW + HEBREW + "\\begin{theorem}" + ENGLISH + "\n\n" + HEBREW + "\n\n" + ENGLISH + ENGLISH
                      + "\\end{theorem}")
        self.assertIn('data-env="theorem" dir="ltr">', markup)
        self.assertEqual(markup.count('<p dir="rtl">'), 1)
        self.assertEqual(markup.count("<p>"), 3)

    def test_the_name_of_a_theorem_is_written_its_own_way(self):
        markup = html(IN_HEBREW + HEBREW + "\\begin{theorem}" + ENGLISH + "\\end{theorem}\\begin{proof}" + ENGLISH
                      + "\\end{proof}")
        self.assertIn('<span class="thm-head" dir="rtl"><span class="thm-name">משפט 1</span>.</span>', markup)
        self.assertIn('<span class="proof-head" dir="rtl">הוכחה.</span>', markup)
        markup = html("\\newtheorem{thm}{Theorem}" + HEBREW + "\\begin{thm}" + HEBREW + "\\end{thm}")
        self.assertIn('<div class="thm thm-plain" id="thm-1" data-env="thm"><p><span class="thm-head" dir="ltr">', markup)
        self.assertNotIn("thm-head dir", html(HEBREW + "\\begin{theorem}" + HEBREW + "\\end{theorem}"))
        # A heading the proof was given is words of the note: they stand as the sentence does.
        self.assertIn('<span class="proof-head">Why.</span>',
                      html(HEBREW + "\\begin{proof}[Why]" + HEBREW + "\\end{proof}"))

    def test_tables_and_their_cells(self):
        markup = html(ENGLISH + "\\begin{tabular}{ll}שם & גיל \\\\ Dana & 30 \\\\ רון ושות & 25\\end{tabular}")
        self.assertIn('<table class="tabular" dir="rtl">', markup)
        # A cell written the other way turns its words, not itself: it keeps its side of the column.
        self.assertEqual(markup.count('<td class="al-l"><span dir="ltr">Dana</span></td>'), 1)
        self.assertEqual(markup.count("dir="), 2)

    def test_headings_captions_and_the_contents(self):
        source = (HEBREW + "\\tableofcontents\\section{מבוא}\\section{Introduction}\\section{סיכום}"
                  "\\begin{figure}\\caption{A drawing}\\end{figure}")
        markup = html(source)
        self.assertIn('<h2 class="sec sec-section" id="sec-2" dir="ltr">', markup)
        # The contents are a list of the note's: a heading written the other way turns its words, and its
        # number stays in the column of the numbers.
        self.assertIn('<nav class="toc"><div class="toc-title">', markup)
        self.assertEqual(re.findall(r'<li class="toc-l1"><a href="#sec-\d"><span class="toc-num">\d</span>(.*?)</a>', markup),
                         ["מבוא", '<span dir="ltr">Introduction</span>', "סיכום"])
        self.assertIn('<figure class="float float-figure" id="fig-1" dir="ltr"><div class="caption">'
                      '<span class="cap-label" dir="rtl">איור 1.</span> A drawing</div></figure>', markup)
        english = html(ENGLISH + "\\tableofcontents\\section{מבוא}\\section{סיכום}\\section{Last}")
        self.assertIn('<nav class="toc"><div class="toc-title">Contents</div>', english)
        self.assertEqual(re.findall(r'<li class="toc-l1"><a href="#sec-\d"><span class="toc-num">\d</span>(.*?)</a>', english),
                         ['<span dir="rtl">מבוא</span>', '<span dir="rtl">סיכום</span>', "Last"])

    def test_the_title_and_the_footnotes(self):
        markup = html(ENGLISH + "\\title{כותרת בעברית}\\author{Dana}\\maketitle Text.\\footnote{הערה בעברית.}"
                      "\\footnote{A note.}")
        self.assertIn('<header class="title-block" dir="rtl">', markup)
        self.assertIn('<li id="fn-1" dir="rtl">', markup)
        self.assertIn('<li id="fn-2">', markup)
        self.assertEqual(html("\\title{\\maketitle שלום}\\maketitle").count("title-block"), 1)

    def test_a_description_is_written_the_way_its_term_is(self):
        markup = html(ENGLISH + "\\begin{description}\\item[מונח] הסבר\\item[Term] words\\end{description}")
        self.assertEqual(re.findall(r'<div class="desc-item"( dir="rtl")?>', markup), [' dir="rtl"', ""])

    def test_a_part_that_names_its_language_is_written_that_way(self):
        source = ("\\usepackage[english,hebrew]{babel}" + HEBREW + "\n\n\\begin{otherlanguage}{english}" + HEBREW
                  + "\n\n\\begin{itemize}\\item " + HEBREW + "\\end{itemize}\\end{otherlanguage}\n\n" + ENGLISH)
        self.assertEqual(blocks(source), [
            f"<p>{HEBREW}</p>", f'<p dir="ltr">{HEBREW}</p>',
            f'<ul class="list itemize lvl-1" dir="ltr"><li><span class="item-label">•</span><div class="item-body">'
            f"<p>{HEBREW}</p></div></li></ul>", f'<p dir="ltr">{ENGLISH}</p>'])
        for begin, end in (("\\begin{hebrew}", "\\end{hebrew}"), ("\\begin{RTL}", "\\end{RTL}"),
                           ("\\begin{otherlanguage*}{hebrew}", "\\end{otherlanguage*}"), ("\\begin{Arabic}", "\\end{Arabic}")):
            with self.subTest(begin=begin):
                self.assertEqual(blocks(ENGLISH + "\n\n" + begin + ENGLISH + end + "\n\n" + ENGLISH),
                                 [f"<p>{ENGLISH}</p>", f'<p dir="rtl">{ENGLISH}</p>', f"<p>{ENGLISH}</p>"])
        for begin, end in (("\\begin{english}", "\\end{english}"), ("\\begin{LTR}", "\\end{LTR}")):
            with self.subTest(begin=begin):
                self.assertEqual(blocks(HEBREW + "\n\n" + begin + HEBREW + end + "\n\n" + HEBREW),
                                 [f"<p>{HEBREW}</p>", f'<p dir="ltr">{HEBREW}</p>', f"<p>{HEBREW}</p>"])

    def test_such_a_part_is_not_a_block_of_its_own(self):
        # A whole note inside \begin{hebrew} must still be many blocks: the preview redraws only what changed.
        result = compile_tex("\\begin{hebrew}\n\\section{א}\n" + HEBREW + "\n\n" + HEBREW + "\n\\end{hebrew}")
        self.assertEqual([block["kind"] for block in result["blocks"]], ["heading", "para", "para"])
        self.assertEqual(result["blocks"][1]["line"], 3)
        self.assertEqual(result["diagnostics"], [])
        self.assertEqual(codes("\\begin{hebrew}\n" + HEBREW), ["unclosed-env"])
        self.assertEqual(codes("\\begin{otherlanguage}{klingon}x\\end{otherlanguage}"), [])

    def test_a_direction_that_is_set_lasts_until_its_environment_ends(self):
        source = (ENGLISH + "\n\n\\begin{center}\\setRTL " + ENGLISH + "\n\n" + ENGLISH + "\\end{center}\n\n" + ENGLISH
                  + "\n\n\\setRTL " + ENGLISH + "\n\n" + ENGLISH + "\n\n\\setLTR " + HEBREW)
        self.assertEqual(re.findall(r'<p( dir="rtl")?>', html(source)), ["", ' dir="rtl"', ' dir="rtl"', "", ' dir="rtl"',
                                                                         ' dir="rtl"', ""])
        self.assertIn("הוכחה", html(ENGLISH + "\n\n\\sethebrew\\begin{proof}x\\end{proof}"))
        self.assertIn("Proof", html(HEBREW + "\n\n\\unsethebrew\\begin{proof}x\\end{proof}"))

    def test_words_written_the_other_way_inside_a_sentence(self):
        self.assertEqual(html("שלום \\L{abc def} \\R{עולם} \\LR{a}\\RL{b}\\LRE{c}\\RLE{d}"),
                         '<p>שלום <span dir="ltr">abc def</span> <span dir="rtl">עולם</span> <span dir="ltr">a</span>'
                         '<span dir="rtl">b</span><span dir="ltr">c</span><span dir="rtl">d</span></p>')
        self.assertEqual(html("a \\texthebrew{שלום} \\foreignlanguage{hebrew}{עולם} \\foreignlanguage{french}{mot}"),
                         '<p>a <span dir="rtl" lang="he">שלום</span> <span dir="rtl" lang="he">עולם</span> '
                         '<span dir="ltr" lang="fr">mot</span></p>')
        self.assertEqual(html("שלום \\textenglish{word} \\textarabic{مرحبا}"),
                         '<p>שלום <span dir="ltr" lang="en">word</span> <span dir="rtl" lang="ar">مرحبا</span></p>')
        # Words are said to be in the language they are in, not in the one whose names the engine falls back on.
        self.assertEqual(html("\\foreignlanguage{polish}{s\\l owo} \\foreignlanguage{British}{colour}"),
                         '<p><span dir="ltr" lang="pl">słowo</span> <span dir="ltr" lang="en-GB">colour</span></p>')
        self.assertEqual(html("\\foreignlanguage{klingon}{words} here"), "<p>words here</p>")
        self.assertIn("הוכחה", html(ENGLISH + "\\foreignlanguage{hebrew}{\\proofname}"))

    def test_L_is_a_letter_where_no_direction_is_spoken_of(self):
        self.assertEqual(html("\\L{}\u00f3d\u017a and \\L\u00f3d\u017a and \\l"), "<p>Ł\u00f3d\u017a and Ł\u00f3d\u017a and ł</p>")
        self.assertEqual(html("\\L{abc}"), "<p>Łabc</p>")
        self.assertEqual(html("שלום \\L{}"), "<p>שלום Ł</p>")
        self.assertEqual(html("שלום \\L{abc}"), '<p>שלום <span dir="ltr">abc</span></p>')
        self.assertEqual(codes("\\R is not defined"), ["unknown-command"])
        # Words of a language written from the left do not make a note one that speaks of directions.
        self.assertEqual(html("\\foreignlanguage{polish}{x} and \\L{o}d\u017a"),
                         '<p><span dir="ltr" lang="pl">x</span> and Łod\u017a</p>')
        self.assertEqual(html("\\begin{otherlanguage}{french}mot \\L{o}\\end{otherlanguage}"), "<p>mot Ło</p>")
        self.assertEqual(html("\\selectlanguage{german} \\L{o}"), "<p>Ło</p>")

    def test_the_commands_of_direction_are_commands_where_there_is_one(self):
        # A note in English that forgot to define \R is told so, as LaTeX would tell it.
        for name in ("R", "LR", "RL", "LRE", "RLE"):
            with self.subTest(command=name):
                found = compile_tex(f"The line \\{name}{{}} is closed.")["diagnostics"]
                self.assertEqual([(d["code"], d["message"]) for d in found], [("unknown-command", f"unknown command \\{name}")])
                self.assertIn("written from the right", found[0]["hint"])
                self.assertEqual("\\mathbb{R}" in found[0]["hint"], name == "R")
        hebrew = "שלום \\R{a}\\LR{b}\\RL{c}\\LRE{d}\\RLE{e}"
        self.assertEqual(codes(hebrew), [])
        # ... and so does a note that loads the package they come from, names a language that
        # is written from the right (its own or another it uses), or is set to one in the settings.
        for source, options in (
                ("\\usepackage{bidi} a \\RL{b}", {}), ("\\RequirePackage{bidi} a \\RL{b}", {}),
                ("\\usepackage{amsmath, bidi} a \\RL{b}", {}),
                ("\\usepackage[hebrew]{babel} a \\R{b}", {}), ("\\usepackage[hebrew,english]{babel} a \\R{b}", {}),
                ("\\usepackage[main=english,hebrew]{babel} a \\R{b}", {}),
                ("\\setmainlanguage{english}\\setotherlanguage{hebrew} a \\RL{b}", {}),
                ("\\babelprovide[import,main]{hebrew} a \\RL{b}", {}),
                ("\\selectlanguage{arabic} a \\R{b}", {}), ("\\begin{RTL}a \\LR{b}\\end{RTL}", {}),
                ("a \\foreignlanguage{hebrew}{x} \\LR{b}", {}), ("\\texthebrew{x} \\RL{b}", {}),
                ("a \\R{b}", {"language": "he"}), ("a \\R{b}", {"direction": "rtl"}),
                ("a \\R{b}", {"preamble": "\\usepackage[hebrew]{babel}"}),
                ("a \\R{b}", {"preamble": "\\usepackage[hebrew,english]{babel}"})):
            with self.subTest(source=source, options=options):
                self.assertEqual(codes(source, **options), [])
                self.assertRegex(html(source, **options), r'<span dir="(ltr|rtl)">b</span>')
        # Where in the note that is said makes no difference: it may be further down.
        for later in ("\\begin{RTL}x\\end{RTL}", "\\setRTL x", "\\begin{hebrew}x\\end{hebrew}", "\\selectlanguage{hebrew} x"):
            with self.subTest(later=later):
                source = "a \\RL{b}\n\n" + later
                self.assertEqual(codes(source), [])
                self.assertIn('<span dir="rtl">b</span>', html(source))
        # A word that merely looks like one of those names says nothing: \arabic writes a number.
        for source in ("\\newcounter{c}\\arabic{c} a \\R{b}", "The Hebrew and the Arabic scripts, \\R{b}",
                       "a \\R{b} \\textbf{RTL} \\label{hebrew} [arabic] {bidi}", "\\begin{theorem}[hebrew] a \\R{b}\\end{theorem}"):
            with self.subTest(source=source):
                self.assertIn(("unknown-command", "unknown command \\R"),
                              [(d["code"], d["message"]) for d in compile_tex(source)["diagnostics"]])
        # A note that defines \\R for itself (the real numbers, usually) keeps its own.
        self.assertEqual(html("\\newcommand{\\R}{real} שלום \\R{} line"), "<p>שלום real line</p>")

    def test_a_name_that_is_provided_is_the_notes_where_the_command_is_not_there(self):
        # \providecommand defines what is not there yet. In a note without a direction \R is not there...
        source = "\\providecommand{\\R}{\\ensuremath{\\mathbb{R}}}\nThe line \\R{} is closed, and $\\R^2$."
        result = compile_tex(source)
        self.assertEqual(result["diagnostics"], [])
        self.assertIn("\\def\\R{", result["mathDefs"])
        self.assertEqual(compile_tex("a", preamble=source)["diagnostics"], [])
        for name in ("LR", "RL", "LRE", "RLE"):
            with self.subTest(command=name):
                result = compile_tex(f"\\providecommand{{\\{name}}}[1]{{(#1)}} $\\{name}{{x}}$ and \\{name}{{text}}")
                self.assertEqual(result["diagnostics"], [])
                self.assertIn(f"\\def\\{name}#1{{(#1)}}", result["mathDefs"])
                self.assertIn("and (text)", result["blocks"][0]["html"])
        # ... and in one that has, babel was there first: the command stays what it is.
        self.assertEqual(html("\\providecommand{\\R}{real} שלום \\R{a}"), '<p>שלום <span dir="rtl">a</span></p>')
        self.assertEqual(html("\\providecommand{\\R}{real} a \\R{b}\n\n\\begin{RTL}x\\end{RTL}")[:35], '<p>a <span dir="rtl">b</span></p><p')
        # \L is a letter of LaTeX itself, wherever: it is never the note's to provide.
        self.assertEqual(html("\\providecommand{\\L}{own} a \\L{} b"), "<p>a Ł b</p>")

    def test_the_options_can_say_the_direction_of_every_block(self):
        source = HEBREW + "\n\n" + ENGLISH + "\n\n\\begin{itemize}\\item " + ENGLISH + "\\end{itemize}"
        self.assertNotIn("dir=", html(source, direction="rtl"))
        self.assertNotIn("dir=", html(source, direction="ltr"))
        self.assertNotIn("dir=", html(ENGLISH, direction="rtl"))
        # ... except where the note itself says otherwise.
        self.assertEqual(blocks(ENGLISH + "\n\n\\begin{LTR}" + ENGLISH + "\\end{LTR}", direction="rtl"),
                         [f"<p>{ENGLISH}</p>", f'<p dir="ltr">{ENGLISH}</p>'])
        # A name written the other way still says so.
        self.assertIn('<span class="proof-head" dir="ltr">Proof.</span>',
                      html("\\begin{proof}x\\end{proof}", direction="rtl"))

    def test_a_name_in_hebrew_is_kept_in_one_piece_in_a_note_with_no_hebrew_letter(self):
        # The settings say Hebrew and "everything from the left", and the note itself is in English:
        # "משפט 1." would be read as "1 משפט." were it not told which way it is written.
        markup = html("\\begin{theorem}x\\end{theorem}\\begin{proof}y\\end{proof}", language="he", direction="ltr")
        self.assertIn('<span class="thm-head" dir="rtl"><span class="thm-name">משפט 1</span>.</span>', markup)
        self.assertIn('<span class="proof-head" dir="rtl">הוכחה.</span>', markup)
        self.assertNotIn("dir=", html("\\begin{theorem}$x$\\end{theorem}", language="he"))

    def test_the_first_paragraph_after_a_heading_is_not_indented_in_a_part_of_its_own_language_either(self):
        plain = blocks("\\section{A}\nFirst.\n\nSecond.")[1:]
        self.assertEqual(plain, ['<p class="noindent">First.</p>', "<p>Second.</p>"])
        for part in ("english", "hebrew", "otherlanguage}{french", "LTR"):
            with self.subTest(part=part):
                end = part.split("}")[0]
                found = blocks(f"\\section{{A}}\n\\begin{{{part}}}\nFirst.\n\nSecond.\n\\end{{{end}}}")[1:]
                self.assertEqual([block.replace(' dir="rtl"', "") for block in found], plain)
        self.assertEqual(blocks("Before.\n\n\\begin{english}\nFirst.\n\\end{english}"), ["<p>Before.</p>", "<p>First.</p>"])

    def test_a_sentence_goes_on_after_its_formula_in_a_part_of_its_own_language_too(self):
        plain = blocks("Text\n\\[x\\]\ncontinues here.")[2]
        self.assertEqual(plain, '<p class="cont">continues here.</p>')
        for part in ("english", "otherlanguage}{french", "LTR"):
            with self.subTest(part=part):
                end = part.split("}")[0]
                self.assertEqual(blocks(f"Text\n\\[x\\]\n\\begin{{{part}}}continues here.\\end{{{end}}}")[2], plain)
        # A blank line before it, and it is a paragraph of its own.
        self.assertEqual(blocks("Text\n\\[x\\]\n\n\\begin{english}A new one.\\end{english}")[2], "<p>A new one.</p>")

    def test_a_note_set_to_hebrew_in_the_options_still_reads_each_block(self):
        self.assertEqual(blocks(ENGLISH + "\n\n$x$", language="he"), [f'<p dir="ltr">{ENGLISH}</p>',
                                                                      '<p><span class="tex" data-o="0">x</span></p>'])

    def test_nothing_of_the_note_reaches_an_attribute(self):
        for source in ('\\foreignlanguage{"><script>alert(1)</script>}{x}', '\\selectlanguage{" onload="x}',
                       '\\begin{otherlanguage}{"><img src=x>}y\\end{otherlanguage}', '\\usepackage["><b>]{babel}',
                       '\\setmainlanguage{rtl" onclick="x}'):
            with self.subTest(source=source):
                markup = html(source + " שלום")
                self.assertNotIn("<script", markup)
                self.assertNotIn("<img", markup)
                self.assertNotIn("onload", markup)
                self.assertNotIn("onclick", markup)
                self.only_what_the_engine_writes(markup)
        self.assertEqual(set(re.findall(r' dir="([^"]*)"', html(HEBREW + "\n\n" + ENGLISH + "\\R{x}\\L{y}"))), {"ltr", "rtl"})

    def only_what_the_engine_writes(self, markup):
        """Every tag is one the engine writes, and every ``dir`` and ``lang`` is one it chose."""
        tags = re.findall(r"<[^<>]*>", markup)  # text has no < and no >: whatever stands between them is a tag
        self.assertLessEqual({re.match(r"</?([\w-]*)", tag).group(1) for tag in tags},
                             {"p", "span", "div", "h1", "h2", "h3", "header", "section", "ol", "ul", "li", "a", "nav",
                              "figure", "figcaption"})
        inside = " ".join(tags)
        self.assertLessEqual(set(re.findall(r'\sdir="([^"]*)"', inside)), {"ltr", "rtl"})
        self.assertLessEqual(set(re.findall(r'\slang="([^"]*)"', inside)), set(LANGUAGE_TAGS.values()))
        self.assertNotRegex(inside, r"\son\w+\s*=")
        self.assertEqual(markup.count("<"), len(tags))
        self.assertEqual(markup.count(">"), len(tags))

    def test_a_name_the_note_gives_a_thing_is_text_and_nothing_else(self):
        # \renewcommand{\proofname}{...} is the one place where words of the note become a name the engine writes.
        for name in ('<img src=x onerror=alert(1)>', '"><script>alert(1)</script>', "x' onmouseover='alert(1)",
                     "</span></div><iframe>", '" dir="x" lang="y'):
            for command, body in (("proofname", "\\begin{proof}x\\end{proof}"), ("contentsname", "\\tableofcontents"),
                                  ("abstractname", "\\begin{abstract}x\\end{abstract}"),
                                  ("refname", "\\begin{thebibliography}{9}\\bibitem{a} b\\end{thebibliography}"),
                                  ("figurename", "\\begin{figure}\\caption{c}\\end{figure}")):
                with self.subTest(name=name, command=command):
                    markup = html(f"\\renewcommand{{\\{command}}}{{{name}}} שלום {body}")
                    self.only_what_the_engine_writes(markup)
                    self.assertNotIn("<img", markup)
                    self.assertNotIn("<script", markup)
                    self.assertNotIn("<iframe", markup)
                    self.assertIn(name.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;"), markup)


if __name__ == "__main__":
    unittest.main()
