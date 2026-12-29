"""The engine's entry points, as called from JavaScript.

Everything crosses the Python/JavaScript boundary as a JSON string: it is the
cheapest thing to hand over and needs no proxy bookkeeping on either side.
"""

from __future__ import annotations

import json
import time
import traceback

from . import __version__
from . import archive as _archive
from . import complete as _completion
from . import lessons as _lessons
from .compiler import compile_source
from .knowledge import knowledge as _knowledge

#: What the last compilation found. Completion reads the numbers of labels
#: from here, so "\\eqref{" can say "(3)" without compiling the note again.
_tables: dict = {"labels": {}}
_knowledge_json: str | None = None


def _dump(value) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def _load(text: str | None) -> dict:
    if not text:
        return {}
    try:
        value = json.loads(text)
    except (TypeError, ValueError):   # not JSON, or not text at all
        return {}
    return value if isinstance(value, dict) else {}


def _crash_result(source: str, error: BaseException) -> dict:
    """What to show when the engine itself fails: the bug, never a blank page."""
    detail = "".join(traceback.format_exception_only(type(error), error)).strip()
    return {
        "blocks": [], "mathDefs": "", "macros": [], "environments": [], "outline": [], "labels": {},
        "bib": [], "title": "", "language": "en", "dir": "ltr",
        "diagnostics": [{
            "severity": "error", "code": "engine-error",
            "message": f"The engine failed on this note ({detail}). Please report it.",
            "from": 0, "to": min(1, len(source)), "line": 1, "col": 1,
        }],
        "stats": {"words": 0, "chars": len(source), "lines": source.count("\n") + 1, "formulas": 0, "blocks": 0},
        "crashed": True,
        "trace": "".join(traceback.format_exception(type(error), error, error.__traceback__))[-4000:],
    }


def version() -> str:
    return __version__


def _compiled(source: str, options: dict, written: bool = True, also=None, read=None) -> dict:
    """The result of a compilation, whatever happens in it. ``written``: this is the text that is being
    written, and what is suggested in it goes by its labels. ``read(state, nodes)`` is shown the note as
    it was read (``compiler.compile_source``), and ``also(result)`` may add to the result: the time
    both take is counted in."""
    started = time.perf_counter()
    source = source if isinstance(source, str) else ""   # the page sends text; whoever sends less gets an empty note
    try:
        result = compile_source(source, options, read)
    except RecursionError as error:  # pathological nesting
        result = _crash_result(source, error)
    except Exception as error:  # noqa: BLE001 - the UI must always get an answer
        result = _crash_result(source, error)
    if also is not None:
        also(result)
    result["stats"]["ms"] = round((time.perf_counter() - started) * 1000, 2)
    if written and not result.get("crashed"):
        _tables["labels"] = result["labels"]
    return result


def compile_note(source: str, options_json: str | None = None) -> str:
    """Compile a note. Returns the result of ``compiler.compile_source`` as JSON."""
    return _dump(_compiled(source, _load(options_json)))


def compile_aside(source: str, options_json: str | None = None) -> str:
    """Compile a text that is shown beside the one being written: the guide of a lesson, what a lesson
    asks for, an example that is tried out. As ``compile_note``, but suggestions go on as they were."""
    return _dump(_compiled(source, _load(options_json), written=False))


def knowledge() -> str:
    """Every command, environment and value the editor can suggest (``knowledge.knowledge``) as JSON.

    It never changes while the engine runs, so the editor asks for it once.
    """
    global _knowledge_json
    if _knowledge_json is None:
        _knowledge_json = _dump(_knowledge())
    return _knowledge_json


def _answer(function, source: str, pos, options_json: str | None) -> str:
    try:
        return _dump(function(source, int(pos), _load(options_json), _tables, editor_offsets=True))
    except Exception as error:  # noqa: BLE001 - a suggestion is never worth an exception in the editor
        return _dump({"failed": "".join(traceback.format_exception(type(error), error, error.__traceback__))[-4000:]})


def complete(source: str, pos, options_json: str | None = None) -> str:
    """What can be typed at ``pos`` (in UTF-16 code units, as the editor counts).

    Returns the answer of ``complete.complete`` as JSON, ``null`` when there
    is nothing to suggest there, or ``{"failed": traceback}``.
    """
    return _answer(_completion.complete, source, pos, options_json)


