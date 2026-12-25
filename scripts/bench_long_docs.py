"""Benchmark thesis-size documents in the real app: server, WebSocket sync, WASM compiler and Chromium.

Not part of CI. Needs requirements-e2e.txt and `playwright install chromium`.

    python scripts/bench_long_docs.py                         # 50, 200 and 400 pages, one file and split into chapters
    python scripts/bench_long_docs.py --pages 200 --layout single --keys 20
    python scripts/bench_long_docs.py --server                # server cost of sync, save, version and search only
    python scripts/bench_long_docs.py --app ../old --json before.json   # measure another checkout with the same script
    python scripts/bench_long_docs.py --write out/            # only write the generated projects

The documents are deterministic. To compare two versions, alternate runs with --app: timings of a busy machine drift.
"""
from __future__ import annotations

import argparse
import json
import os
import random
import re
import socket
import statistics
import struct
import subprocess
import sys
import tempfile
import time
import urllib.request
import zlib
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from functools import partial
from pathlib import Path
from typing import Any

HERE = Path(__file__).resolve().parents[1]
LIMIT = 4_000_000  # text limit while measuring: the point is to see what happens past the shipped one
PASSWORD = "bench-pass-1234"
CHAPTER_PAGES = 17.5  # ten sections as printed
WORDS = ("analysis approach boundary cluster complexity constraint convergence criterion data density derivation distribution effect "
         "energy equation error estimate evidence experiment factor field frequency function gradient hypothesis inference interval "
         "kernel likelihood limit matrix measure method model network noise observation operator parameter pattern phase prediction "
         "probability process quantity regression residual sample scale sequence signal solution spectrum structure surface system "
         "temperature theory threshold variance vector velocity the of and in with for from between under which that this is are was "
         "Größe Maß über naïve").split()


# --- Documents -------------------------------------------------------------------------------------------------------
def _sentence(rnd: random.Random) -> str:
    words = [rnd.choice(WORDS) for _ in range(rnd.randint(9, 19))]
    return " ".join(words).capitalize() + "."


def _paragraph(rnd: random.Random, chapter: int, section: int) -> str:
    text = [_sentence(rnd) for _ in range(rnd.randint(4, 6))]
    text[1] += f" See @ref{rnd.randint(1, 120):03d}."
    text[2] += f" With $alpha_{rnd.randint(1, 9)} = {rnd.randint(2, 99)} beta^2$ this follows from @sec-{chapter}-{rnd.randint(1, section)}."
    return " ".join(text)


def _section(rnd: random.Random, chapter: int, n: int) -> str:
    """About two printed pages."""
    parts = [f"== {_sentence(rnd)[:40].rstrip()} {n} <sec-{chapter}-{n}>"]
    parts += [_paragraph(rnd, chapter, n) for _ in range(3)]
    parts.append(f"$ integral_0^{n} f_{n}(x) dif x = sum_(k=1)^{rnd.randint(5, 50)} frac(a_k + {n}, b_k^2) $ <eq-{chapter}-{n}>")
    parts.append(f"Equation @eq-{chapter}-{n} shows it. " + _paragraph(rnd, chapter, n))
    if n % 2:
        rows = "\n".join("  " + ", ".join(f"[{rnd.randint(1, 9999)}]" for _ in range(4)) + "," for _ in range(6))
        parts.append(f"#figure(table(columns: 4, [*A*], [*B*], [*C*], [*D*],\n{rows}\n), caption: [Results {chapter}.{n}]) <tab-{chapter}-{n}>")
        parts.append(f"The values in @tab-{chapter}-{n} agree. " + _paragraph(rnd, chapter, n))
    else:
        body = f'image("/img/plot.png", width: {rnd.randint(40, 70)}%)' if n % 4 == 0 else f"rect(width: {rnd.randint(40, 80)}%, height: 3cm)"
        parts.append(f"#figure({body}, caption: [Setup {chapter}.{n}]) <fig-{chapter}-{n}>")
        parts.append(f"@fig-{chapter}-{n} shows the setup. " + _paragraph(rnd, chapter, n))
    parts += [_paragraph(rnd, chapter, n) for _ in range(3)]
    return "\n\n".join(parts)


