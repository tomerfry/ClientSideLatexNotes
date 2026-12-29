"""A library of notes as one zip archive, and back.

``pack(notes)`` writes every note as a ``.tex`` file that any LaTeX tool
opens, and ``lemma.json`` beside them with what a file cannot hold: the
note's id, its dates, whether it is pinned or in the trash. ``unpack(data)``
reads such an archive and gives the library back as it was. It also reads
any other zip, and takes the LaTeX files it finds there.

An archive comes from outside, so ``unpack`` believes nothing it says about
itself: it reads no more than its limits allow, and it reports what it left
out, and why, instead of failing.
"""

from __future__ import annotations

import io
import json
import re
import struct
import time
import zipfile

FORMAT = "lemma-library"
VERSION = 1
MANIFEST = "lemma.json"

#: Files that are taken for notes.
NOTE_SUFFIXES = (".tex", ".ltx", ".latex")

#: What unpack() is willing to read.
MAX_ARCHIVE_BYTES = 96_000_000
MAX_DIRECTORY_BYTES = 4_000_000      # the archive's list of contents: bounds how many entries it can name
MAX_NOTES = 5_000
MAX_NOTE_BYTES = 4_000_000
MAX_TOTAL_BYTES = 64_000_000
MAX_REPORTED = 200                   # entries named in "skipped"; the rest are only counted

MAX_STEM = 80
_UNSAFE = re.compile(r'[<>:"/\\|?*\x00-\x1f\x7f]+')
# Spelled out, because Python and JavaScript do not agree on what \s is.
_SPACES = re.compile("[\t\n\x0b\x0c\r \x85\xa0\u1680\u2000-\u200b\u2028\u2029\u202f\u205f\u3000\ufeff]+")
# Marks that turn the direction of what follows: in a file's name they can make it read as another name.
_TURNS = re.compile("[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]+")
_DEVICES = frozenset(
    ["con", "prn", "aux", "nul"] + [f"com{digit}" for digit in "123456789"] + [f"lpt{digit}" for digit in "123456789"]
)
_ID = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
_END_OF_DIRECTORY = struct.Struct("<4s4H2LH")
_ZIP64_LOCATOR = struct.Struct("<4sLQL")       # where a ZIP64 archive says its second end record is
_ZIP64_END = struct.Struct("<4sQ2H2L4Q")       # that record: it gives the size of the list of contents again
_ENTRY = b"PK\x01\x02"                         # what every entry of the list of contents begins with...
_ENTRY_BYTES = 46                              # ...and the least that an entry takes
_EARLIEST = (1980, 1, 1, 0, 0, 0)    # a zip cannot say anything older
_LATEST_MS = 4_102_444_800_000       # 2100-01-01: a date after it is not a date of a note


def file_stem(title: str) -> str:
    """A file name (without its suffix) for a note called ``title``, valid on every system."""
    stem = _SPACES.sub(" ", _UNSAFE.sub(" ", _TURNS.sub("", str(title)))).strip(" .")
    stem = stem[:MAX_STEM].rstrip(" .")
    if not stem:
        return "Untitled note"
    if stem.lower() in _DEVICES:       # Windows keeps these names for itself
        return stem + " (note)"
    return stem


def _unique(path: str, taken: set) -> str:
    """``path``, or ``path (2)``, ...: file systems that ignore case must not see two of the same."""
    candidate, count = path, 1
    while candidate.lower() in taken:
        count += 1
        candidate = f"{path} ({count})"
    taken.add(candidate.lower())
    return candidate


