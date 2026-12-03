"""v2.11: media broadcasts (photo, video, GIF, voice, music, file — with
caption) and forwarded-message broadcasts.

The admin sends ANY single message to the bot. If it is a forwarded message
the admin chooses:

* ``forward`` — keep the source. Users on the SAME platform as the admin get a
  real forward (the app shows «Forwarded from …»); users on the other platform
  get a copy with a «↪️ فوروارد از: …» line, because a Telegram message cannot
  be forwarded into Bale (or back). If the original message was deleted the
  forward falls back to that labelled copy automatically.
* ``copy`` — send it without attribution (the old behaviour).

Cross-platform media is downloaded ONCE from the source platform, uploaded to
the first recipient on the other platform, and the new file_id returned by that
upload is reused for everybody else.
"""
from __future__ import annotations

import logging
from typing import Optional

from .config import RUNTIME, settings
from .platform import PlatformError, UnsupportedMethod

log = logging.getLogger("kanar.broadcast_media")

MEDIA_TYPES = ("photo", "video", "animation", "audio", "voice", "document")
TYPE_LABELS = {"text": "📝 متن", "photo": "🖼 عکس", "video": "🎬 ویدیو", "animation": "🎞 گیف",
               "audio": "🎵 موزیک", "voice": "🎙 ویس", "document": "📎 فایل"}


def forward_label(msg: dict) -> Optional[str]:
    """Human-readable source of a forwarded message, or None if not forwarded.
    Telegram (Bot API 7+) sends ``forward_origin``; Bale and older servers
    send the legacy ``forward_from*`` fields."""
    origin = msg.get("forward_origin")
    if isinstance(origin, dict):
        kind = origin.get("type")
        if kind == "user":
            u = origin.get("sender_user") or {}
            return _person(u) or "کاربر"
        if kind == "hidden_user":
            return str(origin.get("sender_user_name") or "کاربر پنهان")
        if kind in ("chat", "channel"):
            c = origin.get("chat") or origin.get("sender_chat") or {}
            return _chat(c) or "کانال"
        return "منبع نامشخص"
    if isinstance(msg.get("forward_from_chat"), dict):
        return _chat(msg["forward_from_chat"]) or "کانال"
    if isinstance(msg.get("forward_from"), dict):
        return _person(msg["forward_from"]) or "کاربر"
    if msg.get("forward_sender_name"):
        return str(msg["forward_sender_name"])
    if msg.get("forward_date"):
        return "منبع نامشخص"
    return None


def _person(u: dict) -> str:
    name = " ".join(x for x in (u.get("first_name"), u.get("last_name")) if x).strip()
    if u.get("username"):
        name = f"{name} (@{u['username']})" if name else f"@{u['username']}"
    return name[:80]


def _chat(c: dict) -> str:
    title = str(c.get("title") or "").strip()
    if c.get("username"):
        title = f"{title} (@{c['username']})" if title else f"@{c['username']}"
    return title[:80]


def extract_content(platform: str, msg: dict) -> Optional[dict]:
    """Describe the admin's message, or None when the type cannot be broadcast
    (stickers, video notes, polls, locations … are not supported on both
    platforms)."""
    content: dict = {"platform": platform, "chat_id": (msg.get("chat") or {}).get("id"),
                     "message_id": msg.get("message_id"), "forward_label": forward_label(msg)}
    if msg.get("text"):
        content.update(type="text", text=str(msg["text"])[:4000])
        return content
    for mtype in MEDIA_TYPES:
        media = msg.get(mtype)
        if not media:
            continue
        if mtype == "photo":
            if not isinstance(media, list):
                return None
            media = media[-1]
        if not isinstance(media, dict) or not media.get("file_id"):
            return None
        content.update(type=mtype, file_id=media["file_id"],
                       file_size=int(media.get("file_size") or 0),
                       file_name=str(media.get("file_name") or f"hamchat_{mtype}")[:120],
                       caption=str(msg.get("caption") or "")[:1024])
        return content
    return None


def preview(content: dict) -> str:
    """Short text stored as the campaign message (lists, web panel)."""
    kind = content.get("type", "text")
    body = content.get("text") if kind == "text" else content.get("caption")
    head = "" if kind == "text" else f"[{TYPE_LABELS.get(kind, kind)}] "
    if content.get("forward_label"):
        head += f"[↪️ {content['forward_label']}] "
    return (head + (body or "")).strip()[:4000] or head.strip()


def _uploaded_file_id(res: dict, mtype: str) -> Optional[str]:
    media = (res or {}).get(mtype)
    if mtype == "photo" and isinstance(media, list) and media:
        media = media[-1]
    if isinstance(media, dict):
        return media.get("file_id")
    return None


async def deliver(adp, platform: str, chat_id, content: dict, mode: str, cache: dict) -> None:
    """Send one broadcast item to one user (raises PlatformError on failure)."""
    same = platform == content.get("platform")
    label = content.get("forward_label") if mode == "forward" else None
    if mode == "forward" and same and content.get("message_id") and not cache.get("forward_broken"):
        try:
            await adp.forward_message(chat_id, content["chat_id"], content["message_id"], bulk=True)
            return
        except PlatformError as exc:
            desc = (exc.description or "").lower()
            source_gone = exc.error_code == 400 and (
                "message to forward not found" in desc or "message_id_invalid" in desc
                or ("message" in desc and "not found" in desc))
            if not source_gone:
                raise
            # the admin deleted the original — keep going with labelled copies
            log.warning("broadcast forward source gone, falling back to copies: %s", exc)
            cache["forward_broken"] = True
    prefix = f"↪️ فوروارد از: {label}\n\n" if label else ""
    kind = content.get("type", "text")
    if kind == "text":
        await adp.send_message(chat_id, (prefix + (content.get("text") or ""))[:4096], bulk=True)
        return
    caption = (prefix + (content.get("caption") or ""))[:1024]
    if same:
        await adp.send_media(chat_id, kind, content["file_id"], caption=caption, bulk=True)
        return
    key = f"fid:{platform}"
    if cache.get(key):
        await adp.send_media(chat_id, kind, cache[key], caption=caption, bulk=True)
        return
    data = cache.get("bytes")
    if data is None:
        src = RUNTIME.get(f"adapter_{content.get('platform')}")
        if src is None:
            raise PlatformError("broadcast", 503, "source adapter unavailable")
        if content.get("file_size") and content["file_size"] > settings.cross_media_max_bytes:
            raise UnsupportedMethod("download", "file exceeds cross-platform limit")
        try:
            data = await src.download_file(content["file_id"], settings.cross_media_max_bytes)
        except PlatformError:
            raise
        except Exception as exc:   # network / HTTP status while downloading
            raise PlatformError("download", 0, f"source download failed: {type(exc).__name__}") from exc
        cache["bytes"] = data
    res = await adp.send_media(chat_id, kind, bytes_data=data,
                               filename=content.get("file_name") or f"hamchat_{kind}",
                               caption=caption, bulk=True)
    fid = _uploaded_file_id(res, kind)
    if fid:
        cache[key] = fid
        cache.pop("bytes", None)   # only one «other» platform exists
