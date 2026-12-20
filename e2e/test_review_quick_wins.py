"""Small client fixes from the product review: search hint, mention list, share error, compare label, tab name."""
import httpx
from playwright.sync_api import expect

from e2e.helpers import full_sidebar, put_source, register_api


def _open_doc(page, name, content="= Intro\n\nSome needletexte here.\n"):
    register_api(page, name)
    created = page.request.post("/api/docs/create", data={"title": "Alpha doc", "content": content}).json()
    doc = next(d for d in page.request.get("/api/docs").json()["own"] if d["id"] == created["id"])
    page.goto("/")
    page.wait_for_function("window.__booted === true")
    page.locator("#nav .fhd.project b", has_text="Alpha doc").first.click()
    expect(page.locator("#title")).to_have_text("Alpha doc")
    expect(page.locator("#wsTxt")).to_contain_text("Live")
    return doc["id"], doc["project_id"]


def test_empty_search_offers_content_search(page):
    _open_doc(page, "qw_search")
    full_sidebar(page)
    page.click("#qFilter")  # content search is on by default: turn it off first
    page.locator('#searchFilters [data-sf="content"]').click()
    page.keyboard.press("Escape")
    page.fill("#q", "needletexte")
    expect(page.locator("#searchEmpty")).to_be_visible()
    hint = page.locator("#searchInContent")
    expect(hint).to_be_visible()
    hint.click()
    expect(page.locator("#own .doc", has_text="Alpha doc")).to_be_visible()
    page.fill("#q", "nothing-anywhere")
    expect(page.locator("#searchEmpty")).to_be_visible()
    expect(hint).to_be_hidden()  # content search already on: nothing left to offer


def test_mention_list_is_not_clipped_and_keyboard_picks(page):
    assert page.request.post("/api/register", data={"username": "qw_bob", "password": "pass1234pass"}).ok
    _, pid = _open_doc(page, "qw_alice")
    assert page.request.post(f"/api/projects/{pid}/members", data={"username": "qw_bob", "role": "reviewer"}).ok
    page.reload()
    page.wait_for_function("window.__booted === true")
    expect(page.locator("#title")).to_have_text("Alpha doc")
    expect(page.locator("#wsTxt")).to_contain_text("Live")
    page.click("#cm .cm-content")
    page.click("#cNew")
    inp = page.locator("#popNew")
    expect(inp).to_be_focused()
    inp.press_sequentially("hi @qw")
    box = page.locator(".mbox")
    expect(box).to_be_visible()
    assert box.evaluate("""b => {
      const r = b.getBoundingClientRect(), hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
      return r.bottom <= innerHeight && b.contains(hit)
    }""")  # fully on screen, not cut off by the scrolling comment popover
    expect(box.locator("button.on")).to_have_text("@qw_bob")
    inp.press("Enter")
    expect(box).to_have_count(0)
    expect(inp.locator(".mentionChip.is-user")).to_have_text("@qw_bob")
    assert inp.evaluate("n => n.value") == "hi @qw_bob "  # Enter picked the name instead of sending the comment


def test_agent_mention_only_offers_own_agent(page):
    assert page.request.post("/api/register", data={"username": "qw_peer", "password": "pass1234pass"}).ok
    assert page.request.post("/api/keys", data={"name": "internal", "agent_name": "Math helper"}).ok
    _, pid = _open_doc(page, "qw_owner")
    assert page.request.post(f"/api/projects/{pid}/members", data={"username": "qw_peer", "role": "reviewer"}).ok
    assert page.request.post("/api/keys", data={"name": "other", "agent_name": "Math helper"}).ok
    page.click("#shareBtn")
    expect(page.locator("#shares .shareAgent .who")).to_have_text(["Math helper · Agent of qw_owner", "Math helper · Agent of qw_peer"])
    page.keyboard.press("Escape")
    page.click("#cm .cm-content")
    page.click("#cNew")
    inp = page.locator("#popNew")
    inp.press_sequentially("@Math")
    expect(page.locator(".mbox button")).to_have_count(1)
    inp.press("Enter")
    chip = inp.locator(".mentionChip.is-agent")
    expect(chip.locator(".mentionName")).to_have_text("Math helper")
    expect(chip.locator("svg")).to_have_count(1)
    assert inp.evaluate("n => n.value") == "@[Math helper](qw_owner) "


