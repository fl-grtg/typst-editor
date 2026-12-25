"""API key role is editable in place; the secret survives the switch."""
import pytest
from helpers import open_settings, register
from playwright.sync_api import expect


def _open_api_settings(page):
    register(page, "e2e_key_role")
    pop = open_settings(page)
    pop.locator('.setNavItem[data-category="api"]').click()
    expect(pop.locator(".keyCreateRow")).to_be_visible()
    expect(pop.locator(".sessRow").first).to_be_attached()
    expect(pop.get_by_text("No keys yet.", exact=True)).to_be_visible()
    return pop


def test_api_key_role_switch_in_place(page, base_url):
    pop = _open_api_settings(page)
    row = pop.locator(".keyCreateRow")
    row.locator("input").fill("e2e-role")
    role_pick = row.locator('.keyPick[data-setting-field="keyRole"]')
    role_pick.click()
    page.locator("#menu .lb", has_text="read").click()
    expect(role_pick).to_have_text("read")
    role_pick.click()
    review = page.locator("#menu .lb", has_text="only review")
    expect(review).to_be_visible()
    assert review.evaluate("""el => el.scrollWidth <= el.clientWidth &&
        el.clientHeight <= Math.ceil(parseFloat(getComputedStyle(el).lineHeight))""")
    review.click()
    expect(role_pick).to_have_text("only review")
    row.locator(".keyCreateBtn").click()
    overlay = page.locator("#keySecret")
    expect(overlay).to_be_visible()
    secret = overlay.locator(".keySecretValue").input_value()
    overlay.locator(".keySecretClose").click()
    expect(overlay).to_have_count(0)
    hint = pop.locator("code").last
    expect(hint).to_have_text("tpe_" + secret[4:12] + "...")
    expect(hint).to_have_attribute("title", "tpe_" + secret[4:12] + "…")
    role = pop.locator(".keyRoleSel")
    expect(role).to_have_text("only review")
    role.click()
    expect(page.get_by_role("menuitem", name="only review")).to_be_visible()
    with page.expect_response(lambda r: r.request.method == "PATCH" and "/api/keys/" in r.url) as resp:
        page.get_by_role("menuitem", name="edit", exact=True).click()
    assert resp.value.ok
    expect(role).to_have_text("edit")
    assert page.locator("#keySecret").count() == 0  # no reissue: no new secret overlay
    # the original secret is still valid and now carries the stored role
    keys = page.context.request.get(f"{base_url}/api/keys",
                                   headers={"Authorization": f"Bearer {secret}"})
    assert keys.ok
    assert next(k for k in keys.json()["keys"] if k["name"] == "e2e-role")["role"] == "editor"


def test_git_email_autosaves_independently_of_token(page):
    register(page, "e2e_git_mail")
    pop = open_settings(page)
    pop.locator('.setNavItem[data-category="integrations"]').click()
    email, save = pop.locator("#gitEmail"), pop.locator(".gitForm > button")
    email.fill("incomplete")
    email.press("Enter")
    expect(email).to_have_attribute("aria-invalid", "true")
    expect(save).to_be_disabled()
    with page.expect_response(lambda r: r.request.method == "POST" and r.url.endswith("/api/me/git-email")) as resp:
        email.fill("me@example.org")
    assert resp.value.ok
    expect(save).to_be_disabled()
    assert page.request.get("/api/me").json()["git_email"] == "me@example.org"
    token = pop.locator("#gitToken")
    token.fill("test-token")
    with page.expect_response(lambda r: r.url.endswith("/api/me/git-email")):
        email.fill("")
        email.press("Enter")
    expect(token).to_have_value("test-token")
    assert not page.request.get("/api/me").json()["has_git_token"]
    with page.expect_response(lambda r: r.url.endswith("/api/me/git-token")) as saved:
        token.press("Enter")
    assert saved.value.ok
    expect(token).to_have_value("")
    expect(token).to_be_focused()
    me = page.request.get("/api/me").json()
    assert me["has_git_token"] and me["git_email"] == ""


@pytest.mark.parametrize("field", ["email", "token"])
def test_git_save_does_not_discard_other_field_from_late_load(page, field):
    register(page, "git_late_" + field)
    pending = []
    page.route("**/api/me", lambda route: pending.append(route))
    pop = open_settings(page)
    pop.locator('.setNavItem[data-category="integrations"]').click()
    expect(pop.locator(".sessRow")).to_be_attached()
    expect(pop.locator("#zoteroApiKey")).to_be_visible()
    expect(pop.get_by_text("No keys yet.", exact=True)).to_be_attached()
    email, token = pop.locator("#gitEmail"), pop.locator("#gitToken")
    target = email if field == "email" else token
    target.fill("new@example.org" if field == "email" else "test-token")
    with page.expect_response("**/api/me/git-" + field):
        target.press("Enter")
    for route in pending:
        route.fulfill(json={"git_email": "old@example.org", "has_git_token": field == "email",
                            "storage": {"used": 0, "limit": 100}})
    expect(pop.locator(".storageSummary")).to_be_attached()
    expect(email).to_have_value("new@example.org" if field == "email" else "old@example.org")
    expect(token).to_have_attribute("placeholder", "Saved, not shown")
    expect(pop.locator(".gitForm .vsClear")).to_be_visible()


def test_git_email_errors_follow_language_and_reset_on_close(page):
    register(page, "git_email_draft")
    assert page.request.post("/api/me/git-email", data={"git_email": "saved@example.org"}).ok
    pop = open_settings(page)
    integrations = pop.locator('.setNavItem[data-category="integrations"]')
    integrations.click()
    email, status = pop.locator("#gitEmail"), pop.locator("#gitEmailStatus")
    expect(email).to_have_value("saved@example.org")
    email.fill("incomplete")
    email.press("Enter")
    expect(status).to_have_text("Invalid email address")
    page.evaluate("window.setLang('de')")
    expect(status).to_have_text("Ungültige E-Mail-Adresse")
    page.keyboard.press("Escape")
    expect(pop).to_be_hidden()
    open_settings(page)
    integrations.click()
    expect(email).to_have_value("saved@example.org")
    expect(email).to_have_attribute("aria-invalid", "false")
    email.fill("updated@example.org")
    with page.expect_response("**/api/me/git-email"):
        email.press("Escape")
    assert page.request.get("/api/me").json()["git_email"] == "updated@example.org"


def test_close_preserves_latest_git_email_during_inflight_save(page):
    register(page, "git_mail_pending")
    pending = []
    # Not times=1: Playwright then stops intercepting while the second save starts, and may never report that request.
    page.route("**/api/me/git-email", lambda route: route.continue_() if pending else pending.append(route))
    pop = open_settings(page)
    pop.locator('.setNavItem[data-category="integrations"]').click()
    email = pop.locator("#gitEmail")
    with page.expect_request("**/api/me/git-email"):  # the autosave may come before Enter
        email.fill("first@example.org")
        email.press("Enter")
    email.fill("last@example.org")
    email.press("Escape")
    expect(pop).to_be_hidden()
    with page.expect_response(lambda r: r.url.endswith("/api/me/git-email") and
                              r.request.post_data_json["git_email"] == "last@example.org") as latest:
        pending[0].fulfill(json={"git_email": "first@example.org"})
    assert latest.value.ok
    assert page.request.get("/api/me").json()["git_email"] == "last@example.org"
