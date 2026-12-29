"""Document tree -> HTML.

The output is a list of independent top-level blocks rather than one string,
so the preview can keep the DOM of every block that did not change. Formulas
are emitted as ``<span class="tex">source</span>`` placeholders for the math
renderer; a position inside a block is expressed relative to the block
(``data-o``), so text typed above a block does not alter its HTML. A heading
quoted in the table of contents carries no position at all: it is a copy, and
the heading itself is where its formulas are found and their problems reported.

A block is written from the left or from the right. In a note that has
letters of both kinds every block decides for itself, by its own letters
(``lang.facing``), and says so with a ``dir`` attribute only where it differs
from the block it is in; a note of one kind has none of this.
"""

from __future__ import annotations

from html import escape

from .lang import NO_LETTERS, REF_NAMES, facing, letters, name_of
from .state import Node, State, braces_balanced, plain_text

BLOCK_KINDS = frozenset({
    "para", "heading", "dmath", "list", "env", "theorem", "proof", "verbatim", "table",
    "float", "caption", "hr", "vspace", "toc", "titleblock", "pagebreak", "bibliography",
    "unsupported",
})

HEADING_TAGS = {-1: "h1", 0: "h1", 1: "h2", 2: "h3", 3: "h4", 4: "h5", 5: "h6"}
HEADING_NAMES = {-1: "part", 0: "chapter", 1: "section", 2: "subsection", 3: "subsubsection",
                 4: "paragraph", 5: "subparagraph"}

#: style code -> (tag, class)
STYLE_HTML = {
    "b": ("strong", None), "i": ("i", None), "em": ("em", None), "sc": ("span", "sc"),
    "tt": ("span", "tt"), "sf": ("span", "sf"), "rm": ("span", "rm"), "up": ("span", "up"),
    "md": ("span", "md"), "normal": ("span", "normal"), "u": ("u", None), "s": ("s", None),
    "sup": ("sup", None), "sub": ("sub", None), "nowrap": ("span", "nowrap"),
    "fbox": ("span", "fbox"), "mark": ("mark", None), "alert": ("span", "alert"),
    "centerline": ("span", "centerline"), "phantom": ("span", "phantom"), "todo": ("span", "todo"),
}

#: Blocks that are written in a direction. The others are the same either way:
#: a formula and a listing always run from the left, a rule has no words.
DIRECTED = frozenset({
    "para", "heading", "list", "item", "theorem", "proof", "env", "table", "cell", "float", "caption",
    "bibliography", "bibitem", "toc", "titleblock",
})
#: Things whose letters are not words of the text around them.
NOT_WORDS = frozenset({
    "math", "dmath", "code", "verbatim", "unknown", "error", "logo", "image", "ref", "cite", "fnref",
    "hspace", "br", "parbreak", "qed", "authorsep", "hr", "vspace", "pagebreak", "unsupported",
})
_DIR_ATTR = {"ltr": ' dir="ltr"', "rtl": ' dir="rtl"'}

LOGOS = {
    "LaTeX": '<span class="tex-logo">L<span class="la">a</span>T<span class="e">e</span>X</span>',
    "TeX": '<span class="tex-logo">T<span class="e">e</span>X</span>',
    "LaTeXe": '<span class="tex-logo">L<span class="la">a</span>T<span class="e">e</span>X&#8201;2<span class="eps">ε</span></span>',
}


def _attr(value: str) -> str:
    return escape(value, quote=True)


def _number_html(number: str) -> str:
    """A printed number as HTML. A custom ``\\tag`` may hold ``$math$``."""
    if "$" not in number:
        return escape(number, quote=False)
    pieces = number.split("$")
    if len(pieces) % 2 == 0:  # an odd number of $: show it as it is
        return escape(number, quote=False)
    out = []
    for index, piece in enumerate(pieces):
        if index % 2 == 0:
            out.append(escape(piece, quote=False))
        elif piece.strip():
            out.append(f'<span class="tex">{escape(piece, quote=False)}</span>')
    return "".join(out)


