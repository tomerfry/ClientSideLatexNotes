"""Completion: what can be typed at a position of a note.

``complete(source, pos)`` looks at the text around ``pos`` and says what is
being typed there, and with what it could be completed:

=============  ===============================  ====================================
context        the cursor is in                 suggestions
=============  ===============================  ====================================
command        ``\\fra``                         the commands of the mode (math or
                                                text) and the note's own macros
environment    ``\\begin{ali``                   the environments of the mode and
                                                the note's own
end            ``\\end{``                        the environments that are open
ref            ``\\ref{``, ``\\eqref{``, ...      the note's labels
cite           ``\\cite{``                       the keys of its bibliography
value          ``\\textcolor{``, ...             a fixed set (``knowledge.VALUES``)
=============  ===============================  ====================================

The fixed part of an answer (the commands of a mode, the environments, the
sets) never changes, so it is not sent again and again: the editor fetches it
once with ``knowledge()`` and an answer only names it. What an answer carries
is what depends on the note: its macros, environments, labels and keys, and
how often it uses each command.

``describe(source, pos)`` says what the thing at ``pos`` is, for a tooltip.

Nothing here raises on bad LaTeX, and nothing looks further than it has to:
the whole note is scanned by three regular expressions, and only the
paragraph or the formula around the cursor is read token by token.
"""

from __future__ import annotations

import re
from bisect import bisect_right
from collections import Counter

from .knowledge import (
    ANY, ARGUMENTS, COMMANDS, DELIMITER_COMMANDS, DELIMITER_KIND, ENVIRONMENT_INDEX, LABEL_PREFIXES, MATH,
    MATH_DISPLAYS, MATH_INNER, TEXT, signature_snippet,
)
from .lexer import VERBATIM_ENVS, LineIndex
from .state import BUILTIN_THEOREMS

#: How far back the cursor's context may begin.
MAX_LOOK_BACK = 20_000
MAX_ARGUMENT = 2_000
MAX_USED = 60
MAX_CONTEXT = 320

_VERBATIM_RE = re.compile(r"\\begin\{(" + "|".join(re.escape(name) for name in VERBATIM_ENVS) + r")\}")
_ENV_RE = re.compile(r"\\(begin|end)\s*\{([^{}\n]*)\}")
_PAR_RE = re.compile(r"\n[ \t]*\n")
_WORD_RE = re.compile(r"\\([a-zA-Z@]*)$")
_LETTERS_RE = re.compile(r"[a-zA-Z]*$")
_OWNER_RE = re.compile(r"\\([a-zA-Z@]+)\*?$")
_COMMAND_RE = re.compile(r"\\([a-zA-Z@]+)")
_COMMAND_AT_RE = re.compile(r"\\([a-zA-Z@]+)\*?")
_SPACES_RE = re.compile(r"\s+")
_PUNCTUATION_RE = re.compile(r" ([,.;:!?)])")
_ROW_RE = re.compile(r"\\\\(?:\[[^\]\n]*\])?")
_LABEL_IN_TEX_RE = re.compile(r"\\label\s*\{[^{}]*\}|\\(?:notag|nonumber)\b|\\tag\*?\s*\{[^{}]*\}")
_MARKUP_RE = re.compile(r"\\[a-zA-Z@]+\*?|[{}$~]|\\.")
_CAPTION_RE = re.compile(r"\\caption\s*(?:\[[^\]\n]*\])?\s*\{")
_HEADING_BEFORE_RE = re.compile(
    r"\\(part|chapter|section|subsection|subsubsection|paragraph)\*?\s*(?:\[[^\]\n]*\])?\s*\{([^{}\n]*)\}\s*$"
)

_DEFINITION_RE = re.compile(
    r"\\(?:newcommand|renewcommand|providecommand|DeclareRobustCommand)\*?\s*\{?\s*\\(?P<macro>[a-zA-Z@]+)\s*\}?"
    r"\s*(?:\[(?P<nargs>\d)\])?(?P<default>\s*\[)?"
    r"|\\DeclareMathOperator\*?\s*\{\s*\\(?P<operator>[a-zA-Z@]+)\s*\}"
    r"|\\[gex]?def\s*\\(?P<def>[a-zA-Z@]+)(?P<params>(?:#\d)*)"
    r"|\\let\s*\\(?P<let>[a-zA-Z@]+)[ \t]*=?[ \t]*(?P<meaning>\\(?:[a-zA-Z@]+|[^\n]))?"
    r"|\\DeclarePairedDelimiter(?P<pairedx>X)?\s*\{?\s*\\(?P<paired>[a-zA-Z@]+)\s*\}?\s*(?:\[(?P<pairedargs>\d)\])?"
    r"|\\(?:re)?newenvironment\*?\s*\{(?P<env>[^{}\s]+)\}\s*(?:\[(?P<envargs>\d)\])?"
    r"|\\newtheorem\*?\s*\{(?P<theorem>[^{}\s]+)\}\s*(?:\[[^\]\n]*\])?\s*\{(?P<title>[^{}\n]*)\}"
    r"|\\label\s*\{(?P<label>[^{}\n]+)\}"
    r"|\\bibitem\s*(?:\[[^\]\n]*\])?\s*\{(?P<bibitem>[^{}\n]+)\}"
)

