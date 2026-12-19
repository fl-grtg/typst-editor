from conftest import login, make_doc, project_of, put_file, register_user

from backend import db
from backend import main as backend_main
from backend.services import quota


def _upload_and_delete(c, did, name, data):
    pid = project_of(c, did)
    v = put_file(c, pid, name, data).json()["version"]
    assert c.delete(f"/api/projects/{pid}/files/{name}", params={"version": v}).status_code == 200
    return pid


def test_listing_never_shows_an_uncommitted_restore(c, monkeypatch):
    import threading
    from concurrent.futures import ThreadPoolExecutor

    from backend.services.docfiles import store

    register_user(c, "alice")
    did = make_doc(c, "Restore race")
    pid = _upload_and_delete(c, did, "race.txt", b"restored")
    entry = _trash_for(c, "race.txt")[0]
    published, resume = threading.Event(), threading.Event()
    put = store.put

    def publish(*args):
        put(*args)
        published.set()
        assert resume.wait(10)

    monkeypatch.setattr(store, "put", publish)
    with ThreadPoolExecutor(2) as pool:
        restore = pool.submit(c.post, f"/api/trash/{entry['id']}/restore")
        try:
            assert published.wait(10)
            # Bytes are on disk, the row is not committed: the listing reads rows only.
            assert c.get(f"/api/projects/{pid}/files").json()["files"] == []
        finally:
            resume.set()
        response = restore.result(timeout=10)
        assert response.status_code == 200, response.text
    assert c.get(f"/api/projects/{pid}/files").json()["files"][0]["path"] == "race.txt"


def _trash_for(c, title):
    return [t for t in c.get("/api/docs").json()["trash"] if t["title"] == title and t.get("kind") == "file"]


def test_delete_twice_gone(c):
    register_user(c, "alice")
    did = make_doc(c, "Papierkorb")
    assert c.delete(f"/api/docs/{did}").json()["trashed"] is True
    assert c.delete(f"/api/docs/{did}").json()["trashed"] is False
    assert c.get(f"/api/docs/{did}").status_code == 404


def test_trashed_410(c):
    register_user(c, "alice")
    did = make_doc(c, "Papierkorb2")
    c.delete(f"/api/docs/{did}")
    assert c.get(f"/api/docs/{did}").status_code == 410
    assert c.post(f"/api/docs/{did}/save", json={"content": "x"}).status_code == 410


def test_restore(c):
    register_user(c, "alice")
    did = make_doc(c, "Papierkorb3")
    c.delete(f"/api/docs/{did}")
    assert c.post(f"/api/docs/{did}/restore").status_code == 200
    assert c.get(f"/api/docs/{did}").status_code == 200


def test_foreign_restore_403_404(c):
    register_user(c, "alice")
    register_user(c, "bob")
    login(c, "alice")
    did = make_doc(c, "Papierkorb4")
    login(c, "bob")
    assert c.post(f"/api/docs/{did}/restore").status_code == 404  # need_access hides existence


def test_reap_trash_dirs(c):
    register_user(c, "alice")
    keep, gone, both = (c.get(f"/api/docs/{make_doc(c, t)}").json()["project_id"] for t in ("ReapKeep", "ReapGone", "ReapBoth"))
    fdir = backend_main.get_files_dir()
    fdir.mkdir(parents=True, exist_ok=True)
    # Crash before commit: project row exists, live dir missing -> move back.
    live = fdir / keep
    live.mkdir(parents=True, exist_ok=True)
    (live / "a.png").write_bytes(b"data-keep")
    live.rename(fdir / f".trash-{keep}")
    # Crash after commit: no project row -> rmtree.
    live = fdir / gone
    live.mkdir(parents=True, exist_ok=True)
    (live / "b.png").write_bytes(b"data-gone")
    live.rename(fdir / f".trash-{gone}")
    con = db.connect()
    try:
        con.execute("DELETE FROM docs WHERE project_id=?", (gone,))
        con.execute("DELETE FROM projects WHERE id=?", (gone,))
        con.commit()
    finally:
        con.close()
    # Ambiguous: project row and live dir both present -> leave + warn.
    live = fdir / both
    live.mkdir(parents=True, exist_ok=True)
    (live / "live.png").write_bytes(b"live")
    stale = fdir / f".trash-{both}"
    stale.mkdir(parents=True, exist_ok=True)
    (stale / "stale.png").write_bytes(b"stale")

    assert backend_main.reap_trash_dirs() == {"restored": 1, "removed": 1, "skipped": 1}
    assert (fdir / keep / "a.png").read_bytes() == b"data-keep"
    assert not (fdir / f".trash-{keep}").exists()
    assert not (fdir / f".trash-{gone}").exists()
    assert (fdir / both / "live.png").read_bytes() == b"live"
    assert (stale / "stale.png").read_bytes() == b"stale"


