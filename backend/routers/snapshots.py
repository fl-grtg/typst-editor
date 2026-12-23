"""Version routes: document and project versions, version settings and the Git mirror."""
from __future__ import annotations

import asyncio
import base64
import ipaddress
import posixpath
import socket
import sqlite3
from contextlib import closing
from urllib.parse import urlsplit

from fastapi import APIRouter, Depends, HTTPException, Request, Response

from backend import config, db, deps, render, sync
from backend.constants import EXPORT_MAX
from backend.schemas import GitTokenTest, SnapNew, SnapRename, SnapRestore, SnapSelection, VersionSettings
from backend.services import quota
from backend.services.locks import _export_lock
from backend.services.snapshots import prune_snaps

router = APIRouter()


def _origin(u: str) -> str:
    """Normalized host:effective-port for token ownership checks; malformed URLs (bad IPv6/port) map to ''. Scheme and userinfo are intentionally ignored here: callers must run check_remote (https only, no credentials) before trusting a match."""
    try:
        p = urlsplit(u)
        if not p.hostname:
            return ""
        if ':' in p.hostname:
            host = str(ipaddress.IPv6Address(p.hostname))  # compressed like the frontend URL parser
        elif p.hostname[0].isdigit():
            try:
                host = str(ipaddress.IPv4Address(socket.inet_aton(p.hostname)))  # legacy IPv4 forms (127.1, hex/octal) canonicalize like WHATWG URL
            except OSError:
                host = p.hostname.encode('idna').decode()  # digit-leading domain (123.example.com, 3com.com): a name, not an address
        else:
            host = p.hostname.encode('idna').decode()  # Unicode host matches its stored punycode form, like the frontend URL parser
        return f"{host}:{p.port if p.port is not None else 443}"  # explicit port 0 stays 0 like the frontend URL parser; _address maps it to 443 for the actual connection, so both sides compare the same effective origin
    except (ValueError, UnicodeError, OSError):
        return ""


@router.get("/api/docs/{doc_id}/snapshots")
def list_snaps(doc_id: str, req: Request, user: str = Depends(deps.me)) -> dict:
    deps.limited(req, "files_list")
    deps.check_doc_id(doc_id)
    deps.need_access(user, doc_id)
    con = db.connect()
    try:
        rows = con.execute("SELECT id, label, created_at, LENGTH(content) AS size FROM snapshots "
                           "WHERE doc_id=? ORDER BY created_at DESC, rowid DESC", (doc_id,)).fetchall()
        return {"snapshots": [dict(r) for r in rows]}
    finally:
        con.close()


@router.post("/api/docs/{doc_id}/snapshots")
def make_snap(doc_id: str, b: SnapNew, req: Request, user: str = Depends(deps.me)) -> dict:
    deps.check_doc_id(doc_id)
    deps.limited(req, "snapshots")
    deps.need_edit(user, doc_id)
    live = sync.room_text(doc_id)
    with db.tx() as con:
        if deps._tx_role(con, user, doc_id) not in ("owner", "editor"):
            raise HTTPException(403, "Reviewer can only comment")
        row = con.execute("SELECT content FROM docs WHERE id=?", (doc_id,)).fetchone()
        if not row:
            raise HTTPException(404, "Doc gone")
        cur = live if live is not None else row["content"]
        owner = con.execute("SELECT owner FROM docs WHERE id=?", (doc_id,)).fetchone()[0]
        sid = db.new_id("s_")
        con.execute("INSERT INTO snapshots (id, doc_id, content, label, created_at) VALUES (?,?,?,?,?)",
                    (sid, doc_id, cur, b.label.strip()[:80], db.now_iso()))
        prune_snaps(con, doc_id)
        quota.check_quota(owner, 0, con)
    quota.invalidate_quota_cache(owner)
    return {"id": sid}


@router.get("/api/docs/{doc_id}/snapshots/{sid}")
def get_snap(doc_id: str, sid: str, req: Request, user: str = Depends(deps.me)) -> dict:
    deps.limited(req, "files_list")
    deps.check_doc_id(doc_id)
    deps.need_access(user, doc_id)
    con = db.connect()
    try:
        r = con.execute("SELECT content, label, created_at FROM snapshots WHERE id=? AND doc_id=?",
                        (sid, doc_id)).fetchone()
        if not r:
            raise HTTPException(404, "Version not found")
        return dict(r)
    finally:
        con.close()


