"""What the completion engine knows about LaTeX.

Three static tables:

* ``COMMANDS`` - commands for math, for text or for both, each with what it
  inserts, a one-line description and how common it is;
* ``ENVIRONMENTS`` - environments with the skeleton that ``\\begin`` inserts;
* ``VALUES`` - the closed sets some arguments are chosen from (colours,
  packages, theorem styles, ...), with ``ARGUMENTS`` saying which argument of
  which command takes which set.

Only what the engine and the math renderer typeset is listed, so the editor
never suggests something the preview cannot show. Two tests keep that true:
every text command here must be known to the parser, and every math command
must be accepted by KaTeX.

Templates use ``${1:name}`` for a field with a default and ``${1}`` for an
empty one; the editor turns them into tab stops.
"""

from __future__ import annotations

import re

from .lang import LANGUAGE_NAMES
from .parser import KNOWN_TEXT_COMMANDS
from .state import BUILTIN_THEOREMS, PROOF_LIKE
from .textdata import BASE_COLORS, NAMED_COLORS, TEXT_SYMBOLS

MATH, TEXT, ANY = "math", "text", "any"

#: How common an entry is, 0 (rare) to 9 (typed all the time).
MAX_RANK = 9

_GROUP_RE = re.compile(r"\{([^{}]*)\}|\[([^\[\]]*)\]")


class Entry:
    """One command."""

    __slots__ = ("name", "mode", "kind", "rank", "doc", "detail", "snippet", "preview", "package", "glyph")

    def __init__(self, name, mode, kind, rank, doc, detail="", snippet="", preview="", package="", glyph=""):
        self.name = name
        self.mode = mode
        self.kind = kind
        self.rank = max(0, min(MAX_RANK, rank))
        self.doc = doc[:1].upper() + doc[1:]
        self.detail = detail          # the arguments, as shown next to the name
        self.snippet = snippet        # what is inserted, when it is more than the name
        self.preview = preview        # a formula that shows the command at work
        self.package = package        # the LaTeX package that provides it, if not the kernel
        self.glyph = glyph            # the character a text command prints

    def item(self) -> dict:
        item = {"label": "\\" + self.name, "kind": self.kind, "mode": self.mode, "rank": self.rank, "doc": self.doc}
        if self.detail:
            item["detail"] = self.detail
        if self.snippet:
            item["snippet"] = self.snippet
        if self.preview:
            item["preview"] = self.preview
        if self.package:
            item["pkg"] = self.package
        if self.glyph:
            item["glyph"] = self.glyph
        return item


class Environment:
    """One environment: ``\\begin{name}args`` + body + ``\\end{name}``."""

    __slots__ = ("name", "mode", "kind", "rank", "doc", "args", "body", "preview", "package")

    def __init__(self, name, mode, kind, rank, doc, args="", body="\t${1}", preview="", package=""):
        self.name = name
        self.mode = mode
        self.kind = kind
        self.rank = max(0, min(MAX_RANK, rank))
        self.doc = doc[:1].upper() + doc[1:]
        self.args = args
        self.body = body
        self.preview = preview
        self.package = package

    def item(self) -> dict:
        item = {"label": self.name, "kind": self.kind, "mode": self.mode, "rank": self.rank, "doc": self.doc,
                "body": self.body}
        if self.args:
            item["args"] = self.args
        if self.preview:
            item["preview"] = self.preview
        if self.package:
            item["pkg"] = self.package
        return item


def signature_snippet(name: str, signature: str) -> str:
    """``("frac", "{num}{den}")`` -> ``\\frac{${1:num}}{${2:den}}``."""
    count = 0

    def field(match: re.Match) -> str:
        nonlocal count
        count += 1
        text = match.group(1) if match.group(1) is not None else match.group(2)
        inner = f"${{{count}:{text}}}" if text else f"${{{count}}}"
        return "{" + inner + "}" if match.group(1) is not None else "[" + inner + "]"

    return "\\" + name + _GROUP_RE.sub(field, signature)


def signature_preview(name: str, signature: str) -> str:
    """A formula that shows the command at work: ``\\frac{a}{b}``."""
    letters = iter("abcdefgh")

    def sample(match: re.Match) -> str:
        letter = next(letters, "x")
        return "{" + letter + "}" if match.group(1) is not None else "[" + letter + "]"

    return "\\" + name + _GROUP_RE.sub(sample, signature)


COMMANDS: list[Entry] = []


def _symbols(kind: str, mode: str, base: int, table: str, package: str = "", preview: bool = True) -> None:
    """Commands without arguments, one per line: ``name [+...]  description``."""
    for line in table.strip().splitlines():
        parts = line.split(None, 1)
        name = parts[0]
        doc = parts[1].strip() if len(parts) > 1 else ""
        rank = base
        if doc.startswith("+"):
            plus, _, doc = doc.partition(" ")
            rank += len(plus)
            doc = doc.strip()
        glyph = TEXT_SYMBOLS.get(name, "").strip() if mode == TEXT and kind == "symbol" else ""
        COMMANDS.append(Entry(name, mode, kind, rank, doc, preview="\\" + name if preview and mode != TEXT else "",
                              package=package, glyph=glyph))


def _commands(kind: str, mode: str, rows: list[tuple]) -> None:
    """Commands with arguments: ``(name, signature, rank, description[, preview[, package[, snippet]]])``.

    The preview defaults to the command applied to single letters; pass ``""``
    for a command that cannot be shown on its own.
    """
    for row in rows:
        name, signature, rank, doc = row[:4]
        preview = row[4] if len(row) > 4 else None
        package = row[5] if len(row) > 5 else ""
        snippet = row[6] if len(row) > 6 else ""
        if not snippet and signature:
            snippet = signature_snippet(name, signature)
        if preview is None:
            preview = signature_preview(name, signature) if mode != TEXT else ""
        COMMANDS.append(Entry(name, mode, kind, rank, doc, signature, snippet, preview, package))


# ── math: letters ────────────────────────────────────────────────────────

_GREEK_LOWER = (
    "alpha+++ beta+++ gamma++ delta++ epsilon++ zeta eta+ theta++ iota kappa lambda++ mu++ nu+ xi+ "
    "omicron pi+++ rho+ sigma++ tau+ upsilon phi++ chi psi+ omega++"
)
_GREEK_UPPER = "Gamma+ Delta++ Theta+ Lambda+ Xi Pi+ Sigma++ Upsilon Phi+ Psi+ Omega++"
_GREEK_VARIANTS = "varepsilon++ vartheta varpi varrho varsigma varphi++ varkappa digamma"
_GREEK_ITALIC = "varGamma varDelta varTheta varLambda varXi varPi varSigma varUpsilon varPhi varPsi varOmega"


def _greek() -> None:
    def add(spec: str, base: int, describe) -> None:
        for word in spec.split():
            name = word.rstrip("+")
            COMMANDS.append(Entry(name, MATH, "greek", base + len(word) - len(name), describe(name),
                                  preview="\\" + name))

    add(_GREEK_LOWER, 4, lambda n: f"Greek letter {n}")
    add(_GREEK_UPPER, 4, lambda n: f"capital Greek letter {n.lower()}")
    add(_GREEK_VARIANTS, 3, lambda n: "Greek letter digamma" if n == "digamma" else f"variant form of the Greek letter {n[3:]}")
    add(_GREEK_ITALIC, 1, lambda n: f"italic capital Greek letter {n[3:].lower()}")


_greek()

_symbols("symbol", MATH, 3, r"""
infty       ++++ infinity
partial     +++ partial derivative
nabla       +++ nabla: gradient, del
forall      +++ for all
exists      +++ there exists
nexists     + there does not exist
neg         ++ logical not
lnot        + logical not (same as \neg)
emptyset    ++ empty set
varnothing  ++ empty set (round form)
hbar        ++ reduced Planck constant
ell         ++ script l
Re          + real part
Im          + imaginary part
aleph       + aleph: the cardinals of infinite sets
top         top, true
bot         + bottom, false, contradiction
angle       ++ angle
triangle    + triangle
square      + square: end of proof, d'Alembertian
blacksquare + filled square: end of proof
prime       + prime, as a symbol of its own (x' is typed with an apostrophe)
degree      + degree sign
hslash      reduced Planck constant (slashed form)
wp          Weierstrass p
beth        beth
gimel       gimel
daleth      daleth
imath       dotless i, to carry an accent
jmath       dotless j, to carry an accent
eth         eth
complement  set complement
Finv        turned F
Game        turned G
Bbbk        blackboard bold k
mho         inverted omega: conductance
backepsilon reversed epsilon: such that
measuredangle   measured angle
sphericalangle  spherical angle
Box         box (same as \square)
lozenge     lozenge
blacklozenge    filled lozenge
bigstar     big star
diamondsuit diamonds
heartsuit   hearts
clubsuit    clubs
spadesuit   spades
flat        musical flat
natural     musical natural
sharp       musical sharp
checkmark   check mark
maltese     Maltese cross
backprime   reversed prime
surd        radical sign
diagup      rising diagonal
diagdown    falling diagonal
blacktriangle       filled triangle
blacktriangledown   filled triangle, pointing down
blacktriangleleft   filled triangle, pointing left
blacktriangleright  filled triangle, pointing right
triangledown        triangle, pointing down
vartriangle         triangle (variant)
circledS    circled S
circledR    registered sign
yen         yen sign
pounds      pound sign
""")

