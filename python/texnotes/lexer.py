"""Tokenizer for LaTeX source.

One compiled regular expression splits the source into flat tokens; each token
is a tuple ``(kind, text, pos)`` where ``pos`` is the character offset in the
source. Three decisions are made here so the parser never has to:

* **Comments** are dropped. A comment swallows the line break that ends it
  (``foo% note\\nbar`` reads ``foobar``) but not a following blank line.
* **Paragraph breaks** (a blank line) are a token of their own, distinct from
  ordinary whitespace.
* **Verbatim text** (``\\verb|...|``, verbatim-like environments and the address
  of ``\\url`` / ``\\href``) is captured whole, because nothing inside it may be
  tokenized as LaTeX.
"""

from __future__ import annotations

import re
from bisect import bisect_left, bisect_right

# Token kinds (small ints: they are compared millions of times).
(
    TEXT, WS, PAR, CMD, CSYM, LBRACE, RBRACE, LBRACK, RBRACK,
    MATH, DMATH, AMP, TILDE, SUP, SUB, HASH, STAR, VERB, VERBENV, EOF,
) = range(20)

#: Not produced by the tokenizer: the parser overwrites the ``]`` that closes
#: an optional argument with this kind, so nested parsing cannot run past it.
ENDOPT = 20

KIND_NAMES = (
    "text", "ws", "par", "cmd", "csym", "lbrace", "rbrace", "lbrack", "rbrack",
    "math", "dmath", "amp", "tilde", "sup", "sub", "hash", "star", "verb", "verbenv", "eof",
    "endopt",
)

#: Environments whose body is taken verbatim.
VERBATIM_ENVS = ("verbatim*", "verbatim", "Verbatim", "lstlisting", "minted", "comment")

_SPACE = r"[^\S\n]"  # any whitespace except a newline

_TOKEN_RE = re.compile(
    r"(?P<verbenv>\\begin\{(?P<_vn>" + "|".join(re.escape(e) for e in VERBATIM_ENVS) + r")\}.*?\\end\{(?P=_vn)\})"
    r"|(?P<verb>\\verb\*?(?P<_vd>[^a-zA-Z\s*])[^\n]*?(?P=_vd))"
    r"|(?P<url>(?:(?<=\\url)|(?<=\\href)|(?<=\\nolinkurl))\{[^{}\n]*\})"
    r"|(?P<comment>%[^\n]*)"
    r"|(?P<par>" + _SPACE + r"*\n(?:" + _SPACE + r"*\n)+" + _SPACE + r"*)"
    r"|(?P<ws>" + _SPACE + r"*\n" + _SPACE + r"*|" + _SPACE + r"+)"
    r"|(?P<cmd>\\[a-zA-Z@]+)"
    r"|(?P<csym>\\[^a-zA-Z@]|\\)"
    r"|(?P<dmath>\$\$)"
    r"|(?P<math>\$)"
    r"|(?P<lbrace>\{)|(?P<rbrace>\})|(?P<lbrack>\[)|(?P<rbrack>\])"
    r"|(?P<amp>&)|(?P<tilde>~)|(?P<sup>\^)|(?P<sub>_)|(?P<hash>\#)|(?P<star>\*)"
    r"|(?P<text>[^\\%${}\[\]&~^_#*\s]+)",
    re.S,
)

_KIND_OF = {
    "verbenv": VERBENV, "verb": VERB, "par": PAR, "ws": WS, "cmd": CMD, "csym": CSYM,
    "dmath": DMATH, "math": MATH, "lbrace": LBRACE, "rbrace": RBRACE, "lbrack": LBRACK,
    "rbrack": RBRACK, "amp": AMP, "tilde": TILDE, "sup": SUP, "sub": SUB, "hash": HASH,
    "star": STAR, "text": TEXT,
}

_VERBENV_RE = re.compile(r"\\begin\{([^}]*)\}(.*)\\end\{[^}]*\}\Z", re.S)


def tokenize(source: str, base: int | None = None) -> list[tuple[int, str, int]]:
    """Split ``source`` into tokens, ending with a single EOF token.

    With ``base`` given, every token reports that position instead of its own:
    used for macro expansions, whose tokens all belong to the call site.
    """
    tokens: list[tuple[int, str, int]] = []
    append = tokens.append
    kind_of = _KIND_OF
    after_comment = False
    for match in _TOKEN_RE.finditer(source):
        group = match.lastgroup
        if group == "comment":
            after_comment = True
            continue
        text = match.group()
        if group == "url":
            # The address of \url / \href is literal text: it may contain % # & _ ~.
            start = match.start() if base is None else base
            append((LBRACE, "{", start))
            append((TEXT, text[1:-1], start if base is not None else start + 1))
            append((RBRACE, "}", start if base is not None else match.end() - 1))
            after_comment = False
            continue
        if after_comment:
            after_comment = False
            # The comment ate its own line break; a blank line still counts.
            if group == "ws" and "\n" in text:
                continue
        append((kind_of[group], text, match.start() if base is None else base))
    append((EOF, "", len(source) if base is None else base))
    return tokens


def split_verbatim_env(text: str) -> tuple[str, str]:
    """``\\begin{verbatim}body\\end{verbatim}`` -> ``("verbatim", "body")``."""
    match = _VERBENV_RE.match(text)
    if not match:
        return "verbatim", text
    name, body = match.group(1), match.group(2)
    if body.startswith("\n"):
        body = body[1:]
    return name, body.rstrip(" \t").removesuffix("\n")


def split_verb(text: str) -> str:
    """``\\verb|x y|`` -> ``"x y"``."""
    body = text[5:]
    if body.startswith("*"):
        body = body[1:]
    return body[1:-1]


class LineIndex:
    """Offset -> (line, column), both 1-based, by binary search.

    It also converts between the engine's offsets (characters) and the
    editor's (UTF-16 code units). The two only differ after a character
    outside the Basic Multilingual Plane, such as an emoji or a 𝔽.
    """

    def __init__(self, source: str) -> None:
        starts = [0]
        find = source.find
        pos = find("\n")
        while pos != -1:
            starts.append(pos + 1)
            pos = find("\n", pos + 1)
        self.starts = starts
        self.length = len(source)
        self.astral: list[int] | None = None
        if not source.isascii() and max(source) > "\uffff":
            self.astral = [i for i, ch in enumerate(source) if ch > "\uffff"]
            self._astral16 = [pos + index for index, pos in enumerate(self.astral)]

    def to_editor(self, offset: int) -> int:
        """Engine offset -> editor offset."""
        if self.astral is None:
            return offset
        return offset + bisect_left(self.astral, offset)

    def from_editor(self, offset: int) -> int:
        """Editor offset -> engine offset."""
        if self.astral is None:
            return offset
        return offset - bisect_left(self._astral16, offset)

    def line(self, offset: int) -> int:
        return bisect_right(self.starts, max(0, min(offset, self.length)))

    def locate(self, offset: int) -> tuple[int, int]:
        offset = max(0, min(offset, self.length))
        line = self.line(offset)
        return line, offset - self.starts[line - 1] + 1
