"""Pydantic request bodies for the REST API."""
from __future__ import annotations

from pydantic import BaseModel, Field

from backend.constants import AUTO_SNAP_KEEP_RANGE, AUTO_SNAP_MINUTES_RANGE, MAX_TXT, TITLE_MAX


class Login(BaseModel):
    username: str = Field(max_length=20)
    password: str = Field(max_length=200)


class Register(BaseModel):
    username: str = Field(max_length=20)
    password: str = Field(max_length=200)
    invite: str = Field(default="", max_length=200)


class LoginToken(BaseModel):
    token: str = Field(max_length=200)


class DocCreate(BaseModel):
    title: str = Field(default="New document", max_length=100)
    content: str = Field(default="", max_length=MAX_TXT + 1)
    folder: str = Field(default="", max_length=40)


class DocSave(BaseModel):
    content: str = Field(max_length=MAX_TXT + 1)
    force: bool = False


class TitleSet(BaseModel):
    title: str = Field(max_length=100)


class TplSave(BaseModel):
    name: str = Field(max_length=100)
    content: str = Field(default="", max_length=MAX_TXT + 1)
    folder: str | None = Field(default=None, max_length=40)
    version: str = Field(default="", max_length=100)  # optional optimistic guard: updated_at from a previous read


class TplDuplicate(BaseModel):
    name: str = Field(default="", max_length=100)


class TplRename(TplDuplicate):
    version: str = Field(default="", max_length=100)


class Share(BaseModel):
    username: str = Field(max_length=20)
    role: str = Field(default="reviewer", max_length=20)


class CommentNew(BaseModel):
    anchor: int = Field(default=0, ge=0, le=10000000)
    text: str = Field(max_length=2001)
    parent_id: str | None = Field(default=None, max_length=100)
    quote: str = Field(default="", max_length=2000)
    package_id: str = Field(default="", max_length=80)
    anchor_quote: str | None = Field(default=None, max_length=500)
    anchor_range: str | None = Field(default=None, max_length=128, pattern=r"^[A-Za-z0-9+/=]+\.[A-Za-z0-9+/=]+$")
    occurrence: int = Field(default=0, ge=0, le=1000000)  # printed copy the comment was made on, 0 = made in the source
    replaces_id: str | None = Field(default=None, max_length=100)
    deleted: bool = False
    resolved: bool | None = None  # with replaces_id: proposed thread state, None = unchanged
    base: str | None = Field(default=None, max_length=2000)  # with replaces_id: the live text the author saw
    path: str = Field(default="", max_length=240)  # a project text file (module) instead of the document text


class AnchorSet(BaseModel):
    anchor: int = Field(ge=0, le=10000000)
    anchor_range: str | None = Field(default=None, max_length=128, pattern=r"^[A-Za-z0-9+/=]+\.[A-Za-z0-9+/=]+$")
    previous_range: str | None = Field(default=None, max_length=128)


class CommentEdit(BaseModel):
    text: str = Field(max_length=2001)


class SuggestionNew(BaseModel):
    old_string: str = Field(max_length=20000)
    new_string: str = Field(max_length=20000)
    text: str = Field(default="", max_length=2000)


class SuggestionBatch(BaseModel):
    changes: list[SuggestionNew] = Field(min_length=1, max_length=50)


class SpellPreference(BaseModel):
    spell_language: str = Field(pattern="^(auto|de|en|es|fr|it|nl|pl|off)$")


class ResolveSet(BaseModel):
    resolved: bool = True


class FolderSet(BaseModel):
    folder: str = Field(default="", max_length=40)


class FolderRename(BaseModel):
    old: str = Field(max_length=40)
    new: str = Field(max_length=40)


class SnapSelection(BaseModel):
    ids: set[str] = Field(min_length=1)


class TrashSelection(BaseModel):
    ids: set[str] = Field(min_length=1, max_length=10000)


class TrashDelete(TrashSelection):
    batch: str = ""
    delete_project: str | None = None


