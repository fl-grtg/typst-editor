"""Document and folder routes."""
from __future__ import annotations

import asyncio
import logging
import shutil
import sqlite3

from fastapi import APIRouter, Depends, Form, HTTPException, Request, UploadFile

from backend import config, db, deps, search, sync
from backend.constants import FOLDER_MAX, MAX_TXT, MAX_TXT_LABEL, TITLE_MAX
from backend.schemas import DocCreate, DocSave, TitleSet, TrashDelete, TrashSelection
from backend.services import project_files, projects, resources, sources
from backend.services import quota as quota_svc
from backend.services.locks import _drop_doc_locks, _named_lock
from backend.services.sidebar import doc_users, emit_doc, notify_sidebar
from backend.services.snapshots import auto_snap

log = logging.getLogger("typst.main")

router = APIRouter()


@router.get("/api/docs")
def list_docs(req: Request, user: str = Depends(deps.me)) -> dict:
    deps.limited(req, "sidebar")
    con = db.connect()
    try:
        own = con.execute("SELECT id, title, folder, project_id, updated_at FROM docs WHERE owner=? AND trashed=0 "
                          "ORDER BY updated_at DESC", (user,)).fetchall()
        shared = con.execute(
            "SELECT d.id,d.title,d.owner,d.folder,d.project_id,d.updated_at,COALESCE(m.role,s.role) AS role FROM docs d "
            "LEFT JOIN shares s ON s.doc_id=d.id AND s.username=? "
            "LEFT JOIN project_members m ON m.project_id=d.project_id AND m.username=? "
            "WHERE (s.username IS NOT NULL OR m.username IS NOT NULL) AND d.owner<>? AND d.trashed=0 ORDER BY d.updated_at DESC", (user,user,user)).fetchall()
        trash = con.execute(
            "SELECT d.id, d.title, d.updated_at, d.project_id, d.folder, d.trash_root, p.title AS project_title, p.archived, "
            "CASE WHEN p.archived THEN p.archive_batch ELSE d.trash_batch END AS trash_batch "
            "FROM docs d LEFT JOIN projects p ON p.id=d.project_id "
            "WHERE d.owner=? AND d.trashed=1 ORDER BY d.updated_at DESC", (user,)).fetchall()
        trash_items = con.execute(
            "SELECT t.id, t.name AS title, t.created_at AS updated_at, t.kind, t.project_id, t.doc_id, t.folder, t.kind='source' AND LENGTH(t.content)=0 AS pdf_only, "
            "t.trash_root, p.title AS project_title, p.archived, CASE WHEN p.archived THEN p.archive_batch ELSE t.trash_batch END AS trash_batch "
            "FROM trash_entries t LEFT JOIN projects p ON p.id=t.project_id "
            "WHERE t.owner=? ORDER BY t.created_at DESC", (user,)).fetchall()
        return {"own": [dict(r) for r in own],
                "shared": [dict(r) for r in shared],
                "trash": sorted((dict(r) for r in trash + trash_items), key=lambda x: x["updated_at"], reverse=True)}
    finally:
        con.close()

