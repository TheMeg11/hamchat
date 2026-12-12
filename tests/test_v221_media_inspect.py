"""v2.21: full file_id + one-shot media in the super-admin panel, and the
super-admin file_id lookup in the bot.

Reported: «متادیتاها مثل عکس در پنل تحت وب سوپر ادمین نمایش داده نمی‌شن».

* the transcript API cut every file_id at 24 characters («…»), so an id copied
  out of the panel was unusable — it is now full length, with the platform it
  belongs to and a one-shot streaming URL;
* anonymous media rendered as an empty card — `msgType` + `mediaMeta` were
  never serialized;
* the bot now recognizes a file_id pasted by a SUPER ADMIN and sends the
  actual content back (auto-detected, or explicitly via `/file <id>`);
* the panel can show the bytes too — on click only, `Cache-Control: no-store`,
  nothing written to disk or DB (the «یک‌بارمصرف» requirement).
"""
from __future__ import annotations

import uuid
from contextlib import asynccontextmanager

import httpx
import pytest
from sqlalchemy import func, select

from test_all import adapters, clean_db, mk_user  # noqa: F401
from test_chat_personas import Persona  # noqa: F401
from app import db, media_inspect, security
from app.config import settings
from app.db import (AnonMessage, AnonThread, AuditLog, Chat, ChatMessage, User)
from app.limits import media_limiter

OWNER_TG = 860835914
FID = "AgACAgQAAxkBAAIBm2Z8kQ9xAAAAAAAAACQAAAA"
JPEG = b"\xff\xd8\xff\xe0fakejpeg"


def owner() -> Persona:
    return Persona("telegram", OWNER_TG, "Boss", 35, "male")


@pytest.fixture(autouse=True)
def fresh_media_limiter():
    # The limiter is process-global and admin ids repeat across a wiped test
    # database — clear it so one test's hits never leak into another's.
    media_limiter.entries.clear()
    yield
    media_limiter.entries.clear()


def register_file(adp, file_id=FID, path="photos/pic.jpg", data=JPEG):
    adp.known_files = {**getattr(adp, "known_files", {}), file_id: path}
    adp.files = {**getattr(adp, "files", {}), file_id: data}


# ------------------------------------------------------------- helpers ----
async def _media_chat() -> tuple[int, int]:
    """A chat whose first message is a photo with a stored file_id."""
    a = await mk_user(pid="7101", name="Amina")
    b = await mk_user(pid="7102", name="Omid")
    async with db.session_scope() as s:
        chat = Chat(user_a_id=a.id, user_b_id=b.id, age_group="18-60")
        s.add(chat)
        await s.flush()
        msg = ChatMessage(chat_id=chat.id, sender_id=a.id, msg_type="photo",
                          media_file_id=FID, media_size=len(JPEG), mime="image/jpeg")
        s.add(msg)
        s.add(ChatMessage(chat_id=chat.id, sender_id=b.id, msg_type="text", text="hi"))
        await s.flush()
        return chat.id, msg.id


@asynccontextmanager
async def client(role="owner"):
    """A fresh, uniquely-named web admin (unique name ⇒ no login-rate clashes)."""
    from app.main import app
    username = f"media_{uuid.uuid4().hex[:8]}"
    async with db.session_scope() as s:
        s.add(db.WebAdmin(username=username,
                          password_hash=security.hash_password("OwnerPassword123!"),
                          role=role))
    c = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")
    r = await c.post("/api/admin/v1/auth/login",
                     json={"username": username, "password": "OwnerPassword123!"})
    assert r.status_code == 200, r.text
    try:
        yield c
    finally:
        await c.aclose()


# ------------------------------------------------- file_id recognition -----
def test_only_a_bare_long_token_is_treated_as_a_file_id():
    assert media_inspect.looks_like_file_id(FID)
    # never a command, prose, a public_id («U» + 8 hex) or a short token
    for bad in ("/file " + FID, "/help", "سلام دنیا", "hello world", "U1A2B3C4D", "short"):
        assert not media_inspect.looks_like_file_id(bad), bad


def test_kind_and_mime_are_guessed_from_the_getfile_path():
    assert media_inspect.kind_for("photos/file_0.jpg") == "photo"
    assert media_inspect.kind_for("animations/file_2.mp4") == "animation"
    assert media_inspect.kind_for("voice/file_3.ogg") == "voice"
    assert media_inspect.kind_for("stickers/file_4.webp") == "sticker"
    assert media_inspect.kind_for("documents/report.pdf") == "document"
    assert media_inspect.kind_for("mystery.blob") == "document"   # always a fallback
    assert media_inspect.mime_for("photo", "photos/a.png") == "image/png"
    assert media_inspect.mime_for("voice", "voice/x.ogg") == "audio/ogg"
    assert media_inspect.mime_for("document", "") == "application/octet-stream"
    assert media_inspect.is_viewable("photo") == "img"
    assert media_inspect.is_viewable("voice") == "audio"
    assert media_inspect.is_viewable("document") == "file"


