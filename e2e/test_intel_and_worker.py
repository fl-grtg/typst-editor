"""Browser regressions for Typst language intelligence scoping and real worker shadow/cache freshness."""
import re

from helpers import create_doc, doc_project, put_file, register, type_source, wait_doc_sync
from playwright.sync_api import expect


def _open_project(page, name, main_source, files):
    register(page, name)
    did = page.request.post("/api/docs/create", data={"title": "Main", "content": main_source}).json()["id"]
    pid = doc_project(page.request, did)
    for path, content in files.items():
        assert put_file(page.request, pid, path, content).ok
    page.reload()
    page.locator("#nav .fhd.project b", has_text="Main").first.click()
    expect(page.locator("#title")).to_have_text("Main")
    wait_doc_sync(page)
    expect(page.locator("#preview .pvPage[data-done]").first).to_be_visible(timeout=60_000)
    page.wait_for_function("window.__pvIdle && window.__pvIdle()", timeout=30_000)
    return did, pid


def test_module_export_scoping_named_params_and_show_dedup(page):
    _open_project(
        page,
        "intel_exports",
        "= Ready\n",
        {"lib.typ": "#let badge(size: 11pt) = { let hiddenLocal = 3; size }\n"},
    )
    labels = page.locator(".cm-tooltip-autocomplete .cm-completionLabel")

    # 1. `#import "lib.typ": ` must expose ONLY top-level exports, never hiddenLocal
    type_source(page, '#import "lib.typ": ')
    page.keyboard.press("Control+Space")
    expect(labels.filter(has_text=re.compile(r"^badge$"))).to_be_visible()
    expect(labels.filter(has_text=re.compile(r"^hiddenLocal$"))).to_have_count(0)
    page.keyboard.press("Escape")

    # 2. `#badge(si` shows clean signature help `badge(size: 11pt)` (never `size: = 11pt`)
    #    and accepting `size` inserts valid Typst `size: `
    type_source(page, '#import "lib.typ": badge\n#badge(si')
    page.keyboard.press("Control+Space")
    size_opt = labels.filter(has_text=re.compile(r"^size$"))
    expect(size_opt).to_be_visible()
    sig_help = page.locator(".typ-sigHelp")
    expect(sig_help).to_be_visible()
    expect(sig_help).to_contain_text("size: 11pt")
    assert "= 11pt" not in (sig_help.text_content() or "")
    size_opt.first.click()
    expect(page.locator("#cm .cm-content")).to_contain_text("#badge(size: ")

    # 3. `#show hea` must not show duplicate `heading` suggestions
    type_source(page, "#show hea")
    page.keyboard.press("Control+Space")
    heading_exact = labels.filter(has_text=re.compile(r"^heading$"))
    expect(heading_exact).to_have_count(1)
    expect(labels.filter(has_text="heading.where(level: 1)")).to_have_count(1)
    page.keyboard.press("Escape")


def test_package_functions_get_completion_signature_and_hover(page):
    register(page, "intel_package")
    create_doc(page, "Package help")
    wait_doc_sync(page)
    choices = page.locator(".cm-tooltip-autocomplete:not(.cm-tooltip-autocomplete-disabled) li")
    editor = page.locator("#cm .cm-content")
    # The names arrive while the list is already asked for.
    type_source(page, '#import "@preview/shapes:1.2.0": canvas, dr')
    page.keyboard.press("Control+Space")
    choices.filter(has_text=re.compile("^draw")).click()
    expect(editor).to_contain_text("canvas, draw")
    page.keyboard.type("\n#canvas({ import draw: *; circ")
    choice = choices.filter(has_text=re.compile("^circle"))
    expect(choice).to_have_count(1)  # not the built-in circle as well
    expect(choice).to_contain_text("@preview/shapes:1.2.0")
    choice.click()
    expect(editor).to_contain_text("circle()")
    signature = page.locator(".typ-sigHelp")
    expect(signature).to_contain_text("circle(..points, name: none, radius: 1)")
    expect(signature.locator(".sigDetail")).to_contain_text("Center of the circle.")
    page.keyboard.type("(0, 0), rad")
    radius = choices.filter(has_text=re.compile("^radius"))
    expect(radius).to_contain_text("number = 1")
    radius.click()
    expect(editor).to_contain_text("circle((0, 0), radius: )")
    expect(signature.locator(".active")).to_have_text("radius: 1")
    page.keyboard.type("2")
    page.keyboard.press("Escape")
    expect(signature).to_have_count(0)
    name, tip = editor.get_by_text("circle", exact=True), page.locator(".navSymbol")
    for shift in range(20):  # CodeMirror drops a hover whose word is drawn anew under a resting mouse; a hand moves on
        name.hover(position={"x": 2 + shift % 3 * 4, "y": 6})  # first the edge of the word: not the help of the built-in circle
        try:
            expect(tip).to_be_visible(timeout=1500)
            break
        except AssertionError:
            continue
    expect(tip).to_contain_text("circle(..points, name: none)")
    expect(tip).to_contain_text("Draws a circle, see the manual.")
    expect(tip).to_contain_text("<img src=x onerror=alert(1)>")  # package text is never markup
    expect(tip.locator("img")).to_have_count(0)