@router.post("/api/docs/create")
def create_doc(b: DocCreate, req: Request, user: str = Depends(deps.me)) -> dict:
    deps.limited(req, "create")
    t = b.title.strip()
    if not t or len(t) > TITLE_MAX:
        raise HTTPException(400, f"Title: 1-{TITLE_MAX} chars")
    if len(b.content.encode("utf-8")) > MAX_TXT:
        raise HTTPException(400, f"Doc too large (max {MAX_TXT_LABEL})")
    try:
        deps.check_quota(user, len(b.content.encode("utf-8")))
    except sqlite3.OperationalError as e:
        raise deps.busy_503("create_doc", e) from e
    try:
        max_docs = config.load().MAX_DOCS_PER_USER
    except Exception:
        max_docs = 100
    try:
        folder = project_files.doc_folder(b.folder[:FOLDER_MAX])
    except ValueError:
        raise HTTPException(400, "Bad folder name") from None
    did, now = db.new_id("d_"), db.now_iso()
    try:
        with db.tx() as con:
            if con.execute("SELECT COUNT(*) AS n FROM docs WHERE owner=?", (user,)).fetchone()["n"] >= max_docs:
                raise HTTPException(400, "Too many docs")
            con.execute("INSERT INTO docs (id, owner, title, content, folder, created_at, updated_at) "
                        "VALUES (?,?,?,?,?,?,?)",
                        (did, user, t, b.content,
                         folder, now, now))
            projects.attach_doc(con, did)
    except sqlite3.IntegrityError as e:
        raise HTTPException(400, "Title already exists") from e
    except sqlite3.OperationalError as e:
        raise deps.busy_503("create_doc", e) from e
    from backend.services.project_history import auto_document
    auto_document(did, actor=user)
    quota_svc.invalidate_quota_cache(user)
    notify_sidebar(user)
    return {"id": did}



@router.post("/api/docs/import-zip")
def import_zip(req: Request, f: UploadFile, name: str = Form(""), documents: str = Form("[]"), user: str = Depends(deps.me)) -> dict:
    """A new project named like the ZIP file (`name`, the frontend sends the file name)."""
    from backend.services.projectzip import import_project_zip, listed

    deps.limited(req, "create")
    return import_project_zip(user, f.file, listed(documents), name=name or f.filename or "")


@router.post("/api/docs/import-file")
def import_file(req: Request, f: UploadFile, name: str = Form(""), main: str = Form(""), lang: str = Form("en"), user: str = Depends(deps.me)) -> dict:
    """A new project called `name` (default: the file's name) from a Word, Markdown or LaTeX file (see services/doc_import.py). Errors carry {code, message}."""
    from backend.services import doc_import

    with doc_import.coded():
        deps.limited(req, "import", key=user)
        return doc_import.import_file(user, f.filename or "", f.file, title=name, main=main, lang=lang)


@router.post("/api/zip-preview")
def zip_preview(req: Request, f: UploadFile, user: str = Depends(deps.me)) -> dict:
    from backend.services.projectzip import zip_preview as preview

    deps.limited(req, "create")
    return preview(f.file)


@router.get("/api/docs/{doc_id}")
def get_doc(doc_id: str, req: Request, user: str = Depends(deps.me)) -> dict:
    deps.limited(req, "files_list")
    deps.check_doc_id(doc_id)
    r = deps.need_access(user, doc_id)
    con = db.connect()
    try:
        d = con.execute("SELECT id, owner, title, content, folder, project_id, trashed, updated_at FROM docs WHERE id=?",
                        (doc_id,)).fetchone()
        if not d:
            raise HTTPException(404, "Doc gone")
        users = con.execute("SELECT username, role FROM shares WHERE doc_id=?", (doc_id,)).fetchall()
        return {**dict(d), "role": r, "shares": [dict(u) for u in users]}
    finally:
        con.close()


