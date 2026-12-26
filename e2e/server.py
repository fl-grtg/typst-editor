"""The app server of one e2e worker: python e2e/server.py PORT [stress]. Started by the base_url fixture."""
import asyncio
import random
import sqlite3
import sys
from pathlib import Path

import uvicorn

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

_sqlite_connect = sqlite3.connect


def _connect_without_fsync(*args, **kwargs):
    con = _sqlite_connect(*args, **kwargs)
    con.execute("PRAGMA synchronous=OFF")  # throwaway data: do not wait for the runner's disk
    return con


sqlite3.connect = _connect_without_fsync  # type: ignore[assignment]

from backend import auth, convert, convert_export, convert_tex, main, pandoc  # noqa: E402

auth.CURRENT_ROUNDS = 10_000  # 600k PBKDF2 rounds cost ~0.3s per register/login; the browser suite tests no hashing
# CI's browser jobs have no Pandoc. The real conversion has its own tests (tests/test_convert*.py).
pandoc.command = lambda: ["pandoc"]
convert.convert = lambda kind, data, info: {"text": "= Imported text", "images": [], "bibliography": "",
                                            "issues": {"comment": 2, "header_footer": 1, "formula": 3} if kind == "docx" else {}}
convert_tex.convert = lambda main, texts, pictures, files, lang, bib_name: {
    "text": f'#let todo(body) = highlight(body)\n= From {main}\n#todo[Drawing not converted]', "bibliography": "@book{a, title={T}}",
    "issues": {"drawing": 1, "formula": 1}, "marks": 2, "sources": []}
convert_export.convert = lambda kind, main_text, files: {"data": main_text.encode(), "suffix": kind,
                                                           "issues": {"image": 1, "picture": 2, "script": 1} if "broken" in main_text else {"picture": 2}}


STRESS = "stress" in sys.argv[2:]
_vendor: dict[str, list[dict]] = {}


async def app(scope, receive, send):
    if STRESS and scope["type"] in ("http", "websocket") and scope["path"].startswith(("/api/", "/ws/")):
        # A random delay for every API call: nothing can rely on the order or speed of the answers.
        await asyncio.sleep(random.uniform(0, 0.4))
    if scope["type"] == "http" and scope["path"].startswith("/vendor/"):
        await _send_vendor(scope, receive, send)
    else:
        await main.app(scope, receive, send)


async def _send_vendor(scope, receive, send):
    """Every test has an empty browser cache and loads the compiler and all fonts again. The app answers the first
    request for a file, later ones get the same answer from memory, uncompressed: packing helps nobody on localhost."""
    if scope["path"] not in _vendor:
        messages: list[dict] = []

        async def record(message):
            messages.append(message)

        async def stay():
            # A page that closes during its first load must not cut the file short for everyone after it.
            await asyncio.Event().wait()

        headers = [(k, v) for k, v in scope["headers"] if k not in (b"accept-encoding", b"range")]
        await main.app({**scope, "headers": headers}, stay, record)
        body = b"".join(m.get("body", b"") for m in messages[1:])
        answer = [messages[0], {"type": "http.response.body", "body": body}]
        if messages[0]["status"] != 200:
            for message in answer:
                await send(message)
            return
        assert len(body) == int(dict(messages[0]["headers"])[b"content-length"])
        _vendor[scope["path"]] = answer
    for message in _vendor[scope["path"]]:
        await send(message)


if __name__ == "__main__":
    # Playwright reuses idle connections: after the default 5 s the server could hang up just as the next request arrives.
    uvicorn.run(app, host="127.0.0.1", port=int(sys.argv[1]), timeout_keep_alive=3600)
