"""Lessons: what one asks of a note, and whether the note has it.

A goal says what it wants in LaTeX, with ``...`` where anything may stand::

    \\textbf{important}
    \\[ \\frac{...}{...} \\]
    \\begin{enumerate} \\item ... \\item ... \\item ... \\end{enumerate}

The pattern is read by the parser that reads the note, and is then looked for
in what the note *is*, not in how it was typed. ``{\\bfseries important}`` is
bold as well; ``x^{2}`` is ``x^2`` and ``\\frac ab`` is ``\\frac{a}{b}``; a
command the note defines is what it stands for; and more than was asked for is
never wrong. A lesson therefore has as many right answers as LaTeX has ways of
writing the thing, and nobody is told to type one of them.

Three things are compared:

*blocks*
    A heading is a heading of that level, a list a list of that kind with at
    least those items in that order, a theorem a theorem of that environment.
    Blocks that a pattern names one after another are found in that order,
    at any depth: a formula asked for may stand in an item of a list.

*words*
    Letters are compared without their case and without the punctuation
    around them, each word with the styles it is written in. A pattern in
    bold is met by words that are bold, whatever else they are.

*formulas*
    Spacing, sizes of delimiters and braces around a single thing say nothing
    (``_tidy``). What is left is looked for anywhere in a formula of the
    note, also inside a fraction or under a root, unless the goal is
    ``exact``. A pattern that says ``\\left`` or ``\\right`` asks for them.
    What KaTeX prints the same is the same: a sign typed as it looks
    (``≤``, ``ε``, ``ℕ``) and the shorthand it knows (``\\N``, ``\\Bbb``).

A goal that asks for commands of the note's own (``uses``) *and* for a formula
(``want``) asks one thing: that the formula is written with them. A formula
is, when one of them is used in it and nothing they stand for is typed out in
it as well: ``\\abs{xy} = |x| |y|`` is not yet written with ``\\abs``.

The second half of the module reads a lesson from its file (``read_lesson``)
and says what is wrong with one (``lesson_problems``): the tests ask that of
every lesson that comes with Lemma.
"""

from __future__ import annotations

import re

from .render import BLOCK_KINDS
from .state import THEOREM_KINDS, Node, plain_text

#: In a pattern: anything, of any length. Also written as the one character.
DOTS = ("...", "\u2026")
RUN = "\0run"   # in a formula: any number of things
ARG = "\0arg"   # in a formula: exactly one thing, as an argument is

#: Styles that look alike are one style: a goal is about what is on the page.
STYLE_OF = {"i": "em", "sl": "em", "em": "em"}
#: Inline things that are neither words nor containers of words, and say nothing.
SILENT = frozenset({"br", "hspace", "parbreak", "qed", "authorsep"})

_EDGE = ".,;:!?()[]\"'`\u201c\u201d\u2018\u2019\u00ab\u00bb*"
_SPLIT = re.compile(r"[\s\u00a0\u2014\u2013]+")

# An atom of a line of text: (what it is, its value, more about it, its styles, where its styles begin).
T, V, X, S, R = range(5)
WORD, MATH, THING, MANY, ONE = "w", "m", "n", "*", "+"
NO_STYLES: frozenset = frozenset()

# ── formulas ────────────────────────────────────────────────────────────────