@router.post("/api/docs/{doc_id}/save")
async def save_doc(doc_id: str, b: DocSave, req: Request, user: str = Depends(deps.me)) -> dict:
    deps.check_doc_id(doc_id)
    deps.limited(req, "save")
    deps.need_edit(user, doc_id)

    def write() -> tuple[str, str, str | None, bool]:
        # No room loads (and saves its older read) while the row changes, and no flush of the open room
        # lands between the live check and this commit.
        with sync.loading(doc_id), sync.held(doc_id) as r:
            live = sync.room_text(doc_id)
            if live is not None and live != b.content and not b.force:
                raise HTTPException(409, "Newer live-room state - save with force")
            content = b.content if (live is None or b.force) else live
            if len(content.encode("utf-8")) > MAX_TXT:
                raise HTTPException(400, f"Doc too large (max {MAX_TXT_LABEL})")
            with db.tx() as con:
                row = con.execute("SELECT trashed, owner, content FROM docs WHERE id=?", (doc_id,)).fetchone()
                if not row:
                    raise HTTPException(404, "Doc gone")
                if row["trashed"]:
                    raise HTTPException(410, "In trash - restore first")
                # Pre-tx need_edit is a fast-path only; the role must
                # hold on THIS connection (unshare/downgrade may land in
                # the gap between check and BEGIN IMMEDIATE).
                if deps._tx_role(con, user, doc_id) not in ("owner", "editor"):
                    raise HTTPException(403, "Reviewer can only comment")
                if live is None or b.force:  # else the text is the room's: the room saves it with its CRDT state below
                    # Without a room the stored CRDT state stays: the next load catches it up to this text by spans.
                    con.execute("UPDATE docs SET content=?, updated_at=? WHERE id=?", (content, db.now_iso(), doc_id))
                    quota_svc.check_quota(row["owner"], 0, con)  # in the write tx: an over-quota save rolls back, nothing to undo afterwards
            if r is not None and b.force:
                sync.set_text(doc_id, r, content)  # before the save_lock opens: a trash in between snapshots this text
        return row["owner"], content, live, (live is None or b.force) and content != row["content"]

    try:
        owner, content, live, changed = await asyncio.to_thread(write)
    except sqlite3.OperationalError as e:
        raise deps.busy_503("save_doc", e) from e
    quota_svc.invalidate_quota_cache(owner)
    if live is not None:
        if b.force:
            await sync.publish(doc_id)  # the text was set under the commit's save_lock: never set it again here
        elif not await asyncio.to_thread(sync.persist, doc_id):
            st = sync.save_status(doc_id) or {}
            if st.get("dirty"):  # the flusher keeps retrying; the caller must not believe it was saved
                raise HTTPException(413 if st.get("quota_blocked") else 503, "Not saved yet; it is retried")
    try:
        auto_snap(doc_id, content, actor=user if changed else "")
    except HTTPException as e:
        log.warning("save_doc snap: %s", e.detail)
    return {"ok": True}


@router.post("/api/docs/{doc_id}/rename")
def rename_doc(doc_id: str, b: TitleSet, req: Request, user: str = Depends(deps.me)) -> dict:
    deps.check_doc_id(doc_id)
    deps.limited(req, "rename")
    t = b.title.strip()
    if not t or len(t) > TITLE_MAX:
        raise HTTPException(400, f"Title: 1-{TITLE_MAX} chars")
    try:
        with db.tx() as con:
            if deps._tx_role(con, user, doc_id) not in ("owner", "editor"):
                raise HTTPException(403, "Only project editors can rename")
            row = con.execute("SELECT project_id,trashed FROM docs WHERE id=?", (doc_id,)).fetchone()
            if not row:
                raise HTTPException(404, "Doc gone")
            if row["trashed"]:
                raise HTTPException(410, "In trash - restore first")
            if row["project_id"]:
                projects.require(con, row["project_id"], user, edit=True)
            con.execute("UPDATE docs SET title=?, updated_at=? WHERE id=?", (t, db.now_iso(), doc_id))
    except sqlite3.IntegrityError:
        raise HTTPException(409, "Title already exists") from None
    for recipient in doc_users(doc_id):
        notify_sidebar(recipient)
    return {"ok": True}


@router.delete("/api/docs/{doc_id}")
async def delete_doc(doc_id: str, req: Request, user: str = Depends(deps.me)) -> dict:
    return await _delete_doc(doc_id, req, user)


@router.post("/api/docs/{doc_id}/trash")
async def trash_doc(doc_id: str, req: Request, user: str = Depends(deps.me)) -> dict:
    return await _delete_doc(doc_id, req, user, trash_only=True)