@router.post("/api/docs/{doc_id}/snapshots/{sid}/restore")
async def restore_snap(doc_id: str, sid: str, req: Request, user: str = Depends(deps.me),
                       force: bool = False, b: SnapRestore | None = None) -> dict:
    deps.check_doc_id(doc_id)
    deps.limited(req, "snapshots")
    deps.need_edit(user, doc_id)
    eff = force or (b.force if b else False)  # query or body flag, default safe

    def write() -> tuple[str, str]:
        # No room loads (and saves its older read) while the row changes, and no save or flush of the open
        # room lands between the live check, this commit and the room taking the restored text.
        with sync.loading(doc_id), sync.held(doc_id) as r:
            auto = sync.room_text(doc_id)
            with db.tx() as con:
                # Outer need_edit is a fast-path only; re-check on the tx
                # connection before restoring (role may change in the gap).
                if deps._tx_role(con, user, doc_id) not in ("owner", "editor"):
                    raise HTTPException(403, "Reviewer can only comment")
                s = con.execute("SELECT content FROM snapshots WHERE id=? AND doc_id=?", (sid, doc_id)).fetchone()
                if not s:
                    raise HTTPException(404, "Version not found")
                cur = con.execute("SELECT content, trashed FROM docs WHERE id=?", (doc_id,)).fetchone()
                if not cur:
                    raise HTTPException(404, "Doc gone")
                if cur["trashed"]:
                    raise HTTPException(410, "In trash - restore first")
                if auto is not None and auto != (cur["content"] or "") and not eff:
                    raise HTTPException(409, "Document changed meanwhile, retry with force")
                before = auto if auto is not None else cur["content"]
                owner = con.execute("SELECT owner FROM docs WHERE id=?", (doc_id,)).fetchone()[0]
                con.execute("INSERT INTO snapshots (id, doc_id, content, label, created_at) VALUES (?,?,?,?,?)",
                            (db.new_id("s_"), doc_id, before, "Before restore", db.now_iso()))
                prune_snaps(con, doc_id)
                quota.check_quota(owner, max(0, len((s["content"] or "").encode("utf-8")) - len((cur["content"] or "").encode("utf-8"))), con)
                con.execute("UPDATE docs SET content=?, updated_at=? WHERE id=?", (s["content"], db.now_iso(), doc_id))
            if r is not None:
                sync.set_text(doc_id, r, s["content"])
        return owner, s["content"]

    try:
        owner, content = await asyncio.to_thread(write)
    except sqlite3.OperationalError as e:
        raise deps.busy_503("restore_snap", e) from e
    await sync.publish(doc_id)
    quota.invalidate_quota_cache(owner)
    return {"ok": True}


@router.delete("/api/docs/{doc_id}/snapshots/{sid}")
def delete_snap(doc_id: str, sid: str, req: Request, user: str = Depends(deps.me)) -> dict:
    return delete_snaps(doc_id, SnapSelection(ids={sid}), req, user)


@router.post("/api/docs/{doc_id}/snapshots/delete")
def delete_snaps(doc_id: str, b: SnapSelection, req: Request, user: str = Depends(deps.me)) -> dict:
    deps.check_doc_id(doc_id)
    deps.limited(req, "snapshots")
    with db.tx() as con:
        if deps._tx_role(con, user, doc_id) != "owner":
            raise HTTPException(403, "Only the owner can delete versions")
        con.executemany("DELETE FROM snapshots WHERE id=? AND doc_id=?", ((sid, doc_id) for sid in b.ids))
    quota.invalidate_quota_cache(user)
    return {"ok": True}


