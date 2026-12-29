"""Document state shared by the parser and the renderer.

Everything that is global to one compilation lives here: options, counters,
labels, macro and theorem definitions, the outline and the diagnostics.
"""

from __future__ import annotations

import datetime
import re

from .lexer import LineIndex

SEVERITIES = ("error", "warning", "info")
MAX_DIAGNOSTICS = 300

#: What one expansion may produce, in characters. Counting expansions does not
#: bound a definition that doubles its argument: thirty of them are a gigabyte.
MAX_EXPANSION_CHARS = 100_000


class Node:
    """A node of the document tree. Plain text is stored as ``str``, not Node."""

    __slots__ = ("kind", "children", "start", "end", "a")

    def __init__(self, kind: str, children: list | None = None, start: int = 0, **attrs) -> None:
        self.kind = kind
        self.children = children if children is not None else []
        self.start = start
        self.end = start
        self.a = attrs

    def __repr__(self) -> str:  # pragma: no cover - debugging aid
        return f"Node({self.kind!r}, {self.children!r}, {self.a!r})"


class Options:
    """Compilation options, with defaults for everything."""

    __slots__ = (
        "number_sections", "secnum_depth", "number_equations", "equations_within",
        "theorems_within", "shared_theorem_counter", "smart_quotes", "qed_symbol",
        "today", "preamble",
    )

    def __init__(self, raw: dict | None = None) -> None:
        raw = raw or {}
        self.number_sections = bool(raw.get("numberSections", True))
        self.secnum_depth = int(raw.get("secNumDepth", 3))
        self.number_equations = bool(raw.get("numberEquations", True))
        self.equations_within = "section" if raw.get("equationsWithin") == "section" else "none"
        self.theorems_within = "section" if raw.get("theoremsWithin") == "section" else "none"
        self.shared_theorem_counter = bool(raw.get("sharedTheoremCounter", False))
        self.smart_quotes = bool(raw.get("smartQuotes", True))
        self.qed_symbol = str(raw.get("qedSymbol", "□"))
        self.today = str(raw.get("today") or _today())
        self.preamble = str(raw.get("preamble") or "")


def _today() -> str:
    today = datetime.date.today()
    return f"{today.strftime('%B')} {today.day}, {today.year}"


class Macro:
    """A user command: ``\\newcommand{\\name}[nargs][default]{body}``."""

    __slots__ = ("nargs", "default", "body")

    def __init__(self, nargs: int, default: str | None, body: str) -> None:
        self.nargs = nargs
        self.default = default
        self.body = body


class UserEnv:
    """``\\newenvironment{name}[nargs][default]{begin}{end}``."""

    __slots__ = ("nargs", "default", "begin", "end")

    def __init__(self, nargs: int, default: str | None, begin: str, end: str) -> None:
        self.nargs = nargs
        self.default = default
        self.begin = begin
        self.end = end


class Theorem:
    """A theorem-like environment and how it is numbered."""

    __slots__ = ("title", "counter", "within", "numbered", "style")

    def __init__(self, title: str, counter: str, within: str | None, numbered: bool, style: str) -> None:
        self.title = title
        self.counter = counter
        self.within = within
        self.numbered = numbered
        self.style = style


#: name -> (printed title, style). Available without any \newtheorem, so a
#: note can say \begin{theorem} straight away.
BUILTIN_THEOREMS = {
    "theorem": ("Theorem", "plain"), "thm": ("Theorem", "plain"),
    "lemma": ("Lemma", "plain"), "lem": ("Lemma", "plain"),
    "proposition": ("Proposition", "plain"), "prop": ("Proposition", "plain"),
    "corollary": ("Corollary", "plain"), "cor": ("Corollary", "plain"),
    "conjecture": ("Conjecture", "plain"), "claim": ("Claim", "plain"),
    "fact": ("Fact", "plain"), "axiom": ("Axiom", "plain"),
    "definition": ("Definition", "definition"), "defn": ("Definition", "definition"),
    "example": ("Example", "definition"), "exercise": ("Exercise", "definition"),
    "problem": ("Problem", "definition"), "question": ("Question", "definition"),
    "notation": ("Notation", "definition"), "assumption": ("Assumption", "definition"),
    "observation": ("Observation", "definition"), "property": ("Property", "definition"),
    "remark": ("Remark", "remark"), "rem": ("Remark", "remark"), "note": ("Note", "remark"),
}