# The cursor's surroundings, token by token: only what can change the mode.
# What \verb holds is none of it: \verb|$x| opens no formula.
_MODE_RE = re.compile(
    r"(?P<verb>\\verb\*?(?P<delimiter>[^a-zA-Z*\s])[^\n]*?(?:(?P=delimiter)|$))"
    r"|(?P<esc>\\[^a-zA-Z@])"
    r"|(?P<begin>\\begin\s*\{(?P<bname>[^{}\n]*)\})"
    r"|(?P<end>\\end\s*\{(?P<ename>[^{}\n]*)\})"
    r"|(?P<cmd>\\[a-zA-Z@]+)"
    r"|(?P<dd>\$\$)|(?P<d>\$)|(?P<open>\{)|(?P<close>\})"
    r"|(?P<par>\n[ \t]*\n)"
    r"|(?P<comment>%[^\n]*)",
    re.MULTILINE,
)

#: Commands whose argument is text even inside a formula. The editor's
#: tokenizer has the same two lists (latex-language.js: TEXT_COMMANDS, KEY_COMMANDS).
_TEXT_GROUPS = frozenset({
    "text", "textrm", "textit", "textbf", "textsf", "texttt", "textnormal", "textup", "textsl", "textsc", "textmd",
    "mbox", "hbox", "intertext", "shortintertext", "emph", "footnote", "caption", "title", "section",
    "subsection", "subsubsection", "paragraph", "item",
    # ...and those whose argument is a key, a name or a file
    "label", "ref", "eqref", "pageref", "autoref", "cref", "Cref", "nameref", "cite", "citep", "citet", "nocite",
    "bibitem", "input", "include", "includegraphics", "usepackage", "documentclass", "bibliography",
    "bibliographystyle", "url", "href", "theoremstyle", "newtheorem", "numberwithin", "setcounter", "addtocounter",
    "color", "textcolor", "colorbox", "tag",
})
_MATH_GROUPS = frozenset({"ensuremath"})
#: Definitions: the mode of their body is whatever they are used in. name -> the groups after the name.
_DEFINITION_GROUPS = {
    "newcommand": 1, "renewcommand": 1, "providecommand": 1, "DeclareRobustCommand": 1,
    "DeclareMathOperator": 1, "newenvironment": 2, "renewenvironment": 2, "def": 1, "gdef": 1, "edef": 1,
    "xdef": 1, "DeclarePairedDelimiter": 2, "DeclarePairedDelimiterX": 3,
}
#: The name a definition is for, written without braces: \newcommand\name, \def\name#1#2.
_BARE_NAME_RE = re.compile(r"[ \t]*\*?[ \t]*\\[a-zA-Z@]+(?:#\d)*")

_MULTI_VALUE = frozenset({"ref", "cite", "package"})
_LENGTH_RE = re.compile(r"(?:\\[a-zA-Z]*|^[0-9a-zA-Z.]*)$")
_KEY_RE = re.compile(r"(?:^|,)\s*([a-zA-Z]*)$")
_KEY_VALUE_RE = re.compile(r"(?:^|,)\s*(?:width|height)\s*=\s*([^,]*)$")
_VALUE_OK = re.compile(r"^[^\s{}\\%$&#]*$")

_BY_NAME: dict[str, list] = {}
for _entry in COMMANDS:
    _BY_NAME.setdefault(_entry.name, []).append(_entry)

_REF_KINDS = {"eqref": "equation"}


def _escaped(source: str, index: int) -> bool:
    """Is the character at ``index`` preceded by an odd number of backslashes?"""
    count = 0
    index -= 1
    while index >= 0 and source[index] == "\\":
        count += 1
        index -= 1
    return count % 2 == 1


def _inert(source: str, index: int) -> bool:
    """Is ``index`` in a comment, or in the text of a ``\\verb|...|``, on its line?

    The line is read as the lexer reads it: what ``\\verb`` holds is no comment
    and no command, and a ``\\verb`` in a comment holds nothing.
    """
    i = source.rfind("\n", 0, index) + 1
    if source.find("%", i, index) == -1 and source.find("\\verb", i, index) == -1:
        return False
    while i < index:
        ch = source[i]
        if ch == "%":
            return True
        if ch != "\\":
            i += 1
        elif source.startswith("verb", i + 1):
            at = i + 6 if source.startswith("*", i + 5) else i + 5
            delimiter = source[at:at + 1]
            if at >= index or not delimiter or delimiter.isalpha() or delimiter.isspace() or delimiter == "*":
                i += 5          # \verbatim, or a \verb that holds nothing yet
                continue
            close = source.find(delimiter, at + 1)
            if close == -1 or close >= index or source.find("\n", at, close) != -1:
                return True     # the cursor is in it, or it is still being typed
            i = close + 1
        else:
            i += 2
    return False


def _clean(text: str, limit: int = 140) -> str:
    """LaTeX source as a line of plain words."""
    text = _PUNCTUATION_RE.sub(r"\1", _SPACES_RE.sub(" ", _MARKUP_RE.sub(" ", text))).strip()
    return text if len(text) <= limit else text[: limit - 1].rstrip() + "\u2026"