# ------------------------------------------------------- web panel API -----
@pytest.mark.asyncio
async def test_transcript_returns_the_full_file_id_and_a_media_url(adapters):
    """Regression: `mediaMeta.fileId` was `m.media_file_id[:24] + "…"` — an id
    too short to copy anywhere, which is why photos «weren't displayed»."""
    chat_id, msg_id = await _media_chat()
    async with client() as c:
        r = await c.get(f"/api/admin/v1/chats/{chat_id}/messages")
        assert r.status_code == 200, r.text
        photo = [m for m in r.json()["messages"] if m["type"] == "photo"][0]
        assert photo["mediaMeta"]["fileId"] == FID          # full length
        assert "…" not in photo["mediaMeta"]["fileId"]
        assert photo["mediaMeta"]["platform"] == "telegram"
        assert photo["mediaMeta"]["mimeType"] == "image/jpeg"
        assert photo["mediaMeta"]["mediaUrl"].endswith(
            f"/chats/{chat_id}/messages/{msg_id}/media")


@pytest.mark.asyncio
async def test_one_shot_media_streams_no_store_and_is_audited(adapters):
    """The bytes exist for exactly this response: `no-store`, no file written,
    no row created — and the access lands in the audit log like reading text."""
    tg, _ = adapters
    register_file(tg)
    chat_id, msg_id = await _media_chat()
    async with db.session_scope() as s:
        before = await s.scalar(select(func.count(ChatMessage.id)))
    async with client() as c:
        r = await c.get(f"/api/admin/v1/chats/{chat_id}/messages/{msg_id}/media")
        assert r.status_code == 200, r.text
        assert r.content == JPEG
        assert r.headers["content-type"].startswith("image/jpeg")
        assert "no-store" in r.headers["cache-control"]
        assert "nosniff" in r.headers["x-content-type-options"]
        # second view refetches — nothing was cached anywhere
        r2 = await c.get(f"/api/admin/v1/chats/{chat_id}/messages/{msg_id}/media")
        assert r2.status_code == 200 and r2.content == JPEG
    async with db.session_scope() as s:
        assert await s.scalar(select(func.count(ChatMessage.id))) == before
        assert (await s.execute(select(AuditLog).where(
            AuditLog.action == "chats.media_viewed"))).scalars().first() is not None


@pytest.mark.asyncio
async def test_one_shot_media_is_permission_checked_before_any_download(adapters):
    tg, _ = adapters
    register_file(tg)
    chat_id, msg_id = await _media_chat()
    url = f"/api/admin/v1/chats/{chat_id}/messages/{msg_id}/media"
    from app.main import app
    # 1) anonymous
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app),
                                 base_url="http://test") as anon:
        assert (await anon.get(url)).status_code == 401
    # 2) a `support` admin has neither chats.view_all nor chats.view_reported —
    #    the permission check must run BEFORE any platform download
    async with client(role="support") as c:
        assert (await c.get(url)).status_code == 403
    assert not getattr(tg, "media", [])
    # 3) unknown message / wrong chat → 404, never a platform round-trip
    async with client() as c:
        assert (await c.get(
            f"/api/admin/v1/chats/{chat_id}/messages/{msg_id + 999}/media")).status_code == 404
        assert (await c.get(
            f"/api/admin/v1/chats/{chat_id + 999}/messages/{msg_id}/media")).status_code == 404
    assert not getattr(tg, "media", [])


@pytest.mark.asyncio
async def test_one_shot_media_is_rate_limited_per_admin(adapters, monkeypatch):
    from app import webadmin
    monkeypatch.setattr(webadmin, "_MEDIA_RATE", (2, 60))
    tg, _ = adapters
    register_file(tg)
    chat_id, msg_id = await _media_chat()
    url = f"/api/admin/v1/chats/{chat_id}/messages/{msg_id}/media"
    async with client() as c:
        assert (await c.get(url)).status_code == 200
        assert (await c.get(url)).status_code == 200
        r = await c.get(url)
        assert r.status_code == 429
        assert r.json()["code"] == "RATE_LIMITED"


@pytest.mark.asyncio
async def test_anonymous_media_carries_type_and_full_file_id(adapters):
    """Regression: an anonymous PHOTO rendered as an empty card — the row has
    msg_type + media_file_id, but neither was serialized."""
    a = await mk_user(pid="7201", name="Sender")
    b = await mk_user(pid="7202", name="Receiver")
    async with db.session_scope() as s:
        th = AnonThread(owner_id=b.id, sender_id=a.id, status="open",
                        message_count=1, last_text="")
        s.add(th)
        await s.flush()
        s.add(AnonMessage(thread_id=th.id, sender_id=a.id, recipient_id=b.id,
                          text="", msg_type="photo", media_file_id=FID,
                          status="delivered"))
    async with client() as c:
        r = await c.get("/api/admin/v1/anonymous-messages")
        assert r.status_code == 200, r.text
        item = r.json()["items"][0]
        assert item["msgType"] == "photo"
        assert item["mediaMeta"]["fileId"] == FID
        assert item["mediaMeta"]["platform"] == "telegram"
        assert item["mediaMeta"]["mediaUrl"].endswith(f"/anonymous-messages/{item['id']}/media")

        # and the owner can stream the bytes once, on demand
        tg, _ = adapters
        register_file(tg)
        m2 = await c.get(item["mediaMeta"]["mediaUrl"])
        assert m2.status_code == 200 and m2.content == JPEG
        assert "no-store" in m2.headers["cache-control"]


