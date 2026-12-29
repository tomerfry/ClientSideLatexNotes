"""The engine's entry points, as called from JavaScript.

Everything crosses the Python/JavaScript boundary as a JSON string: it is the
cheapest thing to hand over and needs no proxy bookkeeping on either side.
"""

from __future__ import annotations

import json
import time
import traceback

from . import __version__
from . import complete as _completion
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
    except ValueError:
        return {}
    return value if isinstance(value, dict) else {}


def _crash_result(source: str, error: BaseException) -> dict:
    """What to show when the engine itself fails: the bug, never a blank page."""
    detail = "".join(traceback.format_exception_only(type(error), error)).strip()
    return {
        "blocks": [], "mathDefs": "", "macros": [], "environments": [], "outline": [], "labels": {},
        "bib": [], "title": "",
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


def compile_note(source: str, options_json: str | None = None) -> str:
    """Compile a note. Returns the result of ``compiler.compile_source`` as JSON."""
    started = time.perf_counter()
    try:
        result = compile_source(source, _load(options_json))
    except RecursionError as error:  # pathological nesting
        result = _crash_result(source, error)
    except Exception as error:  # noqa: BLE001 - the UI must always get an answer
        result = _crash_result(source, error)
    result["stats"]["ms"] = round((time.perf_counter() - started) * 1000, 2)
    if not result.get("crashed"):
        _tables["labels"] = result["labels"]
    return _dump(result)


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