def test_drag_to_trash_is_idempotent_and_restorable(c):
    register_user(c, "alice")
    did = make_doc(c, "Drag trash")
    for _ in range(2):
        response = c.post(f"/api/docs/{did}/trash")
        assert response.status_code == 200
        assert response.json() == {"trashed": True}
    assert c.get(f"/api/docs/{did}").status_code == 410
    assert c.post(f"/api/docs/{did}/restore").status_code == 200
    assert c.get(f"/api/docs/{did}").json()["title"] == "Drag trash"


def test_drag_to_trash_cannot_delete_someone_elses_document(c):
    register_user(c, "alice")
    did = make_doc(c, "Private drag")
    register_user(c, "bob")
    assert c.post(f"/api/docs/{did}/trash").status_code == 404
    login(c, "alice")
    assert c.get(f"/api/docs/{did}").status_code == 200


def test_restore_file_quota_neutral_at_cap(c, monkeypatch):
    register_user(c, "alice")
    login(c, "alice")
    did = make_doc(c, "RestoreCap")
    pid = _upload_and_delete(c, did, "big.bin", b"0123456789")
    used = quota.user_bytes("alice")  # includes the 10 bytes parked in trash
    monkeypatch.setattr(quota, "quota_cap", lambda: used)
    entry = _trash_for(c, "big.bin")[0]
    # Restore is quota-neutral: the bytes leave the trash as they land in the tree.
    assert c.post(f"/api/trash/{entry['id']}/restore").status_code == 200, None
    assert c.get(f"/api/projects/{pid}/files/big.bin").content == b"0123456789"


def test_file_trash_outlives_documents_until_the_project_goes(c):
    register_user(c, "alice")
    login(c, "alice")
    did = make_doc(c, "Endgueltig")
    pid = _upload_and_delete(c, did, "note.txt", b"data")
    assert c.delete(f"/api/docs/{did}").json()["trashed"] is True
    assert c.delete(f"/api/docs/{did}").json()["trashed"] is False
    assert _trash_for(c, "note.txt")  # the file belonged to the project, which still exists
    c.post(f"/api/projects/{pid}/docs", json={"title": "Last"})
    assert c.delete(f"/api/projects/{pid}").status_code == 200
    c.delete("/api/trash")
    assert _trash_for(c, "note.txt") == []


def test_restore_after_hard_deleted_project_410(c):
    register_user(c, "alice")
    login(c, "alice")
    did = make_doc(c, "Geist")
    pid = _upload_and_delete(c, did, "ghost.txt", b"x")
    entry = _trash_for(c, "ghost.txt")[0]
    con = db.connect()
    try:
        con.execute("DELETE FROM docs WHERE project_id=?", (pid,))
        con.execute("DELETE FROM projects WHERE id=?", (pid,))
        con.commit()
    finally:
        con.close()
    r = c.post(f"/api/trash/{entry['id']}/restore")
    assert r.status_code == 410, r.text