# ── math: operators, relations, arrows ───────────────────────────────────

_symbols("operator", MATH, 3, r"""
times       ++++ multiplication cross
cdot        ++++ centred dot: multiplication
pm          ++ plus or minus
mp          + minus or plus
div         + division sign
circ        ++ composition of functions; degree circle
cup         +++ union
cap         +++ intersection
setminus    ++ set difference
oplus       ++ direct sum, exclusive or
otimes      ++ tensor product
wedge       + logical and, meet, wedge product
vee         + logical or, join
land        + logical and (same as \wedge)
lor         + logical or (same as \vee)
ast         asterisk operator
star        star operator
bullet      bullet operator
ominus      circled minus
oslash      circled slash
odot        circled dot
sqcup       square union, disjoint union
sqcap       square intersection
smallsetminus   set difference (small form)
wr          wreath product
amalg       amalgamation, coproduct
dagger      dagger
ddagger     double dagger
uplus       multiset union
bigtriangleup   big triangle, pointing up
bigtriangledown big triangle, pointing down
triangleleft    triangle, pointing left
triangleright   triangle, pointing right
lhd         normal subgroup of
rhd         contains as a normal subgroup
unlhd       normal subgroup of, or equal
unrhd       contains as a normal subgroup, or equal
diamond     diamond operator
bigcirc     big circle
boxplus     boxed plus
boxminus    boxed minus
boxtimes    boxed times
boxdot      boxed dot
ltimes      left semidirect product
rtimes      right semidirect product
circledast  circled asterisk
circledcirc circled circle
circleddash circled dash
dotplus     dot plus
divideontimes   divide on times
barwedge    nand
veebar      exclusive or
doublebarwedge  double bar wedge
curlywedge  curly wedge
curlyvee    curly vee
Cap         double intersection
Cup         double union
intercal    intercalate
centerdot   centred dot (small form)
leftthreetimes  left three times
rightthreetimes right three times
""")

_symbols("relation", MATH, 3, r"""
leq         ++++ less than or equal to
geq         ++++ greater than or equal to
neq         ++++ not equal to
le          ++ less than or equal to (short for \leq)
ge          ++ greater than or equal to (short for \geq)
ne          ++ not equal to (short for \neq)
approx      +++ approximately equal
equiv       ++ identically equal, congruent, equivalent
sim         ++ similar to, distributed as
simeq       + asymptotically equal, homotopic
cong        + congruent, isomorphic
propto      + proportional to
in          ++++ element of
notin       ++ not an element of
subset      ++ subset
subseteq    +++ subset or equal
supset      + superset
supseteq    + superset or equal
mid         ++ divides; the bar of set-builder notation
parallel    + parallel to
perp        + perpendicular to
ll          + much less than
gg          + much greater than
triangleq   + equal by definition
coloneqq    + defined as (colon equals)
lesssim     + less than or similar to
gtrsim      + greater than or similar to
leqslant    + less than or equal to (slanted)
geqslant    + greater than or equal to (slanted)
therefore   + therefore
because     + because
ni          contains as an element
nmid        does not divide
nparallel   not parallel to
lll         very much less than
ggg         very much greater than
prec        precedes
succ        succeeds
preceq      precedes or equals
succeq      succeeds or equals
nsubseteq   not a subset
nsupseteq   not a superset
subsetneq   subset, not equal
supsetneq   superset, not equal
sqsubset    square subset
sqsupset    square superset
sqsubseteq  square subset or equal
sqsupseteq  square superset or equal
vdash       proves, turnstile
dashv       reversed turnstile
models      models, satisfies
vDash       true in, entails
Vdash       forces
nvdash      does not prove
nvDash      is not true in
asymp       asymptotically equivalent
doteq       approaches the limit
bowtie      natural join
smile       smile
frown       frown
approxeq    approximately equal, or equal
thicksim    similar (bold form)
thickapprox approximately equal (bold form)
backsim     reversed similar
eqsim       equal or similar
eqqcolon    defines (equals colon)
lessapprox  less than or approximately
gtrapprox   greater than or approximately
nleq        not less than or equal to
ngeq        not greater than or equal to
nless       not less than
ngtr        not greater than
lneq        less than, not equal
gneq        greater than, not equal
leqq        less than over equal
geqq        greater than over equal
lessgtr     less than or greater than
gtrless     greater than or less than
nsim        not similar
ncong       not congruent
nprec       does not precede
nsucc       does not succeed
vartriangleleft     normal subgroup of
vartriangleright    contains as a normal subgroup
trianglelefteq      normal subgroup of, or equal
trianglerighteq     contains as a normal subgroup, or equal
ntriangleleft       not a normal subgroup of
ntriangleright      does not contain as a normal subgroup
between     between
varpropto   proportional to (variant)
pitchfork   transversal intersection
Subset      double subset
Supset      double superset
subseteqq   subset over equal
supseteqq   superset over equal
""")

_symbols("arrow", MATH, 3, r"""
to          +++++ right arrow: maps to, tends to
rightarrow  +++ right arrow
Rightarrow  +++ double right arrow: implies
implies     ++++ implies, with space around it
iff         ++++ if and only if, with space around it
mapsto      +++ maps to, for elements
leftarrow   ++ left arrow
gets        + left arrow (same as \leftarrow)
leftrightarrow  ++ left-right arrow
Leftarrow   + double left arrow: is implied by
Leftrightarrow  ++ double left-right arrow: if and only if
impliedby   + is implied by, with space around it
longrightarrow  + long right arrow
Longrightarrow  + long double right arrow
hookrightarrow  ++ hooked arrow: injection, inclusion
twoheadrightarrow   + two-headed arrow: surjection
uparrow     + up arrow
downarrow   + down arrow
nearrow     + north-east arrow: increases to
searrow     + south-east arrow: decreases to
rightleftharpoons   + equilibrium
rightsquigarrow     + squiggly right arrow
longmapsto  maps to (long form)
longleftarrow       long left arrow
longleftrightarrow  long left-right arrow
Longleftarrow       long double left arrow
Longleftrightarrow  long double left-right arrow
hookleftarrow       hooked left arrow
twoheadleftarrow    two-headed left arrow
rightarrowtail      tailed right arrow: injection
leftarrowtail       tailed left arrow
updownarrow up-down arrow
Uparrow     double up arrow
Downarrow   double down arrow
Updownarrow double up-down arrow
swarrow     south-west arrow
nwarrow     north-west arrow
rightharpoonup      right harpoon, barb up
rightharpoondown    right harpoon, barb down
leftharpoonup       left harpoon, barb up
leftharpoondown     left harpoon, barb down
leftrightharpoons   equilibrium (reversed)
rightrightarrows    two right arrows
leftleftarrows      two left arrows
rightleftarrows     right arrow over left arrow
leftrightarrows     left arrow over right arrow
leadsto     leads to
leftrightsquigarrow squiggly left-right arrow
curvearrowright     curved right arrow
curvearrowleft      curved left arrow
circlearrowright    clockwise arrow
circlearrowleft     anticlockwise arrow
nrightarrow negated right arrow
nleftarrow  negated left arrow
nRightarrow does not imply
nLeftarrow  is not implied by
nleftrightarrow     negated left-right arrow
nLeftrightarrow     not equivalent
dashrightarrow      dashed right arrow
dashleftarrow       dashed left arrow
upharpoonright      up harpoon, barb right
upharpoonleft       up harpoon, barb left
downharpoonright    down harpoon, barb right
downharpoonleft     down harpoon, barb left
restriction restriction of a function
looparrowright      looped right arrow
looparrowleft       looped left arrow
Lsh         up, then left
Rsh         up, then right
Rrightarrow triple right arrow
Lleftarrow  triple left arrow
multimap    multimap, lollipop
""")