def _read_group(source: str, start: int, limit: int = 400) -> tuple[str, int]:
    """The ``{...}`` that starts at or after ``start`` (spaces skipped): its content and its end."""
    length = len(source)
    while start < length and source[start] in " \t\n":
        start += 1
    if start >= length or source[start] != "{":
        return "", start
    depth = 0
    for index in range(start, min(length, start + limit)):
        ch = source[index]
        if ch == "\\":
            continue
        if ch in "{}" and _escaped(source, index):
            continue
        if ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
            if depth == 0:
                return source[start + 1:index], index + 1
    return source[start + 1:start + limit], start + limit


class Span:
    """An environment in the source: where it opens and where it ends.

    ``closed`` tells an environment with an ``\\end`` of its own from one that
    merely ends where an outer one is closed, or never.
    """

    __slots__ = ("name", "start", "open_end", "close_start", "closed", "parent")

    def __init__(self, name: str, start: int, open_end: int, parent: "Span | None") -> None:
        self.name = name
        self.start = start
        self.open_end = open_end
        self.close_start: int | None = None
        self.closed = False
        self.parent = parent

    def holds(self, pos: int) -> bool:
        return self.open_end <= pos and (self.close_start is None or pos <= self.close_start)


class Scan:
    """What a note defines, found without parsing it."""

    def __init__(self, source: str) -> None:
        self.source = source
        self.lines = LineIndex(source)
        # The bodies of verbatim environments: nothing in them is LaTeX.
        self.verbatim: list[tuple[int, int]] = []
        at = source.find("\\begin{")
        while at != -1:
            match = _VERBATIM_RE.search(source, at)
            if match is None:
                break
            at = match.end()
            if _escaped(source, match.start()) or _inert(source, match.start()):
                continue
            # Nothing but its own \end closes it: not a comment sign, not a blank line.
            close = source.find("\\end{" + match.group(1) + "}", at)
            self.verbatim.append((at, len(source) if close == -1 else close))
            if close == -1:
                break
            at = close
        self._verbatim_starts = [start for start, _ in self.verbatim]
        self.spans = self._environments()
        self._span_starts = [span.start for span in self.spans]
        self.macros: dict[str, dict] = {}
        self.environments: dict[str, dict] = {}
        self.theorems: dict[str, dict] = {}
        self.labels: dict[str, int] = {}
        self.bibitems: dict[str, int] = {}
        self._definitions()

    def in_verbatim(self, pos: int) -> bool:
        index = bisect_right(self._verbatim_starts, pos) - 1
        return index >= 0 and pos <= self.verbatim[index][1]

    def skipped(self, pos: int) -> bool:
        """Is ``pos`` in a comment or in verbatim text?"""
        return self.in_verbatim(pos) or _inert(self.source, pos)

    def _environments(self) -> list[Span]:
        source = self.source
        spans: list[Span] = []
        stack: list[Span] = []
        for match in _ENV_RE.finditer(source):
            start = match.start()
            name = match.group(2).strip()
            if _escaped(source, start):
                continue          # "\\begin{...}": a line break, then plain words
            if self.skipped(start):
                # The \end of a verbatim environment sits at the very end of its body.
                if not (match.group(1) == "end" and stack and stack[-1].name == name and name in VERBATIM_ENVS):
                    continue
            if match.group(1) == "begin":
                span = Span(name, start, match.end(), stack[-1] if stack else None)
                spans.append(span)
                stack.append(span)
                continue
            for depth in range(len(stack) - 1, -1, -1):
                if stack[depth].name == name:
                    # Whatever was opened inside and never closed ends here too.
                    for inner in stack[depth + 1:]:
                        inner.close_start = start
                    stack[depth].close_start = start
                    stack[depth].closed = True
                    del stack[depth:]
                    break
        return spans

    def _definitions(self) -> None:
        source = self.source
        if "\\" not in source:
            return
        for match in _DEFINITION_RE.finditer(source):
            start = match.start()
            if self.skipped(start) or _escaped(source, start):
                continue
            line = self.lines.line(start)
            if match.group("label") is not None:
                self.labels.setdefault(match.group("label").strip(), start)
            elif match.group("bibitem") is not None:
                self.bibitems.setdefault(match.group("bibitem").strip(), match.end())
            elif match.group("macro") is not None:
                end = match.end()
                optional = match.group("default") is not None
                if optional:
                    closing = source.find("]", end)
                    end = closing + 1 if closing != -1 else end
                body, _ = _read_group(source, end)
                self.macros[match.group("macro")] = {
                    "nargs": int(match.group("nargs") or 0), "optional": optional, "body": body, "line": line,
                }
            elif match.group("operator") is not None:
                body, _ = _read_group(source, match.end())
                self.macros[match.group("operator")] = {
                    "nargs": 0, "optional": False, "body": f"\\operatorname{{{body}}}", "line": line, "operator": True,
                }
            elif match.group("def") is not None:
                body, _ = _read_group(source, match.end())
                self.macros[match.group("def")] = {
                    "nargs": len(match.group("params")) // 2, "optional": False, "body": body, "line": line,
                }
            elif match.group("let") is not None:
                # The meaning of another command: the note's own macro as it is so far, or a name to pass on.
                meaning = match.group("meaning") or ""
                known = self.macros.get(meaning[1:])
                self.macros[match.group("let")] = (
                    {**known, "line": line} if known is not None
                    else {"nargs": 0, "optional": False, "body": meaning, "line": line}
                )
            elif match.group("paired") is not None:
                # \DeclarePairedDelimiter\abs{\lvert}{\rvert}; with an X, the number of arguments and what stands between.
                extended = match.group("pairedx") is not None
                left, after = _read_group(source, match.end())
                right, after = _read_group(source, after)
                between = _read_group(source, after)[0] if extended else "#1"
                self.macros[match.group("paired")] = {
                    "nargs": max(1, int(match.group("pairedargs") or 1)) if extended else 1, "optional": False,
                    "body": f"{left} {between} {right}", "line": line,
                }
            elif match.group("env") is not None:
                self.environments[match.group("env")] = {"nargs": int(match.group("envargs") or 0), "line": line}
            elif match.group("theorem") is not None:
                self.theorems[match.group("theorem")] = {"title": match.group("title").strip(), "line": line}

    def innermost(self, pos: int) -> Span | None:
        """The innermost environment that ``pos`` is in."""
        index = bisect_right(self._span_starts, pos - 1) - 1
        span = self.spans[index] if index >= 0 else None
        # The last one opened before pos holds it, or one of those around it does.
        while span is not None and not span.holds(pos):
            span = span.parent
        return span

    def stack_at(self, pos: int) -> list[Span]:
        """The environments open at ``pos``, outermost first."""
        stack = []
        span = self.innermost(pos)
        while span is not None:
            if span.holds(pos):
                stack.append(span)
            span = span.parent
        stack.reverse()
        return stack