_TOKEN = re.compile(r"\\(?:begin|end)\{[A-Za-z]+\*?\}|\\[A-Za-z]+|#[1-9]|\\.|\u2026|\.\.\.|\s+|.", re.S)
#: The environments a displayed formula is written in: the frame, not the formula.
_FRAMES = frozenset({"equation", "align", "gather", "multline", "flalign", "alignat", "displaymath", "eqnarray", "math"})
#: Commands whose argument is not part of the formula.
_UNSAID = frozenset({"\\tag", "\\label"})
#: Delimiters as tall as what they hold: they say something where the pattern says them.
_SIZED = frozenset({"\\left", "\\right", "\\middle"})
_DROPPED = frozenset({
    "\\,", "\\;", "\\:", "\\!", "\\ ", "~", "\\quad", "\\qquad", "\\enspace", "\\thinspace",
    "\\big", "\\Big", "\\bigg", "\\Bigg", "\\bigl", "\\bigr", "\\Bigl", "\\Bigr",
    "\\biggl", "\\biggr", "\\Biggl", "\\Biggr", "\\bigm", "\\Bigm", "\\biggm", "\\Biggm",
    "\\displaystyle", "\\textstyle", "\\scriptstyle", "\\scriptscriptstyle", "\\limits", "\\nolimits",
    "\\nonumber", "\\notag", "\\mathstrut", "\\strut",
})
_SAME = {
    "\\le": "\\leq", "\\ge": "\\geq", "\\ne": "\\neq", "\\to": "\\rightarrow", "\\gets": "\\leftarrow",
    "\\leqslant": "\\leq", "\\geqslant": "\\geq",
    "\\dfrac": "\\frac", "\\tfrac": "\\frac", "\\dbinom": "\\binom", "\\tbinom": "\\binom",
    "\\lvert": "|", "\\rvert": "|", "\\vert": "|", "\\lVert": "\\|", "\\rVert": "\\|", "\\Vert": "\\|",
    "\\lbrace": "\\{", "\\rbrace": "\\}", "\\lbrack": "[", "\\rbrack": "]", "\\land": "\\wedge", "\\lor": "\\vee",
    "\\lnot": "\\neg", "\\implies": "\\Rightarrow", "\\iff": "\\Leftrightarrow", "\\colon": ":", "\\ldots": "\\dots",
    "\\cdots": "\\dots", "\\dotsc": "\\dots", "\\dotsb": "\\dots", "\\epsilon": "\\varepsilon", "\\emptyset": "\\varnothing",
    "\\mathbf": "\\bm", "\\boldsymbol": "\\bm", "\\ast": "*", "\\lt": "<", "\\gt": ">", "\\operatorname": "\\mathrm",
    "\\text": "\\mathrm", "\\textrm": "\\mathrm", "\\mathit": "\\mathrm",
    "\\Bbb": "\\mathbb", "\\bold": "\\bm", "\\frak": "\\mathfrak",
}
#: Signs typed as they look: KaTeX reads each as the command it is (the tests ask KaTeX).
SIGNS = dict(zip(*[iter((
    "α alpha β beta γ gamma δ delta ε varepsilon ϵ epsilon ζ zeta η eta θ theta ϑ vartheta ι iota κ kappa "
    "λ lambda μ mu ν nu ξ xi π pi ρ rho ϱ varrho σ sigma ς varsigma τ tau υ upsilon φ varphi ϕ phi χ chi ψ psi ω omega "
    "Γ Gamma Δ Delta Θ Theta Λ Lambda Ξ Xi Π Pi Σ Sigma Υ Upsilon Φ Phi Ψ Psi Ω Omega "
    "≤ leq ≥ geq ≠ neq ≈ approx ≡ equiv ≅ cong ∼ sim ∝ propto ∈ in ∉ notin ∋ ni ⊂ subset ⊃ supset ⊆ subseteq ⊇ supseteq "
    "∪ cup ∩ cap ∖ setminus × times ⋅ cdot ÷ div ± pm ∓ mp ∘ circ ⊕ oplus ⊗ otimes ∞ infty ∂ partial ∇ nabla "
    "∀ forall ∃ exists ¬ neg ∧ wedge ∨ vee ⇒ Rightarrow ⇐ Leftarrow ⇔ Leftrightarrow → rightarrow ← leftarrow "
    "↔ leftrightarrow ↦ mapsto ∑ sum ∏ prod ∫ int ℓ ell ℵ aleph ℏ hbar ⟨ langle ⟩ rangle ⌊ lfloor ⌋ rfloor ⌈ lceil ⌉ rceil "
    "∠ angle ° degree … ldots"
).split())] * 2))
_SAME.update({sign: _SAME.get("\\" + name, "\\" + name) for sign, name in SIGNS.items()})
#: What KaTeX reads as something longer, unless the note gives the name a meaning of its own.
SPELLED = {
    **{"\\" + name: ("\\mathbb", letter) for name, letter in (
        ("N", "N"), ("Z", "Z"), ("R", "R"), ("natnums", "N"), ("reals", "R"), ("Reals", "R"), ("cnums", "C"), ("Complex", "C"))},
    **{sign: ("\\mathbb", letter) for sign, letter in zip("ℕℤℚℝℂℍℙ", "NZQRCHP")},
}
#: Commands that say how what they are given is written: the two are one thing, in braces or not.
_FONTS = frozenset({"\\mathbb", "\\mathcal", "\\mathfrak", "\\mathscr", "\\mathsf", "\\mathtt", "\\mathrm", "\\bm"})
MAX_EXPANSION = 4000   # a note's own commands are followed this far, and no further
MAX_NEST = 48          # braces within braces are followed this deep
MAX_FORMULA = 4000     # a formula of more tokens than this is not compared


def _nest(tokens: list[str]) -> list:
    """Tokens as groups within groups. A brace that is never closed is closed at the end."""
    stack: list[list] = [[]]
    flat = 0  # braces opened deeper than is followed: what is in them stays where it is
    for token in tokens:
        if token == "{":
            if len(stack) > MAX_NEST:
                flat += 1
            else:
                stack.append([])
        elif token == "}":
            if flat:
                flat -= 1
            elif len(stack) > 1:
                group = stack.pop()
                stack[-1].append(group)
        else:
            stack[-1].append(token)
    while len(stack) > 1:
        group = stack.pop()
        stack[-1].append(group)
    return stack[0]


def _tokens(tex: str, pattern: bool) -> list[str]:
    out = []
    for token in _TOKEN.findall(tex):
        if token.isspace():
            continue
        if token in DOTS:
            out.extend([RUN] if pattern else list(token) if token == "..." else [token])
        elif token.startswith(("\\begin{", "\\end{")):
            if token[token.index("{") + 1:-1].rstrip("*") not in _FRAMES:
                out.append(token.replace("*", ""))
        else:
            out.append(token)
    return out


class _Expander:
    """Writes out the commands a note defines, and remembers which were used."""

    def __init__(self, macros: dict, used: set) -> None:
        self.macros = macros
        self.used = used          # in the note
        self.here: set = set()    # in the formula that is being written out
        self.left = MAX_EXPANSION

    def written_out(self, seq: list) -> tuple[list, frozenset]:
        """A formula with every command of the note's own written out, and which of them it used."""
        self.here = set()
        return self.expand(seq), frozenset(self.here)

    def expand(self, seq: list, depth: int = 0) -> list:
        out = []
        i = 0
        macros = self.macros
        while i < len(seq):
            atom = seq[i]
            i += 1
            if isinstance(atom, list):
                out.append(self.expand(atom, depth))
                continue
            macro = macros.get(atom[1:]) if atom[:1] == "\\" else None
            if macro is None:
                out.extend(SPELLED.get(atom, (atom,)))
                continue
            if depth > 12 or self.left <= 0:
                out.append(atom)
                continue
            args = seq[i:i + macro.nargs]
            if len(args) < macro.nargs:
                out.append(atom)   # typed, and its arguments not yet
                continue
            i += macro.nargs
            self.used.add(atom[1:])
            self.here.add(atom[1:])
            body = _nest(_tokens(macro.body, False))
            self.left -= len(body) + 1
            out.extend(self.expand(_filled(body, args), depth + 1))
        return out

    def typed(self, seq: list) -> list:
        """A formula as it was typed: the note's own commands stand in it as they were written."""
        out = []
        for atom in seq:
            if isinstance(atom, list):
                out.append(self.typed(atom))
            elif atom[:1] == "\\" and atom[1:] in self.macros:
                out.append(atom)
            else:
                out.extend(SPELLED.get(atom, (atom,)))
        return out