class SnapNew(BaseModel):
    label: str = Field(default="", max_length=80)


class SnapRename(BaseModel):
    label: str = Field(default="", max_length=80)


class SnapRestore(BaseModel):
    force: bool = False


class VersionSettings(BaseModel):
    auto: bool = True
    auto_minutes: int = Field(ge=AUTO_SNAP_MINUTES_RANGE[0], le=AUTO_SNAP_MINUTES_RANGE[1])
    auto_keep: int = Field(ge=AUTO_SNAP_KEEP_RANGE[0], le=AUTO_SNAP_KEEP_RANGE[1])
    git: bool = False
    remote: str = Field(default="", max_length=300)
    branch: str = Field(default="main", max_length=100)
    token: str | None = Field(default=None, max_length=500)  # None keeps the stored token, "" removes it
    push: bool = False


class GitTokenTest(BaseModel):
    remote: str = Field(default="", max_length=300)
    branch: str = Field(default="main", max_length=100)
    token: str | None = Field(default=None, max_length=500)  # None: saved project token, "": none typed now
    use_global: bool = False


class InviteNew(BaseModel):
    role: str = Field(default="reviewer", max_length=20)  # editor | reviewer


class JoinBody(BaseModel):
    token: str = Field(max_length=200)  # POST body preferred: token never in URL/access log


class PwChange(BaseModel):
    old: str = Field(max_length=200)
    new: str = Field(max_length=200)


class NameChange(BaseModel):
    name: str = Field(max_length=20)
    password: str = Field(default="", max_length=200)


class DeviceName(BaseModel):
    name: str = Field(max_length=64, pattern=r"^[^\x00-\x1f\x7f]*$")


class GitEmail(BaseModel):
    git_email: str = Field(default="", max_length=254, pattern=r"^([^@\s<>,]+@[^@\s<>,]+)?$")


class GitToken(BaseModel):
    git_token: str = Field(default="", max_length=500)


class PwOnly(BaseModel):
    password: str = Field(default="", max_length=200)
    confirm: str = Field(default="", max_length=20)


class AvatarSet(BaseModel):
    img: str = Field(default="", max_length=300000)


class KeyCreate(BaseModel):
    agent_name: str = Field(default="", max_length=40, pattern=r"^[^\[\]\r\n]*$")
    webhook: str = Field(default="", max_length=2048)
    name: str = Field(default="", max_length=40, min_length=1)
    role: str = Field(default="editor", max_length=20)
    mode: str = Field(default="auto", pattern="^(auto|direct|propose)$")
    expires_in_days: int | None = Field(default=None, ge=1, le=365)
    scope: str = Field(default="", max_length=300)  # /Project or /Project/Folder; '' = all projects


class KeyUpdate(BaseModel):
    role: str | None = Field(default=None, max_length=20)
    mode: str | None = Field(default=None, pattern="^(auto|direct|propose)$")
    webhook: str | None = Field(default=None, max_length=2048)


class TalkState(BaseModel):
    """What the phone remote shows. The clock is a number of milliseconds, so the two devices' clocks never have to agree."""
    id: str = Field(pattern=r"^[A-Za-z0-9]{8,32}$")
    doc_id: str = Field(max_length=64)
    start: bool = False
    title: str = Field(default="", max_length=TITLE_MAX)
    slide: int = Field(ge=1)
    slides: int = Field(ge=1)
    step: int = Field(default=1, ge=1)
    steps: int = Field(default=1, ge=1)
    notes: str = Field(default="", max_length=20_000)
    next: str = Field(default="", max_length=400_000, pattern=r"^(data:image/jpeg;base64,[A-Za-z0-9+/=]+)?$")
    next_step: bool = False
    screen: str = Field(default="", pattern="^(black|white)?$")
    clock_ms: int = Field(default=0, ge=0)
    running: bool = False


class TalkCommand(BaseModel):
    id: str = Field(pattern=r"^[A-Za-z0-9]{8,32}$")
    command: str = Field(pattern="^(hello|next|prev|black)$")
