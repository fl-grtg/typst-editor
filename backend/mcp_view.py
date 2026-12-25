"""A project as seen in a proposal or a saved version. Never materialize it on disk."""
from __future__ import annotations

import base64
import posixpath
from contextlib import closing

from fastapi import HTTPException

from backend import db, textdiff
from backend import mcp_fs as fs
from backend.services import change_packages as cp
from backend.services import project_files, project_history, projects


def project(ctx: fs.Ctx, path: str) -> dict:
    parts, _ = fs._segs(path)
    node = fs.resolve(ctx, "/" + parts[0] if parts else "/")
    if node["kind"] != "project":
        raise fs.err(400, "bad_path", "Name a project or an entry in it")
    return node


def rebase(f, current):
    if current is None or f["action"] != "modify" or f.get("binary"):
        raise fs.err(409, "proposal_conflict", "Original changed", path=f["path"])
    for change in f["changes"]:
        old, new = change["old_string"], change["new_string"]
        if old in new and current.count(new) > f["base"].count(new):
            raise fs.err(409, "proposal_conflict", "Insertion already applied", path=f["path"])
    return cp.apply_changes(current, f["changes"])


class View:
    def __init__(self, ctx: fs.Ctx, path: str, package: str | list[str] = "", snapshot: str = ""):
        if package and snapshot:
            raise fs.err(400, "bad_request", "Choose package or snapshot, not both")
        self.root = project(ctx, path)
        self.pid = self.root["project_id"]
        self.top = self.root["path"].rstrip("/") + "/"
        self.meta: dict = {}
        self.nodes: dict[str, dict] = {}
        with project_files.lock(self.pid), closing(db.connect()) as con:
            con.execute("BEGIN")
            projects.require(con, self.pid, ctx.user)
            if snapshot:
                row = con.execute("SELECT content FROM project_snapshots WHERE project_id=? AND id=?", (self.pid, snapshot)).fetchone()
                if not row:
                    raise fs.err(404, "not_found", "No such project version")
                state = project_history.load(row[0])
                self.meta = {"snapshot": snapshot}
                for d in state["documents"]:
                    self.document(d["id"], d["folder"], d["title"], d["content"].encode())
                for name, encoded in state["files"].items():
                    self.file(name, base64.b64decode(encoded))
                return
            docs = {}
            for d in con.execute("SELECT id,folder,title FROM docs WHERE project_id=? AND trashed=0", (self.pid,)):
                docs[d["id"]] = self.document(d["id"], d["folder"], d["title"])
            for f in project_files.listing(con, self.pid):
                self.file(f["path"])
            if package:
                ids = [package] if isinstance(package, str) else package
                revisions = {}
                pending: dict = {}
                for pid in ids:
                    pkg = cp.get(con, self.pid, pid)
                    if not pkg["open"]:
                        raise fs.err(409, "proposal_closed", "This proposal is complete", package=pid)
                    revisions[pid] = pkg["revision"]
                    for f in pkg["files"]:
                        previous = pending.get(cp.key(f))
                        if previous:
                            if (f["action"] != "modify" or previous["action"] != "modify" or f.get("binary")
                                    or previous.get("binary") or previous["base"] != f["base"]):
                                raise fs.err(409, "proposal_conflict", "Incompatible proposed operations", package=pid)
                            previous["changes"].extend(f["changes"])
                            previous["content"] = cp.apply_changes(f["base"], previous["changes"])
                        else:
                            pending[cp.key(f)] = f
                self.meta = {"package": ids[0], "revision": revisions[ids[0]]} if len(ids) == 1 else {"revisions": revisions}
                for change in pending.values():
                    self.overlay(con, docs, change)

    def document(self, did, folder, title, data=None):
        name = posixpath.join(folder or "", title)
        self.nodes[name] = {**self.root, "kind": "doc", "doc_id": did, "folder": folder or "", "title": title,
                            "path": self.top + name, "data": data}
        return name

    def file(self, name, data=None):
        self.nodes[name] = {**self.root, "kind": "file", "name": name, "folder": posixpath.dirname(name),
                            "path": self.top + name, "data": data}

    def overlay(self, con, docs, f):
        document = f["kind"] == "document"
        old = docs.get(f.get("doc_id")) if document else f["path"]
        action = f["action"]
        text = f.get("content")
        if action != "add":
            node = self.nodes.pop(old, None)
            current = cp.snapshot(con, self.pid, f)
            if current != f.get("base"):
                text = rebase(f, current)
            if not node or action == "delete":
                return
        if document:
            folder = f.get("folder") if f.get("folder") is not None else (node["folder"] if action != "add" else "")
            title = f.get("target") or node["title"]
            target = posixpath.join(folder, title)
        else:
            target = f["target"] if action == "rename" else old
        if any(p.casefold() == target.casefold() for p in self.nodes):
            raise fs.err(409, "proposal_conflict", "Destination already exists", path=target)
        data = base64.b64decode(text) if f.get("binary") else text.encode()
        if document:
            self.document(f["doc_id"], folder, title, data)
        else:
            self.file(target, data)

    def lookup(self, path: str) -> dict | None:
        parts, _ = fs._segs(path)
        if not parts or parts[0] != self.root["pname"]:
            raise fs.err(400, "bad_path", "Use the canonical project path", project=self.root["path"])
        name = "/".join(parts[1:])
        hits = [n for p, n in self.nodes.items() if p.casefold() == name.casefold()]
        if not hits and name.lower().endswith(".typ"):
            hits = [n for p, n in self.nodes.items() if n["kind"] == "doc" and p.casefold() == name[:-4].casefold()]
        if not hits:
            return None
        if len(hits) != 1:
            raise fs.err(404, "not_found", "Missing or ambiguous path in this version", path=path, **self.meta)
        return hits[0]

    def resolve(self, path: str) -> dict:
        node = self.lookup(path)
        if not node:
            raise fs.err(404, "not_found", "Missing path in this version", path=path, **self.meta)
        return node

    def entries(self, path, depth):
        prefix = "/".join(fs._segs(path)[0][1:])
        items = [{"path": p, "kind": n["kind"]} for p, n in self.nodes.items()]
        entries = fs._tree(items, prefix, depth)
        if prefix and not entries:
            node = self.resolve(path)
            return {"path": node["path"], "version": fs.version(fs.read_bytes(node)), **self.meta}
        return {"path": path, **self.meta, "entries": [{**e, "path": self.top + e["path"]} for e in entries[:fs.LIST_MAX]]}

    def search(self, path, query, kind):
        prefix = "/".join(fs._segs(path)[0][1:])
        hits = []
        if not query.strip():
            raise fs.err(400, "bad_request", "Enter a query")
        for name, n in self.nodes.items():
            if (kind and kind != n["kind"]) or (prefix and name != prefix and not name.startswith(prefix + "/")):
                continue
            text = fs.read_bytes(n).decode(errors="replace") if n["kind"] == "doc" or fs.is_text(name) else ""
            for i, line in enumerate([name, *text.splitlines()]):
                if query.casefold() in line.casefold():
                    hits.append({"path": n["path"], "kind": n["kind"], "line": i, "snippet": line[:300]})
                    break
            if len(hits) == fs.SEARCH_MAX:
                break
        return {"hits": hits, **self.meta}

    def source(self, node, cap):
        data = fs.read_bytes(node)
        files = [(project_files.entry(node["folder"]), data)]
        size = len(data)
        for p, n in self.nodes.items():
            if n["kind"] == "file":
                blob = fs.read_bytes(n)
                size += len(blob)
                if size > cap:
                    raise HTTPException(413, "Project too large to compile")
                files.append((p, blob))
        return data.decode(), files, []


