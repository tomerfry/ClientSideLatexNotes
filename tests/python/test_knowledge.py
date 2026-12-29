"""What the completion engine knows: the tables must be sound, and true of the compiler."""

import json
import re
import unittest

from _engine import compile_tex

from texnotes import api
from texnotes.knowledge import (
    ANY, ARGUMENTS, COMMANDS, ENVIRONMENTS, LABEL_PREFIXES, MATH, MATH_DISPLAYS, MATH_INNER, TEXT, VALUES,
    knowledge, signature_preview, signature_snippet,
)
from texnotes.lexer import VERBATIM_ENVS
from texnotes.parser import MATH_ENVS

FIELD = re.compile(r"\$\{(\d+)(?::([^{}]*))?\}")
MODES = {MATH, TEXT, ANY}


def filled(template: str, blank: str = "x") -> str:
    """A template as the text it inserts when every field is left as it is."""
    return FIELD.sub(lambda match: match.group(2) or blank, template)


def balanced(text: str) -> bool:
    depth = 0
    escaped = False
    for ch in text:
        if escaped:
            escaped = False
        elif ch == "\\":
            escaped = True
        elif ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
            if depth < 0:
                return False
    return depth == 0


class TablesTest(unittest.TestCase):
    def test_the_answer_is_plain_data_in_five_parts(self):
        data = json.loads(api.knowledge())
        self.assertEqual(sorted(data), ["arguments", "commands", "environments", "known", "values"])
        self.assertGreater(len(data["commands"]), 600)
        self.assertGreater(len(data["environments"]), 60)
        self.assertIs(api.knowledge(), api.knowledge())        # built once

    def test_every_command_says_what_it_is(self):
        for entry in COMMANDS:
            with self.subTest(command=entry.name):
                item = entry.item()
                self.assertEqual(item["label"], "\\" + entry.name)
                # A name, a single character (\,) or a pair that is typed as one: \left( ... \right)
                self.assertRegex(entry.name, r"^(?:[a-zA-Z@]+\*?|[^a-zA-Z\s]|left\S+)$")
                self.assertIn(entry.mode, MODES)
                self.assertTrue(0 <= entry.rank <= 9)
                self.assertTrue(entry.kind)
                self.assertGreaterEqual(len(entry.doc), 3)
                self.assertFalse(entry.doc.endswith("."), "a description ends without a full stop: one is added")
                self.assertFalse(entry.doc[0].islower(), entry.doc)

    def test_a_command_is_listed_once_per_way_of_writing_it(self):
        seen = set()
        for entry in COMMANDS:
            key = (entry.name, entry.mode, entry.snippet)
            self.assertNotIn(key, seen)
            seen.add(key)

    def test_templates_are_well_formed(self):
        templates = [(entry.name, entry.snippet) for entry in COMMANDS if entry.snippet]
        templates += [(env.name, env.args + "\n" + env.body) for env in ENVIRONMENTS]
        templates += [(item["label"], item["snippet"]) for items in VALUES.values() for item in items if "snippet" in item]
        for name, template in templates:
            with self.subTest(template=name):
                numbers = [int(number) for number, _ in FIELD.findall(template)]
                self.assertEqual(sorted(set(numbers)), list(range(1, len(set(numbers)) + 1)), "fields count from 1")
                self.assertEqual(numbers, sorted(numbers), "fields come in the order they are filled in")
                self.assertTrue(balanced(filled(template)), template)
                self.assertNotIn("${0", template)

    def test_a_command_template_starts_with_the_command(self):
        for entry in COMMANDS:
            if entry.snippet:
                self.assertTrue(entry.snippet.startswith("\\" + entry.name), entry.snippet)

    def test_signatures_become_templates_and_samples(self):
        self.assertEqual(signature_snippet("frac", "{num}{den}"), "\\frac{${1:num}}{${2:den}}")
        self.assertEqual(signature_snippet("sqrt", "[n]{x}"), "\\sqrt[${1:n}]{${2:x}}")
        self.assertEqual(signature_snippet("hat", "{}"), "\\hat{${1}}")
        self.assertEqual(signature_preview("frac", "{num}{den}"), "\\frac{a}{b}")
        self.assertEqual(signature_preview("sqrt", "[n]{x}"), "\\sqrt[a]{b}")

    def test_only_math_has_previews_and_only_text_symbols_have_glyphs(self):
        for entry in COMMANDS:
            if entry.glyph:
                self.assertEqual((entry.mode, entry.kind), (TEXT, "symbol"), entry.name)
            if entry.preview:
                self.assertNotEqual(entry.mode, TEXT, entry.name)
                self.assertTrue(balanced(entry.preview), entry.preview)

    def test_every_environment_says_what_it_is(self):
        names = [env.name for env in ENVIRONMENTS]
        self.assertEqual(len(names), len(set(names)))
        for env in ENVIRONMENTS:
            with self.subTest(environment=env.name):
                self.assertIn(env.mode, (MATH, TEXT))
                self.assertGreater(len(env.doc), 3)
                self.assertFalse(env.doc.endswith("."))
                self.assertIn("${", env.body, "the body has a place for the cursor")
                if env.name in VERBATIM_ENVS:
                    self.assertFalse(env.body.startswith("\t"), "verbatim text is not indented")

    def test_the_math_environments_are_the_compilers(self):
        self.assertEqual({name.rstrip("*") for name in MATH_DISPLAYS}, set(MATH_ENVS))
        self.assertFalse(MATH_DISPLAYS & MATH_INNER)

    def test_values_and_the_arguments_that_take_them(self):
        special = {"environment", "end", "ref", "cite"}
        for (command, index), kind in ARGUMENTS.items():
            self.assertIn(kind, special | set(VALUES), command)
            self.assertGreaterEqual(index, -1)
        for name, items in VALUES.items():
            labels = [item["label"] for item in items]
            self.assertTrue(labels, name)
            self.assertEqual(len(labels), len(set(labels)), name)
            for item in items:
                self.assertTrue(0 <= item["rank"] <= 9)
        for item in VALUES["color"]:
            self.assertRegex(item["color"], r"^#[0-9a-f]{6}$")
        self.assertTrue(set(LABEL_PREFIXES.values()) - {"ch:"} <= {item["label"] for item in VALUES["label"]})

    def test_arguments_are_given_per_command(self):
        arguments = knowledge()["arguments"]
        self.assertEqual(arguments["begin"], [0])
        self.assertEqual(arguments["includegraphics"], [-1])
        self.assertEqual(arguments["fcolorbox"], [0, 1])
        self.assertEqual(sum(len(indexes) for indexes in arguments.values()), len(ARGUMENTS))


