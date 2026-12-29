"""Compile a note: LaTeX source -> blocks of HTML plus everything the UI needs."""

from __future__ import annotations

from .lang import has_rtl
from .parser import Parser, measure_words
from .render import Renderer, note_title
from .state import Options, State

REF_HINT = "Define it with \\label{...} next to the thing you want to reference."


def _adopt_definitions(state: State, preamble: State) -> None:
    """Carry the shared preamble's definitions into a document's state."""
    state.macros.update(preamble.macros)
    state.optional_macros.update(preamble.optional_macros)
    state.math_defs.update(preamble.math_defs)
    state.user_envs.update(preamble.user_envs)
    state.theorems.update(preamble.theorems)
    state.theorem_style = preamble.theorem_style
    state.within.update(preamble.within)
    state.packages.extend(preamble.packages)
    for counter in preamble.counters:
        state.counters.setdefault(counter, 0)
    if preamble.language_declared:  # \usepackage[hebrew]{babel} in the preamble of every note
        state.declare_language(preamble.language, preamble.declared_direction or "ltr")
    state.bidi = state.bidi or preamble.bidi


def parse_note(source: str, raw_options: dict | None = None) -> tuple[State, list]:
    """Read ``source``: what the note defines, counts and reports, and the tree of what it says."""
    options = Options(raw_options)
    state = State(source, options)
    if options.preamble.strip():
        preamble = State(options.preamble, options)
        preamble.quiet = True
        Parser(options.preamble, preamble).parse_document()
        _adopt_definitions(state, preamble)
        state.bidi = state.bidi or has_rtl(options.preamble)

    parser = Parser(source, state)
    if has_rtl(source):
        # Only a note with such letters can be in a language written from the
        # right, or have a block that is: the others are spared the counting,
        # and so is a note whose language has been said already.
        state.bidi = True
        if not state.language_declared:
            state.detect_language(*measure_words(parser.toks))
    nodes = parser.parse_document()
    if state.main_language is None:
        state.main_language = state.language

    for key, start, end in state.ref_uses:
        if key not in state.labels:
            state.diag("warning", "undefined-ref", f"reference to undefined label '{key}'", start, end, hint=REF_HINT)
    return state, nodes


def compile_source(source: str, raw_options: dict | None = None, read=None) -> dict:
    """Compile ``source`` and return a JSON-serialisable result.

    Never raises on bad LaTeX: problems are reported in ``diagnostics``.
    ``read(state, nodes)`` is shown the note as it was read, before it is
    rendered: who has more to ask of it need not read it again.
    """
    state, nodes = parse_note(source, raw_options)
    if read is not None:
        read(state, nodes)
    renderer = Renderer(state)
    blocks = renderer.document(nodes)

    to_editor = state.lines.to_editor
    outline = []
    for entry in state.outline:
        item = dict(entry)
        item["pos"] = to_editor(entry["pos"])
        if entry["kind"] == "section":
            item["html"] = renderer.heading_html.get(entry["id"], "")
        outline.append(item)

    diagnostics = sorted(state.diagnostics, key=lambda d: (d["from"], d["to"]))
    labels = {
        key: {"kind": info["kind"], "num": info["num"], "id": info["id"], "title": info.get("title", ""),
              "line": info["line"], "pos": to_editor(info["pos"])}
        for key, info in state.labels.items()
    }
    return {
        "blocks": blocks,
        "mathDefs": "".join(state.math_defs.values()),
        "macros": [{"name": name, "nargs": macro.nargs, "body": macro.body} for name, macro in state.macros.items()],
        "environments": sorted(set(state.user_envs) | {n for n, t in state.theorems.items() if n not in _BUILTIN}),
        "outline": outline,
        "labels": labels,
        "bib": list(state.bib),
        "diagnostics": diagnostics,
        "title": note_title(state, nodes),
        "language": state.main_language,
        "dir": renderer.dir,
        "stats": {
            "words": renderer.words,
            "chars": len(source),
            "lines": len(state.lines.starts),
            "formulas": renderer.formulas,
            "blocks": len(blocks),
        },
    }


from .state import BUILTIN_THEOREMS as _BUILTIN  # noqa: E402  (kept next to its single use)
