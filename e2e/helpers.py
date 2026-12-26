"""Shared selectors/flows for the browser smoke tests (ids come from web/index.shell.html)."""
import os
import socket
import subprocess
import sys
import time
import urllib.request
from collections.abc import Iterator
from contextlib import contextmanager, suppress
from pathlib import Path

import pytest
from playwright.sync_api import Locator, Page, expect

# The start of page n is on screen. The paper may begin a little above the pane:
# a follow that aims at the first heading leaves the page margin partly cut off.
PAGE_IN_VIEW = """(n) => {
  const pv = document.getElementById('preview')
  const s = pv.querySelector('.pvPage[data-page="' + n + '"]')
  if (!s) return false
  const pr = pv.getBoundingClientRect(), sr = s.getBoundingClientRect()
  return sr.top >= pr.top - 40 && sr.top < pr.bottom
}"""


def _goto_home(page: Page) -> None:
    page.goto("/")  # waits until the app is ready, see conftest.py


def wait_until(page: Page, condition, what: str = "condition") -> None:
    """Wait for something only Python can see (a request that arrived, a file on the server)."""
    deadline = time.monotonic() + 30
    while not condition():
        assert time.monotonic() < deadline, f"timed out waiting for {what}"
        page.wait_for_timeout(50)  # also lets Playwright deliver events and route handlers


def _check_name(name: str) -> None:
    assert len(name) <= 20, f"test username {name!r} has {len(name)} chars, the backend allows 20"


def register_api(page: Page, name: str, pw: str = "pass1234pass") -> None:
    _check_name(name)
    response = page.request.post("/api/register", data={"username": name, "password": pw})
    assert response.ok, response.text()


def register(page: Page, name: str, pw: str = "pass1234pass", *, via_ui: bool = False) -> None:
    if via_ui:
        _check_name(name)
        _goto_home(page)
        page.click("#mode")  # switch "Sign in" -> "Sign up"
        page.fill("#u", name)
        page.fill("#p", pw)
        page.click("#go")
    else:
        register_api(page, name, pw)
        _goto_home(page)
    _wait_app(page)


def login(page: Page, name: str, pw: str = "pass1234pass") -> None:
    _check_name(name)
    _goto_home(page)
    page.fill("#u", name)
    page.fill("#p", pw)
    page.click("#go")
    _wait_app(page)


def _wait_app(page: Page) -> None:
    expect(page.locator("#app")).to_be_visible()
    # the first sidebar paint pushes the lower sections down: a hover before it misses its row
    page.wait_for_function("document.querySelector('#own').childElementCount > 0")


def hover_click(host: Locator, target: Locator) -> None:
    """Click a hover-revealed row action. A sidebar repaint can shift the row out from under the mouse, so hover until it shows."""
    for _ in range(50):
        host.hover()
        if target.is_visible():
            break
        host.page.wait_for_timeout(100)
    target.click()


_STILL = """([sel, n]) => {
  const el = document.querySelector(sel), app = window.__pvIdle ? window : window.opener  // the pop-out preview belongs to the main window
  if (el.id === 'preview' && !app.__pvIdle()) return false
  const c = n && el.querySelector('.pvPage[data-page="' + n + '"][data-done] canvas')
  if (n && !(c && app.__pvClickReady(c))) return false
  const r = (c || el).getBoundingClientRect(), key = [el.scrollTop, r.x, r.y, r.width, r.height].join()
  const still = key === window.__still
  window.__still = key
  return still && { x: r.x, y: r.y, width: r.width, height: r.height }
}"""

_CENTER = """([n, fy]) => {
  const pv = document.getElementById('preview'), s = pv.querySelector('.pvPage[data-page="' + n + '"]')
  const sr = s.getBoundingClientRect(), pr = pv.getBoundingClientRect()
  pv.scrollTop += sr.top - pr.top + sr.height * fy - pv.clientHeight / 2
}"""