def test_project_hard_delete_purges_file_trash(c):
    register_user(c, "alice")
    login(c, "alice")
    pid = c.post("/api/projects", json={"title": "Bibliothek"}).json()["id"]
    v = put_file(c, pid, "vals.typ", b"x=1\n").json()["version"]
    assert c.delete(f"/api/projects/{pid}/files/vals.typ", params={"version": v}).status_code == 200
    assert _trash_for(c, "vals.typ")
    # no documents ever existed: the project hard-deletes with its files,
    # so the archived copy could never land anywhere again
    assert c.delete(f"/api/projects/{pid}").json()["ok"] is True
    assert _trash_for(c, "vals.typ") == []


def test_empty_trash_removes_twelve_documents_and_mixed_entries_in_one_request(c, monkeypatch):
    from backend import deps
    from backend.services import trash

    register_user(c, "bob")
    foreign = make_doc(c, "Bob trash")
    register_user(c, "alice")
    keep = make_doc(c, "Keep active")
    documents = [make_doc(c, f"Trash {i}") for i in range(12)]
    keep_pid, gone = project_of(c, keep), project_of(c, documents[0])
    with db.tx() as con:
        for document in documents + [foreign]:
            con.execute("UPDATE docs SET trashed=1 WHERE id=?", (document,))
        for i in range(12):
            trash.archive(con, "alice", ["personal", "file"][i % 2], f"trash{i}.typ", b"old", project_id=keep_pid)
        foreign_entry = trash.archive(con, "bob", "personal", "foreign.typ", b"keep")
    with db.tx() as con:
        con.execute("UPDATE projects SET archived=1 WHERE id=?", (gone,))
    folder = deps.get_files_dir() / gone
    folder.mkdir(parents=True, exist_ok=True)
    (folder / "image.png").write_bytes(b"image")
    scopes = []
    limited = deps.limited

    def counted(req, scope, key=""):
        scopes.append(scope)
        return limited(req, scope, key)

    monkeypatch.setattr(deps, "limited", counted)
    response = c.delete("/api/trash")
    assert response.status_code == 200, response.text
    assert set(response.json()["documents"]) == set(documents)
    assert scopes == ["delete"]
    assert not folder.exists()
    with db.tx() as con:
        assert con.execute("SELECT COUNT(*) FROM docs WHERE owner='alice' AND trashed=1").fetchone()[0] == 0
        assert con.execute("SELECT COUNT(*) FROM trash_entries WHERE owner='alice'").fetchone()[0] == 0
        assert con.execute("SELECT trashed FROM docs WHERE id=?", (keep,)).fetchone()[0] == 0
        assert con.execute("SELECT trashed FROM docs WHERE id=?", (foreign,)).fetchone()[0] == 1
        assert con.execute("SELECT id FROM trash_entries WHERE id=?", (foreign_entry,)).fetchone()
    assert c.delete("/api/trash").json() == {"documents": []}


def test_file_restore_with_stale_checkpoint_does_not_deadlock(c):
    import threading

    register_user(c, "alice")
    did = c.post("/api/docs/create", json={"title": "Restore deadlock", "content": "x"}).json()["id"]
    pid = _upload_and_delete(c, did, "pic.png", b"png")
    entry = _trash_for(c, "pic.png")[0]
    con = db.connect()
    try:
        con.execute("UPDATE project_snapshots SET created_at='2020-01-01T00:00:00+00:00' WHERE project_id=?", (pid,))
        con.commit()
    finally:
        con.close()
    out = {}

    def worker():
        out["r"] = c.post(f"/api/trash/{entry['id']}/restore")

    t = threading.Thread(target=worker, daemon=True)
    t.start()
    t.join(5)
    assert not t.is_alive(), "trash restore deadlocked on its own files lock"
    assert out["r"].status_code == 200, out["r"].text
    assert c.get(f"/api/projects/{pid}/files/pic.png").content == b"png"


