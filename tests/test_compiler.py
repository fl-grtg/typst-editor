import pytest
from fastapi import HTTPException

from backend import render


def test_missing_compiler_never_runs_local_typst(monkeypatch, tmp_path):
    monkeypatch.setattr(render, "TYPST_SOCKET", str(tmp_path / "missing.sock"))
    monkeypatch.setattr(render, "_TYPST_TAG", None)
    monkeypatch.setattr(render, "_CHECKS", {})
    monkeypatch.setattr(render.subprocess, "run", lambda *a, **kw: pytest.fail("local Typst invocation"))

    assert render._typst_tag() == "unknown"
    for compile_doc, args in [
        (render._compile_pngs, ("1",)),
        (render._compile_pdf_pages, ()),
        (render._compile_export_doc, ("pdf",)),
        (render.check_source, ()),
    ]:
        with pytest.raises(HTTPException) as exc:
            compile_doc("Hello", [], *args)
        assert exc.value.status_code == 503

    payload, mime, _ = render._compile_export_doc("Hello", [], "zip")
    assert mime == "application/zip" and payload.startswith(b"PK")
