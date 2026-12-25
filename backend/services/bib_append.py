"""Add one entry to a project's .bib under the project's file lock (Zotero cite, citation lookup)."""
from __future__ import annotations

import asyncio
import re
import sqlite3
from collections.abc import Callable

from fastapi import HTTPException

from backend import db, sync
from backend.services import project_files, projects, quota, zotero_bib
from backend.services.docfiles import check_depth

BIB_SUFFIX = (".bib", ".yaml", ".yml")
# pick(files): path -> bytes of every project bibliography file, live text included. Returns (key, path, entry):
# an entry text to append, or None to cite the entry that is already in `path`.
Pick = Callable[[dict[str, bytes]], tuple[str, str, str | None]]


class _Moved(Exception):
    """The file or its live room changed between the two locks: look again."""


def bib_path(path: str) -> str:
    cleaned = project_files.clean(path, new=False)
    if not cleaned.lower().endswith(".bib"):
        raise HTTPException(400, "Citations can only be added to a .bib file")
    return cleaned


def valid_text(path: str, raw: bytes) -> str:
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError as exc:
        raise HTTPException(409, f"{path} is not valid UTF-8 - save it as UTF-8 before adding citations") from exc
    try:
        zotero_bib.parse(text, strict=True, allow_macros=True)
    except ValueError as exc:
        raise HTTPException(409, f"{path} has a BibLaTeX syntax error near: {exc} - fix it before adding citations") from exc
    return text


def _tail(text: str, entry: str) -> str:
    """What to append: one empty line before the entry, nothing of the text removed (a co-author's cursor may be there)."""
    if not text.strip() or re.search(r"\n[ \t\r]*\n\Z", text):
        return entry + "\n"
    return ("\n" if text.endswith("\n") else "\n\n") + entry + "\n"


def _version(con: sqlite3.Connection, project_id: str, path: str) -> str:
    row = con.execute("SELECT version FROM project_files WHERE project_id=? AND path=?", (project_id, path)).fetchone()
    return row["version"] if row else ""


def _try(project_id: str, user: str, target: str, pick: Pick, room: sync.Room | None) -> tuple[dict, str | None]:
    """One attempt; the caller holds the save lock of the open room. Returns the answer and the owner when a file was written."""
    backups: project_files.Backups = {}
    room_key = f"{sync.FILE_ROOM}{project_id}/{target}"
    with project_files.lock(project_id):
        try:
            with db.tx() as con:
                projects.require(con, project_id, user, edit=True)
                paths = [r["path"] for r in con.execute("SELECT path FROM project_files WHERE project_id=? ORDER BY path", (project_id,))]
                files = {p: project_files.read(project_id, p) for p in paths if p.lower().endswith(BIB_SUFFIX)}
                key, path, entry = pick(files)
                if entry is None:
                    return {"key": key, "bib_path": path, "added": False, "version": _version(con, project_id, path)}, None
                text = ""
                if target in files:
                    text = valid_text(target, files[target])
                    if con.execute("SELECT 1 FROM zotero_links WHERE project_id=? AND path=?", (project_id, target)).fetchone():
                        raise HTTPException(409, "This .bib mirrors a Zotero library: add the item there, or cite into another .bib")
                else:
                    check_depth(target)
                owner = project_files.owner_of(con, project_id)
                done = {"key": key, "bib_path": target, "added": True}
                if room is None:
                    if target in files and sync.rooms.get(room_key) is not None:
                        raise _Moved  # opened meanwhile
                    data = (text + _tail(text, entry)).encode("utf-8")
                    done["version"] = project_files.put(con, project_id, target, data, backups)
                    quota.check_quota(owner, 0, con)
                    return done, owner
                if room.base != _version(con, project_id, target):
                    raise _Moved
                quota.check_quota(owner, len(entry.encode("utf-8")) + 3, con)
                sync.append_text(room_key, room, user, lambda live: _tail(live, entry))
                return done, None
        except Exception:
            project_files.undo(backups)
            raise


def _add(project_id: str, user: str, target: str, pick: Pick) -> dict:
    key = f"{sync.FILE_ROOM}{project_id}/{target}"
    for _ in range(5):
        with sync.held(key) as room:
            if room and not sync.catch_up(key, room):
                room = None  # the file is gone or not text: the flusher closes this room
            try:
                done, owner = _try(project_id, user, target, pick, room)
            except _Moved:
                continue
        if done["added"] and room:
            sync.saved_or_raise(room, sync.persist(key))  # also notifies, like any live edit
            done["version"] = room.base
        if owner is not None:
            quota.invalidate_quota_cache(owner)
            projects.notify(project_id)
        return done
    raise HTTPException(409, "File changed meanwhile; try again")


async def add_entry(project_id: str, user: str, target: str, pick: Pick) -> dict:
    """An open file gets the entry as a live edit, at the end of what its editors see right now. Written to the disk
    instead, it would have to be merged with their typing, and one side could lose."""
    key = f"{sync.FILE_ROOM}{project_id}/{target}"
    try:
        return await asyncio.to_thread(_add, project_id, user, target, pick)
    finally:
        await sync.send_state(key)  # also when only the save failed: the edit is live