def describe(source: str, pos, options_json: str | None = None) -> str:
    """What the command, environment, label or key at ``pos`` is, as JSON (``null`` for plain text)."""
    return _answer(_completion.describe, source, pos, options_json)


def note_titles(sources_json: str, options_json: str | None = None) -> str:
    """What each note of a JSON list of sources is called: its title, else its first heading, else its first words.

    For the list of notes, which has to name notes that were never opened.
    A note that cannot be read at all is called ``""``.
    """
    titles = []
    options = _load(options_json)
    try:
        sources = json.loads(sources_json)
    except (TypeError, ValueError):
        sources = []
    for source in sources if isinstance(sources, list) else []:
        try:
            titles.append(compile_source(source, options)["title"] if isinstance(source, str) else "")
        except Exception:  # noqa: BLE001 - a name is not worth an exception
            titles.append("")
    return _dump(titles)


def read_lessons(files_json: str) -> str:
    """The lessons in a JSON list of ``[name, text]`` (``lessons.read_lesson``), as a JSON list.

    A file that cannot be read at all is a lesson with nothing in it but what is wrong with it.
    """
    try:
        files = json.loads(files_json)
    except (TypeError, ValueError):
        files = []
    lessons = []
    for entry in files if isinstance(files, list) else []:
        name, text = entry if isinstance(entry, list) and len(entry) == 2 else ("", "")
        try:
            lessons.append(_lessons.read_lesson(str(text), str(name)))
        except Exception as error:  # noqa: BLE001 - one bad lesson does not take the others with it
            lessons.append({"id": str(name), "title": "", "about": "", "needs": [], "done": "", "goals": [],
                            "intro": "", "start": "", "solution": "",
                            "problems": [f"the lesson could not be read ({type(error).__name__})"]})
    return _dump(lessons)


def compile_lesson(source: str, goals_json: str, options_json: str | None = None) -> str:
    """Compile what is written in a lesson, and say which of the lesson's goals it meets.

    The result of ``compile_note`` with ``lesson`` in it: ``{"goals": [{"met", "found"}], "done"}``
    (``lessons.check``). Both are of one reading of the text, so what is ticked is what is shown, and
    the text is read once. Never raises: a text the checker fails on meets nothing, and ``lesson``
    says ``failed``.
    """
    try:
        goals = json.loads(goals_json)
    except (TypeError, ValueError):
        goals = []
    goals = goals if isinstance(goals, list) else []
    options = _load(options_json)
    lesson: dict = {}

    def read(state, nodes) -> None:
        try:
            lesson.update(_lessons.check("", goals, parsed=(state, nodes)))
        except Exception as error:  # noqa: BLE001 - also RecursionError: the page must always get an answer
            lesson["failed"] = "".join(traceback.format_exception(type(error), error, error.__traceback__))[-4000:]

    def add(result: dict) -> None:
        if "done" not in lesson:   # the checker failed, or the engine did before the note was read
            lesson.update({"goals": [{"met": False, "found": None} for _ in goals], "done": False})
            lesson.setdefault("failed", "the note could not be read")
        result["lesson"] = lesson

    return _dump(_compiled(source, options, also=add, read=read))


def _bytes(data) -> bytes:
    """Bytes from JavaScript arrive as a proxy of a typed array; from Python, as they are."""
    return data.to_bytes() if hasattr(data, "to_bytes") and not isinstance(data, (bytes, bytearray, int)) else bytes(data)


def pack_notes(notes_json: str, exported=None) -> bytes:
    """A list of notes (``archive.pack``) as the bytes of a zip archive."""
    notes = json.loads(notes_json)
    return _archive.pack(notes if isinstance(notes, list) else [], exported)


def unpack_notes(data) -> str:
    """The notes in the bytes of a zip archive (``archive.unpack``) as JSON. Never raises on a bad archive."""
    try:
        return _dump(_archive.unpack(_bytes(data)))
    except Exception as error:  # noqa: BLE001 - whatever the archive is, the answer is a refusal, not a crash
        return _dump({"error": "failed", "message": f"The archive could not be read ({type(error).__name__}).",
                      "notes": [], "skipped": [], "left": 0})