class TrueOfTheCompilerTest(unittest.TestCase):
    """The editor must not suggest what the preview cannot show."""

    def unknown(self, source: str) -> list[str]:
        return [d["message"] for d in compile_tex(source)["diagnostics"] if d["code"] in ("unknown-command", "unknown-env")]

    def test_what_the_compiler_knows_without_it_being_offered(self):
        known = knowledge()["known"]
        offered = {entry.name for entry in COMMANDS}
        self.assertEqual(known, sorted(known))
        self.assertGreater(len(known), 100)
        self.assertEqual(offered & set(known), set())
        for name in ("indent", "vfill", "let", "raggedright", "DeclarePairedDelimiter"):
            self.assertIn(name, known)
        self.assertNotIn("noindent", known)                 # that one is suggested
        self.assertTrue(all(name.isalpha() for name in known))
        for name in known:                                   # and every one of them is a command to the compiler
            with self.subTest(command=name):
                codes = [d["code"] for d in compile_tex(f"words \\{name}")["diagnostics"]]
                self.assertNotIn("unknown-command", codes)

    def test_the_compiler_knows_every_text_command(self):
        for entry in COMMANDS:
            if entry.mode == MATH or entry.kind == "environment":
                continue
            sample = "words " + (filled(entry.snippet) if entry.snippet else "\\" + entry.name) + " words\n"
            if entry.kind == "table":        # the rules and cells of a table mean something only inside one
                sample = "\\begin{tabular}{ll}\n" + sample + "\\end{tabular}\n"
            if entry.kind == "language":     # \R{...} is a command where something is written from the right
                sample = "שלום " + sample
            with self.subTest(command=entry.name):
                self.assertEqual(self.unknown(sample), [])

    def test_the_compiler_knows_every_text_environment(self):
        for env in ENVIRONMENTS:
            if env.mode != TEXT:
                continue
            sample = f"\\begin{{{env.name}}}{filled(env.args)}\n{filled(env.body)}\n\\end{{{env.name}}}\n"
            with self.subTest(environment=env.name):
                self.assertEqual(self.unknown(sample), [])

    def test_text_symbols_print_the_glyph_they_show(self):
        for entry in COMMANDS:
            if entry.glyph:
                with self.subTest(command=entry.name):
                    html = compile_tex("a\\" + entry.name + "{}b")["blocks"][0]["html"]
                    self.assertIn(entry.glyph, html.replace("&amp;", "&").replace("&lt;", "<").replace("&gt;", ">"))

    def test_named_colours_are_colours_to_the_compiler(self):
        for item in VALUES["color"]:
            with self.subTest(colour=item["label"]):
                codes = [d["code"] for d in compile_tex(f"\\textcolor{{{item['label']}}}{{x}}")["diagnostics"]]
                self.assertNotIn("unknown-color", codes)


if __name__ == "__main__":
    unittest.main()