#: For a formula that is no note's: nothing of its own is written out, only what KaTeX spells.
_PLAIN = _Expander({}, set())


def _filled(body: list, args: list) -> list:
    out = []
    for atom in body:
        if isinstance(atom, list):
            out.append(_filled(atom, args))
        elif len(atom) == 2 and atom[0] == "#" and int(atom[1]) <= len(args):
            arg = args[int(atom[1]) - 1]
            out.extend(arg if isinstance(arg, list) else [arg])
        else:
            out.append(atom)
    return out


def _tidy(seq: list, sized: bool) -> list:
    """What is left of a formula when everything that says nothing is taken away."""
    out: list = []
    i = 0
    while i < len(seq):
        atom = seq[i]
        i += 1
        if isinstance(atom, list):
            inner = _tidy(atom, sized)
            if inner == [RUN]:
                out.append(ARG)          # {...}: one argument, whatever it is
            elif len(inner) == 1:
                out.append(inner[0])     # {x} is x
            else:
                out.append(inner)
        elif atom in _UNSAID:
            i += 1                       # and what it was given
        elif atom in _SIZED:
            if sized:
                out.append(atom)
            elif i < len(seq) and seq[i] == ".":
                i += 1                   # \left. is no delimiter at all
        elif atom == "\\\\" and (i == len(seq) or (type(seq[i]) is str and seq[i].startswith("\\end{"))):
            pass                         # a line that is ended and never begun is no line
        elif atom not in _DROPPED:
            out.append(_SAME.get(atom, atom))
    # \mathbb N is \mathbb{N}, and {\mathbb N} is: a font and what it is given are one thing.
    at = 0
    while at < len(out) - 1:
        if type(out[at]) is str and out[at] in _FONTS and out[at + 1] != RUN:
            out[at:at + 2] = [[out[at], out[at + 1]]]
        at += 1
    # x^2_i is x_i^2.
    for at in range(len(out) - 3):
        if out[at] == "^" and out[at + 2] == "_":
            out[at:at + 4] = [out[at + 2], out[at + 3], out[at], out[at + 1]]
    return out


def _unaligned(seq: list) -> list:
    return [_unaligned(atom) if isinstance(atom, list) else atom for atom in seq if atom != "&"]


def _holes(seq: list) -> list:
    """What a command stands for, as a pattern: anything where it is given something."""
    return [_holes(atom) if isinstance(atom, list) else RUN if len(atom) == 2 and atom[0] == "#" else atom
            for atom in seq]


def _says(seq: list) -> bool:
    return any(_says(atom) if isinstance(atom, list) else atom not in (RUN, ARG) for atom in seq)


class Formula:
    """A formula as it is compared: groups within groups, nothing in it that says nothing.

    Of a note's formula there are several readings: with the delimiters that
    grow (``\\left(``) said, for a pattern that says them, and without; with
    its ``&`` for a pattern that aligns, and without; and as it was typed,
    for a goal that asks what it was written with.
    """

    __slots__ = ("nested", "sized", "aligned", "used", "_typed", "_expander", "_forms")

    def __init__(self, tex: str, expander: _Expander | None = None, pattern: bool = False) -> None:
        tokens = _tokens(tex, pattern)
        if len(tokens) > MAX_FORMULA:
            tokens = []
        self._typed = _nest(tokens)
        self._expander = expander = expander or _PLAIN
        # ``used``: the note's own commands that are written out in it.
        self.nested, self.used = expander.written_out(self._typed)
        self.sized = pattern and any(token in _SIZED for token in tokens)
        self.aligned = "&" in tokens
        self._forms: dict = {}

    def form(self, sized: bool, aligned: bool = True) -> list:
        key = (sized, aligned)
        form = self._forms.get(key)
        if form is None:
            form = self._forms[key] = _tidy(self.nested, sized) if aligned else _unaligned(self.form(sized))
        return form

    def by_hand(self) -> list:
        """The formula as it was typed, with the note's own commands not written out."""
        form = self._forms.get("typed")
        if form is None:
            form = self._forms["typed"] = _tidy(self._expander.typed(self._typed), False)
        return form

    def within(self, found: Formula, exact: bool = False) -> bool:
        """Whether this pattern is in the formula ``found``."""
        # A pattern that aligns nothing does not ask where the note aligns: one line in align* is that line.
        pattern, formula = self.form(self.sized), found.form(self.sized, self.aligned)
        return _all(pattern, formula) if exact else _within(pattern, formula)

    def __repr__(self) -> str:  # pragma: no cover - debugging aid
        return f"Formula({self.form(self.sized)!r})"


def _alike(p, c) -> bool:
    if p == ARG:
        return True
    if isinstance(p, list):
        return isinstance(c, list) and _all(p, c)
    return p == c


def _all(pattern: list, found: list) -> bool:
    """All of ``found``, from its first thing to its last."""
    # The classic walk of a pattern with stars: one place to come back to is enough.
    i = j = 0
    star = back = -1
    while j < len(found):
        if i < len(pattern) and pattern[i] == RUN:
            star, back = i, j
            i += 1
        elif i < len(pattern) and _alike(pattern[i], found[j]):
            i += 1
            j += 1
        elif star >= 0:
            back += 1
            i, j = star + 1, back
        else:
            return False
    while i < len(pattern) and pattern[i] == RUN:
        i += 1
    return i == len(pattern)


