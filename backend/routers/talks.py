"""Phone remote of a presentation: same account, same access to the document, no link that opens anything by itself."""
from __future__ import annotations

import time

from fastapi import APIRouter, Depends, HTTPException, Request

from backend import deps
from backend.schemas import TalkCommand, TalkState
from backend.services import talks
from backend.services.sidebar import emit

router = APIRouter()


def _mine(user: str) -> talks.Talk:
    talk = talks.get(user)
    if not talk:
        raise HTTPException(404, "No presentation is running")
    deps.need_access(user, talk.doc_id)  # access may have ended during the talk
    return talk


@router.put("/api/talk")
def put_talk(body: TalkState, req: Request, user: str = Depends(deps.me)) -> dict:
    deps.limited(req, "talk", user, per_ip=False)
    deps.check_doc_id(body.doc_id)
    deps.need_access(user, body.doc_id)
    state = body.model_dump(exclude={"id", "doc_id", "start"})
    if not talks.put(user, talks.Talk(body.id, body.doc_id, state), body.start):
        raise HTTPException(409, "Another presentation of this account has started")
    emit(user, "talk")
    return {"ok": True}


@router.get("/api/talk")
def get_talk(req: Request, user: str = Depends(deps.me)) -> dict:
    deps.limited(req, "talk", user, per_ip=False)
    talk = _mine(user)
    return {**talk.state, "id": talk.id, "age_ms": round((time.monotonic() - talk.at) * 1000)}


@router.post("/api/talk/command")
def talk_command(body: TalkCommand, req: Request, user: str = Depends(deps.me)) -> dict:
    deps.limited(req, "talk", user, per_ip=False)
    talk = _mine(user)
    if talk.id != body.id:
        raise HTTPException(409, "Another presentation of this account has started")
    emit(user, "remote", f"{talk.id}.{body.command}")
    return {"ok": True}


@router.delete("/api/talk/{talk_id}")
def end_talk(talk_id: str, user: str = Depends(deps.me)) -> dict:
    if talks.end(user, talk_id):
        emit(user, "talk")
    return {"ok": True}