_commands("arrow", MATH, [
    ("xrightarrow", "{above}", 5, "right arrow that stretches to fit its label", r"\xrightarrow{f}"),
    ("xrightarrow", "[below]{above}", 3, "right arrow with labels above and below", r"\xrightarrow[n\to\infty]{f}"),
    ("xleftarrow", "{above}", 3, "left arrow that stretches to fit its label", r"\xleftarrow{f}"),
    ("xRightarrow", "{above}", 2, "double right arrow that stretches to fit its label", r"\xRightarrow{f}"),
    ("xLeftarrow", "{above}", 1, "double left arrow that stretches to fit its label", r"\xLeftarrow{f}"),
    ("xleftrightarrow", "{above}", 2, "left-right arrow that stretches to fit its label", r"\xleftrightarrow{f}"),
    ("xhookrightarrow", "{above}", 2, "hooked arrow that stretches to fit its label", r"\xhookrightarrow{f}", "mathtools"),
    ("xmapsto", "{above}", 2, "maps-to arrow that stretches to fit its label", r"\xmapsto{f}", "mathtools"),
    ("xtwoheadrightarrow", "{above}", 1, "two-headed arrow that stretches to fit its label", r"\xtwoheadrightarrow{f}", "mathtools"),
    ("xlongequal", "{above}", 2, "equals sign that stretches to fit its label", r"\xlongequal{\text{def}}", "extarrows"),
])

# ── math: big operators and named functions ──────────────────────────────

_symbols("bigop", MATH, 4, r"""
sum         +++++ summation
int         +++++ integral
prod        +++ product
bigcup      ++ union of a family
bigcap      ++ intersection of a family
oint        + contour integral
iint        + double integral
bigoplus    + direct sum of a family
bigotimes   + tensor product of a family
coprod      coproduct
iiint       triple integral
oiint       integral over a closed surface
oiiint      integral over a closed volume
bigsqcup    disjoint union of a family
bigvee      join of a family
bigwedge    meet of a family
bigodot     circled dot of a family
biguplus    multiset union of a family
""")

_commands("bigop", MATH, [
    ("sum", "_{i=1}^{n}", 8, "summation with its limits", r"\sum_{i=1}^{n}", "", r"\sum_{${1:i=1}}^{${2:n}}"),
    ("prod", "_{i=1}^{n}", 6, "product with its limits", r"\prod_{i=1}^{n}", "", r"\prod_{${1:i=1}}^{${2:n}}"),
    ("int", "_{a}^{b}", 8, "integral with its limits", r"\int_{a}^{b}", "", r"\int_{${1:a}}^{${2:b}}"),
    ("oint", "_{C}", 3, "contour integral along a curve", r"\oint_{C}", "", r"\oint_{${1:C}}"),
    ("bigcup", "_{i \\in I}", 4, "union over an index set", r"\bigcup_{i \in I}", "", r"\bigcup_{${1:i \in I}}"),
    ("bigcap", "_{i \\in I}", 4, "intersection over an index set", r"\bigcap_{i \in I}", "", r"\bigcap_{${1:i \in I}}"),
    ("lim", "_{x \\to a}", 8, "limit as x tends to a", r"\lim_{x \to a}", "", r"\lim_{${1:x} \to ${2:a}}"),
    ("max", "_{x}", 4, "maximum over x", r"\max_{x}", "", r"\max_{${1:x}}"),
    ("min", "_{x}", 4, "minimum over x", r"\min_{x}", "", r"\min_{${1:x}}"),
    ("sup", "_{x}", 3, "supremum over x", r"\sup_{x}", "", r"\sup_{${1:x}}"),
    ("inf", "_{x}", 3, "infimum over x", r"\inf_{x}", "", r"\inf_{${1:x}}"),
])

_symbols("function", MATH, 4, r"""
lim         ++++ limit
sin         ++++ sine
cos         ++++ cosine
log         +++ logarithm
ln          +++ natural logarithm
exp         +++ exponential function
max         +++ maximum
min         +++ minimum
tan         ++ tangent
sup         ++ supremum
inf         ++ infimum
det         ++ determinant
dim         ++ dimension
ker         ++ kernel
cot         + cotangent
sec         + secant
csc         + cosecant
arcsin      + inverse sine
arccos      + inverse cosine
arctan      + inverse tangent
sinh        + hyperbolic sine
cosh        + hyperbolic cosine
tanh        + hyperbolic tangent
deg         + degree
gcd         + greatest common divisor
arg         + argument
Pr          + probability
liminf      + limit inferior
limsup      + limit superior
coth        hyperbolic cotangent
lg          logarithm to base 10 or 2
hom         homomorphisms
injlim      direct limit
projlim     inverse limit
varinjlim   direct limit (with an arrow underneath)
varprojlim  inverse limit (with an arrow underneath)
varliminf   limit inferior (underlined form)
varlimsup   limit superior (overlined form)
""")

_commands("function", MATH, [
    ("operatorname", "{name}", 6, "a named operator: upright, spaced like \\sin", r"\operatorname{rank} A"),
    ("operatorname*", "{name}", 3, "a named operator that takes limits underneath, like \\lim",
     r"\operatorname*{arg\,max}_{x}"),
    ("bmod", "", 4, "mod as a binary operator: a mod b", r"a \bmod b"),
    ("pmod", "{modulus}", 4, "modulus in parentheses: (mod n)", r"a \equiv b \pmod{n}"),
    ("mod", "", 2, "mod with space before it and no parentheses", r"a \equiv b \mod n"),
    ("pod", "{modulus}", 1, "modulus in parentheses, without the word mod", r"a \equiv b \pod{n}"),
])

# ── math: constructions ──────────────────────────────────────────────────

_commands("construct", MATH, [
    ("frac", "{numerator}{denominator}", 9, "fraction"),
    ("sqrt", "{radicand}", 8, "square root"),
    ("sqrt", "[n]{radicand}", 5, "n-th root", r"\sqrt[n]{a}"),
    ("dfrac", "{numerator}{denominator}", 6, "fraction in display size, also inside a line of text"),
    ("tfrac", "{numerator}{denominator}", 5, "fraction in text size, also in a displayed formula"),
    ("cfrac", "{numerator}{denominator}", 3, "continued fraction", r"\cfrac{1}{1+\cfrac{1}{x}}"),
    ("binom", "{n}{k}", 6, "binomial coefficient: n choose k"),
    ("dbinom", "{n}{k}", 2, "binomial coefficient in display size"),
    ("tbinom", "{n}{k}", 2, "binomial coefficient in text size"),
    ("overline", "{expression}", 6, "line above: conjugate, closure, mean", r"\overline{a+b}"),
    ("underline", "{expression}", 3, "line below", r"\underline{a+b}"),
    ("overbrace", "{expression}", 4, "brace above; label it with ^{...}", r"\overbrace{a+\dots+a}^{n}"),
    ("underbrace", "{expression}", 5, "brace below; label it with _{...}", r"\underbrace{a+\dots+a}_{n}"),
    ("overrightarrow", "{expression}", 4, "arrow above: the vector from A to B", r"\overrightarrow{AB}"),
    ("overleftarrow", "{expression}", 2, "left arrow above", r"\overleftarrow{AB}"),
    ("overleftrightarrow", "{expression}", 2, "left-right arrow above: the line through A and B", r"\overleftrightarrow{AB}"),
    ("underrightarrow", "{expression}", 1, "arrow below", r"\underrightarrow{AB}"),
    ("underleftarrow", "{expression}", 1, "left arrow below", r"\underleftarrow{AB}"),
    ("underleftrightarrow", "{expression}", 1, "left-right arrow below", r"\underleftrightarrow{AB}"),
    ("widehat", "{expression}", 4, "hat that stretches over several symbols", r"\widehat{abc}"),
    ("widetilde", "{expression}", 4, "tilde that stretches over several symbols", r"\widetilde{abc}"),
    ("widecheck", "{expression}", 1, "check that stretches over several symbols", r"\widecheck{abc}", "mathabx"),
    ("overset", "{above}{symbol}", 5, "put something above a symbol", r"\overset{?}{=}"),
    ("underset", "{below}{symbol}", 5, "put something below a symbol", r"\underset{x}{\max}"),
    ("stackrel", "{above}{relation}", 3, "put something above a relation", r"\stackrel{\text{def}}{=}"),
    ("substack", "{line \\\\ line}", 3, "several lines under a sum or product",
     r"\sum_{\substack{i<n\\ j<m}}", "", r"\substack{${1:i<n} \\ ${2:j<m}}"),
    ("boxed", "{formula}", 5, "frame around a formula", r"\boxed{a=b}"),
    ("cancel", "{expression}", 3, "strike through with a rising line", r"\cancel{ab}", "cancel"),
    ("bcancel", "{expression}", 1, "strike through with a falling line", r"\bcancel{ab}", "cancel"),
    ("xcancel", "{expression}", 1, "cross out", r"\xcancel{ab}", "cancel"),
    ("phantom", "{content}", 3, "empty space as large as its content", r"a\phantom{b}c"),
    ("vphantom", "{content}", 2, "no width, but the height of its content", ""),
    ("hphantom", "{content}", 1, "no height, but the width of its content", ""),
    ("smash", "{content}", 2, "typeset the content as if it had no height", ""),
    ("mathclap", "{content}", 1, "centred content that takes no width: for wide limits", "", "mathtools"),
    ("mathllap", "{content}", 1, "content that sticks out to the left and takes no width", "", "mathtools"),
    ("mathrlap", "{content}", 1, "content that sticks out to the right and takes no width", "", "mathtools"),
    ("not", "", 3, "negate the symbol that follows", r"\not\equiv"),
    ("tag", "{label}", 4, "number this equation by hand", ""),
    ("notag", "", 4, "no number on this line", ""),
    ("nonumber", "", 4, "no number on this line", ""),
    ("label", "{name}", 6, "name this equation, for \\eqref", "", "", r"\label{${1:eq:name}}"),
    ("displaystyle", "", 5, "typeset what follows as in a displayed formula", r"\displaystyle\sum_{i}"),
    ("textstyle", "", 3, "typeset what follows as in a line of text", r"\textstyle\sum_{i}"),
    ("scriptstyle", "", 2, "typeset what follows in subscript size", r"\scriptstyle a+b"),
    ("scriptscriptstyle", "", 1, "typeset what follows in second-level subscript size", r"\scriptscriptstyle a+b"),
    ("limits", "", 4, "put the limits above and below the operator", r"\int\limits_{a}^{b}"),
    ("nolimits", "", 3, "put the limits beside the operator", r"\sum\nolimits_{i}"),
    ("mathbin", "{symbol}", 2, "space the symbol as a binary operator", r"a\mathbin{\#}b"),
    ("mathrel", "{symbol}", 2, "space the symbol as a relation", r"a\mathrel{\#}b"),
    ("mathop", "{symbol}", 2, "space the symbol as a big operator", r"\mathop{\#}_{i}"),
    ("mathord", "{symbol}", 1, "space the symbol as an ordinary letter", r"a\mathord{+}b"),
])

