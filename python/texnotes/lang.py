"""Languages, and the direction text is written in.

A note is in one language at a time: the one it declares (babel, polyglossia,
``\\selectlanguage``), else the one most of its words are in. The language
gives things their names ("Theorem" or "משפט"), writes the date and counts
with letters (a, b or א, ב).

Direction is another matter, and a finer one: every block has its own, read
from its own letters, so that an English paragraph in a Hebrew note starts at
the left and a Hebrew one in an English note at the right.
"""

from __future__ import annotations

import datetime
import re

DEFAULT_LANGUAGE = "en"
LANGUAGES = ("en", "he")
DIRECTIONS = ("ltr", "rtl")

#: The direction each language is written in.
DIRECTION_OF = {"en": "ltr", "he": "rtl"}

# What babel and polyglossia call a language -> what a browser calls it (BCP 47).
_ENGLISH = {
    "english": "en", "american": "en-US", "usenglish": "en-US", "british": "en-GB", "ukenglish": "en-GB",
    "canadian": "en-CA", "australian": "en-AU", "newzealand": "en-NZ",
}
#: Languages the engine has no words for. They keep the English names, and
#: their own direction: an Arabic note still starts at the right.
_RIGHT_TO_LEFT = {
    "arabic": "ar", "farsi": "fa", "persian": "fa", "urdu": "ur", "syriac": "syr", "kurdish": "ku",
    "sorani": "ckb", "pashto": "ps", "uyghur": "ug", "sindhi": "sd", "yiddish": "yi", "divehi": "dv",
    "nko": "nqo",
}
_LEFT_TO_RIGHT = {
    "afrikaans": "af", "albanian": "sq", "armenian": "hy", "austrian": "de-AT", "naustrian": "de-AT",
    "basque": "eu", "belarusian": "be", "bosnian": "bs", "brazil": "pt-BR", "brazilian": "pt-BR",
    "breton": "br", "bulgarian": "bg", "catalan": "ca", "chinese": "zh", "croatian": "hr", "czech": "cs",
    "danish": "da", "dutch": "nl", "esperanto": "eo", "estonian": "et", "finnish": "fi", "francais": "fr",
    "french": "fr", "frenchb": "fr", "acadian": "fr-CA", "canadien": "fr-CA", "galician": "gl",
    "georgian": "ka", "german": "de", "ngerman": "de", "germanb": "de", "greek": "el",
    "polutonikogreek": "el", "hindi": "hi", "hungarian": "hu", "magyar": "hu", "icelandic": "is",
    "indonesian": "id", "interlingua": "ia", "irish": "ga", "italian": "it", "japanese": "ja",
    "korean": "ko", "latin": "la", "latvian": "lv", "lithuanian": "lt", "macedonian": "mk", "malay": "ms",
    "mongolian": "mn", "norsk": "nb", "nynorsk": "nn", "norwegian": "nb", "occitan": "oc", "polish": "pl",
    "portuges": "pt", "portuguese": "pt", "romanian": "ro", "russian": "ru", "sanskrit": "sa",
    "scottish": "gd", "serbian": "sr", "serbianc": "sr-Cyrl", "slovak": "sk", "slovene": "sl",
    "slovenian": "sl", "spanish": "es", "swedish": "sv", "swissgerman": "de-CH", "nswissgerman": "de-CH",
    "thai": "th", "turkish": "tr", "ukrainian": "uk", "vietnamese": "vi", "welsh": "cy",
}

#: What babel and polyglossia call a language -> (language, direction).
LANGUAGE_NAMES: dict[str, tuple[str, str]] = {"hebrew": ("he", "rtl")}
LANGUAGE_NAMES.update({name: ("en", "ltr") for name in (*_ENGLISH, *_LEFT_TO_RIGHT)})
LANGUAGE_NAMES.update({name: ("en", "rtl") for name in _RIGHT_TO_LEFT})
#: The same names -> the ``lang`` of words in that language. The engine has the
#: names of things in two languages only, but it can say which language words are in.
LANGUAGE_TAGS: dict[str, str] = {"hebrew": "he", **_ENGLISH, **_LEFT_TO_RIGHT, **_RIGHT_TO_LEFT}