# ── the mode at a position ───────────────────────────────────────────────

def _next_group(source: str, index: int) -> int:
    """Where the next ``{`` of a command's arguments is, skipping spaces and ``[...]``; -1 if none."""
    length = len(source)
    while index < length:
        ch = source[index]
        if ch in " \t":
            index += 1
        elif ch == "*":
            index += 1
        elif ch == "[":
            closing = source.find("]", index)
            newline = source.find("\n", index)
            if closing == -1 or (newline != -1 and newline < closing):
                return -1
            index = closing + 1
        else:
            break
    return index if index < length and source[index] == "{" else -1


def is_math_environment(name: str) -> bool:
    return name in MATH_DISPLAYS or name in MATH_INNER


def mode_at(scan: Scan, pos: int) -> str:
    """``"math"``, ``"text"`` or ``"any"`` (inside a definition) at ``pos``."""
    source = scan.source
    inner = scan.innermost(pos)
    start = max(inner.open_end if inner is not None else 0, pos - MAX_LOOK_BACK, 0)
    last = None
    for last in _PAR_RE.finditer(source, start, pos):
        pass
    # A formula environment is math up to its \end. One that has none ends at
    # the next blank line, as it does for the compiler (parser.env_body_tokens).
    if inner is not None and is_math_environment(inner.name) and (inner.closed or last is None):
        mode = MATH
    else:
        if last is not None:
            start = last.end()
        mode = TEXT

    # Frames: [mode, kind, brace depth at which a group frame closes, groups still to come]
    frames: list[list] = [[mode, "base", 0, 0]]
    expected: dict[int, tuple[str, int]] = {}
    depth = 0
    for match in _MODE_RE.finditer(source, start, pos):
        kind = match.lastgroup
        top = frames[-1]
        if kind in ("comment", "verb"):
            continue
        if kind == "esc":
            symbol = match.group()[1]
            if symbol == "(":
                frames.append([MATH, "paren", 0, 0])
            elif symbol == "[" and top[0] != MATH:
                frames.append([MATH, "brack", 0, 0])
            elif (symbol == ")" and top[1] == "paren") or (symbol == "]" and top[1] == "brack"):
                frames.pop()
        elif kind == "d":
            if top[1] == "dollar":
                frames.pop()
            elif top[0] != MATH:
                frames.append([MATH, "dollar", 0, 0])
        elif kind == "dd":
            if top[1] == "ddollar":
                frames.pop()
            elif top[1] == "dollar":      # $a$$b$: one formula ends, the next begins
                frames[-1] = [MATH, "dollar", 0, 0]
            elif top[0] != MATH:
                frames.append([MATH, "ddollar", 0, 0])
        elif kind == "open":
            depth += 1
            wanted = expected.pop(match.start(), None)
            if wanted is not None:
                frames.append([wanted[0], "group", depth, wanted[1]])
        elif kind == "close":
            if top[1] == "group" and top[2] == depth:
                frames.pop()
                if top[3] > 0:
                    following = _next_group(source, match.end())
                    if following != -1:
                        expected[following] = (top[0], top[3] - 1)
            depth = max(0, depth - 1)
        elif kind == "begin":
            name = match.group("bname").strip()
            frames.append([MATH if is_math_environment(name) else TEXT, "env:" + name, 0, 0])
        elif kind == "end":
            wanted_frame = "env:" + match.group("ename").strip()
            for index in range(len(frames) - 1, 0, -1):
                if frames[index][1] == wanted_frame:
                    del frames[index:]
                    break
        elif kind == "cmd":
            name = match.group()[1:]
            if name in _TEXT_GROUPS:
                wanted = (TEXT, 0)
            elif name in _MATH_GROUPS:
                wanted = (MATH, 0)
            elif name in _DEFINITION_GROUPS:
                groups = _DEFINITION_GROUPS[name]
                bare = _BARE_NAME_RE.match(source, match.end(), pos)
                if bare is not None:
                    following = _next_group(source, bare.end())
                    if following != -1:
                        expected[following] = (ANY, groups - 1)
                    continue
                wanted = (ANY, groups)          # the name in braces, then the others
            else:
                continue
            following = _next_group(source, match.end())
            if following != -1:
                expected[following] = wanted
        elif kind == "par":
            # A blank line ends what a paragraph can hold: formulas and arguments.
            while len(frames) > 1 and not frames[-1][1].startswith("env:"):
                frames.pop()
            expected.clear()
    return frames[-1][0]


