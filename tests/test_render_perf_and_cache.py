"""Tests for backend rendering performance profiling, PDF export LRU caching,
Server-Timing headers, and fast PDF page counting."""

import shutil
from datetime import UTC, datetime

import httpx
import pytest
from conftest import make_doc, register_user
from fastapi.testclient import TestClient

from backend import compiler, render


def test_cache_distinguishes_source_paths_and_binary_file_boundaries():
    key = render._content_hash
    assert key("", "Chapter", [("notes.typ", b"hi")]) != key("", "Chapterno", [("tes.typ", b"hi")])
    assert key("", "A", [("a", b"B\0c\0D")]) != key("", "A", [("a", b"B"), ("c", b"D")])


@pytest.mark.parametrize("path", ["part.typ", "Part.TYP"])
def test_clock_dependent_pdf_expires_at_midnight(monkeypatch, path):
    now = datetime(2026, 1, 1, 18, 29, tzinfo=UTC).timestamp()
    monkeypatch.setattr(render.time, "time_ns", lambda: int(now * 1_000_000_000))
    files = [(path, b"#datetime.today(offset: duration(hours: 5, minutes: 30))")]
    source = f'#include "{path}"'
    key = render._content_hash("", source, files)
    now += 60
    assert render._content_hash("", source, files) != key


@pytest.mark.skipif(not shutil.which("typst"), reason="typst CLI not installed")
def test_compiler_transport_reports_export_cache_hits(monkeypatch):
    # Exercise both sides of the socket protocol in-process, including on Windows.
    worker = TestClient(compiler.app)

    def send(request):
        with monkeypatch.context() as sidecar:
            sidecar.setattr(render, "TYPST_SOCKET", None)
            result = worker.post("/export", content=request.content, headers={"Content-Type": "application/octet-stream"})
        return httpx.Response(result.status_code, headers=result.headers, stream=httpx.ByteStream(result.content))

    monkeypatch.setattr(render, "TYPST_SOCKET", "compiler.sock")
    monkeypatch.setattr(render, "_sync_compiler_assets", lambda: None)
    monkeypatch.setattr(httpx, "HTTPTransport", lambda uds: httpx.MockTransport(send))
    for hit in (False, True):
        data, _, _ = render._compile_export_doc("= Sidecar", [], "pdf")
        assert data.startswith(b"%PDF")
        timing = render.format_server_timing(0, render._LAST_PERF.entry)
        assert ('cache;desc="hit"' in timing) == hit
        assert ("compile;dur=" in timing) != hit


@pytest.mark.skipif(not shutil.which("typst"), reason="typst CLI not installed")
def test_compile_pdf_pages_fast_and_exact():
    src = (
        "#set page(width: 10cm, height: 8cm)\n"
        + "\n#pagebreak()\n".join(f"= Page {i}\nBody {i}." for i in range(1, 13))
    )
    count = render._compile_pdf_pages(src, [])
    assert count == 12


@pytest.mark.skipif(not shutil.which("typst"), reason="typst CLI not installed")
def test_pdf_export_cache_hit_and_server_timing_header(c):
    register_user(c, "perfuser", "secret1234")
    doc_id = make_doc(c, title="PerfDoc", content="= Cached Export\nHello world.")

    r1 = c.post(f"/api/docs/{doc_id}/export", params={"format": "pdf"})
    assert r1.status_code == 200
    assert r1.content.startswith(b"%PDF-")
    assert "Server-Timing" in r1.headers
    assert "collect;dur=" in r1.headers["Server-Timing"]
    assert "compile;dur=" in r1.headers["Server-Timing"]

    r2 = c.post(f"/api/docs/{doc_id}/export", params={"format": "pdf"})
    assert r2.status_code == 200
    assert r2.content == r1.content
    assert 'cache;desc="hit"' in r2.headers["Server-Timing"]

    summary = render.perf_summary()
    assert summary["count"] >= 2
    assert summary["cache_hit_rate"] > 0
    assert summary["avg_ms"] >= 0
    assert summary["p95_ms"] >= summary["p50_ms"]


def test_perf_log_ring_buffer_and_summary():
    render._record_perf("export_pdf", total_ms=120.5, compile_ms=100.0, stage_ms=5.0, cache_hit=False, bytes_out=4096)
    render._record_perf("export_pdf", total_ms=2.0, compile_ms=0.0, stage_ms=0.0, cache_hit=True, bytes_out=4096)
    assert len(render._PERF_LOG) == 2
    assert render._PERF_LOG[-1]["cache_hit"] is True
    s = render.perf_summary()
    assert s["count"] == 2
    assert s["cache_hit_rate"] == 0.5
    assert s["by_op"]["export_pdf"]["count"] == 2
    hdr = render.format_server_timing(1.5, render._PERF_LOG[-1])
    assert 'cache;desc="hit"' in hdr
    assert "collect;dur=1.5" in hdr