class Renderer:
    def __init__(self, state: State) -> None:
        self.st = state
        self.base = 0          # start offset of the top-level block being rendered
        self.words = 0
        self.formulas = 0
        self.counting = True
        self.quoting = False   # rendering a copy (a heading for the contents): it has no place of its own
        self.heading_html: dict[str, str] = {}
        self.in_title = False
        self.dir = state.direction()   # of the note as a whole
        #: True if blocks have to be told apart by direction at all.
        self.directed = state.bidi or self.dir == "rtl"
        self.heading_letters: dict[str, tuple] = {}
        self.toc_dirs: dict[str, str] = {}
        self.measuring_title = False

    # ── document ──────────────────────────────────────────────────────────

    def document(self, nodes: list[Node]) -> list[dict]:
        st = self.st
        to_editor = st.lines.to_editor
        if st.bidi or (self.directed and st.opts.direction is None):
            self.direct(nodes, self.dir, st.opts.direction)
        self.collect_headings(nodes)
        blocks: list[dict] = []
        for node in nodes:
            self.base = node.start
            html = self.block(node)
            if not html:
                continue
            blocks.append({
                "html": html, "from": to_editor(node.start), "to": to_editor(max(node.end, node.start)),
                "line": st.lines.line(node.start), "kind": node.kind,
            })
        if st.footnotes:
            end = st.lines.length
            self.base = end
            blocks.append({"html": self.footnotes(), "from": to_editor(end), "to": to_editor(end),
                           "line": st.lines.line(end), "kind": "footnotes"})
        return blocks

    def rel(self, pos: int) -> int:
        """Offset of ``pos`` inside the block being rendered, in editor units."""
        lines = self.st.lines
        if lines.astral is None:
            return pos - self.base
        return lines.to_editor(pos) - lines.to_editor(self.base)

    def origin(self, pos: int) -> str:
        """The ``data-o`` attribute of something found at ``pos``; a copy has none."""
        return "" if self.quoting else f' data-o="{self.rel(pos)}"'

    # ── direction ─────────────────────────────────────────────────────────

    def direct(self, nodes: list, context: str, forced: str | None) -> None:
        """Decide which way every block in ``nodes`` is written, in text written ``context``."""
        blocks: list[Node] = []
        self.count(nodes, blocks)
        for node in blocks:
            self.assign(node, context, forced)

    def count(self, children: list, blocks: list) -> tuple:
        """The letters in ``children``: (right to left, left to right, direction of the first).

        The directed blocks met on the way are added to ``blocks``, each
        holding its own count and the blocks directly inside it.
        """
        rtl = ltr = 0
        first = None
        words: list[str] = []  # the parser hands over a sentence word by word: they are counted together
        for child in children:
            if type(child) is str:
                words.append(child)
                continue
            if child.kind in NOT_WORDS:
                continue  # a formula in the middle of a sentence does not end the counting of it
            if words:
                found = letters("".join(words))
                words.clear()
                if found[2] is not None:
                    rtl += found[0]
                    ltr += found[1]
                    if first is None:
                        first = found[2]
            found = self.measure(child, blocks)
            if found[2] is not None:
                rtl += found[0]
                ltr += found[1]
                if first is None:
                    first = found[2]
        if words:
            found = letters("".join(words))
            if found[2] is not None:
                rtl += found[0]
                ltr += found[1]
                if first is None:
                    first = found[2]
        return rtl, ltr, first

    def measure(self, node: Node, blocks: list) -> tuple:
        kind = node.kind
        if kind in NOT_WORDS:
            return NO_LETTERS
        a = node.a
        if kind not in DIRECTED:
            # A style, a link, a group of words in another language: its words are the block's.
            return NO_LETTERS if kind == "link" and a.get("mono") else self.count(node.children, blocks)
        inside: list[Node] = []
        if kind == "table":
            found = self.count([cell for row in a["rows"] for cell in row["cells"]], inside)
        elif kind == "titleblock":
            found = NO_LETTERS
            if not self.measuring_title:  # \maketitle inside \title{...}
                st = self.st
                self.measuring_title = True
                # The title, the authors and the date are lines of their own: each is
                # counted by itself, and the block is written the way most of it is.
                lines = a["lines"] = {}
                rtl = ltr = 0
                first = None
                for key, field in (("title", st.title), ("author", st.author), ("date", st.date)):
                    own: list[Node] = []
                    counted = self.count(field or (), own)
                    lines[key] = (counted, own)
                    if counted[2] is not None:
                        rtl += counted[0]
                        ltr += counted[1]
                        if first is None:
                            first = counted[2]
                found = (rtl, ltr, first)
                self.measuring_title = False
        elif kind == "toc":
            found = NO_LETTERS  # its headings are counted when all of them are known
        else:
            if kind == "list" and a["type"] == "dl":
                for item in node.children:
                    item.a["term"] = True
            found = self.count(node.children, inside)
            if a.get("term") and a.get("label"):  # the term of a description is part of what it says
                term = self.count(a["label"], inside)
                if term[2] is not None:
                    found = (found[0] + term[0], found[1] + term[1], term[2])
            if kind == "heading":
                self.heading_letters[a["id"]] = found
        a["letters"] = found
        a["inside"] = inside
        blocks.append(node)
        return found

    def assign(self, node: Node, context: str, forced: str | None) -> None:
        a = node.a
        forced = a.get("fdir") or forced  # a part that says how it is written, and all that is in it
        if forced is not None:
            direction = forced
        elif node.kind == "toc":
            direction = context  # a list of the note's, whatever most of its headings are written in
            self.direct_contents(direction)
        else:
            direction = facing(context, *a["letters"])
        a["dir"] = direction
        if direction != context:
            a["da"] = _DIR_ATTR[direction]
        for inner in a["inside"]:
            self.assign(inner, direction, forced)
        lines = a.get("lines")
        if lines:  # of a title block: a date in Hebrew under a title in English is still written from the right
            turned = a["turned"] = {}
            for key, (counted, own) in lines.items():
                way = forced or facing(direction, *counted)
                if way != direction:
                    turned[key] = _DIR_ATTR[way]
                for inner in own:
                    self.assign(inner, way, forced)

    def direct_contents(self, direction: str) -> None:
        """Which headings of the table of contents are written against it: they turn their words, not their line."""
        for entry in self.st.outline:
            if entry["kind"] == "section" and entry["level"] <= 3:
                own = facing(direction, *self.heading_letters.get(entry["id"], NO_LETTERS))
                if own != direction:
                    self.toc_dirs[entry["id"]] = _DIR_ATTR[own]

    def name_dir(self, name: str, context: str | None) -> str:
        """The attribute of a name (Theorem, משפט) that stands in text written the other way."""
        if not self.directed:
            return ""
        rtl, ltr, _first = letters(name)
        own = "rtl" if rtl > ltr else "ltr" if ltr > rtl else None
        return _DIR_ATTR[own] if own is not None and own != (context or self.dir) else ""

    def lead_dir(self, node: Node) -> str | None:
        """The direction of the paragraph that the heading of a theorem or a proof is run into."""
        first = node.children[0] if node.children else None
        if first is not None and type(first) is not str and first.kind == "para":
            return first.a.get("dir") or node.a.get("dir")
        return node.a.get("dir")

    def collect_headings(self, nodes: list) -> None:
        """Render every heading title up front: the table of contents needs them all."""
        counting = self.counting
        self.counting = False
        self.quoting = True
        stack = list(nodes)
        while stack:
            node = stack.pop()
            if type(node) is str:
                continue
            if node.kind == "heading":
                self.heading_html[node.a["id"]] = self.inline(node.children)
            elif node.kind in ("env", "theorem", "proof", "list", "item", "float"):
                stack.extend(node.children)
        self.counting = counting
        self.quoting = False

    # ── inline ────────────────────────────────────────────────────────────

    def inline(self, children: list) -> str:
        out: list[str] = []
        append = out.append
        render = INLINE_RENDERERS
        counting = self.counting
        for child in children:
            if type(child) is str:
                if counting and (child[-1:].isalnum() or child[:1].isalnum()):
                    self.words += 1
                if "&" in child or "<" in child or ">" in child:
                    child = escape(child, quote=False)
                append(child)
            else:
                append(render[child.kind](self, child))
        return "".join(out)

    def math_tex(self, parts: list) -> str:
        if len(parts) == 1 and type(parts[0]) is str:
            return parts[0]
        labels = self.st.labels
        out: list[str] = []
        for part in parts:
            if type(part) is str:
                out.append(part)
                continue
            _kind, key, style = part
            info = labels.get(key)
            number = (info["num"] if info else "") or "??"
            if not braces_balanced(number) or number.count("$") % 2:
                number = number.replace("\\", "").replace("{", "").replace("}", "").replace("$", "")
            out.append(f"(\\text{{{number}}})" if style == "eqref" else f"\\text{{{number}}}")
        return "".join(out)

    def r_math(self, node: Node) -> str:
        tex = self.math_tex(node.a["parts"]).strip()
        if not tex:
            return ""
        if self.counting:
            self.formulas += 1
        return f'<span class="tex"{self.origin(node.start)}>{escape(tex, quote=False)}</span>'

    def r_dmath(self, node: Node) -> str:
        tex = self.math_tex(node.a["parts"]).strip()
        if self.counting:
            self.formulas += 1
        ident = f' id="{_attr(node.a["id"])}"' if node.a.get("id") else ""
        return (f'<div class="tex tex-display"{ident} data-env="{node.a["env"]}"'
                f'{self.origin(node.start)}>{escape(tex, quote=False)}</div>')

    def r_style(self, node: Node) -> str:
        inner = self.inline(node.children)
        style = node.a["s"]
        if style == "plain":
            return inner
        if style == "quote":
            return f"“{inner}”"
        if style == "bi":
            return f"<strong><i>{inner}</i></strong>"
        tag, cls = STYLE_HTML.get(style, ("span", None))
        return f'<{tag} class="{cls}">{inner}</{tag}>' if cls else f"<{tag}>{inner}</{tag}>"

    def r_size(self, node: Node) -> str:
        return f'<span class="sz-{node.a["s"]}">{self.inline(node.children)}</span>'

    def r_color(self, node: Node) -> str:
        inner = self.inline(node.children)
        color = node.a["color"]
        return f'<span style="color:{_attr(color)}">{inner}</span>' if color else inner

    def r_colorbox(self, node: Node) -> str:
        style = ""
        if node.a.get("color"):
            style += f"background:{node.a['color']};"
        if node.a.get("frame"):
            style += f"border:1px solid {node.a['frame']};"
        return f'<span class="colorbox" style="{_attr(style)}">{self.inline(node.children)}</span>'

    def r_link(self, node: Node) -> str:
        inner = self.inline(node.children)
        cls = "link mono" if node.a["mono"] else "link"
        url = node.a["url"]
        if url is None:
            return f'<span class="{cls} disabled">{inner}</span>'
        target = "" if url.startswith("#") else ' target="_blank" rel="noopener noreferrer"'
        return f'<a class="{cls}" href="{_attr(url)}"{target}>{inner}</a>'

    def r_ref(self, node: Node) -> str:
        key = node.a["key"]
        style = node.a["style"]
        info = self.st.labels.get(key)
        if info is None:
            return f'<span class="ref missing" title="undefined reference: {_attr(key)}">??</span>'
        number = _number_html(info["num"] or "?")
        kind = info["kind"]
        if style == "eqref":
            text = f"({number})"
        elif style == "nameref":
            text = escape(info.get("title") or info["num"] or "?", quote=False)
        elif style in ("autoref", "cref", "Cref"):
            language = node.a.get("lang") or "en"
            if kind == "theorem":
                short = full = info.get("title") or name_of("theorem", language)
                if style == "cref":
                    short = short.lower()
            else:
                short, full = (REF_NAMES.get(language) or REF_NAMES["en"]).get(kind, ("", ""))
            name = escape(short if style == "cref" else full, quote=False)
            if kind == "equation" and style != "autoref":
                number = f"({number})"
            text = f"{name}&nbsp;{number}" if name else number
        else:
            text = number
        if not info["id"]:
            return f'<span class="ref" data-ref="{_attr(key)}">{text}</span>'
        return f'<a class="ref" href="#{_attr(info["id"])}" data-ref="{_attr(key)}">{text}</a>'

    def r_cite(self, node: Node) -> str:
        bib = self.st.bib
        pieces = []
        for key in node.a["keys"]:
            label = bib.get(key)
            if label is None:
                pieces.append(f'<span class="cite-key">{escape(key, quote=False)}</span>')
            else:
                pieces.append(f'<a class="ref" href="#bib-{_attr(key)}">{escape(label, quote=False)}</a>')
        text = ", ".join(pieces)
        if node.a["note"]:
            text += ", " + self.inline(node.a["note"])
        return f'<span class="cite">[{text}]</span>'

    def r_fnref(self, node: Node) -> str:
        n = node.a["n"]
        return f'<sup class="fn-ref"><a href="#fn-{n}" id="fnref-{n}">{n}</a></sup>'

    def r_br(self, node: Node) -> str:
        return "<br>"

    def r_parbreak(self, node: Node) -> str:
        return '<span class="parbreak"></span>'

    def r_hspace(self, node: Node) -> str:
        width = node.a["width"]
        if width is None:
            return '<span class="hfill"></span>'
        return f'<span class="hspace" style="width:{_attr(width)}"></span>'

    def r_image(self, node: Node) -> str:
        src = node.a["src"]
        path = node.a["path"]
        if src is None:
            return f'<span class="graphic-missing" title="local images cannot be loaded">image: {escape(path, quote=False)}</span>'
        style = f' style="width:{_attr(node.a["width"])}"' if node.a["width"] else ""
        return (f'<img class="graphic" src="{_attr(src)}" alt="{_attr(path)}" loading="lazy" decoding="async"'
                f' referrerpolicy="no-referrer"{style}>')

    def r_logo(self, node: Node) -> str:
        return LOGOS[node.a["text"]]

    def r_code(self, node: Node) -> str:
        return f"<code>{escape(node.a['text'], quote=False)}</code>"

    def r_error(self, node: Node) -> str:
        return f'<span class="tex-error"{self.origin(node.start)}>{escape(node.a["text"], quote=False)}</span>'

    def r_unknown(self, node: Node) -> str:
        return (f'<span class="tex-unknown" title="unknown command"{self.origin(node.start)}>'
                f'{escape(node.a["text"], quote=False)}</span>')

    def r_qed(self, node: Node) -> str:
        return f'<span class="qed">{escape(self.st.opts.qed_symbol, quote=False)}</span>'

    def r_authorsep(self, node: Node) -> str:
        return '<span class="author-sep"></span>'

    def r_children(self, node: Node) -> str:
        return self.inline(node.children)

    def r_bdi(self, node: Node) -> str:
        """Words written their own way inside a sentence: ``\\L{...}``, ``\\texthebrew{...}``."""
        lang = f' lang="{node.a["lang"]}"' if node.a.get("lang") else ""
        return f'<span{_DIR_ATTR[node.a["dir"]]}{lang}>{self.inline(node.children)}</span>'

    # ── blocks ────────────────────────────────────────────────────────────

    def block(self, node: Node) -> str:
        return BLOCK_RENDERERS[node.kind](self, node)

    def blocks(self, nodes: list, lead: str = "", tail: str = "") -> str:
        """Render blocks; ``lead`` / ``tail`` are run into the first / last paragraph."""
        if not nodes:
            return f"<p>{lead}{tail}</p>" if (lead or tail) else ""
        out: list[str] = []
        last = len(nodes) - 1
        for index, node in enumerate(nodes):
            before = lead if index == 0 else ""
            after = tail if index == last else ""
            if node.kind == "para":
                out.append(self.b_para(node, before, after))
            else:
                if before:
                    out.append(f"<p>{before}</p>")
                out.append(BLOCK_RENDERERS[node.kind](self, node))
                if after:
                    out.append(f'<p class="tail">{after}</p>')
        return "".join(out)

    def b_para(self, node: Node, lead: str = "", tail: str = "") -> str:
        classes = []
        if node.a.get("noindent"):
            classes.append("noindent")
        if node.a.get("cont"):
            classes.append("cont")
        tag = "p"
        for child in node.children:
            if type(child) is not str and child.kind in BLOCK_KINDS:
                tag = "div"
                classes.append("p")
                break
        cls = f' class="{" ".join(classes)}"' if classes else ""
        return f"<{tag}{cls}{node.a.get('da', '')}>{self.lines(node.children, lead, tail)}</{tag}>"

    def lines(self, children: list, lead: str = "", tail: str = "") -> str:
        """What a paragraph holds, a line of it with ``\\hfill`` on it written as a row.

        A fill pushes apart what stands before it and what stands after it on its line. Such
        a line is a row of its sides, with the fills between them (document.css lays it out
        so). A piece of a row loses the space at its ends: were each word, formula and
        emphasis a piece of its own, "Solve $x$ for" would be written without its spaces. So
        a side is one piece, and inside it the line is as anywhere else.

        A line ends where the paragraph does, at ``\\\\``, and at what stands on lines of its
        own (a displayed formula). A line without a fill is written as it always was.
        """
        for child in children:
            if type(child) is not str and child.kind == "hspace" and child.a["width"] is None:
                break
        else:
            return f"{lead}{self.inline(children)}{tail}"
        out: list[str] = []
        sides = [lead]      # of the line being read: what stands between its fills
        first = True        # that line begins the paragraph
        start = 0
        for index, child in enumerate(children):
            if type(child) is str:
                continue
            kind = child.kind
            if kind == "hspace":
                if child.a["width"] is None:
                    sides[-1] += self.inline(children[start:index])
                    sides.append("")
                    start = index + 1
            elif kind == "br" or kind == "parbreak" or kind in BLOCK_KINDS:
                sides[-1] += self.inline(children[start:index])
                out.append(self.row(sides, first))
                # A row is a block: the line has ended with it, and <br> would add an empty one.
                if kind != "br" or len(sides) == 1:
                    out.append(self.inline(children[index:index + 1]))
                sides = [""]
                first = False
                start = index + 1
        sides[-1] += self.inline(children[start:]) + tail
        out.append(self.row(sides, first))
        return "".join(out)

    def row(self, sides: list, first: bool) -> str:
        """A line of a paragraph from its sides: as it is if it has no fill, and a row if it has."""
        if len(sides) == 1:
            return sides[0]
        between = '<span class="hfill"></span>'.join(
            f'<span class="side">{side}</span>' if side.strip() else "" for side in sides)
        return f'<span class="row{" first" if first else ""}">{between}</span>'

    def b_heading(self, node: Node) -> str:
        level = node.a["level"]
        tag = HEADING_TAGS[level]
        number = node.a["number"]
        num = f'<span class="sec-num">{escape(number, quote=False)}</span>' if number else ""
        title = self.inline(node.children)
        return (f'<{tag} class="sec sec-{HEADING_NAMES[level]}" id="{_attr(node.a["id"])}"{node.a.get("da", "")}>'
                f"{num}{title}</{tag}>")

    def b_list(self, node: Node) -> str:
        kind = node.a["type"]
        level = node.a["level"]
        da = node.a.get("da", "")
        if kind == "dl":
            items = []
            for item in node.children:
                label = item.a.get("label")
                lead = f'<strong class="desc-label">{self.inline(label)}</strong> ' if label else ""
                items.append(f'<div class="desc-item"{item.a.get("da", "")}>{self.blocks(item.children, lead)}</div>')
            return f'<div class="list description"{da}>{"".join(items)}</div>'
        tag = "ol" if kind == "ol" else "ul"
        name = "enumerate" if kind == "ol" else "itemize"
        bullet = escape(node.a["bullet"], quote=False)
        items = []
        for item in node.children:
            label = item.a.get("label")
            if label is not None:
                marker = self.inline(label)
            elif item.a.get("number"):
                marker = escape(item.a["number"], quote=False)
            elif item.a.get("implicit"):
                marker = ""
            else:
                marker = bullet
            items.append(f'<li{item.a.get("da", "")}><span class="item-label">{marker}</span>'
                         f'<div class="item-body">{self.blocks(item.children)}</div></li>')
        return f'<{tag} class="list {name} lvl-{min(level, 3) + 1}"{da}>{"".join(items)}</{tag}>'

    def b_theorem(self, node: Node) -> str:
        a = node.a
        name = escape(a["title"], quote=False)
        if a["number"]:
            name += " " + escape(a["number"], quote=False)
        note = f' <span class="thm-note">({self.inline(a["note"])})</span>' if a["note"] else ""
        head = self.name_dir(a["title"], self.lead_dir(node))
        lead = f'<span class="thm-head"{head}><span class="thm-name">{name}</span>{note}.</span> '
        return (f'<div class="thm thm-{a["style"]}" id="{_attr(a["id"])}" data-env="{_attr(a["env"])}"{a.get("da", "")}>'
                f"{self.blocks(node.children, lead)}</div>")

    def b_proof(self, node: Node) -> str:
        a = node.a
        heading = self.inline(a["title"]) if a["title"] else escape(a["heading"], quote=False)
        head = "" if a["title"] else self.name_dir(a["heading"], self.lead_dir(node))
        lead = f'<span class="proof-head"{head}>{heading}.</span> '
        tail = f' <span class="qed">{escape(self.st.opts.qed_symbol, quote=False)}</span>' if a["qed"] else ""
        return f'<div class="proof"{a.get("da", "")}>{self.blocks(node.children, lead, tail)}</div>'

    def b_env(self, node: Node) -> str:
        a = node.a
        name = a["name"]
        style = (f' style="text-align:{a["align"]}"' if a.get("align") else "") + a.get("da", "")
        body = self.blocks(node.children)
        title = f'<div class="env-title">{self.inline(a["title"])}</div>' if a.get("title") else ""
        if name in ("quote", "quotation", "verse", "displayquote"):
            return f'<blockquote class="env env-{name}"{style}>{body}</blockquote>'
        if name == "abstract":
            heading = a.get("heading") or "Abstract"
            return (f'<div class="env env-abstract"{style}><div class="env-title"{self.name_dir(heading, a.get("dir"))}>'
                    f"{escape(heading, quote=False)}</div>{body}</div>")
        if name == "subequations":
            return body
        if name == "demo":
            # What was typed, and what it gives. The source is LaTeX: written from the left, whatever the note is.
            source = escape(a.get("source", ""), quote=False)
            return (f'<div class="env env-demo"{style}><pre class="demo-source" dir="ltr"><code>{source}</code></pre>'
                    f'<div class="demo-result">{body}</div></div>')
        if not a["known"]:
            label = f'<div class="env-label">{escape(name, quote=False)}</div>'
            return f'<div class="env env-unknown" data-env="{_attr(name)}"{style}>{label}{body}</div>'
        return f'<div class="env env-{_attr(name)}"{style}>{title}{body}</div>'

    def b_verbatim(self, node: Node) -> str:
        lang = f' data-lang="{_attr(node.a["lang"])}"' if node.a.get("lang") else ""
        return f'<pre class="verbatim"{lang}><code>{escape(node.a["text"], quote=False)}</code></pre>'

    def b_table(self, node: Node) -> str:
        columns = node.a["columns"]
        rows = node.a["rows"]
        out = [f'<div class="table-wrap"><table class="tabular"{node.a.get("da", "")}>']
        last = len(rows) - 1
        for row_index, row in enumerate(rows):
            classes = []
            if row["rule"]:
                classes.append(f"rule-{row['rule']}")
            if row_index == last and node.a["last_rule"]:
                classes.append(f"rule-below-{node.a['last_rule']}")
            out.append(f'<tr class="{" ".join(classes)}">' if classes else "<tr>")
            column = 0
            for cell in row["cells"]:
                span = cell.a["span"]
                spec = columns[column] if column < len(columns) else None
                align = cell.a["align"] or (spec["align"] if spec else "l")
                cell_classes = [f"al-{align}"]
                if spec and spec["left"]:
                    cell_classes.append("bl")
                end_spec = columns[column + span - 1] if column + span - 1 < len(columns) else None
                if end_spec and end_spec["right"]:
                    cell_classes.append("br")
                colspan = f' colspan="{span}"' if span > 1 else ""
                inner = self.inline(cell.children)
                if cell.a.get("da"):
                    # The words turn, the cell does not: its side of the column and its rules are the table's.
                    inner = f'<span{cell.a["da"]}>{inner}</span>'
                out.append(f'<td class="{" ".join(cell_classes)}"{colspan}>{inner}</td>')
                column += span
            out.append("</tr>")
        out.append("</table></div>")
        return "".join(out)

    def b_float(self, node: Node) -> str:
        a = node.a
        ident = f' id="{_attr(a["id"])}"' if a.get("id") else ""
        style = f' style="text-align:{a["align"]}"' if a.get("align") else ""
        sub = " subfloat" if a.get("sub") else ""
        return (f'<figure class="float float-{a["type"]}{sub}"{ident}{style}{a.get("da", "")}>'
                f"{self.blocks(node.children)}</figure>")

    def b_caption(self, node: Node) -> str:
        label = node.a.get("label")
        head = ""
        if label:
            head = f'<span class="cap-label"{self.name_dir(label, node.a.get("dir"))}>{escape(label, quote=False)}.</span> '
        return f'<div class="caption"{node.a.get("da", "")}>{head}{self.inline(node.children)}</div>'

    def b_hr(self, node: Node) -> str:
        return '<hr class="rule">'

    def b_vspace(self, node: Node) -> str:
        return f'<div class="vspace" style="height:{_attr(node.a["height"])}"></div>'

    def b_pagebreak(self, node: Node) -> str:
        return '<div class="pagebreak" role="separator" aria-label="page break"></div>'

    def b_unsupported(self, node: Node) -> str:
        name = escape(node.a["name"], quote=False)
        return (f'<div class="unsupported"><div class="unsupported-label">{name} &middot; not typeset in the preview</div>'
                f'<pre><code>{escape(node.a["text"], quote=False)}</code></pre></div>')

    def b_bibliography(self, node: Node) -> str:
        items = []
        for item in node.children:
            label = escape(item.a["label"], quote=False)
            items.append(f'<li id="bib-{_attr(item.a["key"])}"{item.a.get("da", "")}><span class="item-label">[{label}]</span>'
                         f'<div class="item-body">{self.blocks(item.children)}</div></li>')
        heading = node.a.get("heading") or "References"
        return (f'<section class="bibliography"{node.a.get("da", "")}>'
                f'<h2 class="sec sec-section"{self.name_dir(heading, node.a.get("dir"))}>{escape(heading, quote=False)}</h2>'
                f'<ol class="list bib">{"".join(items)}</ol></section>')

    def b_titleblock(self, node: Node) -> str:
        st = self.st
        if self.in_title:
            return ""  # \maketitle inside \title{...}: do not chase our own tail
        self.in_title = True
        turned = node.a.get("turned") or {}
        parts = [f'<header class="title-block"{node.a.get("da", "")}>']
        if st.title:
            parts.append(f'<h1 class="doc-title"{turned.get("title", "")}>{self.inline(st.title)}</h1>')
        if st.author:
            parts.append(f'<div class="doc-author"{turned.get("author", "")}>{self.inline(st.author)}</div>')
        if st.date is not None:
            date, way = self.inline(st.date), turned.get("date", "")
        else:
            # The date the engine writes is written the way its language is, whichever way the block goes.
            today = st.today(st.main_language)
            date, way = escape(today, quote=False), self.name_dir(today, node.a.get("dir"))
        if date:
            parts.append(f'<div class="doc-date"{way}>{date}</div>')
        parts.append("</header>")
        self.in_title = False
        return "".join(parts)

    def b_toc(self, node: Node) -> str:
        entries = [e for e in self.st.outline if e["kind"] == "section" and e["level"] <= 3]
        heading = node.a.get("heading") or "Contents"
        head = (f'<nav class="toc"{node.a.get("da", "")}><div class="toc-title"{self.name_dir(heading, node.a.get("dir"))}>'
                f"{escape(heading, quote=False)}</div>")
        if not entries:
            return head + "</nav>"
        items = []
        for entry in entries:
            number = f'<span class="toc-num">{escape(entry["number"], quote=False)}</span>' if entry["number"] else ""
            title = self.heading_html.get(entry["id"]) or escape(entry["title"], quote=False)
            turned = self.toc_dirs.get(entry["id"])
            if turned:
                # Its number stays in the column of the numbers, on the side where the lines of the list begin.
                title = f"<span{turned}>{title}</span>"
            items.append(f'<li class="toc-l{max(entry["level"], 0)}"><a href="#{_attr(entry["id"])}">{number}{title}</a></li>')
        return f'{head}<ul>{"".join(items)}</ul></nav>'

    def footnotes(self) -> str:
        items = []
        st = self.st
        for index, children in enumerate(st.footnotes, start=1):
            da = ""
            if self.directed:
                forced = st.footnote_dirs[index - 1] or st.opts.direction
                inside: list[Node] = []
                found = self.count(children, inside)
                direction = forced or facing(self.dir, *found)
                for node in inside:
                    self.assign(node, direction, forced)
                if direction != self.dir:
                    da = _DIR_ATTR[direction]
            items.append(f'<li id="fn-{index}"{da}><span class="item-label">{index}</span><div class="item-body">'
                         f'{self.inline(children)} <a class="fn-back" href="#fnref-{index}" aria-label="back to text">↩</a></div></li>')
        return f'<section class="footnotes"><ol class="list">{"".join(items)}</ol></section>'


