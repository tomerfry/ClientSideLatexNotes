"""The JSON boundary the browser talks to."""

import json
import time
import unittest
from unittest import mock

from _engine import ROOT, compile_tex

from texnotes import api

SAMPLE = (ROOT / "tests" / "fixtures" / "sample.tex").read_text(encoding="utf-8")


class ApiTest(unittest.TestCase):
    def test_version(self):
        self.assertRegex(api.version(), r"^\d+\.\d+\.\d+$")

    def test_result_shape(self):
        result = compile_tex(SAMPLE)
        self.assertEqual(sorted(result), ["bib", "blocks", "diagnostics", "dir", "environments", "labels",
                                          "language", "macros", "mathDefs", "outline", "stats", "title"])
        self.assertEqual((result["language"], result["dir"]), ("en", "ltr"))
        self.assertEqual(sorted(result["blocks"][0]), ["from", "html", "kind", "line", "to"])
        self.assertEqual(sorted(result["stats"]), ["blocks", "chars", "formulas", "lines", "ms", "words"])
        self.assertEqual(result["stats"]["lines"], SAMPLE.count("\n") + 1)
        self.assertEqual(result["stats"]["blocks"], len(result["blocks"]))

    def test_the_result_is_compact_utf8_json(self):
        text = api.compile_note("caf\\'e \u2200 $x$")
        self.assertIn("caf\u00e9 \u2200", text)
        self.assertNotIn('": ', text)

    def test_options_are_optional_and_bad_options_are_ignored(self):
        for options in (None, "", "{}", "not json", "[1, 2]", '"text"', "null"):
            with self.subTest(options=options):
                result = json.loads(api.compile_note("plain", options))
                self.assertEqual(result["blocks"][0]["html"], "<p>plain</p>")

    def test_unknown_options_are_ignored(self):
        self.assertEqual(compile_tex("x", somethingNew=True, secNumDepth=2)["blocks"][0]["html"], "<p>x</p>")

    def test_blocks_are_stable_under_edits_elsewhere(self):
        before = compile_tex("first paragraph\n\nsecond with $math$ and \\foo")["blocks"][1]
        after = compile_tex("first paragraph, now longer\n\nsecond with $math$ and \\foo")["blocks"][1]
        self.assertEqual(before["html"], after["html"])  # so the preview keeps its DOM
        self.assertNotEqual(before["from"], after["from"])

    def test_positions_are_editor_offsets(self):
        # "😀" is one character for Python and two UTF-16 units for the editor.
        source = "\U0001f600 $x$ \\foo\n\n\U0001d53d second $y$"
        result = compile_tex(source)
        first, second = result["blocks"]
        self.assertEqual((first["from"], first["to"]), (0, 11))
        self.assertIn('data-o="3"', first["html"])
        self.assertEqual(second["from"], 13)
        self.assertIn('data-o="10"', second["html"])
        diagnostic = result["diagnostics"][0]
        self.assertEqual((diagnostic["from"], diagnostic["to"], diagnostic["line"], diagnostic["col"]), (7, 11, 1, 8))

    def test_label_and_outline_positions_are_editor_offsets(self):
        result = compile_tex("\U0001f600\n\\section{S}\\label{s}")
        self.assertEqual(result["outline"][0]["pos"], 3)
        self.assertEqual(result["labels"]["s"]["pos"], 14)

    def test_an_engine_failure_is_reported_not_raised(self):
        with mock.patch.object(api, "compile_source", side_effect=RuntimeError("boom")):
            result = json.loads(api.compile_note("some\ntext"))
        self.assertTrue(result["crashed"])
        self.assertEqual(result["blocks"], [])
        self.assertEqual(result["diagnostics"][0]["code"], "engine-error")
        self.assertIn("boom", result["diagnostics"][0]["message"])
        self.assertIn("RuntimeError", result["trace"])
        self.assertEqual(result["stats"]["lines"], 2)

    def test_recursion_errors_are_contained_too(self):
        with mock.patch.object(api, "compile_source", side_effect=RecursionError("deep")):
            self.assertTrue(json.loads(api.compile_note("x"))["crashed"])


class PerformanceTest(unittest.TestCase):
    def test_a_long_note_compiles_quickly(self):
        # About 6000 lines. Natively this takes some tens of milliseconds; the
        # bound is loose because CI machines are slow and the browser is slower,
        # but it does catch anything quadratic.
        body = SAMPLE[SAMPLE.index("\\maketitle"):SAMPLE.index("\\begin{thebibliography}")]
        body = body.replace("\\label{", "\\label{r@@:")
        source = "".join(body.replace("@@", str(n)) for n in range(60))
        best = float("inf")
        for _ in range(3):
            started = time.perf_counter()
            result = api.compile_note(source)
            best = min(best, time.perf_counter() - started)
        self.assertNotIn('"crashed"', result)
        self.assertGreater(source.count("\n"), 5000)
        self.assertLess(best, 2.0)


if __name__ == "__main__":
    unittest.main()