def test_trash_preview_reads_trashed_doc_and_module_owner_only(c):
    register_user(c, "bob")
    register_user(c, "alice")
    did = c.post("/api/docs/create", json={"title": "Trashed Doc", "content": "= Secret"}).json()["id"]
    assert c.delete(f"/api/docs/{did}").json()["trashed"] is True
    assert c.get(f"/api/docs/{did}").status_code == 410  # normal doc route stays 410

    r_doc = c.get(f"/api/trash/{did}")
    assert r_doc.status_code == 200
    assert r_doc.json()["kind"] == "document"
    assert r_doc.json()["content"] == "= Secret"

    assert c.post("/api/templates", json={"name": "m.typ", "content": "#let a = 1"}).status_code == 200
    trash_id = c.delete("/api/templates/m.typ").json()["trash_id"]
    r_mod = c.get(f"/api/trash/{trash_id}")
    assert r_mod.status_code == 200
    assert r_mod.json()["kind"] == "personal"
    assert r_mod.json()["content"] == "#let a = 1"

    login(c, "bob")
    assert c.get(f"/api/trash/{did}").status_code == 404
    assert c.get(f"/api/trash/{trash_id}").status_code == 404


def _trashed_folder_project(c):
    """A project with a live root document and a trashed folder (document + file) next to a trashed root file."""
    pid = c.post("/api/projects", json={"title": "Folders"}).json()["id"]
    keep = c.post(f"/api/projects/{pid}/docs", json={"title": "Main"}).json()["id"]
    chapter = c.post(f"/api/projects/{pid}/docs", json={"title": "Intro", "folder": "chap"}).json()["id"]
    assert put_file(c, pid, "chap/fig.png", b"png").status_code == 200
    v = put_file(c, pid, "loose.txt", b"loose").json()["version"]
    assert c.delete(f"/api/projects/{pid}/files/loose.txt", params={"version": v}).status_code == 200
    folder = c.delete(f"/api/projects/{pid}/folders", params={"path": "chap"}).json()
    assert folder["documents"] == [chapter] and len(folder["trash_ids"]) == 1
    return pid, keep, chapter, folder["trash_ids"][0]


def _trash_ids(c):
    return {t["id"] for t in c.get("/api/docs").json()["trash"]}


def test_folder_deletions_stay_separate_and_restore_empty_folders(c):
    register_user(c, "alice")
    pid, _, chapter, fig = _trashed_folder_project(c)
    folders = f"/api/projects/{pid}/folders"
    assert c.post(folders, json={"path": "chap/empty"}).is_success
    second = c.delete(folders, params={"path": "chap"}).json()["trash_ids"]
    rows = c.get("/api/docs").json()["trash"]
    assert [r["updated_at"] for r in rows] == sorted((r["updated_at"] for r in rows), reverse=True)
    by_id = {r["id"]: r for r in rows}
    batch = by_id[chapter]["trash_batch"]
    assert batch and by_id[fig]["trash_batch"] == batch
    assert all(by_id[i]["trash_root"] == "chap" and by_id[i]["trash_batch"] != batch for i in second)
    assert not next(r for r in rows if r["title"] == "loose.txt")["trash_batch"]
    assert c.post("/api/trash/restore", json={"ids": second}).json()["failed"] == []
    assert "chap/empty" in c.get(f"/api/projects/{pid}").json()["folders"]
    assert {chapter, fig} <= _trash_ids(c)
    assert c.post(f"/api/docs/{chapter}/restore").is_success
    assert c.post(f"/api/docs/{chapter}/trash").is_success
    assert not next(r for r in c.get("/api/docs").json()["trash"] if r["id"] == chapter)["trash_batch"]


def test_delete_selection_removes_a_trashed_folder_and_keeps_the_rest(c):
    register_user(c, "alice")
    pid, keep, chapter, fig = _trashed_folder_project(c)
    loose = _trash_for(c, "loose.txt")[0]["id"]
    assert _trash_ids(c) == {chapter, fig, loose}
    selection = {"ids": [chapter, fig], "batch": _trash_for(c, "chap/fig.png")[0]["trash_batch"]}
    r = c.post("/api/trash/delete", json=selection)
    assert r.status_code == 200, r.text
    assert r.json() == {"documents": [chapter], "entries": [fig]}
    assert _trash_ids(c) == {loose}
    assert c.get(f"/api/docs/{chapter}").status_code == 404
    assert c.get(f"/api/docs/{keep}").status_code == 200  # the project stays: it still has a live document
    assert c.post(f"/api/trash/{fig}/restore").status_code == 404
    # A repeated request (second tab) finds nothing left and changes nothing.
    assert c.post("/api/trash/delete", json=selection).status_code == 409
    assert _trash_ids(c) == {loose}


