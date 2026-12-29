"""Recursive-descent parser: LaTeX tokens -> document tree.

The parser works directly on a mutable token list. User macros and
environments are expanded by *splicing* their replacement tokens into that
list, exactly as TeX does, so definitions that open a group or an environment
in one place and close it in another just work.

Design rules that keep live editing pleasant:

* The parser never raises on bad input. Every problem becomes a diagnostic
  with a source range, and parsing carries on.
* Damage is contained. An unclosed ``$`` or ``{`` affects one paragraph; an
  unclosed formula environment ends at the next blank line; an unclosed
  theorem, proof, list, table or float ends at the next section heading.
* Math is not interpreted here. A formula is captured as text for the math
  renderer; only ``\\label``, ``\\tag``, ``\\ref`` and row structure (needed
  for numbering) are read.
"""

from __future__ import annotations

import re

from .lang import (
    DIRECTION_OF, NAME_COMMANDS, hebrew_letters, language_named, letters, main_language_of, mentions_direction,
    tag_named, to_hebrew,
)
from .lexer import (
    AMP, CMD, CSYM, DMATH, ENDOPT, EOF, HASH, LBRACE, LBRACK, MATH, PAR, RBRACE, RBRACK,
    STAR, SUB, SUP, TEXT, TILDE, VERB, VERBENV, WS, split_verb, split_verbatim_env, tokenize,
)
from .state import (
    PROOF_LIKE, SECTION_LEVELS, Node, State, Theorem, UserEnv, anchor_slug, expansion, plain_text, theorem_kind,
    to_alpha, to_roman,
)
from .textdata import (
    ACCENTS, CONTROL_SYMBOLS, TEXT_SYMBOLS, apply_accent, css_length, resolve_color,
    safe_image_src, safe_url, typeset_text,
)

# Stop conditions for the inline / block loops (bit flags).
S_PAR = 1      # a paragraph break ends the run
S_BLOCK = 2    # a block-level construct ends the run
S_RBRACE = 4   # an unmatched } ends the run
S_ITEM = 8     # \item ends the run
S_CELL = 16    # & and \\ end the run (table cell)

MAX_DEPTH = 40
MAX_EXPANSIONS = 100000      # macro expansions in one note
MAX_EXPANDED_CHARS = 2000000 # ...and the text they may produce together
MAX_EXPANSION_DEPTH = 200    # expansions inside expansions: deeper is a recursive definition
#: Sectioning commands up to this level end an unclosed "strict" environment.
SECTION_BREAK_LEVEL = 3

#: Display environments handled as math (base name, without the star).
MATH_ENVS = {
    "equation", "align", "gather", "multline", "alignat", "flalign", "eqnarray",
    "displaymath", "math", "xalignat", "xxalignat",
}
NUMBERED_ENVS = {"equation", "align", "gather", "multline", "alignat", "flalign", "eqnarray", "xalignat"}
MULTIROW_ENVS = {"align", "gather", "multline", "alignat", "flalign", "eqnarray", "xalignat", "xxalignat"}
#: What the math renderer is asked to typeset for each of them.
RENDER_ENV = {
    "align": "align*", "flalign": "align*", "eqnarray": "align*", "xalignat": "align*",
    "xxalignat": "align*", "gather": "gather*", "multline": "gather*", "alignat": "alignat*",
}
#: Environments that only make sense inside math; met in text, they are
#: typeset as a display formula with a warning.
INNER_MATH_ENVS = {
    "aligned", "alignedat", "gathered", "split", "cases", "dcases", "rcases", "drcases",
    "matrix", "pmatrix", "bmatrix", "Bmatrix", "vmatrix", "Vmatrix", "smallmatrix",
    "array", "subarray", "CD",
}
#: Picture-drawing environments: not typeset, shown as source.
UNSUPPORTED_ENVS = {
    "tikzpicture", "tikzcd", "pspicture", "picture", "axis", "circuitikz", "forest",
    "algorithmic", "algorithm2e", "asy", "pgfpicture", "chemfig", "tabbing",
}
LIST_KINDS = {
    "itemize": "ul", "enumerate": "ol", "description": "dl", "compactitem": "ul",
    "compactenum": "ol", "inparaenum": "ol", "enumerate*": "ol", "itemize*": "ul",
    "tasks": "ol", "checklist": "ul",
}
TABULAR_ENVS = {"tabular", "tabular*", "tabularx", "longtable", "tabulary", "array*"}
FLOAT_ENVS = {"figure", "table", "figure*", "table*", "wrapfigure", "subfigure", "subtable", "sidewaysfigure"}
#: Plain containers: name -> argument spec to discard ('o' optional, 'm' mandatory).
CONTAINER_ENVS = {
    "quote": "", "quotation": "", "verse": "", "center": "", "flushleft": "", "flushright": "",
    "abstract": "", "minipage": "ooom", "multicols": "m", "spacing": "m", "titlepage": "", "demo": "",
    "appendices": "", "framed": "", "mdframed": "o", "tcolorbox": "o", "columns": "o",
    "column": "m", "adjustbox": "m", "small": "", "large": "", "footnotesize": "",
    "subequations": "", "samepage": "", "sloppypar": "", "landscape": "", "singlespace": "",
    "doublespace": "", "onehalfspace": "", "frame": "o", "block": "", "alertblock": "",
    "exampleblock": "", "displayquote": "", "leftbar": "", "shaded": "", "boxedminipage": "om",
}
TITLED_CONTAINERS = {"frame", "block", "alertblock", "exampleblock"}
#: Environments that say how what is in them is written, and in which language
#: (polyglossia also has one for every language, by its name: ``\begin{hebrew}``).
DIRECTION_ENVS = {"otherlanguage": None, "RTL": "rtl", "LTR": "ltr"}

REF_COMMANDS = {"ref", "eqref", "pageref", "autoref", "cref", "Cref", "nameref", "vref"}
TABLE_RULES = {"hline", "toprule", "midrule", "bottomrule", "cline", "cmidrule", "hhline", "specialrule", "addlinespace"}
ITEMIZE_BULLETS = ("•", "–", "∗", "·")
ENUM_DEFAULTS = (("decimal", "", "."), ("alpha", "(", ")"), ("roman", "", "."), ("Alpha", "", "."))

STYLE_COMMANDS = {
    "textbf": "b", "textit": "i", "emph": "em", "textsl": "i", "textsc": "sc", "texttt": "tt",
    "textsf": "sf", "textrm": "rm", "textup": "up", "textmd": "md", "textnormal": "normal",
    "underline": "u", "uline": "u", "sout": "s", "st": "s", "textsuperscript": "sup",
    "textsubscript": "sub", "mbox": "nowrap", "hbox": "nowrap", "makebox": "nowrap",
    "text": "plain", "fbox": "fbox", "framebox": "fbox", "enquote": "quote",
    "textquote": "quote", "hl": "mark", "textmark": "mark", "alert": "alert", "term": "em",
    "underbar": "u", "textbfit": "bi", "centerline": "centerline",
}
DECLARATIONS = {
    "bfseries": "b", "bf": "b", "itshape": "i", "it": "i", "em": "em", "slshape": "i",
    "sl": "i", "scshape": "sc", "sc": "sc", "ttfamily": "tt", "tt": "tt", "sffamily": "sf",
    "sf": "sf", "rmfamily": "rm", "rm": "rm", "upshape": "up", "mdseries": "md",
    "normalfont": "normal",
}
SIZE_COMMANDS = ("tiny", "scriptsize", "footnotesize", "small", "normalsize", "large", "Large", "LARGE", "huge", "Huge")

#: Commands that produce nothing in a note: name -> arguments to discard.
NOOP_COMMANDS = {
    "pagestyle": "m", "thispagestyle": "m", "setlength": "mm", "addtolength": "mm",
    "geometry": "m", "hypersetup": "m", "bibliographystyle": "m", "bibliography": "m",
    "graphicspath": "m", "pagenumbering": "m", "linespread": "m", "allowdisplaybreaks": "o",
    "makeatletter": "", "makeatother": "", "frontmatter": "", "mainmatter": "",
    "backmatter": "", "sloppy": "", "fussy": "", "raggedbottom": "", "flushbottom": "",
    "protect": "", "relax": "", "nopagebreak": "o", "nolinebreak": "o", "hyphenation": "m",
    "index": "m", "glossary": "m", "nocite": "m", "vfill": "",
    "null": "", "strut": "", "leavevmode": "", "listoffigures": "", "listoftables": "",
    "printindex": "", "onehalfspacing": "", "doublespacing": "", "singlespacing": "",
    "setstretch": "m", "captionsetup": "om", "definecolor": "mmm", "DeclareGraphicsExtensions": "m",
    "newcounter": "mo", "newlength": "m", "setmainfont": "om", "usetikzlibrary": "m",
    "pgfplotsset": "m", "tikzset": "m", "lstset": "m", "usemintedstyle": "m",
    "addbibresource": "om", "printbibliography": "o", "IfFileExists": "mmm",
    "PassOptionsToPackage": "mm", "RequirePackage": "om", "ProvidesPackage": "mo",
    "NeedsTeXFormat": "mo", "AtBeginDocument": "m", "phantomsection": "", "addcontentsline": "mmm",
    "markboth": "mm", "markright": "m", "enlargethispage": "m", "vskip": "", "hskip": "",
    "penalty": "", "noalign": "", "smallbreak": "", "medbreak": "", "bigbreak": "",
    "goodbreak": "", "allowbreak": "", "nobreak": "", "normalsize": "", "displaystyle": "",
    "textstyle": "", "scriptstyle": "", "limits": "", "nolimits": "", "ignorespaces": "",
    "unskip": "", "xspace": "", 
    "interfootnotelinepenalty": "", "frenchspacing": "", "nonfrenchspacing": "", "obeylines": "",
    "raggedcolumns": "", "columnbreak": "", "justifying": "", "setbeamertemplate": "mom",
    "usetheme": "om", "usecolortheme": "om", "institute": "m", "subtitle": "m",
    "keywords": "m", "email": "m", "address": "m", "affiliation": "m", "thanks": "m",
    "lstinputlisting": "om", "inputminted": "omm",
    "newcolumntype": "mom", 
    # fonts and languages of polyglossia, babel and fontspec: the page has its own
    "setotherlanguage": "om", "setotherlanguages": "om", "newfontfamily": "mom", "setsansfont": "om",
    "setmonofont": "om", "defaultfontfeatures": "om", "babelprovide": "om", "babelfont": "omom",
    "babeltags": "m", "hebrewfont": "", "englishfont": "", "arabicfont": "", "setTransdigits": "m",
}

_LENGTH_HINT = re.compile(r"^\s*-?\d*\.?\d+\s*(pt|em|ex|cm|mm|in|bp|pc|sp|mu|\\\w+)\s*$")
_INT_RE = re.compile(r"-?\d+")


def group_raw(tokens: list, j: int) -> tuple[str | None, int]:
    """Text of the ``{...}`` group at ``tokens[j]`` (after spaces) and the index after it."""
    n = len(tokens)
    while j < n and tokens[j][0] == WS:
        j += 1
    if j >= n or tokens[j][0] != LBRACE:
        return None, j
    depth = 0
    k = j
    while k < n:
        kind = tokens[k][0]
        if kind == LBRACE:
            depth += 1
        elif kind == RBRACE:
            depth -= 1
            if depth == 0:
                return "".join(t[1] for t in tokens[j + 1:k]), k + 1
        elif kind == EOF:
            break
        k += 1
    return None, j


def read_args_from(tokens: list, j: int, nargs: int, default: str) -> tuple[list[str], int]:
    """Arguments of a macro with an optional first argument, read from a plain token list.

    Used inside formulas, which are never parsed token by token. Returns the
    arguments and the index after the last one.
    """
    n = len(tokens)
    args: list[str] = []
    k = j
    while k < n and tokens[k][0] == WS:
        k += 1
    close = -1
    if k < n and tokens[k][0] == LBRACK:
        depth = 0
        m = k + 1
        while m < n:
            kind = tokens[m][0]
            if kind == LBRACE:
                depth += 1
            elif kind == RBRACE:
                depth -= 1
            elif kind == RBRACK and depth == 0:
                close = m
                break
            m += 1
    if close >= 0:
        args.append("".join(t[1] for t in tokens[k + 1:close]))
        j = close + 1
    else:
        args.append(default)
    for _ in range(nargs - 1):
        raw, after = group_raw(tokens, j)
        if raw is not None:
            args.append(raw)
            j = after
            continue
        k = j
        while k < n and tokens[k][0] == WS:
            k += 1
        if k >= n:
            args.append("")
            continue
        kind, text, pos = tokens[k]
        if kind == TEXT and len(text) > 1:  # \pd xy: the argument is the single character x
            tokens[k] = (TEXT, text[1:], pos)
            args.append(text[0])
            j = k
        else:
            args.append(text)
            j = k + 1
    return args, j