def still(page: Page, sel: str = "#preview", n: int = 0, timeout: int = 60_000):
    """Wait until a scroll container held still for one poll; returns the box.

    The preview also waits for its compiles to finish (a re-render resets the text index and links under the
    mouse) and, with n, for page n to map clicks.
    """
    page.evaluate("() => { window.__still = '' }")
    return page.wait_for_function(_STILL, arg=[sel, n], polling=100, timeout=timeout).json_value()


def preview_click(page: Page, n: int, fx: float, fy: float, *, center: bool = True, timeout: int = 60_000) -> None:
    """Click page n of the preview at a fraction of its canvas and wait until the click sync has run.

    Fixed sleeps were either too short on a loaded runner or wasted time: this waits for a running jump to
    end, the page's text index (an earlier click is ignored) and the app's click counter instead.
    """
    if center:
        still(page, timeout=timeout)  # a jump still gliding would carry the page away again
        page.evaluate(_CENTER, [n, fy])
    box = still(page, n=n, timeout=timeout)
    clicks = page.evaluate("() => window.__pvClicks || 0")
    page.mouse.click(box["x"] + box["width"] * fx, box["y"] + box["height"] * fy)
    page.wait_for_function("n => (window.__pvClicks || 0) > n", arg=clicks)


def full_sidebar(page: Page) -> None:
    """An open project shows its own panel instead of the full sidebar; the rail's projects icon brings the full one back."""
    if page.evaluate("document.body.classList.contains('noside')"):
        page.click('.sbRail [data-rail="docs"]')
    expect(page.locator("#side .sbPanel")).to_be_visible()


def modules_panel(page: Page) -> None:
    """Open the Modules rail panel on desktop (or the drawer on mobile)."""
    if page.locator('.sbRail [data-rail="modules"]').is_visible():
        page.click('.sbRail [data-rail="modules"]')
    else:
        full_sidebar(page)
    expect(page.locator("#modSide")).to_be_visible()


def trash_panel(page: Page) -> None:
    """Open the Trash rail panel on desktop (or the drawer on mobile)."""
    if page.locator('.sbRail [data-rail="trash"]').is_visible():
        page.click('.sbRail [data-rail="trash"]')
    else:
        full_sidebar(page)
    expect(page.locator("#trashSide")).to_be_visible()


def expand_project(page: Page, title: str) -> None:
    """Expand a folded project row in the full sidebar so its nested files/folders are visible."""
    full_sidebar(page)
    fold = page.locator("#nav .fhd.project").filter(has=page.locator("b", has_text=title)).first.locator("button.fold")
    expect(fold).to_be_visible()
    if fold.get_attribute("aria-expanded") == "false":
        fold.click()
        expect(fold).to_have_attribute("aria-expanded", "true")


def open_project(page: Page, title: str) -> None:
    """Open a project from the full sidebar (clicking its name opens its document and project panel)."""
    full_sidebar(page)
    page.locator("#nav .fhd.project b", has_text=title).first.click()
    if page.evaluate("() => !matchMedia('(max-width:720px)').matches"):
        expect(page.locator("#wsHead .fhd.project")).to_contain_text(title)  # opening ends by switching the sidebar


def open_settings(page: Page):
    """Open the Settings dialog via the rail account menu on desktop (or the drawer user box on mobile)."""
    if page.locator("#railAv").is_visible():
        page.click("#railAv")
        page.locator('#menu[data-name="rail-account"] button').first.click()
    else:
        page.click("#who")
    pop = page.locator("#setPop")
    expect(pop).to_be_visible()
    return pop


def create_doc(page: Page, title: str = "New document", *, wait_panel: bool = True) -> None:
    full_sidebar(page)
    page.click("#new")
    expect(page.locator("#mHead")).to_have_text("New project")
    page.fill("#mInp", title)
    page.click("#mYes")
    expect(page.locator("#title")).to_have_text(title)
    expect(page.locator("#cm .cm-content")).to_be_visible()
    expect(page.locator("#cm .cm-content")).to_have_attribute("contenteditable", "true")
    if wait_panel and page.evaluate("() => !matchMedia('(max-width:720px)').matches"):
        expect(page.locator("#wsHead .fhd.project")).to_contain_text(title)


