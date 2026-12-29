"""Notes as a zip archive, and back."""

import io
import json
import struct
import unittest
import zipfile

from _engine import ROOT

from texnotes import api, archive
from texnotes.archive import MANIFEST, decode, file_stem, pack, unpack

NAMES = json.loads((ROOT / "tests" / "fixtures" / "filenames.json").read_text(encoding="utf-8"))

NOTES = [
    {"id": "n1", "title": "Basel problem", "text": "\\section{Basel}\n$\\sum 1/n^2$\n",
     "created": 1_700_000_000_000, "updated": 1_766_000_000_000, "pinned": True, "trashed": None},
    {"id": "n2", "title": "basel problem", "text": "the same name in another case",
     "created": 1_700_000_000_001, "updated": 1_700_000_000_002, "pinned": False, "trashed": None},
    {"id": "n3", "title": "Thrown away", "text": "", "created": 5, "updated": 6, "pinned": False,
     "trashed": 1_766_000_000_500},
    {"id": "n4", "title": "\u00dcber die Zahl \u03c0", "text": "\u03c0 \u2248 3.14159 \U0001f600\n",
     "created": 7, "updated": 8, "pinned": False, "trashed": None},
]


def zipped(files: dict, **options) -> bytes:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED, **options) as out:
        for name, content in files.items():
            out.writestr(name, content)
    return buffer.getvalue()


def names(data: bytes) -> list:
    with zipfile.ZipFile(io.BytesIO(data)) as packed:
        return packed.namelist()


class FileNameTest(unittest.TestCase):
    def test_the_names_the_editor_agrees_on(self):
        self.assertGreater(len(NAMES["cases"]), 15)
        for case in NAMES["cases"]:
            with self.subTest(title=case["title"]):
                self.assertEqual(file_stem(case["title"]), case["stem"])

    def test_a_name_is_valid_everywhere(self):
        for title in ["a/b\\c", 'he said "x" <y> | z?*', "tab\there", "line\nbreak", "  .hidden.  ", "x" * 500, "\x00\x1f"]:
            with self.subTest(title=title):
                stem = file_stem(title)
                self.assertRegex(stem, r'^[^<>:"/\\|?*\x00-\x1f]+$')
                self.assertFalse(stem.startswith((" ", ".")) or stem.endswith((" ", ".")), stem)
                self.assertLessEqual(len(stem), 80)


class PackTest(unittest.TestCase):
    def test_every_note_is_a_tex_file_anyone_can_open(self):
        data = pack(NOTES, exported=1_766_000_001_000)
        with zipfile.ZipFile(io.BytesIO(data)) as packed:
            self.assertIsNone(packed.testzip())
            self.assertEqual(packed.namelist(), [
                "notes/Basel problem.tex", "notes/basel problem (2).tex", "trash/Thrown away.tex",
                "notes/\u00dcber die Zahl \u03c0.tex", MANIFEST,
            ])
            self.assertEqual(packed.read("notes/Basel problem.tex").decode("utf-8"), NOTES[0]["text"])
            self.assertEqual(packed.read("notes/\u00dcber die Zahl \u03c0.tex").decode("utf-8"), NOTES[3]["text"])
            self.assertEqual(packed.getinfo("notes/Basel problem.tex").date_time, (2025, 12, 17, 19, 33, 20))
            self.assertEqual(packed.getinfo("trash/Thrown away.tex").date_time, (1980, 1, 1, 0, 0, 0))

    def test_the_manifest_keeps_what_a_file_cannot(self):
        with zipfile.ZipFile(io.BytesIO(pack(NOTES, exported=1_766_000_001_000))) as packed:
            manifest = json.loads(packed.read(MANIFEST).decode("utf-8"))
        self.assertEqual((manifest["format"], manifest["version"], manifest["exported"]),
                         ("lemma-library", 1, 1_766_000_001_000))
        self.assertEqual(manifest["notes"][0], {
            "file": "notes/Basel problem.tex", "id": "n1", "title": "Basel problem",
            "created": 1_700_000_000_000, "updated": 1_766_000_000_000, "pinned": True, "trashed": None,
        })
        self.assertEqual(manifest["notes"][2]["trashed"], 1_766_000_000_500)

    def test_names_differ_even_where_case_does_not_count(self):
        many = [{"id": f"n{i}", "title": title, "text": ""} for i, title in enumerate(["A", "a", "A", "a (2)", ""])]
        listed = [name.lower() for name in names(pack(many))]
        self.assertEqual(len(set(listed)), len(listed))
        self.assertEqual(names(pack(many))[:5],
                         ["notes/A.tex", "notes/a (2).tex", "notes/A (3).tex", "notes/a (2) (2).tex", "notes/Untitled note.tex"])

    def test_notes_with_odd_fields_are_packed_all_the_same(self):
        odd = [{}, {"id": 7, "title": None, "text": None, "updated": "yesterday", "created": -5, "pinned": "yes"},
               {"title": "x", "text": "y", "updated": float("nan"), "trashed": True}]
        restored = unpack(pack(odd, exported="now"))
        self.assertEqual([note["text"] for note in restored["notes"]], ["", "", "y"])
        self.assertEqual(restored["notes"][1].get("pinned"), True)
        self.assertNotIn("updated", restored["notes"][1])
        self.assertNotIn("id", restored["notes"][0])

    def test_no_notes_is_an_archive_too(self):
        restored = unpack(pack([]))
        self.assertEqual((restored["notes"], restored["skipped"], restored["left"]), ([], [], 0))