def _within(pattern: list, found: list) -> bool:
    """Somewhere in ``found``, at any depth."""
    if _all([RUN, *pattern, RUN], found):
        return True
    return any(isinstance(atom, list) and _within(pattern, atom) for atom in found)


# ── words ───────────────────────────────────────────────────────────────────

def _is_dots(word: str) -> bool:
    return word.strip(",;:!?()") in DOTS


class _Reader:
    """Turns the parser's tree into what is compared."""

    def __init__(self, state, pattern: bool) -> None:
        self.state = state
        self.pattern = pattern
        self.used: set[str] = set()   # the note's own commands that its formulas use
        # A pattern has no commands of its own; what KaTeX spells out is spelled out in both.
        self.expander = _Expander({} if pattern else state.macros, self.used)
        self.said: list[str] = []     # the words of the note as they are on the page, punctuation and all
        self.spans = 0

    def math(self, node: Node) -> Formula:
        tex = "".join(part if type(part) is str else " " for part in node.a.get("parts", ()))
        formula = Formula(tex, self.expander, self.pattern)
        # A command of the note's own that stood in the text (\Z for \ensuremath{\mathbb{Z}}) is written
        # out by the parser: the formula that begins where it stood is written with it.
        sites = self.state.macro_sites.get(node.start)
        if sites:
            formula.used = formula.used | sites
        return formula

    def words(self, text: str, styles: frozenset, spans: dict, out: list) -> None:
        self.said.append(text)
        for raw in _SPLIT.split(text):
            if self.pattern and _is_dots(raw):
                out.append((MANY, None, None, styles, spans))
                continue
            word = raw.strip(_EDGE).casefold()
            if word:
                out.append((WORD, word, None, styles, spans))

    def atoms(self, children) -> list:
        out: list = []
        self._inline(children, NO_STYLES, {}, out)
        self.said.append("\n")
        return _stars(out) if self.pattern else out

    def _styled(self, style: str, styles: frozenset, spans: dict) -> tuple:
        self.spans += 1
        return styles | {style}, {**spans, style: self.spans}

    def _inline(self, children, styles: frozenset, spans: dict, out: list) -> None:
        for child in children:
            if type(child) is str:
                self.words(child, styles, spans, out)
                continue
            kind = child.kind
            if kind in SILENT:
                self.said.append(" ")
            elif kind == "style":
                code = child.a.get("s")
                quoted = code == "quote"   # \enquote: the marks are on the page, and nobody typed them
                if quoted:
                    self.said.append("\u201c")
                self._inline(child.children, *self._styled(STYLE_OF.get(code, code), styles, spans), out)
                if quoted:
                    self.said.append("\u201d")
            elif kind == "math":
                out.append((MATH, self.math(child), None, styles, spans))
            elif kind == "code":
                self.words(str(child.a.get("text", "")), *self._styled("tt", styles, spans), out)
            elif kind == "ref":
                out.append((THING, "ref", (child.a.get("style"), child.a.get("key")), styles, spans))
            elif kind == "bdi":
                self._inline(child.children, styles, spans, out)   # the same words, kept in their order
            elif child.children:
                # Something with words in it: a link, another size, another colour.
                self._inline(child.children, *self._styled(kind, styles, spans), out)
            else:
                out.append((THING, kind, None, styles, spans))

    def shapes(self, nodes) -> list:
        out: list = []
        for node in nodes:
            if type(node) is str:
                continue
            kind = node.kind
            if kind == "para":
                run: list = []
                # A paragraph begins once: what goes on after a displayed formula is the same paragraph.
                begins = not node.a.get("cont")
                for child in node.children:
                    if type(child) is not str and child.kind in BLOCK_KINDS:
                        begins = not self._text(run, out, begins) and begins
                        run = []
                        out.extend(self.shapes([child]))
                    else:
                        run.append(child)
                self._text(run, out, begins)
            elif kind == "heading":
                out.append(Shape("heading", key=node.a.get("level"), atoms=self.atoms(node.children)))
            elif kind == "dmath":
                out.append(Shape("dmath", key=str(node.a.get("env") or ""), math=self.math(node),
                                 num=str(node.a.get("num") or "")))
            elif kind == "list":
                # What an item is called (\item[...]) is said by the note as well.
                items = [Shape("item", atoms=self.atoms(item.a["label"]) if item.a.get("label") else None,
                               parts=self.shapes(item.children))
                         for item in node.children if type(item) is not str and item.kind == "item"]
                out.append(Shape("list", key=node.a.get("type"), parts=items))
            elif kind == "theorem":
                note = node.a.get("note")
                out.append(Shape("theorem", key=node.a.get("what") or node.a.get("env"),
                                 note=self.atoms(note) if note else None, parts=self.shapes(node.children)))
            elif kind == "titleblock":
                state = self.state
                out.append(Shape("titleblock", atoms=[atom for field in (state.title, state.author, state.date) if field
                                                      for atom in self.atoms(field)]))
            elif kind in ("proof", "item"):
                out.append(Shape(kind, parts=self.shapes(node.children)))
            elif kind == "env":
                out.append(Shape("env", key=node.a.get("name"), parts=self.shapes(node.children)))
            elif kind == "float":
                out.append(Shape("float", key=node.a.get("type"), parts=self.shapes(node.children)))
            elif kind == "table":
                rows = [Shape("row", parts=[Shape("cell", atoms=self.atoms(cell.children)) for cell in row.get("cells", ())])
                        for row in node.a.get("rows", ())]
                out.append(Shape("table", parts=rows))
            elif kind == "caption":
                out.append(Shape("caption", atoms=self.atoms(node.children)))
            elif kind == "verbatim":
                out.append(Shape("verbatim", key=" ".join(str(node.a.get("text", "")).split())))
            else:
                out.append(Shape(kind))
        return out

    def _text(self, run: list, out: list, begins: bool = True) -> bool:
        """The words of ``run`` as a block of text, if there are any: whether there were."""
        atoms = self.atoms(run)
        if atoms:
            out.append(Shape("text", key=None if begins else "cont", atoms=atoms))
        return bool(atoms)


