"""Free PDF of a paper: where OpenAlex or arXiv say it is, downloaded without letting an address reach the private network.

The caller names a paper, never a URL. The URLs come from public catalogues though, so they are as untrusted as user input.
"""
from __future__ import annotations

import asyncio
import ipaddress
import logging
import re
import socket
from pathlib import Path
from typing import Any
from urllib.parse import quote, urljoin

import httpx

from backend.services import cite_lookup
from backend.services.paper_search import _dict

log = logging.getLogger("typst.sources")

TIMEOUT, DEADLINE = 15.0, 60.0  # per network operation, and for all candidates together
MAX_REDIRECTS, MAX_CANDIDATES = 5, 4
PDF_MAGIC_IN = 1024  # readers accept the header anywhere in the first kilobyte
_NAT64 = ipaddress.ip_network("64:ff9b::/96")
_slots = asyncio.Semaphore(2)  # downloads at a time for the whole server


class Unusable(Exception):
    """This address gives no PDF; the next one may."""


class TooLarge(Exception):
    pass


def is_pdf(head: bytes) -> bool:
    return b"%PDF-" in head[:PDF_MAGIC_IN]


def _public(address: str) -> bool:
    ip = ipaddress.ip_address(address.split("%")[0])
    if isinstance(ip, ipaddress.IPv6Address):  # an IPv4 address in IPv6 clothes is judged as what it reaches
        inner = ip.ipv4_mapped or ip.sixtofour or (ipaddress.IPv4Address(int(ip) & 0xFFFFFFFF) if ip in _NAT64 else None)
        if inner:
            return _public(str(inner))
    return ip.is_global and not (ip.is_multicast or ip.is_reserved or ip.is_unspecified or getattr(ip, "is_site_local", False))


def _resolve(url: str) -> tuple[httpx.URL, str]:
    """The parsed URL and the one checked address to connect to."""
    parsed = httpx.URL(url)
    port = {"http": 80, "https": 443}.get(parsed.scheme)
    if port is None or not parsed.host or parsed.userinfo or parsed.port not in (None, port):
        raise Unusable("address not allowed")
    found = [str(info[4][0]) for info in socket.getaddrinfo(parsed.raw_host.decode("ascii").strip("[]"), port, type=socket.SOCK_STREAM)]
    if not found or not all(_public(a) for a in found):  # one private answer is enough: DNS decides which one comes first
        raise Unusable("not a public address")
    return parsed, found[0]


async def _get(url: str, dest: Path, limit: int) -> str:
    """One GET. '' when the PDF is in dest, else the redirect target."""
    parsed, address = await asyncio.to_thread(_resolve, url)
    headers = {"Host": parsed.host, "User-Agent": "typst-editor", "Accept": "application/pdf", "Accept-Encoding": "identity"}
    async with (
        httpx.AsyncClient(timeout=TIMEOUT, follow_redirects=False, trust_env=False) as client,
        client.stream("GET", parsed.copy_with(host=address), headers=headers, extensions={"sni_hostname": parsed.host}) as resp,
    ):
        if resp.status_code in (301, 302, 303, 307, 308) and resp.headers.get("location"):
            return urljoin(url, resp.headers["location"])
        if resp.status_code != 200:
            raise Unusable(f"HTTP {resp.status_code}")
        head, size = b"", 0
        with open(dest, "wb") as out:
            async for chunk in resp.aiter_raw(65536):  # raw: a compressed answer must not unpack into something huge
                size += len(chunk)
                if size > limit:
                    raise TooLarge
                if len(head) < PDF_MAGIC_IN:
                    head += chunk[:PDF_MAGIC_IN]
                    if len(head) >= PDF_MAGIC_IN and not is_pdf(head):
                        raise Unusable("not a PDF")
                await asyncio.to_thread(out.write, chunk)
        if not is_pdf(head):
            raise Unusable("not a PDF")
    return ""


async def _candidates(kind: str, ident: str) -> list[str]:
    arxiv = ident if kind == "arxiv" else m[1] if (m := re.fullmatch(r"10\.48550/arxiv\.(.+)", ident, re.IGNORECASE)) else ""
    if arxiv:
        return [f"https://arxiv.org/pdf/{quote(arxiv, safe='/')}"]
    if kind not in ("doi", "openalex"):
        return []
    work = await cite_lookup._get_json(f"https://{cite_lookup.OPENALEX}/works/{ident if kind == 'openalex' else 'doi:' + quote(ident, safe='')}?select=best_oa_location,locations")
    places: list[Any] = [_dict(work).get("best_oa_location")]
    more = _dict(work).get("locations")
    places += more if isinstance(more, list) else []
    urls = [str(p["pdf_url"]) for p in map(_dict, places) if p.get("is_oa") and p.get("pdf_url")]
    return list(dict.fromkeys(urls))[:MAX_CANDIDATES]


async def download(q: str, dest: Path, limit: int) -> None:
    """The free PDF of a DOI, arXiv ID or OpenAlex ID into dest, or an error the user understands."""
    kind, ident = cite_lookup.identify(q)
    too_large = False
    try:
        async with asyncio.timeout(DEADLINE), _slots:
            for url in await _candidates(kind, ident):
                try:
                    for _ in range(MAX_REDIRECTS + 1):
                        url = await _get(url, dest, limit)
                        if not url:
                            return
                except TooLarge:
                    too_large = True
                except (Unusable, httpx.HTTPError, httpx.InvalidURL, OSError, ValueError) as exc:
                    log.info("free PDF: %s", exc if isinstance(exc, Unusable) else type(exc).__name__)
    except TimeoutError as exc:
        raise cite_lookup._error(502, "pdf_failed", "The PDF could not be downloaded in time") from exc
    if too_large:
        raise cite_lookup._error(413, "too_large", "The PDF is too large")
    raise cite_lookup._error(404, "no_pdf", "No free PDF could be downloaded for this paper")
