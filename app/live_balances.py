"""One live balance row on each participant's latest received chat message.

Independent of control panels: never removes their buttons or sends a message.
Persisted pointers survive restarts. Edits use only spare platform capacity;
coalesced, bounded background workers serialize each chat and retry briefly.
"""
from __future__ import annotations

import asyncio
import logging

from sqlalchemy import select, update

from . import db
from .config import RUNTIME
from .i18n import tr
from .platform import PlatformError

log = logging.getLogger("hamchat.live_balances")
COALESCE_SECONDS = 0.2
MAX_WORKERS = 500
_tasks: dict[int, asyncio.Task] = {}
_dirty: set[int] = set()
_slot_loop = None
_slots = None


def _semaphore():
    global _slot_loop, _slots
    loop = asyncio.get_running_loop()
    if _slot_loop is not loop:
        _slot_loop, _slots = loop, asyncio.Semaphore(4)
    return _slots


def keyboard(language: str, chat_id: int, mine: int, partner: int) -> list:
    return [[{"text": tr(language, key, n=value),
              "callback_data": f"bal:{chat_id}",
              "style": "danger" if value < 10 else None}
             for key, value in (("balance_inline_self", mine),
                                ("balance_inline_partner", partner))]]


def request(chat_id: int) -> None:
    if chat_id in _tasks:
        _dirty.add(chat_id)
        return
    if len(_tasks) >= MAX_WORKERS:
        # Cosmetic work must never create an unbounded queue under load.
        log.warning("balance edit queue full; deferring chat %s to next activity", chat_id)
        return
    try:
        task = asyncio.get_running_loop().create_task(_worker(chat_id))
    except RuntimeError:
        return
    _tasks[chat_id] = task


async def _edit(adp, user, mid, rows) -> bool:
    try:
        result = await adp.edit_reply_markup(user.platform_user_id, mid, rows, optional=True)
        return result is not None and result is not False
    except PlatformError as exc:
        desc = exc.description.lower()
        if exc.error_code == 400 and "message is not modified" in desc:
            return True
        if exc.error_code == 400 and any(x in desc for x in (
            "message to edit not found", "message can't be edited", "message_id_invalid")):
            # Deleted/expired messages cannot be edited. No retry can fix one;
            # allow the next incoming message to take over instead.
            return True
        return False
    except Exception:
        log.debug("balance markup edit failed", exc_info=True)
        return False


async def _refresh(chat_id: int) -> bool:
    async with db.session_scope() as s:
        chat = await s.get(db.Chat, chat_id)
        if not chat:
            return True
        active = chat.status == "active"
        users = [await s.get(db.User, uid) for uid in (chat.user_a_id, chat.user_b_id)]
        snapshots = []
        for i, (user, other) in enumerate(((users[0], users[1]), (users[1], users[0]))):
            if not user or not other:
                continue
            field = "balance_message_a" if i == 0 else "balance_message_b"
            latest = None
            if active and user.status == "active" and other.status == "active":
                latest = await s.scalar(select(db.ChatMessage.dst_msg_id).where(
                    db.ChatMessage.chat_id == chat_id,
                    db.ChatMessage.sender_id == other.id,
                    db.ChatMessage.dst_msg_id.is_not(None),
                ).order_by(db.ChatMessage.id.desc()).limit(1))
            rows = keyboard(user.language, chat_id, user.coin_balance, other.coin_balance)
            snapshots.append((user, field, getattr(chat, field), latest, rows))
    # No database connection/row lock held during platform I/O.
    success = True
    for user, field, previous, latest, rows in snapshots:
        if not previous and not latest:
            continue  # no incoming message yet: never create a placeholder
        adp = RUNTIME.get(f"adapter_{user.platform}")
        if not adp:
            success = False
            continue
        if previous and previous != latest:
            if not await _edit(adp, user, previous, None):
                success = False
                continue  # don't create a second row while the old one remains
        if previous != latest:
            async with db.session_scope() as s:
                # Persist BEFORE attaching: cancellation/crash after the edit
                # must not leave an untracked row on an older message.
                # Update ONLY our pointer, never stale chat business fields.
                await s.execute(update(db.Chat).where(db.Chat.id == chat_id).values(**{field: latest}))
        if latest and not await _edit(adp, user, latest, rows):
            success = False
    return success


async def _worker(chat_id: int) -> None:
    failures = 0
    try:
        while True:
            await asyncio.sleep(COALESCE_SECONDS if not failures else min(2.0, 0.5 * 2 ** failures))
            _dirty.discard(chat_id)
            try:
                async with _semaphore():
                    ok = await asyncio.wait_for(_refresh(chat_id), timeout=10)
            except Exception:
                log.debug("balance refresh failed for chat %s", chat_id, exc_info=True)
                ok = False
            if ok:
                failures = 0
                if chat_id not in _dirty:
                    break
            else:
                failures += 1
                if failures >= 4:
                    break  # recover from persisted pointers on next activity
    finally:
        _dirty.discard(chat_id)
        _tasks.pop(chat_id, None)


async def on_wallet_events(events: dict) -> None:
    if not events:
        return
    ids = list(events)
    async with db.session_scope() as s:
        chats = list(await s.scalars(select(db.Chat.id).where(
            db.Chat.status == "active",
            (db.Chat.user_a_id.in_(ids)) | (db.Chat.user_b_id.in_(ids)),
        )))
    for chat_id in chats:
        request(chat_id)


async def drain() -> None:
    """Tests/shutdown: wait until the finite cosmetic queue is idle."""
    while _tasks:
        await asyncio.gather(*list(_tasks.values()), return_exceptions=True)


async def shutdown() -> None:
    tasks = list(_tasks.values())
    for task in tasks:
        task.cancel()
    await asyncio.gather(*tasks, return_exceptions=True)
    _tasks.clear()
    _dirty.clear()


async def popup(platform: str, query: dict) -> None:
    """Answer exactly once; never trust a chat/partner ID supplied by a client."""
    adp = RUNTIME.get(f"adapter_{platform}")
    if not adp or not query.get("id"):
        return
    text = tr("fa", "balance_popup_expired")
    async with db.session_scope() as s:
        user = await s.scalar(select(db.User).where(
            db.User.platform == platform,
            db.User.platform_user_id == str((query.get("from") or {}).get("id", ""))))
        if user:
            text = tr(user.language, "balance_popup_expired")
            raw = (query.get("data") or "").split(":")
            chat = await s.get(db.Chat, int(raw[1])) if len(raw) == 2 and raw[1].isascii() and raw[1].isdigit() and len(raw[1]) <= 18 else None
            origin = str(((query.get("message") or {}).get("chat") or {}).get("id", ""))
            if (chat and chat.status == "active" and user.status == "active"
                    and user.id in (chat.user_a_id, chat.user_b_id)
                    and origin == user.platform_user_id):
                other_id = chat.user_b_id if user.id == chat.user_a_id else chat.user_a_id
                other = await s.get(db.User, other_id)
                if other and other.status == "active":
                    text = tr(user.language, "balance_popup", mine=user.coin_balance, partner=other.coin_balance)
    try:
        await adp.answer_callback(query["id"], text[:200], alert=True)
    except PlatformError:
        pass
