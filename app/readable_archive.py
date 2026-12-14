"""Readable, non-restorable chat history archive (``.html.gz``).

Created ONLY when the encrypted daily backup reaches its history size
threshold (compressed archive ~60 MiB or expanded JSON 32 MiB). In that case
the main encrypted backup switches to ``scope="operational"`` (no message
bodies) and every chat / anonymous thread and message is written to ONE
readable archive that is sent to the owner's Telegram PV for archiving.

Every row carries the fields the super-admin panel shows (participant
identities, chat/thread metadata, message text, media metadata without the
session-bound ``mediaUrl``) both as inert human-readable HTML and as escaped
``application/json`` data for machines. It is NOT restorable by design; the
encrypted ``.json.gz.enc`` backup stays the only restore source.

Everything streams in bounded batches to temporary files; the archive is
discarded after delivery.
"""
from __future__ import annotations

import asyncio
import gzip
import hashlib
import html
import json
import logging
import secrets
from datetime import timedelta
from pathlib import Path

from sqlalchemy import func, select, text
from sqlalchemy.orm import aliased

from . import db
from .db import utcnow

log = logging.getLogger("kanar.readable_archive")

FORMAT = "hamchat-readable-history-v1"
SCHEMA_VERSION = "readable-v1"
PART_BYTES = 18 * 1024 * 1024  # retrievable via getFile (20 MiB cap)
TABLES = ("chat", "chat_message", "anon_thread", "anon_message")
TITLE = "آرشیو خوانای تاریخچه هم‌چت"


def json_text(value) -> str:
    """JSON that can never break out of a <script> element."""
    return (
        json.dumps(
            value,
            ensure_ascii=False,
            default=lambda x: x.isoformat(),
            separators=(",", ":"),
        )
        .replace("<", "\\u003c")
        .replace(">", "\\u003e")
        .replace("&", "\\u0026")
    )


def script(kind: str, value) -> str:
    return f'<script type="application/json" class="{kind}">{json_text(value)}</script>\n'


def header(title: str = TITLE) -> str:
    return (
        '<!doctype html><html lang="fa" dir="rtl"><head><meta charset="utf-8">'
        '<meta name="viewport" content="width=device-width,initial-scale=1">'
        "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'; img-src data:; script-src 'none'\">"
        f"<title>{html.escape(title)}</title>"
        "<style>body{margin:0;background:#12141c;color:#e7eaf3;font:14px Tahoma,sans-serif;padding:24px}"
        "main{max-width:1100px;margin:auto}h1{font-size:22px;color:#aeb8ff}"
        ".row{background:#1e2230;border:1px solid #2a3042;border-radius:14px;padding:12px 14px;margin:10px 0}"
        ".chat{border-color:#39426f}.msg{background:#161925;padding:10px 12px}"
        ".meta{color:#949db3;font-size:12px;overflow-wrap:anywhere}"
        "pre{white-space:pre-wrap;overflow-wrap:anywhere;margin:8px 0 0}"
        "h2{font-size:15px;margin:0 0 6px}.flag{color:#f5a3bb;font-size:12px}"
        "summary{cursor:pointer}code{direction:ltr;unicode-bidi:embed}"
        "footer.row{color:#949db3;font-size:12px}</style></head><body><main>"
        f"<h1>💬 {html.escape(title)}</h1>"
        '<p class="meta">آرشیو خوانای گفتگوها و پیام‌های ناشناس · بدون رمزنگاری · فقط شناسه رسانه‌ها · '
        "زمان‌ها UTC · قابل بازیابی نیست</p>"
    )


def _e(value) -> str:
    return html.escape(str(value if value is not None else ""))


def _iso(dt) -> str:
    """UTC ISO timestamp in the same shape the panel API returns."""
    return dt.isoformat() + "Z" if dt else ""


def _identity(user, uid) -> dict:
    """Panel-visible identity of one user (anonymous-message shape + age/gender)."""
    if user is None:
        return {"id": str(uid), "name": "حساب حذف‌شده", "publicId": "",
                "platform": "", "ageGroup": "", "gender": ""}
    return {
        "id": str(uid),
        "name": user.display_name,
        "publicId": user.public_id or "",
        "platform": user.platform or "",
        "ageGroup": "13-17" if (user.age or 0) < 18 else "18-60",
        "gender": user.gender or "",
    }