class UnpackTest(unittest.TestCase):
    def test_a_library_comes_back_as_it_was(self):
        restored = unpack(pack(NOTES, exported=1))
        self.assertTrue(restored["manifest"])
        self.assertEqual(restored["left"], 0)
        self.assertEqual([note["id"] for note in restored["notes"]], ["n1", "n2", "n3", "n4"])
        for note, original in zip(restored["notes"], NOTES):
            self.assertEqual(note["text"], original["text"])
            self.assertEqual((note["created"], note["updated"]), (original["created"], original["updated"]))
        self.assertEqual([note.get("pinned", False) for note in restored["notes"]], [True, False, False, False])
        self.assertEqual([note.get("trashed") for note in restored["notes"]], [None, None, 1_766_000_000_500, None])

    def test_any_zip_of_latex_files_is_read(self):
        data = zipped({
            "main.tex": "\\documentclass{article}\r\n\\begin{document}\r\nHi\rthere\r\n\\end{document}",
            "chapters/One.TEX": "\\section{One}",
            "refs.bib": "@book{a}",
            "figures/plot.png": b"\x89PNG\r\n\x1a\n\x00\x00",
            "figures/": "",
            "notes.ltx": "\ufeffwith a byte order mark".encode("utf-8"),
        })
        restored = unpack(data)
        self.assertFalse(restored["manifest"])
        self.assertEqual([(note["file"], note["text"]) for note in restored["notes"]], [
            ("main.tex", "\\documentclass{article}\n\\begin{document}\nHi\nthere\n\\end{document}"),
            ("chapters/One.TEX", "\\section{One}"),
            ("notes.ltx", "with a byte order mark"),
        ])
        self.assertEqual(restored["skipped"], [{"file": "refs.bib", "reason": "not a LaTeX file"},
                                               {"file": "figures/plot.png", "reason": "not a LaTeX file"}])
        self.assertEqual(restored["left"], 2)
        self.assertEqual(sorted(restored["notes"][0]), ["file", "text"])

    def test_text_in_older_encodings_is_read(self):
        self.assertEqual(decode("caf\u00e9 \u2013 na\u00efve".encode("cp1252")), "caf\u00e9 \u2013 na\u00efve")
        self.assertEqual(decode("caf\u00e9".encode("utf-16")), "caf\u00e9")
        self.assertEqual(decode(b""), "")
        self.assertEqual(decode(b"\x81\x8d plain"), "\ufffd\ufffd plain")
        self.assertIsNone(decode(b"\x00\x01\x02binary"))
        self.assertIsNone(decode("nul \x00 inside".encode("utf-8")))
        self.assertIsNone(decode(b"\xff\xfe\x00"))

    def test_what_is_not_a_zip_is_refused_with_a_reason(self):
        for data in (b"", b"plain text", b"PK\x05\x06", b"PK\x03\x04" + b"\x00" * 100, pack(NOTES)[:-30]):
            with self.subTest(length=len(data)):
                answer = unpack(data)
                self.assertEqual(answer["error"], "not-zip")
                self.assertTrue(answer["message"])
                self.assertEqual(answer["notes"], [])

    def test_a_damaged_member_is_skipped_and_the_rest_is_read(self):
        data = bytearray(zipped({"a.tex": "first " * 200, "b.tex": "second"}))
        start = data.index(b"a.tex") + len("a.tex")
        data[start + 2:start + 6] = b"\xff\xff\xff\xff"        # break the packed text of a.tex
        restored = unpack(bytes(data))
        self.assertEqual([note["file"] for note in restored["notes"]], ["b.tex"])
        self.assertEqual(restored["skipped"], [{"file": "a.tex", "reason": "cannot be read"}])

    def test_an_archive_is_not_believed_about_its_size(self):
        with mock_limits(MAX_NOTE_BYTES=1000, MAX_TOTAL_BYTES=2500):
            data = zipped({"big.tex": "x" * 5000, "a.tex": "a" * 900, "b.tex": "b" * 900, "c.tex": "c" * 900, "d.tex": "d"})
            restored = unpack(data)
        self.assertEqual([note["file"] for note in restored["notes"]], ["a.tex", "b.tex"])
        self.assertEqual(restored["skipped"], [
            {"file": "big.tex", "reason": "too large"},
            {"file": "c.tex", "reason": "the archive is too large"},
            {"file": "d.tex", "reason": "the archive is too large"},
        ])

    def test_an_archive_that_lists_too_much_is_not_opened(self):
        with mock_limits(MAX_DIRECTORY_BYTES=300):
            answer = unpack(zipped({f"note-{index}.tex": "x" for index in range(40)}))
        self.assertEqual(answer["error"], "too-many")
        with mock_limits(MAX_ARCHIVE_BYTES=100):
            self.assertEqual(unpack(pack(NOTES))["error"], "too-large")

    def test_a_second_end_record_is_not_a_way_around_the_limit(self):
        # A ZIP64 archive gives the size of its list of contents twice. The first record
        # here says "nothing", the second tells the truth - and the second is the one read.
        data = zipped({f"note-{index}.tex": "x" for index in range(40)})
        end = data.rfind(b"PK\x05\x06")
        count, size, offset = struct.unpack_from("<HLL", data, end + 10)
        second = struct.pack("<4sQ2H2L4Q", b"PK\x06\x06", 44, 45, 45, 0, 0, count, count, size, offset)
        locator = struct.pack("<4sLQL", b"PK\x06\x07", 0, end, 1)
        first = bytearray(data[end:])
        struct.pack_into("<L", first, 12, 0)
        crafted = data[:end] + second + locator + bytes(first)
        self.assertEqual(archive._directory_size(crafted), size)
        with mock_limits(MAX_DIRECTORY_BYTES=300):
            self.assertEqual(unpack(crafted)["error"], "too-many")
        try:
            with zipfile.ZipFile(io.BytesIO(crafted)) as believed:
                listed = len(believed.namelist())
        except zipfile.BadZipFile:
            listed = None                # a reader that does not take the second record's word
        self.assertIn(listed, (40, None))
        if listed:
            self.assertEqual(len(unpack(crafted)["notes"]), 40)

        # The second record may also stand apart from its locator, where the locator points.
        apart = data[:end] + second + b"\x00" * 8 + locator + bytes(first)
        self.assertEqual(archive._directory_size(apart), size)
        # A locator that points nowhere, or at something else, adds nothing.
        nowhere = data[:end] + second + struct.pack("<4sLQL", b"PK\x06\x07", 0, 2**62, 1) + bytes(first)
        self.assertEqual(archive._directory_size(nowhere), size)
        self.assertEqual(archive._directory_size(data[:end] + b"\x00" * 56 + locator + bytes(first)), 0)

    def test_no_more_entries_than_the_list_could_hold_whatever_the_archive_says(self):
        # Every entry of the list begins with the same four bytes. An archive with more of
        # those than the limit allows is not opened, wherever they are and whatever it claims.
        buffer = io.BytesIO()
        with zipfile.ZipFile(buffer, "w", zipfile.ZIP_STORED) as out:
            out.writestr("a.tex", b"PK\x01\x02" * 100)
        data = buffer.getvalue()
        self.assertEqual(len(unpack(data)["notes"]), 1)
        with mock_limits(MAX_DIRECTORY_BYTES=46 * 50):
            self.assertLess(archive._directory_size(data), 46 * 50)
            self.assertEqual(unpack(data)["error"], "too-many")

    def test_a_member_that_fails_at_its_end_has_cost_what_it_unpacked(self):
        buffer = io.BytesIO()
        with zipfile.ZipFile(buffer, "w", zipfile.ZIP_STORED) as out:
            for name in ("a", "b", "c"):
                out.writestr(f"{name}.tex", name.upper() * 900)
            out.writestr("good.tex", "good")
        data = buffer.getvalue()
        for letter in (b"A", b"B", b"C"):                         # one byte of each is wrong: found out at its last byte
            data = data.replace(letter * 900, letter.lower() + letter * 899, 1)
        self.assertEqual([note["file"] for note in unpack(data)["notes"]], ["good.tex"])
        with mock_limits(MAX_NOTE_BYTES=1000, MAX_TOTAL_BYTES=2500):
            restored = unpack(data)
        self.assertEqual(restored["notes"], [])
        self.assertEqual(restored["skipped"], [
            {"file": "a.tex", "reason": "cannot be read"},
            {"file": "b.tex", "reason": "cannot be read"},
            {"file": "c.tex", "reason": "cannot be read"},
            {"file": "good.tex", "reason": "the archive is too large"},
        ])

    def test_more_notes_than_a_library_holds_are_left_out_and_counted(self):
        with mock_limits(MAX_NOTES=3, MAX_REPORTED=2):
            restored = unpack(zipped({f"note-{index}.tex": str(index) for index in range(8)}))
        self.assertEqual(len(restored["notes"]), 3)
        self.assertEqual(len(restored["skipped"]), 2)
        self.assertEqual(restored["left"], 5)

    def test_an_encrypted_member_is_named_not_read(self):
        data = bytearray(zipped({"secret.tex": "hidden", "open.tex": "shown"}))
        for signature, offset in ((b"PK\x03\x04", 6), (b"PK\x01\x02", 8)):      # the flags of the first member
            position = data.index(signature) + offset
            data[position] |= 0x1
        restored = unpack(bytes(data))
        self.assertEqual([note["file"] for note in restored["notes"]], ["open.tex"])
        self.assertEqual(restored["skipped"], [{"file": "secret.tex", "reason": "encrypted"}])

    def test_a_manifest_is_not_believed_either(self):
        manifest = {"format": "lemma-library", "version": 1, "notes": [
            {"file": "a.tex", "id": "../../etc/passwd", "created": "long ago", "updated": 10**20, "pinned": "yes",
             "trashed": -1},
            {"file": "missing.tex", "id": "gone"},
            {"file": 7}, "not an entry",
            {"file": "b.tex", "id": "kept-1", "created": 5, "updated": 6, "pinned": True, "trashed": 7},
            {"file": "b.tex", "id": "second-claim"},
        ]}
        restored = unpack(zipped({"a.tex": "A", "b.tex": "B", "c.tex": "C", MANIFEST: json.dumps(manifest)}))
        self.assertEqual(restored["notes"], [
            {"file": "a.tex", "text": "A"},
            {"file": "b.tex", "text": "B", "id": "kept-1", "created": 5, "updated": 6, "pinned": True, "trashed": 7},
            {"file": "c.tex", "text": "C"},
        ])

    def test_a_manifest_does_not_make_a_note_of_another_kind_of_file(self):
        manifest = {"format": "lemma-library", "version": 1, "notes": [
            {"file": "readme.md", "id": "one"}, {"file": "notes/a.tex", "id": "two"}, {"file": "b.TEX", "id": "three"},
        ]}
        restored = unpack(zipped({"readme.md": "# not a note", "notes/a.tex": "A", "b.TEX": "B", MANIFEST: json.dumps(manifest)}))
        self.assertEqual(restored["notes"], [
            {"file": "notes/a.tex", "text": "A", "id": "two"},
            {"file": "b.TEX", "text": "B", "id": "three"},
        ])
        self.assertEqual(restored["skipped"], [{"file": "readme.md", "reason": "not a LaTeX file"}])

    def test_a_manifest_of_something_else_is_ignored(self):
        for manifest in ("{", "[]", '{"format": "other", "notes": []}', '{"format": "lemma-library", "notes": 5}'):
            with self.subTest(manifest=manifest):
                restored = unpack(zipped({"a.tex": "A", MANIFEST: manifest}))
                self.assertFalse(restored["manifest"])
                self.assertEqual(restored["notes"], [{"file": "a.tex", "text": "A"}])
                self.assertEqual(restored["left"], 0)

    def test_two_members_of_one_name_give_one_note(self):
        buffer = io.BytesIO()
        with zipfile.ZipFile(buffer, "w") as out:
            out.writestr("a.tex", "first")
            with self.assertWarns(UserWarning):
                out.writestr("a.tex", "second")
        self.assertEqual(unpack(buffer.getvalue())["notes"], [{"file": "a.tex", "text": "first"}])

    def test_the_directory_size_is_read_from_the_end_of_the_archive(self):
        data = pack(NOTES)
        end = data.rfind(b"PK\x05\x06")
        size = struct.unpack_from("<L", data, end + 12)[0]
        self.assertEqual(archive._directory_size(data), size)
        self.assertEqual(archive._directory_size(data + b"\x00" * 10), size)       # a comment, or padding, after it
        self.assertIsNone(archive._directory_size(b"PK\x05\x06short"))