def test_delete_selection_of_a_trashed_project_removes_the_project_and_its_files(c):
    register_user(c, "alice")
    baseline = quota.user_bytes("alice")
    pid = c.post("/api/projects", json={"title": "Whole"}).json()["id"]
    docs = [c.post(f"/api/projects/{pid}/docs", json={"title": t, "folder": f}).json()["id"] for t, f in (("A", ""), ("B", "sub"))]
    assert put_file(c, pid, "sub/live.png", b"live").status_code == 200
    v = put_file(c, pid, "gone.txt", b"gone").json()["version"]
    assert c.delete(f"/api/projects/{pid}/files/gone.txt", params={"version": v}).status_code == 200
    assert c.delete(f"/api/projects/{pid}").json()["trashed"] == 2
    folder = backend_main.get_files_dir() / pid
    assert (folder / "sub" / "live.png").exists()
    group = [t["id"] for t in c.get("/api/docs").json()["trash"] if t["project_id"] == pid]
    assert len(group) == 3
    batch = _trash_for(c, "gone.txt")[0]["trash_batch"]
    r = c.post("/api/trash/delete", json={"ids": group, "delete_project": pid, "batch": batch})
    assert r.status_code == 200, r.text
    assert set(r.json()["documents"]) == set(docs)
    assert c.get("/api/docs").json()["trash"] == []
    assert not folder.exists()
    with db.tx() as con:
        assert con.execute("SELECT 1 FROM projects WHERE id=?", (pid,)).fetchone() is None
        assert con.execute("SELECT 1 FROM trash_entries WHERE project_id=?", (pid,)).fetchone() is None
    quota.invalidate_quota_cache("alice")
    assert quota.user_bytes("alice") == baseline


def test_old_confirmation_cannot_delete_a_new_archive_or_folder_batch(c):
    register_user(c, "alice")
    pid = c.post("/api/projects", json={"title": "Again"}).json()["id"]
    doc = c.post(f"/api/projects/{pid}/docs", json={"title": "Chapter", "folder": "chap"}).json()["id"]
    for url in (f"/api/projects/{pid}/folders?path=chap", f"/api/projects/{pid}"):
        assert c.delete(url).is_success
        row = next(r for r in c.get("/api/docs").json()["trash"] if r["id"] == doc)
        selection = {"ids": [doc], "batch": row["trash_batch"], "delete_project": pid if row["archived"] else None}
        assert c.post(f"/api/docs/{doc}/restore").is_success
        if row["archived"]:
            assert put_file(c, pid, "new.txt", b"keep").is_success
        assert c.delete(url).is_success
        assert c.post("/api/trash/delete", json=selection).status_code == 409
        assert doc in _trash_ids(c)
        assert c.post(f"/api/docs/{doc}/restore").is_success
    assert c.get(f"/api/projects/{pid}/files/new.txt").content == b"keep"


def test_deleting_last_folder_cannot_purge_sibling_files(c):
    register_user(c, "alice")
    pid = c.post("/api/projects", json={"title": "Archive"}).json()["id"]
    doc = c.post(f"/api/projects/{pid}/docs", json={"title": "Intro", "folder": "chap"}).json()["id"]
    assert put_file(c, pid, "images/fig.png", b"figure").is_success
    assert c.delete(f"/api/projects/{pid}").json()["trashed"] == 1
    assert _trash_ids(c) == {doc}  # Even selecting every visible entry is not project consent.
    assert c.post("/api/trash/delete", json={"ids": [doc]}).status_code == 409
    assert c.post("/api/trash/delete", json={"ids": [doc], "delete_project": "other"}).status_code == 409
    assert c.delete(f"/api/docs/{doc}").status_code == 409
    assert c.post(f"/api/docs/{doc}/restore").is_success
    assert c.get(f"/api/projects/{pid}/files/images/fig.png").content == b"figure"