def _stars(atoms: list) -> list:
    """A pattern's ``...`` as what it asks for: any words, and at least one where it is all that is styled so.

    ``\\textbf{...}`` asks for something in bold; ``\\emph{... limit ...}``
    for the word, emphasised, and whatever is emphasised with it.
    """
    out = []
    for at, atom in enumerate(atoms):
        if atom[T] != MANY:
            out.append(atom)
            continue
        styles = atom[S]
        beside = [atoms[k] for k in (at - 1, at + 1) if 0 <= k < len(atoms) and atoms[k][T] != MANY]
        if styles and not any(styles <= other[S] for other in beside):
            out.append((ONE, None, None, styles, None))
        out.append(atom)
    return out


class Shape:
    """A block as it is compared: what it is, and what is in it."""

    __slots__ = ("kind", "key", "atoms", "math", "note", "parts", "num")

    def __init__(self, kind: str, key=None, atoms: list | None = None, math: Formula | None = None,
                 note: list | None = None, parts: list | None = None, num: str = "") -> None:
        self.kind = kind
        self.key = key
        self.atoms = atoms
        self.math = math
        self.note = note
        self.parts = parts if parts is not None else []
        self.num = num   # of a displayed formula: the number it is printed with

    @property
    def anything(self) -> bool:
        """``...`` standing alone where a block could: whatever is there, or nothing."""
        return self.kind == "text" and _any_words(self.atoms)

    def __repr__(self) -> str:  # pragma: no cover - debugging aid
        return f"Shape({self.kind!r}, {self.key!r}, atoms={self.atoms!r}, math={self.math!r}, parts={self.parts!r})"


def _any_words(atoms: list) -> bool:
    return all(atom[T] == MANY and not atom[S] for atom in atoms)


# ── looking for a pattern ───────────────────────────────────────────────────

class _Written:
    """What a formula has to be written with: commands of the note's own (a goal with ``uses`` and ``want``).

    A formula is written with them when one of them is used in it, and nothing
    that they stand for is typed out in it as well.
    """

    def __init__(self, names, macros: dict) -> None:
        self.names = frozenset(names)
        self.bodies: list = []
        apart = _Expander(macros, set())   # what is followed here is not used by the note
        for name in sorted(self.names):
            macro = macros.get(name)
            if macro is None:
                continue
            typed = _holes(_nest(_tokens(macro.body, False)))
            for seq in (apart.typed(typed), apart.expand(typed)):
                body = _tidy(seq, False)
                if _says(body) and body not in self.bodies:
                    self.bodies.append(body)

    def wrote(self, formula: Formula) -> bool:
        if not formula.used & self.names:
            return False
        typed = formula.by_hand()
        return not any(_within(body, typed) for body in self.bodies)


class _Search:
    def __init__(self, exact: bool, written: _Written | None = None) -> None:
        self.exact = exact
        self.written = written
        self.known: dict = {}   # whether a block of the pattern fits a block of the note: asked once

    def math(self, p: Formula, c: Formula) -> bool:
        return p.within(c, self.exact) and (self.written is None or self.written.wrote(c))

    # words

    def atom(self, p: tuple, c: tuple) -> bool:
        if not p[S] <= c[S]:
            return False
        kind = p[T]
        if kind == ONE:
            return True
        if kind != c[T]:
            return False
        if kind == WORD:
            return p[V] == c[V]
        if kind == MATH:
            return self.math(p[V], c[V])
        if p[V] != c[V]:
            return False
        if p[V] == "ref":
            (style, key), (found_style, found_key) = p[X], c[X]
            return style in ("ref", found_style) and (key in DOTS or key == found_key)
        return True

    def ends(self, pattern: list, found: list) -> list:
        """For every place in ``found``: where ``pattern`` ends if it begins there, or -1."""
        size = len(found)
        after = list(range(size + 1))   # of the pattern that is left: nothing
        for p in reversed(pattern):
            here = [-1] * (size + 1)
            if p[T] == MANY:
                styles = p[S]
                here[size] = after[size]
                for j in range(size - 1, -1, -1):
                    # None of the words, if that will do; else this one and the same question after it.
                    here[j] = after[j] if after[j] >= 0 or not styles <= found[j][S] else here[j + 1]
            else:
                for j in range(size):
                    if after[j + 1] >= 0 and self.atom(p, found[j]):
                        here[j] = after[j + 1]
            after = here
        return after

    def times(self, pattern: list, found: list) -> int:
        """How often ``pattern`` stands in ``found``, no word counted twice."""
        if _any_words(pattern):
            return 1
        ends = self.ends(pattern, found)
        last = pattern[-1]
        styles = last[S] if last[T] == MANY else NO_STYLES
        count = start = 0
        while start < len(found):
            end = ends[start]
            if end < 0:
                start += 1
                continue
            count += 1
            if styles and end > 0:
                # \textbf{a b c} is in bold once, not three times: all of what is styled together.
                spans = found[end - 1][R]
                while end < len(found) and all(found[end][R].get(style) == spans.get(style) for style in styles):
                    end += 1
            start = max(end, start + 1)
        return count

    # blocks

    def fits(self, p: Shape, c: Shape) -> bool:
        # A list in a list in a list is looked for at every depth of a list in a list in a list:
        # without a memory, that is as many questions as there are ways to choose the depths.
        key = (id(p), id(c))
        known = self.known.get(key)
        if known is None:
            known = self.known[key] = self.fit(p, c)
        return known

    def fit(self, p: Shape, c: Shape) -> bool:
        if p.kind == "text":
            return c.atoms is not None and self.times(p.atoms, c.atoms) > 0
        if p.kind != c.kind:
            return False
        if p.kind in ("heading", "cell", "caption"):
            return p.key == c.key and self.times(p.atoms, c.atoms) > 0
        if p.kind == "dmath":
            if p.key == "equation":
                # equation asks for a number, whatever gives the formula one; equation* is \[ \].
                frame = bool(c.num) or not p.num
            else:
                frame = p.key in ("", "displaymath") or p.key == c.key
            return frame and self.math(p.math, c.math)
        if p.kind == "list":
            return p.key == c.key and self.in_order(p.parts, c.parts)
        if p.kind in ("table", "row"):
            return self.in_order(p.parts, c.parts)
        if p.kind == "theorem":
            if p.key != c.key or (p.note is not None and (c.note is None or self.times(p.note, c.note) == 0)):
                return False
            return self.deep(p.parts, c.parts) > 0
        if p.kind in ("item", "proof"):
            return self.deep(p.parts, c.parts) > 0
        if p.kind in ("env", "float"):
            return p.key == c.key and self.deep(p.parts, c.parts) > 0
        if p.kind == "verbatim":
            return p.key in DOTS or p.key == "" or p.key == c.key
        return True

    def in_order(self, pattern: list, found: list) -> bool:
        """The items of a list, the rows of a table: these, in this order, among those that are there."""
        k = 0
        for part in found:
            if k < len(pattern) and self.fits(pattern[k], part):
                k += 1
        return k == len(pattern)

    def deep(self, pattern: list, found: list) -> int:
        """How often the blocks of ``pattern`` are found one after another, at any depth."""
        wanted = [shape for shape in pattern if not shape.anything]
        if not wanted:
            return 1
        if len(wanted) == 1 and wanted[0].kind == "text":
            return sum(self.times(wanted[0].atoms, shape.atoms) for shape in _walk(found) if shape.atoms is not None)
        count = k = 0
        inside = -1   # the depth of the block found last: what comes after a block is not in it
        for shape, depth in _depths(found):
            if inside >= 0:
                if depth > inside:
                    continue
                inside = -1
            if self.fits(wanted[k], shape):
                k += 1
                if k == len(wanted):
                    count += 1
                    k = 0
                elif wanted[k - 1].kind != "text":
                    inside = depth
        return count


