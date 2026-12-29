"""Document tree -> HTML.

The output is a list of independent top-level blocks rather than one string,
so the preview can keep the DOM of every block that did not change. Formulas
are emitted as ``<span class="tex">source</span>`` placeholders for the math
renderer; a position inside a block is expressed relative to the block
(``data-o``), so text typed above a block does not alter its HTML. A heading
quoted in the table of contents carries no position at all: it is a copy, and
the heading itself is where its formulas are found and their problems reported.
"""

from __future__ import annotations

from html import escape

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

#: reference kind -> (abbreviated name, full name) for \cref / \Cref / \autoref
REF_NAMES = {
    "equation": ("eq.", "Equation"), "section": ("section", "Section"), "figure": ("fig.", "Figure"),
    "table": ("table", "Table"), "item": ("item", "Item"),
}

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

    # ── document ──────────────────────────────────────────────────────────

    def document(self, nodes: list[Node]) -> list[dict]:
        st = self.st
        to_editor = st.lines.to_editor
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
            if kind == "theorem":
                short = full = info.get("title") or "Theorem"
                if style == "cref":
                    short = short.lower()
            else:
                short, full = REF_NAMES.get(kind, ("", ""))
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
        return f"<{tag}{cls}>{lead}{self.inline(node.children)}{tail}</{tag}>"

    def b_heading(self, node: Node) -> str:
        level = node.a["level"]
        tag = HEADING_TAGS[level]
        number = node.a["number"]
        num = f'<span class="sec-num">{escape(number, quote=False)}</span>' if number else ""
        title = self.inline(node.children)
        return f'<{tag} class="sec sec-{HEADING_NAMES[level]}" id="{_attr(node.a["id"])}">{num}{title}</{tag}>'

    def b_list(self, node: Node) -> str:
        kind = node.a["type"]
        level = node.a["level"]
        if kind == "dl":
            items = []
            for item in node.children:
                label = item.a.get("label")
                lead = f'<strong class="desc-label">{self.inline(label)}</strong> ' if label else ""
                items.append(f'<div class="desc-item">{self.blocks(item.children, lead)}</div>')
            return f'<div class="list description">{"".join(items)}</div>'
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
            items.append(f'<li><span class="item-label">{marker}</span><div class="item-body">{self.blocks(item.children)}</div></li>')
        return f'<{tag} class="list {name} lvl-{min(level, 3) + 1}">{"".join(items)}</{tag}>'

    def b_theorem(self, node: Node) -> str:
        a = node.a
        name = escape(a["title"], quote=False)
        if a["number"]:
            name += " " + escape(a["number"], quote=False)
        note = f' <span class="thm-note">({self.inline(a["note"])})</span>' if a["note"] else ""
        lead = f'<span class="thm-head"><span class="thm-name">{name}</span>{note}.</span> '
        return (f'<div class="thm thm-{a["style"]}" id="{_attr(a["id"])}" data-env="{_attr(a["env"])}">'
                f"{self.blocks(node.children, lead)}</div>")

    def b_proof(self, node: Node) -> str:
        a = node.a
        heading = self.inline(a["title"]) if a["title"] else escape(a["heading"], quote=False)
        lead = f'<span class="proof-head">{heading}.</span> '
        tail = f' <span class="qed">{escape(self.st.opts.qed_symbol, quote=False)}</span>' if a["qed"] else ""
        return f'<div class="proof">{self.blocks(node.children, lead, tail)}</div>'

    def b_env(self, node: Node) -> str:
        a = node.a
        name = a["name"]
        style = f' style="text-align:{a["align"]}"' if a.get("align") else ""
        body = self.blocks(node.children)
        title = f'<div class="env-title">{self.inline(a["title"])}</div>' if a.get("title") else ""
        if name in ("quote", "quotation", "verse", "displayquote"):
            return f'<blockquote class="env env-{name}"{style}>{body}</blockquote>'
        if name == "abstract":
            return f'<div class="env env-abstract"{style}><div class="env-title">Abstract</div>{body}</div>'
        if name == "subequations":
            return body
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
        out = ['<div class="table-wrap"><table class="tabular">']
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
                out.append(f'<td class="{" ".join(cell_classes)}"{colspan}>{self.inline(cell.children)}</td>')
                column += span
            out.append("</tr>")
        out.append("</table></div>")
        return "".join(out)

    def b_float(self, node: Node) -> str:
        a = node.a
        ident = f' id="{_attr(a["id"])}"' if a.get("id") else ""
        style = f' style="text-align:{a["align"]}"' if a.get("align") else ""
        sub = " subfloat" if a.get("sub") else ""
        return f'<figure class="float float-{a["type"]}{sub}"{ident}{style}>{self.blocks(node.children)}</figure>'

    def b_caption(self, node: Node) -> str:
        label = node.a.get("label")
        head = f'<span class="cap-label">{escape(label, quote=False)}.</span> ' if label else ""
        return f'<div class="caption">{head}{self.inline(node.children)}</div>'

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
            items.append(f'<li id="bib-{_attr(item.a["key"])}"><span class="item-label">[{label}]</span>'
                         f'<div class="item-body">{self.blocks(item.children)}</div></li>')
        return f'<section class="bibliography"><h2 class="sec sec-section">References</h2><ol class="list bib">{"".join(items)}</ol></section>'

    def b_titleblock(self, node: Node) -> str:
        st = self.st
        if self.in_title:
            return ""  # \maketitle inside \title{...}: do not chase our own tail
        self.in_title = True
        parts = ['<header class="title-block">']
        if st.title:
            parts.append(f'<h1 class="doc-title">{self.inline(st.title)}</h1>')
        if st.author:
            parts.append(f'<div class="doc-author">{self.inline(st.author)}</div>')
        date = self.inline(st.date) if st.date is not None else escape(st.opts.today, quote=False)
        if date:
            parts.append(f'<div class="doc-date">{date}</div>')
        parts.append("</header>")
        self.in_title = False
        return "".join(parts)

    def b_toc(self, node: Node) -> str:
        entries = [e for e in self.st.outline if e["kind"] == "section" and e["level"] <= 3]
        if not entries:
            return '<nav class="toc"><div class="toc-title">Contents</div></nav>'
        items = []
        for entry in entries:
            number = f'<span class="toc-num">{escape(entry["number"], quote=False)}</span>' if entry["number"] else ""
            title = self.heading_html.get(entry["id"]) or escape(entry["title"], quote=False)
            items.append(f'<li class="toc-l{max(entry["level"], 0)}"><a href="#{_attr(entry["id"])}">{number}{title}</a></li>')
        return f'<nav class="toc"><div class="toc-title">Contents</div><ul>{"".join(items)}</ul></nav>'

    def footnotes(self) -> str:
        items = []
        for index, children in enumerate(self.st.footnotes, start=1):
            items.append(f'<li id="fn-{index}"><span class="item-label">{index}</span><div class="item-body">'
                         f'{self.inline(children)} <a class="fn-back" href="#fnref-{index}" aria-label="back to text">↩</a></div></li>')
        return f'<section class="footnotes"><ol class="list">{"".join(items)}</ol></section>'


INLINE_RENDERERS = {
    "math": Renderer.r_math, "style": Renderer.r_style, "size": Renderer.r_size,
    "color": Renderer.r_color, "colorbox": Renderer.r_colorbox, "link": Renderer.r_link,
    "ref": Renderer.r_ref, "cite": Renderer.r_cite, "fnref": Renderer.r_fnref, "br": Renderer.r_br,
    "parbreak": Renderer.r_parbreak, "hspace": Renderer.r_hspace, "image": Renderer.r_image,
    "logo": Renderer.r_logo, "code": Renderer.r_code, "error": Renderer.r_error,
    "unknown": Renderer.r_unknown, "qed": Renderer.r_qed, "authorsep": Renderer.r_authorsep,
    "multicol": Renderer.r_children,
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
