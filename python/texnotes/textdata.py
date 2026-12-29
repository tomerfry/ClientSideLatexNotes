"""Static tables for text-mode LaTeX: symbols, accents, colours, lengths."""

from __future__ import annotations

import re
import unicodedata

# ── symbols ────────────────────────────────────────────────────────────────

#: Commands that stand for a piece of text.
TEXT_SYMBOLS = {
    "ldots": "…", "dots": "…", "textellipsis": "…", "dotsc": "…",
    "textbackslash": "\\", "textasciitilde": "~", "textasciicircum": "^",
    "textbar": "|", "textless": "<", "textgreater": ">", "textunderscore": "_",
    "textdollar": "$", "textbullet": "•", "textperiodcentered": "·", "textdegree": "°",
    "copyright": "©", "textcopyright": "©", "textregistered": "®", "texttrademark": "™",
    "S": "§", "P": "¶", "dag": "†", "ddag": "‡", "pounds": "£", "textsterling": "£",
    "euro": "€", "texteuro": "€", "textendash": "–", "textemdash": "—",
    "textquoteleft": "‘", "textquoteright": "’", "textquotedblleft": "“",
    "textquotedblright": "”", "guillemotleft": "«", "guillemotright": "»",
    "slash": "/", "textexclamdown": "¡", "textquestiondown": "¿",
    "ss": "ß", "ae": "æ", "AE": "Æ", "oe": "œ", "OE": "Œ", "o": "ø", "O": "Ø",
    "aa": "å", "AA": "Å", "l": "ł", "L": "Ł", "i": "ı", "j": "ȷ",
    "checkmark": "✓", "textvisiblespace": "␣", "textpm": "±", "texttimes": "×",
    "quad": "\u2003", "qquad": "\u2003\u2003", "enspace": "\u2002", "enskip": "\u2002",
    "thinspace": "\u2009", "space": " ", "nobreakspace": "\u00a0",
    "textasteriskcentered": "∗", "textparagraph": "¶", "textsection": "§",
    "lq": "‘", "rq": "’", "textmu": "µ", "textonehalf": "½", "textquotesingle": "'",
    "textquotedbl": '"', "textrightarrow": "→", "textleftarrow": "←",
}

#: Control symbols (backslash + one non-letter).
CONTROL_SYMBOLS = {
    "\\&": "&", "\\%": "%", "\\$": "$", "\\#": "#", "\\_": "_", "\\{": "{", "\\}": "}",
    "\\ ": " ", "\\\n": " ", "\\\t": " ",
    "\\,": "\u2009", "\\;": "\u2005", "\\:": "\u2005", "\\!": "", "\\-": "\u00ad",
    "\\/": "", "\\@": "", "\\|": "‖", "\\>": " ", "\\*": "",
}

#: Accent commands -> combining character.
ACCENTS = {
    "'": "\u0301", "`": "\u0300", "^": "\u0302", '"': "\u0308", "~": "\u0303",
    "=": "\u0304", ".": "\u0307", "u": "\u0306", "v": "\u030c", "H": "\u030b",
    "c": "\u0327", "d": "\u0323", "b": "\u0331", "r": "\u030a", "k": "\u0328",
}

_DOTLESS = {"\u0131": "i", "\u0237": "j"}
_BARE_ACCENTS = {"~": "~", "^": "^", "'": "\u00b4", "`": "`", '"': "\u00a8", "=": "\u00af", ".": "\u02d9"}


def apply_accent(accent: str, base: str) -> str:
    """``apply_accent("'", "e") == "é"``. An empty base yields the bare accent."""
    combining = ACCENTS.get(accent)
    if combining is None:
        return base
    if not base:
        return _BARE_ACCENTS.get(accent, "")
    head = _DOTLESS.get(base[0], base[0])
    return unicodedata.normalize("NFC", head + combining) + base[1:]


_LIGATURES = (("---", "—"), ("--", "–"), ("``", "“"), ("''", "”"), ("`", "‘"), ("'", "’"), ("<<", "«"), (">>", "»"))
_LIGATURE_RE = re.compile("|".join(re.escape(src) for src, _ in _LIGATURES))
_LIGATURE_MAP = dict(_LIGATURES)


def typeset_text(text: str) -> str:
    """Apply TeX's text ligatures: dashes and curly quotes."""
    if "-" not in text and "`" not in text and "'" not in text and "<" not in text and ">" not in text:
        return text
    return _LIGATURE_RE.sub(lambda m: _LIGATURE_MAP[m.group()], text)


