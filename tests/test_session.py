from datetime import UTC, datetime, timedelta

from conftest import register_user, set_cookie

from backend import auth, db


def _expire(token):
    con = db.connect()
    try:
        past = (datetime.now(UTC) - timedelta(seconds=1)).isoformat()
        con.execute("UPDATE sessions SET expires=? WHERE token_hash=?", (past, auth.sha(token)))
        con.commit()
    finally:
        con.close()


def test_expired_session_401(c):
    register_user(c, "alice")
    _expire(c.cookies.get(auth.COOKIE))
    assert c.get("/api/me").status_code == 401


def test_logout_401(c):
    register_user(c, "alice")
    assert c.get("/api/me").status_code == 200
    c.post("/api/logout")
    assert c.get("/api/me").status_code == 401


def test_device_names_belong_to_the_session_owner(c):
    register_user(c, "alice")
    alice = c.cookies.get(auth.COOKIE)
    sid = c.get("/api/sessions").json()["sessions"][0]["id"]
    url = f"/api/sessions/{sid}"
    assert c.patch(url, json={"name": "  Home laptop  "}).json() == {"name": "Home laptop"}
    assert c.patch(url, json={"name": "x" * 65}).status_code == 400
    register_user(c, "bob")
    assert c.patch(url, json={"name": "Other"}).status_code == 404
    assert c.get("/api/sessions").json()["sessions"][0]["name"] == ""
    set_cookie(c, auth.COOKIE, alice)
    assert c.get("/api/sessions").json()["sessions"][0]["name"] == "Home laptop"
    assert c.patch(url, json={"name": ""}).json() == {"name": ""}


def test_password_change_kills_other_sessions(c):
    register_user(c, "alice")
    sid = c.get("/api/sessions").json()["sessions"][0]["id"]
    assert c.patch(f"/api/sessions/{sid}", json={"name": "Laptop"}).status_code == 200
    # Leave this session as the oldest at the cap, so rotation evicts it.
    other = auth.mint("alice")
    for _ in range(18):
        auth.mint("alice")
    assert auth.verify_session(other) == "alice"
    assert c.post("/api/me/password", json={"old": "pass1234", "new": "neu12345"}).status_code == 200
    assert c.get("/api/me").status_code == 200
    (current,) = c.get("/api/sessions").json()["sessions"]
    assert current["current"] and current["id"] != sid and current["name"] == "Laptop"
    set_cookie(c, auth.COOKIE, other)
    assert c.get("/api/me").status_code == 401