def _depths(shapes: list):
    """Every block and how deep it is, the one around before the ones inside, in the order of the note."""
    stack = [iter(shapes)]
    while stack:
        shape = next(stack[-1], None)
        if shape is None:
            stack.pop()
            continue
        yield shape, len(stack)
        if shape.parts:
            stack.append(iter(shape.parts))


def _walk(shapes: list):
    return (shape for shape, _depth in _depths(shapes))


# ── goals ───────────────────────────────────────────────────────────────────

_patterns: dict[str, list] = {}


def pattern_of(want: str) -> list:
    """The blocks a pattern asks for. A lesson asks the same thing at every keystroke: read once."""
    shapes = _patterns.get(want)
    if shapes is None:
        from .parser import Parser   # the parser reads patterns as it reads notes
        from .state import Options, State

        state = State(want, Options({}))
        state.quiet = True
        shapes = _Reader(state, True).shapes(Parser(want, state).parse_document())
        if len(_patterns) > 512:
            _patterns.clear()
        _patterns[want] = shapes
    return shapes


class Reading:
    """A note, read once, to be asked about as often as there are goals."""

    def __init__(self, source: str, raw_options: dict | None = None, parsed: tuple | None = None) -> None:
        if parsed is None:
            from .compiler import parse_note

            parsed = parse_note(source, raw_options)
        self.state, nodes = parsed   # ``parsed``: the note as the compiler has read it already
        reader = _Reader(self.state, False)
        self.shapes = reader.shapes(nodes)
        # What a footnote says is said by the note, though it is printed at its foot.
        self.shapes.extend(Shape("footnote", atoms=reader.atoms(note)) for note in self.state.footnotes)
        self.used = reader.used | self.state.used_macros
        self.said = " ".join("".join(reader.said).split()).casefold()

    def count(self, want: str, exact: bool = False, uses=()) -> int:
        """How often the note has what ``want`` asks for: in formulas written with ``uses``, if that is said."""
        written = _Written(uses, self.state.macros) if uses else None
        return _Search(exact, written).deep(pattern_of(want), self.shapes)

    def judge(self, goal: dict) -> dict:
        """Whether the note meets ``goal`` (see ``check``), and how often it has what the goal wants."""
        state = self.state
        met = True
        found = None
        uses = [str(name).lstrip("\\") for name in _listed(goal.get("uses"))]
        want = goal.get("want")
        if isinstance(want, str) and want.strip():
            absent = bool(goal.get("absent"))
            # Commands and a formula asked for together are one question: is it written with them?
            found = self.count(want, bool(goal.get("exact")), () if absent else uses)
            met = found == 0 if absent else found >= _at_least(goal.get("count"))
        name = goal.get("defines")
        if isinstance(name, str):
            macro = state.macros.get(name.lstrip("\\"))
            args = goal.get("args")
            met = met and macro is not None and (not isinstance(args, int) or macro.nargs == args)
        for name in uses:
            met = met and name in self.used
        kind = goal.get("refers")
        if isinstance(kind, str):
            kinds = set()
            for key, _start, _end in state.ref_uses:
                info = state.labels.get(key)
                if info and info.get("num"):   # by its number: what has none cannot be referred to
                    kinds.update((info["kind"], info.get("what")))
            met = met and (bool(kinds) if kind == "any" else kind in kinds)
        words = goal.get("words")
        if isinstance(words, int):
            # A word has a letter or a figure in it: a dash that stands alone is none.
            said = sum(1 for shape in _walk(self.shapes) if shape.atoms is not None for atom in shape.atoms
                       if atom[T] == WORD and any(sign.isalnum() for sign in atom[V]))
            found = said if found is None else found
            met = met and said >= words
        paragraphs = goal.get("paragraphs")
        if isinstance(paragraphs, int):
            there = _paragraphs(self.shapes)
            found = there if found is None else found
            met = met and there >= paragraphs
        for text in _listed(goal.get("text")):
            met = met and " ".join(str(text).split()).casefold() in self.said
        for thing in _listed(goal.get("has")):
            met = met and self.has(str(thing))
        language = goal.get("language")
        if isinstance(language, str):
            met = met and state.main_language == language
        if goal.get("clean"):
            met = met and not any(item["severity"] in ("error", "warning") for item in state.diagnostics)
        return {"met": bool(met), "found": found}


    def has(self, thing: str) -> bool:
        """Whether the note prints a ``title``, an ``author`` or a ``date`` of its own, or its ``contents``."""
        kinds = {shape.kind for shape in _walk(self.shapes)}
        if thing == "contents":
            return "toc" in kinds
        if thing not in HAS or "titleblock" not in kinds:
            return False
        state = self.state
        if thing == "date" and state.date is None:
            return bool(state.today(state.main_language))   # none was said: the day itself is printed
        return bool(plain_text(getattr(state, thing) or []).strip())