# ── colours ────────────────────────────────────────────────────────────────

#: xcolor base names. Rendered through CSS variables (``--tex-red`` ...) so a
#: theme can substitute a chalk or ink version of each.
BASE_COLORS = {
    "black": "#000000", "white": "#ffffff", "red": "#e53935", "green": "#2e9d48",
    "blue": "#2f6fdb", "cyan": "#12a5c4", "magenta": "#d0359f", "yellow": "#e0b400",
    "orange": "#ef7d1a", "violet": "#7b3fc4", "purple": "#9a2fb0", "brown": "#8d5a2b",
    "pink": "#e85d9a", "olive": "#7d8a1e", "teal": "#16897f", "lime": "#9acd32",
    "gray": "#808080", "grey": "#808080", "darkgray": "#4a4a4a", "lightgray": "#bdbdbd",
}

#: A useful subset of dvipsnames / svgnames, as fixed colours.
NAMED_COLORS = {
    "Red": "#ed1b23", "Blue": "#2d2f92", "Green": "#00a64f", "Yellow": "#fff200",
    "Orange": "#f58137", "Purple": "#99479b", "Violet": "#58429b", "Magenta": "#ec008c",
    "Cyan": "#00aeef", "Black": "#221e1f", "White": "#ffffff", "Gray": "#949698",
    "Brown": "#792500", "Maroon": "#af3235", "Salmon": "#f69289", "Peach": "#f7965a",
    "Goldenrod": "#ffdf42", "Dandelion": "#fdbc42", "Apricot": "#fbb982",
    "ForestGreen": "#009b55", "OliveGreen": "#3c8031", "LimeGreen": "#8dc73e",
    "SeaGreen": "#3fbc9d", "Emerald": "#00a99d", "Turquoise": "#00b4ce",
    "Aquamarine": "#00b5be", "TealBlue": "#00aeb3", "SkyBlue": "#46c5dd",
    "NavyBlue": "#006eb8", "RoyalBlue": "#0071bc", "MidnightBlue": "#006795",
    "Cerulean": "#00a2e3", "Periwinkle": "#7977b8", "Lavender": "#f49ec4",
    "Orchid": "#af72b0", "Plum": "#92268f", "Mulberry": "#a93c93", "Fuchsia": "#8c368c",
    "Rhodamine": "#ef559f", "CarnationPink": "#f282b4", "Sepia": "#671800",
    "Tan": "#da9d76", "Mahogany": "#a9341f", "BrickRed": "#b6321c", "RedOrange": "#f26035",
    "BurntOrange": "#f7921d", "YellowOrange": "#faa21a", "YellowGreen": "#98cc70",
    "SpringGreen": "#c6dc67", "PineGreen": "#008b72", "JungleGreen": "#00a99a",
    "BlueGreen": "#00b3b8", "ProcessBlue": "#00b0f0", "CornflowerBlue": "#41b0e4",
    "Thistle": "#d883b7", "RubineRed": "#ed017d", "WildStrawberry": "#ee2967",
    "VioletRed": "#ef58a0", "RedViolet": "#a1246b", "RawSienna": "#974006",
    "Bittersweet": "#c04f17", "Melon": "#f89e7b", "GreenYellow": "#dfe674",
}

_HEX_RE = re.compile(r"^#?([0-9a-fA-F]{6}|[0-9a-fA-F]{3})$")


def _hex_to_rgb(value: str) -> tuple[int, int, int]:
    value = value.lstrip("#")
    if len(value) == 3:
        value = "".join(ch * 2 for ch in value)
    return int(value[0:2], 16), int(value[2:4], 16), int(value[4:6], 16)


def _rgb_to_hex(rgb: tuple[float, float, float]) -> str:
    return "#" + "".join(f"{max(0, min(255, round(c))):02x}" for c in rgb)


def _named(name: str) -> str | None:
    return BASE_COLORS.get(name) or NAMED_COLORS.get(name)