async def _delete_doc(doc_id: str, req: Request, user: str, trash_only: bool = False) -> dict:
    deps.check_doc_id(doc_id)
    deps.limited(req, "delete")
    if deps.need_access(user, doc_id, allow_trashed=True) not in ("owner", "editor"):
        raise HTTPException(403, "Only editors can delete")  # before touching the room: a refused request disturbs no editor
    audience = doc_users(doc_id)

    def run() -> tuple[sqlite3.Row, bool] | None:
        # Room locks before the write lock, like the accepts: the trash copy reads the live text.
        with sync.trash_snapshots([doc_id]) as snaps, db.tx() as con:
            row = con.execute("SELECT trashed,project_id,owner FROM docs WHERE id=?", (doc_id,)).fetchone()
            if not row:
                raise HTTPException(404, "Doc gone")
            role = db.role_on(con, user, doc_id)
            if not role:
                raise HTTPException(404, "Doc gone")
            if role not in ("owner", "editor"):
                raise HTTPException(403, "Only editors can delete")
            trashed = bool(row["trashed"])
            if role != "owner":
                if (trashed and not trash_only) or not row["project_id"]:
                    raise HTTPException(403, "Only owner can permanently delete")
                projects.require(con, row["project_id"], user, edit=True)
            if trashed and trash_only:
                return None
            if not trashed:
                sync.trash_row(con, doc_id, snaps)
            else:
                projects.keep_file_comments(con, doc_id)
                con.execute("DELETE FROM docs WHERE id=?", (doc_id,))
                con.execute("DELETE FROM trash_entries WHERE doc_id=?", (doc_id,))
                if row["project_id"]:
                    _finish_archive(con, row["project_id"], confirmed=False)
        return row, trashed

    done = await asyncio.to_thread(run)
    if done is None:
        return {"trashed": True}
    row, trashed = done
    await sync.drop(doc_id)
    quota_svc.invalidate_quota_cache(row["owner"])
    _drop_doc_locks(doc_id)
    for recipient in audience:
        notify_sidebar(recipient)
    return {"trashed": not trashed}


@router.post("/api/docs/{doc_id}/restore")
def restore_doc(doc_id: str, req: Request, user: str = Depends(deps.me)) -> dict:
    deps.check_doc_id(doc_id)
    deps.limited(req, "restore")
    return _restore_doc(doc_id, user)


def _restore_doc(doc_id: str, user: str) -> dict:
    deps.need_access(user, doc_id, allow_trashed=True)
    try:
        with db.tx() as con:
            cur = con.execute("SELECT folder,project_id,owner FROM docs WHERE id=?", (doc_id,)).fetchone()
            if cur is None:
                raise HTTPException(404, "Doc gone")
            if cur["owner"] != user:
                raise HTTPException(403, "Only owner can restore")
            fld = cur["folder"] or ""
            if fld and not cur["project_id"] and not con.execute("SELECT 1 FROM folders WHERE owner=? AND kind='doc' AND name=?", (user, fld)).fetchone():
                fld = ""
            if cur["project_id"]:
                con.execute("UPDATE projects SET archived=0 WHERE id=?", (cur["project_id"],))
            con.execute("UPDATE docs SET trashed=0,trash_batch='',trash_root='',folder=?,updated_at=? WHERE id=?", (fld, db.now_iso(), doc_id))
    except sqlite3.IntegrityError as e:
        raise HTTPException(409, "Name already exists in this folder; rename the existing document before restoring") from e
    sync.reopen(doc_id)
    for recipient in doc_users(doc_id):
        notify_sidebar(recipient)
    return {"ok": True}