_commands("accent", MATH, [
    ("hat", "{symbol}", 7, "hat accent: estimator, unit vector"),
    ("bar", "{symbol}", 7, "bar accent: mean, conjugate (\\overline for a long one)"),
    ("vec", "{symbol}", 7, "vector arrow"),
    ("tilde", "{symbol}", 6, "tilde accent"),
    ("dot", "{symbol}", 6, "dot accent: time derivative"),
    ("ddot", "{symbol}", 5, "two dots: second time derivative"),
    ("check", "{symbol}", 3, "check accent"),
    ("breve", "{symbol}", 2, "breve accent"),
    ("acute", "{symbol}", 2, "acute accent"),
    ("grave", "{symbol}", 2, "grave accent"),
    ("mathring", "{symbol}", 2, "ring accent: interior of a set"),
])

_commands("font", MATH, [
    ("mathbb", "{letters}", 8, "blackboard bold capitals: number sets", r"\mathbb{RNZ}"),
    ("mathcal", "{letters}", 7, "calligraphic capitals", r"\mathcal{ABC}"),
    ("mathbf", "{letters}", 7, "bold upright letters: vectors, matrices", r"\mathbf{Av}"),
    ("mathrm", "{letters}", 6, "upright letters: units, d of dx", r"\mathrm{d}x"),
    ("mathfrak", "{letters}", 5, "Fraktur letters: Lie algebras, ideals", r"\mathfrak{gl}"),
    ("boldsymbol", "{symbols}", 5, "bold italic, also for Greek letters and symbols", r"\boldsymbol{\alpha x}"),
    ("mathscr", "{letters}", 4, "script capitals", r"\mathscr{ABC}", "mathrsfs"),
    ("bm", "{symbols}", 4, "bold math, also for Greek letters and symbols", r"\bm{\alpha x}", "bm"),
    ("mathit", "{letters}", 3, "italic letters, spaced as a word", r"\mathit{diff}"),
    ("mathsf", "{letters}", 3, "sans serif letters", r"\mathsf{ABC}"),
    ("mathtt", "{letters}", 3, "monospaced letters", r"\mathtt{ABC}"),
    ("pmb", "{symbols}", 1, "poor man's bold: the symbol printed three times", r"\pmb{\alpha x}"),
    ("text", "{words}", 8, "ordinary text inside a formula", r"x \text{ if } y"),
    ("textbf", "{words}", 4, "bold text inside a formula", r"\textbf{bold}"),
    ("textit", "{words}", 4, "italic text inside a formula", r"\textit{italic}"),
    ("textrm", "{words}", 3, "roman text inside a formula", r"\textrm{roman}"),
    ("texttt", "{words}", 2, "monospaced text inside a formula", r"\texttt{mono}"),
    ("textsf", "{words}", 2, "sans serif text inside a formula", r"\textsf{sans}"),
    ("textnormal", "{words}", 2, "text in the font of the surrounding paragraph", r"\textnormal{text}"),
    ("textcolor", "{color}{content}", 4, "coloured part of a formula", r"\textcolor{red}{a}+b", "xcolor"),
    ("color", "{color}", 2, "colour everything that follows in the group", r"{\color{red} a}+b", "xcolor"),
])

# ── math: delimiters, dots, spacing ──────────────────────────────────────

_symbols("delimiter", MATH, 3, r"""
langle      ++++ left angle bracket
rangle      ++++ right angle bracket
lfloor      ++ left floor bracket
rfloor      ++ right floor bracket
lceil       ++ left ceiling bracket
rceil       ++ right ceiling bracket
lvert       ++ left bar: absolute value
rvert       ++ right bar: absolute value
lVert       ++ left double bar: norm
rVert       ++ right double bar: norm
vert        vertical bar
Vert        double vertical bar
lbrace      left brace (same as \{)
rbrace      right brace (same as \})
lbrack      left bracket
rbrack      right bracket
backslash   backslash
ulcorner    upper left corner
urcorner    upper right corner
llcorner    lower left corner
lrcorner    lower right corner
lgroup      left group delimiter
rgroup      right group delimiter
lmoustache  left moustache
rmoustache  right moustache
""")

#: What may follow \left, \right, \big and friends besides the commands above.
DELIMITER_KIND = "delimiter"

_PAIRS = (
    ("(", ")", "parentheses", 7),
    ("[", "]", "brackets", 6),
    ("\\{", "\\}", "braces", 6),
    ("|", "|", "bars: absolute value", 5),
    ("\\|", "\\|", "double bars: norm", 4),
    ("\\langle", "\\rangle", "angle brackets", 5),
    ("\\lfloor", "\\rfloor", "floor brackets", 3),
    ("\\lceil", "\\rceil", "ceiling brackets", 3),
    (".", "|", "an evaluation bar: nothing on the left", 3),
)

for _open, _close, _what, _rank in _PAIRS:
    _space = " " if _open[-1].isalpha() else ""
    COMMANDS.append(Entry(
        "left" + _open, MATH, "pair", _rank, f"{_what} that grow to fit what is between them",
        detail=" \u2026 \\right" + _close,
        snippet=f"\\left{_open}{_space} ${{1}} \\right{_close}",
        preview=f"\\left{_open}{_space} \\frac{{a}}{{b}} \\right{_close}",
    ))

_symbols("pair", MATH, 2, r"""
left        ++ a left delimiter that grows to fit; needs its \right
right       ++ the right delimiter that closes \left
middle      + a delimiter between \left and \right that grows with them
big         one size larger than normal
Big         two sizes larger than normal
bigg        three sizes larger than normal
Bigg        four sizes larger than normal
bigl        + opening delimiter, one size larger
bigr        + closing delimiter, one size larger
bigm        middle delimiter, one size larger
Bigl        + opening delimiter, two sizes larger
Bigr        + closing delimiter, two sizes larger
Bigm        middle delimiter, two sizes larger
biggl       opening delimiter, three sizes larger
biggr       closing delimiter, three sizes larger
biggm       middle delimiter, three sizes larger
Biggl       opening delimiter, four sizes larger
Biggr       closing delimiter, four sizes larger
Biggm       middle delimiter, four sizes larger
""", preview=False)

_symbols("dots", MATH, 3, r"""
dots        ++++ dots, low or centred as the context asks
cdots       ++++ centred dots: between + or =
ldots       ++ low dots: between commas
vdots       ++ vertical dots
ddots       ++ diagonal dots
dotsc       dots between commas
dotsb       dots between binary operators or relations
dotsm       dots between multiplied terms
dotsi       dots between integrals
dotso       dots, other cases
""")

_symbols("space", MATH, 2, r"""
quad        ++++ space as wide as the letter M is high (1em)
qquad       +++ twice the space of \quad
enspace     half the space of \quad
thinspace   thin space (same as \,)
medspace    medium space (same as \:)
thickspace  thick space (same as \;)
negthinspace    negative thin space (same as \!)
negmedspace     negative medium space
negthickspace   negative thick space
""", preview=False)

_commands("space", MATH, [
    ("hspace", "{length}", 3, "horizontal space of a given length", ""),
])

# ── text: structure ──────────────────────────────────────────────────────