#: The names a note can use without loading anything, in the completion list.
OFFERED_LANGUAGES = ("hebrew", "english", "arabic", "french", "german", "spanish", "russian")


_FROM_THE_RIGHT = "|".join(sorted(name for name, (_, way) in LANGUAGE_NAMES.items() if way == "rtl"))
# A command that sets a direction, or that writes words in a language written from the right...
_DIRECTION_COMMAND = re.compile(
    r"\\(?:setRTL|setLTR|setRL|setLR|sethebrew|unsethebrew|text(?:" + _FROM_THE_RIGHT + r"))(?![A-Za-z@])")
# ... and the commands that name a package, a language or an environment, with what they name.
_NAMING = re.compile(
    r"\\(?:usepackage|RequirePackage|documentclass|PassOptionsToPackage|babelprovide|babeltags|setotherlanguages?"
    r"|setmainlanguage|setdefaultlanguage|selectlanguage|foreignlanguage|begin|end)\*?\s*"
    r"(\[[^\]]*\])?\s*(\{[^{}]*\})(\s*\{[^{}]*\})?")
_NAMED = re.compile(r"(?<![A-Za-z])(?:" + _FROM_THE_RIGHT + r"|bidi|RTL|LTR)(?![A-Za-z])")


def mentions_direction(text: str) -> bool:
    """True if ``text`` names a language written from the right, or anything of the package bidi.

    It is the text that is asked, not what was read of it so far: the name
    may stand in a line further down (``\\begin{RTL}``), or be that of a
    language the note is not written in (``\\usepackage[hebrew,english]{babel}``).
    Only a command that names such things is heard: ``\\textbf{RTL}`` says nothing.
    """
    if _DIRECTION_COMMAND.search(text) is not None:
        return True
    return any(_NAMED.search("".join(part for part in found.groups() if part)) for found in _NAMING.finditer(text))


def language_named(name: str) -> tuple[str, str] | None:
    """``"Hebrew"`` -> ``("he", "rtl")``; None for a word that names no language."""
    return LANGUAGE_NAMES.get(name.strip().lower())


def tag_named(name: str) -> str | None:
    """``"French"`` -> ``"fr"``: what a page calls the language; None for a word that names none."""
    return LANGUAGE_TAGS.get(name.strip().lower())


def main_language_of(options: str) -> tuple[str, str] | None:
    """The main language in the options of babel: ``main=`` says it, else the last one named."""
    found = None
    for option in options.split(","):
        key, equals, value = option.partition("=")
        if equals:
            if key.strip() == "main":
                named = language_named(value)
                if named is not None:
                    return named
            continue
        named = language_named(key)
        if named is not None:
            found = named
    return found


# ── names ──────────────────────────────────────────────────────────────────

NAMES: dict[str, dict[str, str]] = {
    "en": {
        "theorem": "Theorem", "lemma": "Lemma", "proposition": "Proposition", "corollary": "Corollary",
        "conjecture": "Conjecture", "claim": "Claim", "fact": "Fact", "axiom": "Axiom",
        "definition": "Definition", "example": "Example", "exercise": "Exercise", "problem": "Problem",
        "question": "Question", "notation": "Notation", "assumption": "Assumption",
        "observation": "Observation", "property": "Property", "remark": "Remark", "note": "Note",
        "proof": "Proof", "solution": "Solution", "answer": "Answer", "sketch": "Proof sketch",
        "figure": "Figure", "table": "Table", "contents": "Contents", "references": "References",
        "abstract": "Abstract", "appendix": "Appendix", "chapter": "Chapter", "part": "Part",
        "index": "Index",
    },
    "he": {
        "theorem": "משפט", "lemma": "למה", "proposition": "טענה", "corollary": "מסקנה",
        "conjecture": "השערה", "claim": "טענה", "fact": "עובדה", "axiom": "אקסיומה",
        "definition": "הגדרה", "example": "דוגמה", "exercise": "תרגיל", "problem": "בעיה",
        "question": "שאלה", "notation": "סימון", "assumption": "הנחה",
        "observation": "אבחנה", "property": "תכונה", "remark": "הערה", "note": "הערה",
        "proof": "הוכחה", "solution": "פתרון", "answer": "תשובה", "sketch": "סקיצת הוכחה",
        "figure": "איור", "table": "טבלה", "contents": "תוכן העניינים", "references": "מקורות",
        "abstract": "תקציר", "appendix": "נספח", "chapter": "פרק", "part": "חלק",
        "index": "מפתח",
    },
}