@router.get("/api/projects/{project_id}/snapshots")
def list_project_snaps(project_id: str, req: Request, user: str = Depends(deps.me)) -> dict:
    from backend.services import projects
    deps.limited(req, "files_list")
    con = db.connect()
    try:
        from backend.services import project_git, project_history
        projects.require(con, project_id, user)
        rows = [dict(r) for r in con.execute("SELECT id,label,kind,author,summary,editors,commit_hash,created_at,LENGTH(CAST(content AS BLOB)) AS size FROM project_snapshots WHERE project_id=? ORDER BY created_at DESC,rowid DESC", (project_id,))]
        s = project_history.settings(con, project_id)
        pushed = project_git.pushed(project_id, s["pushed_hash"]) if s["remote"] else set()
        for r in rows:
            r["pushed"] = bool(r["commit_hash"]) and r["commit_hash"] in pushed
        return {"snapshots": rows, "git": bool(s["git"]), "remote": bool(s["git"] and s["remote"])}
    finally:
        con.close()


@router.post("/api/projects/{project_id}/snapshots")
def make_project_snap(project_id: str, b: SnapNew, req: Request, user: str = Depends(deps.me)) -> dict:
    from backend.services import notifications, project_git, project_history, projects, quota
    deps.limited(req, "snapshots")
    for attempt in range(2):
        try:
            with project_history.prepared(project_id, user) as (state, expected), db.tx() as con:
                projects.require(con, project_id, user, edit=True, note=False)  # saving a version changes nothing: no co-author for it
                project_history.unchanged(con, project_id, expected)
                sid = project_history.save(con, project_id, state, b.label.strip(), author=user, editors=notifications.take_writers(project_id))
                owner = con.execute("SELECT owner FROM projects WHERE id=?", (project_id,)).fetchone()[0]
            break
        except HTTPException as e:
            if e.status_code != 409 or attempt == 1:
                raise
    quota.invalidate_quota_cache(owner)
    project_git.schedule(project_id)
    return {"id": sid}


@router.get("/api/projects/{project_id}/snapshots/{sid}")
def get_project_snap(project_id: str, sid: str, req: Request, against: str = "current", user: str = Depends(deps.me)) -> dict:
    """Changes from checkpoint `sid` to `against` ("current" = the live project, or another checkpoint id)."""

    from backend.services import project_history, projects
    deps.limited(req, "files_list")
    con = db.connect()
    try:
        projects.require(con, project_id, user)
        row = con.execute("SELECT content,label,kind,author,created_at FROM project_snapshots WHERE id=? AND project_id=?", (sid, project_id)).fetchone()
        if not row:
            raise HTTPException(404, "Version not found")
        other = None
        if against != "current":
            other = con.execute("SELECT content,label,created_at FROM project_snapshots WHERE id=? AND project_id=?", (against, project_id)).fetchone()
            if not other:
                raise HTTPException(404, "Version not found")
        saved = project_history.load(row["content"])
        if other:
            current = project_history.load(other["content"])
        else:
            with project_history.prepared(project_id, user) as (current, _):
                pass
        changes = project_history.changes(saved, current)
        documents = {d["id"]: posixpath.join(d.get("folder") or "", d["title"])
                     for state in (saved, current) for d in state["documents"]}
        return {**dict(row), "content": project_history.diff_text(saved), "current_content": project_history.diff_text(current), "changes": changes,
                "documents": documents,
                "against": {"id": against, "label": other["label"] if other else "", "created_at": other["created_at"] if other else ""}}
    finally:
        con.close()


@router.get("/api/projects/{project_id}/snapshots/{sid}/pdf/{doc_id}")
def version_pdf(project_id: str, sid: str, doc_id: str, req: Request, user: str = Depends(deps.me)) -> Response:
    from backend.services import project_files, project_history, projects

    deps.limited(req, "export_doc", user)
    deps.check_doc_id(doc_id)
    lock = _export_lock(user)
    if not lock.acquire(blocking=False):
        raise HTTPException(429, "Export already running")
    try:
        if sid == "current":
            with project_history.prepared(project_id, user) as (state, _):
                pass
        else:
            with closing(db.connect()) as con:
                projects.require(con, project_id, user)
                row = con.execute("SELECT content FROM project_snapshots WHERE project_id=? AND id=?", (project_id, sid)).fetchone()
                if not row:
                    raise HTTPException(404, "Version not found")
            state = project_history.load(row["content"])
        doc = next((d for d in state["documents"] if d["id"] == doc_id), None)
        if not doc:
            return Response(status_code=204)
        files = [(project_files.entry(doc.get("folder") or ""), doc["content"].encode())]
        total = len(files[0][1])
        for path, encoded in state["files"].items():
            data = base64.b64decode(encoded)
            total += len(data)
            if total > EXPORT_MAX:
                raise HTTPException(413, "Export too large")
            files.append((path, data))
        pdf, mime, _ = render._compile_export_doc(doc["content"], files, "pdf")
        return Response(pdf, media_type=mime, headers={"Cache-Control": "no-store"})
    finally:
        lock.release()