def wait_doc_sync(page: Page, timeout: int = 15_000) -> None:
    """Wait for the first live sync before replacing a document's source.

    The editor opens empty and fills from the WebSocket. Replacing the text in
    that window makes Yjs merge two full texts (an insert at position 0 vs. the
    server state), which showed up as corrupted source on a loaded runner
    ("#pgebreak()"). Offline tests skip the wait: nothing will arrive there.
    """
    if page.evaluate("() => navigator.onLine === false"):
        return
    page.wait_for_function("window.__docSynced === true", timeout=timeout)


def put_source(page: Page, text: str) -> None:
    """Replace the whole source in one edit once the live connection stands.

    Typing hundreds of characters one by one races the first server sync of a
    freshly opened document on a busy runner: a remote update can land between
    two keystrokes and one of them vanishes ("=Omega", "#pgebreak()"). The
    fixtures of the sync tests are measured against the exact source, so they
    insert it atomically.
    """
    wait_doc_sync(page)
    page.click("#cm .cm-content")
    page.keyboard.press("ControlOrMeta+A")
    assert page.evaluate("(t) => document.execCommand('insertText', false, t)", text)


type_source = put_source


def open_private_copy(page: Page, name: str) -> None:
    source = page.locator('#cm .cm-content').inner_text()
    response = page.request.post('/api/templates', data={'name': name, 'content': source})
    assert response.ok, response.text()
    modules_panel(page)
    row = page.locator('#tpls .doc').filter(has_text=name)
    expect(row).to_have_count(1)
    expect(row).to_be_visible()
    row.locator('.t').click()
    expect(page.locator('#title')).to_have_text(name)


def put_file(request, project: str, path: str, data, version: str = ""):
    """Create a project file (or overwrite it with its current version) through the raw PUT route."""
    body = data.encode() if isinstance(data, str) else data
    return request.put(f"/api/projects/{project}/files/{path}" + (f"?version={version}" if version else ""), data=body)


def file_paths(request, project: str) -> list[str]:
    return [f["path"] for f in request.get(f"/api/projects/{project}/files", max_retries=1).json()["files"]]


def file_text(request, project: str, path: str) -> str:
    response = request.get(f"/api/projects/{project}/files/{path}")
    assert response.ok, response.text()
    return response.text()


def doc_project(request, doc_id: str) -> str:
    return request.get(f"/api/docs/{doc_id}").json()["project_id"]


@contextmanager
def cite_server(data: Path) -> Iterator[str]:
    """A server of its own for a test module: catalogue requests start on the server, and tests must not reach the real ones."""
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
    env = {**os.environ, "DATA_DIR": str(data), "REGISTRATION": "open", "RATE_REGISTER_PER_HOUR": "1000", "RATE_CITE_PER_MIN": "1000"}
    url = f"http://127.0.0.1:{port}"
    with open(data / "server.log", "wb") as log:
        proc = subprocess.Popen([sys.executable, str(Path(__file__).with_name("cite_server.py")), str(port), "stress" if os.environ.get("E2E_STRESS") == "1" else ""],
                                cwd=Path(__file__).resolve().parents[1], env=env, stdout=log, stderr=subprocess.STDOUT)
        try:
            deadline = time.monotonic() + 60
            while True:
                try:
                    urllib.request.urlopen(url + "/healthz", timeout=1).close()
                    break
                except OSError:
                    assert time.monotonic() < deadline, (data / "server.log").read_text(errors="replace")[-2000:]
                    with suppress(subprocess.TimeoutExpired):  # try again, or stop at once when the server gave up
                        pytest.fail(f"server exited with {proc.wait(0.2)}: " + (data / "server.log").read_text(errors="replace")[-2000:])
            yield url
        finally:
            proc.terminate()
            proc.wait(timeout=10)