# ── what the cursor is in ────────────────────────────────────────────────

def _match_back(source: str, closer: int, opening: str, closing: str, limit: int) -> int:
    """The index of the bracket that ``source[closer]`` closes, or -1."""
    depth = 0
    index = closer
    while index >= limit:
        ch = source[index]
        if ch == closing and not _escaped(source, index):
            depth += 1
        elif ch == opening and not _escaped(source, index):
            depth -= 1
            if depth == 0:
                return index
        elif ch == "\n" and source[index - 1:index] == "\n":
            return -1
        index -= 1
    return -1


def argument_at(source: str, pos: int) -> tuple[str, int, int] | None:
    """The argument the cursor is in: ``(command, index, start of its value)``.

    ``index`` counts the mandatory arguments from 0 and is -1 in the optional one.
    """
    limit = max(0, pos - MAX_ARGUMENT)
    braces = brackets = 0
    index = pos
    opener = -1
    optional = False
    while index > limit:
        index -= 1
        ch = source[index]
        if ch == "\n":
            if source[index - 1:index] == "\n":
                return None
            continue
        if ch not in "{}[]" or _escaped(source, index):
            continue
        if ch == "}":
            braces += 1
        elif ch == "{":
            if braces == 0:
                opener = index
                break
            braces -= 1
        elif ch == "]":
            brackets += 1
        elif brackets:
            brackets -= 1
        elif braces == 0:
            opener, optional = index, True
            break
    if opener < 0:
        return None

    mandatory = 0
    at = opener
    while True:
        before = at
        while before > limit and source[before - 1] in " \t":
            before -= 1
        previous = source[before - 1] if before > limit else ""
        if previous == "}" and not _escaped(source, before - 1):
            start = _match_back(source, before - 1, "{", "}", limit)
            if start < 0:
                return None
            at = start
            mandatory += 1
        elif previous == "]" and not _escaped(source, before - 1):
            start = _match_back(source, before - 1, "[", "]", limit)
            if start < 0:
                return None
            at = start
        else:
            if before != at and previous not in "}]":
                before = at          # spaces only count between two arguments
            at = before
            break
    owner = _OWNER_RE.search(source, max(limit, at - 64), at)
    if owner is None or _escaped(source, owner.start()):
        return None
    return owner.group(1), (-1 if optional else mandatory), opener + 1


# ── the note's own names ─────────────────────────────────────────────────

def _macro_item(name: str, info: dict, where: str = "") -> dict:
    nargs = info["nargs"]
    mandatory = nargs - 1 if info["optional"] and nargs else nargs
    signature = ("[#1]" if info["optional"] and nargs else "") + "".join(
        f"{{#{n}}}" for n in range(nargs - mandatory + 1, nargs + 1)
    )
    snippet = "\\" + name + "".join(f"{{${{{n}}}}}" for n in range(1, mandatory + 1))
    sample = "\\" + name + "".join("{" + letter + "}" for letter in "abcdefghi"[:mandatory])
    origin = where or f"Defined on line {info['line']}"
    item = {
        "label": "\\" + name, "kind": "macro", "mode": ANY, "rank": 8,
        "doc": f"{origin}." if not info.get("operator") else f"An operator. {origin}.",
        "preview": sample, "definition": info["body"][:MAX_CONTEXT], "line": info["line"],
    }
    if signature:
        item["detail"] = signature
    if mandatory:
        item["snippet"] = snippet
    return item


def _macro_items(scan: Scan, preamble: Scan | None) -> list[dict]:
    items = [_macro_item(name, info) for name, info in scan.macros.items()]
    if preamble is not None:
        items += [_macro_item(name, info, "Defined in the shared preamble")
                  for name, info in preamble.macros.items() if name not in scan.macros]
    return items


def _environment_items(scan: Scan, preamble: Scan | None, mode: str) -> list[dict]:
    items = []
    seen = set()
    for source_scan, where in ((scan, ""), (preamble, " in the shared preamble")):
        if source_scan is None:
            continue
        for name, info in source_scan.environments.items():
            if name in seen or name in ENVIRONMENT_INDEX:
                continue
            seen.add(name)
            nargs = info["nargs"]
            origin = where or " on line " + str(info["line"])
            item = {
                "label": name, "kind": "environment", "mode": ANY, "rank": 8, "body": f"\t${{{nargs + 1}}}",
                "doc": f"Defined{origin}.",
            }
            if nargs:
                item["args"] = "".join(f"{{${{{n}}}}}" for n in range(1, nargs + 1))
            items.append(item)
        if mode == MATH:
            continue
        for name, info in source_scan.theorems.items():
            if name in seen or name in ENVIRONMENT_INDEX:
                continue
            seen.add(name)
            title = info["title"] or name
            origin = where or " on line " + str(info["line"])
            items.append({
                "label": name, "kind": "theorem", "mode": TEXT, "rank": 8, "body": "\t${1}",
                "doc": f"{title}, defined{origin}.",
            })
    return items