#: Commands whose arguments are names, keys, lengths and code, not words of the
#: note: name -> how many arguments to pass over (with the optional ones before each).
NOT_WORDS = {
    "label": 1, "bibitem": 1, "usepackage": 1, "documentclass": 1, "RequirePackage": 1,
    "includegraphics": 1, "url": 1, "nolinkurl": 1, "href": 1, "color": 1, "textcolor": 1,
    "colorbox": 1, "fcolorbox": 2, "hspace": 1, "vspace": 1, "rule": 2, "ensuremath": 1,
    "newtheorem": 1, "theoremstyle": 1, "numberwithin": 2, "setcounter": 2, "addtocounter": 2,
    "stepcounter": 1, "refstepcounter": 1, "multicolumn": 2, "multirow": 2, "input": 1, "include": 1,
    "subfile": 1, "import": 2, "newcommand": 2, "renewcommand": 2, "providecommand": 2,
    "DeclareRobustCommand": 2, "newenvironment": 3, "renewenvironment": 3, "DeclareMathOperator": 2,
    "DeclarePairedDelimiter": 3, "DeclarePairedDelimiterX": 4, "def": 2, "gdef": 2, "edef": 2, "xdef": 2,
    "let": 2, "selectlanguage": 1, "foreignlanguage": 1, "setmainlanguage": 1, "setdefaultlanguage": 1,
    "cite": 1, "citep": 1, "citet": 1, "citeauthor": 1, "citeyear": 1, "parencite": 1, "textcite": 1,
    "autocite": 1, "footcite": 1,
}
NOT_WORDS.update({name: 1 for name in REF_COMMANDS})
NOT_WORDS.update({name: spec.count("m") for name, spec in NOOP_COMMANDS.items() if "m" in spec})
#: The same for what follows the name of an environment.
ENV_NOT_WORDS = {name: spec.count("m") for name, spec in CONTAINER_ENVS.items() if "m" in spec}
ENV_NOT_WORDS.update({name: 1 for name in TABULAR_ENVS})
ENV_NOT_WORDS.update({"tabular*": 2, "tabularx": 2, "tabulary": 2, "thebibliography": 1, "otherlanguage": 1,
                      "wrapfigure": 2, "subfigure": 1, "subtable": 1})


def closing_braces(tokens: list) -> dict[int, int]:
    """Where every ``{`` that is closed is closed: its index -> the index of its ``}``.

    One pass over the note, however many groups are left open. Asking group
    after group would read to the end of the note for each one that is.
    """
    closes: dict[int, int] = {}
    open_at: list[int] = []
    for index, token in enumerate(tokens):
        kind = token[0]
        if kind == LBRACE:
            open_at.append(index)
        elif kind == RBRACE and open_at:
            closes[open_at.pop()] = index
    return closes


#: The name of an environment is a word or two: a longer group is not read for one.
NAME_TOKENS = 12


def pass_arguments(tokens: list, i: int, count: int, closes: dict[int, int], stuck: list[int]) -> int:
    """The index after ``count`` arguments at ``tokens[i]``, and the optional ones around them.

    ``closes`` is closing_braces(tokens). ``stuck[0]`` is how far the note has
    been read for a ``]`` that was not there: nothing before it is read again.
    """
    n = len(tokens)
    while True:
        while i < n and tokens[i][0] in (WS, STAR):
            i += 1
        if i < n and tokens[i][0] == LBRACK and i >= stuck[0]:
            j = i + 1  # an optional argument ends with its paragraph at the latest
            while j < n and tokens[j][0] not in (RBRACK, PAR, EOF):
                j += 1
            if j < n and tokens[j][0] == RBRACK:
                i = j + 1
                continue
            stuck[0] = j
        if count <= 0 or i >= n:
            return i
        count -= 1
        kind = tokens[i][0]
        if kind == LBRACE:
            end = closes.get(i)
            if end is None:
                return i + 1
            i = end + 1
        elif kind == CMD:
            i += 1  # \newcommand\name{...}: the name stands without braces
            while i < n and tokens[i][0] in (HASH, TEXT) and count:  # \def\name#1#2{...}
                if tokens[i][0] == TEXT and not tokens[i][1].isdigit():
                    break
                i += 1
        else:
            return i


def measure_words(tokens: list) -> tuple[int, int, int]:
    """The letters of a note's own words: (written right to left, of them Hebrew, written left to right).

    Counted on the tokens, before anything is parsed, because the language
    has to be known first: it names the theorems as they are met. Formulas,
    verbatim text and arguments that are names, keys or lengths are not words.

    Every token is read once, also in a note that closes nothing it opens.
    """
    words: list[str] = []
    n = len(tokens)
    closes = closing_braces(tokens)
    stuck = [0]

    def name_after(j: int) -> tuple[str | None, int]:
        """The name in the ``{...}`` at ``tokens[j]`` and the index after it; None where nothing is closed."""
        while j < n and tokens[j][0] == WS:
            j += 1
        end = closes.get(j)
        if end is None:
            return None, j
        return ("".join(t[1] for t in tokens[j + 1:end]) if end - j <= NAME_TOKENS else ""), end + 1

    i = 0
    closing: tuple | None = None  # (kind, text) of the token that ends the formula we are in
    while i < n:
        kind, text, _pos = tokens[i]
        i += 1
        if closing is not None:
            if kind == PAR:
                closing = None  # a formula that is never closed ends with its paragraph
            elif kind == closing[0] and (closing[1] is None or text == closing[1]):
                if kind != CMD:
                    closing = None
                else:
                    raw, after = name_after(i)
                    if raw is not None and raw.strip() == closing[2]:
                        closing = None
                        i = after
            continue
        if kind == TEXT:
            words.append(text)
        elif kind == MATH or kind == DMATH:
            closing = (kind, None)
        elif kind == CSYM:
            if text == "\\(":
                closing = (CSYM, "\\)")
            elif text == "\\[":
                closing = (CSYM, "\\]")
        elif kind == CMD:
            name = text[1:]
            if name == "begin" or name == "end":
                raw, after = name_after(i)
                env = (raw or "").strip()
                if name == "end" and env == "document":
                    break
                i = after if raw is not None else i
                if name == "begin":
                    base = env[:-1] if env.endswith("*") else env
                    if base in MATH_ENVS or base in INNER_MATH_ENVS:
                        closing = (CMD, "\\end", env)
                    else:
                        i = pass_arguments(tokens, i, ENV_NOT_WORDS.get(env, 0), closes, stuck)
            else:
                count = NOT_WORDS.get(name)
                if count:
                    i = pass_arguments(tokens, i, count, closes, stuck)
    text = " ".join(words)
    rtl, ltr, _first = letters(text)
    return rtl, hebrew_letters(text), ltr


def split_rows(tokens: list) -> list[tuple[list, str]]:
    """Split a multi-row math body at top-level ``\\\\``. Returns (row tokens, separator)."""
    rows: list[tuple[list, str]] = []
    current: list = []
    depth = env_depth = 0
    n = len(tokens)
    j = 0
    while j < n:
        token = tokens[j]
        kind, text = token[0], token[1]
        if kind == LBRACE:
            depth += 1
        elif kind == RBRACE:
            depth -= 1
        elif kind == CMD:
            if text == "\\begin":
                env_depth += 1
            elif text == "\\end":
                env_depth -= 1
        elif kind == CSYM and text == "\\\\" and depth == 0 and env_depth == 0:
            separator = "\\\\"
            j += 1
            if j < n and tokens[j][0] == STAR:
                j += 1
            if j < n and tokens[j][0] == LBRACK:
                k = j + 1
                while k < n and tokens[k][0] not in (RBRACK, EOF, PAR):
                    k += 1
                if k < n and tokens[k][0] == RBRACK:
                    inner = "".join(t[1] for t in tokens[j + 1:k])
                    if _LENGTH_HINT.match(inner):
                        separator += f"[{inner}]"
                        j = k + 1
            rows.append((current, separator))
            current = []
            continue
        current.append(token)
        j += 1
    rows.append((current, ""))
    return rows


def _is_blank(tokens: list) -> bool:
    return all(t[0] in (WS, PAR) for t in tokens)


def _eqnarray_row(tokens: list) -> list:
    """``a &=& b`` (three columns) -> ``a &= b`` (align's two)."""
    depth = 0
    amps = []
    for index, token in enumerate(tokens):
        kind = token[0]
        if kind == LBRACE:
            depth += 1
        elif kind == RBRACE:
            depth -= 1
        elif kind == AMP and depth == 0:
            amps.append(index)
    if len(amps) == 2:
        return tokens[:amps[1]] + tokens[amps[1] + 1:]
    return tokens


class EnumFormat:
    """How an enumerate level prints its counter: ``(a)``, ``ii.``, ``3.`` ..."""

    __slots__ = ("style", "prefix", "suffix", "hebrew")

    def __init__(self, style: str, prefix: str, suffix: str) -> None:
        self.style = style
        self.prefix = prefix
        self.suffix = suffix
        self.hebrew = False  # in a Hebrew note the letters that count are א, ב, ג

    def number(self, n: int) -> str:
        style = self.style
        if style == "hebrew" or (self.hebrew and (style == "alpha" or style == "Alpha")):
            return to_hebrew(n, style == "Alpha")
        if style == "alpha":
            return to_alpha(n)
        if style == "Alpha":
            return to_alpha(n, True)
        if style == "roman":
            return to_roman(n)
        if style == "Roman":
            return to_roman(n, True)
        return str(n)

    def label(self, n: int) -> str:
        return f"{self.prefix}{self.number(n)}{self.suffix}"


_ENUM_MARKERS = (
    ("\\arabic*", "decimal"), ("\\alph*", "alpha"), ("\\Alph*", "Alpha"),
    ("\\roman*", "roman"), ("\\Roman*", "Roman"),
)


def parse_enum_options(raw: str | None, level: int) -> tuple[EnumFormat, int]:
    """Read an enumitem-style optional argument: ``label=(\\alph*)``, ``start=3``, ``(i)``."""
    style, prefix, suffix = ENUM_DEFAULTS[min(level, len(ENUM_DEFAULTS) - 1)]
    start = 1
    if not raw:
        return EnumFormat(style, prefix, suffix), start
    template = None
    depth = 0
    piece = ""
    pieces = []
    for ch in raw:
        if ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
        if ch == "," and depth == 0:
            pieces.append(piece)
            piece = ""
        else:
            piece += ch
    pieces.append(piece)
    for piece in pieces:
        key, eq, value = piece.partition("=")
        key = key.strip()
        if eq and key == "label":
            template = value.strip()
        elif eq and key == "start":
            match = _INT_RE.search(value)
            if match:
                start = int(match.group())
        elif not eq and key and template is None and len(pieces) == 1:
            template = key  # the `enumerate` package's short form: [(a)], [i.]
    if template is not None:
        template = re.sub(r"\\(?:textbf|textit|emph|textrm|textup|bfseries|itshape|upshape|normalfont)\b", "", template)
        for marker, marker_style in _ENUM_MARKERS:
            if marker in template:
                before, _, after = template.partition(marker)
                return EnumFormat(marker_style, _strip_braces(before), _strip_braces(after)), start
        for index, ch in enumerate(template):
            short = {"1": "decimal", "a": "alpha", "A": "Alpha", "i": "roman", "I": "Roman", "א": "hebrew"}.get(ch)
            if short:
                return EnumFormat(short, _strip_braces(template[:index]), _strip_braces(template[index + 1:])), start
    return EnumFormat(style, prefix, suffix), start


def _strip_braces(text: str) -> str:
    return re.sub(r"\\[a-zA-Z]+|[{}*]", "", text).strip()


def parse_colspec(spec: str) -> list[dict]:
    """``"|l|c|r|"`` -> one dict per column: alignment and rules either side."""
    columns: list[dict] = []
    pending_rule = False
    i = 0
    n = len(spec)

    def skip_group(index: int) -> int:
        if index < n and spec[index] == "{":
            depth = 0
            while index < n:
                if spec[index] == "{":
                    depth += 1
                elif spec[index] == "}":
                    depth -= 1
                    if depth == 0:
                        return index + 1
                index += 1
        return index

    while i < n:
        ch = spec[i]
        if ch == "|":
            if columns:
                columns[-1]["right"] = True
            else:
                pending_rule = True
            i += 1
        elif ch in "lcr":
            columns.append({"align": ch, "left": pending_rule, "right": False})
            pending_rule = False
            i += 1
        elif ch in "pmbXSLCRJ":
            align = {"X": "l", "S": "r", "L": "l", "C": "c", "R": "r", "J": "l"}.get(ch, "p")
            columns.append({"align": align, "left": pending_rule, "right": False})
            pending_rule = False
            i = skip_group(i + 1)
        elif ch == "*":
            end = skip_group(i + 1)
            count_text = spec[i + 2:end - 1] if end > i + 2 else ""
            inner_end = skip_group(end)
            inner = spec[end + 1:inner_end - 1] if inner_end > end + 1 else ""
            try:
                count = max(0, min(50, int(count_text)))
            except ValueError:
                count = 0
            for column in parse_colspec(inner) * count:
                columns.append(dict(column))
            i = inner_end
        elif ch in "@!><":
            i = skip_group(i + 1)
        else:
            i += 1
    return columns