def test_delete_selection_of_part_of_a_trashed_project_keeps_it_restorable(c):
    register_user(c, "alice")
    pid = c.post("/api/projects", json={"title": "Partial"}).json()["id"]
    a, b = (c.post(f"/api/projects/{pid}/docs", json={"title": t}).json()["id"] for t in ("A", "B"))
    assert put_file(c, pid, "img.png", b"img").status_code == 200
    c.delete(f"/api/projects/{pid}")
    assert c.post("/api/trash/delete", json={"ids": [a]}).json()["documents"] == [a]
    assert (backend_main.get_files_dir() / pid / "img.png").exists()
    assert c.post(f"/api/docs/{b}/restore").status_code == 200
    assert c.get(f"/api/projects/{pid}/files/img.png").content == b"img"


def test_selection_never_touches_foreign_or_unknown_entries(c):
    register_user(c, "bob")
    foreign = make_doc(c, "Bob doc")
    bob_pid = project_of(c, foreign)
    v = put_file(c, bob_pid, "bob.txt", b"bob").json()["version"]
    c.delete(f"/api/projects/{bob_pid}/files/bob.txt", params={"version": v})
    foreign_entry = _trash_for(c, "bob.txt")[0]["id"]
    c.delete(f"/api/docs/{foreign}")
    register_user(c, "alice")
    ids = [foreign, foreign_entry, "tr_missing", "d_missing"]
    assert c.post("/api/trash/delete", json={"ids": ids}).json() == {"documents": [], "entries": []}
    restored = c.post("/api/trash/restore", json={"ids": ids}).json()
    assert restored["restored"] == []
    assert {f["id"]: f["status"] for f in restored["failed"]} == dict.fromkeys(ids, 404)
    login(c, "bob")
    assert _trash_ids(c) == {foreign, foreign_entry}


def test_trash_selection_must_name_entries(c):
    register_user(c, "alice")
    assert c.post("/api/trash/delete", json={"ids": []}).status_code == 400
    assert c.post("/api/trash/restore", json={"ids": []}).status_code == 400
    assert c.post("/api/trash/delete", json={}).status_code == 400


def test_restore_selection_brings_a_trashed_project_back_with_its_files(c):
    register_user(c, "alice")
    pid = c.post("/api/projects", json={"title": "Back"}).json()["id"]
    docs = [c.post(f"/api/projects/{pid}/docs", json={"title": t, "folder": "part"}).json()["id"] for t in ("One", "Two")]
    v = put_file(c, pid, "part/old.txt", b"old").json()["version"]
    assert c.delete(f"/api/projects/{pid}/files/part/old.txt", params={"version": v}).status_code == 200
    entry = _trash_for(c, "part/old.txt")[0]["id"]
    c.delete(f"/api/projects/{pid}")
    # The file entry first: the endpoint still restores the documents before it, which unarchive the project.
    r = c.post("/api/trash/restore", json={"ids": [entry, *docs]})
    assert r.status_code == 200, r.text
    assert r.json()["failed"] == [] and set(r.json()["restored"]) == {entry, *docs}
    assert c.get("/api/docs").json()["trash"] == []
    assert c.get(f"/api/projects/{pid}/files/part/old.txt").content == b"old"
    assert {d["folder"] for d in c.get(f"/api/projects/{pid}").json()["documents"]} == {"part"}


def test_restore_selection_reports_conflicts_and_restores_the_rest(c):
    register_user(c, "alice")
    pid, keep, chapter, fig = _trashed_folder_project(c)
    assert put_file(c, pid, "chap/fig.png", b"new").status_code == 200  # the name is taken again
    r = c.post("/api/trash/restore", json={"ids": [chapter, fig]}).json()
    assert r["restored"] == [chapter]
    assert [(f["id"], f["status"]) for f in r["failed"]] == [(fig, 409)]
    assert _trash_ids(c) == {fig, _trash_for(c, "loose.txt")[0]["id"]}
    assert c.get(f"/api/projects/{pid}/files/chap/fig.png").content == b"new"
