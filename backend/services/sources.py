"""PDFs that belong to the sources of a project, with the highlights and notes its members make in them.

The .bib files stay the only list of sources: a PDF only remembers the citation key and DOI of its entry.
The files live in <files>/<project>/.sources/, a hidden folder no project path can name, so versions, ZIPs, Git and
exports (which read the project_files table) never see them, while whatever removes the project tree removes them too.
"""
from __future__ import annotations

import asyncio
import json
import os
import re
import secrets
import sqlite3
import time
from pathlib import Path
from typing import Any

from fastapi import HTTPException

from backend import config, db, deps, sync
from backend.services import projects, quota, trash, zotero_bib
from backend.services.docfiles import store
from backend.services.sidebar import notify_sidebar

FOLDER = ".sources"
MAX_SOURCES = 2000  # per project
MAX_MARKS = 3000  # per project: they all travel with the list
MAX_MARK_TEXT = 20_000  # characters of one highlight: its quote and the same text by page
KEEP_UNKNOWN = 30 * 86400  # seconds: with an older database restored, the PDFs it does not know may still be wanted
ORPHAN = ".orphan"


def max_bytes() -> int:
    return config.load().MAX_SOURCE_PDF_BYTES


def _name(source_id: str, version: str) -> str:
    return f"{FOLDER}/{source_id}.{version}.pdf"


def _wake(con: sqlite3.Connection, project_id: str) -> None:
    rows = con.execute("SELECT owner FROM projects WHERE id=? UNION SELECT username FROM project_members WHERE project_id=?", (project_id, project_id))
    for row in rows.fetchall():
        notify_sidebar(row[0])


def _get(con: sqlite3.Connection, project_id: str, source_id: str) -> sqlite3.Row:
    row = con.execute("SELECT * FROM sources WHERE id=? AND project_id=? AND removed_at=''", (source_id, project_id)).fetchone()
    if not row:
        raise HTTPException(404, "PDF not found")
    return row


def _owner(con: sqlite3.Connection, project_id: str) -> str:
    return str(con.execute("SELECT owner FROM projects WHERE id=?", (project_id,)).fetchone()[0])


def _payload(row: sqlite3.Row) -> dict[str, Any]:
    return {k: row[k] for k in ("id", "key", "doi", "title", "size", "version", "added_by", "created_at")}


def list_all(project_id: str, user: str) -> dict[str, Any]:
    con = db.connect()
    try:
        projects.require(con, project_id, user)
        rows = con.execute("SELECT * FROM sources WHERE project_id=? AND removed_at='' ORDER BY key, created_at", (project_id,)).fetchall()
        marks: dict[str, list[dict[str, Any]]] = {}
        for r in con.execute("SELECT m.* FROM source_marks m JOIN sources s ON s.id=m.source_id WHERE s.project_id=? AND s.removed_at='' ORDER BY m.page, m.created_at", (project_id,)):
            marks.setdefault(r["source_id"], []).append(_mark(r))
        names = dict(con.execute("SELECT key, name FROM source_names WHERE project_id=?", (project_id,)).fetchall())
        return {"sources": [{**_payload(r), "marks": marks.get(r["id"], [])} for r in rows], "names": names, "max_bytes": max_bytes()}
    finally:
        con.close()


def require_edit(project_id: str, user: str) -> None:
    con = db.connect()
    try:
        projects.require(con, project_id, user, edit=True, note=False)
    finally:
        con.close()


def new_tmp(project_id: str) -> Path:
    tmp = store.tmp_path(project_id, f"{FOLDER}/new.pdf")
    tmp.parent.mkdir(parents=True, exist_ok=True)
    return tmp


