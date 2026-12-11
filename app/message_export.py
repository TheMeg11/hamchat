"""v2.10: admin export of ALL stored chat messages of one user as a UTF-8 txt.

Both sides of every conversation are included (the user's and the partner's
messages), grouped per chat with the chat id, kind, partner public id and
timestamps (Tehran time). Messages already removed by the retention purge are,
naturally, not part of the export — the header says so.

Callers MUST check the ``chats.view_all`` permission and write an audit-log
row (``users.messages_exported``); both admin surfaces (bot + web) do.
"""
from __future__ import annotations

from datetime import datetime
from typing import Optional

from sqlalchemy import or_, select

from . import db, service

MAX_MESSAGES = 200_000

MEDIA_LABEL = {
    "photo": "عکس", "voice": "ویس", "video": "ویدیو", "document": "فایل", "audio": "موزیک",
    "sticker": "استیکر", "gif": "گیف", "animation": "گیف", "location": "لوکیشن",
    "contact": "مخاطب", "video_note": "ویدیو مسیج", "poll": "نظرسنجی",
}


def _ts(d: Optional[datetime]) -> str:
    if not d:
        return "—"
    from datetime import timezone
    if d.tzinfo is None:
        d = d.replace(tzinfo=timezone.utc)
    return d.astimezone(service.TEHRAN).strftime("%Y-%m-%d %H:%M:%S")


def _who(u: Optional[db.User]) -> str:
    if u is None:
        return "کاربر حذف‌شده"
    return f"{u.display_name or '—'} ({u.public_id})"


async def build(s, user: db.User, actor: str) -> tuple[str, bytes, dict]:
    """Return (filename, utf-8 bytes, stats)."""
    chats = list((await s.execute(select(db.Chat).where(
        or_(db.Chat.user_a_id == user.id, db.Chat.user_b_id == user.id))
        .order_by(db.Chat.started_at, db.Chat.id))).scalars())
    partner_ids = {c.user_b_id if c.user_a_id == user.id else c.user_a_id for c in chats}
    partners = {}
    if partner_ids:
        partners = {u.id: u for u in (await s.execute(
            select(db.User).where(db.User.id.in_(partner_ids)))).scalars()}
    body: list[str] = []
    total = mine = theirs = 0
    with_msgs = 0
    truncated = False
    for c in chats:
        if total >= MAX_MESSAGES:
            truncated = True
            break
        msgs = list((await s.execute(select(db.ChatMessage).where(
            db.ChatMessage.chat_id == c.id).order_by(db.ChatMessage.created_at, db.ChatMessage.id)
            .limit(MAX_MESSAGES - total))).scalars())
        pid = c.user_b_id if c.user_a_id == user.id else c.user_a_id
        partner = partners.get(pid)
        kind = "اتاق دوستان" if (c.kind or "anon") == "friend" else "چت ناشناس"
        cross = " · بین‌پلتفرمی" if c.cross_platform else ""
        body.append("")
        body.append("=" * 64)
        body.append(f"گفتگو #{c.id} · {kind}{cross} · وضعیت: {c.status}"
                    + (f" ({c.end_reason})" if c.end_reason else ""))
        body.append(f"هم‌چت: {_who(partner)}"
                    + (f" · پلتفرم: {partner.platform}" if partner else ""))
        body.append(f"شروع: {_ts(c.started_at)} · پایان: {_ts(c.ended_at)}"
                    + (" · ⚠️ گزارش‌شده" if c.has_report else ""))
        body.append(f"پیام‌های ذخیره‌شده: {len(msgs)}")
        body.append("-" * 64)
        if msgs:
            with_msgs += 1
        else:
            body.append("(پیامی از این گفتگو ذخیره نشده است)")
        for m in msgs:
            if m.sender_id == user.id:
                who = f"کاربر ← {user.display_name or '—'}"
                mine += 1
            else:
                who = f"هم‌چت ← {partner.display_name if partner else '—'}"
                theirs += 1
            total += 1
            content = (m.text or "").replace("\r", "")
            if m.msg_type != "text":
                label = MEDIA_LABEL.get(m.msg_type, m.msg_type)
                content = f"[{label}]" + (f" {content}" if content else "")
            if m.flagged:
                content += f"  ⟨فیلتر: {m.flag_reason or 'flagged'}⟩"
            content = content.replace("\n", "\n" + " " * 4)
            body.append(f"[{_ts(m.created_at)}] {who}: {content}")
    remaining = max(0, MAX_MESSAGES - total)
    anon = list(await s.scalars(select(db.AnonMessage).where(or_(
        db.AnonMessage.sender_id == user.id, db.AnonMessage.recipient_id == user.id))
        .order_by(db.AnonMessage.created_at, db.AnonMessage.id).limit(remaining + 1)))
    if len(anon) > remaining:
        truncated = True
        anon = anon[:remaining]
    if anon:
        ids = {m.sender_id for m in anon} | {m.recipient_id for m in anon}
        people = {p.id: p for p in await s.scalars(select(db.User).where(db.User.id.in_(ids)))}
        body += ["", "=" * 64, "پیام‌های ناشناس ارسالی و دریافتی", "=" * 64]
        for m in anon:
            total += 1
            if m.sender_id == user.id:
                mine += 1
            else:
                theirs += 1
            content = m.text.replace("\r", "").replace("\n", "\n    ")
            kind = getattr(m, "msg_type", "text") or "text"
            if kind != "text":
                content = (f"[رسانه: {kind}] " + content).rstrip()
            legacy = " · آخرین متن قدیمی" if m.legacy_snapshot else ""
            body.append(f"[{_ts(m.created_at)}] {_who(people.get(m.sender_id))} → "
                        f"{_who(people.get(m.recipient_id))} ({m.status}{legacy}): {content}")
    header = [
        "HamChat — خروجی کامل پیام‌های کاربر",
        "=" * 64,
        f"کاربر: {_who(user)} · پلتفرم: {user.platform} · شناسه پلتفرم: {user.platform_user_id}",
        f"عضویت: {_ts(user.registered_at)} · وضعیت حساب: {user.status}",
        f"تاریخ تهیه: {_ts(db.utcnow())} (وقت تهران) · تهیه‌کننده: {actor}",
        f"تعداد گفتگوها: {len(chats)} (دارای پیام: {with_msgs}) · کل پیام‌ها: {total}"
        f" (کاربر: {mine} · هم‌چت‌ها: {theirs})",
        "توجه: پیام‌هایی که طبق سیاست نگهداری داده پاک شده‌اند در این فایل نیستند.",
        "این فایل حاوی اطلاعات خصوصی است؛ فقط برای بررسی‌های مجاز استفاده و پس از آن حذف شود.",
    ]
    if truncated:
        header.append(f"⚠️ به دلیل حجم زیاد فقط {MAX_MESSAGES} پیام اول آورده شده است.")
    text = "\n".join(header + body) + "\n"
    stamp = db.utcnow().strftime("%Y%m%d-%H%M")
    filename = f"hamchat-messages-{user.public_id}-{stamp}.txt"
    stats = {"chats": len(chats), "messages": total, "own": mine, "partner": theirs,
             "truncated": truncated, "anonymous": len(anon)}
    # BOM so Windows Notepad shows Persian correctly
    return filename, ("\ufeff" + text).encode("utf-8"), stats