_commands("section", TEXT, [
    ("section", "{title}", 9, "numbered section heading"),
    ("subsection", "{title}", 8, "numbered subsection heading"),
    ("subsubsection", "{title}", 6, "numbered subsubsection heading"),
    ("section*", "{title}", 5, "section heading without a number"),
    ("subsection*", "{title}", 4, "subsection heading without a number"),
    ("subsubsection*", "{title}", 2, "subsubsection heading without a number"),
    ("paragraph", "{title}", 4, "small heading for a paragraph"),
    ("subparagraph", "{title}", 2, "smaller heading still"),
    ("chapter", "{title}", 3, "chapter heading"),
    ("part", "{title}", 2, "part heading"),
    ("appendix", "", 2, "sections from here on are lettered A, B, C"),
    ("title", "{title}", 6, "the title, printed by \\maketitle"),
    ("author", "{name}", 5, "the author, printed by \\maketitle"),
    ("date", "{date}", 4, "the date, printed by \\maketitle"),
    ("maketitle", "", 6, "print title, author and date"),
    ("tableofcontents", "", 4, "print the table of contents"),
    ("today", "", 3, "today's date"),
    ("documentclass", "{class}", 3, "the kind of document; Lemma shows every class the same way",
     None, "", r"\documentclass{${1:article}}"),
    ("usepackage", "{package}", 4, "load a package; the common ones are built into Lemma"),
    ("usepackage", "[options]{package}", 2, "load a package with options"),
])

_commands("format", TEXT, [
    ("textbf", "{text}", 9, "bold"),
    ("emph", "{text}", 8, "emphasis: italic, or upright inside italic"),
    ("textit", "{text}", 7, "italic"),
    ("texttt", "{text}", 6, "monospace: code, file names"),
    ("underline", "{text}", 5, "underlined"),
    ("textsc", "{text}", 4, "small capitals"),
    ("textsf", "{text}", 3, "sans serif"),
    ("textrm", "{text}", 2, "roman (serif)"),
    ("textsl", "{text}", 1, "slanted"),
    ("textup", "{text}", 1, "upright"),
    ("textnormal", "{text}", 2, "the normal font of the document"),
    ("textsuperscript", "{text}", 3, "superscript in text"),
    ("textsubscript", "{text}", 3, "subscript in text"),
    ("sout", "{text}", 2, "struck through", None, "ulem"),
    ("hl", "{text}", 3, "highlighted", None, "soul"),
    ("enquote", "{text}", 3, "in quotation marks", None, "csquotes"),
    ("mbox", "{text}", 2, "text that is never broken across lines"),
    ("fbox", "{text}", 2, "text in a frame"),
    ("textcolor", "{color}{text}", 5, "coloured text", None, "xcolor"),
    ("colorbox", "{color}{text}", 3, "text on a coloured background", None, "xcolor"),
    ("fcolorbox", "{frame}{background}{text}", 1, "text in a coloured frame on a coloured background", None, "xcolor"),
    ("color", "{color}", 3, "colour everything that follows in the group", None, "xcolor"),
    ("verb", "", 3, "inline verbatim text between two equal characters", None, "", r"\verb|${1:text}|"),
    ("footnote", "{text}", 6, "footnote"),
    ("todo", "{note}", 3, "a note to yourself, highlighted", None, "todonotes"),
])

_symbols("format", TEXT, 2, r"""
bfseries    + bold from here to the end of the group
itshape     + italic from here to the end of the group
scshape     small capitals from here to the end of the group
ttfamily    monospace from here to the end of the group
sffamily    sans serif from here to the end of the group
rmfamily    roman from here to the end of the group
upshape     upright from here to the end of the group
mdseries    medium weight from here to the end of the group
normalfont  + back to the normal font
tiny        smallest font size
scriptsize  very small font size
footnotesize    the font size of footnotes
small       + small font size
normalsize  the normal font size
large       + large font size
Large       + larger font size
LARGE       very large font size
huge        huge font size
Huge        largest font size
""")

_commands("reference", TEXT, [
    ("label", "{name}", 8, "name this place, for \\ref and \\eqref", None, "", r"\label{${1:name}}"),
    ("ref", "{label}", 8, "the number of what a label names"),
    ("eqref", "{label}", 8, "an equation number, in parentheses"),
    ("cref", "{label}", 6, "a reference with its kind: Theorem 2, Equation (3)", None, "cleveref"),
    ("Cref", "{label}", 3, "a reference with its kind, capitalised for the start of a sentence", None, "cleveref"),
    ("autoref", "{label}", 5, "a reference with its kind: Theorem 2", None, "hyperref"),
    ("nameref", "{label}", 2, "the title of what a label names", None, "hyperref"),
    ("pageref", "{label}", 2, "the page of what a label names; a note has no pages, so its number is shown"),
    ("cite", "{key}", 7, "citation of a \\bibitem"),
    ("cite", "[note]{key}", 3, "citation with a note: page, chapter", None, "", r"\cite[${1:p.~1}]{${2:key}}"),
    ("citep", "{key}", 3, "citation in parentheses", None, "natbib"),
    ("citet", "{key}", 3, "citation as part of the sentence", None, "natbib"),
    ("bibitem", "{key}", 5, "an entry of the bibliography", None, "", r"\bibitem{${1:key}} ${2}"),
    ("href", "{url}{text}", 5, "link with its own text", None, "hyperref"),
    ("url", "{url}", 5, "web address, as a link", None, "hyperref"),
])

_commands("list", TEXT, [
    ("item", "", 9, "the next entry of a list", None, "", r"\item "),
    ("item", "[label]", 4, "an entry with its own label", None, "", r"\item[${1:label}] "),
])

_commands("float", TEXT, [
    ("caption", "{text}", 6, "caption of a figure or table, with its number"),
    ("includegraphics", "[width=\u2026]{url}", 6, "an image from the web, at a given width", None, "graphicx",
     r"\includegraphics[width=${1:0.8}\linewidth]{${2:https://}}"),
    ("includegraphics", "{url}", 5, "an image from the web", None, "graphicx",
     r"\includegraphics{${1:https://}}"),
    ("centering", "", 5, "centre the rest of the figure, table or group"),
])

_commands("table", TEXT, [
    ("hline", "", 5, "horizontal line across a table"),
    ("toprule", "", 5, "the rule above a table", None, "booktabs"),
    ("midrule", "", 5, "the rule under the header of a table", None, "booktabs"),
    ("bottomrule", "", 5, "the rule below a table", None, "booktabs"),
    ("cline", "{i-j}", 3, "horizontal line across columns i to j", None, "", r"\cline{${1:1}-${2:2}}"),
    ("cmidrule", "{i-j}", 3, "rule across columns i to j", None, "booktabs", r"\cmidrule{${1:1}-${2:2}}"),
    ("multicolumn", "{columns}{alignment}{text}", 4, "a cell that spans several columns", None, "",
     r"\multicolumn{${1:2}}{${2:c}}{${3:text}}"),
    ("multirow", "{rows}{width}{text}", 3, "a cell that spans several rows", None, "multirow",
     r"\multirow{${1:2}}{${2:*}}{${3:text}}"),
])

_commands("layout", TEXT, [
    ("noindent", "", 4, "do not indent this paragraph"),
    ("newline", "", 3, "break the line here"),
    ("linebreak", "", 2, "break the line here and stretch it to the margin"),
    ("par", "", 3, "end the paragraph (as a blank line does)"),
    ("vspace", "{length}", 4, "vertical space of a given length", None, "", r"\vspace{${1:1em}}"),
    ("hspace", "{length}", 4, "horizontal space of a given length", None, "", r"\hspace{${1:1em}}"),
    ("smallskip", "", 3, "a small vertical space"),
    ("medskip", "", 3, "a medium vertical space"),
    ("bigskip", "", 3, "a big vertical space"),
    ("hfill", "", 3, "push what follows to the right margin"),
    ("quad", "", 3, "space of 1em"),
    ("qquad", "", 2, "space of 2em"),
    ("newpage", "", 3, "start a new page; shown as a divider"),
    ("clearpage", "", 2, "start a new page after placing all figures; shown as a divider"),
    ("pagebreak", "", 2, "break the page here; shown as a divider"),
    ("hrule", "", 2, "horizontal line across the page"),
    ("hrulefill", "", 2, "horizontal line that fills the rest of the line"),
    ("rule", "{width}{height}", 2, "a filled box: a line of a given size", None, "",
     r"\rule{${1:\linewidth}}{${2:0.4pt}}"),
    ("qedhere", "", 4, "put the end-of-proof mark here, at the end of a displayed formula", None, "amsthm"),
    ("qed", "", 3, "the end-of-proof mark", None, "amsthm"),
])