INLINE_RENDERERS = {
    "math": Renderer.r_math, "style": Renderer.r_style, "size": Renderer.r_size,
    "color": Renderer.r_color, "colorbox": Renderer.r_colorbox, "link": Renderer.r_link,
    "ref": Renderer.r_ref, "cite": Renderer.r_cite, "fnref": Renderer.r_fnref, "br": Renderer.r_br,
    "parbreak": Renderer.r_parbreak, "hspace": Renderer.r_hspace, "image": Renderer.r_image,
    "logo": Renderer.r_logo, "code": Renderer.r_code, "error": Renderer.r_error,
    "unknown": Renderer.r_unknown, "qed": Renderer.r_qed, "authorsep": Renderer.r_authorsep,
    "multicol": Renderer.r_children, "bdi": Renderer.r_bdi,
}

BLOCK_RENDERERS = {
    "para": Renderer.b_para, "heading": Renderer.b_heading, "dmath": Renderer.r_dmath,
    "list": Renderer.b_list, "theorem": Renderer.b_theorem, "proof": Renderer.b_proof,
    "env": Renderer.b_env, "verbatim": Renderer.b_verbatim, "table": Renderer.b_table,
    "float": Renderer.b_float, "caption": Renderer.b_caption, "hr": Renderer.b_hr,
    "vspace": Renderer.b_vspace, "pagebreak": Renderer.b_pagebreak, "unsupported": Renderer.b_unsupported,
    "bibliography": Renderer.b_bibliography, "titleblock": Renderer.b_titleblock, "toc": Renderer.b_toc,
}

# Block nodes can also turn up inside inline content (a list in a \parbox, ...).
for _kind, _renderer in BLOCK_RENDERERS.items():
    INLINE_RENDERERS.setdefault(_kind, _renderer)


def note_title(state: State, nodes: list[Node]) -> str:
    """A display title for the note: \\title, else the first heading, else its first words."""
    if state.title:
        text = plain_text(state.title)
        if text:
            return text
    for entry in state.outline:
        if entry["kind"] == "section" and entry["title"]:
            return entry["title"]
    for node in nodes:
        if node.kind == "para":
            text = plain_text(node.children)
            if text:
                return text if len(text) <= 60 else text[:57].rstrip() + "…"
    return ""
