"""Inbox bell: mention -> jump to the comment; level "all" -> change screen; watch level via project menu."""
from playwright.sync_api import expect

from e2e.helpers import open_settings, put_file, register


def test_browser_push_is_opt_in_and_can_be_disabled(page):
    register(page, "push_settings")
    # Keep the service worker and application server real; don't contact a push provider.
    page.evaluate("""() => {
      let sub = null
      Object.defineProperty(Notification, 'permission', {value: 'granted'})
      Notification.requestPermission = async () => 'granted'
      PushManager.prototype.getSubscription = async () => sub
      PushManager.prototype.subscribe = async ({ applicationServerKey, userVisibleOnly }) => {
        if (!userVisibleOnly || applicationServerKey.length !== 65) throw Error('invalid push options')
        sub = { endpoint: 'https://fcm.googleapis.com/fcm/send/test', unsubscribe: async () => { sub = null } }
        return sub
      }
    }""")
    pop = open_settings(page)
    pop.locator('button[data-category="notifications"]').click()
    switch = pop.locator('#pushSet')
    expect(pop.locator('#pushHint')).to_contain_text('Get notified')
    expect(switch).to_be_enabled()
    expect(switch).not_to_be_checked()
    switch.click()
    expect(switch).to_be_enabled()
    expect(switch).to_be_checked()
    assert page.request.get('/api/notifications/push').json()['endpoint'].endswith('/test')
    switch.click()
    expect(switch).to_be_enabled()
    expect(switch).not_to_be_checked()
    assert not page.request.get('/api/notifications/push').json()['endpoint']
    page.goto('/?lang=en#inbox')
    expect(page.locator('#inboxPop')).to_be_visible()


def test_push_blocked_in_browser(page):
    register(page, "push_blocked")
    page.evaluate("() => { Object.defineProperty(Notification, 'permission', {value: 'denied'}) }")
    pop = open_settings(page)
    pop.locator('button[data-category="notifications"]').click()
    expect(pop.locator('#pushHint')).to_contain_text("blocked")
    expect(pop.locator('#pushSet')).to_be_disabled()


def test_mention_and_change_notice_in_the_inbox(browser, base_url):
    ctxs = [browser.new_context(base_url=base_url, locale="en-US") for _ in range(2)]
    try:
        alice, bob = (c.new_page() for c in ctxs)
        register(alice, "inbox_alice")
        register(bob, "inbox_bob")
        alice.request.post("/api/docs/create", data={"title": "Shared", "content": "first\nsecond\nthird"})
        doc = alice.request.get("/api/docs").json()["own"][0]
        did, pid = doc["id"], doc["project_id"]
        assert alice.request.post(f"/api/projects/{pid}/members", data={"username": "inbox_bob", "role": "editor"}).ok
        # bob gets a share notice; clear it so the mention assertions below stay focused
        assert bob.request.delete("/api/notifications").ok
        # bob follows everything in this project
        assert bob.request.put(f"/api/projects/{pid}/watch", data={"level": "all"}).ok
        bob.reload()
        bob.wait_for_function("window.__booted === true")
        expect(bob.locator("#inboxBtn")).to_be_visible()
        expect(bob.locator("#inboxN")).to_be_hidden()
        # alice mentions bob in a comment on line 2
        assert alice.request.post(f"/api/docs/{did}/comments", data={"anchor": 2, "text": "please check @inbox_bob"}).ok
        expect(bob.locator("#inboxN")).to_have_text("1")  # live via SSE
        bob.click("#inboxBtn")
        item = bob.locator("#inboxPop .inItem.unread")
        expect(item).to_have_count(1)
        expect(item).to_contain_text("inbox_alice mentioned you")
        item.click()
        expect(bob.locator("#title")).to_have_text("Shared")
        expect(bob.locator("#pop")).to_be_visible()  # the comment card on that line is open
        expect(bob.locator("#pop")).to_contain_text("please check @inbox_bob")
        expect(bob.locator("#inboxN")).to_be_hidden()
        # A real save must reach the bell without a reload or another checkpoint.
        assert put_file(alice.request, pid, "lib.typ", "#let a = 1\nsecond line").ok
        expect(bob.locator("#inboxN")).to_have_text("1")
        bob.click("#inboxBtn")
        bob.locator("#inboxPop .inItem.unread").click()
        expect(bob.locator("#title")).to_have_text("Shared")  # the project is opened behind the dialog
        card = bob.locator(".chgCard")
        expect(card).to_be_visible()
        expect(card.locator(".chgFile", has_text="lib.typ")).to_have_count(1)  # path without project name
        expect(card.locator(".chgLine.add", has_text="second line")).to_have_count(1)
        bob.keyboard.press("Escape")  # closing marks everything as seen
        expect(bob.locator("#inboxN")).to_be_hidden()
        assert bob.request.get(f"/api/projects/{pid}/watch").json()["base"] != ""
    finally:
        for c in ctxs:
            c.close()