#: The command that holds each name in LaTeX: redefining it renames the thing.
NAME_COMMANDS = {
    "proofname": "proof", "figurename": "figure", "tablename": "table", "contentsname": "contents",
    "refname": "references", "bibname": "references", "abstractname": "abstract",
    "appendixname": "appendix", "chaptername": "chapter", "partname": "part", "indexname": "index",
}
_COMMAND_OF_NAME = {
    "proof": ("proofname",), "figure": ("figurename",), "table": ("tablename",),
    "contents": ("contentsname",), "references": ("refname", "bibname"), "abstract": ("abstractname",),
}

#: Reference kind -> (name inside a sentence, name at the start of one), for \cref, \Cref and \autoref.
REF_NAMES: dict[str, dict[str, tuple[str, str]]] = {
    "en": {
        "equation": ("eq.", "Equation"), "section": ("section", "Section"), "figure": ("fig.", "Figure"),
        "table": ("table", "Table"), "item": ("item", "Item"),
    },
    "he": {
        "equation": ("משוואה", "משוואה"), "section": ("סעיף", "סעיף"), "figure": ("איור", "איור"),
        "table": ("טבלה", "טבלה"), "item": ("פריט", "פריט"),
    },
}

_PLAIN_NAME = re.compile(r"[^\\{}$%#&~^_]*\Z")


def name_of(key: str, language: str, macros: dict | None = None) -> str:
    """What ``key`` ("proof", "figure", ...) is called in ``language``.

    A note that redefines the command LaTeX keeps the name in
    (``\\renewcommand{\\proofname}{Demonstration}``) is believed, as long as
    the new name is plain text.
    """
    if macros:
        for command in _COMMAND_OF_NAME.get(key, ()):
            macro = macros.get(command)
            if macro is not None and macro.nargs == 0:
                text = macro.body.strip()
                if text and _PLAIN_NAME.match(text):
                    return text
    names = NAMES.get(language) or NAMES[DEFAULT_LANGUAGE]
    return names.get(key) or NAMES[DEFAULT_LANGUAGE].get(key, key)


# ── counting with letters, and the date ────────────────────────────────────

_HEBREW_UNITS = "אבגדהוזחט"
_HEBREW_TENS = "יכלמנסעפצ"
_HEBREW_HUNDREDS = "קרשת"
GERESH = "\u05f3"
GERSHAYIM = "\u05f4"


