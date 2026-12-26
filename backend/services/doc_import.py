"""Import of a Word, Markdown or LaTeX file as a new project: one Typst document and its images.

The conversion runs in the compiler worker (backend/convert.py, backend/convert_tex.py). The result becomes a ZIP that goes through the
project ZIP import, so paths, sizes, counts and quota are checked in one place and a failure leaves nothing behind.
"""
from __future__ import annotations

import logging
import posixpath
import re
import tempfile
import threading
import zipfile
from collections import deque
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import PurePosixPath
from typing import Any, BinaryIO, cast

from fastapi import HTTPException

from backend import convert, convert_tex, render
from backend.constants import ENTRY, MAX_REQUEST_BYTES, TITLE_MAX
from backend.pandoc import problem
from backend.services import projectzip, tex_import

log = logging.getLogger("typst.import")

KINDS = {".docx": "docx", ".md": "markdown", ".markdown": "markdown", ".tex": "latex"}
QUEUE_MAX = 3
QUEUE_TIMEOUT_S = 60.0  # a LaTeX project can take 50 s


class _Line:
    """A lock that goes to whoever waits longest. With a plain one a user could take it again before the others wake up."""

    def __init__(self) -> None:
        self.lock, self.taken = threading.Lock(), False
        self.waiting: deque[threading.Event] = deque()

    def acquire(self, timeout: float) -> bool:
        turn = threading.Event()
        with self.lock:
            if not self.taken:
                self.taken = True
                return True
            self.waiting.append(turn)
        turn.wait(timeout)
        with self.lock:
            if not turn.is_set():
                self.waiting.remove(turn)
            return turn.is_set()

    def release(self) -> None:
        with self.lock:
            if self.waiting:
                self.waiting.popleft().set()
            else:
                self.taken = False


_running = _Line()  # one conversion at a time: Pandoc needs up to 1 GB
_places = threading.Semaphore(1 + QUEUE_MAX)
_users: set[str] = set()  # who has a place: only one each, so that nobody can take them all
_users_lock = threading.Lock()
BIB_KEY_RE = re.compile(r"@(?!comment\b|string\b|preamble\b)\w+\s*[{(]\s*([^\s,{}()\"#%=]+)\s*,", re.I)

Files = list[tuple[str, bytes]]


@contextmanager
def _turn(user: str) -> Iterator[None]:
    busy = HTTPException(503, {"code": "busy", "message": "Other files are being converted, try again shortly"},
                         headers={"Retry-After": str(render.COMPILE_RETRY_AFTER_S)})
    with _users_lock:
        if user in _users or not _places.acquire(blocking=False):
            raise busy
        _users.add(user)
    try:
        if not _running.acquire(timeout=QUEUE_TIMEOUT_S):
            raise busy
        try:
            yield
        finally:
            _running.release()
    finally:
        with _users_lock:
            _users.discard(user)
            _places.release()


CODES = {413: "quota", 429: "rate_limited", 503: "busy"}  # what the shared parts answer with plain text


@contextmanager
def coded() -> Iterator[None]:
    """Every error of the import has a code, also those of the rate limit, the quota and the compiler queue."""
    try:
        yield
    except HTTPException as e:
        if not isinstance(e.detail, dict) or "code" not in e.detail:
            message = e.detail if isinstance(e.detail, str) else "The file could not be imported"
            e.detail = {"code": CODES.get(e.status_code, "import_failed"), "message": message}  # type: ignore[assignment]
        raise


def _image_type(data: bytes) -> str:
    """The image formats Typst reads, by content (pandoc_filter/images.lua has the same list for images inside a document)."""
    for start, kind in ((b"\x89PNG\r\n\x1a\n", ".png"), (b"\xff\xd8\xff", ".jpg"), (b"GIF87a", ".gif"), (b"GIF89a", ".gif"), (b"%PDF-", ".pdf")):
        if data.startswith(start):
            return kind
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return ".webp"
    return ".svg" if re.search(rb"<svg[\s>]", data[:1000]) else ""


def _usable(name: str, data: bytes) -> bool:
    suffix = PurePosixPath(name).suffix.lower()
    return bool(suffix) and _image_type(data) == {".jpeg": ".jpg"}.get(suffix, suffix)


def _open_zip(data: bytes, main: str, too_large: list[str]) -> tuple[str, Files]:
    """(path of the document, all files) of a ZIP with a LaTeX project or with one Markdown file. `main`: the LaTeX file the user chose."""
    try:
        files = projectzip.read_project_zip(data, latex=too_large)
    except HTTPException as e:
        raise problem(e.status_code, "too_large_unpacked" if e.status_code == 413 else "invalid_file", str(e.detail)) from e
    while files and len({n.split("/")[0] for n, _ in files}) == 1 and all("/" in n for n, _ in files):
        files = [(n.split("/", 1)[1], d) for n, d in files]  # everything in one folder
        main = main.partition("/")[2]
    contents = dict(files)
    found = tex_import.documents(list(contents), lambda name: tex_import.decode(contents[name]))
    if main and main in contents and KINDS.get(PurePosixPath(main).suffix.lower()) == "latex":
        found = [main]
    found = found or [n for n in contents if KINDS.get(PurePosixPath(n).suffix.lower()) == "markdown"]
    if len(found) != 1:
        raise problem(422, "no_document" if not found else "several_documents", "The ZIP must contain exactly one Markdown file or one LaTeX document")
    return found[0], files


