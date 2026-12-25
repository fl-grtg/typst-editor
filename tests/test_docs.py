from conftest import make_doc, register_user

from backend.constants import MAX_TXT


def test_register_creates_tutorial(c):
    register_user(c, "alice")
    own = c.get("/api/docs").json()["own"]
    tut = [d for d in own if d["title"] == "Tutorial"]
    assert len(tut) == 1
    body = c.get(f"/api/docs/{tut[0]['id']}").json()
    assert "Example Paper" in body["content"]
    assert body["project_id"]
    assert body["project_id"] in [p["id"] for p in c.get("/api/projects").json()["projects"]]


def test_create_save_rename(c):
    register_user(c, "alice")
    did = make_doc(c, "A")
    assert c.post(f"/api/docs/{did}/save", json={"content": "neu"}).status_code == 200
    assert c.get(f"/api/docs/{did}").json()["content"] == "neu"
    assert c.post(f"/api/docs/{did}/rename", json={"title": "B"}).status_code == 200
    assert c.get(f"/api/docs/{did}").json()["title"] == "B"


def test_equal_titles_create_separate_projects(c):
    register_user(c, "alice")
    first = make_doc(c, "Gleich")
    r = c.post("/api/docs/create", json={"title": "Gleich"})
    assert r.status_code == 200
    assert c.get(f"/api/docs/{first}").json()["project_id"] != c.get(f"/api/docs/{r.json()['id']}").json()["project_id"]


def test_duplicate_trash_restore(c):
    register_user(c, "alice")
    did = make_doc(c, "Orig")
    nid = c.post(f"/api/docs/{did}/duplicate").json()["id"]
    assert nid != did
    assert c.delete(f"/api/docs/{did}").json()["trashed"] is True
    assert c.post(f"/api/docs/{did}/restore").status_code == 200
    assert c.get(f"/api/docs/{did}").status_code == 200


def test_save_over_limit_400(c):
    register_user(c, "alice")
    did = make_doc(c, "Gross")
    r = c.post(f"/api/docs/{did}/save", json={"content": "x" * (MAX_TXT + 1)})
    assert r.status_code == 400