def _png(size: int = 160) -> bytes:
    def chunk(kind: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))
    raw = b"".join(b"\0" + bytes(v for x in range(size) for v in (x % 256, y % 256, (x * y) % 256)) for y in range(size))
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(raw)) + chunk(b"IEND", b"")


def project(pages: int, split: bool) -> tuple[str, dict[str, bytes]]:
    """(main text, files) of a thesis with about `pages` pages."""
    rnd = random.Random(pages)
    head = ('#set page(paper: "a4", margin: 2.5cm, numbering: "1")\n#set heading(numbering: "1.1")\n#set math.equation(numbering: "(1)")\n'
            '#set text(size: 11pt)\n#set par(justify: true)\n\n#outline()\n')
    chapters = []
    for c in range(1, max(1, int(pages / CHAPTER_PAGES + 0.5)) + 1):
        body = "\n\n".join(_section(rnd, c, n) for n in range(1, 11))
        chapters.append(f"= Chapter {c} <chap-{c}>\n\n{body}\n")
    bib = "\n".join(f"@article{{ref{i:03d},\n  title = {{{_sentence(rnd)[:50].strip()} {i}}},\n  author = {{Doe, Jane and Roe, Richard}},\n"
                    f"  journal = {{Journal of Measurements}},\n  year = {{{1980 + i % 45}}}\n}}\n" for i in range(1, 121))
    files = {"refs.bib": bib.encode(), "img/plot.png": _png()}
    tail = '\n#bibliography("refs.bib")\n'
    if split:
        files |= {f"chapters/c{i:02d}.typ": text.encode() for i, text in enumerate(chapters, 1)}
        return head + "\n".join(f'#include "chapters/c{i:02d}.typ"' for i in range(1, len(chapters) + 1)) + tail, files
    return head + "\n" + "\n".join(chapters) + tail, files


# --- Helpers ---------------------------------------------------------------------------------------------------------
def spread(values: list[float]) -> dict[str, float]:
    v = sorted(values)
    if not v:
        return {}
    return {"n": len(v), "median": round(statistics.median(v), 1), "p95": round(v[min(len(v) - 1, int(len(v) * 0.95))], 1),
            "min": round(v[0], 1), "max": round(v[-1], 1)}


@contextmanager
def server(app: Path, data: Path) -> Iterator[str]:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
    rates = re.findall(r'"(\w+)": \(', (app / "backend/constants.py").read_text(encoding="utf-8"))
    env = {**os.environ, "DATA_DIR": str(data), "REGISTRATION": "open", "RATE_REGISTER_PER_HOUR": "1000",
           **{f"RATE_{k.upper()}_PER_MIN": "10000" for k in rates}}
    boot = (f"import backend.constants as c; c.MAX_TXT = {LIMIT}; import uvicorn, backend.auth as a; a.CURRENT_ROUNDS = 10_000; "
            f"uvicorn.run('backend.main:app', host='127.0.0.1', port={port}, log_level='warning')")
    with open(data / "server.log", "wb") as log:
        proc = subprocess.Popen([sys.executable, "-c", boot], cwd=app, env=env, stdout=log, stderr=subprocess.STDOUT)
        url = f"http://127.0.0.1:{port}"
        try:
            for _ in range(150):
                try:
                    with urllib.request.urlopen(url + "/healthz", timeout=1):
                        break
                except OSError:
                    if proc.poll() is not None:
                        raise RuntimeError((data / "server.log").read_text(errors="replace")[-2000:]) from None
                    time.sleep(0.2)
            yield url
        finally:
            proc.terminate()
            proc.wait(timeout=20)