def _listed(value) -> list:
    return value if isinstance(value, list) else []


def _paragraphs(shapes: list) -> int:
    """How many paragraphs begin here: those of the note, and those in what only lays them out (center, quote)."""
    return sum(1 if shape.kind == "text" and shape.key != "cont" else _paragraphs(shape.parts) if shape.kind == "env" else 0
               for shape in shapes)


def _at_least(count) -> int:
    return count if isinstance(count, int) and not isinstance(count, bool) and count > 0 else 1


def check(source: str, goals: list, raw_options: dict | None = None, parsed: tuple | None = None) -> dict:
    """Which of ``goals`` the note ``source`` meets. ``parsed``: the note, if the compiler has read it already.

    A goal is a dict, and every key of it that is there has to hold:

    ``want``        a pattern (see the module); ``count`` times at least (1), or not at all if ``absent``;
                    ``exact`` if a formula has to be the pattern from end to end
    ``defines``     the name of a command the note has to define, with ``args`` arguments if that is said
    ``uses``        a list of commands of its own that the note has to use; with ``want``, the formulas
                    that are wanted count only where they are written with one of them (see the module)
    ``refers``      what a reference has to lead to by its number: a kind of thing (``equation``,
                    ``section``, ``theorem``, ...), a theorem environment (``lemma``, ``definition``, ...),
                    or ``any`` for whatever has a number and a label
    ``words``       how many words the note has to have at least
    ``paragraphs``  how many paragraphs
    ``text``        a list of what has to be on the page as it is written, punctuation and all
    ``has``         a list of what the note has to print: ``title``, ``author``, ``date``, ``contents``
    ``language``    the language the note has to be in (``en``, ``he``)
    ``clean``       the engine has no error and no warning to report

    A goal that is ``bonus`` is judged like the others and asked of nobody.

    Returns ``{"goals": [{"met": bool, "found": int | None}, ...], "done": bool}``:
    ``done`` when every goal that is not a bonus is met.
    """
    goals = goals if isinstance(goals, list) else []
    reading = Reading(source, raw_options, parsed)
    results = [reading.judge(goal) if isinstance(goal, dict) else {"met": False, "found": None} for goal in goals]
    asked = [result for goal, result in zip(goals, results) if not (isinstance(goal, dict) and goal.get("bonus"))]
    return {"goals": results, "done": bool(asked) and all(result["met"] for result in asked)}


# ── the file of a lesson ────────────────────────────────────────────────────

_DIRECTIVE = re.compile(r"^%!\s*([a-z]+)(?:[ \t]+(.*))?$")
BODIES = ("intro", "start", "solution")
#: What a goal can ask: the key, and what is written after it.
_FLAGS = ("absent", "exact", "clean")
_NUMBERS = ("count", "words", "paragraphs")
_NAMES = ("refers", "language")
_LISTS = ("text", "uses", "has")
_GOAL_KEYS = frozenset({"hint", "defines", "want", *_FLAGS, *_NUMBERS, *_NAMES, *_LISTS})
CHECKS = ("want", "defines", "uses", "refers", "words", "paragraphs", "text", "has", "language", "clean")
REFERS = ("any", "equation", "section", "theorem", "figure", "table", "item", *sorted(THEOREM_KINDS - {"theorem"}))
HAS = ("title", "author", "date")