def _label_context(scan: Scan, name: str, pos: int) -> dict:
    """What a label names, as far as the source tells: a formula or a few words."""
    source = scan.source
    stack = scan.stack_at(pos)
    for span in reversed(stack):
        if span.close_start is None:
            continue
        body = source[span.open_end:span.close_start]
        base = span.name.rstrip("*")
        if span.name in MATH_DISPLAYS:
            start, end = 0, len(body)
            if span is stack[-1]:
                # In a display of several rows the label names its own row.
                offset = pos - span.open_end
                last = 0
                for row in _ROW_RE.finditer(body):
                    if last <= offset <= row.start():
                        break
                    last = row.end()
                else:
                    row = None
                start, end = last, (row.start() if row is not None else len(body))
            tex = _LABEL_IN_TEX_RE.sub("", body[start:end]).strip()
            if span is stack[-1]:
                tex = tex.replace("&", " ").strip()
            return {"what": "equation", "tex": tex} if 0 < len(tex) <= MAX_CONTEXT else {"what": "equation"}
        if is_math_environment(span.name):
            continue
        text = _clean(body.replace(f"\\label{{{name}}}", " "))
        if base in BUILTIN_THEOREMS or base in scan.theorems:
            return {"what": "theorem", "text": text, "env": span.name}
        if base in ("figure", "table"):
            caption = _CAPTION_RE.search(body)
            if caption:
                text = _clean(_read_group(body, caption.end() - 1)[0])
            return {"what": base, "text": text}
        if base in ("enumerate", "itemize", "description"):
            item = body.rfind("\\item", 0, max(0, pos - span.open_end))
            following = body.find("\\item", item + 5)
            words = body[item + 5:following if following != -1 else len(body)]
            return {"what": "item", "text": _clean(words[:200].replace(f"\\label{{{name}}}", " "))}
        break
    heading = _HEADING_BEFORE_RE.search(source, max(0, pos - 300), pos)
    if heading:
        return {"what": "section", "text": _clean(heading.group(2))}
    return {"what": "", "text": _clean(source[max(0, pos - 60):pos].rsplit("\n", 1)[-1])}


_WHAT_TITLES = {"equation": "Equation", "figure": "Figure", "table": "Table", "section": "Section", "item": "Item"}


def _label_items(scan: Scan, tables: dict | None, prefer: str | None) -> list[dict]:
    known = (tables or {}).get("labels") or {}
    lines = scan.lines
    items = []
    for name, pos in scan.labels.items():
        context = _label_context(scan, name, pos)
        info = known.get(name)
        what = context["what"]
        if info and info.get("kind") not in (None, "document"):
            kind, number, title = info["kind"], info.get("num", ""), info.get("title", "")
            if kind == "equation":
                detail = f"({number})" if number else "equation"
            elif kind == "section":
                detail = f"\u00a7{number} {title}".strip() if number else title
            elif kind == "item":
                detail = f"item {number}"
            else:
                detail = f"{title or kind.capitalize()} {number}".strip()
            what = kind
        else:
            detail = _WHAT_TITLES.get(what, "") or (context.get("env", "").capitalize() if what == "theorem" else "")
        item = {
            "label": name, "kind": "label", "what": what, "line": lines.line(pos),
            "rank": 7 if prefer and what == prefer else 5,
        }
        if detail:
            item["detail"] = detail
        if context.get("tex"):
            item["tex"] = context["tex"]
        elif context.get("text") and context["text"] != detail:
            item["text"] = context["text"]
        items.append(item)
    return items


def _cite_items(scan: Scan) -> list[dict]:
    source = scan.source
    items = []
    for key, pos in scan.bibitems.items():
        end = len(source)
        for stop in ("\\bibitem", "\\end{thebibliography}"):
            found = source.find(stop, pos)
            if found != -1:
                end = min(end, found)
        item = {"label": key, "kind": "cite", "rank": 5, "line": scan.lines.line(pos)}
        text = _clean(source[pos:end], 200)
        if text:
            item["text"] = text
        items.append(item)
    return items


def _used(scan: Scan) -> dict[str, int]:
    counts = Counter(_COMMAND_RE.findall(scan.source))
    for name in ("begin", "end"):
        counts.pop(name, None)
    return dict(counts.most_common(MAX_USED))


def _preamble(options: dict) -> Scan | None:
    """The shared preamble, scanned like a note: its definitions count as the note's own."""
    text = options.get("preamble")
    return Scan(text) if isinstance(text, str) and text.strip() else None


# ── complete ─────────────────────────────────────────────────────────────

def complete(source: str, pos: int, options: dict | None = None, tables: dict | None = None,
             editor_offsets: bool = False) -> dict | None:
    """Suggestions for ``pos`` (an index into ``source``), or None where nothing can be completed.

    ``options``: ``explicit`` (the user asked for the list, so offer commands
    even before a backslash is typed) and ``preamble`` (the shared preamble,
    whose definitions count as the note's own).
    ``tables``: the tables of the last compilation, for the numbers of labels.
    With ``editor_offsets``, ``pos`` and the answer's range count UTF-16 code
    units, as the editor does.
    """
    scan = Scan(source)
    if editor_offsets:
        pos = scan.lines.from_editor(pos)
    answer = _complete(scan, max(0, min(len(source), pos)), options or {}, tables)
    if answer is not None and editor_offsets:
        answer["from"] = scan.lines.to_editor(answer["from"])
        answer["to"] = scan.lines.to_editor(answer["to"])
    return answer