_commands("define", TEXT, [
    ("newcommand", "{\\name}{definition}", 7, "define a command", None, "",
     r"\newcommand{\${1:name}}{${2:definition}}"),
    ("newcommand", "{\\name}[n]{definition}", 6, "define a command with n arguments, used as #1, #2, \u2026", None, "",
     r"\newcommand{\${1:name}}[${2:1}]{${3:#1}}"),
    ("renewcommand", "{\\name}{definition}", 3, "change the definition of a command", None, "",
     r"\renewcommand{\${1:name}}{${2:definition}}"),
    ("providecommand", "{\\name}{definition}", 1, "define a command unless it exists already", None, "",
     r"\providecommand{\${1:name}}{${2:definition}}"),
    ("DeclareMathOperator", "{\\name}{text}", 5, "define an operator that is typeset like \\sin", None, "amsmath",
     r"\DeclareMathOperator{\${1:name}}{${2:text}}"),
    ("DeclareMathOperator*", "{\\name}{text}", 3, "define an operator that takes limits underneath, like \\lim",
     None, "amsmath", r"\DeclareMathOperator*{\${1:name}}{${2:text}}"),
    ("newtheorem", "{name}{Title}", 5, "define a numbered theorem-like environment", None, "amsthm",
     r"\newtheorem{${1:name}}{${2:Title}}"),
    ("newtheorem*", "{name}{Title}", 3, "define a theorem-like environment without numbers", None, "amsthm",
     r"\newtheorem*{${1:name}}{${2:Title}}"),
    ("theoremstyle", "{style}", 4, "the look of the theorems defined after it: plain, definition or remark",
     None, "amsthm", r"\theoremstyle{${1:definition}}"),
    ("newenvironment", "{name}{begin}{end}", 3, "define an environment from what opens and what closes it",
     None, "", r"\newenvironment{${1:name}}{${2:begin}}{${3:end}}"),
    ("numberwithin", "{counter}{within}", 3, "restart a counter in every section: (2.1), (2.2), \u2026", None, "amsmath",
     r"\numberwithin{${1:equation}}{${2:section}}"),
    ("setcounter", "{counter}{value}", 3, "set a counter", None, "", r"\setcounter{${1:section}}{${2:0}}"),
    ("addtocounter", "{counter}{amount}", 1, "add to a counter", None, "", r"\addtocounter{${1:equation}}{${2:1}}"),
    ("def", "", 1, "define a command the plain TeX way", None, "", r"\def\${1:name}{${2:definition}}"),
])

_commands("language", TEXT, [
    ("selectlanguage", "{language}", 4, "from here on the note is in another language: its names, its date, its letters for counting",
     None, "babel", r"\selectlanguage{${1:hebrew}}"),
    ("foreignlanguage", "{language}{text}", 3, "a few words of another language, written the way it is written",
     None, "babel", r"\foreignlanguage{${1:english}}{${2:text}}"),
    ("texthebrew", "{text}", 3, "Hebrew words in a sentence of another language, written from the right", None, "polyglossia"),
    ("textenglish", "{text}", 3, "English words in a Hebrew sentence, written from the left", None, "polyglossia"),
    ("L", "{text}", 3, "words written from the left inside a sentence written from the right; in a note with "
     "nothing written from the right, the letter Ł", None, "babel"),
    ("R", "{text}", 3, "words written from the right inside a sentence written from the left", None, "babel"),
    ("LR", "{text}", 1, "words written from the left inside a sentence written from the right", None, "bidi"),
    ("RL", "{text}", 1, "words written from the right inside a sentence written from the left", None, "bidi"),
    ("LRE", "{text}", 1, "words written from the left inside a sentence written from the right", None, "bidi"),
    ("RLE", "{text}", 1, "words written from the right inside a sentence written from the left", None, "bidi"),
    ("setRTL", "", 2, "from here on, and until the environment ends, every block is written from the right", None, "bidi"),
    ("setLTR", "", 2, "from here on, and until the environment ends, every block is written from the left", None, "bidi"),
    ("setmainlanguage", "{language}", 3, "the language of the note", None, "polyglossia",
     r"\setmainlanguage{${1:hebrew}}"),
])

_symbols("symbol", TEXT, 1, r"""
ldots       +++ ellipsis: three dots
dots        ++ ellipsis: three dots
LaTeX       ++ the LaTeX logo
TeX         + the TeX logo
textbackslash   ++ a backslash
textasciitilde  + a tilde
textasciicircum + a circumflex
textbar     a vertical bar
textless    a less-than sign
textgreater a greater-than sign
textunderscore  an underscore
textbullet  + a bullet
textdegree  + a degree sign
textendash  an en dash (same as --)
textemdash  an em dash (same as ---)
textregistered  the registered sign
texttrademark   the trademark sign
copyright   + the copyright sign
S           + the section sign
P           the paragraph sign
dag         a dagger
ddag        a double dagger
pounds      the pound sign
euro        + the euro sign
checkmark   + a check mark
ss          the German sharp s
ae          the ligature ae
oe          the ligature oe
aa          a with a ring
o           o with a stroke
l           l with a stroke
""")

# ── both modes ───────────────────────────────────────────────────────────

_commands("environment", ANY, [
    ("begin", "{environment}", 9, "open an environment", "", "", r"\begin{${1:environment}}"),
    ("end", "{environment}", 6, "close an environment", "", "", r"\end{${1:environment}}"),
])


# ── environments ─────────────────────────────────────────────────────────

ENVIRONMENTS: list[Environment] = []


def _environments(kind: str, mode: str, rows: list[tuple]) -> None:
    """``(name, rank, description[, args[, body[, preview[, package]]]])``."""
    for row in rows:
        name, rank, doc = row[:3]
        args = row[3] if len(row) > 3 else ""
        # Verbatim text is shown as typed, indentation included: its body starts at the margin.
        body = row[4] if len(row) > 4 and row[4] is not None else ("${1}" if kind == "verbatim" else "\t${1}")
        preview = row[5] if len(row) > 5 else ""
        package = row[6] if len(row) > 6 else ""
        ENVIRONMENTS.append(Environment(name, mode, kind, rank, doc, args, body, preview, package))


_environments("display", TEXT, [
    ("equation", 9, "one displayed formula, numbered"),
    ("align", 9, "several formulas aligned at &, each numbered", "", "\t${1} &= ${2}"),
    ("equation*", 7, "one displayed formula, without a number"),
    ("align*", 7, "several formulas aligned at &, without numbers", "", "\t${1} &= ${2}"),
    ("gather", 5, "several centred formulas, each numbered", "", "\t${1} \\\\\n\t${2}"),
    ("gather*", 4, "several centred formulas, without numbers", "", "\t${1} \\\\\n\t${2}"),
    ("multline", 4, "one long formula broken over several lines", "", "\t${1} \\\\\n\t${2}"),
    ("multline*", 3, "one long formula broken over several lines, without a number", "", "\t${1} \\\\\n\t${2}"),
    ("alignat", 2, "formulas aligned in several columns, with the space between them under your control",
     "{${1:2}}", "\t${2} &= ${3} & \\quad ${4} &= ${5}"),
    ("alignat*", 1, "alignat, without numbers", "{${1:2}}", "\t${2} &= ${3} & \\quad ${4} &= ${5}"),
    ("flalign", 1, "aligned formulas spread over the full width", "", "\t${1} &= ${2}"),
    ("flalign*", 1, "flalign, without numbers", "", "\t${1} &= ${2}"),
    ("displaymath", 1, "one displayed formula, without a number (the same as \\[ \\])"),
])

_THEOREM_RANKS = {
    "theorem": 8, "lemma": 8, "definition": 8, "proposition": 7, "corollary": 7, "example": 7, "remark": 7,
    "exercise": 5, "problem": 5, "claim": 5, "conjecture": 4, "fact": 3, "axiom": 3, "question": 3,
    "notation": 3, "assumption": 3, "observation": 3, "note": 3, "property": 2,
}
_environments("theorem", TEXT, [
    (name, _THEOREM_RANKS[name],
     f"{BUILTIN_THEOREMS[name][0].lower()}, numbered; name it with \\begin{{{name}}}[name]")
    for name in _THEOREM_RANKS
])
_environments("theorem", TEXT, [
    ("proof", 8, "proof, closed with the end-of-proof mark; \\begin{proof}[Proof of \u2026] changes its heading"),
    ("solution", 4, "solution of an exercise, closed with the end-of-proof mark"),
])

_environments("list", TEXT, [
    ("itemize", 8, "bulleted list", "", "\t\\item ${1}"),
    ("enumerate", 8, "numbered list", "", "\t\\item ${1}"),
    ("description", 5, "list of terms, each with its explanation", "", "\t\\item[${1:term}] ${2}"),
])