class Parser:
    """Parses one source text, sharing ``State`` with other parsers of the same compilation."""

    def __init__(self, source: str, state: State) -> None:
        self.src = source
        self.toks = tokenize(source)
        self.i = 0
        self.st = state
        self.groups = 0                        # open {groups} and arguments: what is said in one ends with it
        self.env_stack: list[list] = []        # [name, pos, align]
        self.strict = 0                        # open theorems, proofs, lists, tables, floats
        self.user_env_stack: list[tuple[str, str]] = []  # (name, end code)
        self.float_stack: list[dict] = []
        self.list_levels = {"ul": 0, "ol": 0, "dl": 0}
        self.depth = 0
        self.expansions = 0
        self.expanded = 0                      # characters the expansions have produced
        self.regions: list[int] = []           # open expansions, as "tokens left after it"
        self.runaway_pos = -1
        self.noindent = False
        self.math_broken = False
        self.reported_braces: set[int] = set()
        self.qedhere = False
        self.expansion_warned = False
        self.mismatched_end = False
        self.class_language: tuple[str, str] | None = None  # a language among the options of the class

    # ── entry points ──────────────────────────────────────────────────────

    def parse_document(self) -> list[Node]:
        toks = self.toks
        blocks = self.parse_blocks(0)
        while toks[self.i][0] != EOF:  # only a stray sentinel can stop the loop early
            self.i += 1
            blocks.extend(self.parse_blocks(0))
        return blocks

    # ── token helpers ─────────────────────────────────────────────────────

    def skip_ws(self) -> None:
        toks = self.toks
        while toks[self.i][0] == WS:
            self.i += 1

    def skip_blank(self) -> bool:
        """Skip whitespace and paragraph breaks; True if a paragraph break was crossed."""
        toks = self.toks
        crossed = False
        while True:
            kind = toks[self.i][0]
            if kind == PAR:
                crossed = True
            elif kind != WS:
                return crossed
            self.i += 1

    def eat_star(self) -> bool:
        if self.toks[self.i][0] == STAR:
            self.i += 1
            return True
        return False

    def find_group_end(self, i: int) -> int:
        """Index of the ``}`` matching the ``{`` at ``i``, or -1."""
        toks = self.toks
        depth = 0
        while True:
            kind = toks[i][0]
            if kind == LBRACE:
                depth += 1
            elif kind == RBRACE:
                depth -= 1
                if depth == 0:
                    return i
            elif kind == EOF:
                return -1
            i += 1

    def peek_group_raw(self, i: int) -> tuple[str | None, int]:
        """Text of the group starting at token ``i`` (after spaces) without consuming it."""
        toks = self.toks
        while toks[i][0] == WS:
            i += 1
        if toks[i][0] != LBRACE:
            return None, i
        end = self.find_group_end(i)
        if end < 0:
            return None, i
        return "".join(t[1] for t in toks[i + 1:end]), end + 1

    def take_single_token(self) -> str:
        """An argument given without braces is the next single token (TeX rule)."""
        kind, text, pos = self.toks[self.i]
        if kind in (EOF, PAR, RBRACE, ENDOPT):
            self.st.diag("error", "missing-arg", "an argument is missing here", pos, pos + 1)
            return ""
        if kind == TEXT and len(text) > 1:
            # Tokens of a macro expansion all share the call's position; only
            # a token of the source itself has room for "the next character".
            rest_pos = pos + 1 if self.toks[self.i + 1][2] > pos else pos
            self.toks[self.i] = (TEXT, text[1:], rest_pos)
            return text[0]
        self.i += 1
        return text

    def read_raw_arg(self) -> str:
        """Consume a mandatory argument and return its source text."""
        self.skip_ws()
        toks = self.toks
        kind, _text, pos = toks[self.i]
        if kind != LBRACE:
            return self.take_single_token()
        end = self.find_group_end(self.i)
        if end < 0:
            self.st.diag("error", "unclosed-group", "'{' is never closed", pos, pos + 1)
            end = self.i + 1
            while toks[end][0] not in (PAR, EOF, ENDOPT):
                end += 1
            raw = "".join(t[1] for t in toks[self.i + 1:end])
            self.i = end
            return raw
        raw = "".join(t[1] for t in toks[self.i + 1:end])
        self.i = end + 1
        return raw

    def find_optional_end(self) -> tuple[int, int]:
        """If an optional ``[...]`` argument follows, return (index of ``[``, index of ``]``)."""
        toks = self.toks
        j = self.i
        while toks[j][0] == WS:
            j += 1
        if toks[j][0] != LBRACK:
            return -1, -1
        depth = 0
        brackets = 1
        k = j + 1
        while True:
            kind = toks[k][0]
            if kind == LBRACE:
                depth += 1
            elif kind == RBRACE:
                depth -= 1
                if depth < 0:
                    return -1, -1
            elif depth == 0 and kind == LBRACK:
                brackets += 1
            elif depth == 0 and kind == RBRACK:
                brackets -= 1
                if brackets == 0:
                    return j, k
            elif kind in (EOF, PAR, ENDOPT):
                return -1, -1
            k += 1

    def read_optional_raw(self) -> str | None:
        start, end = self.find_optional_end()
        if start < 0:
            return None
        raw = "".join(t[1] for t in self.toks[start + 1:end])
        self.i = end + 1
        return raw

    def in_group(self, stop: int) -> list:
        """The inline content of a group or of an argument, read to its end.

        The language that is chosen inside ends with it, as in LaTeX: a
        ``\\selectlanguage`` in a footnote is the footnote's.
        """
        st = self.st
        language = st.language
        self.depth += 1
        self.groups += 1
        nodes = self.parse_inline(stop)
        self.groups -= 1
        self.depth -= 1
        st.language = language
        return nodes

    def read_optional_inline(self) -> list | None:
        """Parse an optional argument as inline content."""
        start, end = self.find_optional_end()
        if start < 0:
            return None
        toks = self.toks
        toks[end] = (ENDOPT, "]", toks[end][2])
        self.i = start + 1
        if self.depth >= MAX_DEPTH:
            nodes = self.skip_deep_group(toks[start][2], False)
        else:
            nodes = self.in_group(0)
        while toks[self.i][0] not in (ENDOPT, EOF):
            self.i += 1  # the content stopped early (e.g. at a stray \item)
        if toks[self.i][0] == ENDOPT:
            self.i += 1
        return nodes

    def read_inline_arg(self) -> list:
        """Parse a mandatory argument as inline content."""
        self.skip_ws()
        toks = self.toks
        kind, _text, pos = toks[self.i]
        if kind == LBRACE:
            closed = self.find_group_end(self.i) >= 0
            if not closed:
                self.st.diag("error", "unclosed-group", "'{' is never closed", pos, pos + 1)
            self.i += 1
            if self.depth >= MAX_DEPTH:
                return self.skip_deep_group(pos, closed)
            # An unclosed argument ends with its paragraph instead of the note.
            nodes = self.in_group(S_RBRACE if closed else S_PAR | S_RBRACE)
            if closed and toks[self.i][0] == RBRACE:
                self.i += 1
            return nodes
        if kind in (EOF, PAR, RBRACE, ENDOPT):
            self.st.diag("error", "missing-arg", "an argument is missing here", pos, pos + 1)
            return []
        if kind == TEXT:
            return [self.take_single_token()]
        out: list = []
        if self.depth >= MAX_DEPTH:  # \textbf\textbf\textbf... without end
            self.skip_deep_group(pos, False)
            self.i += 1
            return out
        self.depth += 1
        self.inline_step(out, 0)
        self.depth -= 1
        return out

    def skip_deep_group(self, pos: int, skip: bool = True) -> list:
        """Give up on pathological nesting; with ``skip``, move past the open group."""
        self.st.diag("error", "too-deep", "this is nested too deeply", pos, pos + 1)
        if not skip:
            return []
        toks = self.toks
        depth = 1
        while depth and toks[self.i][0] != EOF:
            kind = toks[self.i][0]
            if kind == LBRACE:
                depth += 1
            elif kind == RBRACE:
                depth -= 1
            self.i += 1
        return []

    def discard_args(self, spec: str) -> None:
        for kind in spec:
            if kind == "o":
                self.read_optional_raw()
            elif kind == "m":
                self.read_raw_arg()

    # ── macro expansion ───────────────────────────────────────────────────

    def splice(self, start: int, end: int, text: str | None, pos: int) -> bool:
        """Replace tokens [start, end) by the tokens of ``text``.

        ``text`` is None for an expansion that would produce more than one may
        (``state.expansion``): it is reported and left out, like one that goes
        over any other limit.
        """
        toks = self.toks
        self.expansions += 1
        self.expanded += len(text) if text is not None else 0
        # An expansion is nested in another while the parser is still inside
        # the text that one produced. The end of that text is remembered as the
        # number of tokens after it, which later splices cannot change.
        regions = self.regions
        remaining = len(toks) - start
        while regions and remaining <= regions[-1]:
            regions.pop()
        if text is None:
            if pos != self.runaway_pos:
                self.runaway_pos = pos
                self.st.diag("error", "expansion-limit",
                             "this expands to more text than a note can hold (is a definition recursive?)", pos, pos + 1)
        elif self.expansions > MAX_EXPANSIONS or self.expanded > MAX_EXPANDED_CHARS:
            if not self.expansion_warned:
                self.expansion_warned = True
                self.st.diag("error", "expansion-limit", "this note expands too many macros", pos, pos + 1)
        elif len(regions) >= MAX_EXPANSION_DEPTH:
            if pos != self.runaway_pos:
                self.runaway_pos = pos
                self.st.diag("error", "expansion-limit",
                             "macro expansion does not terminate (is a definition recursive?)", pos, pos + 1)
        else:
            regions.append(len(toks) - end)
            toks[start:end] = tokenize(text, pos)[:-1]
            self.i = start
            return True
        toks[start:end] = []
        self.i = start
        return False

    def read_macro_args(self, nargs: int, default: str | None) -> list[str]:
        args: list[str] = []
        remaining = nargs
        if nargs and default is not None:
            optional = self.read_optional_raw()
            args.append(default if optional is None else optional)
            remaining -= 1
        for _ in range(remaining):
            args.append(self.read_raw_arg())
        return args

    def expand_macro(self, macro, pos: int) -> None:
        start = self.i
        name = self.toks[start][1][1:]
        self.st.used_macros.add(name)
        self.st.macro_sites.setdefault(pos, set()).add(name)
        self.i += 1
        if macro.nargs:
            args = self.read_macro_args(macro.nargs, macro.default)
        else:
            args = []
            self.skip_ws()  # TeX drops the spaces after a control word
        self.splice(start, self.i, expansion(macro.body, args), pos)

    def expand_user_env(self, name: str, spec: UserEnv, begin: int, pos: int) -> None:
        args = self.read_macro_args(spec.nargs, spec.default)
        if self.splice(begin, self.i, expansion(spec.begin, args), pos):
            self.user_env_stack.append((name, expansion(spec.end, args)))

    def splice_user_env_end(self, after: int) -> None:
        _name, end_code = self.user_env_stack.pop()
        self.splice(self.i, after, end_code, self.toks[self.i][2])

    # ── blocks ────────────────────────────────────────────────────────────

    def parse_blocks(self, stop: int) -> list[Node]:
        toks = self.toks
        st = self.st
        blocks: list[Node] = []
        while True:
            had_par = self.skip_blank()
            kind, text, pos = toks[self.i]
            if kind == EOF or kind == ENDOPT:
                break
            before = self.i
            expansions = self.expansions
            node = None
            if kind == CMD:
                name = text[1:]
                if name == "end":
                    if self.block_end():
                        break
                    continue
                if name == "item" or name == "bibitem":
                    if stop & S_ITEM:
                        break
                    st.diag("error", "stray-item", f"\\{name} is only allowed inside a list environment", pos, pos + len(text))
                    self.i += 1
                    continue
                if name == "par":
                    self.i += 1
                    continue
                if name == "begin":
                    env_name = (self.peek_group_raw(self.i + 1)[0] or "").strip()
                    if env_name == "document":
                        self.i = self.peek_group_raw(self.i + 1)[1]
                        blocks.clear()  # everything before is preamble
                        st.has_document_env = True
                        st.main_language = None
                        continue
                    if env_name == "math":
                        node = self.parse_paragraph(stop)
                    else:
                        node = self.parse_environment()
                elif name in BLOCK_COMMANDS and name not in st.macros:
                    if self.strict and self.section_break(name):
                        break
                    node = BLOCK_COMMANDS[name](self, name, pos)
                else:
                    node = self.parse_paragraph(stop)
            elif kind == DMATH:
                node = self.display_delimited(DMATH, None, "$$") or self.parse_paragraph(stop)
            elif kind == CSYM and text == "\\[":
                node = self.display_delimited(CSYM, "\\]", "\\[") or self.parse_paragraph(stop)
            elif kind == VERBENV:
                self.i += 1
                node = self.verbatim_node(text, pos)
            elif kind == RBRACE and stop & S_RBRACE:
                break
            else:
                node = self.parse_paragraph(stop)

            if node is not None:
                if st.main_language is None and not self.env_stack:
                    st.main_language = st.language  # the text begins: this is what the note is written in
                if node.kind == "splice":
                    # A part in a language of its own is not a block: its blocks are, and the
                    # first of them comes after a heading as any other paragraph does.
                    inner = node.children
                    if inner and blocks and inner[0].kind == "para":
                        if blocks[-1].kind == "heading":
                            inner[0].a["noindent"] = True
                        elif blocks[-1].kind == "dmath" and not had_par:
                            inner[0].a["cont"] = True  # and after a formula it goes on with the sentence
                    blocks.extend(inner)
                    continue
                node.end = toks[self.i][2]
                if node.kind == "para" and blocks:
                    previous = blocks[-1].kind
                    if previous == "dmath" and not had_par:
                        node.a["cont"] = True  # the sentence goes on after its formula
                    elif previous == "heading":
                        node.a["noindent"] = True  # as LaTeX does after a heading
                if st.forced_dir is not None:
                    node.a["fdir"] = st.forced_dir
                blocks.append(node)
            elif self.i == before and self.expansions == expansions:
                self.i += 1  # nothing was consumed: never loop on the same token
        return blocks

    def block_end(self) -> bool:
        """Handle ``\\end`` met at block level. True means the caller must stop."""
        toks = self.toks
        pos = toks[self.i][2]
        raw, after = self.peek_group_raw(self.i + 1)
        name = (raw or "").strip()
        if raw is None:
            self.st.diag("error", "missing-arg", "\\end needs an environment name", pos, pos + 4)
            self.i += 1
            return False
        if name == "document":
            self.i = len(toks) - 1  # the rest of the file is ignored
            return True
        if self.user_env_stack and self.user_env_stack[-1][0] == name:
            self.splice_user_env_end(after)
            return False
        for entry in self.env_stack:
            if entry[0] == name:
                return True
        if self.env_stack:
            # LaTeX's reading of a wrong name: it closes the innermost environment.
            if not self.mismatched_end:  # every enclosing loop asks about the same \end
                opened = self.env_stack[-1][0]
                self.st.diag("error", "mismatched-end", f"\\begin{{{opened}}} is closed by \\end{{{name}}}", pos,
                             toks[after][2], hint=f"Write \\end{{{opened}}} here.")
                self.mismatched_end = True
            return True
        self.st.diag("error", "unexpected-end", f"\\end{{{name}}} has no matching \\begin{{{name}}}", pos, toks[after][2])
        self.i = after
        return False

    def section_break(self, name: str) -> bool:
        """True if the sectioning command ``name`` must end the open environments.

        Nobody starts a section inside a theorem, a list or a table: meeting
        one there means an ``\\end`` is missing, and stopping here keeps the
        damage from running to the end of the note.
        """
        return (self.strict > 0 and SECTION_LEVELS.get(name, 99) <= SECTION_BREAK_LEVEL
                and name not in self.st.macros)

    def parse_paragraph(self, stop: int) -> Node | None:
        start = self.toks[self.i][2]
        self.noindent = False
        self.math_broken = False
        nodes = self.parse_inline((stop & (S_RBRACE | S_ITEM | S_CELL)) | S_PAR | S_BLOCK)
        lo, hi = 0, len(nodes)
        while lo < hi and nodes[lo] == " ":
            lo += 1
        while hi > lo and nodes[hi - 1] == " ":
            hi -= 1
        if lo or hi != len(nodes):
            nodes = nodes[lo:hi]
        if not nodes:
            return None
        for item in nodes:
            if type(item) is str:
                if item.strip():
                    break
            elif item.kind != "math" or item.a["parts"]:
                break
        else:
            return None  # nothing visible: only spaces or an empty "$$"
        node = Node("para", nodes, start)
        if self.noindent:
            node.a["noindent"] = True
        return node

    def verbatim_node(self, text: str, pos: int) -> Node | None:
        name, body = split_verbatim_env(text)
        if name == "comment":
            return None
        lang = None
        if name == "lstlisting" and body.lstrip(" ").startswith("["):
            options, _, rest = body.lstrip(" ")[1:].partition("]")
            match = re.search(r"language\s*=\s*\{?([\w+#-]+)", options)
            lang = match.group(1) if match else None
            body = rest[1:] if rest.startswith("\n") else rest
        elif name == "minted":
            match = re.match(r"\s*(?:\[[^\]]*\])?\s*\{([^}]*)\}\n?", body)
            if match:
                lang = match.group(1)
                body = body[match.end():]
        return Node("verbatim", None, pos, text=body, lang=lang)

    # ── inline content ────────────────────────────────────────────────────

    def parse_inline(self, stop: int) -> list:
        out: list = []
        step = self.inline_step
        while step(out, stop):
            pass
        return out

    def inline_step(self, out: list, stop: int) -> bool:
        """Consume one inline item into ``out``. False means the run has ended."""
        toks = self.toks
        kind, text, pos = toks[self.i]
        if kind == TEXT:
            self.i += 1
            out.append(typeset_text(text) if self.st.opts.smart_quotes else text)
            return True
        if kind == WS:
            self.i += 1
            if not out or out[-1] != " ":
                out.append(" ")
            return True
        if kind == CMD:
            return self.inline_command(out, stop, text[1:], pos)
        if kind == PAR:
            if stop & S_PAR:
                return False
            self.i += 1
            out.append(" " if stop & S_CELL else Node("parbreak"))
            return True
        if kind == EOF or kind == ENDOPT:
            return False
        if kind == MATH:
            end = self.scan_math(self.i + 1, MATH, None)
            if end < 0:
                self.st.diag("error", "unclosed-math", "this '$' is never closed", pos, pos + 1,
                             hint="Close the formula with another $, or write \\$ for a dollar sign.")
                self.math_broken = True
                out.append(Node("error", None, pos, text="$"))
                self.i += 1
                return True
            node = self.make_inline_math(toks[self.i + 1:end], pos)
            self.i = end + 1
            out.append(node)
            return True
        if kind == DMATH:
            end = self.scan_math(self.i + 1, DMATH, None)
            if end < 0:
                # "$$" with nothing closing it is an empty inline formula: what
                # an editor leaves behind when it auto-closes a typed "$".
                self.i += 1
                out.append(Node("math", None, pos, parts=[]))
                return True
            if stop & S_BLOCK:
                return False
            out.append(self.display_delimited(DMATH, None, "$$"))
            return True
        if kind == CSYM:
            return self.inline_csym(out, stop, text, pos)
        if kind == LBRACE:
            if self.find_group_end(self.i) < 0:
                if not self.math_broken:  # else it is the unclosed formula's brace
                    self.st.diag("error", "unclosed-group", "'{' is never closed", pos, pos + 1)
                self.i += 1
                return True
            self.i += 1
            if self.depth >= MAX_DEPTH:
                self.skip_deep_group(pos)
                return True
            out.extend(self.in_group(S_RBRACE))
            if toks[self.i][0] == RBRACE:
                self.i += 1
            return True
        if kind == RBRACE:
            if stop & S_RBRACE:
                return False
            self.st.diag("error", "unmatched-brace", "unexpected '}'", pos, pos + 1)
            self.i += 1
            return True
        if kind == AMP:
            if stop & S_CELL:
                return False
            self.st.diag("error", "misplaced-amp", "'&' is only allowed in tables and aligned math", pos, pos + 1,
                         hint="Write \\& for an ampersand.")
            out.append("&")
            self.i += 1
            return True
        if kind == TILDE:
            self.i += 1
            out.append("\u00a0")
            return True
        if kind == SUP or kind == SUB:
            self.st.diag("warning", "math-char-in-text", f"'{text}' is only allowed in math mode", pos, pos + 1,
                         hint="Wrap the formula in $...$.")
            out.append(Node("error", None, pos, text=text))
            self.i += 1
            return True
        if kind == VERB:
            self.i += 1
            out.append(Node("code", None, pos, text=split_verb(text)))
            return True
        if kind == VERBENV:
            if text.startswith("\\begin{comment}"):
                self.i += 1  # invisible: it does not even end the paragraph
                return True
            if stop & S_BLOCK:
                return False
            self.i += 1
            node = self.verbatim_node(text, pos)
            if node is not None:
                out.append(node)
            return True
        # brackets, star, hash: ordinary characters in text
        if kind == HASH:
            self.st.diag("warning", "bare-hash", "'#' must be written \\# in text", pos, pos + 1)
        self.i += 1
        out.append(text)
        return True

    def inline_csym(self, out: list, stop: int, text: str, pos: int) -> bool:
        toks = self.toks
        if text == "\\\\":
            if stop & S_CELL:
                return False
            self.i += 1
            self.eat_star()
            self.skip_break_length()
            out.append(Node("br"))
            return True
        if text == "\\(":
            end = self.scan_math(self.i + 1, CSYM, "\\)")
            if end < 0:
                self.st.diag("error", "unclosed-math", "this '\\(' is never closed with '\\)'", pos, pos + 2)
                self.math_broken = True
                out.append(Node("error", None, pos, text="\\("))
                self.i += 1
                return True
            node = self.make_inline_math(toks[self.i + 1:end], pos)
            self.i = end + 1
            out.append(node)
            return True
        if text == "\\[":
            end = self.scan_math(self.i + 1, CSYM, "\\]")
            if end < 0:
                self.st.diag("error", "unclosed-math", "this '\\[' is never closed with '\\]'", pos, pos + 2)
                self.math_broken = True
                out.append(Node("error", None, pos, text="\\["))
                self.i += 1
                return True
            if stop & S_BLOCK:
                return False
            out.append(self.display_delimited(CSYM, "\\]", "\\["))
            return True
        if text == "\\)" or text == "\\]":
            self.st.diag("error", "unexpected-math-end", f"'{text}' without a matching opening delimiter", pos, pos + 2)
            out.append(Node("error", None, pos, text=text))
            self.i += 1
            return True
        symbol = CONTROL_SYMBOLS.get(text)
        if symbol is not None:
            self.i += 1
            if symbol:
                out.append(symbol)
            return True
        accent = text[1:]
        if accent in ACCENTS:
            self.i += 1
            out.append(apply_accent(accent, self.read_accent_base()))
            return True
        self.i += 1
        out.append(accent)
        return True

    def read_accent_base(self) -> str:
        base = self.read_raw_arg().strip()
        if base.startswith("\\"):
            return TEXT_SYMBOLS.get(base[1:], "")
        return base

    def skip_break_length(self) -> None:
        """``\\\\[4pt]``: drop the length, but leave a real bracket alone."""
        toks = self.toks
        if toks[self.i][0] != LBRACK:
            return
        j = self.i + 1
        while toks[j][0] not in (RBRACK, EOF, PAR, ENDOPT):
            j += 1
        if toks[j][0] == RBRACK and _LENGTH_HINT.match("".join(t[1] for t in toks[self.i + 1:j])):
            self.i = j + 1

    def inline_command(self, out: list, stop: int, name: str, pos: int) -> bool:
        st = self.st
        if name == "end":
            if self.user_env_stack:
                raw, after = self.peek_group_raw(self.i + 1)
                if raw is not None and raw.strip() == self.user_env_stack[-1][0]:
                    self.splice_user_env_end(after)
                    return True
            return False
        if name == "item" or name == "bibitem":
            return False
        macro = st.macros.get(name)
        if macro is not None:
            self.expand_macro(macro, pos)
            return True
        if name == "par":
            if stop & S_PAR:
                return False
            self.i += 1
            self.skip_ws()
            out.append(" " if stop & S_CELL else Node("parbreak"))
            return True
        if name == "begin":
            env_name = (self.peek_group_raw(self.i + 1)[0] or "").strip()
            if env_name == "math":
                out.append(self.parse_math_env(env_name, pos))
                return True
            if stop & S_BLOCK and env_name not in st.user_envs:
                return False
            node = self.parse_environment()
            if node is not None:
                if node.kind == "splice":
                    out.extend(node.children)
                else:
                    out.append(node)
            return True
        handler = INLINE_COMMANDS.get(name)
        if handler is not None:
            if stop & S_CELL and name in TABLE_RULES:
                return False
            return handler(self, out, stop, name, pos)
        if name in BLOCK_COMMANDS:
            if stop & S_BLOCK or self.section_break(name):
                return False
            node = BLOCK_COMMANDS[name](self, name, pos)
            if node is not None:
                out.append(node)
            return True
        if stop & S_CELL and name in TABLE_RULES:
            return False
        symbol = TEXT_SYMBOLS.get(name)
        if symbol is not None:
            self.i += 1
            self.skip_ws()
            out.append(symbol)
            return True
        if name in ACCENTS:
            self.i += 1
            out.append(apply_accent(name, self.read_accent_base()))
            return True
        spec = NOOP_COMMANDS.get(name)
        if spec is not None:
            self.i += 1
            self.eat_star()
            self.discard_args(spec)
            if not spec:
                self.skip_ws()
            return True
        return self.unknown_command(out, name, pos)

    def unknown_command(self, out: list, name: str, pos: int, hint: str | None = None) -> bool:
        self.i += 1
        # After a formula that was never closed, its commands are read as text:
        # the unclosed delimiter is the problem to report, not each of them.
        if not self.math_broken:
            self.st.diag("warning", "unknown-command", f"unknown command \\{name}", pos, pos + len(name) + 1, hint=hint)
        out.append(Node("unknown", None, pos, text="\\" + name))
        return True

    # ── math ──────────────────────────────────────────────────────────────

    def scan_math(self, i: int, close_kind: int, close_text: str | None) -> int:
        """Find the token that closes a formula opened just before ``i``; -1 if none.

        A formula cannot contain a blank line, so the search stops there: an
        unclosed delimiter never swallows more than its own paragraph.
        """
        toks = self.toks
        start = i
        depth = 0
        while True:
            kind, text, pos = toks[i]
            if kind == close_kind and depth == 0 and (close_text is None or text == close_text):
                return i
            if kind == LBRACE:
                depth += 1
            elif kind == RBRACE:
                depth -= 1
                if depth < 0:
                    return -1
            elif kind == PAR or kind == EOF or kind == ENDOPT or self.ends_open_env(kind, text, i):
                return self.scan_math_unbalanced(start, close_kind, close_text) if depth else -1
            elif kind == DMATH and close_kind == MATH and depth == 0:
                self.split_double_dollar(i)
                return i
            i += 1

    def scan_math_unbalanced(self, i: int, close_kind: int, close_text: str | None) -> int:
        """Close a formula that has a ``{`` left open, at its first closing delimiter.

        Losing a brace while editing then costs that one formula instead of
        every formula after it in the paragraph. The brace is reported here;
        how the formula reads without it is the math renderer's business.
        """
        toks = self.toks
        opened: list[int] = []
        while True:
            kind, text, pos = toks[i]
            if kind == close_kind and (close_text is None or text == close_text):
                break
            if kind == DMATH and close_kind == MATH:
                self.split_double_dollar(i)
                break
            if kind == LBRACE:
                opened.append(pos)
            elif kind == RBRACE:
                if not opened:
                    return -1
                opened.pop()
            elif kind == PAR or kind == EOF or kind == ENDOPT or self.ends_open_env(kind, text, i):
                return -1
            i += 1
        if opened and opened[0] not in self.reported_braces:
            # the same formula can be scanned more than once
            self.reported_braces.add(opened[0])
            self.st.diag("error", "math-brace", "this '{' is never closed in its formula", opened[0], opened[0] + 1,
                         hint="Add the missing }.")
        return i

    def split_double_dollar(self, i: int) -> None:
        """``$a$$b$``: the ``$$`` is one formula's end and the next one's start."""
        toks = self.toks
        pos = toks[i][2]
        second = pos + 1 if toks[i + 1][2] > pos else pos
        toks[i:i + 1] = [(MATH, "$", pos), (MATH, "$", second)]

    def ends_open_env(self, kind: int, text: str, i: int) -> bool:
        """Whether the token at ``i`` is the ``\\end`` of an environment being read."""
        if kind != CMD or text != "\\end" or not self.env_stack:
            return False
        raw, _after = self.peek_group_raw(i + 1)
        name = (raw or "").strip()
        for entry in self.env_stack:
            if entry[0] == name:
                return True
        return False

    def collect_math(self, tokens: list) -> tuple[list, list, tuple | None, bool]:
        """Read a formula's tokens: (parts, labels, tag, nonumber).

        ``parts`` is the formula text with ``("ref", key, command)`` tuples
        where a cross-reference must be filled in once all labels are known.
        The math renderer expands user macros itself, with one exception it
        cannot handle: a macro with an optional argument is expanded here.
        """
        parts: list = []
        buf: list[str] = []
        labels: list[tuple[str, int]] = []
        tag = None
        nonumber = False
        optional_macros = self.st.optional_macros
        budget = 200
        n = len(tokens)
        j = 0
        while j < n:
            kind, text, pos = tokens[j]
            if kind == CMD:
                if optional_macros and text[1:] in optional_macros and budget:
                    budget -= 1
                    macro = optional_macros[text[1:]]
                    args, after = read_args_from(tokens, j + 1, macro.nargs, macro.default)
                    expanded = expansion(macro.body, args)
                    if expanded is None or self.expanded > MAX_EXPANDED_CHARS:
                        budget = 0      # left as it stands: the math renderer has limits of its own
                        continue
                    self.expanded += len(expanded)
                    tokens[j:after] = tokenize(expanded, pos)[:-1]
                    n = len(tokens)
                    continue
                if text == "\\label":
                    raw, after = group_raw(tokens, j + 1)
                    if raw is not None:
                        labels.append((raw.strip(), pos))
                        j = after
                        continue
                elif text[1:] in REF_COMMANDS:
                    raw, after = group_raw(tokens, j + 1)
                    if raw is not None:
                        if buf:
                            parts.append("".join(buf))
                            buf = []
                        key = raw.strip()
                        parts.append(("ref", key, text[1:]))
                        self.st.ref_uses.append((key, pos, pos + len(text) + len(raw) + 2))
                        j = after
                        continue
                elif text == "\\tag":
                    k = j + 1
                    star = k < n and tokens[k][0] == STAR
                    raw, after = group_raw(tokens, k + 1 if star else k)
                    if raw is not None:
                        tag = (raw.strip(), star)
                        j = after
                        continue
                elif text == "\\nonumber" or text == "\\notag":
                    nonumber = True
                    j += 1
                    continue
            buf.append(text)
            j += 1
        if buf:
            parts.append("".join(buf))
        return parts, labels, tag, nonumber

    def make_inline_math(self, tokens: list, pos: int) -> Node:
        parts, labels, _tag, _nonumber = self.collect_math(tokens)
        for key, label_pos in labels:
            self.st.add_label(key, label_pos)
        return Node("math", None, pos, parts=parts)

    def display_delimited(self, close_kind: int, close_text: str | None, opener: str) -> Node | None:
        """``$$...$$`` or ``\\[...\\]`` at the current token; None if it is not closed."""
        toks = self.toks
        pos = toks[self.i][2]
        end = self.scan_math(self.i + 1, close_kind, close_text)
        if end < 0:
            return None
        body = toks[self.i + 1:end]
        self.i = end + 1
        return self.build_display("displaymath", True, body, pos, None)

    def find_env_end(self, name: str, i: int) -> int:
        """Index of the ``\\end{name}`` closing an environment whose body starts at ``i``."""
        toks = self.toks
        depth = 0
        while True:
            kind, text, _pos = toks[i]
            if kind == EOF:
                return -1
            if kind == CMD and (text == "\\end" or text == "\\begin"):
                raw, _after = self.peek_group_raw(i + 1)
                if raw is not None and raw.strip() == name:
                    if text == "\\begin":
                        depth += 1
                    elif depth == 0:
                        return i
                    else:
                        depth -= 1
            i += 1

    def env_body_tokens(self, name: str, pos: int) -> list:
        """Tokens of a raw environment body; consumes through ``\\end{name}``."""
        toks = self.toks
        start = self.i
        end = self.find_env_end(name, start)
        if end < 0:
            self.st.diag("error", "unclosed-env", f"\\begin{{{name}}} is never closed", pos, pos + len(name) + 8,
                         hint=f"Add \\end{{{name}}}.")
            end = start
            while toks[end][0] not in (PAR, EOF, ENDOPT):
                end += 1
            self.i = end
            return toks[start:end]
        self.i = self.peek_group_raw(end + 1)[1]
        return toks[start:end]

    def parse_math_env(self, name: str, pos: int) -> Node:
        """A math environment; the current token is its ``\\begin``."""
        self.i = self.peek_group_raw(self.i + 1)[1]
        star = name.endswith("*")
        env = name[:-1] if star else name
        arg = self.read_raw_arg() if env in ("alignat", "xalignat", "xxalignat") else None
        body = self.env_body_tokens(name, pos)
        if env == "math":
            return self.make_inline_math(body, pos)
        if any(t[0] == PAR for t in body):
            self.st.diag("warning", "blank-line-in-math", f"blank line inside {name}: LaTeX does not allow one in math",
                         pos, pos + len(name) + 8)
        return self.build_display(env, star, body, pos, arg)

    def build_display(self, env: str, star: bool, tokens: list, pos: int, arg: str | None) -> Node:
        st = self.st
        numbered = not star and env in NUMBERED_ENVS and st.opts.number_equations
        parts: list = []
        pending_labels: list[tuple[str, int, str]] = []
        first_number = None

        def add(piece) -> None:
            if type(piece) is str and parts and type(parts[-1]) is str:
                parts[-1] += piece
            else:
                parts.append(piece)

        def tag_for(tag, nonumber: bool, allow_number: bool) -> tuple[str, str]:
            """-> (tex appended to the row, printed number)"""
            if tag is not None:
                return f"\\tag{'*' if tag[1] else ''}{{{tag[0]}}}", tag[0]
            if numbered and allow_number and not nonumber:
                number = st.step("equation")
                return f"\\tag{{{number}}}", number
            return "", ""

        if env in MULTIROW_ENVS:
            rows = split_rows(tokens)
            while len(rows) > 1 and _is_blank(rows[-1][0]):
                rows.pop()
            render_env = RENDER_ENV[env]
            add(f"\\begin{{{render_env}}}" + (f"{{{arg}}}" if arg and render_env == "alignat*" else ""))
            last = len(rows) - 1
            for index, (row, separator) in enumerate(rows):
                if env == "eqnarray":
                    row = _eqnarray_row(row)
                row_parts, labels, tag, nonumber = self.collect_math(row)
                tag_tex, number = tag_for(tag, nonumber, env != "multline" or index == last)
                if number and first_number is None:
                    first_number = number
                for key, label_pos in labels:
                    pending_labels.append((key, label_pos, number))
                for piece in row_parts:
                    add(piece)
                add(tag_tex)
                if index != last:
                    add(separator or "\\\\")
            add(f"\\end{{{render_env}}}")
        else:
            row_parts, labels, tag, nonumber = self.collect_math(tokens)
            tag_tex, number = tag_for(tag, nonumber, True)
            first_number = number or None
            for key, label_pos in labels:
                pending_labels.append((key, label_pos, number))
            for piece in row_parts:
                add(piece)
            add(tag_tex)

        anchor = None
        if first_number:
            anchor = "eq-" + anchor_slug(first_number)
        elif pending_labels:
            anchor = st.anonymous_id("eq")
        for key, label_pos, number in pending_labels:
            st.add_label(key, label_pos, {"kind": "equation", "num": number, "id": anchor or "", "title": ""})
        # ``num``: the number it is printed with, its first if it has several; none for one that has none.
        return Node("dmath", None, pos, parts=parts, id=anchor, env=env, num=first_number or "")

    # ── environments ──────────────────────────────────────────────────────

    def parse_environment(self) -> Node | None:
        """An environment; the current token is its ``\\begin``."""
        toks = self.toks
        st = self.st
        begin = self.i
        pos = toks[begin][2]
        raw, after = self.peek_group_raw(begin + 1)
        if raw is None:
            st.diag("error", "missing-arg", "\\begin needs an environment name", pos, pos + 6)
            self.i += 1
            return None
        name = raw.strip()
        base = name[:-1] if name.endswith("*") else name
        if base in MATH_ENVS:
            return self.parse_math_env(name, pos)
        user_env = st.user_envs.get(name)
        if user_env is not None:
            self.i = after
            self.expand_user_env(name, user_env, begin, pos)
            return None
        if base in INNER_MATH_ENVS:
            st.diag("warning", "math-env-in-text", f"{{{name}}} belongs inside math mode", pos, pos + len(name) + 8,
                    hint=f"Put it in a display formula: \\[ \\begin{{{name}}} ... \\end{{{name}}} \\]")
            end = self.find_env_end(name, after)
            if end < 0:
                st.diag("error", "unclosed-env", f"\\begin{{{name}}} is never closed", pos, pos + len(name) + 8)
                end = after
                while toks[end][0] not in (PAR, EOF, ENDOPT):
                    end += 1
                body = toks[begin:end]
                self.i = end
            else:
                self.i = self.peek_group_raw(end + 1)[1]
                body = toks[begin:self.i]
            return self.build_display("displaymath", True, body, pos, None)
        self.i = after
        if base in UNSUPPORTED_ENVS:
            body = self.env_body_tokens(name, pos)
            st.diag("info", "unsupported-env", f"{{{name}}} is not typeset in the preview", pos, pos + len(name) + 8)
            return Node("unsupported", None, pos, name=name, text="".join(t[1] for t in body).strip("\n"))
        if self.depth >= MAX_DEPTH:
            st.diag("error", "too-deep", "environments are nested too deeply", pos, pos + len(name) + 8)
            self.env_body_tokens(name, pos)
            return None

        saved_ref = st.current_ref
        # A language or a direction that is chosen inside an environment ends with it.
        saved_language, saved_dir = st.language, st.forced_dir
        self.env_stack.append([name, pos, None])
        self.depth += 1
        theorem = st.theorems.get(name)
        if theorem is None and base not in PROOF_LIKE and name not in LIST_KINDS and name not in TABULAR_ENVS \
                and name not in FLOAT_ENVS and name != "thebibliography":
            if base in DIRECTION_ENVS or (base not in CONTAINER_ENVS and language_named(base) is not None):
                node = self.env_language(name, pos, base)
            else:
                node = self.env_container(name, pos, base)
        else:
            self.strict += 1
            if theorem is not None:
                node = self.env_theorem(name, pos, theorem)
            elif base in PROOF_LIKE:
                node = self.env_proof(name, pos, base)
            elif name in LIST_KINDS:
                node = self.env_list(name, pos)
            elif name in TABULAR_ENVS:
                node = self.env_tabular(name, pos)
            elif name in FLOAT_ENVS:
                node = self.env_float(name, pos)
            else:
                node = self.env_bibliography(name, pos)
            self.strict -= 1
        self.depth -= 1
        st.current_ref = saved_ref
        st.language, st.forced_dir = saved_language, saved_dir
        return node

    def finish_env(self, name: str, pos: int) -> str | None:
        """Consume the ``\\end{name}`` of the innermost environment. Returns its alignment."""
        toks = self.toks
        kind, text, _pos = toks[self.i]
        entry = self.env_stack.pop()
        if kind == CMD and text == "\\end":
            raw, after = self.peek_group_raw(self.i + 1)
            if raw is not None and (raw.strip() == name or self.mismatched_end):
                self.mismatched_end = False
                self.i = after
                return entry[2]
        self.st.diag("error", "unclosed-env", f"\\begin{{{name}}} is never closed", pos, pos + len(name) + 8,
                     hint=f"Add \\end{{{name}}}.")
        return entry[2]

    def env_container(self, name: str, pos: int, base: str) -> Node:
        st = self.st
        spec = CONTAINER_ENVS.get(base)
        if spec is None:
            st.diag("warning", "unknown-env", f"unknown environment {{{name}}}", pos, pos + len(name) + 8)
        else:
            self.discard_args(spec)
        title = None
        if base in TITLED_CONTAINERS and self.toks[self.i][0] == LBRACE:
            title = self.read_inline_arg()
        heading = st.name("abstract") if base == "abstract" else None
        first = self.i
        children = self.parse_blocks(0)
        node = Node("env", children, pos, name=base, title=title, known=spec is not None, heading=heading)
        if base == "demo":
            node.a["source"] = self.written(first, self.i)
        node.a["align"] = self.finish_env(name, pos)
        return node

    def written(self, first: int, last: int) -> str:
        """The source between two tokens, as it was typed: comments, spacing and all."""
        toks = self.toks
        start, end = toks[first][2], toks[last][2]
        if self.regions or not 0 <= start <= end <= len(self.src):
            # Inside what a command of the note stands for there is no source to show: what it became is.
            text = "".join(tok[1] for tok in toks[first:last])
        else:
            text = self.src[start:end]
        lines = text.expandtabs(4).split("\n")
        while lines and not lines[0].strip():
            lines.pop(0)
        while lines and not lines[-1].strip():
            lines.pop()
        margin = min((len(line) - len(line.lstrip()) for line in lines if line.strip()), default=0)
        return "\n".join(line[margin:].rstrip() for line in lines)

    def env_language(self, name: str, pos: int, base: str) -> Node:
        """A part of the note that says which language it is in, or which way it is written.

        ``otherlanguage`` of babel, an environment of polyglossia named after
        its language, ``RTL`` and ``LTR`` of bidi. It is not a block itself:
        the blocks in it are the note's, each written the way the part says.
        """
        st = self.st
        if base == "otherlanguage":
            named = language_named(self.read_raw_arg())
        elif base in DIRECTION_ENVS:
            named = (st.language, DIRECTION_ENVS[base])
        else:
            self.read_optional_raw()  # \begin{hebrew}[numerals=hebrew]
            named = language_named(base)
        if named is not None:
            st.language, st.forced_dir = named
            st.bidi = st.bidi or named[1] == "rtl" or base in ("RTL", "LTR")
        children = self.parse_blocks(0)
        self.finish_env(name, pos)
        return Node("splice", children, pos)

    def env_theorem(self, name: str, pos: int, spec: Theorem) -> Node:
        st = self.st
        note = self.read_optional_inline()
        number = st.step(spec.counter) if spec.numbered else ""
        ident = f"{spec.counter}-{anchor_slug(number)}" if number else st.anonymous_id("thm")
        title = st.theorem_title(spec)
        what = theorem_kind(name, spec)
        st.current_ref = {"kind": "theorem", "num": number, "id": ident, "title": title, "what": what}
        outline_title = f"{title} {number}".strip()
        if note:
            outline_title += f" ({plain_text(note)})"
        st.outline.append({"level": 9, "kind": "theorem", "title": outline_title, "number": number,
                           "id": ident, "pos": pos, "line": st.lines.line(pos)})
        children = self.parse_blocks(0)
        self.finish_env(name, pos)
        return Node("theorem", children, pos, title=title, number=number, note=note,
                    style=spec.style, id=ident, env=name, what=what)

    def env_proof(self, name: str, pos: int, base: str) -> Node:
        heading = self.st.name(base)
        title = self.read_optional_inline()
        outer_qedhere = self.qedhere
        self.qedhere = False
        children = self.parse_blocks(0)
        self.finish_env(name, pos)
        node = Node("proof", children, pos, title=title, heading=heading, qed=name.startswith("proof") and not self.qedhere)
        self.qedhere = outer_qedhere
        return node

    def env_list(self, name: str, pos: int) -> Node:
        st = self.st
        toks = self.toks
        kind = LIST_KINDS[name]
        options = self.read_optional_raw()
        level = self.list_levels[kind]
        self.list_levels[kind] += 1
        fmt, start = parse_enum_options(options, level) if kind == "ol" else (None, 1)
        if fmt is not None and st.language == "he":
            fmt.hebrew = True
        counter = start - 1
        items: list[Node] = []
        warned = False
        while True:
            self.skip_blank()
            tok_kind, text, tok_pos = toks[self.i]
            if tok_kind == EOF or tok_kind == ENDOPT:
                break
            if tok_kind == CMD and text == "\\end":
                if self.block_end():
                    break
                continue
            if tok_kind == CMD and self.section_break(text[1:]):
                break
            if tok_kind == CMD and text == "\\item":
                self.i += 1
                label = self.read_optional_inline()
                number = None
                if kind == "ol" and label is None:
                    counter += 1
                    number = fmt.label(counter)
                    st.current_ref = {"kind": "item", "num": fmt.number(counter), "id": "", "title": ""}
                children = self.parse_blocks(S_ITEM)
                item = Node("item", children, tok_pos, label=label, number=number)
                item.end = toks[self.i][2]
                items.append(item)
                continue
            if not warned:
                warned = True
                st.diag("warning", "missing-item", f"content in {{{name}}} must come after an \\item", tok_pos, tok_pos + 1)
            before, expansions = self.i, self.expansions
            children = self.parse_blocks(S_ITEM)
            if children:
                items.append(Node("item", children, tok_pos, label=None, number=None, implicit=True))
            elif self.i == before and self.expansions == expansions:
                self.i += 1
        self.list_levels[kind] -= 1
        self.finish_env(name, pos)
        bullet = ITEMIZE_BULLETS[min(level, len(ITEMIZE_BULLETS) - 1)]
        return Node("list", items, pos, type=kind, bullet=bullet, level=level)

    def env_bibliography(self, name: str, pos: int) -> Node:
        st = self.st
        toks = self.toks
        if toks[self.i][0] == LBRACE:
            self.read_raw_arg()
        items: list[Node] = []
        while True:
            self.skip_blank()
            tok_kind, text, tok_pos = toks[self.i]
            if tok_kind == EOF or tok_kind == ENDOPT:
                break
            if tok_kind == CMD and text == "\\end":
                if self.block_end():
                    break
                continue
            if tok_kind == CMD and self.section_break(text[1:]):
                break
            if tok_kind == CMD and text == "\\bibitem":
                self.i += 1
                custom = self.read_optional_raw()
                key = self.read_raw_arg().strip()
                label = custom or str(len(items) + 1)
                st.bib[key] = label
                children = self.parse_blocks(S_ITEM)
                items.append(Node("bibitem", children, tok_pos, key=key, label=label))
                continue
            before, expansions = self.i, self.expansions
            self.parse_blocks(S_ITEM)
            if self.i == before and self.expansions == expansions:
                self.i += 1
        self.finish_env(name, pos)
        return Node("bibliography", items, pos, heading=st.name("references"))

    def env_float(self, name: str, pos: int) -> Node:
        base = name.rstrip("*")
        kind = "table" if "table" in base else "figure"
        if base == "wrapfigure":
            self.discard_args("omom")
        elif base in ("subfigure", "subtable"):
            self.discard_args("om")
        else:
            self.read_optional_raw()
        self.float_stack.append({"kind": kind, "id": None, "sub": base.startswith("sub")})
        children = self.parse_blocks(0)
        info = self.float_stack.pop()
        align = self.finish_env(name, pos)
        return Node("float", children, pos, type=kind, id=info["id"], align=align, sub=info["sub"])

    def env_tabular(self, name: str, pos: int) -> Node:
        toks = self.toks
        if name in ("tabular*", "tabularx", "tabulary"):
            self.read_raw_arg()
        self.read_optional_raw()
        columns = parse_colspec(self.read_raw_arg())
        rows: list[dict] = []
        cells: list[Node] = []
        rule = ""
        while True:
            self.skip_blank()
            kind, text, tok_pos = toks[self.i]
            if kind == EOF or kind == ENDOPT:
                break
            if kind == CMD and text == "\\end":
                if self.block_end():
                    break
                continue
            if kind == CMD and self.section_break(text[1:]):
                break
            if kind == CMD and text[1:] in TABLE_RULES:
                self.i += 1
                rule_name = text[1:]
                if rule_name in ("hline", "midrule"):
                    rule = rule or "thin"
                elif rule_name in ("toprule", "bottomrule"):
                    rule = "thick"
                elif rule_name == "cmidrule":
                    if toks[self.i][1] == "(":
                        while toks[self.i][0] not in (LBRACE, EOF, PAR):
                            self.i += 1
                    self.discard_args("om")
                elif rule_name == "cline" or rule_name == "hhline":
                    self.discard_args("m")
                elif rule_name == "specialrule":
                    self.discard_args("mmm")
                elif rule_name == "addlinespace":
                    self.read_optional_raw()
                continue
            before, expansions = self.i, self.expansions
            content = self.parse_inline(S_CELL)
            cells.append(self.make_cell(content, tok_pos))
            kind, text, _ = toks[self.i]
            if kind == AMP:
                self.i += 1
                continue
            if kind == CSYM and text == "\\\\":
                self.i += 1
                self.eat_star()
                self.skip_break_length()
                rows.append({"cells": cells, "rule": rule})
                cells = []
                rule = ""
                continue
            if self.i == before and self.expansions == expansions and kind not in (EOF, ENDOPT) and not (
                    kind == CMD and (text == "\\end" or text[1:] in TABLE_RULES or self.section_break(text[1:]))):
                self.i += 1  # something a cell cannot hold: skip it
        if cells and not (len(cells) == 1 and not cells[0].children):
            rows.append({"cells": cells, "rule": rule})
            rule = ""
        self.finish_env(name, pos)
        return Node("table", None, pos, rows=rows, columns=columns, last_rule=rule)

    def make_cell(self, content: list, pos: int) -> Node:
        lo, hi = 0, len(content)
        while lo < hi and content[lo] == " ":
            lo += 1
        while hi > lo and content[hi - 1] == " ":
            hi -= 1
        content = content[lo:hi]
        if len(content) == 1 and type(content[0]) is not str and content[0].kind == "multicol":
            inner = content[0]
            return Node("cell", inner.children, pos, span=inner.a["span"], align=inner.a["align"])
        return Node("cell", content, pos, span=1, align=None)

    # ── inline command handlers ───────────────────────────────────────────

    def h_style(self, out, stop, name, pos) -> bool:
        self.i += 1
        if name in ("makebox", "framebox"):
            self.read_optional_raw()
            self.read_optional_raw()
        out.append(Node("style", self.read_inline_arg(), pos, s=STYLE_COMMANDS[name]))
        return True

    def rest_of_group(self, stop: int) -> list:
        """What a declaration such as ``\\bfseries`` applies to: the rest of the group."""
        if self.depth >= MAX_DEPTH:
            return []  # hundreds of declarations in one group: the extra ones change nothing
        self.depth += 1
        rest = self.parse_inline(stop)
        self.depth -= 1
        return rest

    def h_declaration(self, out, stop, name, pos) -> bool:
        self.i += 1
        self.skip_ws()
        rest = self.rest_of_group(stop)
        if rest:
            out.append(Node("style", rest, pos, s=DECLARATIONS[name]))
        return True

    def h_size(self, out, stop, name, pos) -> bool:
        self.i += 1
        self.skip_ws()
        rest = self.rest_of_group(stop)
        if rest:
            out.append(Node("size", rest, pos, s=name))
        return True

    def h_color(self, out, stop, name, pos) -> bool:
        self.i += 1
        model = self.read_optional_raw()
        spec = self.read_raw_arg()
        color = resolve_color(spec, model)
        if color is None:
            self.st.diag("warning", "unknown-color", f"unknown colour '{spec}'", pos, pos + len(name) + 1)
        if name == "color":
            self.skip_ws()
            rest = self.rest_of_group(stop)
            if rest:
                out.append(Node("color", rest, pos, color=color))
            return True
        if name == "fcolorbox":
            background = resolve_color(self.read_raw_arg())
            out.append(Node("colorbox", self.read_inline_arg(), pos, color=background, frame=color))
            return True
        kind = "colorbox" if name == "colorbox" else "color"
        out.append(Node(kind, self.read_inline_arg(), pos, color=color))
        return True

    def h_href(self, out, stop, name, pos) -> bool:
        self.i += 1
        self.read_optional_raw()
        url = self.read_raw_arg().strip()
        if name == "href":
            children = self.read_inline_arg()
        else:
            children = [url]
        safe = safe_url(url.replace("\\%", "%").replace("\\#", "#").replace("\\_", "_").replace("\\&", "&"))
        if safe is None:
            self.st.diag("warning", "unsafe-url", "this link type is not allowed and was disabled", pos, pos + len(name) + 1)
        out.append(Node("link", children, pos, url=safe, mono=name != "href"))
        return True

    def h_label(self, out, stop, name, pos) -> bool:
        self.i += 1
        self.st.add_label(self.read_raw_arg(), pos)
        return True

    def h_ref(self, out, stop, name, pos) -> bool:
        self.i += 1
        self.eat_star()
        key = self.read_raw_arg().strip()
        self.st.ref_uses.append((key, pos, self.toks[self.i][2]))
        out.append(Node("ref", None, pos, key=key, style=name, lang=self.st.language))
        return True

    def h_cite(self, out, stop, name, pos) -> bool:
        self.i += 1
        self.eat_star()
        note = self.read_optional_inline()
        second = self.read_optional_inline()
        if second is not None:
            note = second  # \cite[see][p. 3]{key}: the second one is the post-note
        keys = [k.strip() for k in self.read_raw_arg().split(",") if k.strip()]
        out.append(Node("cite", None, pos, keys=keys, note=note))
        return True

    def h_footnote(self, out, stop, name, pos) -> bool:
        self.i += 1
        self.read_optional_raw()
        children = self.read_inline_arg()
        self.st.footnotes.append(children)
        self.st.footnote_dirs.append(self.st.forced_dir)
        out.append(Node("fnref", None, pos, n=len(self.st.footnotes)))
        return True

    def h_break(self, out, stop, name, pos) -> bool:
        self.i += 1
        self.read_optional_raw()
        self.skip_ws()
        out.append(Node("br"))
        return True

    def h_noindent(self, out, stop, name, pos) -> bool:
        self.i += 1
        self.skip_ws()
        if name == "noindent":
            self.noindent = True
        return True

    def h_hspace(self, out, stop, name, pos) -> bool:
        self.i += 1
        self.eat_star()
        if name == "hfill":
            out.append(Node("hspace", None, pos, width=None))
            self.skip_ws()
            return True
        width = css_length(self.read_raw_arg())
        if width:
            out.append(Node("hspace", None, pos, width=width))
        return True

    def h_phantom(self, out, stop, name, pos) -> bool:
        self.i += 1
        out.append(Node("style", self.read_inline_arg(), pos, s="phantom"))
        return True

    def h_includegraphics(self, out, stop, name, pos) -> bool:
        self.i += 1
        self.eat_star()
        options = self.read_optional_raw() or ""
        path = self.read_raw_arg().strip()
        width = None
        match = re.search(r"width\s*=\s*([^,\]]+)", options)
        if match:
            width = css_length(match.group(1))
        else:
            match = re.search(r"scale\s*=\s*([\d.]+)", options)
            if match:
                try:
                    width = f"{float(match.group(1)) * 100:g}%"
                except ValueError:
                    width = None
        src = safe_image_src(path)
        if src is None:
            self.st.diag("info", "image-not-loaded", f"'{path}' is a local file; only web images can be shown", pos,
                         pos + len(name) + 1)
        out.append(Node("image", None, pos, src=src, path=path, width=width))
        return True

    def h_logo(self, out, stop, name, pos) -> bool:
        self.i += 1
        self.skip_ws()
        out.append(Node("logo", None, pos, text=name))
        return True

    def h_today(self, out, stop, name, pos) -> bool:
        st = self.st
        self.i += 1
        self.skip_ws()
        text = st.today()
        if st.opts.today is None and DIRECTION_OF[st.language] == "rtl":
            # "1 באפריל 2030" is one thing written from the right, wherever it stands: in a
            # sentence written from the left its year would come to stand before its month.
            out.append(Node("bdi", [text], pos, dir="rtl", lang=None))
        else:
            out.append(text)
        return True

    def h_name(self, out, stop, name, pos) -> bool:
        """``\\proofname``, ``\\figurename``...: what the thing is called in the language of the note."""
        self.i += 1
        self.skip_ws()
        out.append(self.st.name(NAME_COMMANDS[name]))
        return True

    # languages and directions ---------------------------------------------

    def h_selectlanguage(self, out, stop, name, pos) -> bool:
        st = self.st
        self.i += 1
        named = language_named(self.read_raw_arg())
        if named is None:
            return True
        # In a group or in an argument it is the language of that, and not of the note.
        first = st.main_language is None and not self.env_stack and not self.groups
        if first and all(type(part) is str and not part.strip() for part in out):
            st.declare_language(*named)  # before the first word: it is the language of the note
        else:
            if first:
                st.main_language = st.language  # the note began in another: from here on it is in this one
            st.language = named[0]
            st.bidi = st.bidi or named[1] == "rtl"
        return True

    def h_mainlanguage(self, out, stop, name, pos) -> bool:
        """``\\setmainlanguage{hebrew}`` and ``\\setdefaultlanguage{hebrew}`` of polyglossia."""
        self.i += 1
        self.read_optional_raw()
        named = language_named(self.read_raw_arg())
        if named is not None:
            self.st.declare_language(*named)
        return True

    def h_setdirection(self, out, stop, name, pos) -> bool:
        """``\\setRTL`` and ``\\setLTR`` of bidi, ``\\sethebrew`` and ``\\unsethebrew`` of babel:
        from here on, and until the environment ends, blocks are written that way."""
        st = self.st
        self.i += 1
        self.skip_ws()
        st.bidi = True
        st.forced_dir = "rtl" if name in ("setRTL", "setRL", "sethebrew") else "ltr"
        if name == "sethebrew":
            st.language = "he"
        elif name == "unsethebrew":
            st.language = "en"
        return True

    def h_direction(self, out, stop, name, pos) -> bool:
        """Words written the other way inside a sentence: ``\\L{...}`` and ``\\R{...}`` of babel,
        ``\\LR``, ``\\RL``, ``\\LRE`` and ``\\RLE`` of bidi."""
        st = self.st
        toks = self.toks
        if not self.directed() or toks[self.i + 1][0] != LBRACE or (name == "L" and toks[self.i + 2][0] == RBRACE):
            # A note that has no direction to speak of has none of these: \L is the
            # letter Ł there, and the others are as unknown as LaTeX finds them.
            if name != "L":
                side = "left" if name in ("LR", "LRE") else "right"
                hint = (f"\\{name}{{...}} writes words from the {side} in a note that holds text written from the right, "
                        "names a language that is, or loads the package bidi.")
                if name == "R":
                    hint += " For the real numbers, define it: \\newcommand{\\R}{\\mathbb{R}}"
                return self.unknown_command(out, name, pos, hint)
            self.i += 1
            self.skip_ws()
            out.append(TEXT_SYMBOLS[name])
            return True
        st.bidi = True  # from here on there is something written against the rest
        self.i += 1
        direction = "ltr" if name in ("L", "LR", "LRE") else "rtl"
        out.append(Node("bdi", self.read_inline_arg(), pos, dir=direction, lang=None))
        return True

    def directed(self) -> bool:
        """Whether the note has to do with a direction: ``\\R{...}`` and its like are commands in one.

        A note has if it holds a letter written from the right, is set to
        such a language or direction, or names one, or anything of the
        package bidi, wherever in it: what is said further down counts as well.
        """
        st = self.st
        if st.bidi:
            return True
        if st.direction_signs is None:
            st.direction_signs = (st.opts.direction == "rtl" or mentions_direction(self.src)
                                  or mentions_direction(st.opts.preamble))
        return st.direction_signs

    def h_foreign(self, out, stop, name, pos) -> bool:
        """``\\foreignlanguage{hebrew}{...}``, ``\\texthebrew{...}``, ``\\textenglish{...}``: words of another language."""
        st = self.st
        self.i += 1
        self.read_optional_raw()
        called = self.read_raw_arg() if name == "foreignlanguage" else name[4:]
        named = language_named(called)
        saved = st.language
        if named is not None:
            st.language = named[0]
            st.bidi = st.bidi or named[1] == "rtl"
        children = self.read_inline_arg()
        st.language = saved
        if named is None:
            out.extend(children)
        else:
            out.append(Node("bdi", children, pos, dir=named[1], lang=tag_named(called)))
        return True

    def h_ensuremath(self, out, stop, name, pos) -> bool:
        self.i += 1
        raw = self.read_raw_arg()
        out.append(self.make_inline_math(tokenize(raw, pos)[:-1], pos))
        return True

    def h_qed(self, out, stop, name, pos) -> bool:
        self.i += 1
        self.skip_ws()
        if name == "qedhere":
            self.qedhere = True
        out.append(Node("qed"))
        return True

    def h_multicolumn(self, out, stop, name, pos) -> bool:
        self.i += 1
        count = self.read_raw_arg()
        spec = self.read_raw_arg()
        try:
            span = max(1, min(50, int(count)))
        except ValueError:
            span = 1
        align = next((ch for ch in spec if ch in "lcr"), None)
        out.append(Node("multicol", self.read_inline_arg(), pos, span=span if name == "multicolumn" else 1, align=align))
        return True

    def h_centering(self, out, stop, name, pos) -> bool:
        self.i += 1
        self.skip_ws()
        if self.env_stack:
            self.env_stack[-1][2] = {"centering": "center", "raggedright": "left", "raggedleft": "right"}[name]
        return True

    def h_and(self, out, stop, name, pos) -> bool:
        self.i += 1
        self.skip_ws()
        out.append(Node("authorsep"))
        return True

    def h_todo(self, out, stop, name, pos) -> bool:
        self.i += 1
        self.read_optional_raw()
        out.append(Node("style", ["TODO: "] + self.read_inline_arg(), pos, s="todo"))
        return True

    def h_input(self, out, stop, name, pos) -> bool:
        self.i += 1
        path = self.read_raw_arg().strip()
        self.st.diag("info", "unsupported-input", f"\\{name}{{{path}}} is ignored: a note is a single file", pos,
                     pos + len(name) + 1)
        return True

    # definitions ----------------------------------------------------------

    def h_newcommand(self, out, stop, name, pos) -> bool:
        st = self.st
        self.i += 1
        self.eat_star()
        target = self.read_raw_arg().strip()
        nargs_raw = self.read_optional_raw()
        default = self.read_optional_raw() if nargs_raw is not None else None
        body = self.read_raw_arg()
        end = self.toks[self.i][2]
        if not re.fullmatch(r"\\[a-zA-Z@]+", target):
            st.diag("error", "bad-definition", f"\\{name} needs a command name such as \\foo", pos, end)
            return True
        try:
            nargs = max(0, min(9, int(nargs_raw))) if nargs_raw else 0
        except ValueError:
            nargs = 0
            st.diag("error", "bad-definition", "the number of arguments must be a digit from 1 to 9", pos, end)
        cname = target[1:]
        if name == "providecommand" and (cname in st.macros or cname in TEXT_SYMBOLS or (
                # \R{...} and its like are there to be kept only where they are commands at all
                cname in INLINE_COMMANDS and (INLINE_COMMANDS[cname] is not Parser.h_direction or self.directed()))):
            return True
        st.define_macro(cname, nargs, default, body)
        return True

    def h_def(self, out, stop, name, pos) -> bool:
        toks = self.toks
        self.i += 1
        self.skip_ws()
        kind, text, _ = toks[self.i]
        if kind != CMD:
            self.st.diag("error", "bad-definition", f"\\{name} must be followed by a command name", pos, pos + len(name) + 1)
            return True
        self.i += 1
        nargs = 0
        while toks[self.i][0] not in (LBRACE, EOF, PAR, ENDOPT):
            if toks[self.i][0] == HASH:
                nargs += 1
            self.i += 1
        body = self.read_raw_arg()
        self.st.define_macro(text[1:], min(nargs, 9), None, body)
        return True

    def h_let(self, out, stop, name, pos) -> bool:
        toks = self.toks
        self.i += 1
        self.skip_ws()
        kind, text, _ = toks[self.i]
        if kind != CMD:
            return True
        self.i += 1
        self.skip_ws()
        if toks[self.i][1] == "=":
            self.i += 1
            self.skip_ws()
        source_kind, source_text, _ = toks[self.i]
        if source_kind == CMD:
            self.i += 1
            macro = self.st.macros.get(source_text[1:])
            if macro is not None:
                self.st.define_macro(text[1:], macro.nargs, macro.default, macro.body)
            else:
                self.st.define_macro(text[1:], 0, None, source_text)
        return True

    def h_math_operator(self, out, stop, name, pos) -> bool:
        self.i += 1
        star = self.eat_star()
        target = self.read_raw_arg().strip()
        text = self.read_raw_arg()
        if re.fullmatch(r"\\[a-zA-Z@]+", target):
            self.st.define_operator(target[1:], text, star)
        else:
            self.st.diag("error", "bad-definition", "\\DeclareMathOperator needs a command name such as \\rank", pos,
                         self.toks[self.i][2])
        return True

    def h_paired_delimiter(self, out, stop, name, pos) -> bool:
        """``\\DeclarePairedDelimiter\\abs{\\lvert}{\\rvert}`` and ``...X\\inner[2]{\\langle}{\\rangle}{#1, #2}``."""
        self.i += 1
        extended = name.endswith("X")
        target = self.read_raw_arg().strip()
        nargs_raw = self.read_optional_raw() if extended else None
        left = self.read_raw_arg().strip()
        right = self.read_raw_arg().strip()
        body = self.read_raw_arg() if extended else "#1"
        end = self.toks[self.i][2]
        if not re.fullmatch(r"\\[a-zA-Z@]+", target):
            self.st.diag("error", "bad-definition", f"\\{name} needs a command name such as \\abs", pos, end)
            return True
        try:
            nargs = max(1, min(9, int(nargs_raw))) if nargs_raw else 1
        except ValueError:
            nargs = 1
            self.st.diag("error", "bad-definition", "the number of arguments must be a digit from 1 to 9", pos, end)
        self.st.define_paired(target[1:], left, right, nargs, body)
        return True

    def h_newtheorem(self, out, stop, name, pos) -> bool:
        st = self.st
        self.i += 1
        star = self.eat_star()
        env = self.read_raw_arg().strip()
        shared = self.read_optional_raw()
        title = self.read_raw_arg().strip()
        within = self.read_optional_raw()
        if not env:
            return True
        counter = env
        if shared and shared.strip() in st.theorems:
            counter = st.theorems[shared.strip()].counter
        elif shared:
            counter = shared.strip()
        st.counters.setdefault(counter, 0)
        if within and within.strip() in ("section", "chapter", "subsection"):
            st.within[counter] = "section"
        elif not shared:
            st.within.pop(counter, None)
        st.theorems[env] = Theorem(title, counter, st.within.get(counter), not star, st.theorem_style)
        return True

    def h_theoremstyle(self, out, stop, name, pos) -> bool:
        self.i += 1
        style = self.read_raw_arg().strip()
        self.st.theorem_style = style if style in ("plain", "definition", "remark") else "plain"
        return True

    def h_newenvironment(self, out, stop, name, pos) -> bool:
        self.i += 1
        self.eat_star()
        env = self.read_raw_arg().strip()
        nargs_raw = self.read_optional_raw()
        default = self.read_optional_raw() if nargs_raw is not None else None
        begin = self.read_raw_arg()
        end = self.read_raw_arg()
        try:
            nargs = max(0, min(9, int(nargs_raw))) if nargs_raw else 0
        except ValueError:
            nargs = 0
        if env:
            self.st.user_envs[env] = UserEnv(nargs, default, begin, end)
        return True

    def h_counter(self, out, stop, name, pos) -> bool:
        st = self.st
        self.i += 1
        counter = self.read_raw_arg().strip()
        if name in ("stepcounter", "refstepcounter"):
            amount = 1
        else:
            match = _INT_RE.search(self.read_raw_arg())
            amount = int(match.group()) if match else 0
        level = SECTION_LEVELS.get(counter)
        if level is not None:
            st.sections[level] = amount if name == "setcounter" else st.sections[level] + amount
        elif name == "setcounter" and counter == "secnumdepth":
            st.opts.secnum_depth = amount
        else:
            st.counters[counter] = amount if name == "setcounter" else st.counters.get(counter, 0) + amount
        return True

    def h_numberwithin(self, out, stop, name, pos) -> bool:
        self.i += 1
        counter = self.read_raw_arg().strip()
        parent = self.read_raw_arg().strip()
        if parent in ("section", "chapter", "subsection"):
            self.st.within[counter] = "section"
        return True

    def h_title_field(self, out, stop, name, pos) -> bool:
        self.i += 1
        self.read_optional_raw()
        setattr(self.st, name, self.read_inline_arg())
        return True

    def h_usepackage(self, out, stop, name, pos) -> bool:
        self.i += 1
        options = self.read_optional_raw() or ""
        names = [p.strip() for p in self.read_raw_arg().split(",") if p.strip()]
        if name == "documentclass":
            self.st.document_class = names[0] if names else None
            self.class_language = main_language_of(options)  # babel reads the options of the class too
        else:
            self.st.packages.extend(names)
            if "bidi" in names:
                self.st.bidi = True  # \LR{...} and \RL{...} are its commands, whatever the note is written in
            if "babel" in names:
                named = main_language_of(options) or self.class_language
                if named is not None:
                    self.st.declare_language(*named)
        return True

    # ── block command handlers ────────────────────────────────────────────

    def read_naming_arg(self) -> tuple[list, list]:
        """The argument of a heading or a caption, and the labels in it.

        ``\\caption{A circle.\\label{fig:circle}}`` names the figure, which
        gets its number only after the caption is read: the labels are kept
        until then (``name_held``).
        """
        st = self.st
        outer, st.held_labels = st.held_labels, []
        try:
            children = self.read_inline_arg()
        finally:
            held, st.held_labels = st.held_labels, outer
        return children, held

    def name_held(self, held: list) -> None:
        for key, pos in held:
            self.st.add_label(key, pos)

    def b_section(self, name: str, pos: int) -> Node:
        st = self.st
        self.i += 1
        star = self.eat_star()
        self.read_optional_raw()
        title, held = self.read_naming_arg()
        level = SECTION_LEVELS[name]
        numbered = not star and st.opts.number_sections and level <= st.opts.secnum_depth
        number = st.step_section(level, numbered)
        if number:
            ident = ("part-" if level < 0 else "sec-") + anchor_slug(number)
        else:
            st.unnumbered_headings += 1
            ident = f"sec-u{st.unnumbered_headings}"
        text = plain_text(title)
        st.current_ref = {"kind": "section", "num": number, "id": ident, "title": text}
        self.name_held(held)
        st.outline.append({"level": level, "kind": "section", "title": text, "number": number, "id": ident,
                           "pos": pos, "line": st.lines.line(pos)})
        return Node("heading", title, pos, level=level, number=number, id=ident)

    def b_maketitle(self, name: str, pos: int) -> Node:
        self.i += 1
        return Node("titleblock", None, pos)

    def b_toc(self, name: str, pos: int) -> Node:
        self.i += 1
        return Node("toc", None, pos, heading=self.st.name("contents"))

    def b_caption(self, name: str, pos: int) -> Node:
        st = self.st
        self.i += 1
        self.eat_star()
        self.read_optional_raw()
        children, held = self.read_naming_arg()
        label = None
        if self.float_stack and not self.float_stack[-1]["sub"]:
            info = self.float_stack[-1]
            number = st.step(info["kind"])
            title = st.name(info["kind"])
            info["id"] = info["id"] or f"{info['kind'][:3]}-{anchor_slug(number)}"
            st.current_ref = {"kind": info["kind"], "num": number, "id": info["id"], "title": title}
            label = f"{title} {number}"
        self.name_held(held)
        return Node("caption", children, pos, label=label)

    def b_vspace(self, name: str, pos: int) -> Node | None:
        self.i += 1
        if name == "vspace":
            self.eat_star()
            height = css_length(self.read_raw_arg())
        else:
            height = {"smallskip": "0.4em", "medskip": "0.8em", "bigskip": "1.4em"}[name]
        return Node("vspace", None, pos, height=height) if height else None

    def b_rule(self, name: str, pos: int) -> Node:
        self.i += 1
        if name == "rule":
            self.read_optional_raw()
            self.read_raw_arg()
            self.read_raw_arg()
        return Node("hr", None, pos)

    def b_pagebreak(self, name: str, pos: int) -> Node:
        self.i += 1
        self.read_optional_raw()
        return Node("pagebreak", None, pos)

    def b_appendix(self, name: str, pos: int) -> None:
        st = self.st
        self.i += 1
        st.appendix = True
        st.sections[0 if st.sections[0] else 1] = 0
        return None