def _moment(value) -> int | None:
    """A time in milliseconds since 1970, if ``value`` is one."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    if value != value or not 0 <= value <= _LATEST_MS:      # NaN compares unequal to itself
        return None
    return int(value)


def _date_time(moment) -> tuple:
    stamp = _moment(moment)
    if stamp is None:
        return _EARLIEST
    return max(_EARLIEST, time.gmtime(stamp / 1000)[:6])


def pack(notes: list, exported=None) -> bytes:
    """The notes as a zip archive.

    Each note is ``{id, title, text, created, updated, pinned, trashed}``:
    times in milliseconds, ``trashed`` the time it was put in the trash or
    ``None``. ``exported`` is the time of the export, for the manifest.
    """
    buffer = io.BytesIO()
    taken: set = set()
    listed = []
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
        for note in notes:
            title = str(note.get("title") or "")
            folder = "trash" if note.get("trashed") else "notes"
            path = _unique(f"{folder}/{file_stem(title)}", taken) + ".tex"
            entry = zipfile.ZipInfo(path, date_time=_date_time(note.get("updated")))
            entry.compress_type = zipfile.ZIP_DEFLATED
            entry.external_attr = 0o644 << 16
            archive.writestr(entry, str(note.get("text") or "").encode("utf-8"))
            listed.append({
                "file": path,
                "id": str(note.get("id") or ""),
                "title": title,
                "created": _moment(note.get("created")),
                "updated": _moment(note.get("updated")),
                "pinned": bool(note.get("pinned")),
                "trashed": _moment(note.get("trashed")),
            })
        manifest = {"format": FORMAT, "version": VERSION, "exported": _moment(exported), "notes": listed}
        archive.writestr(MANIFEST, json.dumps(manifest, ensure_ascii=False, indent=2))
    return buffer.getvalue()


def _directory_size(data: bytes) -> int | None:
    """How long the archive says its list of contents is; None if this is no zip.

    A ZIP64 archive says it twice, and ``zipfile`` believes the second record
    wherever it finds one, whatever the first says. The larger of them counts.
    """
    start = data.rfind(b"PK\x05\x06", max(0, len(data) - 65_557))
    if start < 0 or start + _END_OF_DIRECTORY.size > len(data):
        return None
    size = _END_OF_DIRECTORY.unpack_from(data, start)[5]
    locator = start - _ZIP64_LOCATOR.size
    if locator >= 0 and data[locator:locator + 4] == b"PK\x06\x07":
        # The second record is where the locator points, or right before the locator:
        # which of the two is read depends on the version of zipfile.
        pointed = _ZIP64_LOCATOR.unpack_from(data, locator)[2]
        for record in {pointed, locator - _ZIP64_END.size}:
            if 0 <= record <= len(data) - _ZIP64_END.size and data[record:record + 4] == b"PK\x06\x06":
                size = max(size, _ZIP64_END.unpack_from(data, record)[8])
    return size


def decode(raw: bytes) -> str | None:
    """The text of a file, or None if it does not hold text."""
    if raw[:2] in (b"\xff\xfe", b"\xfe\xff"):
        try:
            text = raw.decode("utf-16")
        except UnicodeDecodeError:
            return None
    else:
        if raw[:3] == b"\xef\xbb\xbf":
            raw = raw[3:]
        try:
            text = raw.decode("utf-8")
        except UnicodeDecodeError:
            text = raw.decode("cp1252", errors="replace") if b"\x00" not in raw else ""
    if "\x00" in text or (raw and not text):
        return None
    return text.replace("\r\n", "\n").replace("\r", "\n")


def _problem(code: str, message: str) -> dict:
    return {"error": code, "message": message, "notes": [], "skipped": [], "left": 0}


def _read_manifest(archive, by_name: dict) -> dict:
    """``file -> what the manifest says about it``; empty when there is no manifest we understand."""
    info = by_name.get(MANIFEST)
    if info is None:
        return {}
    try:
        with archive.open(info) as member:
            raw = member.read(MAX_NOTE_BYTES + 1)
        manifest = json.loads(raw.decode("utf-8")) if len(raw) <= MAX_NOTE_BYTES else None
    except Exception:  # noqa: BLE001 - a manifest that cannot be read is no manifest
        return {}
    if not isinstance(manifest, dict) or manifest.get("format") != FORMAT or not isinstance(manifest.get("notes"), list):
        return {}
    known = {}
    for entry in manifest["notes"]:
        if not isinstance(entry, dict) or not isinstance(entry.get("file"), str):
            continue
        facts = {}
        if isinstance(entry.get("id"), str) and _ID.match(entry["id"]):
            facts["id"] = entry["id"]
        for key in ("created", "updated", "trashed"):
            moment = _moment(entry.get(key))
            if moment is not None:
                facts[key] = moment
        if entry.get("pinned") is True:
            facts["pinned"] = True
        known.setdefault(entry["file"], facts)
    return known


def unpack(data: bytes) -> dict:
    """The notes of a zip archive.

    Returns ``{notes, skipped, left, manifest}``: ``notes`` are ``{file, text}``
    with ``id``, ``created``, ``updated``, ``pinned`` and ``trashed`` where the
    archive's manifest gives them; ``skipped`` names what was not taken as
    ``{file, reason}`` (the first ``MAX_REPORTED``), ``left`` counts all of
    it. An archive that cannot be read at all gives ``{error, message}``.
    """
    if len(data) > MAX_ARCHIVE_BYTES:
        return _problem("too-large", f"The archive is larger than {MAX_ARCHIVE_BYTES // 1_000_000} MB.")
    size = _directory_size(data)
    if size is None:
        return _problem("not-zip", "This file is not a zip archive.")
    # What the archive says of its list, and what holds whatever it says: every entry of
    # the list begins with the same four bytes, so it has no more entries than there are of those.
    if size > MAX_DIRECTORY_BYTES or data.count(_ENTRY) > MAX_DIRECTORY_BYTES // _ENTRY_BYTES:
        return _problem("too-many", "The archive lists more files than a library of notes could hold.")
    try:
        archive = zipfile.ZipFile(io.BytesIO(data))
    except Exception:  # noqa: BLE001 - whatever is wrong with it, it cannot be opened
        return _problem("not-zip", "This zip archive is damaged and cannot be opened.")

    notes, skipped, left, spent = [], [], 0, 0

    def skip(name: str, reason: str) -> None:
        nonlocal left
        left += 1
        if len(skipped) < MAX_REPORTED:
            skipped.append({"file": name[:200], "reason": reason})

    with archive:
        by_name = {}
        for info in archive.infolist():
            by_name.setdefault(info.filename, info)
        known = _read_manifest(archive, by_name)
        order = [name for name in known if name in by_name] + [name for name in by_name if name not in known]
        for name in order:
            info = by_name[name]
            if info.is_dir() or name == MANIFEST:
                continue
            if not name.lower().endswith(NOTE_SUFFIXES):       # (whatever the manifest calls it)
                skip(name, "not a LaTeX file")
                continue
            if len(notes) >= MAX_NOTES:
                skip(name, "too many notes")
                continue
            if info.flag_bits & 0x1:
                skip(name, "encrypted")
                continue
            # Everything unpacked counts, kept or not: an archive made to unpack
            # into far more than it weighs is stopped by this, not by the clock.
            if spent >= MAX_TOTAL_BYTES:
                skip(name, "the archive is too large")
                continue
            try:
                with archive.open(info) as member:
                    raw = member.read(MAX_NOTE_BYTES + 1)
            except Exception:  # noqa: BLE001 - damaged, or packed in a way this Python cannot unpack
                # It may have been unpacked to its end before it turned out to be damaged: that was work too.
                spent += min(max(info.file_size, 0), MAX_NOTE_BYTES + 1)
                skip(name, "cannot be read")
                continue
            spent += len(raw)
            if len(raw) > MAX_NOTE_BYTES:
                skip(name, "too large")
                continue
            text = decode(raw)
            if text is None:
                skip(name, "not text")
                continue
            notes.append({"file": name, "text": text, **known.get(name, {})})
    return {"notes": notes, "skipped": skipped, "left": left, "manifest": bool(known)}