_environments("layout", TEXT, [
    ("center", 5, "centred lines"),
    ("quote", 4, "a short quotation, indented on both sides"),
    ("abstract", 4, "the abstract of the note"),
    ("flushleft", 2, "lines aligned on the left"),
    ("flushright", 2, "lines aligned on the right"),
    ("quotation", 2, "a long quotation, indented on both sides"),
    ("verse", 1, "poetry"),
    ("demo", 1, "LaTeX as it is typed, next to what it gives: for notes about LaTeX"),
    ("minipage", 2, "a box of text with its own width", "{${1:0.48\\linewidth}}", "\t${2}"),
    ("multicols", 2, "text in several columns", "{${1:2}}", "\t${2}", "", "multicol"),
    ("document", 2, "the body of a LaTeX document; a note in Lemma does not need it"),
])

_environments("float", TEXT, [
    ("figure", 6, "a figure with a caption and a number",
     "", "\t\\centering\n\t\\includegraphics[width=${1:0.8}\\linewidth]{${2:https://}}\n\t\\caption{${3:caption}}\n\t\\label{fig:${4:name}}"),
    ("table", 6, "a table with a caption and a number",
     "", "\t\\centering\n\t\\begin{tabular}{${1:lcr}}\n\t\t\\toprule\n\t\t${2:a} & ${3:b} & ${4:c} \\\\\n\t\t\\midrule\n\t\t${5} \\\\\n\t\t\\bottomrule\n\t\\end{tabular}\n\t\\caption{${6:caption}}\n\t\\label{tab:${7:name}}"),
    ("tabular", 6, "rows and columns; l, c, r set the alignment of each column, | draws a rule between two",
     "{${1:lcr}}", "\t${2:a} & ${3:b} & ${4:c} \\\\"),
])

_environments("verbatim", TEXT, [
    ("verbatim", 5, "text shown exactly as typed, in monospace"),
    ("lstlisting", 3, "a code listing", "", None, "", "listings"),
    ("minted", 2, "a code listing in a given language", "{${1:python}}", "${2}", "", "minted"),
    ("comment", 2, "text that is left out of the note", "", None, "", "comment"),
])

_environments("reference", TEXT, [
    ("thebibliography", 4, "the list of references, one \\bibitem each", "{${1:99}}", "\t\\bibitem{${2:key}} ${3}"),
])

_environments("language", TEXT, [
    ("otherlanguage", 3, "a part of the note in another language, written the way that language is written",
     "{${1:english}}", "\t${2}", "", "babel"),
    ("hebrew", 3, "a part of the note in Hebrew, written from the right", "", None, "", "polyglossia"),
    ("english", 3, "a part of the note in English, written from the left", "", None, "", "polyglossia"),
    ("RTL", 2, "a part of the note written from the right, whatever its letters", "", None, "", "bidi"),
    ("LTR", 2, "a part of the note written from the left, whatever its letters", "", None, "", "bidi"),
])

_environments("unsupported", TEXT, [
    ("tikzpicture", 1, "a TikZ drawing; Lemma does not draw it and shows its source instead", "", None, "", "tikz"),
])

_environments("matrix", MATH, [
    ("pmatrix", 8, "matrix in parentheses", "", "\t${1:a} & ${2:b} \\\\\n\t${3:c} & ${4:d}",
     r"\begin{pmatrix}a&b\\c&d\end{pmatrix}"),
    ("bmatrix", 8, "matrix in brackets", "", "\t${1:a} & ${2:b} \\\\\n\t${3:c} & ${4:d}",
     r"\begin{bmatrix}a&b\\c&d\end{bmatrix}"),
    ("matrix", 5, "matrix without delimiters", "", "\t${1:a} & ${2:b} \\\\\n\t${3:c} & ${4:d}",
     r"\begin{matrix}a&b\\c&d\end{matrix}"),
    ("vmatrix", 5, "matrix between bars: a determinant", "", "\t${1:a} & ${2:b} \\\\\n\t${3:c} & ${4:d}",
     r"\begin{vmatrix}a&b\\c&d\end{vmatrix}"),
    ("Bmatrix", 3, "matrix in braces", "", "\t${1:a} & ${2:b} \\\\\n\t${3:c} & ${4:d}",
     r"\begin{Bmatrix}a&b\\c&d\end{Bmatrix}"),
    ("Vmatrix", 3, "matrix between double bars", "", "\t${1:a} & ${2:b} \\\\\n\t${3:c} & ${4:d}",
     r"\begin{Vmatrix}a&b\\c&d\end{Vmatrix}"),
    ("smallmatrix", 3, "small matrix that fits in a line of text", "", "\t${1:a} & ${2:b} \\\\\n\t${3:c} & ${4:d}",
     r"\left(\begin{smallmatrix}a&b\\c&d\end{smallmatrix}\right)"),
    ("array", 4, "rows and columns with a chosen alignment for each column", "{${1:cc}}",
     "\t${2:a} & ${3:b} \\\\\n\t${4:c} & ${5:d}", r"\begin{array}{c|c}a&b\\ \hline c&d\end{array}"),
])

_environments("display", MATH, [
    ("cases", 8, "definition by cases", "", "\t${1:value} & \\text{if } ${2:condition} \\\\\n\t${3:value} & \\text{otherwise}",
     r"\begin{cases}a&\text{if }b\\c&\text{otherwise}\end{cases}"),
    ("aligned", 6, "aligned lines inside another formula", "", "\t${1} &= ${2} \\\\\n\t&= ${3}",
     r"\begin{aligned}a&=b+c\\&=d\end{aligned}"),
    ("split", 5, "one equation split over aligned lines, with one number", "", "\t${1} &= ${2} \\\\\n\t&= ${3}",
     r"\begin{split}a&=b+c\\&=d\end{split}"),
    ("gathered", 3, "centred lines inside another formula", "", "\t${1} \\\\\n\t${2}",
     r"\begin{gathered}a=b\\c=d+e\end{gathered}"),
    ("dcases", 3, "definition by cases, in display style", "",
     "\t${1:value} & \\text{if } ${2:condition} \\\\\n\t${3:value} & \\text{otherwise}",
     r"\begin{dcases}\frac{a}{b}&\text{if }c\\d&\text{otherwise}\end{dcases}", "mathtools"),
    ("rcases", 1, "cases with the brace on the right", "", "\t${1} \\\\\n\t${2}",
     r"\begin{rcases}a\\b\end{rcases}", "mathtools"),
    ("alignedat", 1, "aligned columns inside another formula", "{${1:2}}", "\t${2} &= ${3} & \\quad ${4} &= ${5}",
     r"\begin{alignedat}{2}a&=b&\quad c&=d\end{alignedat}"),
    ("subarray", 1, "small lines, for the limits of a sum", "{${1:l}}", "\t${2} \\\\\n\t${3}",
     r"\sum_{\begin{subarray}{l}i<n\\j<m\end{subarray}}"),
])

#: Environments the user never has to define: name -> Environment.
ENVIRONMENT_INDEX = {env.name: env for env in ENVIRONMENTS}

for _name in PROOF_LIKE:
    assert _name in ENVIRONMENT_INDEX or _name in ("answer", "sketch"), _name


# ── values of arguments ──────────────────────────────────────────────────

def _colors() -> list[dict]:
    items = [{"label": name, "color": value, "rank": 6 if name not in ("grey", "darkgray", "lightgray") else 4,
              "doc": "A base colour of xcolor; themes may tint it."} for name, value in BASE_COLORS.items()]
    items += [{"label": name, "color": value, "rank": 2, "doc": "A named colour (dvipsnames)."}
              for name, value in NAMED_COLORS.items()]
    return items


def _values(rows: list[tuple]) -> list[dict]:
    return [{"label": label, "rank": rank, "doc": doc} for label, rank, doc in rows]