INLINE_COMMANDS: dict = {}
for _name in STYLE_COMMANDS:
    INLINE_COMMANDS[_name] = Parser.h_style
for _name in DECLARATIONS:
    INLINE_COMMANDS[_name] = Parser.h_declaration
for _name in SIZE_COMMANDS:
    INLINE_COMMANDS[_name] = Parser.h_size
for _name in ("color", "textcolor", "colorbox", "fcolorbox"):
    INLINE_COMMANDS[_name] = Parser.h_color
for _name in ("href", "url", "nolinkurl"):
    INLINE_COMMANDS[_name] = Parser.h_href
for _name in REF_COMMANDS:
    INLINE_COMMANDS[_name] = Parser.h_ref
for _name in ("cite", "citep", "citet", "citeauthor", "citeyear", "parencite", "textcite", "autocite", "footcite"):
    INLINE_COMMANDS[_name] = Parser.h_cite
for _name in ("newline", "linebreak"):
    INLINE_COMMANDS[_name] = Parser.h_break
for _name in ("noindent", "indent"):
    INLINE_COMMANDS[_name] = Parser.h_noindent
for _name in ("hspace", "hfill"):
    INLINE_COMMANDS[_name] = Parser.h_hspace
for _name in ("phantom", "hphantom", "vphantom"):
    INLINE_COMMANDS[_name] = Parser.h_phantom