def read_lesson(text: str, name: str = "") -> dict:
    """A lesson, from the text of its file.

    The file is a note: every line that is not for LaTeX begins with ``%!``,
    which LaTeX reads as a comment. ::

        %! title Fractions and roots
        %! about One thing over another, and what stands under a root.
        %! needs powers
        A fraction is written \\verb|\\frac{top}{bottom}|.      (the guide: a note, up to the first %! start)
        %! start
        The mean of $a$ and $b$ is                            (what the editor begins with)
        %! goal A displayed formula with a fraction
        %! want \\[ \\frac{...}{...} \\]
        %! hint A displayed formula stands between `\\[` and `\\]`.
        %! bonus The cube root of 2                             (a goal that is offered and not asked)
        %! want $\\sqrt[3]{2}$
        %! solution
        The mean of $a$ and $b$ is \\[ \\frac{a + b}{2} \\]
        %! done You can now write any fraction.

    Returns the lesson as a dict; what could not be read is listed in ``problems``.
    """
    lesson = {"id": name, "title": "", "about": "", "needs": [], "done": "", "goals": [], "problems": []}
    bodies: dict[str, list[str]] = {key: [] for key in BODIES}
    problems = lesson["problems"]
    section: str | None = "intro"
    goal: dict | None = None
    seen: set[str] = set()
    for number, line in enumerate(text.splitlines(), 1):
        match = _DIRECTIVE.match(line)
        if match is None:
            if line.startswith("%!"):
                problems.append(f"line {number}: %! is followed by nothing that is known")
            elif section is not None:
                bodies[section].append(line)
            elif line.strip():
                problems.append(f"line {number}: this text belongs to nothing (a goal is said in its %! lines)")
            continue
        key, rest = match.group(1), (match.group(2) or "").strip()
        if key in ("lesson", "title", "about", "done", "needs", "start", "solution"):
            if key in seen:
                problems.append(f"line {number}: %! {key} is said twice")
            seen.add(key)
        if key == "lesson":
            lesson["id"] = rest
        elif key in ("title", "about", "done"):
            lesson[key] = rest
            if key == "done":
                section, goal = None, None
        elif key == "needs":
            lesson["needs"] = rest.split()
        elif key in ("start", "solution"):
            section, goal = key, None
            if rest:
                problems.append(f"line {number}: %! {key} stands alone: what it holds begins on the next line")
        elif key in ("goal", "bonus"):
            goal = {"say": rest, "hints": []}
            if key == "bonus":
                goal["bonus"] = True
            lesson["goals"].append(goal)
            section = None
            if not rest:
                problems.append(f"line {number}: a goal says in words what it asks for")
        elif goal is None:
            problems.append(f"line {number}: %! {key} is not known here" if key in _GOAL_KEYS
                            else f"line {number}: %! {key} is not known")
        elif key == "hint":
            goal["hints"].append(rest)
        elif key in _LISTS:
            if not rest:
                problems.append(f"line {number}: %! {key} needs to say what")
            else:
                goal.setdefault(key, []).extend([rest] if key == "text" else [word.lstrip("\\") for word in rest.split()])
        elif key in _FLAGS:
            goal[key] = True
        elif key in _NUMBERS:
            if rest.isascii() and rest.isdigit() and int(rest) > 0:   # "²" is a digit, and no number
                goal[key] = int(rest)
            else:
                problems.append(f"line {number}: %! {key} needs a number")
        elif key == "defines":
            parts = rest.split()
            if not parts or len(parts) > 2 or (len(parts) == 2 and not (parts[1].isascii() and parts[1].isdigit())):
                problems.append(f"line {number}: %! defines needs the name of a command, and may say how many arguments it takes")
            else:
                goal["defines"] = parts[0].lstrip("\\")
                if len(parts) == 2:
                    goal["args"] = int(parts[1])
        elif key in _NAMES or key == "want":
            if not rest:
                problems.append(f"line {number}: %! {key} needs to say what")
            elif key in goal:
                problems.append(f"line {number}: this goal has a %! {key} already")
            else:
                goal[key] = rest
        else:
            problems.append(f"line {number}: %! {key} is not known")
    for key, lines in bodies.items():
        lesson[key] = _trimmed(lines)
    if not lesson["id"]:
        problems.append("the lesson has no name")
    if not lesson["title"]:
        problems.append("the lesson has no %! title")
    if "solution" not in seen:
        problems.append("the lesson has no %! solution")
    if not any(not goal.get("bonus") for goal in lesson["goals"]):
        problems.append("the lesson asks for nothing: it has no %! goal")
    for goal in lesson["goals"]:
        if not any(key in goal for key in CHECKS):
            problems.append(f"the goal \u201c{goal['say']}\u201d does not say how it is met (%! want, %! defines, ...)")
        if goal.get("refers", "any") not in REFERS:
            problems.append(f"the goal \u201c{goal['say']}\u201d refers to a kind of thing that is not known: {goal['refers']}")
        for thing in goal.get("has", ()):
            if thing not in (*HAS, "contents"):
                problems.append(f"the goal \u201c{goal['say']}\u201d asks for something that is not known: {thing}")
    return lesson


def _trimmed(lines: list[str]) -> str:
    """The lines without the empty ones before and after them."""
    first, last = 0, len(lines)
    while first < last and not lines[first].strip():
        first += 1
    while last > first and not lines[last - 1].strip():
        last -= 1
    return "\n".join(line.rstrip() for line in lines[first:last])


def lesson_problems(lesson: dict) -> list[str]:
    """What is wrong with a lesson that could be read: an answer that is none, a goal met before a word is typed.

    The second is asked of every goal, the ones that are only offered too: a
    tick that is there from the start teaches nothing, and says that
    something was done.
    """
    problems = list(lesson.get("problems", ()))
    goals = lesson.get("goals", [])
    for key in ("intro", "solution"):   # what a lesson starts with may be what is to be mended
        for item in Reading(lesson.get(key, "")).state.diagnostics:
            if item["severity"] in ("error", "warning"):
                problems.append(f"its {key} does not compile cleanly: {item['message']} (line {item['line']})")
    for goal in goals:
        want = goal.get("want")
        if isinstance(want, str) and all(shape.anything for shape in pattern_of(want)):
            problems.append(f"the goal \u201c{goal['say']}\u201d wants nothing in particular: {want}")
    solved = check(lesson.get("solution", ""), goals)
    for goal, result in zip(goals, solved["goals"]):
        if not result["met"] and not goal.get("bonus"):
            problems.append(f"the solution does not meet the goal \u201c{goal['say']}\u201d")
    for goal, result in zip(goals, check(lesson.get("start", ""), goals)["goals"]):
        if result["met"]:
            problems.append(f"the goal \u201c{goal['say']}\u201d is met before a word is typed")
    return problems