def adopt(project_id: str, user: str, tmp: Path, key: str, doi: str, title: str, source_id: str = "") -> dict[str, Any]:
    """Turn a complete, checked PDF in tmp into the PDF of the entry `key`, replacing source_id or else the one the key had.
    The highlights stay: they find their text again."""
    size, version, old = tmp.stat().st_size, secrets.token_hex(6), None
    with db.tx() as con:
        projects.require(con, project_id, user, edit=True, note=False)
        owner = _owner(con, project_id)
        same = con.execute("SELECT * FROM sources WHERE project_id=? AND key=? AND removed_at=''", (project_id, key)).fetchone() if key else None
        old = _get(con, project_id, source_id) if source_id else same
        if old and same and same["id"] != old["id"]:
            raise HTTPException(409, "This entry already has a PDF")
        if same and not source_id and same["doi"].lower() != doi.lower():  # two .bib files may use one key for different works
            raise HTTPException(409, {"code": "key_taken", "key": key, "message": "Another entry with this key has a PDF"})
        if not old and con.execute("SELECT COUNT(*) FROM sources WHERE project_id=?", (project_id,)).fetchone()[0] >= MAX_SOURCES:
            raise HTTPException(409, "Too many PDFs in this project")
        quota.check_quota(owner, size - (old["size"] if old else 0), con)
        source_id = old["id"] if old else db.new_id("s_")
        con.execute("INSERT INTO sources (id,project_id,key,doi,title,size,version,added_by,created_at) VALUES (?,?,?,?,?,?,?,?,?) "
                    "ON CONFLICT(id) DO UPDATE SET key=excluded.key, doi=excluded.doi, title=excluded.title, size=excluded.size, version=excluded.version, "
                    "added_by=excluded.added_by, created_at=excluded.created_at",
                    (source_id, project_id, key, doi, title, size, version, user, db.now_iso()))
        store.publish(tmp, project_id, _name(source_id, version))
        result = _payload(_get(con, project_id, source_id))
        _wake(con, project_id)
    if old:
        store.delete(project_id, _name(old["id"], old["version"]))
    quota.invalidate_quota_cache(owner)
    return result


def assign(project_id: str, user: str, source_id: str, key: str, doi: str, title: str) -> dict[str, Any]:
    """Hand a PDF to another entry, for example after its key was renamed."""
    with db.tx() as con:
        projects.require(con, project_id, user, edit=True, note=False)
        _get(con, project_id, source_id)
        if key and con.execute("SELECT 1 FROM sources WHERE project_id=? AND key=? AND id<>? AND removed_at=''", (project_id, key, source_id)).fetchone():
            raise HTTPException(409, "This entry already has a PDF")
        con.execute("UPDATE sources SET key=?, doi=?, title=? WHERE id=?", (key, doi, title, source_id))
        _wake(con, project_id)
        return _payload(_get(con, project_id, source_id))


async def rename(project_id: str, user: str, path: str, key: str, name: str) -> None:
    """Give the entry `key` of the .bib file `path` another title. A .bib that mirrors Zotero is written anew by each
    sync: names of its entries are kept in the database, and an empty one brings the title back."""
    room = f"{sync.FILE_ROOM}{project_id}/{path}"
    if await asyncio.to_thread(_name_apart, project_id, user, path, key, name):
        return
    if not name:
        raise HTTPException(400, "A title is needed")

    def named(text: str) -> str:
        new = zotero_bib.set_field(text, key, "title", name)
        if new is None:
            raise HTTPException(404, "Entry not found")
        return new

    await sync.edit_doc(room, named)
    await asyncio.to_thread(_titled, project_id, key, name)
    projects.notify(project_id)


def _titled(project_id: str, key: str, title: str) -> None:  # the PDF shows it before the .bib files are read
    with db.tx() as con:
        con.execute("UPDATE sources SET title=? WHERE project_id=? AND key=? AND removed_at=''", (title, project_id, key))


def _require_bib(con: sqlite3.Connection, project_id: str, path: str) -> None:
    if not path.lower().endswith(".bib") or not con.execute("SELECT 1 FROM project_files WHERE project_id=? AND path=?", (project_id, path)).fetchone():
        raise HTTPException(404, f"{path} is not in the project")
    if con.execute("SELECT 1 FROM zotero_links WHERE project_id=? AND path=?", (project_id, path)).fetchone():
        raise HTTPException(409, "This file follows a Zotero library. Remove the entry there.")


async def remove(project_id: str, user: str, path: str, key: str, source_id: str, name: str) -> str:
    """Put a source into the user's trash: its entry in the .bib file `path`, its PDF with all highlights, or both."""
    def check() -> None:
        con = db.connect()
        try:
            projects.require(con, project_id, user, edit=True, note=False)
            if key:
                _require_bib(con, project_id, path)
            if source_id:
                _get(con, project_id, source_id)
        finally:
            con.close()

    def file_away(entry: str, following: str) -> str:
        with db.tx() as con:
            projects.require(con, project_id, user, edit=True)
            if source_id:
                _get(con, project_id, source_id)
                con.execute("UPDATE sources SET removed_at=? WHERE id=?", (db.now_iso(), source_id))
            _wake(con, project_id)
            place = json.dumps({"path": path, "following": following})
            return trash.archive(con, user, "source", name if key else name + ".pdf", entry.encode(), project_id, source_id, place)

    await asyncio.to_thread(check)
    entry = following = ""

    def cut(text: str) -> str:
        nonlocal entry, following
        found = zotero_bib.cut_entry(text, key)
        if found is None:
            raise HTTPException(404, "Entry not found")
        rest, entry, following = found
        return rest

    if key:
        await sync.edit_doc(f"{sync.FILE_ROOM}{project_id}/{path}", cut)
    try:
        trash_id = await asyncio.to_thread(file_away, entry, following)
    except Exception:
        if entry:
            await _put_entry(project_id, path, entry, following)
        raise
    quota.invalidate_quota_cache(user)
    notify_sidebar(user)
    projects.notify(project_id)
    return trash_id


