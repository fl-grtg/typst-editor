"""File import in the compiler worker: a Word or Markdown file in, plain Typst and its images out.

Everything here handles hostile input next to the Typst compiles, not in the app. Pandoc parses the file
(backend/pandoc.py limits it), our filter in pandoc_filter/ writes the Typst.
"""
from __future__ import annotations

import io
import json
import posixpath
import re
import tempfile
import zipfile
from collections import Counter
from pathlib import Path, PurePosixPath
from typing import Any

from backend import config, pandoc, render
from backend.constants import EXPORT_MAX, MAX_TXT, UPLOAD_MAX
from backend.pandoc import problem

FILTER = Path(__file__).with_name("pandoc_filter") / "main.lua"
# A new format needs its reader here, a branch in convert() if the file must be checked first, and a file name
# ending in services/doc_import.py.
READERS = {
    "docx": "docx+citations+styles",
    # Pandoc's Markdown, relaxed to what people write for GitHub and editors: no blank line needed before a list.
    "markdown": "markdown+lists_without_preceding_blankline-blank_before_header-blank_before_blockquote+autolink_bare_uris"
                "+emoji+alerts+mark+tex_math_single_backslash",
}
SKIPPED_PARTS = ("word/embeddings/", "word/fonts/")  # never read, may be large
LANG_RE = re.compile(r'<w:lang\b[^<>]{0,200}?\bw:val="([A-Za-z]{2,3}(?:-[A-Za-z]{2,8})?)"')


def convert(kind: str, data: bytes, info: dict[str, Any]) -> dict[str, Any]:
    """`info` goes to the filter: `folder` and `files` (path -> usable as image) of an uploaded ZIP, known
    citation `keys`, the `bibliography` argument and `bib_name`, the file name for a bibliography we write."""
    issues: Counter[str] = Counter()
    info = {**info, "kind": kind, "image_max": UPLOAD_MAX, "images_max": config.load().MAX_FILES_PER_DOC - 1}
    pandoc.command()  # a clear error before any work
    with render._compile_slot(), tempfile.TemporaryDirectory(prefix="import-") as tmp:
        root = Path(tmp)
        if kind == "docx":
            lang = _check_docx(data, root / "input", issues)
            if lang:
                info["lang"] = lang
        else:
            (root / "input").write_bytes(data)
        (root / "images").mkdir()
        (root / "input.json").write_text(json.dumps(info), encoding="utf-8")
        pandoc.run(["-f", READERS[kind], "-t", "typst+smart", "--wrap=none", "--quiet", "--lua-filter", str(FILTER),
                    "-o", "main.typ", "input"], root)
        result = root / "main.typ"
        if result.stat().st_size > MAX_TXT:
            raise problem(413, "document_too_long", "The converted document is longer than a document can be")
        out = json.loads((root / "output.json").read_text(encoding="utf-8"))
        issues.update(out["issues"] or {})
        images = [(name, (root / name).read_bytes()) for name in out["images"]]
        return {"text": result.read_text(encoding="utf-8"), "images": images, "bibliography": out["bibliography"], "issues": dict(issues)}


def _check_docx(data: bytes, target: Path, issues: Counter[str]) -> str:
    """Copy the parts of a Word file into a new, uncompressed archive, so that Pandoc sees exactly the bytes that
    were counted here. Counts what Pandoc leaves out without a word; returns the document's language."""
    lang, total, seen = "", 0, set()
    pictures: list[str] = []
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as source, zipfile.ZipFile(target, "w", zipfile.ZIP_STORED) as out:
            entries = [e for e in source.infolist() if not e.is_dir() and not e.filename.startswith(SKIPPED_PARTS)]
            if len(entries) > config.load().MAX_FILES_PER_DOC + 1:
                raise problem(413, "too_large", "The Word file has too many parts")
            for e in entries:
                name = e.filename
                if name.startswith("/") or "\\" in name or ".." in PurePosixPath(name).parts or name.casefold() in seen:
                    raise problem(400, "invalid_file", "The Word file is damaged")
                seen.add(name.casefold())
                with source.open(e) as stream:
                    part = stream.read(EXPORT_MAX - total + 1)
                total += len(part)
                if total > EXPORT_MAX:
                    raise problem(413, "too_large", "The Word file is too large when unpacked (max 100 MB)")
                out.writestr(name, part)
                if name.startswith("word/") and name.endswith((".xml", ".rels")):
                    if name == "word/styles.xml":
                        found = LANG_RE.search(part.decode("utf-8", "replace"))
                        lang = found[1] if found else ""
                    issues.update(_left_out(name, part))
                    if name == "word/_rels/document.xml.rels":
                        pictures = [m[1].decode("utf-8", "replace") for r in _pictures(part)
                                    if b'TargetMode="External"' not in r and (m := re.search(rb'\sTarget="([^"]*)"', r))]
    except (zipfile.BadZipFile, RuntimeError, NotImplementedError, OSError, EOFError) as e:
        raise problem(400, "invalid_file", "Not a Word file (.docx), or it is damaged or has a password") from e
    if "word/document.xml" not in seen:
        raise problem(400, "invalid_file", "Not a Word file (.docx)")
    if missing := sum(posixpath.normpath(posixpath.join("/word", path)).lstrip("/").casefold() not in seen for path in pictures):
        issues["image_missing"] += missing
    return lang


def _pictures(rels: bytes) -> list[bytes]:
    return [r for r in re.findall(rb"<Relationship\s[^<>]*", rels) if b'/image"' in r]


def _left_out(name: str, xml: bytes) -> Counter[str]:
    """What Pandoc drops silently, by counting tags. Good enough for a hint, so no XML parser for hostile input."""
    found: Counter[str] = Counter()
    if name == "word/comments.xml":
        found["comment"] = xml.count(b"<w:comment ")
    elif name == "word/_rels/document.xml.rels":  # pictures that Word only links to
        found["image_remote"] = sum(b'TargetMode="External"' in r for r in _pictures(xml))
    elif re.fullmatch(r"word/(header|footer)\d*\.xml", name):
        found["header_footer"] = int(b"<w:t>" in xml or b"<w:t " in xml)
    elif name == "word/document.xml":
        # Word writes modern shapes twice, the second time for old programs.
        parts = xml.split(b"<mc:Fallback")
        body = parts[0] + b"".join(p.partition(b"</mc:Fallback>")[2] for p in parts[1:])
        found["tracked_change"] = body.count(b"<w:ins ") + body.count(b"<w:del ")
        found["drawing"] = body.count(b"<c:chart ") + body.count(b"<dgm:relIds ")
        for tag, content in ((b"<wps:wsp>", b"<w:txbxContent>"), (b"<w:object", b"<v:imagedata")):
            found["drawing"] += sum(content not in p for p in body.split(tag)[1:])
    return +found