def test_watch_level_from_the_bell_on_the_project_row(page):
    register(page, "watch_menu_user")
    page.request.post("/api/docs/create", data={"title": "Doc", "content": "x"})
    pid = page.request.get("/api/docs").json()["own"][0]["project_id"]
    page.reload()
    page.wait_for_function("window.__booted === true")
    head = page.locator("aside .fhd.project", has_text="Doc")
    head.hover()
    head.get_by_role("button", name="Notifications: Comments & suggestions").click()
    box = page.locator("#watchBox")
    expect(box.locator(".wItem[aria-checked=true]")).to_contain_text("Comments & suggestions")
    page.wait_for_timeout(800)

    box.locator(".wItem", has_text="Mentions only").click()  # the menu stays open for further changes
    expect(box).to_be_visible()
    expect(box.locator(".wItem[aria-checked=true]")).to_contain_text("Mentions only")
    assert page.request.get(f"/api/projects/{pid}/watch").json()["level"] == "mentions"

    box.locator(".wItem", has_text="Comments & suggestions").click()  # the middle option stays selectable
    expect(box).to_be_visible()
    expect(box.locator(".wItem[aria-checked=true]")).to_contain_text("Comments & suggestions")
    assert page.request.get(f"/api/projects/{pid}/watch").json()["level"] == "proposals"

    box.locator(".wItem", has_text="Everything").click()
    expect(box).to_be_visible()
    expect(box.locator(".wItem[aria-checked=true]")).to_contain_text("Everything")
    # The PUT lands right after the menu updates; poll instead of racing it.
    level = None
    for _ in range(100):
        level = page.request.get(f"/api/projects/{pid}/watch").json()["level"]
        if level == "all":
            break
        page.wait_for_timeout(100)
    assert level == "all"

    page.locator("main > header .hl").click(position={"x": 4, "y": 4})  # clicking outside still closes it
    expect(box).to_have_count(0)

    page.reload()
    page.wait_for_function("window.__booted === true")
    head = page.locator("aside .fhd.project", has_text="Doc")
    bell = head.get_by_role("button", name="Notifications: Everything")
    expect(bell).to_be_hidden()  # hover-only, even with a non-default level
    head.hover()
    expect(bell).to_be_visible()


def test_inbox_bell_is_visible_without_the_event_stream(page):
    register(page, "bell_no_sse")
    page.route("**/api/events", lambda route: route.abort())
    page.reload()
    page.wait_for_function("window.__booted === true")
    expect(page.locator("#inboxBtn")).to_be_visible()


def test_inbox_follows_the_rail_and_phone_header(page):
    register(page, "inbox_rail")
    bell, pop = page.locator("#inboxBtn"), page.locator("#inboxPop")
    expect(page.locator(".sbRail #inboxBtn + #railAv")).to_be_visible()
    bell.click()
    expect(pop).to_be_in_viewport(ratio=1)
    b, p = bell.bounding_box(), pop.bounding_box()
    assert p["x"] > b["x"] + b["width"]
    assert p["y"] < b["y"]

    page.set_viewport_size({"width": 390, "height": 844})
    expect(page.locator("header #inboxBtn")).to_be_visible()
    expect(pop).to_be_in_viewport(ratio=1)
    b = bell.bounding_box()
    assert pop.bounding_box()["y"] > b["y"] + b["height"]
    bell.click()
    expect(pop).to_be_hidden()

    page.set_viewport_size({"width": 1280, "height": 800})
    expect(page.locator(".sbRail #inboxBtn")).to_be_visible()