async def _put_entry(project_id: str, path: str, entry: str, following: str) -> None:
    await sync.edit_doc(f"{sync.FILE_ROOM}{project_id}/{path}", lambda text: zotero_bib.put_entry(text, entry, following))


async def restore(user: str, trash_id: str) -> dict[str, str] | None:
    """Bring a source back from the trash; None: the trash holds no such source."""
    def look() -> tuple[str, str, str, dict[str, str]] | None:
        con = db.connect()
        try:
            row = con.execute("SELECT * FROM trash_entries WHERE id=? AND owner=? AND kind='source'", (trash_id, user)).fetchone()
            if not row:
                return None
            projects.require(con, row["project_id"], user, edit=True)
            place, entry = json.loads(row["line"]), bytes(row["content"]).decode()
            if entry:
                _require_bib(con, row["project_id"], place["path"])
            return row["project_id"], row["name"], entry, place
        finally:
            con.close()

    def finish(project_id: str) -> None:
        with db.tx() as con:
            row = con.execute("DELETE FROM trash_entries WHERE id=? RETURNING doc_id", (trash_id,)).fetchone()
            pdf = row and con.execute("SELECT * FROM sources WHERE id=? AND project_id=?", (row[0], project_id)).fetchone()
            if pdf:
                taken = pdf["key"] and con.execute("SELECT 1 FROM sources WHERE project_id=? AND key=? AND id<>? AND removed_at=''", (project_id, pdf["key"], pdf["id"])).fetchone()
                con.execute("UPDATE sources SET removed_at='', key=? WHERE id=?", ("" if taken else pdf["key"], pdf["id"]))
            _wake(con, project_id)

    found = await asyncio.to_thread(look)
    if found is None:
        return None
    project_id, name, entry, place = found
    if entry:
        await _put_entry(project_id, place["path"], entry, place["following"])
    await asyncio.to_thread(finish, project_id)
    quota.invalidate_quota_cache(user)
    notify_sidebar(user)
    projects.notify(project_id)
    return {"kind": "source", "name": name, "project_id": project_id, "doc_id": ""}


def _name_apart(project_id: str, user: str, path: str, key: str, name: str) -> bool:
    """True when the name is stored in the database, because the file mirrors a Zotero library."""
    with db.tx() as con:
        projects.require(con, project_id, user, edit=True)
        if not path.lower().endswith(".bib") or not con.execute("SELECT 1 FROM project_files WHERE project_id=? AND path=?", (project_id, path)).fetchone():
            raise HTTPException(404, "File not found")
        linked = con.execute("SELECT 1 FROM zotero_links WHERE project_id=? AND path=?", (project_id, path)).fetchone()
        if not name or not linked:
            con.execute("DELETE FROM source_names WHERE project_id=? AND key=?", (project_id, key))
        elif con.execute("SELECT COUNT(*) FROM source_names WHERE project_id=? AND key<>?", (project_id, key)).fetchone()[0] >= MAX_SOURCES:
            raise HTTPException(409, "Too many named sources in this project")
        else:
            con.execute("INSERT INTO source_names (project_id,key,name) VALUES (?,?,?) ON CONFLICT(project_id,key) DO UPDATE SET name=excluded.name", (project_id, key, name))
        if linked:
            _wake(con, project_id)
    return bool(linked)


def purge_removed() -> int:
    """Delete the PDFs whose trash entry is gone."""
    with db.tx() as con:
        rows = con.execute("DELETE FROM sources WHERE removed_at<>'' AND NOT EXISTS (SELECT 1 FROM trash_entries t WHERE t.kind='source' AND t.doc_id=sources.id) "
                           "RETURNING id, project_id, version").fetchall()  # the marks go too
        owners = {_owner(con, r["project_id"]) for r in rows}
    for r in rows:
        store.delete(r["project_id"], _name(r["id"], r["version"]))
    for owner in owners:
        quota.invalidate_quota_cache(owner)
    return len(rows)