def _complete(scan: Scan, pos: int, options: dict, tables: dict | None) -> dict | None:
    source = scan.source
    if scan.skipped(pos):
        return None
    line_start = source.rfind("\n", 0, pos) + 1
    before = source[line_start:pos]
    preamble = _preamble(options)

    argument = argument_at(source, pos)
    if argument is not None:
        command, index, value_start = argument
        kind = ARGUMENTS.get((command, index))
        if kind is not None:
            answer = _complete_value(scan, preamble, tables, pos, command, kind, value_start)
            if answer is not None:
                return answer

    word = _WORD_RE.search(before)
    if word is not None and not _escaped(source, pos - len(word.group())):
        start = pos - len(word.group())
        mode = mode_at(scan, start)
        answer = {"from": start, "to": pos, "context": "command", "mode": mode,
                  "items": _macro_items(scan, preamble), "used": _used(scan)}
        owner = _OWNER_RE.search(source, max(0, start - 16), start)
        if owner is not None and owner.group(1) in DELIMITER_COMMANDS and mode != TEXT:
            answer["only"] = DELIMITER_KIND
            answer["items"] = []
        return answer

    if options.get("explicit"):
        start = pos - len(_LETTERS_RE.search(before).group())
        return {"from": start, "to": pos, "context": "command", "mode": mode_at(scan, start),
                "items": _macro_items(scan, preamble), "used": _used(scan)}
    return None


def _complete_value(scan: Scan, preamble: Scan | None, tables: dict | None, pos: int, command: str, kind: str,
                    value_start: int) -> dict | None:
    source = scan.source
    value = source[value_start:pos]
    start = value_start
    if kind == "graphics":
        # In [width=0.5\linewidth, scale=...] a key is completed, or the length after width=.
        length = _KEY_VALUE_RE.search(value)
        key = _KEY_RE.search(value)
        if length is not None:
            kind, value = "length", length.group(1)
        elif key is not None:
            start = pos - len(key.group(1))
        else:
            return None
    if kind == "length":
        tail = _LENGTH_RE.search(value)
        if tail is None:
            return None
        start = pos - len(tail.group())
    elif kind != "graphics":
        if kind in _MULTI_VALUE and "," in value:
            start = value_start + value.rfind(",") + 1
        while start < pos and source[start] in " \t":
            start += 1
        if not _VALUE_OK.match(source[start:pos]):
            return None
    answer: dict = {"from": start, "to": pos, "items": []}

    if kind == "environment":
        begin = source.rfind("\\begin", 0, value_start)
        mode = mode_at(scan, begin if begin != -1 else value_start)
        answer.update(context="environment", mode=mode, items=_environment_items(scan, preamble, mode))
    elif kind == "end":
        # Innermost first; those that still lack their \end before those that have one.
        opened = list(reversed(scan.stack_at(max(0, source.rfind("\\end", 0, value_start)))))
        items = []
        for group, rank in (([s for s in opened if not s.closed], 9), ([s for s in opened if s.closed], 3)):
            for depth, span in enumerate(group):
                items.append({
                    "label": span.name, "kind": "environment", "rank": max(1, rank - depth),
                    "doc": f"Closes \\begin{{{span.name}}} of line {scan.lines.line(span.start)}.",
                })
        answer.update(context="end", mode=TEXT, items=items)
    elif kind == "ref":
        prefer = _REF_KINDS.get(command)
        answer.update(context="ref", mode=TEXT, items=_label_items(scan, tables, prefer))
    elif kind == "cite":
        answer.update(context="cite", mode=TEXT, items=_cite_items(scan))
    else:
        answer.update(context="value", mode=TEXT, set=kind)
        if kind == "label":
            if ":" in source[start:pos]:
                return None
            span = scan.innermost(value_start)
            prefix = LABEL_PREFIXES.get(span.name.rstrip("*")) if span is not None else None
            if prefix is None:
                heading = _HEADING_BEFORE_RE.search(source, max(0, value_start - 300), source.rfind("\\label", 0, value_start))
                prefix = LABEL_PREFIXES.get(heading.group(1)) if heading else None
            if prefix:
                answer["prefer"] = prefix
        elif kind == "counter":
            names = dict(scan.theorems)
            if preamble is not None:
                names.update(preamble.theorems)
            answer["items"] = [{"label": name, "kind": "value", "rank": 5, "doc": f"The numbers of {info['title'] or name}."}
                               for name, info in names.items()]
    return answer


# ── describe ─────────────────────────────────────────────────────────────

def _signatures(entries: list) -> str:
    return "  \u00b7  ".join("\\" + entry.name + entry.detail for entry in entries)