def test_reachable_labels_scoping_and_conservative_rename(page):
    _did, pid = _open_project(
        page,
        "intel_labels",
        '#set heading(numbering: "1.")\n#include "chapters/ch1.typ"\n= Main <sec:main>\nSee @sec:ch1 and @sec:sub.\n',
        {
            "chapters/ch1.typ": '#include "sub.typ"\n== Chapter One <sec:ch1>\n=== Dup <sec:dup>\n',
            "chapters/sub.typ": "=== Nested Sub <sec:sub>\n",
            "refs.bib": "@book{smith2024, title={Field notes}, author={Smith, Jane}, year={2024}}",
            "template.typ": '#let template(body) = { body; bibliography("refs.bib") }',
            "unrelated.typ": "= Unrelated <sec:unrelated>\nSee @sec:ch1.\n",
        },
    )
    labels = page.locator(".cm-tooltip-autocomplete .cm-completionLabel")

    # `@sec:` offers reachable nested include labels, NEVER unrelated.typ
    page.locator("#cm .cm-content").click()
    page.keyboard.press("Control+End")
    page.keyboard.type("\nRef @sec:")
    page.keyboard.press("Control+Space")
    expect(labels.filter(has_text=re.compile(r"^sec:ch1$"))).to_be_visible()
    expect(labels.filter(has_text=re.compile(r"^sec:sub$"))).to_be_visible()
    expect(labels.filter(has_text=re.compile(r"^sec:unrelated$"))).to_have_count(0)
    page.keyboard.press("Escape")

    # `#ref(<sec:` also scopes strictly to reachable documents
    type_source(page, '#set heading(numbering: "1.")\n#include "chapters/ch1.typ"\n#ref(<sec:')
    page.keyboard.press("Control+Space")
    expect(labels.filter(has_text=re.compile(r"^<sec:ch1>$"))).to_be_visible()
    expect(labels.filter(has_text=re.compile(r"^<sec:sub>$"))).to_be_visible()
    expect(labels.filter(has_text=re.compile(r"^<sec:unrelated>$"))).to_have_count(0)
    page.keyboard.press("Escape")

    # Rename `<sec:ch1>` updates main + chapters/ch1.typ and NEVER modifies unrelated.typ
    type_source(page, '#import "template.typ": template\n#show: template\n#set heading(numbering: "1.")\n'
                '#include "chapters/ch1.typ"\nSee @sec:ch1.\n')
    page.locator("#cm .cm-line").nth(4).get_by_text("sec:ch1").click()
    page.keyboard.press("F2")
    expect(page.locator(".navHit")).to_have_count(2)
    for invalid in ("new.", "new:", "smith2024"):
        page.locator(".navigator").get_by_placeholder("New name").fill(invalid)
        expect(page.locator(".navigator .primary")).to_be_disabled()
    page.locator(".navigator").get_by_placeholder("New name").fill("sec:chapter_one")
    page.locator(".navigator .primary").click()
    expect(page.locator("#cm .cm-content")).to_contain_text("@sec:chapter_one")
    assert "<sec:chapter_one>" in page.request.get(f"/api/projects/{pid}/files/chapters/ch1.typ").text()
    assert "@sec:ch1" in page.request.get(f"/api/projects/{pid}/files/unrelated.typ").text()

    # Ambiguous duplicate label `<sec:dup>` defined in both main + included ch1.typ must refuse rename
    type_source(page, '#set heading(numbering: "1.")\n#include "chapters/ch1.typ"\n= Local Dup <sec:dup>\nSee @sec:dup.\n')
    page.locator("#cm .cm-line").nth(3).get_by_text("sec:dup").click()
    page.keyboard.press("F2")
    expect(page.locator("#toast")).to_contain_text("No matching project definition")
    expect(page.locator(".navigator .navHit")).to_have_count(0)
    assert "<sec:dup>" in page.request.get(f"/api/projects/{pid}/files/chapters/ch1.typ").text()


