"""Running presentations, one per account, for the phone remote.

The presenter's browser puts the state here (slide number, notes, clock, picture of the next slide), the same
account's phone reads it and sends commands back over /api/events. Nothing is stored: a restart forgets it and
the presenter's next update brings it back.
"""
from __future__ import annotations

import threading
import time
from dataclasses import dataclass, field
from typing import Any

TTL = 150  # seconds without an update; the presenter's browser sends one every 30, a hidden tab at least every 60


@dataclass
class Talk:
    id: str
    doc_id: str
    state: dict[str, Any]
    at: float = field(default_factory=time.monotonic)


_talks: dict[str, Talk] = {}  # user -> talk (single worker, like the event queues)
_lock = threading.Lock()


def get(user: str) -> Talk | None:
    with _lock:
        t = _talks.get(user)
        return t if t and time.monotonic() - t.at < TTL else None


def put(user: str, talk: Talk, start: bool = False) -> bool:
    """False: another tab of this account has taken over since."""
    now = time.monotonic()
    with _lock:
        for name in [u for u, t in _talks.items() if now - t.at >= TTL]:
            del _talks[name]
        old = _talks.get(user)
        if old and old.id != talk.id and not start:
            return False
        _talks[user] = talk
        return True


def end(user: str, talk_id: str) -> bool:
    with _lock:
        t = _talks.get(user)
        if not t or t.id != talk_id:
            return False
        del _talks[user]
        return True