def _participant(user, uid) -> dict:
    """Panel ``chat_session.participants[]`` shape, tolerating a missing user."""
    if user is None:
        return {"userId": str(uid), "publicId": "", "displayName": "حساب حذف‌شده",
                "platform": "", "ageGroup": "", "gender": ""}
    return {
        "userId": str(uid),
        "publicId": user.public_id or "",
        "displayName": user.display_name,
        "platform": user.platform or "",
        "ageGroup": "13-17" if (user.age or 0) < 18 else "18-60",
        "gender": user.gender or "",
    }


def chat_record(chat, user_a, user_b, report_id) -> dict:
    """One chat, the panel's chat header (without the message list)."""
    platforms = sorted({p for p in (
        user_a.platform if user_a else None, user_b.platform if user_b else None) if p})
    return {
        "id": str(chat.id),
        "participants": [_participant(user_a, chat.user_a_id),
                         _participant(user_b, chat.user_b_id)],
        "platforms": platforms,
        "crossPlatform": bool(chat.cross_platform),
        "ageGroup": chat.age_group,
        "kind": chat.kind or "anon",
        "status": {"ended": "ended", "terminated": "terminated_by_mod"}.get(
            chat.status, chat.status),
        "messageCount": chat.message_count,
        "hasReport": bool(chat.has_report),
        "reportId": str(report_id) if report_id else None,
        "startedAt": _iso(chat.started_at),
        "endedAt": _iso(chat.ended_at),
        "expiresAt": _iso((chat.started_at or utcnow()) + timedelta(days=30)),
    }


def chat_message_record(msg, sender) -> dict:
    """One chat message as shown in the panel transcript (mediaUrl omitted)."""
    return {
        "id": str(msg.id),
        "chatId": str(msg.chat_id),
        "senderId": str(msg.sender_id),
        "senderName": sender.display_name if sender else "حساب حذف‌شده",
        "type": msg.msg_type,
        "text": msg.text or "",
        "mediaMeta": ({
            "fileId": msg.media_file_id or "",
            "platform": sender.platform if sender else "",
            "fileSizeKb": (msg.media_size or 0) // 1024,
            "mimeType": msg.mime or "",
        } if msg.media_file_id else None),
        "flagged": bool(msg.flagged),
        "flagReason": msg.flag_reason or "",
        "sentAt": _iso(msg.created_at),
    }


def anon_thread_record(thread, owner, sender) -> dict:
    return {
        "id": str(thread.id),
        "owner": _identity(owner, thread.owner_id),
        "sender": _identity(sender, thread.sender_id),
        "status": thread.status,
        "lastText": thread.last_text,
        "messageCount": thread.message_count,
        "createdAt": _iso(thread.created_at),
        "updatedAt": _iso(thread.updated_at),
    }


def anon_message_record(msg, sender, recipient) -> dict:
    """One anonymous message as shown in the owner-only panel (mediaUrl omitted)."""
    return {
        "id": str(msg.id),
        "threadId": str(msg.thread_id),
        "sender": _identity(sender, msg.sender_id),
        "recipient": _identity(recipient, msg.recipient_id),
        "text": msg.text,
        "msgType": msg.msg_type,
        "mediaMeta": ({
            "fileId": msg.media_file_id or "",
            "platform": sender.platform if sender else "",
        } if msg.media_file_id else None),
        "status": msg.status,
        "isReply": bool(msg.is_reply),
        "legacySnapshot": bool(msg.legacy_snapshot),
        "createdAt": _iso(msg.created_at),
    }


