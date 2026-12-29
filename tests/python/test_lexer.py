import unittest

from _paths import ENGINE  # noqa: F401  (puts the engine on sys.path)

from texnotes import lexer
from texnotes.lexer import LineIndex, tokenize


def kinds(source):
    return [lexer.KIND_NAMES[token[0]] for token in tokenize(source)]


def texts(source):
    return [token[1] for token in tokenize(source)[:-1]]


class TokenizeTest(unittest.TestCase):
    def test_commands_and_text(self):
        self.assertEqual(texts(r"\alpha beta\,"), ["\\alpha", " ", "beta", "\\,"])
        self.assertEqual(kinds(r"\alpha beta\,"), ["cmd", "ws", "text", "csym", "eof"])

    def test_positions_are_source_offsets(self):
        self.assertEqual([token[2] for token in tokenize("ab $x$")], [0, 2, 3, 4, 5, 6])

    def test_blank_line_is_a_paragraph_break(self):
        self.assertEqual(kinds("a\n\nb"), ["text", "par", "text", "eof"])
        self.assertEqual(kinds("a\nb"), ["text", "ws", "text", "eof"])
        self.assertEqual(kinds("a\n  \n\t\nb"), ["text", "par", "text", "eof"])

    def test_windows_line_endings(self):
        self.assertEqual(kinds("a\r\n\r\nb"), ["text", "par", "text", "eof"])

    def test_comment_swallows_its_line_break(self):
        self.assertEqual(texts("foo% note\nbar"), ["foo", "bar"])

    def test_comment_keeps_a_following_blank_line(self):
        self.assertEqual(kinds("foo% note\n\nbar"), ["text", "par", "text", "eof"])

    def test_escaped_percent_is_not_a_comment(self):
        self.assertEqual(texts(r"50\% off"), ["50", "\\%", " ", "off"])

    def test_dollar_tokens(self):
        self.assertEqual(kinds("$a$ $$b$$"), ["math", "text", "math", "ws", "dmath", "text", "dmath", "eof"])

    def test_verb_is_one_token(self):
        self.assertEqual(texts(r"\verb|$x_1$ %| ok"), ["\\verb|$x_1$ %|", " ", "ok"])
        self.assertEqual(lexer.split_verb(r"\verb|a b|"), "a b")
        self.assertEqual(lexer.split_verb(r"\verb*+a b+"), "a b")

    def test_verbatim_environment_is_one_token(self):
        tokens = tokenize("\\begin{verbatim}\n$x$ % \\foo\n\\end{verbatim} after")
        self.assertEqual(lexer.KIND_NAMES[tokens[0][0]], "verbenv")
        self.assertEqual(lexer.split_verbatim_env(tokens[0][1]), ("verbatim", "$x$ % \\foo"))
        self.assertEqual(tokens[-2][1], "after")

    def test_url_argument_is_literal(self):
        self.assertEqual(texts(r"\url{http://a.b/%7E_x#y&z}"), ["\\url", "{", "http://a.b/%7E_x#y&z", "}"])
        self.assertEqual(texts(r"\href{a%b}{c%d")[:4], ["\\href", "{", "a%b", "}"])

    def test_base_position_overrides_offsets(self):
        self.assertEqual({token[2] for token in tokenize(r"a \b{c} \url{d}", 42)}, {42})

    def test_lone_backslash_at_the_end(self):
        self.assertEqual(kinds("a\\"), ["text", "csym", "eof"])

    def test_every_character_is_accounted_for(self):
        source = "Mixed: \\cmd{arg}[opt] $x_1^2$ & ~ # * \u00e9\u4e2d\U0001d53d \\\\ \n\n end"
        self.assertEqual("".join(texts(source)), source)


class LineIndexTest(unittest.TestCase):
    def test_locate(self):
        index = LineIndex("ab\ncd\n")
        self.assertEqual(index.locate(0), (1, 1))
        self.assertEqual(index.locate(3), (2, 1))
        self.assertEqual(index.locate(4), (2, 2))
        self.assertEqual(index.locate(6), (3, 1))
        self.assertEqual(index.locate(99), (3, 1))
        self.assertEqual(index.locate(-5), (1, 1))

    def test_editor_offsets_are_the_identity_without_astral_characters(self):
        index = LineIndex("h\u00e9llo \u2200x")
        self.assertIsNone(index.astral)
        self.assertEqual(index.to_editor(5), 5)
        self.assertEqual(index.from_editor(5), 5)

    def test_editor_offsets_count_utf16_units(self):
        source = "a\U0001d53db\U0001f600c"
        index = LineIndex(source)
        for offset in range(len(source) + 1):
            units = len(source[:offset].encode("utf-16-le")) // 2
            self.assertEqual(index.to_editor(offset), units)
            self.assertEqual(index.from_editor(units), offset)

    def test_from_editor_inside_a_surrogate_pair(self):
        index = LineIndex("\U0001f600x")
        self.assertEqual(index.from_editor(1), 0)
        self.assertEqual(index.from_editor(2), 1)


if __name__ == "__main__":
    unittest.main()