@router.patch("/api/projects/{project_id}/snapshots/{sid}")
def rename_project_snap(project_id: str, sid: str, b: SnapRename, req: Request, user: str = Depends(deps.me)) -> dict:
    """Name a checkpoint. A named automatic checkpoint becomes permanent (kind 'manual')."""
    from backend.services import projects
    deps.limited(req, "snapshots")
    label = b.label.strip()
    with db.tx() as con:
        role = projects.require(con, project_id, user, edit=True, note=False)
        row = con.execute("SELECT kind,author FROM project_snapshots WHERE id=? AND project_id=?", (sid, project_id)).fetchone()
        if not row:
            raise HTTPException(404, "Version not found")
        if role != "owner" and user != row["author"]:
            raise HTTPException(403, "Only the owner or the author can rename a version")
        kind = "manual" if label else row["kind"]
        con.execute("UPDATE project_snapshots SET label=?,kind=? WHERE id=?", (label, kind, sid))
    return {"label": label, "kind": kind}


@router.delete("/api/projects/{project_id}/snapshots/{sid}")
def delete_project_snap(project_id: str, sid: str, req: Request, user: str = Depends(deps.me)) -> dict:
    return delete_project_snaps(project_id, SnapSelection(ids={sid}), req, user)


@router.post("/api/projects/{project_id}/snapshots/delete")
def delete_project_snaps(project_id: str, b: SnapSelection, req: Request, user: str = Depends(deps.me)) -> dict:
    from backend.services import projects, quota
    deps.limited(req, "snapshots")
    with db.tx() as con:
        projects.require(con, project_id, user, edit=True, note=False)
        owner = con.execute("SELECT owner FROM projects WHERE id=?", (project_id,)).fetchone()[0]
        for sid in b.ids:
            row = con.execute("SELECT author FROM project_snapshots WHERE project_id=? AND id=?", (project_id, sid)).fetchone()
            if not row:
                raise HTTPException(404, "Version not found")
            if user != owner and user != row["author"]:
                raise HTTPException(403, "Only the owner or the author can delete a version")
        con.executemany("DELETE FROM project_snapshots WHERE project_id=? AND id=?", ((project_id, sid) for sid in b.ids))
    quota.invalidate_quota_cache(owner)
    return {"ok": True}