@router.post("/api/docs/{doc_id}/duplicate")
def duplicate_doc(doc_id: str, req: Request, user: str = Depends(deps.me)) -> dict:
    deps.check_doc_id(doc_id)
    deps.limited(req, "duplicate")
    lang = deps.req_lang(req)
    deps.need_edit(user, doc_id)
    try:
        max_docs = config.load().MAX_DOCS_PER_USER
    except Exception:
        max_docs = 100
    nid, now = db.new_id("d_"), db.now_iso()
    backups: project_files.Backups = {}
    with _named_lock(f"dup:{user}"):
        try:
            with db.tx() as con:
                # Outer need_edit is a fast-path only; re-check on the tx
                # connection before inserting (role may change in the gap).
                if deps._tx_role(con, user, doc_id) not in ("owner", "editor"):
                    raise HTTPException(403, "Reviewer can only comment")
                d = con.execute("SELECT title, content, folder, trashed, owner, project_id FROM docs WHERE id=?",
                                (doc_id,)).fetchone()
                if not d:
                    raise HTTPException(404, "Doc gone")
                if d["trashed"]:
                    raise HTTPException(410, "In trash - restore first")
                target_owner = d["owner"]
                guest_copy = not d["project_id"]
                if d["project_id"]:
                    try:
                        projects.require(con, d["project_id"], user, edit=True)
                    except HTTPException as e:
                        if e.status_code != 404:
                            raise
                        guest_copy = True
                if guest_copy:
                    target_owner = user
                if con.execute("SELECT COUNT(*) FROM docs WHERE owner=?", (target_owner,)).fetchone()[0] >= max_docs:
                    raise HTTPException(400, "Too many docs")
                base = d["title"] + resources.copy_tag(lang)
                title, i = base, 2
                pid = d["project_id"]
                while not guest_copy and con.execute("SELECT 1 FROM docs WHERE project_id=? AND folder=? AND title=? COLLATE NOCASE AND trashed=0",
                                                     (pid, d["folder"] or "", title)).fetchone():
                    title, i = f"{base} {i}", i + 1
                    if i > 99:
                        raise HTTPException(400, "Too many copies")
                text = project_files.doc_text(doc_id, d["content"])
                if guest_copy and pid:
                    # A guest's copy lands in a project of their own with the files the document reaches.
                    reached = project_files.visible(con, pid, user) or set()
                    new_pid = projects.create(con, target_owner, title)
                    for path in sorted(reached):
                        project_files.put(con, new_pid, path, project_files.read(pid, path), backups)
                    pid = new_pid
                con.execute("INSERT INTO docs (id, owner, title, content, folder, project_id, created_at, updated_at) "
                            "VALUES (?,?,?,?,?,?,?,?)",
                            (nid, target_owner, title, text, d["folder"], pid, now, now))
                if not pid:  # a document from before projects: its copy gets one, with the templates it uses
                    pid = projects.attach_doc(con, nid)
                quota_svc.check_quota(target_owner, 0, con)
        except Exception as e:
            project_files.undo(backups)
            if isinstance(e, sqlite3.IntegrityError):
                raise HTTPException(400, "Title already exists") from e
            if isinstance(e, sqlite3.OperationalError):
                raise deps.busy_503("duplicate_doc", e) from e
            raise
    quota_svc.invalidate_quota_cache(target_owner)
    if pid:
        projects.notify(pid)
    notify_sidebar(user)
    return {"id": nid}


@router.get("/api/search")
def search_docs(req: Request, q: str = "", user: str = Depends(deps.me)) -> dict:
    deps.limited(req, "search")
    con = db.connect()
    try:
        rows = search.search_visible(user, q, con, deps.get_files_dir(), sync.room_text)
    finally:
        con.close()
    return {"hits": [{k: h[k] for k in ("id", "title", "owner", "snippet", "pos")} for h in rows]}


@router.get("/api/search/content")
def search_content(req: Request, q: str = "", user: str = Depends(deps.me)) -> dict:
    """Hit counts per entry for the sidebar's optional content search."""
    deps.limited(req, "search")
    con = db.connect()
    try:
        entries = search.content_visible(user, q, con, deps.get_files_dir(), sync.room_text)
    finally:
        con.close()
    return {"entries": entries}