def resolve_color(spec: str, model: str | None = None) -> str | None:
    """Turn an xcolor specification into a CSS colour, or None if unknown.

    Supports named colours, ``[HTML]{1A2B3C}``, ``[rgb]{1,0.5,0}``,
    ``[RGB]{255,128,0}``, ``[gray]{0.5}`` and mixes such as ``red!40`` or
    ``red!40!blue``.
    """
    spec = spec.strip()
    if not spec:
        return None
    if model:
        model = model.strip()
        try:
            if model == "HTML":
                match = _HEX_RE.match(spec)
                return "#" + match.group(1).lower() if match else None
            parts = [float(p) for p in spec.split(",")]
            if model == "rgb" and len(parts) == 3:
                return _rgb_to_hex(tuple(p * 255 for p in parts))
            if model == "RGB" and len(parts) == 3:
                return _rgb_to_hex(tuple(parts))
            if model == "gray" and len(parts) == 1:
                return _rgb_to_hex((parts[0] * 255,) * 3)
        except (ValueError, OverflowError):  # not numbers, nan or inf
            return None
        return None
    if "!" in spec:
        pieces = spec.split("!")
        first = _named(pieces[0])
        if first is None:
            return None
        rgb = tuple(float(c) for c in _hex_to_rgb(first))
        index = 1
        while index < len(pieces):
            try:
                percent = max(0.0, min(100.0, float(pieces[index]))) / 100.0
            except ValueError:
                return None
            other = _named(pieces[index + 1]) if index + 1 < len(pieces) else "#ffffff"
            if other is None:
                return None
            other_rgb = _hex_to_rgb(other)
            rgb = tuple(a * percent + b * (1 - percent) for a, b in zip(rgb, other_rgb))
            index += 2
        return _rgb_to_hex(rgb)
    if spec in BASE_COLORS:
        return f"var(--tex-{spec},{BASE_COLORS[spec]})"
    if spec in NAMED_COLORS:
        return NAMED_COLORS[spec]
    match = _HEX_RE.match(spec)
    if match and spec.startswith("#"):
        return "#" + match.group(1).lower()
    return None


# ── lengths ────────────────────────────────────────────────────────────────

_LENGTH_RE = re.compile(r"^\s*(-?\d*\.?\d+)?\s*(\\?[a-zA-Z]+)\s*$")
_UNIT_TO_CSS = {
    "pt": ("pt", 1.0), "bp": ("pt", 1.0), "pc": ("pc", 1.0), "in": ("in", 1.0),
    "cm": ("cm", 1.0), "mm": ("mm", 1.0), "em": ("em", 1.0), "ex": ("ex", 1.0),
    "px": ("px", 1.0), "sp": ("pt", 1 / 65536), "dd": ("pt", 1.07), "cc": ("pt", 12.84),
    "mu": ("em", 1 / 18),
    "\\textwidth": ("%", 100.0), "\\linewidth": ("%", 100.0), "\\columnwidth": ("%", 100.0),
    "\\hsize": ("%", 100.0), "\\paperwidth": ("%", 100.0),
    "\\baselineskip": ("em", 1.2), "\\parskip": ("em", 0.5), "\\parindent": ("em", 1.5),
    "\\textheight": ("vh", 100.0), "\\fill": ("%", 100.0),
}


def css_length(spec: str) -> str | None:
    """``"0.5\\textwidth"`` -> ``"50%"``; ``"2cm"`` -> ``"2cm"``; unknown -> None."""
    match = _LENGTH_RE.match(spec or "")
    if not match:
        return None
    number, unit = match.group(1), match.group(2)
    if unit not in _UNIT_TO_CSS:
        return None
    css_unit, factor = _UNIT_TO_CSS[unit]
    value = float(number) if number is not None else 1.0
    if not -1e6 < value < 1e6:
        return None
    text = f"{value * factor:.4f}".rstrip("0").rstrip(".")
    return f"{text or '0'}{css_unit}"


def _has_control(text: str) -> bool:
    return any(ch < " " or ch == "\x7f" for ch in text)


def safe_url(url: str) -> str | None:
    """Return the URL if its scheme is harmless, else None."""
    url = url.strip()
    if _has_control(url):
        return None  # browsers drop tabs and newlines: "java\tscript:" is a script URL
    lowered = url.lower()
    if lowered.startswith(("http://", "https://", "mailto:", "#")):
        return url
    if re.match(r"^[a-z][a-z0-9+.-]*:", lowered):
        return None  # javascript:, data:, file: ...
    return url  # relative link


def safe_image_src(src: str) -> str | None:
    """Only remote http(s) images and inline raster/SVG data URLs can be shown."""
    src = src.strip()
    if _has_control(src):
        return None
    lowered = src.lower()
    if lowered.startswith(("http://", "https://")):
        return src
    if re.match(r"^data:image/(png|jpeg|jpg|gif|webp|svg\+xml);", lowered):
        return src
    return None