def _restore_project_state(project_id: str, sid: str, b: SnapRestore, user: str) -> tuple[dict, list[str], str]:
    import base64

    from backend.services import project_files, project_history, projects, quota

    backups: project_files.Backups = {}
    with project_files.lock(project_id):
        con = db.connect()
        try:
            con.execute('BEGIN')
            projects.require(con, project_id, user, edit=True)
            expected_stamp = project_history.stamp(con, project_id)
            before = project_history.capture(con, project_id)
        finally:
            con.close()
        try:
            with db.tx() as con:
                projects.require(con, project_id, user, edit=True)
                project_history.unchanged(con, project_id, expected_stamp)
                row = con.execute("SELECT content FROM project_snapshots WHERE id=? AND project_id=?", (sid, project_id)).fetchone()
                if not row:
                    raise HTTPException(404, "Version not found")
                state = project_history.load(row['content'])
                owner = con.execute("SELECT owner FROM projects WHERE id=?", (project_id,)).fetchone()[0]
                current = [r[0] for r in con.execute("SELECT id FROM docs WHERE project_id=?", (project_id,))]
                for d in state['documents']:
                    existing = con.execute('SELECT project_id FROM docs WHERE id=?', (d['id'],)).fetchone()
                    if existing and existing[0] != project_id:
                        raise HTTPException(409, 'Document belongs to another project')
                # A live collaborator must not be silently overwritten.
                for did in current:
                    live = sync.room_text(did)
                    saved = con.execute('SELECT content FROM docs WHERE id=?', (did,)).fetchone()[0]
                    if live is not None and live != saved and not b.force:
                        raise HTTPException(409, 'Project has unsaved live changes; retry with force')
                for (path,) in con.execute('SELECT path FROM project_files WHERE project_id=?', (project_id,)):
                    if project_files.read(project_id, path) != project_files.store.get(project_id, path) and not b.force:
                        raise HTTPException(409, 'Project has unsaved live changes; retry with force')
                # The safety net must survive auto-retention, and the final
                # quota check below accounts for it; a plain cap check here
                # would reject restores that free space.
                project_history.save(con, project_id, before, 'Before restore', kind='manual', author=user, check=False)
                new_docs = sum(not con.execute('SELECT 1 FROM docs WHERE id=?', (d['id'],)).fetchone() for d in state['documents'])
                if new_docs + con.execute('SELECT COUNT(*) FROM docs WHERE owner=?', (owner,)).fetchone()[0] > config.load().MAX_DOCS_PER_USER:
                    raise HTTPException(400, 'Too many docs')
                con.execute('UPDATE docs SET trashed=1 WHERE project_id=?', (project_id,))
                for d in state['documents']:
                    try:  # a stored checkpoint is data: its folder passes the same rule as a new one
                        d['folder'] = project_files.doc_folder(d['folder'])
                    except ValueError:
                        d['folder'] = ''
                    if not con.execute('SELECT 1 FROM docs WHERE id=?', (d['id'],)).fetchone():
                        con.execute('INSERT INTO docs(id,owner,title,folder,content,project_id,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)',
                                    (d['id'], owner, d['title'], d['folder'], d['content'], project_id, d.get('created_at') or db.now_iso(), db.now_iso()))
                    else:
                        con.execute("UPDATE docs SET title=?,folder=?,content=?,trashed=0,trash_batch='',trash_root='',updated_at=? WHERE id=?", (d['title'], d['folder'], d['content'], db.now_iso(), d['id']))
                for path in [r[0] for r in con.execute('SELECT path FROM project_files WHERE project_id=?', (project_id,))]:
                    if path not in state['files']:
                        project_files.remove(con, project_id, path, backups)
                for path, encoded in state['files'].items():
                    project_files.put(con, project_id, path, base64.b64decode(encoded), backups)
                quota.check_quota(owner, 0, con)
        except Exception as error:
            project_files.undo(backups)
            if isinstance(error, sqlite3.IntegrityError):
                raise HTTPException(409, "A document name conflicts in this project; rename it before restoring") from error
            raise
    return state, current, owner


@router.post("/api/projects/{project_id}/snapshots/{sid}/restore")
async def restore_project_snap(project_id: str, sid: str, b: SnapRestore, req: Request, user: str = Depends(deps.me)) -> dict:
    from backend.services import project_git, projects, quota

    deps.limited(req, "snapshots")
    state, current, owner = await asyncio.to_thread(_restore_project_state, project_id, sid, b, user)
    project_git.schedule(project_id)
    for d in state['documents']:
        await asyncio.to_thread(sync.reopen, d['id'])
        await sync.replace_text(d['id'], d['content'])
    for did in set(current) - {d['id'] for d in state['documents']}:
        await sync.drop(did)
    await sync.sync_file_rooms(f"{sync.FILE_ROOM}{project_id}/", force=True)  # open modules show the restored text, live edits do not merge back
    quota.invalidate_quota_cache(owner)
    await asyncio.to_thread(projects.notify, project_id)
    return {"ok": True, "documents": [d['id'] for d in state['documents']]}