def test_agent_mention_space_converts_to_chip_and_agent_avatar_stays_distinct(page, base_url):
    _open_doc(page, "qw_agent_ui")
    expect(page.locator("#login")).to_have_count(0)  # login DOM removed after sign-in so autofill cannot leak
    key = page.request.post("/api/keys", data={"name": "claude", "agent_name": "claude"}).json()
    page.reload()
    expect(page.locator("#wsTxt")).to_have_text("Live")
    page.click("#cm .cm-content")
    page.click("#cNew")
    inp = page.locator("#popNew")
    assert inp.evaluate("n => n.value") == ""
    inp.press_sequentially("@claude ")
    chip = inp.locator(".mentionChip.is-agent")
    expect(chip.locator(".mentionName")).to_have_text("claude")
    expect(chip.locator("svg")).to_have_count(1)
    assert inp.evaluate("n => n.value") == "@[claude](qw_agent_ui) "
    inp.press_sequentially("check this")
    inp.press("Enter")
    # Rendered comment list and card show the clean chip instead of raw @[...](...) syntax
    page.click("#cBadge")
    expect(page.locator("#commentsPop .cRow .mentionChip.is-agent .mentionName")).to_have_text("claude")
    page.locator("#commentsPop .cRow").filter(has_text="check this").click()
    card = page.locator("#pop")
    expect(card.locator(".tx .mentionChip.is-agent .mentionName")).to_have_text("claude")
    expect(card.locator(".tx")).not_to_contain_text("@[claude]")
    # Mentioning own agent does not notify the human owner
    assert page.request.get("/api/notifications").json()["items"] == []
    # Agent's own comment (via MCP) renders the bot icon avatar rather than the human owner's profile image
    with httpx.Client(
        base_url=base_url,
        timeout=15,  # same deadline as the browser actions, including the first streamed MCP tool call
        headers={"Authorization": f"Bearer {key['key']}", "Accept": "application/json, text/event-stream"},
    ) as agent_req:
        init = agent_req.post("/mcp", json={"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {
            "protocolVersion": "2025-03-26", "capabilities": {}, "clientInfo": {"name": "e2e", "version": "1"},
        }})
        assert init.is_success
        sid = init.headers.get("mcp-session-id", "")
        hdr = {"mcp-session-id": sid} if sid else {}
        res = agent_req.post("/mcp", headers=hdr, json={"jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": {
            "name": "comment", "arguments": {"path": "/Alpha doc/Alpha doc", "line": 1, "text": "Agent reply"},
        }})
        assert res.is_success and '"id":' in res.text
    page.click("#cBadge")
    expect(page.locator("#commentsPop .cRow").filter(has_text="Agent reply")).to_be_visible()
    page.locator("#commentsPop .cRow").filter(has_text="Agent reply").click()
    expect(page.locator("#pop .av.agentAv svg")).to_have_count(1)
    expect(page.locator("#pop .av.agentAv img")).to_have_count(0)


def test_share_with_unknown_user_explains_the_failure(page):
    _open_doc(page, "qw_share")
    page.click("#shareBtn")
    page.fill("#sharePop input", "nobody_here")
    page.keyboard.press("Enter")
    expect(page.locator("#toast")).to_contain_text("Could not add this user. Check the username.")


def test_error_list_shows_each_position_once(page):
    _open_doc(page, "qw_errors")
    put_source(page, "= Title\n#let x = (\n")
    expect(page.locator("#eBadge")).to_be_visible(timeout=30_000)
    page.click("#eBadge")
    row = page.locator("#pop .er").first
    expect(row.locator(".ln")).to_contain_text("Line")
    expect(row.locator(".em")).not_to_contain_text("· line")


def test_same_line_errors_share_a_row_without_hiding_the_second_message(page):
    _open_doc(page, "qw_two_errors")
    put_source(page, "#let = 1; #let x = ;")
    mark = page.locator("#cm .cm-errMark").first
    expect(mark).to_be_visible(timeout=30_000)
    message = mark.get_attribute("data-err") or ""
    assert "expected pattern" in message and "expected expression" in message
    expect(page.locator("#eBadge")).to_have_text("1 error")
    expect(page.locator("#tabs .on .te")).to_have_text("1")
    page.click("#eBadge")
    expect(page.locator("#pop .er")).to_have_count(1)


