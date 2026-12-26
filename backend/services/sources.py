"""PDFs that belong to the sources of a project, with the highlights and notes people make in them.

The .bib files stay the only list of sources: a PDF only remembers the citation key and DOI of its entry.
The files live in <files>/<project>/.sources/, a hidden folder no project path can name, so versions, ZIPs, Git and
exports (which read the project_files table) never see them, while whatever removes the project tree removes them too.
"""
from __future__ import annotations

import json
import os
import re
import secrets
import sqlite3
import time
from pathlib import Path
from typing import Any

from fastapi import HTTPException

from backend import config, db, deps
from backend.services import projects, quota
from backend.services.docfiles import store
from backend.services.sidebar import notify_sidebar

FOLDER = ".sources"
MAX_SOURCES = 2000  # per project
MAX_MARKS = 500  # per person and PDF
MAX_MARK_TEXT = 20_000  # characters of one highlight: its quote and the same text by page
KEEP_UNKNOWN = 30 * 86400  # seconds: with an older database restored, the PDFs it does not know may still be wanted
ORPHAN = ".orphan"
COLORS = ("yellow", "green", "blue", "pink")


def max_bytes() -> int:
    return config.load().MAX_SOURCE_PDF_BYTES


def _name(source_id: str, version: str) -> str:
    return f"{FOLDER}/{source_id}.{version}.pdf"


def _wake(con: sqlite3.Connection, project_id: str) -> None:
    rows = con.execute("SELECT owner FROM projects WHERE id=? UNION SELECT username FROM project_members WHERE project_id=?", (project_id, project_id))
    for row in rows.fetchall():
        notify_sidebar(row[0])


def _get(con: sqlite3.Connection, project_id: str, source_id: str) -> sqlite3.Row:
    row = con.execute("SELECT * FROM sources WHERE id=? AND project_id=?", (source_id, project_id)).fetchone()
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
        rows = con.execute("SELECT s.*, (SELECT COUNT(*) FROM source_marks m WHERE m.source_id=s.id AND (m.shared=1 OR m.username=?)) AS marks "
                           "FROM sources s WHERE s.project_id=? ORDER BY s.key, s.created_at", (user, project_id)).fetchall()
        return {"sources": [{**_payload(r), "marks": r["marks"]} for r in rows], "max_bytes": max_bytes()}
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
        same = con.execute("SELECT * FROM sources WHERE project_id=? AND key=?", (project_id, key)).fetchone() if key else None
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
        if key and con.execute("SELECT 1 FROM sources WHERE project_id=? AND key=? AND id<>?", (project_id, key, source_id)).fetchone():
            raise HTTPException(409, "This entry already has a PDF")
        con.execute("UPDATE sources SET key=?, doi=?, title=? WHERE id=?", (key, doi, title, source_id))
        _wake(con, project_id)
        return _payload(_get(con, project_id, source_id))


def remove(project_id: str, user: str, source_id: str) -> None:
    with db.tx() as con:
        projects.require(con, project_id, user, edit=True, note=False)
        row = _get(con, project_id, source_id)
        owner = _owner(con, project_id)
        con.execute("DELETE FROM sources WHERE id=?", (source_id,))  # its marks go with it
        _wake(con, project_id)
    store.delete(project_id, _name(row["id"], row["version"]))
    quota.invalidate_quota_cache(owner)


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


# --- Highlights and notes: private to their author unless shared with the project ---

def _mark(row: sqlite3.Row, user: str) -> dict[str, Any]:
    return {**{k: row[k] for k in ("id", "username", "quote", "color", "note", "created_at")}, "shared": bool(row["shared"]),
            "mine": row["username"] == user, "spots": json.loads(row["spots"])}


def marks(project_id: str, user: str, source_id: str) -> list[dict[str, Any]]:
    con = db.connect()
    try:
        projects.require(con, project_id, user)
        _get(con, project_id, source_id)
        rows = con.execute("SELECT * FROM source_marks WHERE source_id=? AND (username=? OR shared=1) ORDER BY page, created_at", (source_id, user)).fetchall()
        return [_mark(r, user) for r in rows]
    finally:
        con.close()


def add_mark(project_id: str, user: str, source_id: str, quote: str, spots: list[dict[str, Any]], color: str, note: str, shared: bool) -> dict[str, Any]:
    with db.tx() as con:
        projects.require(con, project_id, user)
        _get(con, project_id, source_id)
        stored = json.dumps(spots, ensure_ascii=False)
        quota.check_quota(_owner(con, project_id), len((quote + stored + note).encode()), con)
        if con.execute("SELECT COUNT(*) FROM source_marks WHERE source_id=? AND username=?", (source_id, user)).fetchone()[0] >= MAX_MARKS:
            raise HTTPException(409, "Too many highlights in this PDF")
        mark_id = db.new_id("m_")
        con.execute("INSERT INTO source_marks (id,source_id,username,page,quote,spots,color,note,shared,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
                    (mark_id, source_id, user, spots[0]["page"], quote, stored, color, note, int(shared), db.now_iso()))
        if shared:
            _wake(con, project_id)
        return _mark(con.execute("SELECT * FROM source_marks WHERE id=?", (mark_id,)).fetchone(), user)


def _own_mark(con: sqlite3.Connection, project_id: str, user: str, source_id: str, mark_id: str) -> sqlite3.Row:
    _get(con, project_id, source_id)
    row = con.execute("SELECT * FROM source_marks WHERE id=? AND source_id=? AND (username=? OR shared=1)", (mark_id, source_id, user)).fetchone()
    if not row:
        raise HTTPException(404, "Highlight not found")
    return row


def update_mark(project_id: str, user: str, source_id: str, mark_id: str, changes: dict[str, Any]) -> dict[str, Any]:
    with db.tx() as con:
        projects.require(con, project_id, user)
        row = _own_mark(con, project_id, user, source_id, mark_id)
        if row["username"] != user:
            raise HTTPException(403, "Only its author can change a highlight")
        new = {"color": row["color"], "note": row["note"], "shared": row["shared"], **changes}
        quota.check_quota(_owner(con, project_id), len(new["note"].encode()) - len(row["note"].encode()), con)
        con.execute("UPDATE source_marks SET color=?, note=?, shared=? WHERE id=?", (new["color"], new["note"], int(new["shared"]), mark_id))
        if new["shared"] or row["shared"]:
            _wake(con, project_id)
        return _mark(con.execute("SELECT * FROM source_marks WHERE id=?", (mark_id,)).fetchone(), user)


def delete_mark(project_id: str, user: str, source_id: str, mark_id: str) -> None:
    with db.tx() as con:
        role = projects.require(con, project_id, user)
        row = _own_mark(con, project_id, user, source_id, mark_id)
        if row["username"] != user and role != "owner":
            raise HTTPException(403, "Only its author or the project owner can delete a highlight")
        con.execute("DELETE FROM source_marks WHERE id=?", (mark_id,))
        if row["shared"]:
            _wake(con, project_id)