@router.get("/api/trash/{entry_id}")
def get_trash_entry(entry_id: str, req: Request, user: str = Depends(deps.me)) -> dict:
    deps.limited(req, "files_list")
    con = db.connect()
    try:
        row = con.execute(
            "SELECT t.id, t.kind, t.name, t.project_id, t.folder, t.content, p.title AS project_title "
            "FROM trash_entries t LEFT JOIN projects p ON p.id=t.project_id "
            "WHERE t.id=? AND t.owner=?", (entry_id, user)).fetchone()
        if row:
            raw = bytes(row["content"] or b"")
            try:
                text, binary = raw.decode("utf-8"), row["kind"] == "source" and not raw  # only a PDF
            except UnicodeDecodeError:
                text, binary = "", True
            return {
                "id": row["id"],
                "kind": row["kind"],
                "name": row["name"],
                "project_id": row["project_id"] or "",
                "project_title": row["project_title"] or "",
                "folder": row["folder"] or "",
                "content": text,
                "binary": binary,
            }
        doc = con.execute(
            "SELECT d.id, d.title, d.project_id, d.folder, d.content, p.title AS project_title "
            "FROM docs d LEFT JOIN projects p ON p.id=d.project_id "
            "WHERE d.id=? AND d.owner=? AND d.trashed=1", (entry_id, user)).fetchone()
    finally:
        con.close()
    if not doc:
        raise HTTPException(404, "Trash entry gone")
    return {
        "id": doc["id"],
        "kind": "document",
        "name": doc["title"],
        "project_id": doc["project_id"] or "",
        "project_title": doc["project_title"] or "",
        "folder": doc["folder"] or "",
        "content": doc["content"] or "",
        "binary": False,
    }


@router.post("/api/trash/{entry_id}/restore")
async def restore_trash_entry(entry_id: str, req: Request, user: str = Depends(deps.me)) -> dict:
    from backend.services import trash

    deps.limited(req, "restore")
    source = await sources.restore(user, entry_id)
    return source if source else await asyncio.to_thread(trash.restore, user, entry_id)


@router.post("/api/trash/restore")
async def restore_trash_entries(b: TrashSelection, req: Request, user: str = Depends(deps.me)) -> dict:
    """Restore a whole folder or project from the trash: every entry on its own, failures are reported, not fatal."""
    from backend.services import trash

    deps.limited(req, "restore")
    con = db.connect()
    try:
        documents = {r[0] for r in con.execute("SELECT id FROM docs WHERE owner=? AND trashed=1", (user,)) if r[0] in b.ids}
        cited = {r[0] for r in con.execute("SELECT id FROM trash_entries WHERE owner=? AND kind='source'", (user,)) if r[0] in b.ids}
    finally:
        con.close()
    restored, failed = [], []
    for entry_id in sorted(b.ids, key=lambda i: (i not in documents, i in cited, i)):  # documents first: they bring an archived project back for its files; sources go into those
        try:
            if entry_id in cited:
                await sources.restore(user, entry_id)
            elif entry_id in documents:
                await asyncio.to_thread(_restore_doc, entry_id, user)
            else:
                await asyncio.to_thread(trash.restore, user, entry_id)
        except HTTPException as error:
            failed.append({"id": entry_id, "status": error.status_code, "detail": error.detail})
        else:
            restored.append(entry_id)
    return {"restored": restored, "failed": failed}


@router.post("/api/trash/delete")
async def delete_trash_entries(b: TrashDelete, req: Request, user: str = Depends(deps.me)) -> dict:
    """Delete a whole folder or project from the trash permanently in one transaction."""
    deps.limited(req, "delete")
    documents, entries = await _purge_trash(user, b.ids, b.delete_project, b.batch)
    return {"documents": documents, "entries": entries}


@router.delete("/api/trash")
async def empty_trash(req: Request, user: str = Depends(deps.me)) -> dict:
    deps.limited(req, "delete")
    documents, _ = await _purge_trash(user)
    return {"documents": documents}


def _finish_archive(con: sqlite3.Connection, project: str, *, confirmed: bool) -> bool:
    # The last document is the only way to restore the project's remaining files.
    if not con.execute("SELECT 1 FROM projects WHERE id=? AND archived=1 AND NOT EXISTS (SELECT 1 FROM docs WHERE project_id=?)",
                       (project, project)).fetchone():
        return False
    if not confirmed:
        raise HTTPException(409, "Restore the project or delete it from its project row in the trash")
    con.execute("DELETE FROM projects WHERE id=?", (project,))
    return True


