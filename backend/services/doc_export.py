"""Export of a document as Word or LaTeX. The conversion runs in the compiler worker (backend/convert_export.py).

It takes the same turns as the import of files: one conversion at a time, one place in the queue per user.
"""
from __future__ import annotations

from typing import Any

from fastapi import HTTPException

from backend import convert_export, render
from backend.services.doc_import import _turn

MIMES = {"docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "tex": "application/x-tex"}


def convert_doc(user: str, title: str, main_text: str, files: list[tuple[str, bytes]], fmt: str, options: bool = False) -> tuple[bytes, str, str, list[dict[str, Any]]]:
    """(payload, mime, filename, issues) with issues as [{code, count}], and samples of the lost text with the code
    "text". LaTeX with pictures or sources is a ZIP."""
    if options:
        raise HTTPException(400, "pdf_standard, pages and ppi do not apply to docx and tex")
    with _turn(user):
        run = render._remote_compile if render.TYPST_SOCKET else lambda _, *args: convert_export.convert(*args)
        result = run("convert", fmt, main_text, files)
    suffix, stem = result["suffix"], render._export_stem(title)
    mime = render.EXPORT_MIMES["zip"] if suffix == "zip" else MIMES[fmt]
    issues = [{"code": c, "count": n} | ({"samples": result["missing"]} if c == "text" else {}) for c, n in sorted(result["issues"].items())]
    return result["data"], mime, f"{stem}-tex.zip" if suffix == "zip" else f"{stem}.{suffix}", issues