def test_unclosed_call_does_not_mark_subsequent_markup(page):
    _open_doc(page, "qw_cascade")
    lines = page.locator("#cm .cm-errLine")
    badge = page.locator("#eBadge")
    tab = page.locator("#tabs .on .te")
    put_source(page, '#ref(<que\n// note\n\n#include "a.typ"\n#bibliography("b.bib")')
    expect(badge).to_have_text("1 error", timeout=30_000)
    expect(tab).to_have_text("1")
    expect(lines).to_have_text(["#ref(<que"])
    # The bundled syntax linter used to overwrite the compiler's ranges after 750 ms.
    page.wait_for_timeout(1000)
    expect(page.locator("#cm .cm-line:not(.cm-errLine) :is(.cm-lintRange-error, .cm-lintPoint-error)")).to_have_count(0)
    expect(lines.locator(".cm-lintRange-error").first).to_be_visible()
    expect(lines).not_to_have_css("box-shadow", "none")
    page.keyboard.press("Control+Home")
    page.keyboard.press("End")
    page.keyboard.press("Enter")
    page.wait_for_function("window.__pvIdle()")
    expect(lines).to_have_text(["#ref(<que"])
    expect(lines.locator(".cm-errMark").first).to_have_attribute("data-line", "1")
    put_source(page, '#ref(form: \n// note\n\n/* Chapter */ #include "a.typ" #bibliography("b.bib")')
    page.wait_for_function("window.__pvIdle()")
    expect(lines).to_have_text(["#ref(form:"])
    expect(badge).to_have_text("1 error")
    expect(tab).to_have_text("1")
    page.keyboard.press("Escape")  # close suggestions at the end of the pasted source
    page.locator("#cm .cm-line").get_by_text("include", exact=True).hover()
    expect(page.locator(".cm-tooltip-hover .typ-hover")).to_contain_text("#include")
    expect(page.locator("body > .typ-hover.err")).not_to_be_visible()
    lines.first.get_by_text("ref", exact=True).hover()
    expect(page.locator("body > .typ-hover.err")).to_be_visible()
    expect(page.locator(".cm-tooltip-hover")).not_to_be_visible()
    put_source(page, '#text(\n\n#align(center)[Title]\n#let = 1;')
    expect(badge).to_have_text("2 errors")
    expect(tab).to_have_text("2")
    expect(lines).to_have_text(["#text(", "#let = 1;"])
    put_source(page, '#{\n#foo()\n}')
    expect(lines).to_have_text(["#foo()"])
    expect(badge).to_have_text("1 error")
    expect(tab).to_have_text("1")
    put_source(page, "= Fixed")
    expect(badge).to_be_hidden()
    expect(tab).to_have_count(0)
    expect(lines).to_have_count(0)


def test_compare_names_the_version_that_is_also_last_viewed(page):
    _open_doc(page, "qw_compare")
    page.click("#histBtn")
    row = page.locator("#histPop .srow").first
    expect(row).to_be_visible()
    row.locator(".histMore").click()
    page.get_by_role("menuitem", name="Compare").click()
    picked = page.locator(".chgSince")
    expect(picked).to_contain_text(",")  # day and time of the version, not only "Last viewed"
    picked.click()
    expect(page.locator('#menu [aria-checked="true"]')).to_be_focused()
    page.keyboard.press("Escape")
    expect(picked).to_be_focused()


def test_deleting_a_comment_closes_its_card_instead_of_jumping_to_a_neighbour(page):
    did, _ = _open_doc(page, "qw_comment_delete", "= Title\n\nOne line with first and second words.\n")
    for quote in ("first", "second"):
        assert page.request.post(f"/api/docs/{did}/comments", data={"anchor": 3, "quote": quote, "anchor_quote": quote, "text": f"note {quote}"}).ok
    page.reload()
    page.wait_for_function("window.__booted === true")
    expect(page.locator("#title")).to_have_text("Alpha doc")
    expect(page.locator("#wsTxt")).to_contain_text("Live")
    page.locator("[data-comment-id]", has_text="second").click()
    card = page.locator("#pop")
    expect(card.locator(".th .tx")).to_have_text("note second")
    card.locator(".th .hd .acts button.danger").click()
    expect(card).to_be_hidden()
    page.locator("[data-comment-id]", has_text="first").click()
    expect(card.locator(".th .tx")).to_have_text("note first")


def test_reload_reopens_the_document_of_this_tab(page, ctx):
    _open_doc(page, "qw_reload")
    page.reload()
    page.wait_for_function("window.__booted === true")
    expect(page.locator("#title")).to_have_text("Alpha doc")
    expect(page.locator("#welcome")).to_be_hidden()

    other = ctx.new_page()  # a new tab starts on the start page
    other.goto("/")
    other.wait_for_function("window.__booted === true")
    expect(other.locator("#welcome")).to_be_visible()
    other.close()

    tab = page.locator("#tabs .tabw").first  # closing the document: a reload stays on the start page
    tab.hover()
    tab.locator("button.tx").click()
    expect(page.locator("#welcome")).to_be_visible()
    page.reload()
    page.wait_for_function("window.__booted === true")
    page.wait_for_timeout(500)
    expect(page.locator("#welcome")).to_be_visible()
