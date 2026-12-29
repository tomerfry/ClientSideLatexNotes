"""Helpers shared by the engine tests."""

import json

from _paths import ENGINE, ROOT  # noqa: F401  (importing it puts the engine on sys.path)

from texnotes.api import compile_note


def compile_tex(source: str, **options) -> dict:
    """Compile through the public JSON API, exactly as the browser does."""
    return json.loads(compile_note(source, json.dumps(options)))


def html(source: str, **options) -> str:
    """The whole rendered note as one string."""
    return "".join(block["html"] for block in compile_tex(source, **options)["blocks"])


def codes(source: str, **options) -> list[str]:
    """Diagnostic codes, in source order."""
    return [d["code"] for d in compile_tex(source, **options)["diagnostics"]]