# --- Browser ---------------------------------------------------------------------------------------------------------
PROBE = """() => {
  const b = window.__bench = { keys: [], renders: [], long: [], events: [], t0: 0 }
  new PerformanceObserver(l => { for (const e of l.getEntries()) b.long.push([e.startTime, e.duration]) }).observe({ type: 'longtask' })
  const hook = () => {
    if (!window.__pvPerf) return setTimeout(hook, 5)
    const record = window.__pvPerf.record // called right after the new pages are on screen
    window.__pvPerf.record = e => { b.renders.push([performance.now(), e.pages, e]); return record(e) }
  }
  hook()
  addEventListener('keydown', e => { // the task that handles a key, and the frame that shows it
    if (e.key.length > 1) return
    const t = performance.now()
    b.keys.push(t)
    const c = new MessageChannel()
    requestAnimationFrame(() => { c.port1.onmessage = () => b.events.push(performance.now() - t); c.port2.postMessage(0) })
  }, true)
}"""
IDLE = "() => window.__pvIdle && window.__pvIdle() && __bench.renders.length > 0"
INDEXED = "() => { const l = window.__pvPerf.last(); return window.__pvIdle() && l && (l.cacheHit || l.bgTextMs != null) }"


def _heap(cdp: Any) -> float:
    cdp.send("HeapProfiler.collectGarbage")
    return round({m["name"]: m["value"] for m in cdp.send("Performance.getMetrics")["metrics"]}["JSHeapUsedSize"] / 1e6, 1)


def _rss(browser_cdp: Any) -> float:
    """Resident memory of the renderer processes (page, compiler worker and pdf.js worker) in MB."""
    pids = [p["id"] for p in browser_cdp.send("SystemInfo.getProcessInfo")["processInfo"] if p["type"] == "renderer"]
    total = 0.0
    for pid in pids:
        if os.name == "nt":
            out = subprocess.run(["tasklist", "/fi", f"PID eq {pid}", "/fo", "csv", "/nh"], capture_output=True, text=True).stdout
            size = re.sub(r"\D", "", out.strip().split('","')[-1])
            total += int(size or 0) / 1e3
        else:
            total += int(subprocess.run(["ps", "-o", "rss=", "-p", str(pid)], capture_output=True, text=True).stdout.strip() or 0) / 1e3
    return round(total)


def _busy(cdp: Any, browser_cdp: Any) -> tuple[float, float]:
    """(main thread, all renderer threads) CPU seconds so far. Much steadier than wall time on a busy machine."""
    main = {m["name"]: m["value"] for m in cdp.send("Performance.getMetrics")["metrics"]}["ThreadTime"]
    return main, sum(p["cpuTime"] for p in browser_cdp.send("SystemInfo.getProcessInfo")["processInfo"] if p["type"] == "renderer")


def _key(page: Any, char: str, timeout: int) -> tuple[float, dict]:
    """One key after a pause: ms until the pages that contain it are on screen, and that render's stages."""
    n = page.evaluate("() => { __bench.keys.length = __bench.long.length = 0; return __bench.renders.length }")
    page.keyboard.press(char)
    page.wait_for_function("n => __bench.renders.length > n && window.__pvIdle()", arg=n, timeout=timeout)
    at, stages = page.evaluate("n => [__bench.renders[n][0] - __bench.keys[0], __bench.renders[n][2]]", n)
    return at, stages