def test_cached_preview_still_draws_offscreen_pages(page):
    source = "\n#pagebreak()\n".join(f"= Chapter {n}" for n in range(24))
    _open_project(page, "cached_scroll", source, {"part.typ": "A separate tab"})
    page.locator('#wsFiles [data-package-key="file::part.typ"]').click()
    expect(page.locator("#tabs button.tab[aria-selected=true]")).to_have_attribute("title", "/part.typ")
    previous = page.evaluate("window.__pvPerf.last().id")
    page.locator("#tabs .tab", has_text="Main").first.click()
    page.wait_for_function("id => __pvIdle() && __pvPerf.last().id > id && __pvPerf.last().cacheHit", arg=previous)
    slot = page.locator('#preview .pvPage[data-page="16"]')
    expect(slot).not_to_have_attribute("data-done", "1")
    slot.evaluate("el => el.scrollIntoView()")
    expect(slot).to_have_attribute("data-done", "1")


def test_real_worker_delta_shadow_error_recovery_and_doc_switch(page):
    register(page, "worker_freshness")
    did = page.request.post("/api/docs/create", data={"title": "Main", "content": '#include "part.typ"\n'}).json()["id"]
    pid = doc_project(page.request, did)
    assert put_file(page.request, pid, "part.typ", "= Heading\nAlpha v1 marker\n").ok
    did2 = page.request.post(
        f"/api/projects/{pid}/docs",
        data={"title": "Second", "content": "= Doc Two\nUnique second body\n"},
    ).json()["id"]
    assert did2
    page.reload()
    page.locator("#nav .fhd.project b", has_text="Main").first.click()
    page.locator("#wsFiles .doc", has_text="Main").first.click()
    expect(page.locator("#title")).to_have_text("Main")
    wait_doc_sync(page)
    expect(page.locator("#preview .pvPage[data-done]").first).to_be_visible(timeout=60_000)
    # Wait until preview text layer contains Alpha v1
    page.wait_for_function("() => (window.__pvText && window.__pvText()).includes('Alpha v1')", timeout=30_000)

    # Edit included file via tab -> triggers real worker deltaFiles update (without full resetShadow)
    page.locator('#wsFiles [data-package-key="file::part.typ"]').click()
    expect(page.locator("#tabs button.tab[aria-selected=true]")).to_have_attribute("title", "/part.typ")
    type_source(page, "= Heading\nAlpha v2 delta\n")
    page.wait_for_function("() => (window.__pvText && window.__pvText()).includes('Alpha v2 delta')", timeout=30_000)
    # Confirm perf profiler recorded real worker renders and used incremental/delta shadow update
    perf = page.evaluate("() => window.__pvPerf && ({ summary: window.__pvPerf.summary(), history: window.__pvPerf.history() })")
    assert perf and perf["summary"]["count"] >= 2
    assert any(r.get("delta") for r in perf["history"]), f"Expected delta=True in {perf['history']}"

    # Switch back to main tab, inject a compile error, then recover cleanly
    page.locator("#tabs .tab", has_text="Main").first.click()
    expect(page.locator("#title")).to_have_text("Main")
    type_source(page, '#include "part.typ"\n#unknown_broken_fn_xyz()\n')
    expect(page.locator("#eBadge")).to_be_visible()
    type_source(page, '#include "part.typ"\nRecovered v3 ok\n')
    page.wait_for_function("() => (window.__pvText && window.__pvText()).includes('Recovered v3 ok')", timeout=30_000)

    # Delete part.typ on server (using its current version) and verify clean full remap after file removal
    files_meta = page.request.get(f"/api/projects/{pid}/files").json()["files"]
    part_ver = next(f["version"] for f in files_meta if f["path"] == "part.typ")
    del_resp = page.request.delete(f"/api/projects/{pid}/files/part.typ", params={"version": part_ver})
    assert del_resp.ok, del_resp.text()
    type_source(page, "= After Delete\nRemoved part ok\n")
    page.wait_for_function("() => (window.__pvText && window.__pvText()).includes('Removed part ok')", timeout=30_000)

    # Switch directly (no reload!) to Second document in the same project -> fresh worker shadow remap
    page.locator("#wsFiles .doc", has_text="Second").first.click()
    expect(page.locator("#title")).to_have_text("Second")
    wait_doc_sync(page)
    page.wait_for_function("() => (window.__pvText && window.__pvText()).includes('Unique second body')", timeout=30_000)
