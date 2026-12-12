"""Payload-free Web Push: the browser shows a generic alert, content stays in the inbox."""
import base64
import logging
import re
import sqlite3
import time
from concurrent.futures import ThreadPoolExecutor
from urllib.parse import urlsplit

import httpx
import jwt
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec

from backend import db

log = logging.getLogger("typst.push")
_pool = ThreadPoolExecutor(max_workers=3, thread_name_prefix="push")
PROVIDERS = {"fcm.googleapis.com", "updates.push.services.mozilla.com", "web.push.apple.com"}


def valid_endpoint(endpoint: str) -> bool:
    try:
        url = urlsplit(endpoint)
    except ValueError:
        return False
    wns = re.fullmatch(r"(?:[a-z0-9-]+\.)+notify\.windows\.com", url.netloc)
    return url.scheme == "https" and (url.netloc in PROVIDERS or wns is not None) and len(url.path) > 1


def keys(con: sqlite3.Connection) -> tuple[bytes, str]:
    row = con.execute("SELECT pem FROM push_key WHERE id=1").fetchone()
    if row:
        pem = row[0]
        key = serialization.load_pem_private_key(pem, password=None)
        assert isinstance(key, ec.EllipticCurvePrivateKey)
    else:
        key = ec.generate_private_key(ec.SECP256R1())
        pem = key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption())
        con.execute("INSERT INTO push_key VALUES (1, ?)", (pem,))
    public = key.public_key().public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)
    return pem, base64.urlsafe_b64encode(public).rstrip(b"=").decode()


def _send(session: str, endpoint: str) -> None:
    try:
        con = db.connect()
        try:
            row = con.execute("SELECT origin FROM push_subscriptions JOIN sessions ON token_hash=session_hash "
                              "WHERE session_hash=? AND endpoint=? AND expires>?", (session, endpoint, db.now_iso())).fetchone()
            if not row:
                return
            pem, public = keys(con)
        finally:
            con.close()
        claims = {"aud": "https://" + urlsplit(endpoint).netloc, "exp": int(time.time()) + 3600, "sub": row["origin"]}
        token = jwt.encode(claims, pem, algorithm="ES256")
        res = httpx.post(endpoint, headers={"Authorization": f"vapid t={token}, k={public}", "TTL": "3600"},
                         timeout=5, follow_redirects=False)
        if res.status_code in (404, 410):
            with db.tx() as con:
                con.execute("DELETE FROM push_subscriptions WHERE session_hash=? AND endpoint=?", (session, endpoint))
        elif not res.is_success:
            log.warning("Push service returned HTTP %s", res.status_code)
    except Exception as exc:
        log.warning("Push failed: %s", type(exc).__name__)  # endpoint URLs are private


def enqueue(con: sqlite3.Connection, recipient: str) -> None:
    for row in con.execute("SELECT session_hash, endpoint FROM push_subscriptions JOIN sessions ON token_hash=session_hash "
                           "WHERE username=?", (recipient,)):
        _pool.submit(_send, row["session_hash"], row["endpoint"])