def restore_ops(ctx, saved: View) -> list[dict]:
    live = View(ctx, saved.top)
    docs = {n["doc_id"]: n for n in live.nodes.values() if n["kind"] == "doc"}
    retained = {n["doc_id"] for n in saved.nodes.values() if n["kind"] == "doc"}
    ops: list[dict] = []
    for p, n in live.nodes.items():
        keep = n["doc_id"] in retained if n["kind"] == "doc" else saved.nodes.get(p, {}).get("kind") == "file"
        if not keep:
            ops.append({"op": "delete", "path": n["path"]})
    for p, n in saved.nodes.items():
        current = docs.get(n["doc_id"]) if n["kind"] == "doc" else live.nodes.get(p)
        if current and current["kind"] == n["kind"]:
            if current["path"] != n["path"]:
                ops.append({"op": "move", "path": current["path"], "to": n["path"], "fix_refs": False})
            if fs.read_bytes(current) == n["data"]:
                continue
        write = {"op": "write", "path": n["path"], "data": n["data"], "restore_kind": n["kind"],
                 "text": n["kind"] == "doc" or fs.is_text(p)}
        if n["kind"] == "file" and not current:
            # The exact saved file takes precedence over a live document's optional .typ alias.
            write["node"] = fs._new_file(fs.resolve(ctx, n["path"], create=True), p)
        elif n["kind"] == "doc" and not current and p in live.nodes and live.nodes[p].get("doc_id") in retained:
            raise fs.err(409, "conflict", "Another entry occupies the saved document path", path=n["path"])
        ops.append(write)
    return ops


def preview(ctx, path, plan):
    view = View(ctx, path)
    docs = {n["doc_id"]: p for p, n in view.nodes.items() if n["kind"] == "doc"}
    with closing(db.connect()) as con:
        for f in plan["files"]:
            f["base"] = f.pop("preview_base")
            view.overlay(con, docs, f)
    view.meta = {"revision": plan["revision"], "selected": plan["selected"]}
    return view


def diff(ctx, path, before, after, context):
    def side(ref):
        kind, _, value = ref.partition(":")
        if ref == "live":
            return View(ctx, path)
        if kind not in ("package", "snapshot") or not value:
            raise fs.err(400, "bad_request", "Use live, package:<id> or snapshot:<id>")
        return View(ctx, path, **{kind: value})

    a, b = side(before), side(after)
    prefix = "/".join(fs._segs(path)[0][1:])
    targets = {n["path"].removeprefix(view.top) for view in (a, b) if (n := view.lookup(path))}
    changes = []
    for p in sorted(a.nodes.keys() | b.nodes.keys()):
        if prefix and p not in targets and not p.startswith(prefix + "/"):
            continue
        left = fs.read_bytes(a.nodes[p]) if p in a.nodes else None
        right = fs.read_bytes(b.nodes[p]) if p in b.nodes else None
        if left == right:
            continue
        change = {"path": a.top + p, "status": "added" if left is None else "deleted" if right is None else "modified"}
        if p in targets:
            try:
                change["diff"] = "".join(textdiff.unified((left or b"").decode().splitlines(True),
                                                          (right or b"").decode().splitlines(True), before, after, context))
            except UnicodeDecodeError:
                change["binary"] = True
        changes.append(change)
    return {"before": a.meta, "after": b.meta, "changes": changes}