VALUES: dict[str, list[dict]] = {
    "color": _colors(),
    "package": _values([
        ("amsmath", 9, "Displayed equations: align, gather, cases, matrices, \\text. Built into Lemma."),
        ("amssymb", 8, "More math symbols and \\mathbb. Built into Lemma."),
        ("amsthm", 8, "Theorems and proofs. Built into Lemma."),
        ("mathtools", 6, "Extensions of amsmath: dcases, \\coloneqq, stretching arrows."),
        ("graphicx", 7, "\\includegraphics."),
        ("hyperref", 7, "Links, \\url, \\href, \\autoref."),
        ("xcolor", 6, "Colours: \\textcolor, \\color, \\colorbox."),
        ("booktabs", 6, "Table rules: \\toprule, \\midrule, \\bottomrule."),
        ("cleveref", 5, "\\cref: references that name their kind."),
        ("enumitem", 5, "Labels and spacing of lists."),
        ("geometry", 5, "Page margins. A note has no pages, so it changes nothing here."),
        ("inputenc", 4, "Input encoding. Notes are always UTF-8."),
        ("fontenc", 4, "Font encoding. Not needed here."),
        ("babel", 5, "The language of the note: \\usepackage[hebrew]{babel} names theorems, proofs and "
                     "dates in Hebrew. Without it the language is the one most words are in."),
        ("polyglossia", 3, "The language of the note, the XeLaTeX way: \\setmainlanguage{hebrew}."),
        ("bidi", 2, "Text in both directions: \\setRTL, \\LR, \\RL. Each block here finds its own direction."),
        ("fontspec", 3, "Fonts by name. The preview has its own: see the settings."),
        ("culmus", 2, "Hebrew fonts. The preview has its own: see the settings."),
        ("bm", 4, "\\bm: bold math symbols."),
        ("cancel", 3, "\\cancel: strike through parts of a formula."),
        ("mathrsfs", 3, "\\mathscr: script capitals."),
        ("csquotes", 3, "\\enquote: quotation marks."),
        ("soul", 2, "\\hl: highlighting."),
        ("ulem", 2, "\\sout: strike through text."),
        ("todonotes", 3, "\\todo: notes to yourself."),
        ("multicol", 3, "The multicols environment."),
        ("multirow", 2, "\\multirow: table cells over several rows."),
        ("caption", 3, "Caption formatting. Not applied here."),
        ("natbib", 3, "\\citep and \\citet."),
        ("listings", 3, "The lstlisting environment for code."),
        ("minted", 2, "The minted environment for code."),
        ("tikz", 3, "Drawings. Lemma shows the source of a tikzpicture instead of drawing it."),
        ("microtype", 2, "Finer typography. Not applied here."),
        ("parskip", 2, "Space between paragraphs instead of indentation. See the preview settings."),
        ("setspace", 2, "Line spacing. See the preview settings."),
        ("fancyhdr", 1, "Page headers and footers. A note has no pages."),
        ("amsfonts", 2, "Math fonts. Built into Lemma."),
    ]),
    "class": _values([
        ("article", 9, "Short documents: papers, notes, homework."),
        ("report", 4, "Longer documents with chapters."),
        ("book", 4, "Books: chapters, front and back matter."),
        ("amsart", 4, "Articles in the style of the American Mathematical Society."),
        ("memoir", 2, "A flexible class for books and articles."),
        ("beamer", 3, "Slides. Lemma shows frames as boxes."),
        ("letter", 1, "Letters."),
        ("standalone", 1, "A single figure or formula."),
    ]),
    "language": _values([
        ("hebrew", 8, "Hebrew: written from the right; \u05de\u05e9\u05e4\u05d8, \u05d4\u05d5\u05db\u05d7\u05d4, "
                      "\u05d0\u05d9\u05d5\u05e8, and \u05d0, \u05d1, \u05d2 for counting."),
        ("english", 8, "English: written from the left; Theorem, Proof, Figure."),
        ("arabic", 3, "Written from the right. Things keep their English names."),
        ("french", 2, "Written from the left. Things keep their English names."),
        ("german", 2, "Written from the left. Things keep their English names."),
        ("spanish", 2, "Written from the left. Things keep their English names."),
        ("russian", 2, "Written from the left. Things keep their English names."),
    ]),
    "theoremstyle": _values([
        ("plain", 6, "Bold heading, italic text: theorems, lemmas, propositions."),
        ("definition", 7, "Bold heading, upright text: definitions, examples."),
        ("remark", 5, "Italic heading, upright text: remarks, notes."),
    ]),
    "counter": _values([
        ("equation", 8, "Equation numbers."),
        ("section", 7, "Section numbers."),
        ("subsection", 5, "Subsection numbers."),
        ("subsubsection", 3, "Subsubsection numbers."),
        ("chapter", 3, "Chapter numbers."),
        ("figure", 5, "Figure numbers."),
        ("table", 5, "Table numbers."),
        ("footnote", 3, "Footnote numbers."),
        ("theorem", 5, "Theorem numbers."),
        ("enumi", 2, "The item number of a numbered list."),
    ]),
    "graphics": [
        {"label": "width=", "rank": 9, "doc": "Width of the image: 0.8\\linewidth, 6cm, \u2026",
         "snippet": "width=${1:0.8}\\linewidth"},
        {"label": "scale=", "rank": 5, "doc": "Size as a fraction of the available width.", "snippet": "scale=${1:0.5}"},
    ],
    "length": _values([
        ("\\linewidth", 8, "The width of the current line: the text block, a column or a minipage."),
        ("\\textwidth", 6, "The width of the text block."),
        ("1em", 6, "The font size: roughly the width of an M."),
        ("1ex", 3, "Roughly the height of an x."),
        ("1cm", 5, "One centimetre."),
        ("1in", 2, "One inch."),
        ("12pt", 4, "Points: 72.27 to the inch."),
    ]),
    "label": _values([
        ("eq:", 6, "An equation."),
        ("thm:", 5, "A theorem."),
        ("lem:", 5, "A lemma."),
        ("def:", 5, "A definition."),
        ("prop:", 4, "A proposition."),
        ("cor:", 4, "A corollary."),
        ("sec:", 5, "A section."),
        ("fig:", 5, "A figure."),
        ("tab:", 5, "A table."),
        ("ex:", 3, "An example or an exercise."),
        ("rem:", 3, "A remark."),
    ]),
}

for _item in VALUES["language"]:
    assert _item["label"] in LANGUAGE_NAMES, _item["label"]

#: ``(command, index of the mandatory argument)`` -> the set its value comes from.
#: An index of -1 stands for the optional argument.
ARGUMENTS: dict[tuple[str, int], str] = {
    ("begin", 0): "environment", ("end", 0): "end",
    ("usepackage", 0): "package", ("RequirePackage", 0): "package", ("documentclass", 0): "class",
    ("color", 0): "color", ("textcolor", 0): "color", ("colorbox", 0): "color",
    ("fcolorbox", 0): "color", ("fcolorbox", 1): "color",
    ("theoremstyle", 0): "theoremstyle",
    ("setcounter", 0): "counter", ("addtocounter", 0): "counter", ("stepcounter", 0): "counter",
    ("numberwithin", 0): "counter", ("numberwithin", 1): "counter",
    ("includegraphics", -1): "graphics",
    ("selectlanguage", 0): "language", ("foreignlanguage", 0): "language", ("setmainlanguage", 0): "language",
    ("setdefaultlanguage", 0): "language", ("setotherlanguage", 0): "language",
    ("vspace", 0): "length", ("hspace", 0): "length",
    ("label", 0): "label",
}
for _name in ("ref", "eqref", "pageref", "autoref", "cref", "Cref", "nameref", "vref"):
    ARGUMENTS[(_name, 0)] = "ref"
for _name in ("cite", "citep", "citet", "citeauthor", "citeyear", "parencite", "textcite", "autocite", "footcite", "nocite"):
    ARGUMENTS[(_name, 0)] = "cite"

#: The prefix a label usually gets inside an environment, or after a heading.
LABEL_PREFIXES = {
    "equation": "eq:", "align": "eq:", "gather": "eq:", "multline": "eq:", "alignat": "eq:", "flalign": "eq:",
    "figure": "fig:", "table": "tab:", "theorem": "thm:", "lemma": "lem:", "definition": "def:",
    "proposition": "prop:", "corollary": "cor:", "example": "ex:", "exercise": "ex:", "remark": "rem:",
    "section": "sec:", "subsection": "sec:", "subsubsection": "sec:", "chapter": "ch:",
}

#: Commands after which only a delimiter makes sense.
DELIMITER_COMMANDS = frozenset(
    ["left", "right", "middle"] + [size + side for size in ("big", "Big", "bigg", "Bigg") for side in ("", "l", "r", "m")]
)

#: Environments whose content is math (complete.py tells the mode from them).
MATH_DISPLAYS = frozenset(env.name for env in ENVIRONMENTS if env.kind == "display" and env.mode == TEXT) | {
    "eqnarray", "eqnarray*", "math", "xalignat", "xalignat*", "xxalignat",
}
MATH_INNER = frozenset(env.name for env in ENVIRONMENTS if env.mode == MATH) | {"CD", "drcases", "array*"}


def knowledge() -> dict:
    """Everything above, as plain data for the editor."""
    arguments: dict[str, list[int]] = {}
    for command, index in sorted(ARGUMENTS):
        arguments.setdefault(command, []).append(index)
    offered = {entry.name for entry in COMMANDS}
    return {
        "commands": [entry.item() for entry in COMMANDS],
        "environments": [env.item() for env in ENVIRONMENTS],
        "values": VALUES,
        # What the parser understands without it being suggested (\indent, \vfill, old font
        # switches): typed in full, such a command is complete, and no reason to offer a look-alike.
        "known": sorted(name for name in KNOWN_TEXT_COMMANDS if name.isalpha() and name not in offered),
        # Which arguments of which commands are chosen from a list (-1: the optional one),
        # so the editor only asks where there is something to offer.
        "arguments": arguments,
    }