def browser_case(page: Any, cdp: Any, browser_cdp: Any, url: str, pages: int, split: bool, keys: int, profile: Path | None) -> dict:
    timeout = 240_000
    main, files = project(pages, split)
    out: dict[str, Any] = {"pages_wanted": pages, "layout": "split" if split else "single", "kb": round(len(main.encode()) / 1e3),
                           "kb_total": round((len(main.encode()) + sum(len(v) for k, v in files.items() if k.endswith(".typ"))) / 1e3)}
    r = page.request.post("/api/docs/create", data={"title": f"Bench {pages} {out['layout']} {time.time_ns()}", "content": main})
    assert r.ok, r.text()
    doc = r.json()["id"]
    owner = page.request.get(f"/api/docs/{doc}").json()["project_id"]
    for path, data in files.items():
        r = page.request.put(f"/api/projects/{owner}/files/{path}", data=data)
        assert r.ok, r.text()
    # A reload opens the last document: the cold start a user sees, with a warm HTTP cache.
    user = page.evaluate("() => JSON.parse(sessionStorage.getItem('bench_user') || 'null')")
    page.evaluate("([user, id]) => { for (const k of Object.keys(localStorage)) if (k !== 'lang') localStorage.removeItem(k);"
                  " sessionStorage.setItem('typst_last_doc', JSON.stringify({ user, id })) }", [user, doc])
    page.reload()
    page.wait_for_function("() => __bench.renders.some(r => r[1] > 1)", timeout=timeout)
    first = page.evaluate("() => __bench.renders.find(r => r[1] > 1)")
    out["pages"] = first[1]
    out["first_preview"] = round(first[0])
    page.wait_for_function(INDEXED, timeout=timeout)
    out["indexed"] = round(page.evaluate("() => performance.now()"))
    out["load_renders"] = [[s["pages"], round(s["workerCompileMs"]), "full" if s["full"] else "files" if s["delta"] else ""] for _, _, s in page.evaluate("() => __bench.renders")]
    out["load_blocked"] = round(page.evaluate("() => __bench.long.reduce((s, e) => s + e[1], 0)"))

    if split:  # a chapter in the middle is what gets edited; tab switches go between it and the document
        chapter = sorted(p for p in files if p.endswith(".typ"))[len(files) // 2 - 1]
        page.evaluate("p => window.__bench.tab = p", chapter)
        page.locator("#nav, #wsSide, #side").first.wait_for()
        page.evaluate("""p => { const row = [...document.querySelectorAll('[title], [data-path], .t')].find(e => (e.title || '').endsWith(p) || e.textContent === p.split('/').pop()); if (row) row.click() }""", chapter)
        page.wait_for_function("p => document.querySelector('#tabs .tabw.on .tab')?.dataset.k === p", arg=chapter, timeout=30_000)
        page.wait_for_function(INDEXED, timeout=timeout)
        switches = []
        for k in ["", chapter] * 4:
            switches.append(page.evaluate("""k => new Promise(done => {
              const t = performance.now(), cm = document.querySelector('#cm .cm-content')
              ;[...document.querySelectorAll('#tabs button.tab')].find(b => b.dataset.k === k).click()
              const poll = () => document.querySelector('#tabs .tabw.on .tab')?.dataset.k === k && cm.isConnected
                ? requestAnimationFrame(() => setTimeout(() => done(performance.now() - t))) : setTimeout(poll, 2)
              poll()
            })""", k))
            page.wait_for_function("() => window.__pvIdle()", timeout=timeout)
            page.wait_for_timeout(250)
        out["tab_switch"] = spread(switches)

    # The cursor goes into a paragraph in the middle of the open text, with the preview on the same page.
    page.click("#cm .cm-content")
    page.evaluate("""() => { const s = document.querySelector('#cm .cm-scroller'); s.scrollTop = s.scrollHeight / 2 }""")
    page.wait_for_timeout(600)
    page.evaluate("""() => { const box = document.querySelector('#cm .cm-scroller').getBoundingClientRect()
      const line = [...document.querySelectorAll('#cm .cm-line')].filter(l => /^[A-Z][a-z ]{12,}/.test(l.textContent)).find(l => { const r = l.getBoundingClientRect(); return r.top > box.top && r.top + 20 < box.bottom })
      const r = line.getBoundingClientRect(); window.__bench.at = [r.left + 90, r.top + 8] }""")
    page.mouse.click(*page.evaluate("() => __bench.at"))
    page.wait_for_function(INDEXED, timeout=timeout)
    page.wait_for_timeout(1500)
    latency, stages, busy, freeze = [], [], [], []
    if profile:
        cdp.send("Profiler.enable")
        cdp.send("Profiler.start")
    for i in range(keys + 1):
        before = _busy(cdp, browser_cdp)
        ms, stage = _key(page, "abcdefgh"[i % 8], timeout)
        page.wait_for_function(INDEXED, timeout=timeout)
        page.wait_for_timeout(300)
        after = _busy(cdp, browser_cdp)
        if i:  # the first one pays for caches that later ones have
            latency.append(ms)
            stages.append(page.evaluate("id => window.__pvPerf.history().find(r => r.id === id)", stage["id"]) or stage)
            freeze.append(page.evaluate("() => Math.max(0, ...__bench.long.map(e => e[1]))"))
            busy.append([(b - a) * 1000 for a, b in zip(before, after, strict=True)])
    if profile:
        profile.write_text(json.dumps(cdp.send("Profiler.stop")["profile"]))
    out["keystroke"] = spread(latency)
    out["stages"] = {k: spread([s[k] for s in stages])["median"] for k in
                     ("filesMs", "workerShadowMs", "workerCompileMs", "workerMs", "pdfLoadMs", "layoutMs", "preDrawMs", "swapMs", "outlineMs", "bgTextMs") if all(s.get(k) is not None for s in stages)}
    out["freeze"] = spread(freeze)
    out["cpu_main"], out["cpu_all"] = spread([b[0] for b in busy]), spread([b[1] for b in busy])

    page.wait_for_function(INDEXED, timeout=timeout)
    page.evaluate("() => { __bench.long.length = 0; __bench.events.length = 0; __bench.keys.length = 0; __bench.typing = performance.now() }")
    for i in range(60):  # about 8 characters a second for some seconds
        page.keyboard.press("typing text while it renders "[i % 29].replace(" ", "Space"))
        page.wait_for_timeout(100)
    span = page.evaluate("() => performance.now() - __bench.typing")
    long = [d for _, d in page.evaluate("() => __bench.long")]
    out["typing"] = {"key_to_frame": spread(page.evaluate("() => __bench.events")), "long_tasks": len(long), "longest": round(max(long, default=0)),
                     "blocked_ms_per_s": round(sum(long) / span * 1000)}
    page.wait_for_function(INDEXED, timeout=timeout)
    out["heap_mb"] = _heap(cdp)
    out["renderer_mb"] = _rss(browser_cdp)
    return out


def run_browser(args: argparse.Namespace) -> list[dict]:
    from playwright.sync_api import sync_playwright

    results = []
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp, server(args.app, Path(tmp)) as url, sync_playwright() as p:
        for pages in args.pages:
            for split in [s == "split" for s in args.layout]:
                browser = p.chromium.launch()  # a fresh one per case: memory of the last document must not count
                ctx = browser.new_context(base_url=url, viewport={"width": 1600, "height": 950}, locale="en-US")
                page = ctx.new_page()
                name = f"b{time.time_ns() % 10**12}"
                page.request.post("/api/register", data={"username": name, "password": PASSWORD})
                page.add_init_script(f"({PROBE})()")
                page.goto("/")
                page.wait_for_function("window.__booted === true")
                page.evaluate("u => sessionStorage.setItem('bench_user', JSON.stringify(u))", name)
                cdp, browser_cdp = ctx.new_cdp_session(page), browser.new_browser_cdp_session()
                cdp.send("Performance.enable", {"timeDomain": "threadTicks"})
                prof = args.profile / f"{pages}-{'split' if split else 'single'}.cpuprofile" if args.profile else None
                results.append(browser_case(page, cdp, browser_cdp, url, pages, split, args.keys, prof))
                browser.close()
                show(results[-1])
    return results


def show(r: dict) -> None:
    k, t = r["keystroke"], r["typing"]
    print(f"{r['pages']:>4} pages {r['layout']:<6} {r['kb_total']:>5} KB | first preview {r['first_preview'] / 1000:.1f} s, indexed {r['indexed'] / 1000:.1f} s, "
          f"blocked {r['load_blocked'] / 1000:.1f} s | key to preview {k['median']:.0f} / p95 {k['p95']:.0f} ms ({k['min']:.0f}-{k['max']:.0f}), CPU main {r['cpu_main']['median']:.0f} / all {r['cpu_all']['median']:.0f} ms, longest task {r['freeze']['median']:.0f} ms | "
          f"typing: key to frame {t['key_to_frame']['median']:.0f} / p95 {t['key_to_frame']['p95']:.0f} ms, {t['long_tasks']} long tasks, longest {t['longest']} ms, "
          f"{t['blocked_ms_per_s']} ms/s blocked | heap {r['heap_mb']} MB, renderer {r['renderer_mb']} MB"
          + (f" | tab switch {r['tab_switch']['median']:.0f} / p95 {r['tab_switch']['p95']:.0f} ms" if "tab_switch" in r else ""), flush=True)
    print("     compiles while opening (pages, ms): " + ", ".join(f"{p} {ms} {kind}".strip() for p, ms, kind in r["load_renders"]), flush=True)
    print("     stages (median ms): " + ", ".join(f"{k[:-2]} {v}" for k, v in r["stages"].items()), flush=True)


# --- Server ----------------------------------------------------------------------------------------------------------
def _timed(fn: Callable[[], Any], n: int) -> dict[str, float]:
    out = []
    for _ in range(n):
        t = time.perf_counter()
        fn()
        out.append((time.perf_counter() - t) * 1000)
    return {k: v for k, v in spread(out).items() if k in ("median", "max")}


SERVER_SIZES = (200_000, 1_000_000, 2_000_000)


def server_worker(app: Path) -> None:
    """In-process cost per operation, run with the measured checkout on sys.path and an empty data directory."""
    sys.path.insert(0, str(app))
    import backend.constants as constants
    constants.MAX_TXT = LIMIT
    from fastapi.testclient import TestClient
    from pycrdt import Doc, Text

    from backend import sync
    from backend.main import app as asgi

    rows = []
    source = "".join(project(800, False)[0].splitlines(True))
    with TestClient(asgi) as c:
        assert c.post("/api/register", json={"username": "bench", "password": PASSWORD}).status_code == 200
        for size in SERVER_SIZES:
            text = (source * 2).encode()[:size].decode("utf-8", errors="ignore")
            r = c.post("/api/docs/create", json={"title": f"S{size}", "content": text})
            assert r.status_code == 200, r.text
            doc = r.json()["id"]
            pid = c.get(f"/api/docs/{doc}").json()["project_id"]
            row: dict[str, Any] = {"kb": size // 1000}
            row["load_room"] = _timed(partial(sync._load, doc), 3)
            room = sync.room(doc, pin=True)
            peer: Doc = Doc()
            peer.apply_update(room.doc.get_update())
            typed = peer.get("typst", type=Text)

            keyed: list[float] = []

            def key(peer: Doc = peer, typed: Text = typed, room: Any = room, size: int = size, keyed: list[float] = keyed) -> None:  # what one keystroke costs on the event loop
                before = peer.get_state()
                typed.insert(size // 2, "x")
                payload = peer.get_update(before)
                t = time.perf_counter()
                assert sync._size_ok(room, payload)
                room.doc.apply_update(payload)
                room.text_len = len(str(room.doc.get("typst", type=Text)).encode("utf-8"))
                keyed.append((time.perf_counter() - t) * 1000)
            for _ in range(50):
                key()
            row["keystroke"] = {k: round(v, 2) for k, v in spread(keyed).items() if k in ("median", "max")}

            def save(room: Any = room, doc: str = doc) -> None:
                with room.doc.transaction():
                    room.doc.get("typst", type=Text).insert(0, "y")
                sync._mark_dirty(doc, room)
                assert sync._persist(doc, room)
            row["flush"] = _timed(save, 5)
            row["join_kb"] = len(room.doc.get_update()) // 1000

            def rest(doc: str = doc) -> None:
                body = c.get(f"/api/docs/{doc}").json()["content"]
                assert c.post(f"/api/docs/{doc}/save", json={"content": body.replace("Results", "Outcomes", 1), "force": True}).status_code == 200
            row["rest_save"] = _timed(rest, 3)

            def version(pid: str = pid) -> None:
                assert c.post(f"/api/projects/{pid}/snapshots", json={"label": "v"}).status_code in (200, 201)
            row["version"] = _timed(version, 3)
            row["search_hit"] = _timed(lambda: c.get("/api/search", params={"q": "chapter"}), 5)
            row["search_miss"] = _timed(lambda: c.get("/api/search", params={"q": "zzzqqq"}), 5)
            old = sync.room_text(doc) or ""
            lines = old.splitlines(True)
            edited = "".join(line.replace("the", "THE", 1) if i % 7 == 0 else line for i, line in enumerate(lines))
            row["diff_edits"] = _timed(partial(sync.text_spans, old, edited), 1)
            shuffled = lines[:]
            random.Random(1).shuffle(shuffled)
            row["diff_shuffled"] = _timed(partial(sync.text_spans, old, "".join(shuffled)), 1)
            sync._unpin(room)
            rows.append(row)
            print(json.dumps(row), file=sys.stderr, flush=True)
    for kb in (4, 8, 16):  # equal lines everywhere: the slow case of a line diff
        same = "a\n" * (kb * 500)
        rows.append({"kb": kb, "diff_equal_lines": _timed(partial(sync.text_spans, "x\n" + same, same + "y\n"), 1)})
    print("RESULT" + json.dumps(rows))


def run_server(args: argparse.Namespace) -> list[dict]:
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
        env = {**os.environ, "DATA_DIR": tmp, "REGISTRATION": "open", "PYTHONPATH": str(args.app), "PYTHONUTF8": "1"}
        r = subprocess.run([sys.executable, __file__, "--server-worker", "--app", str(args.app)], cwd=args.app, env=env, capture_output=True, text=True)
    if "RESULT" not in r.stdout:
        raise RuntimeError(r.stdout[-2000:] + r.stderr[-4000:])
    rows: list[dict] = json.loads(r.stdout.split("RESULT", 1)[1])
    for row in rows:
        print(f"{row['kb']:>5} KB | " + ", ".join(f"{k} {v['median'] if isinstance(v, dict) else v}" + (f" (max {v['max']})" if isinstance(v, dict) else "")
                                                   for k, v in row.items() if k != "kb"), flush=True)
    return rows


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--app", type=Path, default=HERE, help="checkout to measure (its index.html must be built)")
    ap.add_argument("--pages", type=int, nargs="+", default=[50, 200, 400])
    ap.add_argument("--layout", nargs="+", choices=["single", "split"], default=["single", "split"])
    ap.add_argument("--keys", type=int, default=15, help="measured single keystrokes per document")
    ap.add_argument("--json", type=Path, help="write the results to this file")
    ap.add_argument("--profile", type=Path, help="directory for CPU profiles of the single keystrokes (open in Chrome DevTools)")
    ap.add_argument("--server", action="store_true", help="measure the server only")
    ap.add_argument("--write", type=Path, help="only write the generated projects into this directory")
    ap.add_argument("--server-worker", action="store_true", help=argparse.SUPPRESS)
    args = ap.parse_args()
    args.app = args.app.resolve()
    if args.server_worker:
        return server_worker(args.app)
    if args.write:
        for pages in args.pages:
            for layout in args.layout:
                text, files = project(pages, layout == "split")
                for path, data in {"main.typ": text.encode(), **files}.items():
                    target = args.write / f"{pages}-{layout}" / path
                    target.parent.mkdir(parents=True, exist_ok=True)
                    target.write_bytes(data)
        return
    if args.profile:
        args.profile = args.profile.resolve()
        args.profile.mkdir(parents=True, exist_ok=True)
    result = {"server": run_server(args)} if args.server else {"browser": run_browser(args)}
    if args.json:
        args.json.write_text(json.dumps(result, indent=1))


if __name__ == "__main__":
    main()