async def _purge_trash(user: str, ids: set[str] | None = None, delete_project: str | None = None, batch: str = "") -> tuple[list[str], list[str]]:
    """Delete the user's trashed documents and trash entries permanently: all of them, or those in `ids`."""
    def picked(rows: list[sqlite3.Row]) -> list[sqlite3.Row]:
        return [r for r in rows if ids is None or r["id"] in ids]

    with db.tx() as con:
        rows = picked(con.execute("SELECT id,project_id,trash_batch FROM docs WHERE owner=? AND trashed=1", (user,)).fetchall())
        entries = picked(con.execute("SELECT id,project_id,doc_id,trash_batch FROM trash_entries WHERE owner=?", (user,)).fetchall())
        if ids is not None:
            # Document IDs survive a restore and re-delete. Validate the confirmation under the write lock.
            selected = rows + entries
            if delete_project:
                current = con.execute("SELECT archive_batch FROM projects WHERE id=? AND owner=? AND archived=1", (delete_project, user)).fetchone()
                valid = current and batch and current[0] == batch and all(r["project_id"] == delete_project for r in selected)
            else:
                valid = all(r["trash_batch"] == batch for r in selected)
                if batch and selected:
                    valid = valid and not con.execute("SELECT 1 FROM projects WHERE id=? AND archived=1", (selected[0]["project_id"],)).fetchone()
            if not valid or (batch and len(selected) != len(ids)):
                raise HTTPException(409, "Trash changed; refresh and confirm again")
        documents = [d["id"] for d in rows]
        audience = {user}
        for document in documents:
            audience.update(doc_users(document))
        con.executemany("DELETE FROM trash_entries WHERE id=?", ((e["id"],) for e in entries))
        con.executemany("DELETE FROM trash_entries WHERE doc_id=?", ((d,) for d in documents))
        for document in documents:
            projects.keep_file_comments(con, document)
        con.executemany("DELETE FROM docs WHERE id=?", ((d,) for d in documents))
        gone = [project for project in {d["project_id"] for d in rows if d["project_id"]}
                if _finish_archive(con, project, confirmed=ids is None or project == delete_project)]
        # A project that went with its last document takes the archived files of other accounts along: nothing can restore them.
        con.executemany("DELETE FROM trash_entries WHERE project_id=?", ((p,) for p in gone))
    quota_svc.invalidate_quota_cache(user)
    for document in documents:
        await sync.drop(document)
        _drop_doc_locks(document)
    for project in gone:
        shutil.rmtree(deps.get_files_dir() / project, ignore_errors=True)
    for recipient in audience:
        notify_sidebar(recipient)
    for project in {e["project_id"] for e in entries if e["project_id"]} - set(gone):
        projects.notify(project)
    for doc_id in {e["doc_id"] for e in entries if e["doc_id"]}:
        emit_doc(doc_id, "file")
    await asyncio.to_thread(sources.purge_removed)
    return documents, [e["id"] for e in entries]


@router.delete("/api/trash/{entry_id}")
def delete_trash_entry(entry_id: str, req: Request, user: str = Depends(deps.me)) -> dict:
    from backend.services.locks import _named_lock

    deps.limited(req, "delete")
    with _named_lock("trash:" + entry_id):
        with db.tx() as con:
            row = con.execute("SELECT project_id,doc_id FROM trash_entries WHERE id=? AND owner=?",
                              (entry_id, user)).fetchone()
            if not row:
                raise HTTPException(404, "Trash entry gone")
            con.execute("DELETE FROM trash_entries WHERE id=?", (entry_id,))
    sources.purge_removed()
    quota_svc.invalidate_quota_cache(user)
    notify_sidebar(user)
    if row["project_id"]:
        projects.notify(row["project_id"])
    if row["doc_id"]:
        from backend.services.sidebar import emit_doc
        emit_doc(row["doc_id"], "file")
    return {"ok": True}