def render_row(table: str, data: dict) -> str:
    """Inert JSON record + a compact human-readable card."""
    out = script("history-row", {"table": table, "row": data})
    if table == "chat":
        parts = data["participants"]
        names = " ↔ ".join(_e(p.get("displayName")) for p in parts)
        out += (
            f'<details class="row chat"><summary>💬 گفتگو #{_e(data["id"])} — {names} · '
            f'{_e(data.get("status"))} · {_e(data.get("kind"))} · {_e(data.get("messageCount"))} پیام</summary>'
            f'<p class="meta">پلتفرم‌ها: {_e(" / ".join(data.get("platforms") or []))}'
            f' · رده: {_e(data.get("ageGroup"))}'
            f' · گزارش: {"دارد (" + _e(data.get("reportId")) + ")" if data.get("hasReport") else "ندارد"}'
            f' · شروع: {_e(data.get("startedAt"))}'
            + (f' · پایان: {_e(data.get("endedAt"))}' if data.get("endedAt") else "")
            + f' · حذف خودکار: {_e(data.get("expiresAt"))}</p></details>\n'
        )
    elif table == "chat_message":
        media = data.get("mediaMeta")
        out += (
            f'<article class="row msg"><p class="meta">🗨 گفتگو #{_e(data.get("chatId"))} · '
            f'<b>{_e(data.get("senderName"))}</b> · {_e(data.get("sentAt"))} · {_e(data.get("type"))}</p>'
            + (f"<pre>{_e(data.get('text'))}</pre>" if data.get("text") else "")
            + (f'<p class="meta">رسانه: <code>{_e(media.get("fileId"))}</code> · '
               f'{_e(media.get("mimeType"))} · {_e(media.get("fileSizeKb"))} KB · '
               f'{_e(media.get("platform"))}</p>' if media else "")
            + (f'<p class="flag">پرچم‌گذاری فیلتر: {_e(data.get("flagReason"))}</p>'
               if data.get("flagged") else "")
            + "</article>\n"
        )
    elif table == "anon_thread":
        owner, sender = data.get("owner") or {}, data.get("sender") or {}
        out += (
            f'<details class="row chat"><summary>🔗 رشته ناشناس #{_e(data["id"])} — '
            f'{_e(owner.get("name"))} ↔ {_e(sender.get("name"))} · {_e(data.get("status"))} · '
            f'{_e(data.get("messageCount"))} پیام</summary>'
            + (f'<p class="meta">آخرین متن: {_e(data.get("lastText"))}</p>'
               if data.get("lastText") else "")
            + f'<p class="meta">ایجاد: {_e(data.get("createdAt"))} · به‌روزرسانی: {_e(data.get("updatedAt"))}</p>'
            "</details>\n"
        )
    elif table == "anon_message":
        sender, recipient = data.get("sender") or {}, data.get("recipient") or {}
        media = data.get("mediaMeta")
        out += (
            f'<article class="row msg"><p class="meta">💌 رشته #{_e(data.get("threadId"))} · '
            f'از: <b>{_e(sender.get("name"))}</b> ({_e(sender.get("platform"))}) → '
            f'به: <b>{_e(recipient.get("name"))}</b> ({_e(recipient.get("platform"))})</p>'
            + (f"<pre>{_e(data.get('text'))}</pre>" if data.get("text") else "")
            + (f'<p class="meta">رسانه ({_e(data.get("msgType"))}): <code>{_e(media.get("fileId"))}</code> · '
               f'{_e(media.get("platform"))}</p>' if media else "")
            + (f'<p class="meta">{_e(data.get("createdAt"))} · {_e(data.get("status"))}'
               + (" · پاسخ" if data.get("isReply") else "")
               + (" · آخرین متن قدیمی" if data.get("legacySnapshot") else "")
               + "</p></article>\n")
        )
    return out


def _file_sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


