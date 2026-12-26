"""Comments whose marked passage is gone from the text: noted when first missed, deleted a day later."""
from __future__ import annotations

import base64
import logging
from datetime import UTC, datetime, timedelta

from pycrdt import StickyIndex, Text

from backend import db, sync
from backend.services import change_packages
from backend.services.sidebar import emit_doc

log = logging.getLogger("typst.main")

KEEP = timedelta(days=1)  # an undo or a restored version may bring the passage back


def _marks_text(room: sync.Room, encoded: str) -> bool | None:
    """Whether the stored range still holds text; None when it cannot be read."""
    try:
        start, end = (StickyIndex.decode(base64.b64decode(part), room.doc.get("typst", type=Text)).get_index() for part in encoded.split("."))
    except Exception:  # a range of an older state of the file
        return None
    return start < end


def _lost(key: str, rows: list) -> set[str]:
    """Ids of the comments in one text whose passage is gone. An edited passage still counts as there."""
    text = sync._store(key).get_room_state(key)[1]
    flat = " ".join(text.split())
    missing = [r for r in rows if " ".join((r["anchor_quote"] or r["quote"]).split()) not in flat]
    if not any(r["anchor_range"] for r in missing):
        return {r["id"] for r in missing}
    room = sync._load(key)
    return {r["id"] for r in missing if not (r["anchor_range"] and _marks_text(room, r["anchor_range"]))}


def sweep(now: datetime | None = None) -> int:
    now = now or datetime.now(UTC)
    con = db.connect()
    try:
        rows = con.execute(
            "SELECT c.id, c.doc_id, c.path, c.quote, c.anchor_quote, c.anchor_range, c.lost_at, d.project_id FROM comments c JOIN docs d ON d.id=c.doc_id "
            "WHERE c.parent_id IS NULL AND c.package_id='' AND c.suggestion_status='' AND c.quote<>'' AND d.trashed=0 "
            "AND (c.path='' OR EXISTS (SELECT 1 FROM project_files f WHERE f.project_id=d.project_id AND f.path=c.path))").fetchall()
    finally:
        con.close()
    texts: dict[str, list] = {}
    for row in rows:
        texts.setdefault(f"{sync.FILE_ROOM}{row['project_id']}/{row['path']}" if row["path"] else row["doc_id"], []).append(row)
    deleted = 0
    for key, comments in texts.items():
        try:
            lost = _lost(key, comments)
        except Exception as exc:
            log.warning("lost comments: %s skipped: %s", key, type(exc).__name__)
            continue
        changed = [r for r in comments if (r["id"] in lost) != bool(r["lost_at"]) or r["lost_at"] and datetime.fromisoformat(r["lost_at"]) <= now - KEEP]
        if not changed:
            continue
        gone = []
        with db.tx() as con:
            for r in changed:
                if r["id"] not in lost:
                    con.execute("UPDATE comments SET lost_at='' WHERE id=?", (r["id"],))
                elif not r["lost_at"]:
                    con.execute("UPDATE comments SET lost_at=? WHERE id=?", (now.isoformat(), r["id"]))
                else:
                    change_packages.delete_live_comment(con, r["id"])
                    gone.append(r)
            docs = {d for r in gone for (d,) in (con.execute("SELECT id FROM docs WHERE project_id=?", (r["project_id"],)).fetchall() if r["path"] else [(r["doc_id"],)])}
        deleted += len(gone)
        for doc_id in docs:
            emit_doc(doc_id, "comment", guests=not key.startswith(sync.FILE_ROOM))
    return deleted