def _versioning(con: sqlite3.Connection, project_id: str) -> dict:
    from backend.services import project_git, project_history
    s = project_history.settings(con, project_id)
    row = con.execute("SELECT u.git_token FROM projects p JOIN users u ON u.name=p.owner WHERE p.id=?", (project_id,)).fetchone()
    return {"auto": bool(s["auto"]), "auto_minutes": s["auto_minutes"], "auto_keep": s["auto_keep"], "git": bool(s["git"]), "git_available": project_git.available(),
            "remote": s["remote"], "branch": s["branch"], "has_token": bool(s["token"]), "has_global_token": bool(row and row["git_token"]), "push": bool(s["push"]),
            "push_status": s["push_status"], "pushed_at": s["pushed_at"]}


@router.get("/api/projects/{project_id}/versioning")
def get_versioning(project_id: str, req: Request, user: str = Depends(deps.me)) -> dict:
    from backend.services import projects
    deps.limited(req, "files_list")
    con = db.connect()
    try:
        projects.require(con, project_id, user, owner=True)
        return _versioning(con, project_id)
    finally:
        con.close()


@router.put("/api/projects/{project_id}/versioning")
def set_versioning(project_id: str, b: VersionSettings, req: Request, user: str = Depends(deps.me)) -> dict:
    from backend.services import project_git, project_history, projects
    deps.limited(req, "snapshots")
    if b.git and not project_git.available():
        raise HTTPException(400, "Git is not installed on this server")
    branch = project_git.check_branch(b.branch)
    con = db.connect()
    try:
        projects.require(con, project_id, user, owner=True)
        old = project_history.settings(con, project_id)
    finally:
        con.close()
    remote = b.remote.strip() if b.remote.strip() == old["remote"] else project_git.check_remote(b.remote)  # resolving runs outside the tx
    with db.tx() as con:
        projects.require(con, project_id, user, owner=True)
        old = project_history.settings(con, project_id)
        # A token is for its host: a new host never gets the previous one.
        kept = old["token"] if _origin(remote) == _origin(old["remote"]) else ""  # a token is kept only for the exact origin it was saved against (both blank counts as that origin): clearing or changing the remote drops it, never rebinds it
        token = kept if b.token is None else project_git.seal(b.token.strip())
        con.execute("INSERT INTO project_versioning (project_id,auto,auto_minutes,auto_keep,git,remote,branch,token,push) VALUES (?,?,?,?,?,?,?,?,?) "
                    "ON CONFLICT(project_id) DO UPDATE SET auto=excluded.auto,auto_minutes=excluded.auto_minutes,auto_keep=excluded.auto_keep,git=excluded.git,"
                    "remote=excluded.remote,branch=excluded.branch,token=excluded.token,push=excluded.push",
                    (project_id, int(b.auto), b.auto_minutes, b.auto_keep, int(b.git), remote, branch, token, int(b.push)))
        if remote != old["remote"] or branch != old["branch"]:  # any remote change (incl. path on the same host) resets push state; token retention above stays origin-based
            con.execute("UPDATE project_versioning SET push_status='',pushed_at='',pushed_hash='' WHERE project_id=?", (project_id,))
        project_history.retain(con, project_id)
        owner = con.execute("SELECT owner FROM projects WHERE id=?", (project_id,)).fetchone()[0]
        out = _versioning(con, project_id)
    quota.invalidate_quota_cache(owner)
    if b.git:
        project_git.schedule(project_id)
    return out