async def export_parts(session, directory) -> tuple[list[dict], dict]:
    """Stream every chat/thread/message into bounded ``.html.gz`` parts.

    Uses server-side cursors and streams one batch of rows at a time; the
    archive is gzip-compressed incrementally to temporary files inside
    ``directory``. Returns ``(parts, manifest)``; the caller owns the files.
    """
    if session.bind.dialect.name == "postgresql" and not session.in_transaction():
        await session.execute(text("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ"))
    archive_id = utcnow().strftime("%Y%m%d_%H%M%S") + "-" + secrets.token_hex(3)
    counts = {t: 0 for t in TABLES}
    parts: list[dict] = []
    state: dict = {}

    def open_part() -> None:
        path = Path(directory) / f"part-{len(parts) + 1:03d}.html.gz"
        fh = path.open("wb")
        gz = gzip.GzipFile(fileobj=fh, mode="wb", compresslevel=6, mtime=0)
        gz.write(header().encode())
        state.update(gz=gz, fh=fh, path=path, part_counts={t: 0 for t in TABLES})

    def compressed_size() -> int:
        state["gz"].flush()
        state["fh"].flush()
        return state["fh"].tell()

    def finish_part() -> None:
        gz, fh, path = state["gz"], state["fh"], state["path"]
        part_counts = dict(state["part_counts"])
        messages = part_counts["chat_message"] + part_counts["anon_message"]
        manifest = {
            "format": FORMAT,
            "schemaVersion": SCHEMA_VERSION,
            "archiveId": archive_id,
            "createdAt": utcnow().isoformat(),
            "part": len(parts) + 1,
            "counts": part_counts,
            "messages": messages,
            "restorable": False,
            "mediaBytesIncluded": False,
        }
        gz.write((
            f'<footer class="row">📊 این فایل: {messages} پیام · '
            f'{part_counts["chat_message"]} پیام گفتگو · {part_counts["anon_message"]} پیام ناشناس · '
            f'{part_counts["chat"]} گفتگو · {part_counts["anon_thread"]} رشته ناشناس</footer>\n'
            + script("history-manifest", manifest)
        ).encode())
        gz.close()
        fh.close()
        parts.append({
            "path": path,
            "counts": part_counts,
            "messages": messages,
            "sha256": _file_sha256(path),
            "size": path.stat().st_size,
        })
        state.update(gz=None, fh=None, path=None, part_counts=None)

    def write_row(table: str, data: dict) -> None:
        state["gz"].write(render_row(table, data).encode())
        state["part_counts"][table] += 1
        counts[table] += 1

    async def stream_query(stmt, handle) -> None:
        result = await session.stream(stmt.execution_options(yield_per=250))
        try:
            async for batch in result.partitions(250):
                for row in batch:
                    handle(row)
                await asyncio.sleep(0)
                if (compressed_size() > PART_BYTES
                        and sum(state["part_counts"].values()) > 0):
                    finish_part()
                    open_part()
        finally:
            await result.close()

    open_part()
    try:
        # ---- chats + every chat message, grouped by chat (LEFT JOIN keeps
        # chats without messages too) ----
        ua, ub, us = aliased(db.User), aliased(db.User), aliased(db.User)
        report_id = (select(func.min(db.Report.id))
                     .where(db.Report.chat_id == db.Chat.id)
                     .correlate(db.Chat).scalar_subquery())
        chats_stmt = (
            select(db.Chat, db.ChatMessage, ua, ub, us, report_id)
            .outerjoin(db.ChatMessage, db.ChatMessage.chat_id == db.Chat.id)
            .outerjoin(ua, ua.id == db.Chat.user_a_id)
            .outerjoin(ub, ub.id == db.Chat.user_b_id)
            .outerjoin(us, us.id == db.ChatMessage.sender_id)
            .order_by(db.Chat.id, db.ChatMessage.id)
        )
        seen_chats: set[int] = set()

        def on_chat_row(row) -> None:
            chat, msg, user_a, user_b, sender, rid = row
            if chat.id not in seen_chats:
                seen_chats.add(chat.id)
                write_row("chat", chat_record(chat, user_a, user_b, rid))
            if msg is not None:
                write_row("chat_message", chat_message_record(msg, sender))

        await stream_query(chats_stmt, on_chat_row)

        # ---- anonymous threads + every message, grouped by thread ----
        ow, sn, ms, mr = (aliased(db.User), aliased(db.User),
                          aliased(db.User), aliased(db.User))
        anon_stmt = (
            select(db.AnonThread, db.AnonMessage, ow, sn, ms, mr)
            .outerjoin(db.AnonMessage, db.AnonMessage.thread_id == db.AnonThread.id)
            .outerjoin(ow, ow.id == db.AnonThread.owner_id)
            .outerjoin(sn, sn.id == db.AnonThread.sender_id)
            .outerjoin(ms, ms.id == db.AnonMessage.sender_id)
            .outerjoin(mr, mr.id == db.AnonMessage.recipient_id)
            .order_by(db.AnonThread.id, db.AnonMessage.id)
        )
        seen_threads: set[int] = set()

        def on_anon_row(row) -> None:
            thread, msg, owner, sender, msg_sender, recipient = row
            if thread.id not in seen_threads:
                seen_threads.add(thread.id)
                write_row("anon_thread", anon_thread_record(thread, owner, sender))
            if msg is not None:
                write_row("anon_message",
                          anon_message_record(msg, msg_sender, recipient))

        await stream_query(anon_stmt, on_anon_row)
        # Finish the open part only if it has rows (or nothing was written at
        # all, so an empty DB still yields one valid, readable file).
        if sum(state["part_counts"].values()) > 0 or not parts:
            finish_part()
        else:
            state["gz"].close()
            state["fh"].close()
            state["path"].unlink(missing_ok=True)
            state.update(gz=None, fh=None, path=None, part_counts=None)
    finally:
        if state.get("gz") is not None:
            try:
                state["gz"].close()
            finally:
                state["fh"].close()

    # Total part count is only known now: append the closing markup + a
    # completion record as a concatenated gzip member, then rename to the
    # final file names.
    total = len(parts)
    total_messages = counts["chat_message"] + counts["anon_message"]
    closing = gzip.compress(
        (script("history-completion", {
            "format": FORMAT,
            "archiveId": archive_id,
            "parts": total,
            "totalCounts": counts,
            "messages": total_messages,
            "restorable": False,
        }) + "</main></body></html>").encode(),
        compresslevel=6, mtime=0,
    )
    for index, part in enumerate(parts, 1):
        with part["path"].open("ab") as fh:
            fh.write(closing)
        final = Path(part["path"]).with_name(
            f"hamchat_history_{archive_id}.html.gz" if total == 1
            else f"hamchat_history_{archive_id}.part{index:02d}of{total:02d}.html.gz")
        part["path"].rename(final)
        part["path"] = final
        part["filename"] = final.name
        part["index"] = index
        part["sha256"] = await asyncio.to_thread(_file_sha256, final)
        part["size"] = final.stat().st_size
    archive_hash = hashlib.sha256(
        "".join(p["sha256"] for p in parts).encode()).hexdigest()
    manifest = {
        "format": FORMAT,
        "schemaVersion": SCHEMA_VERSION,
        "archiveId": archive_id,
        "createdAt": utcnow().isoformat(),
        "counts": counts,
        "messages": total_messages,
        "parts": total,
        "sizeBytes": sum(p["size"] for p in parts),
        "sha256": archive_hash,
        "restorable": False,
        "mediaBytesIncluded": False,
    }
    return parts, manifest