def _free(name: str, taken: set[str]) -> str:
    stem, suffix = posixpath.splitext(name)
    n = 1
    while name.casefold() in taken:
        n += 1
        name = f"{stem}-{n}{suffix}"
    return name


def _near(path: str, folder: str) -> str:
    return path.removeprefix(folder + "/") if folder and path.startswith(folder + "/") else "/" * bool(folder) + path


def _convert(user: str, kind: str, data: bytes, path: str, files: Files) -> tuple[dict[str, Any], Files]:
    """A Word or Markdown file: the worker's answer and the files of the project."""
    folder = posixpath.dirname(path)
    if kind == "markdown":
        try:
            data = data.decode("utf-8-sig").encode()
        except UnicodeDecodeError as e:
            raise problem(400, "not_utf8", "The Markdown file must be UTF-8 text") from e
    bibs = [(n, d) for n, d in files if n.lower().endswith(".bib")]
    quoted = [f'"{_near(n, folder)}"' for n, _ in bibs]
    bib_name = _free(posixpath.join(folder, "references.bib"), {n.casefold() for n, _ in files})
    info = {"folder": folder, "files": {n: _usable(n, d) for n, d in files},
            "keys": {k: True for _, d in bibs for k in BIB_KEY_RE.findall(d.decode("utf-8", "replace"))},
            "bibliography": quoted[0] if len(quoted) == 1 else f"({', '.join(quoted)})" if quoted else "",
            "bib_name": posixpath.basename(bib_name)}
    with _turn(user):
        if render.TYPST_SOCKET:
            result = render._remote_compile("import", kind, data, info)
        else:
            result = convert.convert(kind, data, info)
    files = files + [(posixpath.join(folder, n), d) for n, d in result["images"]]
    if result["bibliography"]:
        files.append((bib_name, result["bibliography"].encode()))
    return {**result, "issues": {**result["issues"], **_check(folder, result["text"], files)}}, files


def _convert_latex(user: str, path: str, files: Files, lang: str) -> tuple[dict[str, Any], Files]:
    """A LaTeX project. The worker has compiled the document already."""
    texts, pictures = tex_import.job(path, files, _usable)
    taken = {n.casefold() for n in pictures}
    bib_name = _free(posixpath.join(posixpath.dirname(path), "references.bib"), taken)
    args = (path, texts, pictures, [(n, d) for n, d in files if pictures.get(n)], lang, posixpath.basename(bib_name))
    with _turn(user):
        try:
            result = render._remote_compile("import_tex", *args) if render.TYPST_SOCKET else convert_tex.convert(*args)
        except HTTPException as e:
            if isinstance(e.detail, dict) and e.detail.get("code") == "conversion_failed":
                raise problem(422, "latex_failed", "The LaTeX project could not be read") from e
            raise
    files = [(n, d) for n, d in tex_import.kept(files, path, result) if n.casefold() != bib_name.casefold()]
    if result["bibliography"]:
        files.append((bib_name, result["bibliography"].encode()))
    return {**result, "issues": {**result["issues"], "draft": result["marks"]}}, files


def import_file(user: str, name: str, upload: BinaryIO, title: str = "", main: str = "", lang: str = "en") -> dict[str, Any]:
    """A new project named `title` or like the file, with what could not be converted as `issues`: [{code, count}].
    `main`: the document in a ZIP with several LaTeX documents. `lang`: the language of marks in the document."""
    base = PurePosixPath(name.replace("\\", "/"))
    suffix = base.suffix.lower()
    if suffix not in KINDS and suffix != ".zip":
        raise problem(415, "unsupported_file", "Only Word (.docx), Markdown (.md) and LaTeX files (.tex), or a .zip with a Markdown or LaTeX document and its files")
    data = upload.read(MAX_REQUEST_BYTES + 1)
    if len(data) > MAX_REQUEST_BYTES:
        raise problem(413, "too_large", "File too large (max 32 MB)")
    title = (title.strip() or base.stem.strip())[:TITLE_MAX].strip() or "Import"
    too_large: list[str] = []
    path, files = (base.name, [(base.name, data)]) if suffix != ".zip" else _open_zip(data, main, too_large)
    kind = KINDS[PurePosixPath(path).suffix.lower()]
    if kind == "latex":
        result, files = _convert_latex(user, path, files, lang)
    else:
        result, files = _convert(user, kind, dict(files)[path], path, [f for f in files if f[0] != path])
    if too_large:
        issues = result["issues"]
        issues["file_too_large"] = len(too_large)
    entry = _free(posixpath.join(posixpath.dirname(path), "main.typ"), {n.casefold() for n, _ in files})
    with tempfile.SpooledTemporaryFile(max_size=8 * 1024 * 1024) as spool:
        with zipfile.ZipFile(spool, "w", zipfile.ZIP_STORED) as z:
            for file, content in [(entry, result["text"].encode()), *files]:
                z.writestr(file, content)
        done = projectzip.import_project_zip(user, cast(BinaryIO, spool), [entry], name=title, titles={entry: title})
    return {**done, "issues": [{"code": c, "count": n} for c, n in sorted(result["issues"].items())]}


def _check(folder: str, text: str, files: Files) -> dict[str, int]:
    """Compile the result once: a document that does not compile must not look like a clean import."""
    try:
        render.check_source(text, [(posixpath.join(folder, ENTRY), text.encode()), *files])
    except HTTPException as e:
        if e.status_code == 422 and isinstance(e.detail, dict):
            return {"typst_error": max(1, len(e.detail.get("diagnostics") or []))}
        log.warning("imported document not checked: %s", e.detail)
        return {"not_checked": 1}
    return {}
