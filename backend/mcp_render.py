"""Agent render tools: compile check, page images, exports and transfer links."""
from __future__ import annotations

import asyncio
import base64
import mimetypes

from fastapi import HTTPException

from backend import render
from backend.mcp_fs import Ctx, err, fake_request, need_write, read_bytes, resolve, version
from backend.mcp_view import View
from backend.routers import projects, transfer
from backend.services import doc_export, project_files

INLINE_MAX = 128 * 1024


def _doc(ctx: Ctx, path: str, view=None) -> dict:
    node = view.resolve(path) if view else resolve(ctx, path)
    if node["kind"] != "doc":
        raise err(400, "bad_path", "Only documents can be rendered", hint="name a document path")
    return node


def _label(file: str | None, node: dict) -> str | None:
    """Diagnostics name agent paths: the compile entry (F/__doc__.typ) is the document, other files their project path."""
    if not file:
        return file
    parts = file.replace("\\", "/").split("/")
    for i, seg in enumerate(parts):
        if seg.startswith(("check-doc-", "export-doc-", "mcp-view-")):
            parts = parts[i + 1:]
            break
    rel = "/".join(parts).lstrip("/")
    if rel == project_files.entry(node["folder"]):
        return node["path"]
    return rel if rel.startswith("@") else f"/{node['pname']}/{rel}"


def _compile_error(e: HTTPException, node: dict) -> HTTPException:
    """Diagnostics name the document by its path instead of the compile entry file."""
    d: dict = e.detail if isinstance(e.detail, dict) else {"message": str(e.detail)}
    diags = [{**x, "file": _label(x.get("file"), node)} for x in d.get("diagnostics", [])]
    return err(422, "compile_error", _clean(d.get("message", "compile error"), node), diagnostics=diags)


def _clean(text: str, node: dict) -> str:
    """Compiler output without the server's temp directory."""
    out = []
    for word in text.split(" "):
        parts = word.replace("\\", "/").split("/")
        hit = next((i for i, seg in enumerate(parts) if seg.startswith(("check-doc-", "export-doc-", "mcp-view-"))), None)
        out.append("/".join(parts[hit + 1:]) if hit is not None else word)
    return " ".join(out).replace(project_files.entry(node["folder"]), node["path"]).replace(render.ENTRY, node["path"])


def _source(node: dict, user: str):
    return render._collect_export_source(node["doc_id"], user, max_bytes=render.VIEW_SRC_MAX, skip_oversize=False)


async def render_doc(ctx: Ctx, path: str, pages: str = "", scale: float = 1.0, view=None):
    node = _doc(ctx, path, view)
    meta = view.meta if view else {}
    if view:
        main_text, files, _ = await asyncio.to_thread(view.source, node, render.VIEW_SRC_MAX)
    else:
        main_text, files, _ = await asyncio.to_thread(_source, node, ctx.user)
    try:
        info = await asyncio.to_thread(render.check_source, main_text, files)
        if not pages:
            return {"path": node["path"], **meta, "ok": True, **info, "warnings": [{**w, "file": _label(w.get("file"), node)} for w in info["warnings"]]}
        wanted = render._expand_pages(pages)
        if info["pages"] and max(wanted) > info["pages"]:
            raise err(400, "bad_request", f"The document has {info['pages']} page(s); pages {pages!r} is out of range")
        ppi = render._check_scale(scale)
        arg = ",".join(str(p) for p in wanted)
        key = render._view_key(node["doc_id"], main_text, files, arg, ppi)
        hit = render._view_cache_get(key)
        if hit is not None:
            pngs, cached = hit["pngs"], True
        else:
            pngs, cached = await asyncio.to_thread(render._compile_pngs, main_text, files, arg, ppi), False
            render._view_cache_put(key, {"pngs": pngs, "total_pages": None})
        total = await asyncio.to_thread(render._total_pages_exact, node["doc_id"], main_text, files)
        result = render._view_result(pngs, cached, version(main_text), max(wanted) if total is None else total, arg, float(scale))
        if result.structured_content is not None:
            result.structured_content.update(meta)
        return result
    except HTTPException as e:
        if e.status_code == 422:
            raise _compile_error(e, node) from None
        raise


def _link(req_base: str, token: str) -> str:
    return f"{req_base}/api/transfer/{token}"


async def export(ctx: Ctx, path: str, base: str, format: str = "pdf", pdf_standard: str = "none", pages: str = "", ppi: int = 0, view=None) -> dict:
    node = view.resolve(path) if view else resolve(ctx, path)
    issues: list[dict] = []
    if node["kind"] == "doc":
        fmt = render._check_export_format(format)
        std, pg = render._check_pdf_standard(pdf_standard), render._check_export_pages(pages)
        pp = render._check_export_ppi(ppi) if ppi else 0
        try:
            if fmt in doc_export.MIMES:
                text, files, _ = await asyncio.to_thread(view.source, node, render.EXPORT_MAX) if view else await asyncio.to_thread(render._collect_export_source, node["doc_id"], ctx.user)
                data, mime, name, issues = await asyncio.to_thread(doc_export.convert_doc, ctx.user, node["title"], text, files, fmt, bool(std or pg or pp))
            elif view:
                text, files, skipped = await asyncio.to_thread(view.source, node, render.EXPORT_MAX)
                data, mime, name = await asyncio.to_thread(render.build_export_payload, node["title"], text, files, fmt, skipped, std, pg, pp)
            else:
                data, mime, name = await asyncio.to_thread(render._export_doc_sync, node["doc_id"], ctx.user, node["title"], fmt, std, pg, pp)
        except HTTPException as e:
            if e.status_code == 422 and not (isinstance(e.detail, dict) and "code" in e.detail):
                raise _compile_error(e, node) from None
            raise
    elif node["kind"] == "project" and format == "zip" and not view:
        archive = await asyncio.to_thread(projects.export_project_zip, node["project_id"], fake_request(ctx.user), ctx.user)
        data, mime, name = bytes(archive.body), "application/zip", node["pname"] + ".zip"
    elif node["kind"] in ("file", "template"):
        data = await asyncio.to_thread(read_bytes, node, ctx.user)
        name = (node.get("name") or node["path"]).rsplit("/", 1)[-1]
        mime = mimetypes.guess_type(name)[0] or "application/octet-stream"
    else:
        raise err(400, "bad_path", "Export a document, file or template")
    out = {"path": node["path"], **(view.meta if view else {}), "filename": name, "mime": mime, "size_bytes": len(data),
           "url": _link(base, transfer.offer_download(ctx, name, mime, data)),
           "expires_in": int(transfer.TTL), "hint": f"curl -sS -o '{name}' '<url>'"}
    if issues:
        out["issues"] = issues
    if len(data) <= INLINE_MAX:
        out["content_base64"] = base64.b64encode(data).decode()
    return out


async def upload(ctx: Ctx, path: str, base: str, package: str = "") -> dict:
    node = resolve(ctx, path, create=True)
    if node["kind"] not in ("doc", "new_doc", "file", "new_file", "template", "new_template"):
        raise err(400, "bad_path", "Upload to a document, file or template path")
    if node.get("fenced"):
        need_write(node)
    if package:
        view = await asyncio.to_thread(View, ctx, path, package)
        node = view.lookup(path) or node
    url = _link(base, transfer.offer_upload(ctx, node["path"], package))
    return {"path": node["path"], "url": url, "expires_in": int(transfer.TTL), "max_bytes": 10 * 1024 * 1024,
            "hint": f"curl -sS -T <local-file> '{url}'  (one use; replaces the target)"}