def caption(manifest: dict, part: dict, total: int) -> str:
    counts = part["counts"]
    return (
        f'🗂 آرشیو خوانای تاریخچه هم‌چت (بدون رمز)\n'
        f'شناسه: {manifest["archiveId"]} | بخش {part["index"]} از {total}\n'
        f'📊 این فایل: {part["messages"]} پیام\n'
        f'💬 پیام گفتگو: {counts["chat_message"]} | 💌 پیام ناشناس: {counts["anon_message"]}\n'
        f'گفتگو: {counts["chat"]} | رشته ناشناس: {counts["anon_thread"]}\n'
        f'حجم: {part["size"]:,} بایت\n'
        f'SHA-256: {part["sha256"]}\n'
        "🔓 بدون رمز؛ محرمانه. این فایل فقط آرشیو خواناست و قابل بازیابی نیست؛ "
        "بازیابی پایگاه‌داده از فایل .json.gz.enc انجام می‌شود."
    )


async def deliver(bot, owner_id: int, parts: list[dict], manifest: dict) -> list[dict]:
    """Send every part to the owner's PV; returns the stored part records.

    Reads one part at a time (each bounded by PART_BYTES) so memory stays
    flat. Platform errors propagate to the caller.
    """
    total = len(parts)
    sent: list[dict] = []
    for part in parts:
        data = part["path"].read_bytes()
        msg = await bot.call("sendDocument", {
            "chat_id": owner_id,
            "caption": caption(manifest, part, total),
        }, files={"document": (part["filename"], data, "application/gzip")})
        doc = (msg or {}).get("document") or {}
        sent.append({
            "index": part["index"],
            "message_id": (msg or {}).get("message_id"),
            "file_id": doc.get("file_id"),
            "size": part["size"],
            "sha256": part["sha256"],
            "messages": part["messages"],
        })
    try:
        await bot.send_message(
            owner_id,
            f'✅ آرشیو خوانای تاریخچه {manifest["archiveId"]} کامل ارسال شد؛ '
            f'{total} فایل، {manifest["messages"]} پیام. '
            "این فایل قابل بازیابی نیست و جای بکاپ رمزنگاری‌شده را نمی‌گیرد.",
        )
    except Exception:  # noqa: BLE001 — the receipt is cosmetic; files are sent
        log.warning("readable archive receipt message failed", exc_info=True)
    return sent
