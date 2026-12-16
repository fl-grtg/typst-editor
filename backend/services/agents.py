"""Public project identities and private, durable delivery per key."""
from __future__ import annotations

import ipaddress
import logging
import re
from concurrent.futures import ThreadPoolExecutor
from urllib.parse import urlsplit

import httpx
from fastapi import HTTPException

from backend import config, db
from backend.services import project_git

_pool = ThreadPoolExecutor(max_workers=3, thread_name_prefix="agent-hook")
_mention = re.compile(r"@\[([^\]\n]{1,40})\]\(([\w.-]+)\)")


def actor(owner: str, name: str) -> str:
    return f"{name} (Agent @{owner})" if name else owner


def preview(url: str) -> str:
    p = urlsplit(url)
    return f"{p.scheme}://{p.netloc}/…" if p.scheme and p.netloc else ""


def endpoint(url: str) -> str:
    if config.load().ALLOW_LOCAL_WEBHOOKS:
        try:
            parts = urlsplit(url)
            port = parts.port
            httpx.URL(url)
        except (ValueError, httpx.InvalidURL):
            raise HTTPException(400, "Enter a valid HTTP(S) webhook URL") from None
        if (parts.scheme in ("http", "https") and parts.hostname and not parts.username and not parts.password
                and not re.search(r'[\x00-\x20\x7f"\\]', url) and (port is None or 1 <= port <= 65535)):
            return parts.hostname
        raise HTTPException(400, "Enter a valid HTTP(S) webhook URL")
    try:
        address = project_git._address(url)
        if ipaddress.ip_address(address).is_global and urlsplit(url).port in (None, 443):
            return address
    except (ValueError, HTTPException):
        pass
    raise HTTPException(400, "Enter a public HTTPS webhook URL")


def _post(url: str, payload: dict) -> int:
    parsed = httpx.URL(url)
    host = parsed.raw_host.decode("ascii")
    if not host:
        raise HTTPException(400, "Enter a public HTTPS webhook URL")
    # Pin the validated IP, keeping TLS verification on the ASCII hostname and Host on the normalized authority.
    target = parsed.copy_with(host=endpoint(url))
    ext = {"sni_hostname": host} if target.scheme == "https" else {}
    with httpx.Client(timeout=5, trust_env=False) as client, client.stream(
        "POST", target, headers={"Host": parsed.netloc.decode("ascii")}, extensions=ext, json=payload
    ) as response:
        response.raise_for_status()
        return response.status_code


def ping(url: str, agent: str) -> int:
    try:
        return _post(url, {"event": "ping", "agent": agent})
    except HTTPException:
        raise
    except httpx.HTTPStatusError as exc:
        raise HTTPException(502, f"Webhook returned HTTP {exc.response.status_code}") from None
    except httpx.HTTPError as exc:
        raise HTTPException(502, f"Webhook unreachable: {type(exc).__name__}") from None


def _wake(kid: str, sealed: str) -> None:
    try:
        with db.tx() as con:
            row = con.execute(
                "SELECT COALESCE(a.display_name, k.name) FROM api_keys k JOIN agent_profiles a ON a.key_id=k.id "
                "WHERE k.id=? AND revoked=0 AND a.webhook=? AND (expires_at='' OR expires_at>?)",
                (kid, sealed, db.now_iso()),
            ).fetchone()
            if not row:
                return
        url = project_git.unseal(sealed)
        if not url:
            return
        _post(url, {"event": "inbox", "agent": row[0]})
    except Exception as exc:
        logging.getLogger("typst.agents").warning("Agent wake failed: %s", type(exc).__name__)


def members(con, project_id: str) -> list[dict]:
    rows = con.execute(
        "SELECT k.username, a.display_name FROM api_keys k JOIN agent_profiles a ON a.key_id=k.id "
        "WHERE k.revoked=0 AND (k.expires_at='' OR k.expires_at>?) AND (k.scope_project='' OR k.scope_project=?) "
        "AND k.username IN (SELECT owner FROM projects WHERE id=? UNION SELECT username FROM project_members WHERE project_id=?) "
        "ORDER BY a.display_name,k.username", (db.now_iso(), project_id, project_id, project_id))
    return [{"name": r[1], "owner": r[0]} for r in rows]


def deliver(project: str, recipients: set[str], sender: str, actor: str, kind: str, text: str, ref: str,
            doc: str = "", package: str = "", names: set[str] | None = None, before: str = "",
            agent: str = "", created: str = "", skip: set[str] | frozenset[str] = frozenset()) -> dict[str, str]:
    addressed = set(_mention.findall(text)) - set(_mention.findall(before))
    sent: dict[str, str] = {}
    hooks = []
    if names is not None:
        recipients = recipients & {sender}
    if not project or not recipients:
        return sent
    with db.tx() as con:
        placeholders = ",".join("?" for _ in recipients)
        targets = con.execute(
            "SELECT k.id,k.username,COALESCE(a.display_name,k.name),a.webhook,k.created_at FROM api_keys k "
            "LEFT JOIN agent_profiles a ON a.key_id=k.id WHERE revoked=0 AND (expires_at='' OR expires_at>?) "
            "AND (scope_project='' OR scope_project=?) AND (COALESCE(a.webhook,'')='' OR k.username=?) "
            f"AND k.username IN ({placeholders})",
            (db.now_iso(), project, sender, *recipients)).fetchall()
        for kid, owner, name, hook, issued in targets:
            if kid in skip:
                continue
            if names is not None:
                if (name, owner) not in addressed and not (name.lower() in names and sum(r[2].lower() == name.lower() for r in targets) == 1):
                    continue
            elif not agent or name != agent or issued > created:
                continue
            con.execute("INSERT INTO agent_inbox VALUES (?,?,?,?,?,?,?,?,?,?)",
                        (db.new_id("ai_"), kid, project, doc, package, ref, kind, actor, text[:2000], db.now_iso()))
            sent[kid] = owner
            if hook:
                hooks.append((kid, hook))
    for kid, hook in hooks:
        _pool.submit(_wake, kid, hook)
    return sent