class ApiTest(unittest.TestCase):
    def test_notes_go_out_as_bytes_and_come_back_as_json(self):
        data = api.pack_notes(json.dumps(NOTES), 12345)
        self.assertIsInstance(data, bytes)
        restored = json.loads(api.unpack_notes(data))
        self.assertEqual([note["id"] for note in restored["notes"]], ["n1", "n2", "n3", "n4"])
        self.assertEqual(restored["notes"][3]["text"], NOTES[3]["text"])

    def test_bytes_from_javascript_are_read(self):
        class TypedArray:                       # what Pyodide hands over for a Uint8Array
            def __init__(self, data):
                self._data = data

            def to_bytes(self):
                return self._data

        data = api.pack_notes(json.dumps(NOTES[:1]))
        for given in (data, bytearray(data), memoryview(data), TypedArray(data)):
            with self.subTest(type=type(given).__name__):
                self.assertEqual(json.loads(api.unpack_notes(given))["notes"][0]["id"], "n1")

    def test_what_cannot_be_an_archive_is_refused_not_raised(self):
        for given in (b"nothing", None, 5, "text", object()):
            with self.subTest(given=repr(given)[:20]):
                answer = json.loads(api.unpack_notes(given))
                self.assertIn(answer["error"], ("not-zip", "failed"))
                self.assertEqual(answer["notes"], [])

    def test_notes_are_named_as_the_preview_names_them(self):
        sources = ["\\title{On $\\pi$}\\maketitle text", "\\section{First heading}\nbody", "Just some words to begin with.",
                   "", "% only a comment", 7, "\\newcommand{\\R}{\\mathbb{R}}\\section{Spaces over \\R}"]
        titles = json.loads(api.note_titles(json.dumps(sources)))
        self.assertEqual(len(titles), len(sources))
        self.assertEqual(titles[1:6], ["First heading", "Just some words to begin with.", "", "", ""])
        self.assertTrue(titles[0].startswith("On"))
        self.assertTrue(titles[6].startswith("Spaces over"))
        for source, title in zip(sources, titles):
            if isinstance(source, str):
                self.assertEqual(title, json.loads(api.compile_note(source))["title"])

    def test_titles_of_nothing(self):
        for given in ("[]", "not json", "{}", "null", None):
            with self.subTest(given=given):
                self.assertEqual(json.loads(api.note_titles(given)), [])


class mock_limits:
    """Lower the limits of unpack() for one test."""

    def __init__(self, **limits):
        self._limits = limits

    def __enter__(self):
        self._kept = {name: getattr(archive, name) for name in self._limits}
        for name, value in self._limits.items():
            setattr(archive, name, value)

    def __exit__(self, *_):
        for name, value in self._kept.items():
            setattr(archive, name, value)


if __name__ == "__main__":
    unittest.main()
