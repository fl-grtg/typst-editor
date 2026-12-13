import base64
from concurrent.futures import ThreadPoolExecutor

import httpx
import jwt
from conftest import register_user
from cryptography.hazmat.primitives.asymmetric import ec

from backend.services import notifications, web_push

URL = "/api/notifications/push"
ENDPOINT = "https://fcm.googleapis.com/fcm/send/test"


def test_push_is_per_session_and_only_for_new_items(c, monkeypatch):
    register_user(c, "alice")
    status = c.get(URL).json()
    assert not status["endpoint"]
    assert c.put(URL, json={"endpoint": "https://example.org/other"}).status_code == 400
    assert c.put(URL, json={"endpoint": ENDPOINT}).is_success
    sent = []
    monkeypatch.setattr(web_push._pool, "submit", lambda fn, *args: fn(*args))

    def send(endpoint, **kwargs):
        sent.append((endpoint, kwargs))
        return httpx.Response(201)

    monkeypatch.setattr(web_push.httpx, "post", send)
    with ThreadPoolExecutor(max_workers=4) as pool:
        ids = list(pool.map(lambda _: notifications.create_notification("alice", "changes", "", "private", coalesce=True), range(4)))
    assert len(set(ids)) == 1
    (endpoint, options), = sent
    assert endpoint == ENDPOINT and not options.get("content")
    token, public = options["headers"]["Authorization"].removeprefix("vapid t=").split(", k=")
    assert public == status["key"]
    key = ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), base64.urlsafe_b64decode(public + "="))
    jwt.decode(token, key, algorithms=["ES256"], audience="https://fcm.googleapis.com")
    assert c.delete(URL).is_success
    notifications.create_notification("alice", "comment", "", "private")
    assert len(sent) == 1
    queued = []
    monkeypatch.setattr(web_push._pool, "submit", lambda fn, *args: queued.append((fn, args)))
    assert c.put(URL, json={"endpoint": "https://wns2-pn1p.notify.windows.com/w/?token=test"}).is_success
    notifications.create_notification("alice", "comment", "", "queued")
    assert c.post("/api/logout").is_success
    notifications.create_notification("alice", "comment", "", "private")
    (job, args), = queued
    job(*args)
    assert len(sent) == 1


def test_expired_subscription_does_not_break_inbox(c, monkeypatch):
    register_user(c, "alice")
    c.get(URL)
    assert c.put(URL, json={"endpoint": ENDPOINT}).is_success
    monkeypatch.setattr(web_push._pool, "submit", lambda fn, *args: fn(*args))
    monkeypatch.setattr(web_push.httpx, "post", lambda *args, **kwargs: httpx.Response(410))
    notifications.create_notification("alice", "mention", "", "test")
    assert not c.get(URL).json()["endpoint"]
    assert c.get("/api/notifications").json()["unread"] == 1