def describe(source: str, pos: int, options: dict | None = None, tables: dict | None = None,
             editor_offsets: bool = False) -> dict | None:
    """What is at ``pos``: a command, an environment, a label or a key. None for plain text."""
    scan = Scan(source)
    if editor_offsets:
        pos = scan.lines.from_editor(pos)
    answer = _describe(scan, max(0, min(len(source), pos)), options or {}, tables)
    if answer is not None and editor_offsets:
        answer["from"] = scan.lines.to_editor(answer["from"])
        answer["to"] = scan.lines.to_editor(answer["to"])
    return answer


def _describe(scan: Scan, pos: int, options: dict, tables: dict | None) -> dict | None:
    source = scan.source
    if scan.skipped(pos):
        return None
    line_start = source.rfind("\n", 0, pos) + 1
    line_end = source.find("\n", pos)
    line_end = len(source) if line_end == -1 else line_end
    preamble = _preamble(options)

    for match in _COMMAND_AT_RE.finditer(source, line_start, line_end):
        if match.start() <= pos <= match.end() and not _escaped(source, match.start()):
            name = match.group(1)
            if name in ("begin", "end"):
                group, end = _read_group(source, match.end(), 80)
                answer = _describe_environment(scan, preamble, group.strip(), match.start(), end)
                if answer is not None:
                    return answer
            return _describe_command(scan, preamble, match, name)

    argument = argument_at(source, pos)
    if argument is None:
        return None
    command, index, value_start = argument
    kind = ARGUMENTS.get((command, index))
    closing = source.find("}", pos, line_end)
    if kind is None or closing == -1:
        return None
    value = source[value_start:closing]
    start = value_start
    if kind in _MULTI_VALUE:
        left = source.rfind(",", value_start, pos)
        right = source.find(",", pos, closing)
        start = left + 1 if left != -1 else value_start
        closing = right if right != -1 else closing
        value = source[start:closing]
    name = value.strip()
    start += len(value) - len(value.lstrip())
    end = start + len(name)
    if not name:
        return None
    if kind in ("environment", "end"):
        return _describe_environment(scan, preamble, name, start, end)
    if kind == "ref":
        for item in _label_items(scan, tables, None):
            if item["label"] == name:
                title = item.get("detail") or "Label"
                answer = {"from": start, "to": end, "kind": "label", "title": title,
                          "doc": f"Labelled {name} on line {item['line']}.", "line": item["line"]}
                if item.get("tex"):
                    answer["preview"] = item["tex"]
                    answer["display"] = True
                elif item.get("text"):
                    answer["text"] = item["text"]
                return answer
        return {"from": start, "to": end, "kind": "label", "title": "Unknown label",
                "doc": f"Nothing in this note is labelled {name}."}
    if kind == "cite":
        for item in _cite_items(scan):
            if item["label"] == name:
                return {"from": start, "to": end, "kind": "cite", "title": f"[{name}]", "doc": item.get("text", ""),
                        "line": item["line"]}
        return {"from": start, "to": end, "kind": "cite", "title": "Unknown key",
                "doc": f"The bibliography of this note has no \\bibitem{{{name}}}."}
    return None


def _describe_command(scan: Scan, preamble: Scan | None, match: re.Match, name: str) -> dict | None:
    source = scan.source
    answer: dict = {"from": match.start(), "to": match.end(), "kind": "command"}
    for where, origin in ((scan, None), (preamble, "the shared preamble")):
        if where is not None and name in where.macros:
            info = where.macros[name]
            item = _macro_item(name, info, f"Defined in {origin}" if origin else "")
            answer.update(kind="macro", title=item["label"] + item.get("detail", ""), doc=item["doc"],
                          definition=item["definition"], preview=item["preview"])
            if origin is None:
                answer["line"] = info["line"]
            return answer
    starred = name + "*" if source.startswith("*", match.start() + len(name) + 1) else None
    entries = (_BY_NAME.get(starred) if starred else None) or _BY_NAME.get(name)
    if not entries:
        return None
    mode = mode_at(scan, match.start())
    fitting = [entry for entry in entries if entry.mode == mode or entry.mode == ANY or mode == ANY] or entries
    fitting.sort(key=lambda entry: bool(entry.detail) and entry.kind == "bigop")   # \sum before \sum_{i=1}^{n}
    first = fitting[0]
    answer.update(kind=first.kind, title=_signatures(fitting), doc=first.doc + ".")
    if first.preview:
        answer["preview"] = first.preview
    if first.package:
        answer["pkg"] = first.package
    return answer


def _describe_environment(scan: Scan, preamble: Scan | None, name: str, start: int, end: int) -> dict | None:
    if not name:
        return None
    answer: dict = {"from": start, "to": end, "kind": "environment", "title": f"\\begin{{{name}}} \u2026 \\end{{{name}}}"}
    for where, origin in ((scan, None), (preamble, "the shared preamble")):
        if where is None:
            continue
        if name in where.theorems:
            info = where.theorems[name]
            answer["doc"] = f"{info['title'] or name}: a theorem-like environment defined " + (
                f"in {origin}." if origin else f"on line {info['line']}.")
            return answer
        if name in where.environments:
            answer["doc"] = "An environment defined " + (f"in {origin}." if origin else f"on line {where.environments[name]['line']}.")
            return answer
    entry = ENVIRONMENT_INDEX.get(name)
    if entry is None:
        return None
    answer["doc"] = entry.doc + "."
    if entry.preview:
        answer["preview"] = entry.preview
        answer["display"] = True
    if entry.package:
        answer["pkg"] = entry.package
    return answer