@router.post("/api/projects/{project_id}/versioning/test-token")
async def test_git_token(project_id: str, b: GitTokenTest, req: Request, user: str = Depends(deps.me)) -> dict:
    """Test the token chosen in the version settings against the entered remote, without pushing."""
    from backend.services import project_git, project_history, projects
    deps.limited(req, "snapshots")
    con = db.connect()
    try:
        projects.require(con, project_id, user, owner=True)
        if b.use_global:
            row = con.execute("SELECT u.git_token FROM projects p JOIN users u ON u.name=p.owner WHERE p.id=?", (project_id,)).fetchone()
            sealed, missing = (row[0] if row else ""), "No default token saved in Settings"
        elif b.token and b.token.strip():
            sealed, missing = project_git.seal(b.token.strip()), ""
        elif b.token is None:  # saved project token, but never send it to a new host un-saved
            saved = project_history.settings(con, project_id)
            sealed = saved["token"]
            missing = "No token saved for this project; enter one or choose Default"
            if sealed and b.remote.strip() and _origin(b.remote.strip()) != _origin(saved["remote"]):  # same origin check as on save: a saved token is only ever sent to the origin it was saved against (a malformed URL maps to '' here, clears the copy, and is then rejected by validation below before any token use)
                missing, sealed = "The saved token is for a different repository host; enter a token or choose Default", ""
        else:  # token == "": the dialog has no manual token to test
            sealed, missing = "", "Enter a token first"
    finally:
        con.close()

    async def done(ok: bool, branch_exists: bool, message: str) -> dict:
        await asyncio.to_thread(project_git.log_event, project_id, ok, message)  # disk I/O off the event loop
        return {"ok": ok, "branch_exists": branch_exists, "message": message}

    if not b.remote.strip():  # URL first: message and the dialog's focus target agree
        return await done(False, False, "Enter a repository URL first")
    try:  # validate URL and branch before token presence, in form order
        remote = await asyncio.to_thread(project_git.check_remote, b.remote)  # DNS resolution off the event loop
        branch = project_git.check_branch(b.branch or "main")
    except HTTPException as e:  # invalid input still lands in the log as a plain sentence, not a raw 400
        return await done(False, False, str(e.detail))
    if not sealed:
        return await done(False, False, missing or "No token to test")
    ok, branch_exists, message = await asyncio.to_thread(project_git.test_token, remote, branch, sealed)
    if ok:
        message = "Token test successful" + ("" if branch_exists else f": branch {branch} does not exist on the remote yet")
    return await done(ok, branch_exists, message)


@router.get("/api/projects/{project_id}/versioning/log")
def get_git_log(project_id: str, req: Request, user: str = Depends(deps.me)) -> dict:
    """Recent token test and push outcomes for the log in the version settings (owner only)."""
    from backend.services import project_git, projects
    deps.limited(req, "files_list")
    with closing(db.connect()) as con:
        projects.require(con, project_id, user, owner=True)
        s = _versioning(con, project_id)
    try:
        entries = project_git.read_log(project_id)
    except OSError:
        return {"entries": [], "error": True}  # unreadable log: say so instead of showing an empty one
    if (s["push_status"] or s["pushed_at"]) and len(entries) < 50 and not any(e["msg"].startswith("Push ") for e in entries):  # pre-log push state shows once, until a real push entry exists; never resurrect it after older entries were evicted from the capped log
        entries = [{"ts": s["pushed_at"] if not s["push_status"] else "", "ok": not s["push_status"], "msg": f"Push failed: {s['push_status']}" if s["push_status"] else "Push successful"}, *entries]  # pushed_at only ever holds the last success: no time on a legacy failure
    return {"entries": entries}


@router.post("/api/projects/{project_id}/snapshots/{sid}/{action}")
async def git_version(project_id: str, sid: str, action: str, req: Request, user: str = Depends(deps.me)) -> dict:
    """Commit a version that has no commit yet, or push one that the remote does not have."""
    from backend.services import project_git, projects
    if action not in ("commit", "push"):
        raise HTTPException(404, "Not found")
    deps.limited(req, "snapshots")
    con = db.connect()
    try:
        projects.require(con, project_id, user, owner=True)
        s = _versioning(con, project_id)
        if not con.execute("SELECT 1 FROM project_snapshots WHERE id=? AND project_id=?", (sid, project_id)).fetchone():
            raise HTTPException(404, "Version not found")
    finally:
        con.close()
    if not s["git"] or (action == "push" and not s["remote"]):
        raise HTTPException(400, "Turn on Git and set a remote first" if action == "push" else "Turn on Git first")
    try:
        status = await asyncio.to_thread(project_git.run_now, project_git.commit_version if action == "commit" else project_git.push_version, project_id, sid)
    except TimeoutError as e:
        raise HTTPException(504, "Git timed out") from e
    if status:
        raise HTTPException(409, status)
    return {"ok": True}