#: Unnumbered, proof-like blocks: name -> printed heading.
PROOF_LIKE = {"proof": "Proof", "solution": "Solution", "answer": "Answer", "sketch": "Proof sketch"}

SECTION_LEVELS = {
    "part": -1, "chapter": 0, "section": 1, "subsection": 2, "subsubsection": 3,
    "paragraph": 4, "subparagraph": 5,
}

_ARG_RE = re.compile(r"#(#|[1-9])")
_DELIMSIZE_RE = re.compile(r"\\delimsize(?![a-zA-Z@])")
_SPACES_RE = re.compile(r"\s+")


def plain_text(children: list) -> str:
    """Flatten inline nodes to readable text (for titles and the outline)."""
    out: list[str] = []
    for child in children:
        if type(child) is str:
            out.append(child)
            continue
        kind = child.kind
        if kind == "math":
            out.append("$" + "".join(p if type(p) is str else "??" for p in child.a["parts"]).strip() + "$")
        elif kind in ("fnref", "image", "hspace"):
            continue
        elif kind in ("br", "parbreak"):
            out.append(" ")
        elif kind in ("code", "unknown", "error", "logo"):
            out.append(child.a["text"])
        else:
            out.append(plain_text(child.children))
    return _SPACES_RE.sub(" ", "".join(out)).strip()


def anchor_slug(number: str) -> str:
    """"2.3" -> "2-3"; anything unusual is reduced to safe id characters."""
    return re.sub(r"[^0-9A-Za-z]+", "-", number).strip("-") or "x"


def substitute_args(body: str, args: list[str]) -> str:
    """Replace ``#1``..``#9`` in a macro body (``##`` is a literal ``#``)."""
    if "#" not in body:
        return body

    def repl(match: re.Match) -> str:
        token = match.group(1)
        if token == "#":
            return "#"
        index = int(token) - 1
        return args[index] if index < len(args) else ""

    return _ARG_RE.sub(repl, body)


def expansion(body: str, args: list[str]) -> str | None:
    """``substitute_args``, or None where the result is more than one expansion may produce."""
    size = len(body)
    if args and "#" in body:
        for match in _ARG_RE.finditer(body):
            token = match.group(1)
            if token != "#" and int(token) <= len(args):
                size += len(args[int(token) - 1])
    return substitute_args(body, args) if size <= MAX_EXPANSION_CHARS else None


def braces_balanced(text: str) -> bool:
    """True if every ``{`` in ``text`` has its ``}`` (``\\{`` and ``\\}`` do not count)."""
    depth = 0
    i = 0
    n = len(text)
    while i < n:
        ch = text[i]
        if ch == "\\":
            i += 2
            continue
        if ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
            if depth < 0:
                return False
        i += 1
    return depth == 0


def to_alpha(n: int, upper: bool = False) -> str:
    """1 -> a, 26 -> z, 27 -> aa."""
    out = ""
    while n > 0:
        n, rem = divmod(n - 1, 26)
        out = chr((65 if upper else 97) + rem) + out
    return out or "0"


def to_roman(n: int, upper: bool = False) -> str:
    if n <= 0 or n >= 4000:
        return str(n)
    out = ""
    for value, numeral in ((1000, "m"), (900, "cm"), (500, "d"), (400, "cd"), (100, "c"), (90, "xc"),
                           (50, "l"), (40, "xl"), (10, "x"), (9, "ix"), (5, "v"), (4, "iv"), (1, "i")):
        while n >= value:
            out += numeral
            n -= value
    return out.upper() if upper else out