# ------------------------------------------------------- bot side ----------
@pytest.mark.asyncio
async def test_super_admin_pasting_a_file_id_gets_the_content_back(adapters, monkeypatch):
    monkeypatch.setattr(settings, "admin_telegram_ids", str(OWNER_TG))
    tg, _ = adapters
    register_file(tg)
    o = owner()
    await o.register(adapters)
    o.mark()
    await o.say(FID)
    assert any("شناسه پیدا شد" in t for t in o.texts()), o.texts()
    assert tg.media, "the bot must actually resend the file"
    assert tg.media[-1]["type"] == "photo" and tg.media[-1]["file_id"] == FID
    # nothing was written anywhere
    async with db.session_scope() as s:
        assert await s.scalar(select(func.count(ChatMessage.id))) == 0


@pytest.mark.asyncio
async def test_super_admin_file_lookup_works_across_platforms(adapters, monkeypatch):
    """A Bale super admin pasting a TELEGRAM file_id: the id is meaningless to
    the Bale bot, so it is downloaded once from Telegram and uploaded once."""
    monkeypatch.setattr(settings, "admin_bale_ids", "7401")
    tg, bale = adapters
    register_file(tg)
    p = Persona("bale", 7401, "Boss", 35, "male")
    await p.register(adapters)
    p.mark()
    await p.say(FID)
    assert any("شناسه پیدا شد" in t for t in p.texts()), p.texts()
    assert bale.media, "the file must be re-uploaded to the Bale bot"
    assert bale.media[-1]["type"] == "photo"
    assert bale.media[-1]["bytes"] is True      # uploaded, not passed as an id
    assert bale.media[-1]["file_id"] is None


@pytest.mark.asyncio
async def test_a_plain_user_pasting_a_file_id_is_never_hijacked(adapters, monkeypatch):
    monkeypatch.setattr(settings, "admin_telegram_ids", "")   # nobody qualifies
    tg, _ = adapters
    register_file(tg)
    u = Persona("telegram", 7402, "Norm")
    await u.register(adapters)
    u.mark()
    await u.say(FID)
    # no lookup, no media resend — the line went through the ordinary flow
    assert not any("شناسه پیدا شد" in t for t in u.texts())
    assert not getattr(tg, "media", [])
    assert u.texts(), "the message must still be answered, not swallowed"


@pytest.mark.asyncio
async def test_file_lookup_is_skipped_while_an_input_step_is_armed(adapters, monkeypatch):
    """A half-finished flow owns its own text: pasting an id during a broadcast
    must become the broadcast text, never a file lookup."""
    monkeypatch.setattr(settings, "admin_telegram_ids", str(OWNER_TG))
    tg, _ = adapters
    register_file(tg)
    o = owner()
    await o.register(adapters)
    o.mark()
    await o.press("adm_bcast")
    await o.say(FID)
    assert (await o.user()).state["step"] == "adm_bcast_aud"
    async with db.session_scope() as s:
        me = (await s.execute(select(User).where(
            User.platform_user_id == str(OWNER_TG)))).scalar_one()
        assert me.state["content"]["text"] == FID
    assert not any("شناسه پیدا شد" in t for t in o.texts())
    assert not getattr(tg, "media", [])


@pytest.mark.asyncio
async def test_an_unresolvable_id_is_answered_instead_of_silently_swallowed(adapters,
                                                                            monkeypatch):
    monkeypatch.setattr(settings, "admin_telegram_ids", str(OWNER_TG))
    tg, _ = adapters
    o = owner()
    await o.register(adapters)
    o.mark()
    await o.say("Z" * 40)          # file_id shaped, but no bot knows it
    assert any("قابل بازیابی نیست" in t for t in o.texts()), o.texts()


@pytest.mark.asyncio
async def test_file_command_is_superadmin_only(adapters, monkeypatch):
    monkeypatch.setattr(settings, "admin_telegram_ids", str(OWNER_TG))
    tg, _ = adapters
    register_file(tg)

    u = Persona("telegram", 7403, "Norm")
    await u.register(adapters)
    u.mark()
    await u.say("/file " + FID)
    assert u.got("file_lookup_denied")

    o = owner()
    await o.register(adapters)
    o.mark()
    await o.say("/file")
    assert o.got("file_lookup_usage")

    o.mark()
    await o.say("/file " + FID)
    assert any("شناسه پیدا شد" in t for t in o.texts())
    assert tg.media and tg.media[-1]["file_id"] == FID

    o.mark()
    await o.say("/file " + "Q" * 40)
    assert o.got("file_lookup_failed")