def to_hebrew(n: int, marks: bool = False) -> str:
    """A number in Hebrew letters: 1 -> א, 11 -> יא, 15 -> טו, 16 -> טז, 100 -> ק, 500 -> תק.

    With ``marks`` it is told apart from a word the way print does it: א׳, י״א.
    """
    if n <= 0 or n > 9999:
        return str(n)
    thousands, n = divmod(n, 1000)
    head = _HEBREW_UNITS[thousands - 1] + GERESH if thousands else ""
    hundreds, n = divmod(n, 100)
    out = "ת" * (hundreds // 4)
    if hundreds % 4:
        out += _HEBREW_HUNDREDS[hundreds % 4 - 1]
    if n == 15:
        out += "טו"  # not יה and not יו: those spell the Name
    elif n == 16:
        out += "טז"
    else:
        tens, units = divmod(n, 10)
        if tens:
            out += _HEBREW_TENS[tens - 1]
        if units:
            out += _HEBREW_UNITS[units - 1]
    if marks and out:
        out = out + GERESH if len(out) == 1 else out[:-1] + GERSHAYIM + out[-1]
    return head + out


_MONTHS = {
    "en": ("January", "February", "March", "April", "May", "June", "July", "August", "September",
           "October", "November", "December"),
    "he": ("ינואר", "פברואר", "מרץ", "אפריל", "מאי", "יוני", "יולי", "אוגוסט", "ספטמבר", "אוקטובר",
           "נובמבר", "דצמבר"),
}


def parse_date(text) -> datetime.date | None:
    """``"2030-04-01"`` as a date; None for anything else."""
    try:
        return datetime.date.fromisoformat(str(text).strip()[:10])
    except ValueError:
        return None


def format_date(date: datetime.date, language: str) -> str:
    """The date as ``\\today`` writes it: "April 1, 2030", "1 באפריל 2030"."""
    if language == "he":
        return f"{date.day} ב{_MONTHS['he'][date.month - 1]} {date.year}"
    return f"{_MONTHS['en'][date.month - 1]} {date.day}, {date.year}"


# ── direction ──────────────────────────────────────────────────────────────

_HEBREW_LETTERS = "\u05d0-\u05ea\u05ef-\u05f2\ufb1d\ufb1f-\ufb28\ufb2a-\ufb4f"
#: Letters written from right to left: Hebrew, Arabic, Syriac, Thaana, N'Ko, Samaritan, Mandaic.
_RTL_LETTERS = (
    _HEBREW_LETTERS
    + "\u0620-\u064a\u066e-\u06d3\u06d5\u06ee\u06ef\u06fa-\u06fc\u06ff"
    + "\u0710\u0712-\u072f\u074d-\u07a5\u07b1\u07ca-\u07ea\u0800-\u0815\u0840-\u0858\u0860-\u086a"
    + "\u08a0-\u08c9\ufb50-\ufbb1\ufbd3-\ufd3d\ufd50-\ufdfb\ufe70-\ufefc"
)
_HEBREW_RUN = re.compile(f"[{_HEBREW_LETTERS}]+")
_RTL_RUN = re.compile(f"[{_RTL_LETTERS}]+")
_RTL_LETTER = re.compile(f"[{_RTL_LETTERS}]")
_LETTER_RUN = re.compile(r"[^\W\d_]+")
_LETTER = re.compile(r"[^\W\d_]")
_ASCII_RUN = re.compile("[A-Za-z]+")

NO_LETTERS = (0, 0, None)


def has_rtl(text: str) -> bool:
    """True if a letter of ``text`` is written from right to left."""
    return not text.isascii() and _RTL_LETTER.search(text) is not None


def letters(text: str) -> tuple[int, int, str | None]:
    """(letters written right to left, letters written left to right, the direction of the first).

    Digits, signs and spaces have no direction of their own and are not counted.
    """
    if text.isascii():
        runs = _ASCII_RUN.findall(text)
        return (0, len("".join(runs)), "ltr") if runs else NO_LETTERS
    every = len("".join(_LETTER_RUN.findall(text)))
    if not every:
        return NO_LETTERS
    rtl = len("".join(_RTL_RUN.findall(text)))
    first = _LETTER.search(text).group()
    return rtl, every - rtl, "rtl" if _RTL_LETTER.match(first) else "ltr"


def hebrew_letters(text: str) -> int:
    return 0 if text.isascii() else len("".join(_HEBREW_RUN.findall(text)))


def direction_of(text: str) -> str | None:
    """The direction most letters of ``text`` are written in; None if it has none, or as many of each."""
    rtl, ltr, _first = letters(text)
    if rtl == ltr:
        return None
    return "rtl" if rtl > ltr else "ltr"


def facing(context: str, rtl: int, ltr: int, first: str | None) -> str:
    """The direction of a block that stands in text of direction ``context``.

    It is written the other way only if it begins the other way and most of
    its letters agree: a Hebrew sentence that opens with an English name, or
    quotes a few English words, is still a Hebrew sentence.
    """
    if context == "rtl":
        return "ltr" if first == "ltr" and ltr > rtl else "rtl"
    return "rtl" if first == "rtl" and rtl > ltr else "ltr"