class State:
    """Mutable state of one compilation."""

    def __init__(self, source: str, options: Options) -> None:
        self.opts = options
        self.lines = LineIndex(source)
        self.quiet = False  # True while reading the shared preamble
        self.diagnostics: list[dict] = []

        # definitions
        self.macros: dict[str, Macro] = {}
        self.optional_macros: dict[str, Macro] = {}  # those with an optional first argument
        self.math_defs: dict[str, str] = {}  # name -> "\def\name#1{...}" for the math renderer
        self.user_envs: dict[str, UserEnv] = {}
        self.theorems: dict[str, Theorem] = {}
        self.theorem_style = "plain"
        self.packages: list[str] = []
        self.document_class: str | None = None
        for name, (title, style) in BUILTIN_THEOREMS.items():
            counter = "theorem" if options.shared_theorem_counter else title.lower()
            within = "section" if options.theorems_within == "section" else None
            self.theorems[name] = Theorem(title, counter, within, True, style)

        # counters
        self.counters: dict[str, int] = {"equation": 0, "figure": 0, "table": 0, "footnote": 0}
        self.sections = {level: 0 for level in SECTION_LEVELS.values()}
        self.unnumbered_headings = 0
        self.anonymous_ids = 0
        self.appendix = False
        self.within: dict[str, str] = {}
        if options.equations_within == "section":
            self.within["equation"] = "section"
        if options.theorems_within == "section":
            for theorem in self.theorems.values():
                self.within[theorem.counter] = "section"

        # cross references
        self.labels: dict[str, dict] = {}
        self.ref_uses: list[tuple[str, int, int]] = []
        self.current_ref: dict = {"kind": "document", "num": "", "id": "", "title": ""}
        self.bib: dict[str, str] = {}

        # collected content
        self.outline: list[dict] = []
        self.footnotes: list[list] = []
        self.title: list | None = None
        self.author: list | None = None
        self.date: list | None = None
        self.has_document_env = False

    # ── diagnostics ───────────────────────────────────────────────────────

    def diag(self, severity: str, code: str, message: str, start: int, end: int | None = None,
             hint: str | None = None) -> None:
        if self.quiet or len(self.diagnostics) >= MAX_DIAGNOSTICS:
            return
        start = max(0, min(start, self.lines.length))
        end = start + 1 if end is None else max(start, min(end, self.lines.length))
        if end == start:
            end = min(start + 1, self.lines.length)
        lines = self.lines
        line, col = lines.locate(start)
        if lines.astral is not None:
            col = lines.to_editor(start) - lines.to_editor(lines.starts[line - 1]) + 1
            start, end = lines.to_editor(start), lines.to_editor(end)
        item = {"severity": severity, "code": code, "message": message, "from": start, "to": end,
                "line": line, "col": col}
        if hint:
            item["hint"] = hint
        self.diagnostics.append(item)

    # ── counters ──────────────────────────────────────────────────────────

    def section_prefix(self) -> str:
        """Number of the current top-level section ("" before the first one)."""
        if self.sections[0]:
            top = to_alpha(self.sections[0], True) if self.appendix else str(self.sections[0])
            return f"{top}.{self.sections[1]}" if self.sections[1] else top
        if not self.sections[1]:
            return ""
        return to_alpha(self.sections[1], True) if self.appendix else str(self.sections[1])

    def anonymous_id(self, prefix: str) -> str:
        """A unique anchor for something that has no number."""
        self.anonymous_ids += 1
        return f"{prefix}-u{self.anonymous_ids}"

    def step(self, counter: str) -> str:
        """Advance a counter and return its printed value."""
        value = self.counters.get(counter, 0) + 1
        self.counters[counter] = value
        if self.within.get(counter) == "section":
            prefix = self.section_prefix()
            if prefix:
                return f"{prefix}.{value}"
        return str(value)

    def step_section(self, level: int, numbered: bool) -> str:
        """Advance a sectioning counter; returns the printed number or ""."""
        if not numbered:
            return ""
        self.sections[level] += 1
        for lower in self.sections:
            if lower > level:
                self.sections[lower] = 0
        if level <= 1:
            for counter, parent in self.within.items():
                if parent == "section":
                    self.counters[counter] = 0
        if level < 0:
            return to_roman(self.sections[level], True)
        first = 0 if self.sections[0] else 1
        parts = []
        for lvl in range(first, level + 1):
            value = self.sections[lvl]
            parts.append(to_alpha(value, True) if (self.appendix and lvl == first) else str(value))
        return ".".join(parts)

    # ── labels ────────────────────────────────────────────────────────────

    def add_label(self, key: str, pos: int, ref: dict | None = None) -> None:
        key = key.strip()
        if not key:
            return
        if key in self.labels and not self.quiet:
            self.diag("warning", "duplicate-label", f"label '{key}' is defined more than once", pos,
                      pos + len(key) + 8)
        info = dict(ref if ref is not None else self.current_ref)
        info["pos"] = pos
        info["line"] = self.lines.line(pos)
        self.labels[key] = info

    # ── definitions ───────────────────────────────────────────────────────

    def define_macro(self, name: str, nargs: int, default: str | None, body: str) -> None:
        if default is not None and nargs < 1:
            default = None
        macro = self.macros[name] = Macro(nargs, default, body)
        if default is not None:
            self.optional_macros[name] = macro
        else:
            self.optional_macros.pop(name, None)
        if not braces_balanced(body) or (default is not None and not braces_balanced(default)):
            # Half-typed definition: keep it away from the math renderer, where
            # one broken \def would take every formula of the note down with it.
            self.math_defs.pop(name, None)
            return
        if default is None:
            params = "".join(f"#{i}" for i in range(1, nargs + 1))
            self.math_defs[name] = f"\\def\\{name}{params}{{{body}}}"
        else:
            # The math renderer has no optional arguments: expose the macro
            # with its default filled in, which covers the common call form.
            params = "".join(f"#{i}" for i in range(1, nargs))
            shifted = substitute_args(body, [default] + [f"#{i}" for i in range(1, nargs)])
            self.math_defs[name] = f"\\def\\{name}{params}{{{shifted}}}"

    def define_paired(self, name: str, left: str, right: str, nargs: int = 1, body: str = "#1") -> None:
        """A paired delimiter of mathtools: ``\\DeclarePairedDelimiter\\abs{\\lvert}{\\rvert}``.

        ``\\abs{x}`` puts ``x`` between the two, ``\\abs*{x}`` sizes them to
        fit, and ``\\abs[\\big]{x}`` says how large they are. Declared with
        ``\\DeclarePairedDelimiterX`` it takes ``nargs`` arguments, ``body`` is
        what stands between the delimiters, and ``\\delimsize`` in it is their
        size (for a bar in the middle).
        """
        plain = _DELIMSIZE_RE.sub("", body)
        self.macros[name] = Macro(nargs, None, f"{left} {plain} {right}")
        self.optional_macros.pop(name, None)
        if not (left.strip() and right.strip() and all(braces_balanced(part) for part in (left, right, body))):
            self.math_defs.pop(name, None)
            return
        params = "".join(f"#{i}" for i in range(1, nargs + 1))
        fitted = _DELIMSIZE_RE.sub(lambda _: "\\middle", body)
        defs = [
            f"\\def\\{name}@star{params}{{\\left{left} {fitted}\\right{right}}}",
            f"\\def\\{name}@plain{params}{{\\mathopen{{{left}}}{plain}\\mathclose{{{right}}}}}",
        ]
        unstarred = f"\\{name}@plain"
        if nargs < 9:
            # The size is one more parameter, in front of the others.
            shifted = substitute_args(body.replace("##", "####"), [f"#{i}" for i in range(2, nargs + 2)])
            sized = _DELIMSIZE_RE.sub("#1", shifted)
            later = "".join(f"#{i}" for i in range(2, nargs + 2))
            defs.append(f"\\def\\{name}@size[#1]{later}{{\\mathopen{{#1{left}}}{sized}\\mathclose{{#1{right}}}}}")
            unstarred = f"\\@ifnextchar[{{\\{name}@size}}{{\\{name}@plain}}"
        self.math_defs[name] = f"\\def\\{name}{{\\@ifstar{{\\{name}@star}}{{{unstarred}}}}}" + "".join(defs)

    def define_operator(self, name: str, text: str, star: bool) -> None:
        body = f"\\operatorname{'*' if star else ''}{{{text}}}"
        self.macros[name] = Macro(0, None, body)
        self.optional_macros.pop(name, None)
        if braces_balanced(text):
            self.math_defs[name] = f"\\def\\{name}{{{body}}}"
        else:
            self.math_defs.pop(name, None)