for _name in ("LaTeX", "TeX", "LaTeXe"):
    INLINE_COMMANDS[_name] = Parser.h_logo
for _name in ("qed", "qedhere", "qedsymbol"):
    INLINE_COMMANDS[_name] = Parser.h_qed
for _name in ("multicolumn", "multirow"):
    INLINE_COMMANDS[_name] = Parser.h_multicolumn
for _name in ("centering", "raggedright", "raggedleft"):
    INLINE_COMMANDS[_name] = Parser.h_centering
for _name in ("newcommand", "renewcommand", "providecommand", "DeclareRobustCommand"):
    INLINE_COMMANDS[_name] = Parser.h_newcommand
for _name in ("def", "gdef", "edef", "xdef"):
    INLINE_COMMANDS[_name] = Parser.h_def
for _name in ("newenvironment", "renewenvironment"):
    INLINE_COMMANDS[_name] = Parser.h_newenvironment
for _name in ("setcounter", "addtocounter", "stepcounter", "refstepcounter"):
    INLINE_COMMANDS[_name] = Parser.h_counter
for _name in ("title", "author", "date"):
    INLINE_COMMANDS[_name] = Parser.h_title_field
for _name in ("usepackage", "documentclass"):
    INLINE_COMMANDS[_name] = Parser.h_usepackage