def pdf_path(project_id: str, user: str, source_id: str) -> tuple[Path, str]:
    con = db.connect()
    try:
        projects.require(con, project_id, user)
        row = _get(con, project_id, source_id)
    finally:
        con.close()
    path = store.doc_path(project_id, _name(row["id"], row["version"]))
    if not path.is_file():
        raise HTTPException(404, "PDF not found")
    return path, (re.sub(r"[^\w.-]+", "-", row["key"]).strip(".-") or "source") + ".pdf"


def reap_files() -> int:
    """At startup: files that no row names. Interrupted uploads go at once, whole PDFs a while after they were first found here."""
    con = db.connect()
    try:
        known = {(r["project_id"], Path(_name(r["id"], r["version"])).name) for r in con.execute("SELECT id,project_id,version FROM sources")}
    finally:
        con.close()
    count = 0
    for path in deps.get_files_dir().glob(f"p_*/{FOLDER}/*"):
        name = path.name.removesuffix(ORPHAN)
        if (path.parent.parent.name, name) in known:
            if name != path.name:
                path.replace(path.with_name(name))  # the newer database is back
        elif ".tmp." in name or name != path.name and time.time() - path.stat().st_mtime > KEEP_UNKNOWN:
            path.unlink(missing_ok=True)
            count += 1
        elif name == path.name:
            os.utime(path.replace(path.with_name(name + ORPHAN)))  # its time is now the start of the wait
    return count


# --- Highlights and notes: whoever may open the project sees them and may add some ---

def _mark(row: sqlite3.Row) -> dict[str, Any]:
    return {**{k: row[k] for k in ("id", "username", "label", "quote", "note", "created_at")}, "quoted": bool(row["quoted"]), "spots": json.loads(row["spots"])}


def add_mark(project_id: str, user: str, source_id: str, quote: str, spots: list[dict[str, Any]], label: str, note: str, quoted: bool) -> dict[str, Any]:
    with db.tx() as con:
        projects.require(con, project_id, user)
        _get(con, project_id, source_id)
        stored = json.dumps(spots, ensure_ascii=False)
        quota.check_quota(_owner(con, project_id), len((quote + stored + note).encode()), con)
        if con.execute("SELECT COUNT(*) FROM source_marks m JOIN sources s ON s.id=m.source_id WHERE s.project_id=?", (project_id,)).fetchone()[0] >= MAX_MARKS:
            raise HTTPException(409, "Too many highlights in this project")
        mark_id = db.new_id("m_")
        con.execute("INSERT INTO source_marks (id,source_id,username,page,label,quote,spots,note,quoted,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
                    (mark_id, source_id, user, spots[0]["page"], label, quote, stored, note, int(quoted), db.now_iso()))
        _wake(con, project_id)
        return _mark(_mark_row(con, project_id, source_id, mark_id))


def _mark_row(con: sqlite3.Connection, project_id: str, source_id: str, mark_id: str) -> sqlite3.Row:
    _get(con, project_id, source_id)
    row = con.execute("SELECT * FROM source_marks WHERE id=? AND source_id=?", (mark_id, source_id)).fetchone()
    if not row:
        raise HTTPException(404, "Highlight not found")
    return row


def update_mark(project_id: str, user: str, source_id: str, mark_id: str, note: str | None, quoted: bool | None) -> dict[str, Any]:
    with db.tx() as con:
        projects.require(con, project_id, user)
        row = _mark_row(con, project_id, source_id, mark_id)
        if note is not None and row["username"] != user:
            raise HTTPException(403, "Only its author can change a note")
        note = row["note"] if note is None else note
        quota.check_quota(_owner(con, project_id), len(note.encode()) - len(row["note"].encode()), con)
        con.execute("UPDATE source_marks SET note=?, quoted=? WHERE id=?", (note, row["quoted"] if quoted is None else int(quoted), mark_id))
        _wake(con, project_id)
        return _mark(_mark_row(con, project_id, source_id, mark_id))


def delete_mark(project_id: str, user: str, source_id: str, mark_id: str) -> None:
    with db.tx() as con:
        role = projects.require(con, project_id, user)
        row = _mark_row(con, project_id, source_id, mark_id)
        if row["username"] != user and role != "owner":
            raise HTTPException(403, "Only its author or the project owner can delete a highlight")
        con.execute("DELETE FROM source_marks WHERE id=?", (mark_id,))
        _wake(con, project_id)