for _name in ("input", "include", "subfile", "import"):
    INLINE_COMMANDS[_name] = Parser.h_input
for _name in ("todo", "fixme"):
    INLINE_COMMANDS[_name] = Parser.h_todo
for _name in NAME_COMMANDS:
    INLINE_COMMANDS[_name] = Parser.h_name
for _name in ("setmainlanguage", "setdefaultlanguage"):
    INLINE_COMMANDS[_name] = Parser.h_mainlanguage
for _name in ("setRTL", "setLTR", "setRL", "setLR", "sethebrew", "unsethebrew"):
    INLINE_COMMANDS[_name] = Parser.h_setdirection
for _name in ("L", "R", "LR", "RL", "LRE", "RLE"):
    INLINE_COMMANDS[_name] = Parser.h_direction
for _name in ("foreignlanguage", "texthebrew", "textenglish", "textarabic"):
    INLINE_COMMANDS[_name] = Parser.h_foreign
INLINE_COMMANDS.update({
    "label": Parser.h_label, "footnote": Parser.h_footnote, "includegraphics": Parser.h_includegraphics,
    "today": Parser.h_today, "ensuremath": Parser.h_ensuremath, "and": Parser.h_and,
    "let": Parser.h_let, "DeclareMathOperator": Parser.h_math_operator, "newtheorem": Parser.h_newtheorem,
    "DeclarePairedDelimiter": Parser.h_paired_delimiter, "DeclarePairedDelimiterX": Parser.h_paired_delimiter,
    "theoremstyle": Parser.h_theoremstyle, "numberwithin": Parser.h_numberwithin,
    "selectlanguage": Parser.h_selectlanguage,
})

BLOCK_COMMANDS: dict = {name: Parser.b_section for name in SECTION_LEVELS}
BLOCK_COMMANDS.update({
    "maketitle": Parser.b_maketitle, "tableofcontents": Parser.b_toc, "caption": Parser.b_caption,
    "vspace": Parser.b_vspace, "smallskip": Parser.b_vspace, "medskip": Parser.b_vspace,
    "bigskip": Parser.b_vspace, "hrule": Parser.b_rule, "rule": Parser.b_rule,
    "hrulefill": Parser.b_rule, "newpage": Parser.b_pagebreak, "clearpage": Parser.b_pagebreak,
    "pagebreak": Parser.b_pagebreak, "cleardoublepage": Parser.b_pagebreak, "appendix": Parser.b_appendix,
})

#: Every command name the text-mode parser understands (used for diagnostics
#: and by the completion engine).
KNOWN_TEXT_COMMANDS = (
    set(INLINE_COMMANDS) | set(BLOCK_COMMANDS) | set(TEXT_SYMBOLS) | set(NOOP_COMMANDS) | set(ACCENTS)
    | {"begin", "end", "item", "bibitem", "par"}
)
