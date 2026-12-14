"""User-facing bot logic (shared by Telegram and Bale) — v3."""
from __future__ import annotations

import asyncio
import logging
import secrets
from datetime import timedelta
from typing import Optional
from weakref import WeakValueDictionary

from sqlalchemy import delete, func, select

from . import service, orders, db
from .config import RUNTIME, settings
from .db import (AnonThread, Block, Chat, ChatMessage, Friend, MediaType, Payment,
                 QueueEntry, Report, StorePackage, User, session_scope, utcnow)
from .i18n import (GENDER_LABEL, GREGORIAN_MONTHS, JALALI_MONTHS, LANG_NAMES,
                   PLATFORM_LABEL, tr)
from .platform import CROSS_OK, PlatformError, UnsupportedMethod
from .media_inspect import looks_like_file_id
from .moderation import check_display_name
from . import growth

log = logging.getLogger("kanar.bot")

NAME_AGE_CHANGE_COST = 10  # coins, configurable via economy settings

# v2.5 UX: steps that wait for the user to type something — all of them can be
# abandoned with «لغو» / cancel instead of being stuck in the flow.
TEXT_ENTRY_STEPS = frozenset({
    "name", "bio", "photo", "custom_coins", "edit_name", "edit_age",
    "anon_msg", "anon_reply", "direct_msg_target", "direct_msg_text",
    "friend_msg", "appeal", "birth_year", "birth_month", "birth_day",
    "ref_wd_dest", "ref_wd_name", "game_guess", "fr_search",
    "find_target", "gift_note",
})
CANCEL_WORDS = frozenset({"لغو", "cancel", "/cancel"})

# ---- v2.8: in-chat input guard ---------------------------------------------
# A text-entry step (edit age, promo code, custom amount, bio…) must never
# swallow chat messages. Decision table for «user is in an active chat AND has
# a pending step»:
#   stale   – step started before this chat (or has no timestamp) → drop it,
#             relay the message silently;
#   cancel  – «لغو»/cancel → drop it, show the chat panel;
#   process – input fits the step (digits for amounts, a code-like token for a
#             promo, a photo for the photo step, text for free-text steps);
#   close   – input does not fit → drop the step, tell the user briefly and
#             relay the message to the partner (chat has priority).
CHAT_NUMERIC_STEPS = frozenset({"custom_coins", "edit_age"})
CHAT_TEXT_STEPS = frozenset({"bio", "edit_name", "anon_msg", "anon_reply",
                             "direct_msg_target", "direct_msg_text", "friend_msg",
                             "game_guess", "find_target", "gift_note"})
_PROMO_TOKEN = __import__("re").compile(r"^[A-Za-z0-9_\-]{3,32}$")
_ANY_DIGITS = str.maketrans("۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩", "01234567890123456789")


IN_CHAT_STEP_TTL = 600  # seconds a deliberately opened step stays armed in a chat


async def _conversation_moved_on(s, chat: Chat, user: User, state: Optional[dict]) -> bool:
    """True when the user's text is most likely a chat reply rather than the
    answer to the step they opened: the partner wrote since the step started
    (e.g. «how old are you?» → «25» is NOT an age edit), or it is too old."""
    import time as _time
    from datetime import datetime as _dt, timezone as _tz
    from .db import state_started_at
    ts = state_started_at(state)
    if _time.time() - ts > IN_CHAT_STEP_TTL:
        return True
    since = _dt.fromtimestamp(ts, _tz.utc).replace(tzinfo=None)
    other = chat.user_b_id if chat.user_a_id == user.id else chat.user_a_id
    with s.no_autoflush:
        spoke = (await s.execute(select(ChatMessage.id).where(
            ChatMessage.chat_id == chat.id, ChatMessage.sender_id == other,
            ChatMessage.created_at >= since).limit(1))).first()
    return spoke is not None


def chat_input_decision(state: Optional[dict], chat: Chat, text: str, msg: dict) -> str:
    from datetime import timezone as _tz
    from .db import state_started_at
    step = str((state or {}).get("step") or "")
    if not step:
        return "none"
    started = chat.started_at.replace(tzinfo=_tz.utc).timestamp() if chat.started_at else 0.0
    if state_started_at(state) < started:
        return "stale"
    raw = (text or "").strip()
    is_text = bool(msg.get("text"))
    if is_text and raw.lower() in CANCEL_WORDS:
        return "cancel"
    if step in CHAT_NUMERIC_STEPS:
        return "process" if is_text and raw.translate(_ANY_DIGITS).isdigit() else "close"
    if step == "m_promo":
        return "process" if is_text and _PROMO_TOKEN.match(raw) else "close"
    if step == "photo":
        return "process" if msg.get("photo") else "close"
    if step in ("ref_wd_dest", "ref_wd_name"):
        # v2.10: cash-out details are never collected inside a chat (the flow
        # refuses to start there); a leftover step must not eat chat lines.
        return "close"
    if step in CHAT_TEXT_STEPS or step.startswith("adm"):
        return "process" if is_text else "close"
    return "stale"  # registration / appeal / unknown steps never belong to a chat


def kb(*rows):
    return [list(r) for r in rows]


def btn(text: str, data: str, style: Optional[str] = "auto") -> dict:
    """Glass (inline) button. ``style`` = primary/success/danger forces a
    Telegram colour, None forces a plain button, "auto" (default) lets
    keyboards.auto_style pick one from the action."""
    b = {"text": text, "callback_data": data}
    if style != "auto":
        b["style"] = style
    return b


def back_kb(lang: str, extra_rows=None):
    """Every submenu ends with a Back-to-home button."""
    rows = list(extra_rows or [])
    rows.append([btn(tr(lang, "btn_back"), "back_home")])
    return rows


def adapter(platform: str):
    return RUNTIME.get(f"adapter_{platform}")


def _touch_seen(user: User) -> None:
    """v2.12: write last_seen_at at most once a minute. Every write takes
    the user's row lock until the update commits; nothing reads it at finer
    than 5-minute resolution (online counters, invites, audiences)."""
    now = utcnow()
    if user.last_seen_at is None or (now - user.last_seen_at).total_seconds() >= 60:
        user.last_seen_at = now


# ------------------------------------------- v2.11 normal keyboards ------
_RKB_PENDING = "rkb_pending"


def _rkb_key(user: User) -> str:
    return f"{user.platform}:{user.platform_user_id}"


def want_reply_keyboard(user: User, mode: str) -> None:
    """Remember that the next plain message to this user must (re)install the
    normal keyboard of ``mode`` (e.g. «home» right after a chat ended)."""
    from collections import OrderedDict
    pending = RUNTIME.setdefault(_RKB_PENDING, OrderedDict())
    pending[_rkb_key(user)] = mode
    while len(pending) > 10000:
        pending.pop(next(iter(pending)))


def _take_pending_keyboard(user: User) -> Optional[str]:
    return RUNTIME.get(_RKB_PENDING, {}).pop(_rkb_key(user), None)


async def _is_admin_cached(user: User) -> bool:
    """Admin flag for DISPLAY only (the admin row on the normal keyboard).
    Cached for a minute so in-chat notices do not query BotAdmin every time;
    every real permission check still calls _is_admin / get_role."""
    import time as _time
    from collections import OrderedDict
    cache = RUNTIME.setdefault("rkb_admin_cache", OrderedDict())
    key = _rkb_key(user)
    hit = cache.get(key)
    now = _time.monotonic()
    if hit and now - hit[1] < 60:
        return hit[0]
    val = await _is_admin(user)
    cache[key] = (val, now)
    while len(cache) > 5000:
        cache.pop(next(iter(cache)))
    return val


async def reply_keyboard(user: User, mode: str, *, retire: bool = False) -> dict:
    """Normal (reply) keyboard for ``mode``: home | search | chat | room."""
    from . import keyboards
    admin = await _is_admin_cached(user)
    if mode in ("home", "search"):
        markup = keyboards.home_keyboard(user.language, searching=(mode == "search"), admin=admin)
    else:
        # Validate the active chat instead of trusting a detached snapshot.
        async with session_scope() as s:
            chat = await service.active_chat_for(s, user.id)
            me = await s.get(User, user.id)
            partner = await partner_of(s, chat, me) if chat and me else None
        if not chat or not me or not partner:
            return keyboards.home_keyboard(user.language, admin=admin)
        markup = keyboards.chat_keyboard(
            user.language, friend=((chat.kind or "anon") == "friend"), admin=admin)
    if retire:
        markup["retire"] = True
    return markup


async def send(user: User, key: str, keyboard=None, reply_to=None,
               kind: str = "panel", chat_id: Optional[int] = None,
               reply: Optional[str] = None, **kw) -> Optional[dict]:
    """Send a translated message.

    v2.11: ``reply`` (home/search/chat/room) attaches that normal keyboard to
    a message without glass buttons. A keyboard switch that is still pending
    (chat just ended) rides on the next plain message, or — when this message
    has glass buttons — follows it as a short «main menu below» note.
    """
    adp = adapter(user.platform)
    if not adp:
        return
    pending = _take_pending_keyboard(user) if reply is None else None
    if reply is not None:
        RUNTIME.get(_RKB_PENDING, {}).pop(_rkb_key(user), None)
    markup = keyboard
    if keyboard is None and (reply or pending):
        markup = await reply_keyboard(user, reply or pending)
        pending = None
    if markup is None:
        # Piggyback on an ordinary bot response. Reply keyboards cannot be
        # edited silently, so never send a separate balance-refresh message.
        async with session_scope() as s:
            chat = await service.active_chat_for(s, user.id)
        if chat:
            markup = await reply_keyboard(user, "room" if chat.kind == "friend" else "chat")
    try:
        from . import panels
        result = await panels.send(adp, user.platform, user.platform_user_id,
                          tr(user.language, key, **kw), keyboard=markup,
                          reply_to=reply_to, kind=kind, chat_id=chat_id)
        if pending:
            await panels.send(adp, user.platform, user.platform_user_id,
                              tr(user.language, "kb_home_ready"),
                              keyboard=await reply_keyboard(user, pending), kind="note")
        return result
    except PlatformError as exc:
        # v2.4: 403-class failures mean the user blocked the bot / deactivated
        # their account — isolate them so reminders & broadcasts never retry.
        if exc.error_code in (400, 403):
            await growth.mark_bot_blocked(user.id, user.platform, str(exc))
        log.warning("send failed to %s/%s: %s", user.platform, user.public_id, exc)


async def send_controls(user: User, chat_id: int, key: str = "chat_controls_hint",
                        text: Optional[str] = None, keyboard=None) -> bool:
    """Send/refresh the ONE chat-control panel of an active chat.

    The panel is tagged with the chat id so panels.retire_chat() can turn it
    into a search CTA the moment the chat ends (v2.5 stale-keyboard fix)."""
    adp = adapter(user.platform)
    if not adp:
        return False
    if keyboard is not None:
        kb_ = keyboard
    else:
        # v2.11: in-chat notices carry the normal chat keyboard (bottom of the
        # screen) instead of a fresh copy of the old 11-button glass panel.
        async with session_scope() as s:
            c = await s.get(Chat, chat_id)
            friend = bool(c and (c.kind or "anon") == "friend")
        kb_ = await reply_keyboard(user, "room" if friend else "chat")
        RUNTIME.get(_RKB_PENDING, {}).pop(_rkb_key(user), None)
    txt = text if text is not None else tr(user.language, key)
    try:
        from . import panels
        await panels.send(adp, user.platform, user.platform_user_id, txt,
                          keyboard=kb_, kind="chat", chat_id=chat_id)
        return True
    except PlatformError as exc:
        if exc.error_code in (400, 403):
            await growth.mark_bot_blocked(user.id, user.platform, str(exc))
        log.warning("control panel send failed to %s/%s: %s",
                    user.platform, user.public_id, exc)

    return False


async def retire_controls(user: User, chat_id: int) -> None:
    """After a chat ends, replace its control panel with a search CTA."""
    from . import panels
    RUNTIME.get(_COINS_OUT, {}).pop(f"{chat_id}:{user.id}", None)
    # v2.11: the bottom-of-screen chat keyboard must turn back into the home
    # keyboard with the very next message this user gets.
    want_reply_keyboard(user, "home")
    try:
        await panels.retire_chat(user.platform, user.platform_user_id, chat_id,
                                 search_cta(user.language))
    except Exception:
        log.debug("retire_controls failed for %s", user.public_id, exc_info=True)


def ended_cta(lang: str, chat_id: int):
    # No arbitrary final message: a single neutral, consent-based request.
    label = {"fa":"↩️ درخواست اتصال مجدد (با هزینه)","en":"↩️ Request reconnect (paid)","ru":"↩️ Запросить соединение (платно)"}.get(lang,"↩️ درخواست اتصال مجدد (با هزینه)")
    return post_chat_cta(lang, chat_id) + [[btn(label,f"m:recon:{chat_id}")]]


def search_cta(lang: str):
    """Inline CTA attached to 'not in chat' style messages."""
    return kb([btn(tr(lang, "btn_search"), "search")],
              [btn(tr(lang, "btn_find_hamchat"), "find_hamchat")])


def post_chat_cta(lang: str, chat_id: int):
    """Ended-chat actions pin the original partner, never the current chat."""
    return search_cta(lang) + [[btn(tr(lang, "btn_add_partner_friend"), f"ef:{chat_id}:ask")]]


async def ended_friend_flow(user: User, chat_id: int, *, confirm: bool = False) -> None:
    from . import commerce, friends_v2
    key, name, rows = "ended_friend_unavailable", "", None
    async with session_scope() as s:
        chat = await s.get(Chat, chat_id)
        if (chat and chat.status in ("ended", "terminated")
                and (chat.kind or "anon") == "anon"
                and user.id in (chat.user_a_id, chat.user_b_id)):
            # Same stable lock order as commerce; repeat authorization at YES.
            users = await commerce.lock_users(s, [chat.user_a_id, chat.user_b_id])
            me = users.get(user.id)
            target = users.get(chat.user_b_id if user.id == chat.user_a_id else chat.user_a_id)
            if await commerce.allowed_pair(s, me, target):
                name = target.display_name
                if await friends_v2.is_friend(s, me.id, target.id):
                    key = "friend_exists"
                elif confirm:
                    await friends_v2.add_friend(s, me.id, target.id)
                    key = "friend_added"
                else:
                    key = "addfriend_confirm_ask"
                    rows = kb([btn(tr(user.language, "btn_friend_yes"), f"ef:{chat_id}:yes", "success"),
                               btn(tr(user.language, "btn_friend_no"), f"ef:{chat_id}:no")])
    await send(user, key, name=name, keyboard=rows)


async def main_menu(user: User) -> None:
    """v2.2: "دریافت پاداش" replaces the daily-bonus button; language moved to
    the profile submenu.
    v2.6: while the user is in an active chat, main_menu strictly renders the
    dedicated talk-focused chat control panel instead of out-of-chat clutter."""
    partner_name = "—"
    lang = user.language
    async with session_scope() as s:
        u = await s.get(User, user.id)
        chatting = await service.active_chat_for(s, u.id)
        queued = None
        if chatting:
            if u.state and not str((u.state or {}).get("step", "")).startswith("adm"):
                u.state = None
            p = await partner_of(s, chatting, u)
            if p:
                partner_name = p.display_name
        else:
            queued = (await s.execute(select(QueueEntry).where(
                QueueEntry.user_id == u.id))).scalar_one_or_none()
    if chatting:
        # v2.11: the chat menu lives on the normal keyboard (bottom of the
        # screen); «☰ امکانات بیشتر» opens the coloured glass extras.
        friend = (chatting.kind or "anon") == "friend"
        await send_controls(
            user,
            chatting.id,
            text=tr(lang, "friend_room_panel_title" if friend else "in_chat_panel_title",
                    name=partner_name),
        )
        return
    # v2.11: home menu = normal keyboard (accessibility); secondary features
    # moved to «☰ بیشتر». The message also retires the last glass panel.
    await send(user, "main_menu", keyboard=await reply_keyboard(
        user, "search" if queued else "home", retire=True), kind="panel", chat_id=None)


def home_more_rows(lang: str):
    """Legacy More buttons now open the explicit settings/help category."""
    return kb(
        [btn(tr(lang, "btn_language"), "language"), btn(tr(lang, "btn_notify_prefs"), "notify")],
        [btn(tr(lang, "btn_privacy_guide"), "privacy"), btn(tr(lang, "btn_help"), "help")],
        [btn(tr(lang, "btn_back"), "back_home")],
    )


async def show_home_more(user: User) -> None:
    await send(user, "settings_help_title", keyboard=home_more_rows(user.language))


async def show_rewards(user: User) -> None:
    """v2.2 (item 7): rewards submenu — invite friends, daily bonus, back home."""
    lang = user.language
    await send(user, "rewards_title", keyboard=kb(
        [btn(tr(lang, "btn_myref"), "referral")],
        [btn(tr(lang, "btn_bonus"), "bonus")],
        [btn(tr(lang, "btn_back"), "back_home")]))


async def _is_admin(user: User) -> bool:
    if user.platform == "telegram" and user.platform_user_id.isdigit() and \
            int(user.platform_user_id) in settings.owner_telegram_ids:
        return True
    if user.platform == "bale" and user.platform_user_id.isdigit() and \
            int(user.platform_user_id) in settings.owner_bale_ids:
        return True
    from .db import BotAdmin
    async with session_scope() as s:
        r = await s.execute(select(BotAdmin).where(
            BotAdmin.platform == user.platform,
            BotAdmin.platform_user_id == user.platform_user_id))
        return r.scalar_one_or_none() is not None


# ------------------------------------------------------- friends (v2.4) ----
FRIENDS_PAGE = 15   # friends rendered per screen


async def show_friends(user: User, page: int = 0, search: str = "") -> None:
    """Spec §15: friends list — 10 per page, two-column name rows, NO
    per-name delete button.  Tapping a name opens that friend's action menu;
    ➕ افزودن دوست sits at the bottom even when the list is empty."""
    from . import friends_v2
    lang = user.language
    async with session_scope() as s:
        u = await s.get(User, user.id)
        chunk, count, page = await friends_v2.list_friends(s, u, page, search)
    kb_rows = [[btn(tr(lang, "btn_find_hamchat"), "find_hamchat")]]
    for i in range(0, len(chunk), 2):
        row = []
        for p in chunk[i:i + 2]:
            row.append(btn((p.display_name or "?")[:28], f"frtap_{p.id}"))
        kb_rows.append(row)
    nav = []
    if page > 0:
        nav.append(btn("◀️ " + tr(lang, "btn_prev"), f"frpg_{page - 1}"))
    if (page + 1) * friends_v2.FRIENDS_PAGE < count:
        nav.append(btn(tr(lang, "btn_next_page") + " ▶️", f"frpg_{page + 1}"))
    if nav:
        kb_rows.append(nav)
    # ➕ افزودن دوست — ALWAYS present (spec §15), even for an empty list.
    kb_rows.append([btn(tr(lang, "btn_add_friend"), "fradd")])
    kb_rows.append([btn("🔎 " + tr(lang, "btn_friend_search"), "frsearch")])
    kb_rows.append([btn(tr(lang, "btn_back"), "back_home")])
    if count == 0:
        await send(user, "friends_empty_explained",
                   keyboard=kb(*kb_rows))
        return
    await send(user, "friends_title", count=count, keyboard=kb(*kb_rows))


async def friend_menu_flow(user: User, friend_id: int) -> None:
    """Spec §15: tap a friend's name → action menu (no inline trash)."""
    from . import friends_v2
    lang = user.language
    async with session_scope() as s:
        friend = await s.get(User, friend_id)
        if not friend or not await friends_v2.is_friend(s, user.id, friend_id):
            await send(user, "friend_gone")
            await show_friends(user)
            return
        name = friend.display_name
    rows = [
        [btn("✉️ " + tr(lang, "btn_anon_message"), f"frdm_{friend_id}")],
        [btn("🎮 " + tr(lang, "btn_play_with_friend"), f"frplay_{friend_id}")],
        [btn("🗑 " + tr(lang, "btn_friend_del"), f"frdelask_{friend_id}", "danger")],
        [btn(tr(lang, "btn_back"), "friends_list")],
    ]
    await send(user, "friend_menu_title", name=name, keyboard=kb(*rows))


async def friend_remove_confirm(user: User, friend_id: int) -> None:
    """Spec §15: removal must ask for explicit confirmation first."""
    lang = user.language
    async with session_scope() as s:
        friend = await s.get(User, friend_id)
        name = friend.display_name if friend else "?"
    rows = [
        [btn(tr(lang, "btn_confirm_yes"), f"frdelok_{friend_id}", "danger"),
         btn(tr(lang, "btn_confirm_no"), "friends_list")],
    ]
    await send(user, "friend_remove_confirm", name=name, keyboard=kb(*rows))


async def friend_remove(user: User, friend_id: int) -> None:
    """Spec §15: one-sided removal — the other party keeps their entry."""
    from . import friends_v2
    async with session_scope() as s:
        name = (await s.get(User, friend_id))
        name = name.display_name if name else "?"
        await friends_v2.remove_friend(s, user.id, friend_id)
    await send(user, "friend_removed", name=name)
    await show_friends(user)


async def friend_play_menu(user: User, friend_id: int) -> None:
    """Spec §15: play games with a friend — friend-room invites via the
    existing game hub (friend rooms stay free, §13)."""
    from . import game_hub as _gh
    lang = user.language
    rows = [[btn(_gh.game_name(user, kind), f"gh:send:{kind}:{friend_id}")]
            for kind in _gh.GAMES]
    rows.append([btn(tr(lang, "btn_back"), f"frtap_{friend_id}")])
    async with session_scope() as s:
        friend = await s.get(User, friend_id)
        name = friend.display_name if friend else "?"
    await send(user, "friend_play_title", name=name, keyboard=kb(*rows))


async def friend_search_flow(user: User) -> None:
    """Spec §17: search input step — server-side, friends-only."""
    user.state = _st_with_after(user.state, {"step": "fr_search"})
    await send(user, "friend_search_prompt",
               keyboard=back_kb(user.language))


async def friend_link_flow(user: User) -> None:
    """Spec §16: Add Friend opens the REUSABLE friendship invitation link.

    The link is stable (never rotated on re-request), separate from game
    links, and accepting it is always an explicit act.
    """
    from . import friends_v2
    async with session_scope() as s:
        invite = await friends_v2.get_or_create_invite(s, user)
        link = friends_v2.invite_deep_link(user, invite.token)
    rows = copy_link_row(user, link)
    rows.append([btn(tr(user.language, "btn_back"), "friends_list")])
    await send(user, "friend_link_text", link=link,
               keyboard=kb(*rows))


def copy_link_row(user: User, link: str, label_key: str = "btn_copy_link") -> list:
    """Native clipboard action on both Telegram and Bale Bot API.

    Bale InlineKeyboardButton.copy_text takes a CopyTextButton object, NOT
    the string used by the separate Safir API. Both Bot APIs allow 1–256
    characters. Never truncate a URL or add callback_data/url to this action.
    https://docs.bale.ai/#copytextbutton
    """
    if user.platform not in ("telegram", "bale") or not isinstance(link, str) or not 1 <= len(link) <= 256:
        log.warning("clipboard button omitted: unsupported platform or text length")
        return []  # the complete link stays in the message; no fake copy action
    return [[{"text": tr(user.language, label_key), "copy_text": {"text": link}}]]


async def add_friend_flow(user: User) -> None:
    """Chat-options button: save the current partner into the friends list."""
    async with session_scope() as s:
        u = await s.get(User, user.id)
        chat = await service.active_chat_for(s, u.id)
        if not chat:
            await send(u, "not_in_chat", keyboard=search_cta(u.language))
            return
        partner = await partner_of(s, chat, u)
        if not partner or partner.id == u.id:
            await send(u, "invalid_input")
            return
        dup = (await s.execute(select(Friend).where(
            Friend.user_id == u.id, Friend.friend_id == partner.id))).scalar_one_or_none()
        if dup:
            await send_controls(u, chat.id, key="friend_exists")
            return
        s.add(Friend(user_id=u.id, friend_id=partner.id))
        name = partner.display_name
        cid = chat.id
    await send_controls(user, cid, text=tr(user.language, "friend_added", name=name))


async def add_friend_confirm(user: User) -> None:
    """v2.16: the add-to-friends button ASKS first —
    «آیا مطمئنی میخوای همچت name رو به دوستانت اضافه کنی؟» with بله/خیر.
    بله saves the friend (add_friend_flow), خیر just closes the dialog."""
    async with session_scope() as s:
        u = await s.get(User, user.id)
        chat = await service.active_chat_for(s, u.id)
        if not chat:
            await send(u, "not_in_chat", keyboard=search_cta(u.language))
            return
        partner = await partner_of(s, chat, u)
        if not partner or partner.id == u.id:
            await send(u, "invalid_input")
            return
        name = partner.display_name
        lang = u.language
        cid = chat.id
    rows = kb([btn(tr(lang, "btn_friend_yes"), "addfriend_yes", "success"),
               btn(tr(lang, "btn_friend_no"), "addfriend_no")])
    await send_controls(user, cid, text=tr(lang, "addfriend_confirm_ask", name=name),
                        keyboard=rows)


async def _close_confirm_dialog(platform: str, query: dict) -> None:
    """Strip the بله/خیر buttons of a confirm message (its text stays)."""
    msg = query.get("message") or {}
    mid = msg.get("message_id")
    cid = (msg.get("chat") or {}).get("id")
    if not mid or not cid:
        return
    adp = adapter(platform)
    if not adp:
        return
    try:
        await adp.edit_reply_markup(cid, mid, keyboard=None)
    except PlatformError:
        pass  # already edited / too old — the dialog is cosmetic


async def friend_message_flow(user: User, friend_id: int) -> None:
    """Ask the message text for an anonymous DM to a saved friend."""
    async with session_scope() as s:
        u = await s.get(User, user.id)
        target = await s.get(User, friend_id)
        if not target or target.status != "active":
            await send(u, "friend_gone")
            await show_friends(u)
            return
        u.state = _st_with_after(u.state, {"step": "friend_msg", "target": target.id})
        name = target.display_name
    await send(user, "friend_msg_intro", name=name, keyboard=back_kb(user.language))


async def deliver_friend_message(user: User, target_id: Optional[int], text: str) -> None:
    """Anonymous delivery to a friend — same anonymous thread machinery as the
    anon-message hub (no identity leak). Friend DMs stay FREE (charge=False),
    exactly as they have always been."""
    await deliver_direct_message(user, target_id, text, charge=False)


def chat_controls(lang: str, friend: bool = False):
    """Compatibility helper for old cards; new UI has no More button."""
    return kb([btn(tr(lang, "btn_chat_icebreaker"), "chat_icebreaker")],
              [btn(tr(lang, "btn_gift"), "chat_gift"), btn(tr(lang, "btn_rk_fun"), "chat_fun")])


def gift_count_button(lang: str, chat_id: int, gifts: int = 0) -> dict:
    """Partner gift counter: tap opens the native confirmation alert."""
    return {"text": f"🎁 {gifts}", "callback_data": f"giftlist:{chat_id}"}


def match_card_rows(lang: str, friend: bool, chat_id: int, likes: int, liked: bool,
                    gifts: int = 0):
    """Shared match / partner-detail panel; always redraw the whole panel."""
    rows = [[btn(tr(lang, "btn_chat_icebreaker"), "chat_icebreaker")]]
    counters = [like_button(chat_id, likes, liked, match=True),
                gift_count_button(lang, chat_id, gifts)]
    if not friend:
        counters.append(btn("➕", "chat_addfriend"))
    rows += [counters,
             [btn("🎁 " + tr(lang, "btn_give_gift"), "chat_gift"),
              btn("🎮 " + tr(lang, "btn_play_partner"), "chat_fun")],
             [btn(tr(lang, "btn_room_end" if friend else "btn_next"),
                  "chat_end" if friend else "chat_next"),
              btn(tr(lang, "btn_report"), "chat_report", "danger")]]
    return rows


async def confirm_end(user: User, chat_id: int) -> None:
    """Spec §5: confirmation BEFORE ending a conversation, bound to chat id."""
    rows = kb([btn(tr(user.language, "btn_confirm_yes"), "endok", "danger"),
               btn(tr(user.language, "btn_confirm_no"), "cancelop")])
    scoped = [[{**b, "callback_data": f"c:{chat_id}:{b['callback_data']}"} for b in row]
              for row in rows]
    await send_controls(user, chat_id, text=tr(user.language, "confirm_end_ask"),
                        keyboard=scoped)


async def confirm_next(user: User, chat_id: int) -> None:
    """Spec §5: confirmation BEFORE skipping to the next user."""
    rows = kb([btn(tr(user.language, "btn_confirm_yes"), "nextok", "primary"),
               btn(tr(user.language, "btn_confirm_no"), "cancelop")])
    scoped = [[{**b, "callback_data": f"c:{chat_id}:{b['callback_data']}"} for b in row]
              for row in rows]
    await send_controls(user, chat_id, text=tr(user.language, "confirm_next_ask"),
                        keyboard=scoped)


def like_button(chat_id: int, likes: int, liked: bool, match: bool = False) -> dict:
    """🤍 n = you have not liked this person yet, ❤️ n = you liked them.
    ``match`` marks the button of the match card (which also carries
    next/end/report), so a tap can redraw that whole row."""
    return btn(f"{'❤️' if liked else '🤍'} {likes}", f"lk:{chat_id}" + (":m" if match else ""))


CHAT_ICEBREAKERS = (
    ("اگه همین الان یه بلیت سفر رایگان به هر جای دنیا داشتی، کجا می‌رفتی؟ 🌍",
     "If you had a free ticket anywhere right now, where would you travel? 🌍",
     "Если бы у вас был бесплатный билет куда угодно, куда бы вы полетели? 🌍"),
    ("آخرین آهنگ، فیلم یا سریالی که واقعاً بهت چسبید چی بود؟ 🎬🎧",
     "What was the last song, movie, or show you genuinely loved? 🎬🎧",
     "Какой последний фильм, сериал или трек вам действительно понравился? 🎬🎧"),
    ("یه مهارت یا کار باحالی که بلدی (یا خیلی دوست داری یاد بگیری) چیه؟ ✨",
     "What is a cool skill you have — or really want to learn? ✨",
     "Какой необычный навык у вас есть или чему вы мечтаете научиться? ✨"),
    ("بهترین خاطره یا اتفاق کوچیکی که این هفته حالت رو خوب کرد چی بود؟ 😊",
     "What small moment made your week better recently? 😊",
     "Какая приятная мелочь порадовала вас на этой неделе? 😊"),
    ("اگه می‌تونستی یه قدرت فراطبیعی داشته باشی، چی انتخاب می‌کردی و چرا؟ 🦸",
     "If you could pick one superpower, what would it be and why? 🦸",
     "Какую суперспособность вы бы выбрали и почему? 🦸"),
    ("وقتی دلت می‌خواد ذهنت آروم بشه معمولاً چیکار می‌کنی؟ ☕🌙",
     "What is your go-to way to unwind and clear your head? ☕🌙",
     "Как вы обычно отдыхаете и перезагружаетесь? ☕🌙"),
    ("کدوم غذاست که هیچ‌وقت از خوردنش خسته نمی‌شی؟ 🍕🍢",
     "What is one food you could never get tired of eating? 🍕🍢",
     "Какое блюдо вам никогда не надоест? 🍕🍢"),
    ("اگه یه روز کامل بدون اینترنت و گوشی بودی، چطوری می‌گذروندیش؟ 📵🌿",
     "How would you spend a full day with no phone or internet? 📵🌿",
     "Как бы вы провели целый день без телефона и интернета? 📵🌿"),
    ("عجیب‌ترین یا بامزه‌ترین خوابی که یادت مونده چیه؟ 😄💭",
     "What is the funniest or weirdest dream you still remember? 😄💭",
     "Какой самый смешной или необычный сон вам запомнился? 😄💭"),
    ("به نظرت آدم‌ها توی نگاه اول چه تصوری ازت دارن که با واقعیت فرق داره؟ 🎭",
     "What is people's first impression of you vs. how you really are? 🎭",
     "Чем первое впечатление о вас отличается от реальности? 🎭"),
    ("اگه قرار بود تا آخر عمر فقط توی یک فصل زندگی کنی، کدوم فصل رو انتخاب می‌کردی؟ 🍁🌸",
     "If you had to live in one season forever, which season would you pick? 🍁🌸",
     "В каком времени года вы бы жили вечно? 🍁🌸"),
    ("بهترین نصیحت یا جمله‌ای که تا حالا شنیدی و یادت مونده چیه؟ 💡",
     "What is the best piece of advice that actually stuck with you? 💡",
     "Какой лучший совет вам когда-либо давали? 💡"),
)

CHAT_DILEMMAS = (
    ("☕ چای داغ دنج", "☕ Cozy hot tea", "☕ Горячий чай",
     "🧋 قهوه و آیس‌لته", "🧋 Iced coffee / latte", "🧋 Айс-латте / кофе"),
    ("🏔 کلبه چوبی تو جنگل", "🏔 Cozy forest cabin", "🏔 Домик в лесу",
     "🏖 ساحل آفتابی کنار دریا", "🏖 Sunny beachside", "🏖 Солнечный пляж"),
    ("🌙 شب‌بیداری و سکوت شب", "🌙 Night owl vibes", "🌙 Ночная тишина",
     "🌅 سحرخیزی و انرژی صبح", "🌅 Early morning energy", "🌅 Бодрое утро"),
    ("🎬 فیلم دیدن تو خونه", "🎬 Movie night at home", "🎬 Кино дома",
     "🚗 دورهمی و خیابان‌گردی", "🚗 Going out & cruising", "🚗 Прогулка по городу"),
    ("⏪ سفر به گذشته", "⏪ Travel to the past", "⏪ В прошлое",
     "⏩ سفر به آینده", "⏩ Travel to the future", "⏩ В будущее"),
    ("🍕 پیتزای پرملات", "🍕 Loaded pizza", "🍕 Пицца",
     "🍢 کباب سنتی داغ", "🍢 Traditional kebab", "🍢 Шашлык / кебаб"),
    ("🗣 گپ عمیق و طولانی", "🗣 Deep late-night talk", "🗣 Душевный разговор",
     "😂 شوخی و کل‌کل بامزه", "😂 Playful jokes & banter", "😂 Шутки и веселье"),
    ("✈️ سفر ماجراجویانه کوله‌پشتی", "✈️ Backpacking adventure", "✈️ Поход с рюкзаком",
     "🏨 سفر لوکس و بی‌دغدغه", "🏨 Relaxing luxury trip", "🏨 Комфортный отель"),
)


def _lang_idx(lang: str) -> int:
    return {"fa": 0, "en": 1, "ru": 2}.get(lang, 0)


def _bounded_dict(key: str, cap: int = 2000):
    from collections import OrderedDict
    store = RUNTIME.setdefault(key, OrderedDict())
    while len(store) > cap:
        store.pop(next(iter(store)))
    return store


async def chat_icebreaker_flow(user: User) -> None:
    """Send a non-repeating conversation starter to BOTH chat participants."""
    from .limits import message_limiter
    async with session_scope() as s:
        u = await s.get(User, user.id)
        chat = await service.active_chat_for(s, u.id)
        if not chat:
            await send(u, "not_in_chat", keyboard=search_cta(u.language))
            return
        partner = await partner_of(s, chat, u)
        cid = chat.id
    if not message_limiter.allow(f"ice:{user.id}", 5, 60):
        await send_controls(user, cid, key="chat_rate_limit_soft")
        return
    seen_map = _bounded_dict("chat_ice_seen", 2000)
    used = seen_map.setdefault(cid, set())
    available = [i for i in range(len(CHAT_ICEBREAKERS)) if i not in used]
    if not available:
        used.clear()
        available = list(range(len(CHAT_ICEBREAKERS)))
    pick = available[secrets.randbelow(len(available))]
    used.add(pick)
    entry = CHAT_ICEBREAKERS[pick]
    if partner:
        padp = adapter(partner.platform)
        if padp:
            try:
                await padp.send_message(
                    partner.platform_user_id,
                    tr(partner.language, "chat_icebreaker_sent",
                       question=entry[_lang_idx(partner.language)]),
                )
            except PlatformError as exc:
                log.debug("icebreaker partner send failed: %s", exc)
    await send_controls(
        user, cid,
        text=tr(user.language, "chat_icebreaker_sent",
                question=entry[_lang_idx(user.language)]),
    )


def _wyr_render(item: tuple, lang: str, rid: str, my_vote: Optional[int],
                partner_vote: Optional[int]) -> tuple[str, list]:
    idx = _lang_idx(lang)
    opt_a = item[idx]
    opt_b = item[3 + idx]
    header = {
        "fa": f"⚖️ چالش دوراهی هم‌زمان!\n\n🅰️ {opt_a}\nیا\n🅱️ {opt_b}\n\n",
        "en": f"⚖️ Would You Rather?\n\n🅰️ {opt_a}\nor\n🅱️ {opt_b}\n\n",
        "ru": f"⚖️ Что выберешь?\n\n🅰️ {opt_a}\nили\n🅱️ {opt_b}\n\n",
    }.get(lang, f"⚖️ چالش دوراهی!\n\n🅰️ {opt_a}\n🅱️ {opt_b}\n\n")
    if my_vote is not None and partner_vote is not None:
        my_txt = opt_a if my_vote == 0 else opt_b
        p_txt = opt_a if partner_vote == 0 else opt_b
        if my_vote == partner_vote:
            verdict = {
                "fa": f"🎉 تفاهم ۱۰۰٪! هر دوتون «{my_txt}» رو انتخاب کردید! 😍\n✍️ از همین‌جا گپ رو ادامه بدید!",
                "en": f"🎉 100% match! You both picked \"{my_txt}\"! 😍\n✍️ Keep talking about why!",
                "ru": f"🎉 Полное совпадение! Вы оба выбрали «{my_txt}»! 😍",
            }.get(lang, f"🎉 هر دو «{my_txt}»!")
        else:
            verdict = {
                "fa": f"😄 سلیقه‌هاتون متفاوته!\n🔹 انتخاب تو: {my_txt}\n🔸 انتخاب هم‌چتت: {p_txt}\n✍️ دلیل انتخابتون رو به هم بگید!",
                "en": f"😄 Opposite picks!\n🔹 You: {my_txt}\n🔸 Partner: {p_txt}\n✍️ Tell each other why!",
                "ru": f"😄 Разные вкусы!\n🔹 Вы: {my_txt}\n🔸 Собеседник: {p_txt}",
            }.get(lang, f"🔹 {my_txt} | 🔸 {p_txt}")
        return header + verdict, []
    if my_vote is not None:
        my_txt = opt_a if my_vote == 0 else opt_b
        wait = {
            "fa": f"✅ انتخاب تو ثبت شد: «{my_txt}»\n⏳ منتظر انتخاب هم‌چتت هستیم تا نتیجه رو رو کنیم...",
            "en": f"✅ Your pick: \"{my_txt}\"\n⏳ Waiting for your partner to vote...",
            "ru": f"✅ Ваш выбор: «{my_txt}»\n⏳ Ждём выбор собеседника...",
        }.get(lang, f"✅ {my_txt}")
        return header + wait, []
    hint = (
        {"fa": "🔔 هم‌چتت انتخابش رو کرد! نوبت توئه 👇",
         "en": "🔔 Your partner voted! Your turn 👇",
         "ru": "🔔 Собеседник уже выбрал! Ваш ход 👇"}.get(lang, "👇")
        if partner_vote is not None
        else {"fa": "👇 بدون اینکه انتخاب هم رو ببینید، گزینه‌ت رو بزن:",
              "en": "👇 Pick yours — revealed once both vote:",
              "ru": "👇 Выберите вариант — откроем, когда ответят оба:"}.get(lang, "👇")
    )
    rows = [
        [btn(f"🅰️ {opt_a}", f"wyr:{rid}:0")],
        [btn(f"🅱️ {opt_b}", f"wyr:{rid}:1")],
    ]
    return header + hint, rows


async def chat_wyr_flow(user: User) -> None:
    """Launch an interactive two-player Would-You-Rather card in the active chat."""
    from .limits import message_limiter
    async with session_scope() as s:
        u = await s.get(User, user.id)
        chat = await service.active_chat_for(s, u.id)
        if not chat:
            await send(u, "not_in_chat", keyboard=search_cta(u.language))
            return
        partner = await partner_of(s, chat, u)
        if not partner:
            return
        cid = chat.id
    if not message_limiter.allow(f"wyr:{user.id}", 4, 60):
        await send_controls(user, cid, key="chat_rate_limit_soft")
        return
    seen_map = _bounded_dict("chat_wyr_seen", 2000)
    used = seen_map.setdefault(cid, set())
    available = [i for i in range(len(CHAT_DILEMMAS)) if i not in used]
    if not available:
        used.clear()
        available = list(range(len(CHAT_DILEMMAS)))
    q_idx = available[secrets.randbelow(len(available))]
    used.add(q_idx)
    rid = secrets.token_hex(5)
    rounds = _bounded_dict("wyr_rounds", 2000)
    rec = {"chat_id": cid, "idx": q_idx, "votes": {}, "msgs": {}}
    rounds[rid] = rec
    item = CHAT_DILEMMAS[q_idx]
    for person in (user, partner):
        adp = adapter(person.platform)
        if not adp:
            continue
        txt, kb_rows = _wyr_render(item, person.language, rid, None, None)
        try:
            res = await adp.send_message(person.platform_user_id, txt, keyboard=kb_rows)
            rec["msgs"][person.id] = (res or {}).get("message_id")
        except PlatformError as exc:
            log.debug("wyr send failed: %s", exc)


async def chat_wyr_vote(user: User, rid: str, choice: int) -> None:
    """Record a player's vote on a Would-You-Rather dilemma and update both cards."""
    if choice not in (0, 1):
        return
    rounds = _bounded_dict("wyr_rounds", 2000)
    rec = rounds.get(rid)
    if not rec:
        return
    async with session_scope() as s:
        u = await s.get(User, user.id)
        chat = await service.active_chat_for(s, u.id)
        if not chat or chat.id != rec["chat_id"]:
            return
        partner = await partner_of(s, chat, u)
        if not partner:
            return
    if user.id in rec["votes"]:
        return
    rec["votes"][user.id] = choice
    item = CHAT_DILEMMAS[rec["idx"]]
    for person, other in ((user, partner), (partner, user)):
        adp = adapter(person.platform)
        mid = rec["msgs"].get(person.id)
        if not adp or not mid:
            continue
        txt, kb_rows = _wyr_render(
            item, person.language, rid,
            rec["votes"].get(person.id),
            rec["votes"].get(other.id),
        )
        try:
            await adp.edit_message(person.platform_user_id, mid, txt, keyboard=kb_rows)
        except Exception as exc:  # noqa: BLE001 — never break the vote on a stale card
            log.debug("wyr edit failed: %s", exc)
    if len(rec["votes"]) >= 2:
        rounds.pop(rid, None)


async def chat_partner_flow(user: User) -> None:
    """Show a rich summary card of the current anonymous chat partner."""
    async with session_scope() as s:
        u = await s.get(User, user.id)
        chat = await service.active_chat_for(s, u.id)
        if not chat:
            await send(u, "not_in_chat", keyboard=search_cta(u.language))
            return
        partner = await partner_of(s, chat, u)
        if not partner:
            await send(u, "not_in_chat", keyboard=search_cta(u.language))
            return
        lang = u.language
        gender = GENDER_LABEL.get(partner.gender or "male", GENDER_LABEL["male"])[lang]
        lvl = tr(lang, level_key(partner.total_chats or 0))
        mins = max(1, int((utcnow() - (chat.started_at or utcnow())).total_seconds() // 60))
        bio = partner.bio or {"fa": "ثبت نشده", "en": "—", "ru": "—"}.get(lang, "—")
        card = tr(
            lang, "chat_partner_card",
            name=partner.display_name, age=partner.age, gender=gender,
            level=lvl, bio=bio, msgs=chat.message_count or 0, mins=mins,
        )
        cid = chat.id
        # v2.11: like button right under the partner's details
        likes = await service.like_count(s, partner.id)
        liked = await service.has_liked(s, u.id, partner.id)
        from . import gifts as _gifts
        count = await _gifts.received_visual_total(s, partner.id)
        friend = (chat.kind or "anon") == "friend"
    await send_controls(user, cid, text=card, keyboard=match_card_rows(
        lang, friend, cid, likes, liked, gifts=count))


async def toggle_like_flow(user: User, chat_id: int, message_id: Optional[int],
                           callback_id: Optional[str] = None, on_match_card: bool = False) -> None:
    """❤️/🤍 on a partner card (v2.11). Works for the chat the card belongs to
    (also up to a day after it ended); updates the button in place and tells
    the liked person — once per pair — that someone liked their profile."""
    adp = adapter(user.platform)
    liked_now, count, first, target, active = None, 0, False, None, False
    from . import gifts as _gifts
    async with session_scope() as s:
        chat = await s.get(Chat, chat_id)
        if chat and user.id in (chat.user_a_id, chat.user_b_id):
            active = chat.status == "active"
            fresh = active or not chat.ended_at or utcnow() - chat.ended_at <= timedelta(days=1)
            target = await s.get(User, chat.user_b_id if chat.user_a_id == user.id else chat.user_a_id)
            if target is not None and target.status == "active" and fresh:
                liked_now, count, first = await service.toggle_like(s, user.id, target.id)
        friend = bool(chat and (chat.kind or "anon") == "friend")
        # The match card displays the partner (target): show the partner's
        # lifetime visual-gift total, not gifts the viewer received from them.
        gift_count = await _gifts.received_visual_total(s, target.id) if target else 0
    if adp and callback_id:
        note = ("like_unavailable" if liked_now is None
                else "like_done" if liked_now else "like_undone")
        try:
            await adp.answer_callback(callback_id, tr(user.language, note))
        except PlatformError:
            pass
    if liked_now is None:
        return
    if adp and message_id:
        if active:
            rows = match_card_rows(user.language, friend, chat_id, count, liked_now,
                                   gifts=gift_count)
            rows = [[{**b, "callback_data": f"c:{chat_id}:" + b["callback_data"]}
                     if b["callback_data"].startswith("chat_") else b for b in row] for row in rows]
        else:
            rows = [[like_button(chat_id, count, liked_now, match=on_match_card)]]
        try:
            await adp.edit_reply_markup(user.platform_user_id, message_id, rows)
        except PlatformError as exc:
            log.debug("like button edit failed: %s", exc)
    if liked_now and first and target is not None:
        await send(target, "like_received", count=count)


async def chat_safety_flow(user: User) -> None:
    """Compact safety submenu inside an active chat: Report / Block / Back."""
    async with session_scope() as s:
        chat = await service.active_chat_for(s, user.id)
        if not chat:
            await send(user, "not_in_chat", keyboard=search_cta(user.language))
            return
        cid = chat.id
    lang = user.language
    rows = kb(
        [btn(tr(lang, "btn_report"), "chat_report"),
         btn(tr(lang, "btn_block"), "chat_block")],
        [btn(tr(lang, "btn_chat_back_panel"), "chat_back")],
    )
    await send(user, "chat_safety_title", keyboard=rows, kind="chat", chat_id=cid)


async def chat_tools_flow(user: User) -> None:
    """Wallet actions in the active chat; no subscription products."""
    async with session_scope() as s:
        u = await s.get(User, user.id)
        chat = await service.active_chat_for(s, u.id)
        if not chat:
            await send(u, "not_in_chat", keyboard=search_cta(u.language))
            return
        coins, cid = u.coin_balance, chat.id
    lang = user.language
    rows = kb([btn(tr(lang, "btn_store"), "m:coins"), btn(tr(lang, "btn_bonus"), "bonus")],
              [btn(tr(lang, "btn_wallet_history"), "wallet_hist"), btn(tr(lang, "btn_profile"), "profile")],
              [btn(tr(lang, "btn_chat_back_panel"), "chat_back")])
    await send(user, "chat_tools_title", coins=coins, perks="", keyboard=rows, kind="chat", chat_id=cid)


async def partner_of(session, chat: Chat, user: User) -> Optional[User]:
    other = chat.user_b_id if chat.user_a_id == user.id else chat.user_a_id
    return await session.get(User, other)


def tg_link(param: str) -> str:
    return f"https://t.me/{RUNTIME.get('tg_username', 'kanarchatbot')}?start={param}"


def bale_link(param: str) -> str:
    return f"https://ble.ir/{RUNTIME.get('bale_username', 'kchatbot')}?start={param}"


def deep_link(user: User, param: str) -> str:
    """The link on the user's OWN platform."""
    return tg_link(param) if user.platform == "telegram" else bale_link(param)


# ------------------------------------------------------------ registration ----
def anon_start_payload(code: str) -> str:
    """v2.2 (item 7): anonymous-link start payload WITHOUT '/' or '_' characters.
    Legacy payloads ("msg_<code>") keep working via cmd_start."""
    return "m" + code


def _st_with_after(prev_state, new_state: dict) -> dict:
    """v2.4: registration steps overwrite user.state wholesale — the pending
    post-signup mission (after_reg, e.g. the anon-link target) must survive
    every transition so the visitor lands in the anon-message flow right
    after finishing the signup."""
    after = (prev_state or {}).get("after_reg")
    if after and "after_reg" not in new_state:
        new_state = dict(new_state)
        new_state["after_reg"] = after
    return new_state


async def cmd_start(user: User, payload: str = "") -> None:
    async with session_scope() as s:
        u = await s.get(User, user.id)
        if u.status == "deleted":
            u.status = "active"
            u.deleted_at = None
        if not payload and needs_registration(u) and (u.state or {}).get("step"):
            await resume_registration(u)
            return
        # --- v2.9: one-time game invite links (g<16 hex>) ---
        from . import game_hub
        gm = game_hub.PAYLOAD_RE.fullmatch(payload or "")
        if gm:
            token = gm.group(1)
            if needs_registration(u):
                u.state = _st_with_after(u.state, {"step": "language", "after_reg": {"game": token}})
                await send(u, "game_gate_teaser")
                await send(u, "welcome", keyboard=kb(
                    [btn(LANG_NAMES["fa"], "lang_fa"), btn(LANG_NAMES["en"], "lang_en"),
                     btn(LANG_NAMES["ru"], "lang_ru")]))
                return
            b = await service.active_ban(s, u)
            if b:
                await _notify_ban(u, b)
                return
            await s.commit()
            await game_hub.join(u, token)
            return
        # --- deep-link payloads work for BOTH new and already-registered users ---
        anon_code = None
        if payload.startswith("t") and len(payload) > 1:
            await send(u, "link_expired")
            return
        if payload.startswith("msg_"):
            anon_code = payload[4:]          # legacy v3 links
        elif payload.startswith("m") and len(payload) > 1 and not payload.startswith("msg"):
            anon_code = payload[1:]          # v2.2 clean payload (no '/' or '_')
        if anon_code:
            target = await service.find_by_anon_code(s, anon_code)
            if target and target.id != u.id and target.status == "active":
                # v2.3.4: deep-link features are registered-only — no anon
                # messaging for people who skipped the signup.
                # v2.4: the gate is pitched as a 30-second conversion step and
                # the pending target is remembered — right after signup the
                # user lands straight in the anon-message flow.
                if needs_registration(u):
                    u.state = _st_with_after(u.state, {"step": "language", "after_reg": {"anon": target.id}})
                    await send(u, "anon_gate_teaser")
                    await send(u, "welcome", keyboard=kb(
                        [btn(LANG_NAMES["fa"], "lang_fa"), btn(LANG_NAMES["en"], "lang_en"),
                         btn(LANG_NAMES["ru"], "lang_ru")]))
                    return
                blocked = await s.execute(select(Block).where(
                    Block.blocker_id == target.id, Block.blocked_id == u.id))
                if blocked.scalar_one_or_none():
                    # v2.8: say it explicitly instead of a silent main menu
                    await send(u, "anon_sender_blocked_notice")
                    await main_menu(u)
                    return
                u.state = _st_with_after(u.state, {"step": "anon_msg", "target": target.id})
                await send(u, "anon_msg_intro")
                return
            # invalid/expired code or the owner themself -> normal entry
            if u.age == 0 or not u.accepted_rules_at:
                u.state = _st_with_after(u.state, {"step": "language"})
                await send(u, "welcome", keyboard=kb(
                    [btn(LANG_NAMES["fa"], "lang_fa"), btn(LANG_NAMES["en"], "lang_en"),
                     btn(LANG_NAMES["ru"], "lang_ru")]))
            else:
                await main_menu(u)
            return
        if payload.startswith("lnk_"):
            # v2.3.4: link-confirm rewards are registered-only as well.
            if needs_registration(u):
                u.state = _st_with_after(u.state, {"step": "language"})
                await send(u, "welcome", keyboard=kb(
                    [btn(LANG_NAMES["fa"], "lang_fa"), btn(LANG_NAMES["en"], "lang_en"),
                     btn(LANG_NAMES["ru"], "lang_ru")]))
                return
            r = await s.execute(select(User).where(User.link_code == payload[4:]))
            initiator = r.scalar_one_or_none()
            if initiator and initiator.id != u.id and initiator.platform != u.platform:
                eco = await service.get_setting(s, "economy")
                await send(u, "link_confirm_q",
                           platform=PLATFORM_LABEL[initiator.platform][u.language],
                           coins=eco.get("accountLinkReward", 50),
                           keyboard=kb([btn(tr(u.language, "link_confirm_btn"),
                                            f"linkok_{payload[4:]}")]))
                return
            if initiator and initiator.platform == u.platform:
                await send(u, "link_same_platform")
                await main_menu(u)
                return
            await send(u, "link_expired")
            await main_menu(u)
            return
        if payload.startswith("fr") and len(payload) > 2 and payload[2:].isalnum():
            # Spec §16: friendship invitation link — REUSABLE and explicit.
            # Opening the link never befriends anyone by itself.
            from . import friends_v2 as _fv2
            token = payload[2:]
            invite, owner = await _fv2.resolve_invite(s, token)
            if not owner:
                await send(u, "link_expired")
                await main_menu(u)
                return
            if needs_registration(u):
                # Spec §18: preserved in pending state until registration ends.
                await _fv2.pending_at_signup(s, u, token)
                u.state = _st_with_after(u.state, {"step": "language",
                                                   "after_reg": {"friend": token}})
                await send(u, "welcome", keyboard=kb(
                    [btn(LANG_NAMES["fa"], "lang_fa"), btn(LANG_NAMES["en"], "lang_en"),
                     btn(LANG_NAMES["ru"], "lang_ru")]))
                return
            already = await _fv2.is_friend(s, u.id, owner.id)
            await send(u, "friend_invite_open", name=owner.display_name,
                       keyboard=kb([btn(tr(u.language, "btn_accept_friendship"),
                                        f"frok_{token}", "success"),
                                    btn(tr(u.language, "btn_back"), "back_home")]))
            return
        if payload.startswith("ref_") and (u.age == 0 or not u.accepted_rules_at):
            r = await s.execute(select(User).where(User.referral_code == payload[4:]))
            ref = r.scalar_one_or_none()
            # v2.10: the FIRST referrer owns the invite (lifetime commission) —
            # opening a second invite link before signup must not re-attribute.
            if ref and ref.id != u.id and ref.platform == u.platform and not u.referred_by_id:
                from .db import Referral
                existing = await s.execute(select(Referral).where(
                    Referral.referrer_id == ref.id, Referral.referred_id == u.id))
                if not existing.scalar_one_or_none():
                    s.add(Referral(code=payload[4:], referrer_id=ref.id, referred_id=u.id))
                    u.referred_by_id = ref.id
        if u.age == 0 or not u.accepted_rules_at:
            u.state = _st_with_after(u.state, {"step": "language"})
            await send(u, "welcome", keyboard=kb(
                [btn(LANG_NAMES["fa"], "lang_fa"), btn(LANG_NAMES["en"], "lang_en"),
                 btn(LANG_NAMES["ru"], "lang_ru")]))
            return
        b = await service.active_ban(s, u)
        if b:
            await _notify_ban(u, b)
            return
    await main_menu(user)


async def _notify_ban(user: User, ban) -> None:
    if ban.type == "permanent":
        await send(user, "banned_perm", reason=ban.reason)
    else:
        until = ban.expires_at.strftime("%Y-%m-%d %H:%M UTC") if ban.expires_at else "—"
        await send(user, "banned_until", reason=ban.reason, until=until)


async def begin_registration(user: User) -> None:
    """Rules only (v3): read and accept — no privacy message."""
    user.state = _st_with_after(user.state, {"step": "rules"})
    # v2.12: ONE message instead of three (title, body, «read and accept»).
    # Four messages in a row (with «language changed») exceeded the per-chat
    # burst, so the accept button arrived 1–3 s late on a newcomer's first screen.
    await send(user, "rules_full", keyboard=kb([btn(tr(user.language, "accept"), "accept_rules")]))


async def start_birth_step(user: User) -> None:
    """v2.19: name → photo → birthdate. Opens the birthdate step (calendar
    choice) from the photo step (saved or skipped)."""
    user.state = _st_with_after(user.state, {"step": "birth_calendar"})
    await send(user, "birth_intro", keyboard=kb(
        [btn(tr(user.language, "birth_jalali"), "bcal_jalali"),
         btn(tr(user.language, "birth_gregorian"), "bcal_gregorian")],
        [btn(tr(user.language, "btn_back_step"), "back_name")]))


# v2.3.4: hard registration gate — nothing outside the signup FSM may be used
# until age is set and the rules are accepted.
REG_CB_PREFIXES = ("lang_", "reg_", "bage_", "bcal_", "bmon_", "bday_", "byear_", "bypage_")
# v2.4: the rescue-reminder CTA also belongs to the signup flow
REG_CB_DATA = ("accept_rules", "back_name", "resume_signup")


def needs_registration(u: User) -> bool:
    return u.age == 0 or not u.accepted_rules_at or (u.state or {}).get("step") == "gender"


def _reg_callback(data: str) -> bool:
    return (data in REG_CB_DATA or data.startswith(REG_CB_PREFIXES))


async def resume_registration(user: User) -> None:
    """Push an unfinished signup back onto the FSM at the right step.
    v2.4: explains WHY the features are locked before re-entering the flow."""
    after = (user.state or {}).get("after_reg")
    if not user.accepted_rules_at:
        user.state = _st_with_after(user.state, {"step": "language", **({"after_reg": after} if after else {})})
        await send(user, "reg_resume_hint")
        await send(user, "welcome", keyboard=kb(
            [btn(LANG_NAMES["fa"], "lang_fa"), btn(LANG_NAMES["en"], "lang_en"),
             btn(LANG_NAMES["ru"], "lang_ru")]))
        return
    if (user.state or {}).get("step") == "name":
        await send(user, "reg_resume_hint")
        await send(user, "ask_name")
        return
    state = user.state or {}
    step = state.get("step")
    cal = state.get("calendar", "jalali")
    await send(user, "reg_resume_hint")
    if step == "photo":
        # v2.19: the signup photo step — repeat the dedicated prompt
        await send(user, "ask_photo_reg", keyboard=kb(
            [btn(tr(user.language, "btn_skip_photo"), "reg_skip_photo")]))
        return
    if step == "gender":
        await send(user,"ask_gender",keyboard=kb([btn(tr(user.language,"girl"),"reg_female"),btn(tr(user.language,"boy"),"reg_male")]))
        return
    if step == "birth_calendar":
        await send(user,"birth_intro",keyboard=kb(
            [btn(tr(user.language,"birth_jalali"),"bcal_jalali"),btn(tr(user.language,"birth_gregorian"),"bcal_gregorian")],
            [btn(tr(user.language,"btn_back_step"),"back_name")]))
        return
    if step == "birth_month" and state.get("year"):
        months = _months_for(user.language,cal)
        rows = [[btn(months[i].strip(),f"bmon_{i+1}"),btn(months[i+6].strip(),f"bmon_{i+7}")] for i in range(6)]
        await send(user,"birthday_ask_month",keyboard=rows+[[btn(tr(user.language,"btn_back_step"),"bmon_back")]])
        return
    if step == "birth_day" and state.get("year") and state.get("month"):
        month = state["month"]
        maxday = service.birthday_month_days(cal,state["year"],month)
        rows = [[btn(str(d),f"bday_{d}") for d in range(i+1,min(i+6,maxday)+1)] for i in range(0,maxday,6)]
        await send(user,"birthday_ask_day",month=_months_for(user.language,cal)[month-1].strip(),maxday=maxday,
            keyboard=rows+[[btn(tr(user.language,"btn_back_step"),"bday_back")]])
        return
    if step == "birth_confirm" and all(state.get(k) for k in ("year","month","day")):
        birth = (state["year"],state["month"],state["day"])
        if cal == "jalali":
            birth = service.jalali_to_gregorian(*birth)
        await send(user,"age_confirm_q",age=service.compute_age_from_birthday(*birth),keyboard=kb(
            [btn(tr(user.language,"age_confirm_yes"),"bage_ok")],
            [btn(tr(user.language,"btn_back_step"),"bage_back"),btn(tr(user.language,"age_confirm_no"),"bage_redo")]))
        return
    if step == "birth_year":
        await send_birth_year_page(user,int(state.get("page",0)))
        return
    cal = (user.state or {}).get("calendar", "jalali")
    user.state = _st_with_after(user.state, {"step": "birth_year", "calendar": cal, "page": 0,
                  **({"after_reg": after} if after else {})})
    await send(user, "reg_resume_hint")
    await send_birth_year_page(user, 0)


# ------------------------------------------------------------- commands ----
async def handle_command(user: User, command: str, args: str) -> None:
    cmd = command.split("@")[0].lower()
    lang = user.language
    if cmd in ("/start",):
        from . import xpay
        xm = xpay.PAYLOAD_RE.fullmatch(args.strip())
        if xm and user.platform == "bale":
            # v2.13: Rial payment link of a Telegram user — ONLY the invoice
            await xpay.claim(user, xm.group(1))
            return
        await cmd_start(user, args.strip())
    elif cmd == "/help":
        await send(user, "help_body", keyboard=back_kb(lang))
    elif cmd == "/search":
        await start_search(user)
    elif cmd == "/next":
        await do_next(user)
    elif cmd == "/stop":
        await do_stop(user)
    elif cmd == "/profile":
        await show_profile(user)
    elif cmd == "/coins" or cmd == "/wallet":
        await show_wallet(user)
    elif cmd == "/store" or cmd == "/buy":
        await show_store(user)
    elif cmd == "/language":
        user.state = _st_with_after(user.state, {"step": "language"})
        await send(user, "choose_lang", keyboard=kb(
            [btn(LANG_NAMES["fa"], "lang_fa"), btn(LANG_NAMES["en"], "lang_en"),
             btn(LANG_NAMES["ru"], "lang_ru")], [btn(tr(lang, "btn_back"), "back_home")]))
    elif cmd == "/rules":
        await send(user, "rules_title")
        await send(user, "rules_body", keyboard=back_kb(lang))
    elif cmd == "/paysupport":
        await send(user, "paysupport", keyboard=kb(
            [btn(tr(lang, "pay_support_btn"), "paysupport_ticket")],
            [btn(tr(lang, "btn_back"), "back_home")]))
    elif cmd == "/bonus":
        async with session_scope() as s:
            u = await s.get(User, user.id)
            got = await service.grant_daily_bonus(s, u)
            if got:
                streak = await daily_streak(s, u.id)
                txt = tr(u.language, "bonus_ok", coins=got)
                if streak > 1:
                    txt += "\n\n" + tr(u.language, "streak_line", days=streak)
                adp = adapter(u.platform)
                if adp:
                    try:
                        await adp.send_message(u.platform_user_id, txt,
                                               keyboard=back_kb(u.language))
                    except PlatformError as exc:
                        log.warning("bonus send failed: %s", exc)
            else:
                await send(u, "bonus_already", keyboard=back_kb(u.language))
            user.coin_balance = u.coin_balance
    elif cmd == "/referral":
        await show_referral(user)
    elif cmd == "/link":
        await show_anon_links(user)
    elif cmd == "/msg":
        # v2.18: the old mystery flow is gone — /msg opens the anon-message hub
        await send_anon_hub(user)
    elif cmd == "/gift":
        await start_gift(user)
    elif cmd == "/report":
        # v2.14: evidence-backed three-step report (reason → evidence → confirm)
        from . import report_flow
        await report_flow.open_chat_report(user)
    elif cmd == "/block":
        await do_block(user)
    elif cmd == "/appeal":
        async with session_scope() as s:
            u = await s.get(User, user.id)
            b = await service.active_ban(s, u)
            if not b or b.type != "permanent":
                await send(u, "no_active_ban")
            else:
                u.state = _st_with_after(u.state, {"step": "appeal", "ban_id": b.id})
                await send(u, "ask_appeal")
    elif cmd == "/support":
        async with session_scope() as s:
            from .db import SupportMessage, SupportTicket
            t = SupportTicket(user_id=user.id, subject=args[:60] or "پیام پشتیبانی", category="other")
            s.add(t)
            await s.flush()
            t.ticket_no = f"TKT-{t.id:05d}"
            s.add(SupportMessage(ticket_id=t.id, sender_type="user", sender_name=user.display_name,
                                 body=args or "—"))
            await send(user, "support_sent", ticket=t.ticket_no)
    elif cmd == "/admin":
        from .bot_admin import admin_entry
        await admin_entry(user)
    elif cmd in ("/file", "/fileid"):
        # v2.21: explicit form of the auto-detected super-admin file lookup —
        # same resolver, same «show me the content» answer.
        from . import fee_policy as _fee_policy
        async with session_scope() as s:
            allowed = await _fee_policy.is_superadmin(s, user.id)
        if not allowed:
            await send(user, "file_lookup_denied")
            return
        arg = args.strip()
        if not arg:
            await send(user, "file_lookup_usage")
            return
        try:
            handled = await send_file_lookup(user, arg)
        except Exception:
            log.exception("file_id lookup crashed for user %s", user.id)
            handled = False
        if not handled:
            await send(user, "file_lookup_failed")
    else:
        await main_menu(user)


# --------------------------------------------------------- anon link (4) ----
async def show_anon_links(user: User) -> None:
    """v3: every user gets TWO anonymous links — one for Telegram, one for Bale.
    v2.2: start payloads contain no '/' or '_' characters (item 7).
    Both Telegram and Bale get native clipboard buttons for both full URLs."""
    async with session_scope() as s:
        u = await s.get(User, user.id)
        code = await service.ensure_anon_link(s, u)
    tg_l = tg_link(anon_start_payload(code))
    bale_l = bale_link(anon_start_payload(code))
    rows = copy_link_row(user, tg_l, "btn_copy_link_telegram")
    rows.extend(copy_link_row(user, bale_l, "btn_copy_link_bale"))
    rows.append([btn(tr(user.language, "btn_back"), "back_home")])
    await send(user, "anon_link_info", tg_link=tg_l, bale_link=bale_l,
               keyboard=kb(*rows))


# ------------------------------------------------------ anon threads (v3) ----
def anon_thread_kb(lang: str, thread_id: Optional[int] = None):
    """Reply / Report / Block buttons under every received anonymous message.
    v2.1 FIX: every button carries ITS thread id, so replies/report/block always
    target the exact sender of that message (previously only the newest thread
    was addressed, which broke reply for older messages)."""
    suffix = str(thread_id) if thread_id else ""
    return kb([btn(tr(lang, "btn_anon_reply"), f"anonr_{suffix}"),
               btn(tr(lang, "btn_anon_report"), f"anonrep_{suffix}"),
               btn(tr(lang, "btn_anon_block"), f"anonblk_{suffix}")])


def anon_envelope_kb(lang: str, record_id: int):
    return kb([btn(tr(lang, "btn_anon_open"), f"anono_{record_id}")])


_anon_open_locks = WeakValueDictionary()


async def open_anon_envelope(user: User, record_id: int, message_id=None) -> None:
    # Also serialize SQLite and duplicate webhook tasks within a worker.
    lock = _anon_open_locks.setdefault(record_id, asyncio.Lock())
    async with lock:
        await _open_anon_envelope(user, record_id, message_id)


async def _open_anon_envelope(user: User, record_id: int, message_id=None) -> None:
    # Database row lock serializes simultaneous taps across workers on Postgres.
    async with session_scope() as s:
        record = (await s.execute(select(db.AnonMessage).where(
            db.AnonMessage.id == record_id,
            db.AnonMessage.recipient_id == user.id).with_for_update())).scalar_one_or_none()
        if not record or record.status not in ("delivered", "opened"):
            return
        adp = adapter(user.platform)
        if record.opened_at is not None:
            return
        sender = await s.get(User, record.sender_id)
        try:
            if record.msg_type == "text":
                await adp.send_message(user.platform_user_id,
                    tr(user.language, "anon_msg_received", text=record.text),
                    keyboard=anon_thread_kb(user.language, record.thread_id))
            else:
                payload = record.media_payload or {}
                mtype = payload.get("type", record.msg_type)
                mid = await relay_media(adapter(sender.platform), adp, user,
                    payload.get("message", {}), mtype, payload.get("media"),
                    tr(user.language, "anon_media_received", text=record.text)[:1024],
                    sender=sender, keyboard=anon_thread_kb(user.language, record.thread_id))
                if mid is None:
                    raise RuntimeError("anonymous media delivery returned no message")
                # These media methods cannot carry our caption/action keyboard.
                if mtype in ("location", "contact"):
                    await adp.send_message(user.platform_user_id,
                        tr(user.language, "anon_media_received", text=record.text),
                        keyboard=anon_thread_kb(user.language, record.thread_id))
        except PlatformError as exc:
            if partner_unreachable_error(exc):
                recipient = await s.get(User, user.id)
                recipient.bot_blocked = True
            else:
                await send(user, "anon_open_failed")
            log.info("anonymous envelope reveal failed: %s: %s", record.id, exc)
            return
        except Exception:
            log.exception("anonymous envelope reveal failed: %s", record.id)
            await send(user, "anon_open_failed")
            return
        confirmation_id = record.confirmation_message_id
        record.opened_at = utcnow()
        record.status = "opened"
        await s.commit()
    if message_id:
        try:
            await adp.edit_message(user.platform_user_id, message_id, tr(user.language, "anon_opened"))
            await adp.edit_reply_markup(user.platform_user_id, message_id, [])
        except Exception:
            log.info("could not update opened envelope %s", record_id)
    if sender and not sender.bot_blocked and adapter(sender.platform):
        try:
            sadp = adapter(sender.platform)
            await _with_reply(lambda reply: sadp.send_message(
                sender.platform_user_id, tr(sender.language, "anon_read_receipt"),
                reply_to=reply), confirmation_id)
        except PlatformError as exc:
            if partner_unreachable_error(exc):
                async with session_scope() as s:
                    recipient = await s.get(User, sender.id)
                    if recipient:
                        recipient.bot_blocked = True
            log.info("anonymous read receipt failed: %s: %s", record_id, exc)
        except Exception:
            log.info("anonymous read receipt failed: %s", record_id)


async def deliver_anon_message(session, sender: User, owner: User, text: str,
                               is_reply: bool = False, *, confirmation_key: Optional[str] = None) -> bool:
    """Seal every incoming message, including replies, in the recipient's thread.

    A reverse directional thread gives reply recipients working Reply/Report/
    Block actions without overwriting the original recipient's report evidence.
    True means delivered OR durably stored with optional notifications muted.
    """
    from .limits import message_limiter
    if not message_limiter.allow(f"dm:{sender.id}", 10, 60):
        return False
    blocked = await session.execute(select(Block).where(
        Block.blocker_id == owner.id, Block.blocked_id == sender.id))
    if blocked.scalar_one_or_none():
        return False
    thread = (await session.execute(select(AnonThread).where(
        AnonThread.owner_id == owner.id, AnonThread.sender_id == sender.id))).scalar_one_or_none()
    if thread is None:
        thread = AnonThread(owner_id=owner.id, sender_id=sender.id,
                            status="open", message_count=0, last_text="")
        session.add(thread)
        await session.flush()
    if thread.status != "open":
        return False
    thread.last_text = text[:2000]
    thread.message_count = (thread.message_count or 0) + 1
    thread.updated_at = utcnow()
    record = db.AnonMessage(thread_id=thread.id, sender_id=sender.id,
                            recipient_id=owner.id, text=text[:3000], is_reply=is_reply)
    session.add(record)
    await session.flush()
    adp = adapter(owner.platform)
    recipient = await session.get(User, owner.id)
    if adp is None or recipient is None or recipient.status != "active" or recipient.bot_blocked:
        record.status = "failed"
        return False
    # Spec §28: the notification respects the preference, the underlying
    # message is never silently discarded — it stays in its durable thread.
    if not await notify_allowed(session, owner.id, "anon"):
        record.status = "stored"
        if confirmation_key:
            await send(sender, "anon_msg_stored")
        return True
    try:
        await adp.send_message(owner.platform_user_id, tr(owner.language, "anon_envelope"),
                               keyboard=anon_envelope_kb(owner.language, record.id))
    except PlatformError as exc:
        record.status = "failed"
        if partner_unreachable_error(exc):
            recipient.bot_blocked = True
        log.info("anon delivery failed: %s", exc)
        return False
    except Exception:
        record.status = "failed"
        log.exception("anonymous envelope delivery failed")
        return False
    record.status = "delivered"
    if confirmation_key:
        confirmation = await send(sender, confirmation_key)
        record.confirmation_message_id = _msg_id(confirmation)
    return True


async def anon_reply_flow(owner: User, text: str, thread_id: Optional[int] = None) -> None:
    """Owner replies to a specific anonymous thread (v2.1: exact thread, and the
    reply keeps the conversation flowing through BOTH directions' threads)."""
    async with session_scope() as s:
        u = await s.get(User, owner.id)
        u.state = None
        ok, reason = await service.check_message(s, text)
        if not ok:
            await send(u, "msg_rejected_profanity" if reason == "profanity" else "msg_rejected_contact")
            await service.apply_violation(s, u, reason, text[:60])
            return
        q = select(AnonThread).where(AnonThread.owner_id == u.id)
        if thread_id:
            q = q.where(AnonThread.id == thread_id)
        thread = (await s.execute(q.order_by(AnonThread.updated_at.desc())
                                  .limit(1))).scalar_one_or_none()
        if not thread or thread.status != "open":
            await main_menu(u)
            return
        # v2.14: last_text keeps the SENDER's latest message — it is the
        # evidence of an anonymous-message report, never the owner's reply.
        thread.updated_at = utcnow()
        sender = await s.get(User, thread.sender_id)
        if not sender or sender.status != "active":
            await send(u, "anon_dm_failed")
            return
        # Respect blocks in either direction, including old reply buttons.
        blocked = await s.scalar(select(Block.id).where(
            ((Block.blocker_id == sender.id) & (Block.blocked_id == u.id)) |
            ((Block.blocker_id == u.id) & (Block.blocked_id == sender.id))))
        if blocked or not await deliver_anon_message(s, u, sender, text, is_reply=True,
                                                     confirmation_key="anon_reply_sent"):
            await send(u, "anon_dm_failed")


async def anon_report(owner: User, thread_marker: str = "", reason: str = "anon_message") -> None:
    """Report the sender of the most recent (or marked) anonymous thread.
    v2.2: the report carries the reason chosen in the extra step (item 2).
    v2.14: only after the confirmation step, within the reporter's daily cap
    and never while suspended for false reports; the reported message is
    stored as evidence."""
    from . import report_flow
    blocked = await report_flow.anon_gate(owner)
    if blocked:
        await send(owner, blocked[0], **blocked[1])
        return
    async with session_scope() as s:
        u = await s.get(User, owner.id)
        q = select(AnonThread).where(AnonThread.owner_id == u.id)
        if thread_marker and thread_marker.isdigit():
            q = q.where(AnonThread.id == int(thread_marker))
        thread = (await s.execute(q.order_by(AnonThread.updated_at.desc())
                                  .limit(1))).scalar_one_or_none()
        if not thread or not thread.message_count:
            await send(u, "invalid_input")
            return
        sender = await s.get(User, thread.sender_id)
        if not sender:
            return
        evidence = [{"type": "anon_message", "text": (thread.last_text or "")[:500],
                     "at": (thread.updated_at or utcnow()).isoformat(), "thread": thread.id}]
        res = await service.create_report(s, None, u, sender, reason[:24],
                                          report_flow.evidence_details(evidence), evidence)
        if not res["created"]:
            await send(u, "report_dup", keyboard=anon_thread_kb(u.language, thread.id))
            return
    await send(owner, "anon_report_done")


async def anon_block(owner: User, thread_marker: str = "") -> None:
    """Block the sender of the most recent (or marked) anonymous thread —
    they can never send anonymous messages to this owner again."""
    async with session_scope() as s:
        u = await s.get(User, owner.id)
        q = select(AnonThread).where(AnonThread.owner_id == u.id)
        if thread_marker and thread_marker.isdigit():
            q = q.where(AnonThread.id == int(thread_marker))
        thread = (await s.execute(q.order_by(AnonThread.updated_at.desc())
                                  .limit(1))).scalar_one_or_none()
        if not thread:
            await main_menu(u)
            return
        thread.status = "blocked"
        sender = await s.get(User, thread.sender_id)
        if sender:
            dup = await s.execute(select(Block).where(
                Block.blocker_id == u.id, Block.blocked_id == sender.id))
            if not dup.scalar_one_or_none():
                s.add(Block(blocker_id=u.id, blocked_id=sender.id))
    await send(owner, "anon_blocked_info")


# ------------------------------------------- anon message hub (v2.18) ----
def anon_hub_rows(lang: str):
    """The hub question «بفرستی یا دریافت کنی؟» with Send / Receive + back."""
    return kb([btn(tr(lang, "btn_anon_send"), "anon_send"),
               btn(tr(lang, "btn_anon_receive"), "anon_recv")],
              [btn(tr(lang, "btn_back"), "back_home")])


async def send_anon_hub(user: User) -> None:
    await send(user, "anon_hub_title", keyboard=anon_hub_rows(user.language))


def anon_dm_media_of(msg: dict) -> tuple[Optional[str], Optional[dict]]:
    """Message type + media payload of an update — the same kind table the
    chat relay uses (photo, video, voice, gif, music, file, sticker,
    video note, location, contact). ``None`` = nothing the flow can send."""
    if msg.get("photo"):
        return "photo", msg["photo"][-1]
    for key in ("voice", "video", "animation", "audio", "document",
                "sticker", "video_note"):
        if msg.get(key):
            return key, msg[key]
    if msg.get("location"):
        return "location", None
    if msg.get("contact"):
        return "contact", None
    return None, None


async def anon_dm_target_flow(user: User, target_text: str) -> None:
    """Resolve @username / numeric ID / public id and answer EXPLICITLY —
    «همچت پیدا شد» or «عضو ربات نیست» (the old flow hid the result)."""
    from .limits import message_limiter
    if not message_limiter.allow(f"find:{user.id}", 12, 60):
        await send(user, "find_hamchat_rate", keyboard=back_kb(user.language))
        return
    target = await resolve_member(target_text, user)
    async with session_scope() as s:
        u = await s.get(User, user.id)
        if target is not None and target.id != u.id:
            u.state = _st_with_after(u.state, {"step": "direct_msg_text", "target": target.id})
        else:
            # miss / self: stay in the lookup step so a corrected ID can be
            # typed right away; «بازگشت» and «لغو» still disarm it
            u.state = _st_with_after(u.state, {"step": "direct_msg_target"})
    if target is None:
        await send(user, "anon_target_not_found", keyboard=kb(
            [btn(tr(user.language, "btn_anon_retry"), "anon_send")],
            [btn(tr(user.language, "btn_back"), "back_home")]))
        return
    if target.id == user.id:
        await send(user, "direct_msg_self", keyboard=back_kb(user.language))
        return
    await send(user, "anon_target_found", keyboard=back_kb(user.language))


async def deliver_direct_message(sender: User, target_id: Optional[int], text: str = "",
                                 *, msg: Optional[dict] = None, mtype: str = "text",
                                 media: Optional[dict] = None, charge: bool = True) -> None:
    """v2.18: deliver an anonymous direct message — plain text OR any media the
    chat relay supports (photo/video/voice/gif/music/file/sticker/video note,
    with caption; location/contact too). The recipient only sees an anonymous
    message with reply/report/block buttons and NEVER learns the sender.

    Hub sends (the default) charge ``messageCost`` like a chat message and get
    the explicit result; a failed delivery is always fully refunded. The
    friend-DM flow reuses this machinery with ``charge=False`` (it stays free,
    as it has always been)."""
    from .limits import message_limiter
    if not message_limiter.allow(f"dm:{sender.id}", 10, 60):
        await send(sender, "find_hamchat_rate", keyboard=back_kb(sender.language))
        return
    text = (text or "").strip()[:3000]
    # 1) moderation of the text/caption BEFORE any charge
    if text:
        async with session_scope() as s:
            ok, reason = await service.check_message(s, text)
        if not ok:
            await send(sender, "msg_rejected_profanity" if reason == "profanity"
                       else "msg_rejected_contact")
            async with session_scope() as s:
                uu = await s.get(User, sender.id)
                await service.apply_violation(s, uu, reason if reason == "profanity" else "contact",
                                              text[:60])
            return
    # 2) target + platform/media rules
    async with session_scope() as s:
        target = await s.get(User, target_id) if target_id else None
        if target is None or target.status != "active":
            await send(sender, "anon_target_not_found", keyboard=back_kb(sender.language))
            return
        if target.id == sender.id:
            await send(sender, "direct_msg_self", keyboard=back_kb(sender.language))
            return
        if target.bot_blocked:
            await send(sender, "anon_dm_failed", keyboard=back_kb(sender.language))
            return
        blocked = (await s.execute(select(Block).where(
            Block.blocker_id == target.id, Block.blocked_id == sender.id))).scalar_one_or_none()
        if blocked:
            # the recipient blocked this sender (thread block included) —
            # fail politely WITHOUT charging, never revealing the block
            await send(sender, "anon_dm_failed", keyboard=back_kb(sender.language))
            return
        media_key = {"animation": "gif"}.get(mtype, mtype)
        if media_key not in ("text", "location", "contact"):
            mt = await s.get(MediaType, media_key)
            if mt is not None and not mt.enabled:
                await send(sender, "msg_rejected_media")
                return
        if media and target.platform != sender.platform:
            if int(media.get("file_size") or 0) > settings.cross_media_max_bytes:
                await send(sender, "msg_rejected_media_big")
                return
            if mtype in ("sticker", "video_note") or mtype not in CROSS_OK:
                await send(sender, "msg_rejected_cross")
                return
        anon_notify = await notify_allowed(s, target.id, "anon")
    # 3) charge like a chat message, then store the durable record
    cost = 0
    txn = None
    record_id = None
    thread_id = None
    async with session_scope() as s:
        u = await s.get(User, sender.id)
        u.state = None
        eco = await service.get_setting(s, "economy")
        cost = int(eco.get("messageCost", 1))
        if charge and cost > 0:
            with service.coin_watch_muted(s):
                txn = await service.debit(s, u, cost, "anon_dm", "هزینه پیام ناشناس")
            if txn is None:
                await s.commit()
                await send(sender, "anon_dm_no_coins", keyboard=back_kb(sender.language))
                return
        thread = (await s.execute(select(AnonThread).where(
            AnonThread.owner_id == target.id, AnonThread.sender_id == u.id))).scalar_one_or_none()
        if thread is None:
            thread = AnonThread(owner_id=target.id, sender_id=u.id,
                                status="open", message_count=0, last_text="")
            s.add(thread)
            await s.flush()
        thread.last_text = (text[:2000]) or f"[{media_key}]"
        thread.message_count = (thread.message_count or 0) + 1
        thread.updated_at = utcnow()
        record = db.AnonMessage(thread_id=thread.id, sender_id=u.id, recipient_id=target.id,
                                text=text, msg_type=media_key,
                                media_file_id=(media or {}).get("file_id") if media else None,
                                status="failed",
                                media_payload={"type": mtype, "media": media,
                                    "message": {k: (msg or {}).get(k) for k in
                                        ("message_id", "chat", "location", "contact")}} if mtype != "text" else None)
        s.add(record)
        await s.flush()
        record_id = record.id
        await s.commit()
    # 4) deliver anonymously (never include the sender's identity)
    delivered = False
    stored_only = False
    delivery_error = None
    try:
        tadp = adapter(target.platform)
        if not anon_notify:
            stored_only = True      # the recipient keeps anon pings off
        elif tadp is None:
            pass
        else:
            await tadp.send_message(target.platform_user_id,
                tr(target.language, "anon_envelope"),
                keyboard=anon_envelope_kb(target.language, record_id))
            delivered = True
    except PlatformError as exc:
        delivery_error = exc
        log.info("anon dm delivery failed: %s", exc)
    except Exception:  # network/timeouts/download errors — refund, never crash
        log.exception("anon dm delivery crashed")
    final_status = "delivered" if delivered else ("stored" if stored_only else "failed")
    # 5) persist the outcome; an undelivered paid message is always refunded
    async with session_scope() as s:
        rec = await s.get(db.AnonMessage, record_id)
        if rec is not None:
            rec.status = final_status
        if delivery_error is not None and partner_unreachable_error(delivery_error):
            recipient = await s.get(User, target.id)
            if recipient:
                recipient.bot_blocked = True
        if final_status != "delivered" and txn is not None and cost > 0:
            with service.coin_watch_muted(s):
                await service.credit(s, await s.get(User, sender.id), cost, "refund",
                                     "بازگشت هزینه پیام ناشناس",
                                     idempotency_key=f"refund:anon_dm:{record_id}")
        await s.commit()
    if delivered:
        confirmation = await send(sender, "anon_dm_sent", keyboard=back_kb(sender.language))
        async with session_scope() as s:
            rec = await s.get(db.AnonMessage, record_id)
            rec.confirmation_message_id = _msg_id(confirmation)
    else:
        await send(sender, "anon_msg_stored" if stored_only else "anon_dm_failed",
                   keyboard=back_kb(sender.language))


# --------------------------------------------- find a hamchat (v2.15) ----
async def resolve_member(text: str, viewer: User) -> Optional[User]:
    """Resolve @username / numeric ID / public id to an ACTIVE bot member.

    Usernames are matched case-insensitively; when the same username exists on
    both platforms the viewer's own platform wins (never raises on ambiguity).
    """
    raw = (text or "").strip()
    if not raw:
        return None
    async with session_scope() as s:
        if raw.startswith("@"):
            uname = raw[1:].strip().lstrip("@")
            if not uname:
                return None
            rows = list((await s.execute(select(User).where(
                func.lower(User.username) == uname.lower()))).scalars())
        elif raw.isdigit():
            rows = list((await s.execute(select(User).where(
                (User.platform_user_id == raw) | (User.public_id == raw.upper())
            ))).scalars())
        else:
            return None
        rows = [u for u in rows if u.status == "active"]
        if not rows:
            return None
        same = [u for u in rows if u.platform == viewer.platform]
        return same[0] if same else rows[0]


async def find_hamchat_flow(user: User, text: str) -> None:
    """🔍 «پیدا کردن همچت» — resolve a @username and offer gift | anonymous DM."""
    from .limits import message_limiter
    if not message_limiter.allow(f"find:{user.id}", 12, 60):
        await send(user, "find_hamchat_rate", keyboard=back_kb(user.language))
        return
    target = await resolve_member(text, user)
    async with session_scope() as s:
        u = await s.get(User, user.id)
        u.state = None
    if target is None:
        await send(user, "find_hamchat_miss", keyboard=back_kb(user.language))
        return
    if target.id == user.id:
        await send(user, "find_hamchat_self", keyboard=back_kb(user.language))
        return
    username = "@" + target.username if target.username else f"🆔 {target.platform_user_id}"
    await send(user, "find_hamchat_found", name=target.display_name[:30],
               username=username, keyboard=kb(
                   [btn(tr(user.language, "btn_gift_to_hamchat"),
                        f"m:giftcat:{target.id}")],
                   [btn(tr(user.language, "btn_anon_to_hamchat"),
                        f"findmsg:{target.id}")],
                   [btn(tr(user.language, "btn_back"), "back_home")]))


# ------------------------------------------- account linking: REMOVED in v2.1 ----
# The "link Telegram/Bale accounts" feature was removed from the user UI.
# Deep-links /start lnk_XXX are still answered politely for old links.


async def legacy_link_expired(user: User) -> None:
    await send(user, "link_expired")
    await main_menu(user)


# -------------------------------------------------------------- gifts (18) ----
GIFT_COINS = [100, 300, 700, 1500]


async def start_gift(user: User) -> None:
    """Spec §8: visual gift catalog + gifted-coin purchase (real money only)."""
    from . import gifts as _gifts
    async with session_scope() as s:
        chat = await service.active_chat_for(s, user.id)
        if not chat:
            await send(user, "not_in_chat", keyboard=search_cta(user.language))
            return
        from .commerce import config as _commerce_config
        price_cfg = await _commerce_config(s)   # admin "monetization" setting
        partner = await partner_of(s, chat, user)
        cid = chat.id
        prices = _gifts.prices(price_cfg)
        if await service.fee_policy.is_superadmin(s, user.id):
            prices = {sku: 0 for sku in prices}
    if not partner:
        await send(user, "not_in_chat", keyboard=search_cta(user.language))
        return
    # Row per visual gift, priced in coins (paid from the sender's wallet).
    rows = []
    cat = list(_gifts.CATALOG_ORDER)
    for i in range(0, len(cat), 3):
        row = []
        for sku in cat[i:i + 3]:
            emoji = _gifts.VISUAL_GIFTS[sku][0]
            row.append(btn(f"{emoji} {prices.get(sku, 0)}", f"m:gift:{sku}:{partner.id}"))
        rows.append(row)
    # 🪙 gifted coins — paid ONLY via real Stars/Toman, never the wallet.
    rows.append([btn(tr(user.language, "btn_buy_coins_for_chat"), "giftcoins")])
    rows.append([btn(tr(user.language, "btn_chat_back_panel"), "chat_back")])
    prices_line = " · ".join(
        f"{_gifts.VISUAL_GIFTS[sku][0]} {prices.get(sku, 0)}" for sku in cat)
    await send(user, "gift_title", price=prices_line, coins=100, keyboard=rows,
               kind="chat", chat_id=cid)


async def gift_coin_packages(user: User) -> None:
    """🪙 خرید سکه برای هم‌چت — real-money packages for the partner."""
    async with session_scope() as s:
        chat = await service.active_chat_for(s, user.id)
        if not chat:
            await send(user, "not_in_chat", keyboard=search_cta(user.language))
            return
        store_cfg = await service.get_setting(s, "store")
        cid = chat.id
    rows = []
    for coins in GIFT_COINS:
        stars = service.coins_price_stars(store_cfg, coins)
        toman = service.coins_price_toman(store_cfg, coins)
        label = tr(user.language, "pay_stars", stars=stars, coins=coins) \
            if user.platform == "telegram" else tr(user.language, "pay_bale", toman=toman, coins=coins)
        rows.append([btn("🪙 " + label, f"gift_{coins}")])
    rows.append([btn(tr(user.language, "btn_chat_back_panel"), "chat_back")])
    await send(user, "gift_coin_title", keyboard=rows, kind="chat", chat_id=cid)


async def chat_gift_popup(user: User, chat_id: int, callback_id: str) -> None:
    """Spec §4/§11: received-gift details as a POPUP/alert — never a panel."""
    from . import gifts as _gifts
    adp = adapter(user.platform)
    if not adp:
        return
    text = ""
    async with session_scope() as s:
        chat = await s.get(Chat, chat_id)
        if chat and user.id in (chat.user_a_id, chat.user_b_id):
            partner = await partner_of(s, chat, user)
            if partner:
                text = await _gifts.gift_list_text(s, viewer=user, owner=partner)
                if len(text) > 200:
                    counts = await _gifts.received_visual_counts(s, partner.id)
                    text = "\n".join(f"{_gifts.VISUAL_GIFTS[sku][0]} ×{counts[sku]}"
                                     for sku in _gifts.CATALOG_ORDER if counts.get(sku))
                    prof = await s.get(db.MemberProfile, partner.id)
                    if prof is None or prof.show_coin_gifts:
                        total = await _gifts.received_coin_total(s, partner.id)
                        text += f"\n🪙 {total}"
    if not text:
        text = tr(user.language, "gift_popup_none")
    if len(text) > 200:
        # answerCallbackQuery alerts are capped at 200 chars — cut on a line
        # boundary instead of mid-word.
        cut = text.rfind("\n", 0, 196)
        text = (text[:cut] if cut > 40 else text[:196]) + "\n…"
    if callback_id:
        try:
            await adp.answer_callback(callback_id, text, alert=True)
        except PlatformError:
            pass


# ---- v2.7: coins ran out mid-chat ------------------------------------------
# When a chatter's balance drops below the per-message cost, BOTH sides hear
# about it once: the depleted user gets «buy coins / end», the partner gets
# «buy coins / gift coins to partner / end». When the balance comes back (any
# credit path: purchase, gift, daily reward, promo, admin) both are told the
# chat continues and get the normal chat panel back.
_COINS_OUT = "coins_out"


def _coins_out_map() -> dict:
    from collections import OrderedDict
    m = RUNTIME.setdefault(_COINS_OUT, OrderedDict())
    while len(m) > 5000:
        m.pop(next(iter(m)))
    return m


def coins_out_self_kb(lang: str):
    return [[btn(tr(lang, "btn_coins_buy"), "m:coins")],
            [btn(tr(lang, "btn_chat_end_now"), "chat_end")]]


def coins_out_partner_kb(lang: str):
    return [[btn(tr(lang, "btn_coins_buy"), "m:coins"),
             btn(tr(lang, "btn_gift_partner"), "chat_gift")],
            [btn(tr(lang, "btn_chat_end_now"), "chat_end")]]


async def _message_cost_for(s, user_id: int) -> int:
    """Coins charged per message (0 only when configured free)."""
    eco = await service.get_setting(s, "economy")
    return max(0, int(eco.get("messageCost", 1) or 0))


async def notify_coins_out(user: User, partner: Optional[User], chat_id: int,
                           *, self_only: bool = False) -> None:
    """Tell the depleted user (always) and the partner (once per depletion)."""
    key = f"{chat_id}:{user.id}"
    first = key not in _coins_out_map()
    _coins_out_map()[key] = True
    await send(user, "coins_out_self", keyboard=coins_out_self_kb(user.language),
               kind="chat", chat_id=chat_id)
    if partner is not None and first and not self_only:
        await send(partner, "coins_out_partner", keyboard=coins_out_partner_kb(partner.language),
                   kind="chat", chat_id=chat_id)


async def notify_coins_back(user: User, partner: Optional[User], chat_id: int) -> None:
    if _coins_out_map().pop(f"{chat_id}:{user.id}", None) is None:
        return  # nobody was told the coins ran out — nothing to resolve
    await send_controls(user, chat_id, text=tr(user.language, "coins_back_self"))
    if partner is not None:
        await send_controls(partner, chat_id, text=tr(partner.language, "coins_back_partner"))


async def on_coin_events(events: dict) -> None:
    """service.COIN_LISTENERS hook — runs after the wallet change committed."""
    for uid, (before, after) in events.items():
        try:
            async with session_scope() as s:
                user = await s.get(User, uid)
                if user is None:
                    continue
                chat = await service.active_chat_for(s, uid)
                if chat is None:
                    continue
                cost = await _message_cost_for(s, uid)
                partner = await partner_of(s, chat, user)
                cid = chat.id
            if before >= cost > after and cost > 0:
                await notify_coins_out(user, partner, cid)
            elif after >= cost and (before < cost or cost == 0):
                await notify_coins_back(user, partner, cid)
        except Exception:  # cosmetic notification — never break the wallet path
            log.exception("coin transition notify failed for user %s", uid)


if on_coin_events not in service.COIN_LISTENERS:
    service.COIN_LISTENERS.append(on_coin_events)


async def send_gift_invoice(user: User, coins: int) -> None:
    adp = adapter(user.platform)
    if not adp:
        return
    async with session_scope() as s:
        chat = await service.active_chat_for(s, user.id)
        if not chat:
            await send(user, "not_in_chat", keyboard=search_cta(user.language))
            return
        partner = await partner_of(s, chat, user)
        from . import gifts as _gifts
        if coins not in _gifts.GIFT_COIN_PACKAGES:
            await send(user, "invalid_input")
            return
        # v2.22: coins the super admin GIFT cost no money too. The recipient is
        # resolved server-side from the live chat, never from the payload, and
        # `grant_free` re-checks the owner-id configuration itself.
        free = partner is not None and await orders.grant_free(
            s, user, coins, package_id=f"gift_coins:{coins}", recipient=partner)
        if free:
            target, granted = free
            await s.commit()
            # the recipient is told exactly as after a paid gift; the gifting
            # super admin gets their own confirmation (nothing was invoiced)
            await send(target, "pay_ok", coins=granted)
            if target.id != user.id:
                await send(user, "free_gift_ok", coins=granted)
            return
        try:
            payload = await _gifts.gift_coin_invoice(s, user, partner, coins)
        except _gifts.GiftError:
            await send(user, "invalid_input")
            return
        store_cfg = await service.get_setting(s, "store")
        await s.commit()
        try:
            if user.platform == "telegram":
                await adp.send_invoice(user.platform_user_id, f"🎁 هدیه {coins} سکه",
                                       "اهدای سکه به هم‌چت ناشناس", payload,
                                       [{"label": f"gift {coins}",
                                         "amount": service.coins_price_stars(store_cfg, coins)}])
            else:
                if not settings.bale_provider_token:
                    await send(user, "pay_unavailable")
                    return
                await adp.send_invoice(user.platform_user_id, f"🎁 هدیه {coins} سکه",
                                       "اهدای سکه به هم‌چت ناشناس", payload,
                                       [{"label": f"gift {coins}",
                                         "amount": service.coins_price_toman(store_cfg, coins) * 10}])
        except UnsupportedMethod:
            await send(user, "pay_unavailable")
        except PlatformError as exc:
            log.warning("gift invoice failed: %s", exc)


# ------------------------------------------------------------- searching ----
async def start_search(user: User) -> None:
    lang = user.language
    async with session_scope() as s:
        u = await s.get(User, user.id)
        b = await service.active_ban(s, u)
        if b:
            await _notify_ban(u, b)
            return
        if await service.active_chat_for(s, u.id):
            await do_next(u)
            return
        eco = await service.get_setting(s, "economy")
        app_cfg = await service.get_setting(s, "app")
        filter_cost = await service.fee_policy.fee_amount(s, u.id,
            eco["genderFilterMatchCost"], "gender_filter_cost")
    if not app_cfg.get("enableGenderFilter", True):
        await _enqueue(user, "everyone")
        return
    await send(user, "gender_filter_q", cost=filter_cost, keyboard=kb(
        [btn(tr(lang, "gf_everyone"), "gf_everyone")],
        [btn(tr(lang, "gf_girls"), "gf_female"), btn(tr(lang, "gf_boys"), "gf_male")],
        [btn(tr(lang, "btn_back"), "back_home")]))


async def _enqueue(user: User, gender_filter: str) -> None:
    async with session_scope() as s:
        u = await s.get(User, user.id)
        if not await service.enqueue(s, u, gender_filter):
            return
    await send(user, "searching", reply="search")
    await run_match_cycle()
    # item 15: invite recently-active users to fill the queue
    await invite_recently_active(user)


async def invite_recently_active(seeker: User) -> None:
    """If the queue is short, invite users active within the last 30 minutes (item 15).
    v2.4: age-group pre-filter removed — matching is open to all ages now."""
    try:
        async with session_scope() as s:
            in_queue = (await s.execute(select(func.count(QueueEntry.id)))).scalar() or 0
            if in_queue >= 2:
                return
            cutoff = utcnow() - timedelta(minutes=30)
            busy = {r[0] for r in (await s.execute(
                select(Chat.user_a_id).where(Chat.status == "active"))).all()}
            busy |= {r[0] for r in (await s.execute(
                select(Chat.user_b_id).where(Chat.status == "active"))).all()}
            candidates = (await s.execute(
                select(User).where(
                    User.status == "active", User.bot_blocked == False,  # noqa
                    User.last_seen_at >= cutoff,
                    User.id != seeker.id,
                    (User.last_invite_at.is_(None)) | (User.last_invite_at < cutoff))
                .limit(10))).scalars()
            invited = []
            for cand in candidates:
                if cand.id in busy:
                    continue
                in_q = (await s.execute(select(QueueEntry).where(
                    QueueEntry.user_id == cand.id))).scalar_one_or_none()
                if in_q:
                    continue
                cand.last_invite_at = utcnow()
                invited.append(cand)
            # v2.12: commit BEFORE any network I/O. The invites used to be sent
            # inside this transaction, so up to 10 user rows stayed locked for
            # as long as the sends took; when a send waited on flood control,
            # those users' own messages hit the 10 s lock_timeout and failed.
            await s.commit()
        if invited:
            await asyncio.gather(*(send(cand, "invite_msg", keyboard=kb(
                [btn(tr(cand.language, "invite_btn"), "quick_connect")])) for cand in invited),
                return_exceptions=True)
    except Exception:
        log.exception("invite_recently_active failed")


async def run_match_cycle() -> None:
    # At most 20 pairs per invocation; the scheduler handles further work.
    for _ in range(20):
        async with session_scope() as s:
            matched = await service.try_match(s)
            if not matched:
                return
            ua, ub, _charged = matched
            chat = await service.active_chat_for(s, ua.id)
            chat_id = chat.id
            # v2.8: a half-finished input step must not follow anyone into a chat.
            # v2.20: EXCEPT an armed bot-admin step (broadcast text, store
            # rate, ticket reply, …). This loop runs on the scheduler while the
            # admin is doing nothing at all — it used to wipe the broadcast
            # step the moment a match arrived, so the message they typed next
            # was relayed to the chat partner and the panel answered nothing.
            # Admin steps are handled FIRST in handle_message (before the
            # in-chat decision) and main_menu() keeps them too; the policy is
            # consistent: an explicit admin input survives until it is
            # consumed, cancelled («لغو») or fails.
            for person in (ua, ub):
                row = await s.get(User, person.id)
                step = str((row.state or {}).get("step") or "") if row is not None else ""
                if row is not None and step and not step.startswith("adm"):
                    row.state = None
        delivered = []
        for me, other in ((ua,ub),(ub,ua)):
            card = tr(me.language, "matched", name=other.display_name, age=other.age,
                gender=GENDER_LABEL.get(other.gender or "male", GENDER_LABEL["male"])[me.language], bio=other.bio or "")
            from .commerce import profile_card
            async with session_scope() as card_session:
                card = await profile_card(card_session, me, other, card)
            delivered.append(await send_match_card(me, other, chat_id, card))
        if all(delivered):
            continue
        # Never leave someone paying for an unreachable partner.
        async with session_scope() as s:
            chat = await s.get(Chat, chat_id)
            if chat and chat.status == "active":
                chat.status, chat.end_reason, chat.ended_at = "terminated", "delivery_failed", service.utcnow()
                for person in (ua,ub):
                    user = await s.get(User,person.id)
                    from .db import CoinTransaction
                    charge = (await s.execute(select(CoinTransaction).where(
                        CoinTransaction.user_id == user.id, CoinTransaction.type == "gender_filter_cost",
                        CoinTransaction.reference_id == f"chat:{chat_id}")
                        .order_by(CoinTransaction.id.desc()).limit(1))).scalar_one_or_none()
                    if charge:
                        await service.credit(s,user,-charge.amount,"refund","عدم دسترسی به هم‌صحبت",
                            idempotency_key=f"match_refund:{chat_id}:{user.id}")
        for index,user in enumerate((ua,ub)):
            if delivered[index]:
                await retire_controls(user,chat_id)
                await send(user,"partner_left",keyboard=post_chat_cta(user.language, chat_id))


async def send_match_card(me: User, other: User, chat_id: int, card: str,
                          friend: bool = False) -> bool:
    """v2.11 match delivery (two messages):

    1. a short «partner found» note that installs the normal chat keyboard at
       the bottom of the screen;
    2. the partner card (with the photo when it can be shown) carrying the
       glass row: ❤️/🤍 like, ⏭ next, 🚪 end, 🚩 report — the buttons the user
       wanted to keep as coloured glass buttons under the match message.
    Returns False when the person could not be reached at all.
    """
    from . import panels
    adp = adapter(me.platform)
    if not adp:
        return False
    if not await send_controls(me, chat_id, text=tr(
            me.language, "room_kb_ready" if friend else "chat_kb_ready", name=other.display_name)):
        return False
    from . import gifts as _gifts
    async with session_scope() as s:
        likes = await service.like_count(s, other.id)
        liked = await service.has_liked(s, me.id, other.id)
        # The card displays the partner (other): show the partner's lifetime
        # visual-gift total from all senders (delivered visual gifts only).
        gift_count = await _gifts.received_visual_total(s, other.id)
    rows = match_card_rows(me.language, friend, chat_id, likes, liked, gifts=gift_count)
    scoped = [[{**b, "callback_data": f"c:{chat_id}:" + b["callback_data"]}
               if b["callback_data"].startswith("chat_") else b for b in row] for row in rows]
    try:
        if other.photo_file_id and other.platform == me.platform and len(card) <= 1024:
            try:
                res = await adp.send_media(me.platform_user_id, "photo", other.photo_file_id,
                                           caption=card, keyboard=scoped)
                panels._register(adp, me.platform, me.platform_user_id, res, "match", chat_id)
                return True
            except PlatformError as exc:
                if exc.error_code == 403:
                    raise
                log.info("match photo card failed, falling back to text: %s", exc)
        await panels.send(adp, me.platform, me.platform_user_id, card, keyboard=rows,
                          kind="match", chat_id=chat_id)
        return True
    except PlatformError as exc:
        if exc.error_code in (400, 403):
            await growth.mark_bot_blocked(me.id, me.platform, str(exc))
        log.warning("match card send failed to %s/%s: %s", me.platform, me.public_id, exc)
        return False


def next_wait_seconds(chat: Chat) -> int:
    import math
    elapsed = (utcnow() - (chat.started_at or utcnow())).total_seconds()
    return max(0, math.ceil(30 - elapsed))


async def do_next(user: User) -> None:
    async with session_scope() as s:
        u = await s.get(User,user.id)
        chat = await service.active_chat_for(s,u.id)
        if chat and (chat.kind or "anon") == "friend":
            friend_room = True
        else:
            friend_room = False
    if friend_room:
        # v2.9: a private friend room has no «next partner» — close it instead
        await do_stop(user)
        return
    async with session_scope() as s:
        u = await s.get(User,user.id)
        chat = await service.active_chat_for(s,u.id)
        if not chat:
            partner,ended_id = None,None
        else:
            remaining = next_wait_seconds(chat)
            if remaining:
                await s.commit()
                await send(user, "next_wait", seconds=remaining)
                return
            partner = await partner_of(s,chat,u)
            ended_id = chat.id
            await service.end_chat(s,chat,"next",u.id)
            if not (await s.execute(select(QueueEntry).where(QueueEntry.user_id==u.id))).scalar_one_or_none():
                s.add(QueueEntry(user_id=u.id,age_group=service.age_group(u.age),gender=u.gender,gender_filter="everyone"))
    if not ended_id:
        await send(user,"not_in_chat",keyboard=search_cta(user.language))
        return
    await retire_controls(u,ended_id)
    if partner:
        await retire_controls(partner,ended_id)
        await send(partner,"partner_left",keyboard=ended_cta(partner.language,ended_id))
    await send(user,"searching",reply="search")
    await run_match_cycle()
    await invite_recently_active(user)


async def do_stop(user: User) -> None:
    async with session_scope() as s:
        u = await s.get(User,user.id)
        removed = (await s.execute(delete(QueueEntry).where(QueueEntry.user_id==u.id))).rowcount
        chat = await service.active_chat_for(s,u.id)
        partner = None
        friend_room = False
        if chat:
            partner = await partner_of(s,chat,u)
            ended_id = chat.id
            friend_room = (chat.kind or "anon") == "friend"
            await service.end_chat(s,chat,"left",u.id)
    if chat:
        await retire_controls(u,ended_id)
        if partner:
            await retire_controls(partner,ended_id)
            if friend_room:
                await send(partner,"friend_room_partner_left",keyboard=kb(
                    [btn(tr(partner.language,"btn_games_hub"),"gh:home")],
                    [btn(tr(partner.language,"btn_back"),"back_home")]))
            else:
                await send(partner,"partner_left",keyboard=ended_cta(partner.language,ended_id))
    if friend_room:
        await send(user,"friend_room_closed")
    else:
        await send(user,"search_cancel" if removed else "chat_ended")
    await main_menu(user)


# ------------------------------------------------------------- reports ----
# v2.2 (item 2): the reporter always picks a reason first.
REPORT_REASONS = [("report_bad_name", "bad_name"), ("report_abuse", "abuse"),
                  ("report_spam", "spam"), ("report_other", "other")]


async def ask_report_reason(user: User, kind: str = "chat",
                            thread_id: Optional[int] = None) -> None:
    """Extra step after the report button: choose a reason (item 2).
    v2.14: chat reports run the evidence-backed flow in report_flow."""
    from . import report_flow
    if kind == "chat":
        await report_flow.open_chat_report(user)
        return
    blocked = await report_flow.anon_gate(user)
    if blocked:
        await send(user, blocked[0], **blocked[1])
        return
    lang = user.language
    rows = []
    for i18n_key, rid in REPORT_REASONS:
        rows.append([btn(tr(lang, i18n_key), f"anonrep_{thread_id}_{rid}")])
    rows.append([btn(tr(lang, "btn_back"), "back_home")])
    await send(user, "report_intro", keyboard=kb(*rows))


async def do_block(user: User) -> None:
    async with session_scope() as s:
        u = await s.get(User, user.id)
        chat = await service.active_chat_for(s, u.id)
        if not chat:
            await send(u, "not_in_chat", keyboard=search_cta(u.language))
            return
        partner = await partner_of(s, chat, u)
        s.add(Block(blocker_id=u.id, blocked_id=partner.id))
        ended_id = chat.id
        await service.end_chat(s, chat, "left", u.id)
        await retire_controls(u, ended_id)
        await retire_controls(partner, ended_id)
        await send(partner, "blocked_by_partner", keyboard=search_cta(partner.language))
    await send(user, "block_done")
    await main_menu(user)


# ------------------------------------------------------------- profile ----
def level_key(total_chats: int) -> str:
    """v2.4 light gamification: chat-count based level badge."""
    if total_chats >= 30:
        return "lvl_master"
    if total_chats >= 15:
        return "lvl_pro"
    if total_chats >= 5:
        return "lvl_chatter"
    return "lvl_newbie"


async def daily_streak(session, user_id: int) -> int:
    """Consecutive Tehran days of daily-bonus claims ending today/yesterday."""
    from .db import DailyClaim
    rows = (await session.execute(select(DailyClaim.day).where(
        DailyClaim.user_id == user_id).order_by(DailyClaim.day.desc()).limit(60))).all()
    days = {r[0] for r in rows}
    if not days:
        return 0
    import datetime as _dt
    streak = 0
    d = service.tehran_now().date()
    if service.tehran_day() not in days:      # today not claimed yet — count yesterday's chain
        d -= _dt.timedelta(days=1)
    while service.tehran_day(_dt.datetime(d.year, d.month, d.day)) in days:
        streak += 1
        d -= _dt.timedelta(days=1)
    return streak


async def show_profile(user: User) -> None:
    lang = user.language
    # v3 FIX: safe gender lookup (gender may be unset during registration)
    gender_entry = GENDER_LABEL.get(user.gender or "male", GENDER_LABEL["male"])
    gender = gender_entry[lang]
    if user.birth_year:
        if user.birth_calendar == "jalali":
            month_name = JALALI_MONTHS[(user.birth_month or 1) - 1].strip()
            jy, _jm, _jd = service.gregorian_to_jalali(
                user.birth_year, user.birth_month or 1, user.birth_day or 1)
            bday = tr(lang, "birthday_set",
                      date=f"{jy} / {month_name} / {user.birth_day} (شمسی 🌙)")
        else:
            month_name = GREGORIAN_MONTHS["fa"][(user.birth_month or 1) - 1].strip()
            bday = tr(lang, "birthday_set",
                      date=f"{user.birth_year} / {month_name} / {user.birth_day} (میلادی 🌍)")
        bday += "\n⚠️🔒 تاریخ تولد قابل تغییر نیست."
    else:
        bday = tr(lang, "birthday_not_set")
    coins = user.coin_balance
    from . import emoji_sets as _emos, gifts as _gifts
    async with session_scope() as s:
        u = await s.get(User, user.id)
        coins = u.coin_balance
        likes = await service.like_count(s, user.id)
        prof = await s.get(db_profile_model(), user.id)
        gift_n = await _gifts.received_visual_total(s, user.id)
        name = _emos.wrap_name(prof, u.display_name)
    # Spec §24: 🌿 name 🌿 / 🎂 age · gender / 🎞 bio / ✨ 🤍 likes · 🎁 gifts
    emoji_line = ("🌿 " + name + " 🌿") if (prof and prof.name_emoji) else name
    header = (
        f"{emoji_line}\n"
        f"🎂 {user.age} · {gender}\n"
        f"🎞 {user.bio or '—'}\n"
        f"✨ 🤍 {likes} · 🎁 {gift_n}"
    )
    rows = [
        [btn(tr(lang, "btn_profile_edit"), "profile_edit")],
        [btn(tr(lang, "btn_edit_photo"), "edit_photo"), btn(tr(lang, "btn_profile_appearance"), "profile_appearance")],
        [btn(tr(lang, "btn_anon_link"), "anon_link"), btn(tr(lang, "btn_gift_history"), "gifthist")],
    ]
    await send(user, "profile_card_v3", header=header, birthday=bday,
               keyboard=back_kb(lang, rows))
    if user.photo_file_id:
        adp = adapter(user.platform)
        if adp:
            try:
                await adp.send_media(user.platform_user_id, "photo", user.photo_file_id)
            except PlatformError:
                pass


def db_profile_model():
    from .db import MemberProfile
    return MemberProfile


async def profile_template_preview(user: User) -> None:
    """Spec §25: live template preview — glass Like/Gift buttons are
    APPEARANCE ONLY (non-functional) and the copy says so explicitly."""
    lang = user.language
    from . import emoji_sets as _emos
    async with session_scope() as s:
        u = await s.get(User, user.id)
        prof = await s.get(db_profile_model(), user.id)
        likes = await service.like_count(s, user.id)
        name = _emos.wrap_name(prof, u.display_name)
        gender = GENDER_LABEL.get(u.gender or "male", GENDER_LABEL["male"])[lang]
        gift_n = 0
        from . import gifts as _gifts
        gift_n = await _gifts.received_visual_total(s, u.id)
    header = (
        f"🌿 {name} 🌿\n"
        f"🎂 {u.age} · {gender}\n"
        f"🎞 {u.bio or '—'}\n"
        f"✨ 🤍 {likes} · 🎁 {gift_n}"
    )
    rows = [
        [btn("❤️ " + tr(lang, "tpl_like"), "noop"),
         btn("🎁 " + tr(lang, "tpl_gift"), "noop")],
        [btn(tr(lang, "btn_back"), "back_profile")],
    ]
    await send(user, "profile_template_note", header=header,
               keyboard=kb(*rows))


async def gift_history_menu(user: User, direction: str = "received", page: int = 0) -> None:
    """Spec §9: sent/received gift history, paginated, delivery/refund status."""
    from . import gifts as _gifts
    lang = user.language
    async with session_scope() as s:
        items, total = await _gifts.history(s, user, direction, page)
    view = ("🎁 " + tr(lang, "gift_hist_received")) if direction == "received" \
        else ("📤 " + tr(lang, "gift_hist_sent"))
    if not items:
        await send(user, "gift_hist_empty", view=view,
                   keyboard=kb(*gift_history_rows(user, direction, 0, total)))
        return
    lines = []
    for it in items:
        status = {"delivered": "✅", "pending": "⏳", "refunded": "↩️",
                  "failed": "❌"}.get(str(it.get("status")), "•")
        when_ = it.get("at")
        when_ = when_.strftime("%Y-%m-%d") if hasattr(when_, "strftime") else str(when_ or "")
        lines.append(f"{status} {it.get('label', '?')} · {it.get('other', '?')} — {when_}")
    await send(user, "gift_hist_title", view=view, items="\n".join(lines),
               keyboard=kb(*gift_history_rows(user, direction, page, total)))


def gift_history_rows(user, direction: str, page: int, total: int) -> list:
    per = 8   # gifts.history default page size
    rows = []
    nav = []
    if page > 0:
        nav.append(btn(tr(user.language, "btn_prev"), f"ghist:{direction}:{page - 1}"))
    if (page + 1) * per < total:
        nav.append(btn(tr(user.language, "btn_next_page"), f"ghist:{direction}:{page + 1}"))
    if nav:
        rows.append(nav)
    other = "sent" if direction == "received" else "received"
    rows.append([btn(("📤 " if other == "sent" else "🎁 ") + tr(
        user.language, "gift_hist_sent" if other == "sent" else "gift_hist_received"),
        f"ghist:{other}:0")])
    rows.append([btn(tr(user.language, "btn_back"), "back_profile")])
    return rows


async def emoji_sets_menu(user: User) -> None:
    """Spec §26: permanent name-emoji sets (ownership ≠ active selection)."""
    from . import emoji_sets as _emos
    lang = user.language
    async with session_scope() as s:
        prof = await s.get(db_profile_model(), user.id)
        active = (prof.name_emoji if prof else "") or ""
        owned = await _emos.owned_sets(s, user.id)
        prices = await _emos.price(s, user)
    rows = []
    for key, (emoji, fa, en, ru) in _emos.SETS.items():
        label = f"{emoji} {_emos.set_name(user, key)}"
        if key == active:
            label += " ✅"
        elif key in owned:
            label += " ✔"
        else:
            cost = (f"⭐{prices['amount']}" if prices["currency"] == "XTR"
                    else f"{prices['amount'] // 10:,} Toman".replace(",", "٬"))
            label += f" · {cost}"
        rows.append([btn(label, f"emsetpick:{key}")])
    if active:
        rows.append([btn(tr(lang, "btn_emoji_none"), "emsetpick:none")])
    rows.append([btn(tr(lang, "btn_back"), "back_profile")])
    await send(user, "emoji_sets_title", keyboard=kb(*rows))


async def emoji_set_pick(user: User, key: str) -> None:
    from . import emoji_sets as _emos
    if key == "none":
        async with session_scope() as s:
            await _emos.select_set(s, user, "")
        await send(user, "emoji_set_cleared")
        await show_profile(user)
        return
    async with session_scope() as s:
        owned = await _emos.owned_sets(s, user.id)
    if key in owned:
        async with session_scope() as s:
            await _emos.select_set(s, user, key)
        await send(user, "emoji_set_selected", emoji=_emos.SETS[key][0])
        await show_profile(user)
        return
    # Purchase with real money (1 Star / 1,000 Toman by default).
    adp = adapter(user.platform)
    async with session_scope() as s:
        u = await s.get(User, user.id)
        try:
            invoice_payload = await _emos.create_order(s, u, key)
        except _emos.EmojiError:
            await send(user, "invalid_input")
            return
        price = await _emos.price(s, u)
    if not adp:
        return
    try:
        await adp.send_invoice(user.platform_user_id,
            title=f"{_emos.set_name(user, key)} 🌿",
            description=tr(user.language, "emoji_invoice_desc"),
            payload=invoice_payload, prices=[{"label": _emos.set_name(user, key),
                                              "amount": price["amount"]}],
            currency=price["currency"])
    except PlatformError:
        log.exception("emoji invoice failed")


async def privacy_guide(user: User) -> None:
    """Spec §27: accurate guide mirroring the ACTUAL data model + the
    coin-gifts display toggle."""
    lang = user.language
    async with session_scope() as s:
        prof = await s.get(db_profile_model(), user.id)
        show_coins = prof.show_coin_gifts if prof else True
    rows = [
        [btn((tr(lang, "btn_hide_coin_gifts") if show_coins else
              tr(lang, "btn_show_coin_gifts")),
             "privacycoins")],
        [btn(tr(lang, "btn_back"), "back_profile")],
    ]
    await send(user, "privacy_guide_text",
               state=("🟢 " + tr(lang, "privacy_on")) if show_coins
               else ("🔴 " + tr(lang, "privacy_off")),
               keyboard=kb(*rows))


async def privacy_toggle_coins(user: User) -> None:
    async with session_scope() as s:
        prof = await s.get(db_profile_model(), user.id)
        if prof is None:
            prof = db_profile_model()(user_id=user.id)
            s.add(prof)
            await s.flush()
        prof.show_coin_gifts = not bool(prof.show_coin_gifts)
    await privacy_guide(user)


async def notify_prefs_menu(user: User) -> None:
    """Spec §28: four persistent notification preferences."""
    lang = user.language
    async with session_scope() as s:
        prof = await s.get(db_profile_model(), user.id)
        if prof is None:
            prof = db_profile_model()(user_id=user.id)
            s.add(prof)
            await s.flush()
        prefs = {"games": prof.notify_games, "friends": prof.notify_friends,
                 "gifts": prof.notify_gifts, "anon": prof.notify_anon}
    rows = []
    labels = {"games": "notify_games", "friends": "notify_friends",
              "gifts": "notify_gifts", "anon": "notify_anon"}
    for key, label_key in labels.items():
        mark = "🟢" if prefs[key] else "🔴"
        rows.append([btn(f"{mark} {tr(lang, label_key)}", f"notifytog:{key}")])
    rows.append([btn(tr(lang, "btn_back"), "back_profile")])
    await send(user, "notify_prefs_title", keyboard=kb(*rows))


async def notify_toggle(user: User, key: str) -> None:
    col = {"games": "notify_games", "friends": "notify_friends",
           "gifts": "notify_gifts", "anon": "notify_anon"}.get(key)
    if not col:
        return
    async with session_scope() as s:
        prof = await s.get(db_profile_model(), user.id)
        if prof is None:
            prof = db_profile_model()(user_id=user.id)
            s.add(prof)
            await s.flush()
        setattr(prof, col, not bool(getattr(prof, col)))
    await notify_prefs_menu(user)


async def notify_allowed(session, user_id: int, category: str) -> bool:
    """Delivery gate for optional notifications (spec §28)."""
    prof = await session.get(db_profile_model(), user_id)
    if prof is None:
        return True
    col = {"games": "notify_games", "friends": "notify_friends",
           "gifts": "notify_gifts", "anon": "notify_anon"}.get(category)
    return bool(getattr(prof, col)) if col else True


# ------------------------- birthdate registration (v2.2, item 4) ----
def _months_for(lang: str, calendar: str):
    if calendar == "jalali":
        return JALALI_MONTHS
    return GREGORIAN_MONTHS.get(lang) or GREGORIAN_MONTHS["en"]


BIRTH_PAGE_SIZE = 10  # selectable years per inline page


def _birth_year_range(calendar: str) -> tuple[int, int]:
    """(oldest, youngest) selectable birth years — age range 13..60."""
    import datetime as _dt
    today = _dt.date.today()
    if calendar == "jalali":
        jy, _jm, _jd = service.gregorian_to_jalali(today.year, today.month, today.day)
        return jy - 60, jy - 13
    return today.year - 60, today.year - 13


async def begin_birthdate(user: User, calendar: str = "") -> None:
    """v2.2 (item 4): registration collects birthdate year -> month -> day with
    inline buttons, then asks the user to confirm the computed age."""
    state = user.state or {}
    cal = calendar or state.get("calendar") or \
        ("jalali" if user.language == "fa" else "gregorian")
    async with session_scope() as s:
        u = await s.get(User, user.id)
        u.state = _st_with_after(u.state, {"step": "birth_year", "calendar": cal, "page": 0})
    # keep the in-memory object in sync: send_birth_year_page reads user.state
    user.state = _st_with_after(user.state, {"step": "birth_year", "calendar": cal, "page": 0})
    await send_birth_year_page(user, 0)


def _year_rows(user: User, calendar: str, page: int) -> list:
    min_y, max_y = _birth_year_range(calendar)
    page = max(0, page)
    newest = max_y - page * BIRTH_PAGE_SIZE
    years = [y for y in range(newest, newest - BIRTH_PAGE_SIZE, -1) if y >= min_y]
    rows = []
    for i in range(0, len(years), 5):
        rows.append([btn(str(y), f"byear_{y}") for y in years[i:i + 5]])
    nav = []
    if newest - BIRTH_PAGE_SIZE >= min_y:
        nav.append(btn(tr(user.language, "birth_year_older"), f"bypage_{page + 1}"))
    if page > 0:
        nav.append(btn(tr(user.language, "birth_year_newer"), f"bypage_{page - 1}"))
    if nav:
        rows.append(nav)
    rows.append([btn(tr(user.language, "btn_back_step"), "bcal_back")])
    return rows


async def send_birth_year_page(user: User, page: int) -> None:
    state = user.state or {}
    calendar = state.get("calendar", "jalali")
    await send(user, "birth_year_q",
               keyboard=_year_rows(user, calendar, max(0, page)))


async def birth_year_chosen(user: User, year: int) -> None:
    state = user.state or {}
    calendar = state.get("calendar", "jalali")
    min_y, max_y = _birth_year_range(calendar)
    if not (min_y <= year <= max_y):
        await send(user, "invalid_input")
        return
    async with session_scope() as s:
        u = await s.get(User, user.id)
        u.state = _st_with_after(u.state, {"step": "birth_month", "calendar": calendar, "year": year})
    months = _months_for(user.language, calendar)
    rows = [[btn(months[i].strip(), f"bmon_{i + 1}"), btn(months[i + 6].strip(), f"bmon_{i + 7}")]
            for i in range(6)]
    rows.append([btn(tr(user.language, "btn_back_step"), "bmon_back")])
    await send(user, "birthday_ask_month", keyboard=rows)


async def birth_month_chosen(user: User, month: int) -> None:
    state = user.state or {}
    calendar = state.get("calendar", "jalali")
    try:
        maxday = service.birthday_month_days(calendar,int(state.get("year") or 0),month)
    except (ValueError, TypeError):
        await send(user,"invalid_input")
        return
    async with session_scope() as s:
        u = await s.get(User, user.id)
        u.state = _st_with_after(u.state, {"step": "birth_day", "calendar": calendar,
                   "year": state.get("year"), "month": month, "maxday": maxday})
    months = _months_for(user.language, calendar)
    rows = []
    for i in range(0, maxday, 6):
        rows.append([btn(str(d), f"bday_{d}") for d in range(i + 1, min(i + 6, maxday) + 1)])
    rows.append([btn(tr(user.language, "btn_back_step"), "bday_back")])
    await send(user, "birthday_ask_day", month=months[month - 1].strip(), maxday=maxday,
               keyboard=rows)


async def birth_day_chosen(user: User, day: int) -> None:
    state = user.state or {}
    calendar = state.get("calendar", "jalali")
    year = state.get("year")
    month = state.get("month", 1)
    try:
        maxday = service.birthday_month_days(calendar,int(year or 0),month)
    except (ValueError, TypeError):
        await send(user,"invalid_input")
        return
    if not year or not (1 <= day <= maxday):
        await send(user, "invalid_input")
        return
    if calendar == "jalali":
        gy, gm, gd = service.jalali_to_gregorian(year, month, day)
    else:
        gy, gm, gd = year, month, day
    age = service.compute_age_from_birthday(gy, gm, gd)
    async with session_scope() as s:
        u = await s.get(User, user.id)
        u.state = _st_with_after(u.state, {"step": "birth_confirm", "calendar": calendar,
                   "year": year, "month": month, "day": day})
    if age < 13:
        # item 4: minimum age is 13 — send the notice and restart the picker
        await send(user, "under_13")
        await begin_birthdate(user, calendar)
        return
    await send(user, "age_confirm_q", age=age, keyboard=kb(
        [btn(tr(user.language, "age_confirm_yes"), "bage_ok")],
        [btn(tr(user.language, "btn_back_step"), "bage_back"),
         btn(tr(user.language, "age_confirm_no"), "bage_redo")]))


async def birth_confirm_ok(user: User) -> None:
    state = user.state or {}
    calendar = state.get("calendar", "jalali")
    year, month, day = state.get("year"), state.get("month", 1), state.get("day")
    if not (year and day):
        await send(user, "invalid_input")
        return
    async with session_scope() as s:
        u = await s.get(User, user.id)
        service.save_birthday(u, calendar, year, month, day)
        eco = await service.get_setting(s, "economy")
        reward = eco.get("birthdayReward", 10)
        if not u.birthday_rewarded:
            u.birthday_rewarded = True
            await service.credit(s, u, reward, "birthday_reward", "پاداش ثبت تاریخ تولد",
                                 idempotency_key=f"bday:{u.id}")
        else:
            reward = 0
        u.state = _st_with_after(u.state, {"step": "gender"})
        user.birth_year, user.birth_month, user.birth_day = \
            u.birth_year, u.birth_month, u.birth_day
        user.birth_calendar, user.age = u.birth_calendar, u.age
        user.state = _st_with_after(user.state, {"step": "gender"})
    await send(user, "birthday_saved", coins=reward or eco.get("birthdayReward", 10))
    await send(user, "ask_gender", keyboard=kb(
        [btn(tr(user.language, "girl"), "reg_female"),
         btn(tr(user.language, "boy"), "reg_male")]))


async def birth_redo(user: User) -> None:
    """User rejected the computed age — restart the birthdate picker."""
    async with session_scope() as s:
        u = await s.get(User, user.id)
        state = u.state or {}
        u.state = _st_with_after(u.state, {"step": "birth_year", "calendar": state.get("calendar", "jalali"), "page": 0})
    user.state = _st_with_after(user.state, {"step": "birth_year", "calendar": (user.state or {}).get("calendar", "jalali"),
                  "page": 0})
    await send_birth_year_page(user, 0)


async def resend_birth_intro(user: User) -> None:
    """Back-step target from the year page: re-ask the calendar choice."""
    calendar = (user.state or {}).get("calendar", "jalali")
    async with session_scope() as s:
        u = await s.get(User, user.id)
        u.state = _st_with_after(u.state, {"step": "birth_calendar", "calendar": calendar})
    user.state = _st_with_after(user.state, {"step": "birth_calendar", "calendar": calendar})
    await send(user, "birth_intro", keyboard=kb(
        [btn(tr(user.language, "birth_jalali"), "bcal_jalali"),
         btn(tr(user.language, "birth_gregorian"), "bcal_gregorian")],
        [btn(tr(user.language, "btn_back_step"), "back_name")]))


async def resend_birth_year_page(user: User) -> None:
    """Back-step target from the month page: re-show the year page."""
    state = user.state or {}
    calendar = state.get("calendar", "jalali")
    page = int(state.get("page") or 0)
    async with session_scope() as s:
        u = await s.get(User, user.id)
        u.state = _st_with_after(u.state, {"step": "birth_year", "calendar": calendar, "page": page})
    user.state = _st_with_after(user.state, {"step": "birth_year", "calendar": calendar, "page": page})
    await send_birth_year_page(user, page)


async def resend_birth_month_page(user: User) -> None:
    """Back-step target from the day page: re-show the month page."""
    state = user.state or {}
    calendar = state.get("calendar", "jalali")
    async with session_scope() as s:
        u = await s.get(User, user.id)
        u.state = _st_with_after(u.state, {"step": "birth_month", "calendar": calendar,
                   "year": state.get("year"), "page": state.get("page", 0)})
    user.state = _st_with_after(user.state, {"step": "birth_month", "calendar": calendar,
                  "year": state.get("year"), "page": state.get("page", 0)})
    months = _months_for(user.language, calendar)
    rows = [[btn(months[i].strip(), f"bmon_{i + 1}"), btn(months[i + 6].strip(), f"bmon_{i + 7}")]
            for i in range(6)]
    rows.append([btn(tr(user.language, "btn_back_step"), "bmon_back")])
    await send(user, "birthday_ask_month", keyboard=rows)


async def resend_birth_day_page(user: User) -> None:
    """Back-step target from the age-confirm page: re-show the day page."""
    state = user.state or {}
    calendar = state.get("calendar", "jalali")
    month = int(state.get("month") or 1)
    maxday = int(state.get("maxday") or (31 if calendar == "gregorian" else 31))
    async with session_scope() as s:
        u = await s.get(User, user.id)
        u.state = _st_with_after(u.state, {"step": "birth_day", "calendar": calendar, "year": state.get("year"),
                   "month": month, "maxday": maxday, "page": state.get("page", 0)})
    user.state = _st_with_after(user.state, {"step": "birth_day", "calendar": calendar, "year": state.get("year"),
                  "month": month, "maxday": maxday, "page": state.get("page", 0)})
    months = _months_for(user.language, calendar)
    rows = []
    for i in range(0, maxday, 6):
        rows.append([btn(str(d), f"bday_{d}") for d in range(i + 1, min(i + 6, maxday) + 1)])
    rows.append([btn(tr(user.language, "btn_back_step"), "bday_back")])
    await send(user, "birthday_ask_day", month=months[month - 1].strip(), maxday=maxday,
               keyboard=rows)


# --------------------------------------------------------- name/age edit ----
async def start_edit_name(user: User) -> None:
    async with session_scope() as s:
        eco = await service.get_setting(s, "economy")
        u = await s.get(User, user.id)
        u.state = _st_with_after(u.state, {"step": "edit_name"})
        cost = await service.fee_policy.fee_amount(s, u.id,
            eco.get("nameChangeCost", NAME_AGE_CHANGE_COST), "name_change")
    await send(user, "ask_new_name", cost=cost, keyboard=back_kb(user.language))


async def start_edit_age(user: User) -> None:
    async with session_scope() as s:
        eco = await service.get_setting(s, "economy")
        u = await s.get(User, user.id)
        u.state = _st_with_after(u.state, {"step": "edit_age"})
        cost = await service.fee_policy.fee_amount(s, u.id,
            eco.get("ageChangeCost", NAME_AGE_CHANGE_COST), "age_change")
    await send(user, "ask_new_age", cost=cost, keyboard=back_kb(user.language))


async def apply_edit_name(user: User, name: str) -> None:
    if not (3 <= len(name.strip()) <= 20):
        await send(user, "invalid_input")
        return
    # v2.2 (item 1): display names must not contain offensive vocabulary
    if not check_display_name(name).ok:
        await send(user, "name_rejected")
        return
    async with session_scope() as s:
        u = await s.get(User, user.id)
        eco = await service.get_setting(s, "economy")
        cost = eco.get("nameChangeCost", NAME_AGE_CHANGE_COST)
        txn = await service.debit(s, u, cost, "name_change", "هزینه تغییر نام",
                                  idempotency_key=f"namechg:{u.id}:{secrets.token_hex(8)}")
        if txn is None:
            await send(u, "no_coins", keyboard=back_kb(u.language))
            return
        cost = max(0, -txn.amount)
        u.display_name = name.strip()
        u.state = None
    await send(user, "name_age_changed", cost=cost)
    await show_profile(user)


async def apply_edit_age(user: User, age: int) -> None:
    if not (13 <= age <= 60):
        await send(user, "invalid_input")
        return
    async with session_scope() as s:
        u = await s.get(User, user.id)
        eco = await service.get_setting(s, "economy")
        cost = eco.get("ageChangeCost", NAME_AGE_CHANGE_COST)
        txn = await service.debit(s, u, cost, "age_change", "هزینه تغییر سن",
                                  idempotency_key=f"agechg:{u.id}:{secrets.token_hex(8)}")
        if txn is None:
            await send(u, "no_coins", keyboard=back_kb(u.language))
            return
        cost = max(0, -txn.amount)
        u.age = age
        u.state = None
        # v2.4: no queue re-join needed — matching no longer separates age groups
    await send(user, "name_age_changed", cost=cost)
    await show_profile(user)


async def show_referral(user: User) -> None:
    """v2.2 (item 6): BOTH invite links are shown. v2.4: bigger reward (50),
    top-inviter leaderboard and a one-tap share button."""
    lang = user.language
    async with session_scope() as s:
        eco = await service.get_setting(s, "economy")
        top_rows = (await s.execute(
            select(User).where(User.referral_count > 0, User.status == "active")
            .order_by(User.referral_count.desc()).limit(5))).scalars()
        top = list(top_rows)
    code = user.referral_code
    tg_l, bale_l = tg_link(f"ref_{code}"), bale_link(f"ref_{code}")
    if top:
        medals = ["🥇", "🥈", "🥉", "4️⃣", "5️⃣"]
        lines = [f"{medals[i]} {u.display_name} — {u.referral_count}"
                 for i, u in enumerate(top)]
        top_txt = tr(lang, "referral_top", list="\n".join(lines))
    else:
        top_txt = tr(lang, "referral_top_empty")
    share_url = (f"https://t.me/share/url?url={tg_l}&text=" if user.platform == "telegram"
                 else f"https://ble.ir/{RUNTIME.get('bale_username', 'kchatbot')}?start=ref_{code}")
    kb_rows = [[{"text": tr(lang, "btn_share_ref"), "url": share_url}]]
    kb_rows.extend(copy_link_row(user, tg_l, "btn_copy_link_telegram"))
    kb_rows.extend(copy_link_row(user, bale_l, "btn_copy_link_bale"))
    await send(user, "referral_info", tg_link=tg_l, bale_link=bale_l,
               coins=eco["referralRewardPerParty"], top=top_txt, keyboard=kb(*kb_rows))
    # v2.10: link counter (everyone who came / completed signup / rewarded)
    # plus the lifetime purchase-commission summary.
    from . import ref_wallet
    stats, stats_rows = await ref_wallet.stats_text(user)
    adp = adapter(user.platform)
    if adp:
        try:
            await adp.send_message(user.platform_user_id, stats,
                                   keyboard=stats_rows + kb_rows + back_kb(lang))
        except PlatformError as exc:
            log.warning("referral stats send failed: %s", exc)


async def show_wallet(user: User) -> None:
    """Spec §21: unified wallet landing — coins and Toman are kept SEPARATE
    (they never merge into one balance), both visible on one page."""
    lang = user.language
    async with session_scope() as s:
        u = await s.get(User, user.id)
        coins = u.coin_balance
        toman = int(u.ref_balance or 0)
    rows = [
        [btn(tr(lang, "btn_store"), "m:coins"), btn("🎟 کد هدیه", "m:promo")],
        [btn("🪙 " + tr(lang, "btn_wallet_history"), "wallet_hist")],
        [btn("💵 " + tr(lang, "btn_ref_toman"), "rw:balance"),
         btn("📈 " + tr(lang, "btn_myref"), "referral")],
        [btn("💳 " + tr(lang, "btn_payments"), "wallet_pay")],
    ]
    await send(user, "wallet_title_v2", coins=coins, toman=toman,
               keyboard=back_kb(lang, rows))


async def wallet_history(user: User, page: int = 0) -> None:
    """Coin transaction history (recent entries, newest first)."""
    from .db import CoinTransaction
    lang = user.language
    per = 8
    async with session_scope() as s:
        rows = list((await s.execute(select(CoinTransaction)
            .where(CoinTransaction.user_id == user.id)
            .order_by(CoinTransaction.id.desc()).offset(page * per).limit(per))).scalars())
    if not rows:
        await send(user, "wallet_hist_empty",
                   keyboard=back_kb(lang, [[btn(tr(lang, "btn_back_wallet"), "wallet")]]))
        return
    lines = []
    for t in rows:
        sign = "+" if t.amount >= 0 else "−"
        lines.append(f"{sign}{abs(t.amount)} 🪙 — {t.reason or t.type}")
    more = []
    if len(rows) == per:
        more.append(btn(tr(lang, "btn_next_page"), f"whist_{page + 1}"))
    if page:
        more.append(btn(tr(lang, "btn_prev"), f"whist_{max(0, page - 1)}"))
    more.append(btn(tr(lang, "btn_back_wallet"), "wallet"))
    await send(user, "wallet_hist_title", items="\n".join(lines),
               keyboard=back_kb(lang, [more] if more else None))


async def wallet_payments(user: User, page: int = 0) -> None:
    """Payment details (spec §21): real-money Payments, currencies separate."""
    from .db import Payment
    lang = user.language
    per = 6
    async with session_scope() as s:
        rows = list((await s.execute(select(Payment)
            .where(Payment.user_id == user.id, Payment.status == "succeeded")
            .order_by(Payment.id.desc()).offset(page * per).limit(per))).scalars())
    if not rows:
        await send(user, "payments_empty",
                   keyboard=back_kb(lang, [[btn(tr(lang, "btn_back_wallet"), "wallet")]]))
        return
    lines = []
    for pay in rows:
        money = (f"{pay.amount:,} Toman".replace(",", "٬") if pay.currency == "IRR"
                 else f"⭐ {pay.amount} Stars")
        lines.append(f"{pay.package_id} — {money}")
    rows_kb = [[btn(tr(lang, "btn_back_wallet"), "wallet")]]
    await send(user, "payments_title", items="\n".join(lines),
               keyboard=back_kb(lang, rows_kb))


async def show_store(user: User) -> None:
    from .shop_bot import home
    async with session_scope() as s:
        (await s.get(User,user.id)).state=None
    await home(user)


async def show_coin_store(user: User) -> None:
    """v2.2: coin purchase packages + custom amount (inside the wallet menu).
    v2.4.4: package prices are ALWAYS derived from the store rate
    (store.tomanPerCoin / store.coinsPerStar) so a rate change applies to
    every package automatically — per-row prices are legacy/history only."""
    rows = []
    async with session_scope() as s:
        pkgs = (await s.execute(select(StorePackage).where(StorePackage.active == True))).scalars()  # noqa
        store_cfg = await service.get_setting(s, "store")
        app_cfg = await service.get_setting(s, "app")
        pay_tg = app_cfg.get("paymentsTelegramEnabled", True) and bool(settings.telegram_bot_token)
        pay_bale = app_cfg.get("paymentsBaleEnabled", False) and bool(settings.bale_provider_token)
        has_any = False
        # v2.7: opened from inside an active chat (e.g. «coins ran out» notice) —
        # the way back is the chat panel, not the home menu.
        live_chat = await service.active_chat_for(s, user.id)
        live_chat_id = live_chat.id if live_chat else None
        from . import xpay
        xpay_ok = user.platform == "telegram" and await xpay.available(s)
    for p in pkgs:
        if user.platform == "telegram" and p.telegram_enabled and pay_tg:
            rows.append([btn(tr(user.language, "pay_stars",
                                stars=service.coins_price_stars(store_cfg, p.coins),
                                coins=p.coins), f"buy_{p.id}")])
            has_any = True
        elif user.platform == "bale" and p.bale_enabled and pay_bale:
            rows.append([btn(tr(user.language, "pay_bale",
                                toman=service.coins_price_toman(store_cfg, p.coins),
                                coins=p.coins), f"buy_{p.id}")])
            has_any = True
    if has_any:
        # v2.2 (item 3): custom amount — the user picks the coin count
        rows.append([btn(tr(user.language, "store_custom"), "custom_coins")])
    if user.platform == "telegram" and xpay_ok:
        # v2.13: pay in Rial through the Bale bot (one-time 10-minute link)
        rows.append([btn(tr(user.language, "btn_xpay"), "xpay_menu", style="success")])
    chat_back_row = [btn(tr(user.language, "btn_chat_back_panel"), "chat_back")]
    if not rows:
        if live_chat_id:
            await send(user, "pay_unavailable", keyboard=[chat_back_row],
                       kind="chat", chat_id=live_chat_id)
        else:
            await send(user, "pay_unavailable", keyboard=back_kb(user.language))
        return
    if live_chat_id:
        rows.append(chat_back_row)
        await send(user, "store_title", keyboard=rows, kind="chat", chat_id=live_chat_id)
        return
    # back goes to the wallet (parent menu in 2.1)
    rows.append([btn("👛 " + tr(user.language, "btn_coins"), "wallet"),
                 btn(tr(user.language, "btn_back"), "back_home")])
    await send(user, "store_title", keyboard=rows)


async def show_xpay_menu(user: User) -> None:
    """v2.13: Telegram user → coin packages priced in Toman, paid in Bale."""
    from . import xpay
    async with session_scope() as s:
        ok = await xpay.available(s)
        pkgs = list((await s.execute(select(StorePackage).where(
            StorePackage.active == True, StorePackage.bale_enabled == True)  # noqa: E712
            .order_by(StorePackage.coins))).scalars())
        store_cfg = await service.get_setting(s, "store")
        live = await service.active_chat_for(s, user.id)
        live_id = live.id if live else None
    if user.platform != "telegram" or not ok:
        await send(user, "pay_unavailable", keyboard=back_kb(user.language))
        return
    rows = [[btn(tr(user.language, "pay_bale", toman=f"{service.coins_price_toman(store_cfg, p.coins):,}",
                    coins=p.coins), f"xpb_{p.id}", style=None)]
            for p in pkgs if p.id != "first_offer"]
    rows.append([btn(tr(user.language, "store_custom"), "xpay_custom", style=None)])
    if live_id:
        rows.append([btn(tr(user.language, "btn_chat_back_panel"), "chat_back")])
        await send(user, "xpay_menu_title", keyboard=rows, kind="chat", chat_id=live_id)
        return
    rows.append([btn(tr(user.language, "btn_back"), "m:coins")])
    await send(user, "xpay_menu_title", keyboard=rows)


async def send_xpay_link(user: User, *, package_id: Optional[str] = None,
                         coins: Optional[int] = None) -> None:
    from . import xpay
    # v2.22: the super admin's Rial top-ups (a package or a custom amount)
    # cost no money too — granted before any one-time link is ever minted, so
    # no CrossPayLink exists to claim or refund.
    async with session_scope() as s:
        u = await s.get(User, user.id)
        grant_coins, grant_pkg = coins, package_id
        if package_id is not None:
            pkg = await s.get(StorePackage, package_id)
            grant_coins = pkg.coins if pkg and pkg.active else None
            grant_pkg = pkg.id if pkg and pkg.active else None
        free = u is not None and grant_coins and await orders.grant_free(
            s, u, grant_coins, package_id=grant_pkg or f"custom:{grant_coins}")
        if free:
            await s.commit()
            await send(u, "free_topup_ok", coins=grant_coins)
            return
    try:
        token, coins, toman = await xpay.create_link(user, package_id=package_id, coins=coins)
    except xpay.XPayError as exc:
        await send(user, {"rate": "xpay_rate", "unavailable": "pay_unavailable",
                          "account": "pay_unavailable", "platform": "pay_unavailable",
                          }.get(exc.code, "xpay_bad_package"),
                   keyboard=back_kb(user.language))
        return
    url = bale_link("xp" + token)
    await send(user, "xpay_link_ready", coins=coins, toman=f"{toman:,}",
               keyboard=[[{"text": tr(user.language, "btn_xpay_open"), "url": url}]] + copy_link_row(user, url) + [
                         [btn(tr(user.language, "btn_xpay_new"), "xpay_menu", style=None)]])


async def start_custom_coins(user: User, rial: bool = False) -> None:
    """v2.2 (item 3): ask for the desired coin count."""
    async with session_scope() as s:
        store_cfg = await service.get_setting(s, "store")
        u = await s.get(User, user.id)
        u.state = _st_with_after(u.state, {"step": "custom_coins", **({"rial": 1} if rial else {})})
    await send(user, "store_custom_ask",
               min=store_cfg.get("customMinCoins", 10),
               max=store_cfg.get("customMaxCoins", 5000),
               toman=f"{store_cfg.get('tomanPerCoin', 500):,}".replace(",", "٬"),
               cps=store_cfg.get("coinsPerStar", 20),
               keyboard=back_kb(user.language))


async def start_custom_invoice(user: User, coins: int) -> None:
    """v2.2 (item 3): price the custom amount with the configured rates and
    send the invoice. Example: 50 coins -> 25,000 Toman on Bale."""
    adp = adapter(user.platform)
    if not adp:
        return
    async with session_scope() as s:
        u = await s.get(User, user.id)
        store_cfg = await service.get_setting(s, "store")
        app_cfg = await service.get_setting(s, "app")
        pay_tg = app_cfg.get("paymentsTelegramEnabled", True) and bool(settings.telegram_bot_token)
        pay_bale = app_cfg.get("paymentsBaleEnabled", False) and bool(settings.bale_provider_token)
        u.state = None  # v2.8: never leave the user stuck in the amount step
        # v2.22: the super admin's custom top-ups cost no money. Decided here,
        # before the payment-capability gates — those only exist for invoices.
        if store_cfg.get("customMinCoins", 10) <= coins <= store_cfg.get("customMaxCoins", 5000):
            free = await orders.grant_free(s, u, coins, package_id=f"custom:{coins}")
            if free:
                await s.commit()
                await send(u, "free_topup_ok", coins=coins)
                return
        if (user.platform == "telegram" and not pay_tg) or (user.platform == "bale" and not pay_bale):
            live = await service.active_chat_for(s, u.id)
            await s.commit()
            if live:
                await send(u, "pay_unavailable", kind="chat", chat_id=live.id,
                           keyboard=[[btn(tr(u.language, "btn_chat_back_panel"), "chat_back")]])
            else:
                await send(u, "pay_unavailable", keyboard=back_kb(u.language))
            return
        if not store_cfg.get("customMinCoins", 10) <= coins <= store_cfg.get("customMaxCoins", 5000):
            return
        amount = service.coins_price_stars(store_cfg, coins) if u.platform == "telegram" else service.coins_price_toman(store_cfg, coins) * 10
        payload = await orders.create(s, u, coins, amount)
        await s.commit()
        title = tr(u.language, "custom_invoice_title", coins=coins)
        desc = tr(u.language, "invoice_desc")
        try:
            if u.platform == "telegram":
                stars = service.coins_price_stars(store_cfg, coins)
                await adp.send_invoice(u.platform_user_id, title, desc, payload,
                                       [{"label": f"{coins} coins", "amount": stars}])
            else:
                toman = service.coins_price_toman(store_cfg, coins)
                await adp.send_invoice(u.platform_user_id, title, desc, payload,
                                       [{"label": f"{coins} coins", "amount": toman * 10}])
        except UnsupportedMethod as exc:
            await send(u, "pay_unavailable")
            log.info("custom invoice unavailable: %s", exc)
        except PlatformError as exc:
            log.warning("custom invoice failed: %s", exc)


# --------------------------------------------------------------- payments ----
async def start_purchase(user: User, package_id: str) -> None:
    adp = adapter(user.platform)
    if not adp:
        return
    async with session_scope() as s:
        pkg = await s.get(StorePackage, package_id)
        u = await s.get(User, user.id)
        if not pkg or not pkg.active:
            return
        # v2.22: the super admin's OWN coin packages cost no money. The gate is
        # re-derived server-side inside `grant_free`; everybody else falls
        # through to the normal priced invoice below.
        free = await orders.grant_free(s, u, pkg.coins, package_id=pkg.id)
        if free:
            await s.commit()
            await send(u, "free_topup_ok", coins=pkg.coins)
            return
        # v2.4.4: price is computed from the store rate so the configured
        # Toman/coin (and coins-per-Star) rate applies to ALL packages.
        store_cfg = await service.get_setting(s, "store")
        amount = service.coins_price_stars(store_cfg, pkg.coins) if u.platform == "telegram" else service.coins_price_toman(store_cfg, pkg.coins) * 10
        payload = await orders.create(s, u, pkg.coins, amount, package_id=pkg.id)
        await s.commit()
        try:
            if u.platform == "telegram":
                await adp.send_invoice(u.platform_user_id, f"🪙 {pkg.coins} سکه هم‌چت",
                                       "خرید سکه برای چت ناشناس هم‌چت", payload,
                                       [{"label": f"{pkg.coins} coins",
                                         "amount": service.coins_price_stars(store_cfg, pkg.coins)}])
            else:
                toman = service.coins_price_toman(store_cfg, pkg.coins)
                await adp.send_invoice(u.platform_user_id, f"🪙 {pkg.coins} سکه هم‌چت",
                                       "خرید سکه برای چت ناشناس هم‌چت", payload,
                                       [{"label": f"{pkg.coins} coins", "amount": toman * 10}])
        except UnsupportedMethod as exc:
            await send(u, "pay_unavailable")
            log.info("invoice unavailable: %s", exc)
        except PlatformError as exc:
            log.warning("invoice failed: %s", exc)


async def handle_pre_checkout(platform: str, query: dict) -> None:
    adp = adapter(platform)
    if not adp:
        return
    async with session_scope() as s:
        ok = await orders.find(s, platform, query) is not None
    await adp.call("answerPreCheckoutQuery", {
        "pre_checkout_query_id": query["id"], "ok": ok,
        **({} if ok else {"error_message": "سفارش معتبر نیست یا منقضی شده؛ فاکتور جدید بگیرید."})})


async def handle_successful_payment(platform: str, msg: dict) -> None:
    result = await orders.settle(platform, msg)
    if result:
        target, coins = result
        await send(target, "pay_ok", coins=coins)
        payer_pid = str((msg.get("from") or {}).get("id", ""))
        if target.platform != platform or target.platform_user_id != payer_pid:
            async with session_scope() as s:
                payer = (await s.execute(select(User).where(
                    User.platform == platform, User.platform_user_id == payer_pid))).scalar_one_or_none()
            if payer is not None and target.platform != platform:
                await send(payer, "xpay_paid_payer", coins=coins)
        try:
            from . import ref_wallet
            sp = msg.get("successful_payment") or {}
            await ref_wallet.notify_commission(
                sp.get("telegram_payment_charge_id") or sp.get("provider_payment_charge_id"))
        except Exception:  # noqa: BLE001 — a notice must never fail settlement
            log.exception("referral commission notice failed")


# ------------------------------------------------- v2.21 file_id lookup ----
def _human_size(n: int) -> str:
    n = int(n or 0)
    if n >= 1024 * 1024:
        return f"{n / (1024 * 1024):.1f} MB"
    if n >= 1024:
        return f"{n / 1024:.1f} KB"
    return f"{n} B"


async def send_file_lookup(user: User, raw: str) -> bool:
    """v2.21: resolve a pasted ``file_id`` and send the actual content back.

    The web panel now prints the FULL file_id of every stored photo / video /
    voice (it used to be cut at 24 characters, which made it useless). The
    super admin copies it out of the panel and pastes it here; the bot answers
    with a one-line description plus the file itself.

    Nothing is persisted: one ``getFile`` per platform tried, a bounded
    download only when the id belongs to the OTHER platform (a file_id is
    meaningless to the other bot), then the send. Returns False only when no
    bot recognizes the id — the caller decides how to say so.
    """
    from .broadcast_media import TYPE_LABELS
    from .media_inspect import SEND_KINDS, kind_for

    file_id = (raw or "").strip()
    if not file_id:
        return False
    dst = adapter(user.platform)
    if dst is None:
        return False
    src = None
    info: dict = {}
    for plat in (user.platform, "telegram", "bale"):
        adp = adapter(plat)
        if adp is None:
            continue
        try:
            res = await adp.get_file(file_id)
        except PlatformError:
            continue
        if isinstance(res, dict) and res.get("file_path"):
            src, info = adp, res
            break
    if src is None:
        return False

    path = str(info.get("file_path") or "")
    kind = kind_for(path)
    filename = path.rsplit("/", 1)[-1] or "file"
    label = PLATFORM_LABEL.get(user.platform, {}).get(user.language) \
        or PLATFORM_LABEL.get(user.platform, {}).get("fa") or user.platform
    try:
        await send(user, "file_lookup_found", kind=TYPE_LABELS.get(kind, kind),
                   platform=label, size=_human_size(int(info.get("file_size") or 0)),
                   file_id=file_id)
    except Exception:                      # a notice must never abort the lookup
        log.exception("file lookup header failed for user %s", user.id)

    target = user.platform_user_id
    kinds = SEND_KINDS.get(kind, ("document",))
    delivered = False
    if src is dst:
        # Same platform: the file_id is directly reusable — no download at all.
        for k in kinds:
            try:
                await dst.send_media(target, k, file_id=file_id)
                delivered = True
                break
            except PlatformError:
                continue
            except Exception:
                log.exception("file lookup send failed (%s) for user %s", k, user.id)
                break
    if not delivered:
        # Other platform (or the API refused the id) — download ONCE, upload.
        data = None
        try:
            data, _ = await src.fetch_file(file_id, settings.cross_media_max_bytes)
        except Exception as exc:
            log.warning("file lookup download failed for user %s: %r", user.id, exc)
        if data is not None:
            for k in kinds:
                try:
                    await dst.send_media(target, k, bytes_data=data, filename=filename)
                    delivered = True
                    break
                except PlatformError:
                    continue
                except Exception:
                    log.exception("file lookup upload failed (%s) for user %s", k, user.id)
                    break
    if not delivered:
        try:
            await send(user, "file_lookup_failed")
        except Exception:
            log.exception("file lookup failure notice failed for user %s", user.id)
    return True


# ------------------------------------------------------------ text/media ----
async def handle_message(platform: str, msg: dict) -> None:
    adp = adapter(platform)
    from_u = msg.get("from", {})
    text = msg.get("text") or msg.get("caption") or ""
    if not from_u.get("id") or (msg.get("chat") or {}).get("type", "private") != "private":
        return
    async with session_scope() as s:
        res = await s.execute(select(User).where(
            User.platform == platform, User.platform_user_id == str(from_u["id"])))
        user = res.scalar_one_or_none()
        if user is None:
            user = User(platform=platform, platform_user_id=str(from_u["id"]),
                        display_name=(from_u.get("first_name") or "User")[:20], age=0,
                        gender="male", username=from_u.get("username"))
            s.add(user)
            await s.flush()
        _touch_seen(user)
        if from_u.get("username") and from_u["username"] != user.username:
            user.username = from_u["username"]
        # v2.4: a blocked-bot user who messages again returns to the active population
        if user.bot_blocked:
            await growth.restore_from_blocklist(user.id)
            user.bot_blocked = False

        # --- registration FSM ---
        state = user.state or {}
        step = state.get("step")

        # --- v2.20: an armed bot-admin input step is handled FIRST ---------
        # The broadcast text, store rate, ticket reply … step used to run AFTER
        # the two guards below, and both could swallow it silently:
        #   * the reply-keyboard intercept fired when the admin's text equaled
        #     a button label («👤 پروفایل من» …): the step was wiped and the
        #     label ran as a button instead — no broadcast, no explanation;
        #   * inside an active chat `chat_input_decision` could return
        #     "stale" (state older than the chat) which cleared the step with
        #     NO reply at all, and the text was then relayed to the partner.
        # `admin_text_flow` returns False for senders without a role (a
        # leftover adm_* state on a demoted/plain account), so those fall
        # through to the ordinary path below — the v2.8 «a stale input state
        # never hijacks a chat» contract is unchanged for everyone else.
        # Commands keep their priority: /help during a step still shows help.
        if (step and str(step).startswith("adm")
                and (not text.startswith("/") or text.strip().lower() == "/cancel")):
            from .bot_admin import admin_step_failed, admin_text_flow
            uid, uplat, upid = user.id, user.platform, user.platform_user_id
            try:
                if await admin_text_flow(user, text, msg):
                    await s.commit()
                    return
            except Exception:
                # v2.20: an exception here used to escape into the inbox,
                # which re-queues the row with an exponential backoff. Because
                # one actor's updates are claimed in order, EVERY later press
                # of that admin then waited behind it — «the bot hangs and
                # answers nobody» while the rest of the bot kept working.
                # Recover in-process instead: log, roll back, disarm the step
                # and tell the admin, so their stream keeps flowing.
                log.exception("admin text step %s crashed (user %s %s:%s)",
                              step, uid, uplat, upid)
                try:
                    await s.rollback()
                except Exception:
                    log.exception("rollback after admin step crash failed")
                await admin_step_failed(uid, uplat, upid, f"step={step}")
                return

        # --- v2.21: super-admin file_id lookup ---------------------------
        # The web panel prints the FULL file_id of every stored photo/video/
        # voice; pasting it here resolves it and the bot sends the content
        # back. Three hard gates: no input step is armed (a half-finished
        # flow owns its own text), the text is a bare file_id-shaped token
        # (never prose, never a command), and the sender is a configured
        # super admin. Everything else falls through untouched — and a failed
        # lookup answers «not valid» instead of silently swallowing the line.
        if text and not step and not text.startswith("/") and looks_like_file_id(text):
            from . import fee_policy as _fee_policy
            if await _fee_policy.is_superadmin(s, user.id):
                try:
                    handled = await send_file_lookup(user, text)
                except Exception:            # never leak into the inbox path
                    log.exception("file_id lookup crashed for user %s", user.id)
                    handled = False
                if not handled:
                    try:
                        await send(user, "file_lookup_failed")
                    except Exception:
                        log.exception("file lookup notice failed for user %s", user.id)
                await s.commit()
                return

        # --- v2.11: normal-keyboard buttons ---
        # A tap on a bottom-of-screen button arrives as plain text. It is a
        # command for the bot — never relayed to the partner, never stored as
        # a name/bio/amount — and it abandons any half-finished input step.
        from . import keyboards
        rk_action = keyboards.action_for(msg.get("text") or "") if not _is_forward(msg) else None
        if (rk_action and user.status == "active" and user.accepted_rules_at
                and not needs_registration(user)):
            if user.state:
                user.state = None
            await s.commit()
            await dispatch_keyboard_action(platform, user, from_u, rk_action)
            return

        # v2.8: chat messages always win over a forgotten/unfitting input step
        if (step and user.status == "active" and not needs_registration(user)
                and (not text.startswith("/") or text.strip().lower() == "/cancel")):
            with s.no_autoflush:  # don't take the SQLite write lock before nested flows run
                live_chat = await service.active_chat_for(s, user.id)
            if live_chat is not None:
                decision = chat_input_decision(state, live_chat, text, msg)
                if decision == "process" and await _conversation_moved_on(s, live_chat, user, state):
                    decision = "close"
                if decision == "cancel":
                    user.state = None
                    live_id = live_chat.id
                    await s.commit()
                    await send_controls(user, live_id, text=tr(user.language, "chat_flow_cancelled"))
                    return
                if decision in ("stale", "close"):
                    log.info("in-chat input step %s dropped (%s) for user %s", step, decision, user.id)
                    user.state = None
                    state, step = {}, None
                    if decision == "close":
                        await send(user, "chat_input_closed")
        if step in {"birth_year", "birth_month", "birth_day", "edit_age", "custom_coins"}:
            text = text.translate(str.maketrans("۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩", "01234567890123456789"))
        if step == "m_promo" and (not text.startswith("/") or text.strip().lower()=="/cancel"):
            if needs_registration(user) or user.status != "active":
                return
            if (await service.get_setting(s,"app")).get("maintenanceMode") and not await _is_admin(user):
                await send(user,"maintenance")
                return
            await s.commit()
            from .shop_bot import text_flow
            await text_flow(user,text)
            return
        if text.startswith("/"):
            if step=="m_promo": user.state=None
            cmd, _, args = text.partition(" ")
            low_cmd = cmd.split("@")[0].lower()
            # v2.8: a command always abandons a pending (post-signup) text step.
            # /skip and /cancel used to fall through to the main menu while the
            # step stayed armed, so the next random text became the bio/name.
            if (step and not needs_registration(user) and not str(step).startswith("adm")
                    and step in TEXT_ENTRY_STEPS | {"m_promo"}):
                user.state = None
                if low_cmd in ("/skip", "/cancel"):
                    await s.commit()
                    if low_cmd == "/skip" and step in ("bio", "photo"):
                        await show_profile(user)
                    else:
                        await send(user, "flow_cancelled")
                        await main_menu(user)
                    return
            await s.commit()
            # v2.3.4: unfinished signups may only use the harmless commands —
            # /search, /profile, /store … used to bypass the whole signup.
            if (needs_registration(user) and cmd.split("@")[0].lower()
                    not in ("/start", "/help", "/language")):
                if low_cmd == "/skip" and step == "photo":
                    # v2.19: /skip also works on the signup photo step
                    await start_birth_step(user)
                else:
                    await resume_registration(user)
                await s.commit()
                return
            await handle_command(user, cmd, args.strip())
            return
        # v2.5 UX: every text-entry step can be abandoned with «لغو» / cancel.
        # (v2.20: bot-admin steps were already handled at the top of this
        # function — see the `adm` block above.)
        if step in TEXT_ENTRY_STEPS and text.strip().lower() in CANCEL_WORDS:
            user.state = None
            await s.commit()
            await send(user, "flow_cancelled")
            await main_menu(user)
            return
        # --- owner forwards a backup file during restore wait-state ---
        doc = msg.get("document")
        if doc:
            from .bot_admin import RESTORE_WAIT, admin_document, cleanup_restore_wait
            cleanup_restore_wait()
            if f"{user.platform}:{user.platform_user_id}" in RESTORE_WAIT:
                try:
                    data = await adp.download_file(doc["file_id"], min(settings.restore_max_bytes,settings.cross_media_max_bytes))
                    if await admin_document(user, data,
                                            caption=msg.get("caption") or "",
                                            filename=doc.get("file_name") or ""):
                        return
                except Exception:
                    log.exception("restore upload download failed")
        # --- profile photo upload step ---
        if step == "photo":
            if not msg.get("photo"):
                # v2.8: text/stickers here used to answer «profile updated»
                # although nothing changed — ask again (لغو / /skip still work).
                # v2.19: inside the signup the dedicated prompt (with the
                # inappropriate-photo ban warning) is repeated instead.
                await send(user, "ask_photo_reg" if needs_registration(user) else "ask_photo")
                return
            user.photo_file_id = msg["photo"][-1].get("file_id")
            if needs_registration(user):
                # v2.19: the photo is a signup step — store it and continue
                # to the birthdate selection
                await s.commit()
                await send(user, "reg_photo_saved")
                await start_birth_step(user)
                return
            user.state = None
            await send(user, "profile_updated")
            await show_profile(user)
            return
        if step == "language":
            return  # handled via callback only
        if step == "rules":
            await begin_registration(user)
            return
        if step == "name":
            # v2.2 (item 1): reject offensive display names in fa/en/ru
            name = text.strip()
            if not (3 <= len(name) <= 20):
                await send(user, "invalid_input")
                return
            if not check_display_name(name).ok:
                await send(user, "name_rejected")
                return
            user.display_name = name
            # v2.19: the profile-photo step now sits between the name and the
            # birthdate (skippable, with the inappropriate-photo ban warning)
            user.state = _st_with_after(user.state, {"step": "photo"})
            await send(user, "ask_photo_reg", keyboard=kb(
                [btn(tr(user.language, "btn_skip_photo"), "reg_skip_photo")]))
            return
        if step in ("birth_calendar",):
            await send(user, "invalid_input")
            return
        if step == "birth_year":
            # inline year buttons are the main path; typed years are accepted too
            if text.strip().isdigit():
                await s.commit()
                await birth_year_chosen(user, int(text.strip()))
            else:
                await send(user, "invalid_input")
            return
        if step == "birth_month":
            if text.strip().isdigit() and 1 <= int(text.strip()) <= 12:
                await s.commit()
                await birth_month_chosen(user, int(text.strip()))
            else:
                await send(user, "invalid_input")
            return
        if step == "birth_day":
            if text.strip().isdigit():
                await s.commit()
                await birth_day_chosen(user, int(text.strip()))
            else:
                await send(user, "invalid_input")
            return
        if step in ("birth_confirm",):
            await send(user, "invalid_input")
            return
        if step == "custom_coins":
            # v2.2 (item 3): custom coin amount -> price + invoice
            if not text.strip().isdigit():
                await send(user, "store_custom_invalid",
                           min=10, max=5000)
                return
            coins = int(text.strip())
            async with session_scope() as cfg_scope:
                store_cfg = await service.get_setting(cfg_scope, "store")
            cmin = int(store_cfg.get("customMinCoins", 10))
            cmax = int(store_cfg.get("customMaxCoins", 5000))
            if not (cmin <= coins <= cmax):
                await send(user, "store_custom_invalid", min=cmin, max=cmax)
                return
            rial = bool(state.get("rial")) and user.platform == "telegram"
            if rial:
                user.state = None
            await s.commit()
            if rial:
                await send_xpay_link(user, coins=coins)
                return
            await start_custom_invoice(user, coins)
            return
        if step == "bio":
            if text.strip() != "/skip":
                user.bio = text.strip()[:100]
            user.state = None
            await send(user, "profile_updated")
            await show_profile(user)
            return
        if step == "edit_name":
            await s.commit()
            await apply_edit_name(user, text)
            return
        if step == "edit_age":
            try:
                age = int(text.strip())
            except ValueError:
                await send(user, "invalid_input")
                return
            await s.commit()
            await apply_edit_age(user, age)
            return
        if step == "anon_msg":
            if not msg.get("text"):
                media_t, media_payload = anon_dm_media_of(msg)
                if media_t is None:
                    await send(user, "msg_rejected_type")
                    return
                await s.commit()
                await deliver_direct_message(user, state.get("target"),
                    msg.get("caption") or "", msg=msg, mtype=media_t,
                    media=media_payload, charge=False)
                return
            # anonymous link message (item 4) — delivered with reply/report/block buttons
            ok, reason = await service.check_message(s, text)
            if not ok:
                await send(user, "msg_rejected_profanity" if reason == "profanity"
                           else "msg_rejected_contact")
                await service.apply_violation(s, user, reason, text[:60])
                return
            target = await s.get(User, state.get("target", 0))
            # Keep composition armed after success; delivery failures never
            # pretend the recipient specifically blocked this sender.
            if not target or target.status != "active" or not await deliver_anon_message(
                    s, user, target, text, confirmation_key="anon_msg_sent"):
                user.state = None
                await send(user, "anon_dm_failed")
            return
        if step == "anon_reply":
            await s.commit()
            await anon_reply_flow(user, text, state.get("thread"))
            return
        if step == "direct_msg_target":
            # v2.18: explicit resolution — «کاربر پیدا شد / عضو ربات نیست»
            await s.commit()
            await anon_dm_target_flow(user, text)
            return
        if step == "direct_msg_text":
            # v2.18: the anon message may be plain text OR any chat-supported
            # media (photo/video/voice/… with caption). Moderation, the media
            # rules, the charge and the result live in deliver_direct_message.
            media_t, media_payload = (None, None)
            if not msg.get("text"):
                media_t, media_payload = anon_dm_media_of(msg)
                if media_t is None:
                    # dice / polls / stories / service messages — same answer
                    # as the chat relay, and nothing is charged.
                    await send(user, "msg_rejected_type")
                    return
            await s.commit()
            await deliver_direct_message(user, state.get("target"), msg=msg,
                                         mtype=media_t or "text", media=media_payload,
                                         text=text)
            return
        if step == "find_target":
            # 🔍 «پیدا کردن همچت» — @username / numeric id lookup
            await s.commit()
            await find_hamchat_flow(user, text)
            return
        if step == "gift_note":
            # ✍️ a message attached to the gift being confirmed
            ok, reason = await service.check_message(s, text)
            if not ok:
                await send(user, "msg_rejected_profanity" if reason == "profanity"
                           else "msg_rejected_contact")
                await service.apply_violation(s, user, reason, text[:60])
                return
            await s.commit()
            from .shop_bot import save_gift_note
            await save_gift_note(user, state.get("quote"), text)
            return
        if step == "fr_search":
            user.state = None
            await s.commit()
            await show_friends(user, 0, text.strip()[:64])
            return
        if step == "friend_msg":
            # v2.4: anonymous DM to a saved friend — same moderation rules
            ok, reason = await service.check_message(s, text)
            if not ok:
                await send(user, "msg_rejected_profanity" if reason == "profanity"
                           else "msg_rejected_contact")
                await service.apply_violation(s, user, reason, text[:60])
                return
            await s.commit()
            await deliver_friend_message(user, state.get("target"), text)
            return
        if step == "game_guess":
            # 🤔 حدس بزن: guess input goes to the games engine (spec §14)
            from . import social_games as _sg
            gid = int(state.get("gid") or 0)
            user.state = None
            await s.commit()
            try:
                result = await _sg.submit_guess(user.id, gid, text)
            except _sg.GameError as exc:
                await send(user, "error_generic")
                return
            outcome = result.get("outcome")
            if outcome == "correct":
                await send(user, "guess_correct_word", word=text.strip())
            elif outcome == "wrong":
                await send(user, "guess_wrong_word")
            return
        if step == "appeal":
            from .db import Appeal, Ban
            ban = await s.get(Ban, state.get("ban_id", 0))
            if ban:
                s.add(Appeal(ban_id=ban.id, user_id=user.id, message=text[:2000]))
            user.state = None
            await send(user, "appeal_sent")
            return

        # --- ban / maintenance gates ---
        ban = await service.active_ban(s, user)
        if ban:
            await _notify_ban(user, ban)
            return
        app_cfg = await service.get_setting(s, "app")
        if app_cfg.get("maintenanceMode"):
            # v2.1: admins keep full access during maintenance
            if not await _is_admin(user):
                await send(user, "maintenance")
                return

        # --- v2.10: referral-earnings withdrawal (card/IBAN, holder name) ---
        if step in ("ref_wd_dest", "ref_wd_name"):
            if not msg.get("text"):
                await send(user, "invalid_input")
                return
            await s.commit()
            from . import ref_wallet
            await ref_wallet.text_step(user, text)
            return

        # --- in-chat relay ---
        chat = await service.active_chat_for(s, user.id)
        if chat is None:
            # v2.5: a full main-menu resend on every stray message is noisy —
            # answer with the "not in chat" hint + CTAs instead (admins keep
            # the menu: they drive the panel with text).
            is_admin = await _is_admin(user)
            queued = (await s.execute(select(QueueEntry.id).where(
                QueueEntry.user_id == user.id))).first() is not None
            await s.commit()
            if queued and not is_admin:
                # v2.8: still in the queue — «you're not in a chat, press search»
                # was confusing while the bot is already searching.
                await send(user, "still_searching", keyboard=kb(
                    [btn(tr(user.language, "btn_stop_search"), "stop_search")]))
            elif is_admin:
                await main_menu(user)
            else:
                await send(user, "not_in_chat", keyboard=kb(
                    [btn(tr(user.language, "btn_search"), "search"),
                     btn(tr(user.language, "btn_back"), "back_home")]))
            return
        partner = await partner_of(s, chat, user)

        source_key = f"msg:{platform}:{user.id}:{chat.id}:{msg.get('message_id')}" if msg.get("message_id") is not None else None
        if source_key and (await s.execute(select(ChatMessage.id).where(ChatMessage.source_key == source_key))).first():
            return
        # determine message type
        mtype = None
        media = None
        if msg.get("text"):
            mtype = "text"
        elif msg.get("photo"):
            mtype = "photo"
            media = msg["photo"][-1]
        elif msg.get("voice"):
            mtype, media = "voice", msg["voice"]
        elif msg.get("video"):
            mtype, media = "video", msg["video"]
        elif msg.get("animation"):
            mtype, media = "animation", msg["animation"]
        elif msg.get("audio"):
            mtype, media = "audio", msg["audio"]
        elif msg.get("document"):
            mtype, media = "document", msg["document"]
        elif msg.get("sticker"):
            mtype, media = "sticker", msg["sticker"]
        elif msg.get("video_note"):
            mtype, media = "video_note", msg["video_note"]
        elif msg.get("location"):
            mtype = "location"
        elif msg.get("contact"):
            mtype = "contact"
        else:
            mtype = "unsupported"

        # v2.8: dice / polls / stories / venues / service messages used to fall
        # through to the media relay, crash AFTER charging and surface as
        # «invalid input». Tell the user clearly and charge nothing.
        if mtype == "unsupported":
            await send(user, "msg_rejected_type")
            return
        # v2.8: reject oversize cross-platform media BEFORE charging/downloading
        if (media and partner.platform != platform
                and int(media.get("file_size") or 0) > settings.cross_media_max_bytes):
            await send(user, "msg_rejected_media_big")
            return

        # admin media type switch
        media_key = {"animation": "gif"}.get(mtype, mtype)
        mt = await s.get(MediaType, media_key if media_key != "unsupported" else "text")
        if mt is not None and not mt.enabled:
            await send(user, "msg_rejected_media")
            return
        if mtype in ("sticker", "video_note", "poll") and partner.platform != platform:
            await send(user, "msg_rejected_cross")
            return
        if mtype not in ("text",) and partner.platform != platform and mtype not in CROSS_OK:
            await send(user, "msg_rejected_cross")
            return

        friend_room = (chat.kind or "anon") == "friend"
        # v2.13: a reply stays a reply on the other side
        reply_to = await _partner_reply_target(s, chat.id, user.id, partner.id, msg)
        # moderation (text + captions)
        if text:
            ok, reason = await service.check_message(s, text)
            if not ok and friend_room and reason != "profanity":
                ok = True  # v2.9: friends already know each other — contact info is fine
            if not ok:
                await send(user, "msg_rejected_profanity" if reason == "profanity"
                           else "msg_rejected_contact")
                res = await service.apply_violation(s, user, reason if reason == "profanity" else "contact",
                                                    text[:60])
                if res["action"] != "warn":
                    await _notify_ban(user, await service.active_ban(s, user))
                    partner_notify = await service.active_chat_for(s, partner.id)
                    if partner_notify:
                        await send(partner, "partner_left", keyboard=post_chat_cta(partner.language, partner_notify.id))
                return

        # charge sender BEFORE delivery; refund if delivery fails
        eco = await service.get_setting(s, "economy")
        cost = 0 if friend_room else eco.get("messageCost", 1)
        depleted = False
        if cost > 0:
            # the message path reports its own transition AFTER delivery, so the
            # partner sees the last message before the «out of coins» notice
            with service.coin_watch_muted(s):
                txn = await service.debit(s, user, cost, "message_cost", "هزینه ارسال پیام",
                                          idempotency_key=source_key)
            if txn is None:
                cid = chat.id
                await s.commit()
                await notify_coins_out(user, partner, cid)
                return
            # The ledger is authoritative: `cost` is what was ACTUALLY charged,
            # i.e. 0 only when the fee was waived. v2.22 removed `message_cost`
            # from the exemptions, so for a chat message this is always a real
            # amount — for the owner exactly like for everybody else.
            cost = max(0, -txn.amount)
            depleted = cost > 0 and txn.balance_after < cost

        await s.commit()  # release wallet/connection before waiting on platform I/O
        delivered = False
        dst_msg_id = None
        failure = "transient"
        padp = adapter(partner.platform)
        try:
            if padp is None:
                raise PlatformError("relay", 0, "partner adapter unavailable")
            if mtype == "text":
                # Balance markup is moved to this message only AFTER its
                # successful delivery and message-record commit.
                res = await _with_reply(lambda r: padp.send_message(
                    partner.platform_user_id, text, reply_to=r), reply_to)
                dst_msg_id = (res or {}).get("message_id")
                delivered = True
            else:
                dst_msg_id = await relay_media(adp, padp, partner, msg, mtype, media, text,
                                               reply_to=reply_to, sender=user)
                delivered = True
        except UnsupportedMethod as exc:
            failure = ("too_big" if "exceed" in (exc.description or "")
                       # v2.13: same-platform Bale↔Bale — not a cross-platform issue
                       else "bale_kind" if partner.platform == platform == "bale" else "cross")
        except PlatformError as exc:
            failure = "unreachable" if partner_unreachable_error(exc) else "transient"
            log.warning("relay failed (%s): %s", failure, exc)
        except Exception:  # network/timeouts/download errors — never crash after charging
            log.exception("relay crashed for chat %s", chat.id)

        if not delivered:
            # v2.8: precise feedback instead of the generic «invalid input»,
            # and the cost of an undelivered message is always refunded.
            if cost > 0:
                with service.coin_watch_muted(s):
                    await service.credit(s, user, cost, "refund", "بازگشت هزینه پیام ارسال‌نشده",
                                         idempotency_key=f"refund:{source_key}" if source_key else None)
            if failure == "unreachable":
                cid = chat.id
                await service.end_chat(s, chat, "partner_unreachable", None)
                await s.commit()
                await growth.mark_bot_blocked(partner.id, partner.platform,
                                              "forbidden: partner unreachable during relay")
                await retire_controls(partner, cid)
                await retire_controls(user, cid)
                await send(user, "partner_unreachable", keyboard=search_cta(user.language))
                return
            await send(user, {"too_big": "msg_rejected_media_big",
                              "bale_kind": "msg_rejected_bale_kind",
                              "cross": "msg_rejected_cross"}.get(failure, "msg_not_delivered"))
            return

        # After commit, move the sole balance row to the latest received
        # message. This applies equally to text, media and copy fallbacks.
        s.info.setdefault("balance_refresh_chats", set()).add(chat.id)
        # store message record
        s.add(ChatMessage(chat_id=chat.id, sender_id=user.id, msg_type=mtype, source_key=source_key,
                          text=text if text else None,
                          media_file_id=(media or {}).get("file_id") if media else None,
                          media_file_unique_id=(media or {}).get("file_unique_id") if media else None,
                          media_size=(media or {}).get("file_size") if media else None,
                          mime=(media or {}).get("mime_type") if media else None,
                          src_msg_id=msg.get("message_id") if isinstance(msg.get("message_id"), int) else None,
                          dst_msg_id=dst_msg_id if isinstance(dst_msg_id, int) else None))
        from sqlalchemy import update
        await s.execute(update(Chat).where(Chat.id == chat.id).values(
            message_count=Chat.message_count + 1, last_activity_at=utcnow()))
        await s.execute(update(User).where(User.id == user.id).values(total_messages=User.total_messages + 1))
        # first valid chat activity unlocks referral rewards (spec: first valid chat)
        # — anonymous chats only: a self-made friend room must not farm them
        if not friend_room:
            await service.on_first_chat_completed(s, user)
        if depleted:
            cid = chat.id
            await s.commit()
            await notify_coins_out(user, partner, cid)


def _is_forward(msg: dict) -> bool:
    return bool(msg.get("forward_origin") or msg.get("forward_from") or msg.get("forward_from_chat")
                or msg.get("forward_sender_name") or msg.get("forward_date"))


async def dispatch_keyboard_action(platform: str, user: User, from_u: dict, action: str) -> None:
    """Run the bot action of a normal-keyboard button (v2.11).

    The keyboard on the user's screen can be out of date (the partner ended
    the chat a second ago, the bot restarted, an old phone kept the keyboard
    …). A chat button outside a chat — or a home button inside a chat —
    therefore re-renders the correct menu + keyboard instead of doing
    something surprising."""
    from . import keyboards
    async with session_scope() as s:
        in_chat = await service.active_chat_for(s, user.id) is not None
    if (action in keyboards.CHAT_ACTIONS and not in_chat) or \
            (action in keyboards.HOME_ACTIONS and in_chat):
        await main_menu(user)
        return
    if action == "chat_balance":
        async with session_scope() as s:
            chat = await service.active_chat_for(s, user.id)
            me = await s.get(User, user.id)
            partner = await partner_of(s, chat, me) if chat and me else None
        if not partner:
            await main_menu(user)
            return
        # A reply-keyboard tap is text, not a callback: answer only the
        # requester and refresh both labels with the current balances.
        await send(user, "chat_balances", mine=me.coin_balance,
                   partner=partner.coin_balance, reply="room" if chat.kind == "friend" else "chat")
        return
    await handle_callback(platform, {"id": None, "from": from_u,
                                     "message": {"chat": {"id": from_u.get("id")}},
                                     "data": action})


def partner_unreachable_error(exc: PlatformError) -> bool:
    """403 / «chat not found» / «deactivated»: the partner can never receive."""
    desc = (exc.description or "").lower()
    if exc.error_code == 403:
        return True
    return exc.error_code == 400 and any(m in desc for m in (
        "chat not found", "user not found", "deactivated", "blocked", "kicked"))


_EDIT_HINTED = "edit_hinted"


async def handle_edited_message(platform: str, msg: dict) -> None:
    """v2.8: edits are never relayed — say so once per chat so the sender does
    not assume the partner saw the corrected text."""
    from_u = msg.get("from") or {}
    if not from_u.get("id") or (msg.get("chat") or {}).get("type", "private") != "private":
        return
    async with session_scope() as s:
        user = (await s.execute(select(User).where(
            User.platform == platform, User.platform_user_id == str(from_u["id"])))).scalar_one_or_none()
        if user is None:
            return
        chat = await service.active_chat_for(s, user.id)
        if chat is None:
            return
        cid = chat.id
    from collections import OrderedDict
    hinted = RUNTIME.setdefault(_EDIT_HINTED, OrderedDict())
    key = f"{cid}:{user.id}"
    if key in hinted:
        return
    hinted[key] = True
    while len(hinted) > 5000:
        hinted.pop(next(iter(hinted)))
    await send(user, "edit_not_relayed")


async def _partner_reply_target(s, chat_id: int, me_id: int, partner_id: int,
                                msg: dict) -> Optional[int]:
    """v2.13: the message id in the PARTNER's chat that matches the message
    this one replies to. Replying to a message I received → the partner's own
    original; replying to my own message → the partner's delivered copy."""
    rid = (msg.get("reply_to_message") or {}).get("message_id")
    if not isinstance(rid, int):
        return None
    with s.no_autoflush:
        row = (await s.execute(select(ChatMessage.sender_id, ChatMessage.src_msg_id,
                                      ChatMessage.dst_msg_id).where(
            ChatMessage.chat_id == chat_id,
            ((ChatMessage.sender_id == partner_id) & (ChatMessage.dst_msg_id == rid))
            | ((ChatMessage.sender_id == me_id) & (ChatMessage.src_msg_id == rid)))
            .order_by(ChatMessage.id.desc()).limit(1))).first()
    if row is None:
        return None
    return row.src_msg_id if row.sender_id == partner_id else row.dst_msg_id


async def _with_reply(send_fn, reply_to: Optional[int]):
    """Send as a reply; if the platform refuses the reply target (deleted,
    too old), send the message without it rather than losing it."""
    if not reply_to:
        return await send_fn(None)
    try:
        return await send_fn(reply_to)
    except PlatformError as exc:
        if exc.error_code == 400 and "repl" in (exc.description or "").lower():
            return await send_fn(None)
        raise


def _msg_id(res) -> Optional[int]:
    mid = (res or {}).get("message_id") if isinstance(res, dict) else None
    return mid if isinstance(mid, int) else None


async def relay_media(src, dst, partner: User, msg: dict, mtype: str,
                      media: Optional[dict], caption: str, *, reply_to: Optional[int] = None,
                      sender: Optional[User] = None, keyboard=None) -> Optional[int]:
    """Deliver a media message; returns the partner-side message id.

    Same platform: re-send by file_id (no download, any size). If the
    platform refuses that (unsupported method, odd file id…), copyMessage
    copies the original message as-is. Cross-platform: download + upload.
    v2.18: optional ``keyboard`` rides on the delivered media (used by the
    anonymous-message hub so received media carries Reply/Report/Block)."""
    pid = partner.platform_user_id
    if mtype == "location":
        loc = msg["location"]
        return _msg_id(await _with_reply(lambda r: dst.call("sendLocation", {
            "chat_id": pid, "latitude": loc["latitude"], "longitude": loc["longitude"],
            **dst._reply_fields(r)}), reply_to))
    if mtype == "contact":
        c = msg["contact"]
        return _msg_id(await _with_reply(lambda r: dst.call("sendContact", {
            "chat_id": pid, "phone_number": c["phone_number"],
            "first_name": c.get("first_name", ""), **dst._reply_fields(r)}), reply_to))
    if partner.platform == src.platform:
        try:
            return _msg_id(await _with_reply(lambda r: dst.send_media(
                pid, mtype, media.get("file_id"), caption=caption, reply_to=r,
                keyboard=keyboard), reply_to))
        except (UnsupportedMethod, PlatformError) as exc:
            if isinstance(exc, PlatformError) and partner_unreachable_error(exc):
                raise
            from_chat = (msg.get("chat") or {}).get("id") or (sender.platform_user_id if sender else None)
            if not from_chat or not isinstance(msg.get("message_id"), int):
                raise
            log.warning("relay of %s by file_id failed (%s) — falling back to copyMessage",
                        mtype, exc)
            return _msg_id(await _with_reply(lambda r: dst.copy_message(
                pid, from_chat, msg["message_id"], reply_to=r), reply_to))
    data = await src.download_file(media["file_id"], settings.cross_media_max_bytes)
    filename = (media.get("file_name") or f"hamchat_{mtype}")
    return _msg_id(await _with_reply(lambda r: dst.send_media(
        pid, mtype, bytes_data=data, filename=filename, caption=caption, reply_to=r,
        keyboard=keyboard), reply_to))


# -------------------------------------------------------------- callbacks ----
async def handle_callback(platform: str, query: dict) -> None:
    adp = adapter(platform)
    data = query.get("data") or ""
    from_u = query.get("from", {})
    if data.startswith("bal:"):
        from . import live_balances
        await live_balances.popup(platform, query)
        return
    msg = query.get("message") or {}
    chat_id = msg.get("chat", {}).get("id")
    # v2.11: normal-keyboard taps are dispatched here without a callback id;
    # like taps answer themselves (with a ❤️ toast) further down.
    # v2.15: a callback may only be answered ONCE per platform — handlers that
    # answer with their own text/alert (likes, the gift popup, the template
    # notice) must not be pre-answered here, or their alert would be dropped.
    if query.get("id") and not data.startswith("lk:") \
            and not data.startswith(("giftinfo:", "giftlist:")) and data != "noop":
        try:
            await adp.answer_callback(query["id"])
        except PlatformError:
            pass
    async with session_scope() as s:
        res = await s.execute(select(User).where(
            User.platform == platform, User.platform_user_id == str(from_u.get("id", ""))))
        user = res.scalar_one_or_none()
        if user is None:
            return
        _touch_seen(user)
        if data.startswith("c:"):
            try:
                _, expected_chat, action = data.split(":", 2)
                current = await service.active_chat_for(s, user.id)
                if not current or str(current.id) != expected_chat:
                    await send(user, "not_in_chat", keyboard=search_cta(user.language))
                    return
                data = action
            except ValueError:
                return
        # v2.4: blocked-bot user pressing any button returns to the active population
        if user.bot_blocked:
            await growth.restore_from_blocklist(user.id)
            user.bot_blocked = False
        # v2.3.4: global registration gate — an unfinished signup may only press
        # registration-related buttons; everything else (search, wallet, chat
        # actions…) pushes the user back into the signup instead of executing.
        if needs_registration(user) and not _reg_callback(data):
            await resume_registration(user)
            return
        if data == "resume_signup":
            # rescue-reminder CTA: continue the unfinished signup
            await s.commit()
            await resume_registration(user)
            return
        if data.startswith("lang_"):
            if data[5:] not in LANG_NAMES:
                return
            user.language = data[5:]
            await send(user, "language_set")
            if not user.accepted_rules_at:
                await begin_registration(user)
            elif user.age == 0:
                await resume_registration(user)
            else:
                await main_menu(user)
            return
        # v2.1: during maintenance only admins may use buttons
        app_cfg = await service.get_setting(s, "app")
        if app_cfg.get("maintenanceMode") and not await _is_admin(user):
            await send(user, "maintenance")
            return
        if data.startswith("ef:"):
            parts = data.split(":")
            if (len(parts) != 3 or not parts[1].isascii() or not parts[1].isdigit()
                    or len(parts[1]) > 18 or parts[2] not in ("ask", "yes", "no")):
                return
            await s.commit()
            if parts[2] in ("yes", "no"):
                await _close_confirm_dialog(platform, query)
            if parts[2] != "no":
                await ended_friend_flow(user, int(parts[1]), confirm=parts[2] == "yes")
            return
        if data.startswith("lk:"):
            # v2.11: ❤️/🤍 like on a partner card — lk:<chat_id>[:m]
            parts = data.split(":")
            if user.status != "active" or len(parts) not in (2, 3) or not parts[1].isdigit():
                if query.get("id"):
                    try:
                        await adp.answer_callback(query["id"])
                    except PlatformError:
                        pass
                return
            await s.commit()
            await toggle_like_flow(user, int(parts[1]), msg.get("message_id"),
                                   query.get("id"), on_match_card=(parts[-1] == "m"))
            return
        if data.startswith(("gh:", "gi:")):
            if user.status != "active":
                return
            if data.startswith("gh:"):
                user.state = None
            await s.commit()
            from . import game_hub
            await game_hub.handle(user, data)
            return
        if data.startswith("rw:"):
            # v2.10: referral-earnings wallet (commission, cash-out, convert)
            if user.status != "active" or await service.active_ban(s, user):
                return
            await s.commit()
            from . import ref_wallet
            await ref_wallet.handle(user, data)
            return
        if data.startswith(("m:","g:")) or data in ("chat_fun", "chat_compat"):
            if user.status != "active":
                return
            # Opening commerce/game controls ends any invisible compose flow.
            user.state=None
            await s.commit()
            from .shop_bot import handle
            await handle(user, {"chat_fun": "m:fun", "chat_compat": "m:game:compat"}.get(data, data))
            return
        if data == "back_home":
            user.state = None
            await main_menu(user)
            return
        if data == "chat_back":
            user.state = None
            chat_now = await service.active_chat_for(s, user.id)
            await s.commit()
            if chat_now:
                await send_controls(user, chat_now.id, key="chat_controls_hint")
            else:
                await send(user, "not_in_chat", keyboard=search_cta(user.language))
            return
        if data == "accept_rules":
            user.accepted_rules_at = utcnow()
            user.state = _st_with_after(user.state, {"step": "name"})
            await send(user, "ask_name")
            return
        if data == "reg_skip_photo":
            # v2.19: «⏭ رد کردن» on the signup photo step — continue without
            # a photo (a stale tap re-enters the FSM at the right step)
            if (user.state or {}).get("step") != "photo":
                await resume_registration(user)
                return
            await start_birth_step(user)
            return
        if data in ("reg_female", "reg_male"):
            # v2.3.4: final sanity check — gender can only finalize a signup
            # whose birthdate step actually produced an age.
            if user.age == 0:
                await resume_registration(user)
                return
            user.gender = data[4:]
            after = (user.state or {}).get("after_reg")
            user.state = None
            from . import friends_v2 as _fv2
            await _fv2.apply_pending_referral(s, user)
            eco = await service.get_setting(s, "economy")
            if not user.registration_rewarded:
                user.registration_rewarded = True
                await service.credit(s, user, eco["initialReward"], "registration_reward",
                                     "جایزه ثبت‌نام",
                                     idempotency_key=f"reg:{user.platform}:{user.platform_user_id}")
            await send(user, "reg_done", coins=eco["initialReward"])
            if after and isinstance(after, dict) and after.get("game"):
                # v2.9: came through a friend's game invite — open the room now
                await s.commit()
                from . import game_hub
                await game_hub.join(user, str(after["game"]))
                return
            if after and isinstance(after, dict) and after.get("friend"):
                # Spec §18: friend-link referral context resolves AFTER signup.
                await s.commit()
                await send(user, "friend_invite_open",
                           keyboard=kb([btn(tr(user.language, "btn_accept_friendship"),
                                            f"frok_{after['friend']}", "success"),
                                        btn(tr(user.language, "btn_back"), "back_home")]))
                return
            if after and isinstance(after, dict) and after.get("anon"):
                # v2.4: user came through an anonymous link — finish their
                # original mission immediately (message the link owner).
                target = await s.get(User, int(after["anon"]))
                if target and target.status == "active" and target.id != user.id:
                    blocked = await s.execute(select(Block).where(
                        Block.blocker_id == target.id, Block.blocked_id == user.id))
                    if not blocked.scalar_one_or_none():
                        user.state = _st_with_after(user.state, {"step": "anon_msg", "target": target.id})
                        await send(user, "anon_msg_intro")
                        return
            await main_menu(user)
            return
        # --- v2.2 birthdate registration callbacks (item 4) ---
        if data in ("bcal_jalali", "bcal_gregorian"):
            await s.commit()
            await begin_birthdate(user, "jalali" if data == "bcal_jalali" else "gregorian")
            return
        if data == "bcal_back":       # year page -> calendar choice
            await s.commit()
            await resend_birth_intro(user)
            return
        if data == "bmon_back":       # month page -> year page
            await s.commit()
            await resend_birth_year_page(user)
            return
        if data == "bday_back":       # day page -> month page
            await s.commit()
            await resend_birth_month_page(user)
            return
        if data == "bage_back":       # age confirm -> day page
            await s.commit()
            await resend_birth_day_page(user)
            return
        if data == "back_name":       # calendar choice -> re-enter display name
            user.state = _st_with_after(user.state, {"step": "name"})
            await send(user, "ask_name")
            return
        if data.startswith("byear_"):
            await s.commit()
            await birth_year_chosen(user, int(data[6:]))
            return
        if data.startswith("bypage_"):
            await s.commit()
            page = max(0, int(data[7:]))
            state = user.state or {}
            user.state = _st_with_after(user.state, {"step": "birth_year", "calendar": state.get("calendar", "jalali"),
                          "page": page})
            s.add(user)
            await s.commit()
            await send_birth_year_page(user, page)
            return
        if data.startswith("bmon_"):
            await s.commit()
            await birth_month_chosen(user, int(data[5:]))
            return
        if data.startswith("bday_"):
            await s.commit()
            await birth_day_chosen(user, int(data[5:]))
            return
        if data == "bage_ok":
            await s.commit()
            await birth_confirm_ok(user)
            return
        if data == "bage_redo":
            await s.commit()
            await birth_redo(user)
            return
        # legacy v2.1 keyboards: the profile no longer offers birthday registration
        if data == "set_birthday":
            await s.commit()
            await show_profile(user)
            return
        if data == "edit_name":
            await s.commit()
            await start_edit_name(user)
            return
        if data == "edit_age":
            await s.commit()
            await start_edit_age(user)
            return
        if data.startswith("anono_"):
            marker = data[len("anono_"):]
            if user.status == "active" and marker.isdigit():
                await s.commit()
                await open_anon_envelope(user, int(marker), msg.get("message_id"))
            return
        if data == "anon_link":
            await s.commit()
            await show_anon_links(user)
            return
        if data in ("anon_hub", "direct_msg"):
            # v2.18: the anon-message hub — «بفرستی یا دریافت کنی؟»
            # (data "direct_msg" kept as an alias for stale old buttons)
            await s.commit()
            await send_anon_hub(user)
            return
        if data == "anon_send":
            user.state = _st_with_after(user.state, {"step": "direct_msg_target"})
            await send(user, "anon_send_ask_target", keyboard=back_kb(user.language))
            return
        if data == "anon_recv":
            # «دریافت» — the user's own anonymous links with copy buttons
            await s.commit()
            await show_anon_links(user)
            return
        # --- v2.15: «پیدا کردن همچت» — lookup by @username, then gift / anon DM
        if data == "find_hamchat":
            user.state = _st_with_after(user.state, {"step": "find_target"})
            await send(user, "find_hamchat_intro", keyboard=back_kb(user.language))
            return
        if data.startswith("findmsg:"):
            tid = data.split(":", 1)[1]
            if not tid.isdigit():
                return
            # target already verified by the lookup screen — skip the ID step
            user.state = _st_with_after(user.state, {"step": "direct_msg_text",
                                                     "target": int(tid)})
            await send(user, "anon_target_found", keyboard=back_kb(user.language))
            return
        if data == "wallet":
            await s.commit()
            await show_wallet(user)
            return
        # v2.1: account linking removed — legacy buttons/links answer politely
        if data in ("link_account", "link_gen"):
            await s.commit()
            await legacy_link_expired(user)
            return
        # --- anonymous thread actions (v3) ---
        if data.startswith("anonrep_"):
            # v2.2 (item 2): "anonrep_<tid>" opens the reason menu,
            # "anonrep_<tid>_<reason>" files the report with that reason.
            # v2.14: "anonrep_<tid>_<reason>" shows the confirmation (with the
            # reported message), "anonrep_<tid>_<reason>_ok" files it.
            marker = data[len("anonrep_"):]
            await s.commit()
            if "_" in marker:
                from . import report_flow
                tid, reason, confirmed = report_flow.parse_anon(marker)
                if reason not in ("bad_name", "abuse", "spam", "other"):
                    return
                if confirmed:
                    await anon_report(user, tid, reason)
                else:
                    await report_flow.anon_confirm(user, tid, reason)
            else:
                await ask_report_reason(user, "anon",
                                        int(marker) if marker.isdigit() else None)
            return
        if data.startswith("anonblk_"):
            marker = data[len("anonblk_"):]
            await s.commit()
            await anon_block(user, marker)
            return
        if data.startswith("anonr"):
            marker = data[len("anonr_"):]
            user.state = _st_with_after(user.state, {"step": "anon_reply",
                          "thread": int(marker) if marker.isdigit() else None})
            await send(user, "anon_reply_prompt")
            return
        # --- v2.2 (item 2): chat report with reason selection ---
        if data == "chat_report":
            await s.commit()
            await ask_report_reason(user, "chat")
            return
        if data.startswith("report_") and data[7:] in ("bad_name", "abuse", "spam", "other"):
            # v2.14: a pre-v2.14 reason button no longer files a report
            # directly — it enters the evidence step of the new flow.
            await s.commit()
            from . import report_flow
            await report_flow.handle(user, f"rp:r:{report_flow.CODES[data[7:]]}")
            return
        if data.startswith("rp:"):
            # v2.14: evidence-backed chat report (report_flow docstring)
            if user.status != "active" or await service.active_ban(s, user):
                return
            user.state = None
            await s.commit()
            from . import report_flow
            await report_flow.handle(user, data, msg.get("message_id"))
            return
        if data.startswith("gift_"):
            await s.commit()
            await send_gift_invoice(user, int(data[5:]))
            return
        if data == "chat_gift":
            await s.commit()
            await start_gift(user)
            return
        if data == "quick_connect":
            await s.commit()
            await _enqueue(user, "everyone")
            await send(user, "invite_joined")
            return
        if data == "paysupport_ticket":
            from .db import SupportMessage, SupportTicket
            t = SupportTicket(user_id=user.id, subject="پشتیبانی پرداخت", category="payment")
            s.add(t)
            await s.flush()
            t.ticket_no = f"TKT-{t.id:05d}"
            s.add(SupportMessage(ticket_id=t.id, sender_type="user",
                                 sender_name=user.display_name, body="درخواست بررسی پرداخت"))
            await send(user, "support_sent", ticket=t.ticket_no, keyboard=back_kb(user.language))
            return
        if data == "stop_search":
            await s.commit()
            await do_stop(user)
            return
        if data.startswith("gf_"):
            await s.commit()
            await _enqueue(user, data[3:])
            return
        if data == "search":
            await s.commit()
            await start_search(user)
            return
        if data.startswith("copylink:"):
            import time
            rec = RUNTIME.get("copy_links", {}).get(data.split(":", 1)[1])
            await s.commit()
            if rec and rec[0] == user.id and time.monotonic() - rec[2] <= 86400:
                await adapter(user.platform).send_message(
                    user.platform_user_id, "📋 " + rec[1], keyboard=copy_link_row(user, rec[1]))
            else:
                await main_menu(user)
            return
        if data.startswith("copyref:"):
            code = user.referral_code
            platform_link = bale_link(f"ref_{code}") if data.endswith("bale") else tg_link(f"ref_{code}")
            await s.commit()
            await adapter(user.platform).send_message(user.platform_user_id, "📋 " + platform_link,
                                                    keyboard=copy_link_row(user, platform_link))
            return
        if data == "profile_edit":
            await s.commit()
            rows = [[btn(tr(user.language, "btn_edit_name"), "edit_name"), btn(tr(user.language, "btn_edit_age"), "edit_age")],
                    [btn(tr(user.language, "btn_edit_bio"), "edit_bio")], [btn(tr(user.language, "btn_back"), "back_profile")]]
            await send(user, "btn_profile_edit", keyboard=rows)
            return
        if data == "profile_appearance":
            await s.commit()
            rows = [[btn(tr(user.language, "btn_profile_template"), "m:cat:identity"),
                     btn(tr(user.language, "btn_emoji_sets"), "emset")],
                    [btn(tr(user.language, "btn_back"), "back_profile")]]
            await send(user, "btn_profile_appearance", keyboard=rows)
            return
        if data == "profile":
            await s.commit()
            await show_profile(user)
            return
        if data == "coins":
            await s.commit()
            await show_wallet(user)
            return
        if data == "store":
            await s.commit()
            await show_store(user)
            return
        if data == "custom_coins":
            # v2.2 (item 3): custom-amount coin purchase
            await s.commit()
            await start_custom_coins(user)
            return
        # v2.13: Rial payment through Bale (Telegram users)
        if data == "xpay_menu":
            await s.commit()
            await show_xpay_menu(user)
            return
        if data == "xpay_custom":
            await s.commit()
            await start_custom_coins(user, rial=True)
            return
        if data.startswith("xpb_"):
            await s.commit()
            await send_xpay_link(user, package_id=data[4:])
            return
        if data == "rewards":
            # v2.2 (item 7): rewards submenu (invite friends / daily bonus / home)
            await s.commit()
            await show_rewards(user)
            return
        if data == "bonus":
            got = await service.grant_daily_bonus(s, user)
            if got:
                streak = await daily_streak(s, user.id)
                txt = tr(user.language, "bonus_ok", coins=got)
                if streak > 1:
                    txt += "\n\n" + tr(user.language, "streak_line", days=streak)
                adp = adapter(user.platform)
                if adp:
                    try:
                        await adp.send_message(user.platform_user_id, txt,
                                               keyboard=back_kb(user.language))
                    except PlatformError as exc:
                        log.warning("bonus send failed: %s", exc)
            else:
                await send(user, "bonus_already", keyboard=back_kb(user.language))
            return
        if data == "referral":
            await s.commit()
            await show_referral(user)
            return
        if data == "language":
            user.state = _st_with_after(user.state, {"step": "language"})
            await send(user, "choose_lang", keyboard=kb(
                [btn(LANG_NAMES["fa"], "lang_fa"), btn(LANG_NAMES["en"], "lang_en"),
                 btn(LANG_NAMES["ru"], "lang_ru")], [btn(tr(user.language, "btn_back"), "back_home")]))
            return
        if data == "help":
            await send(user, "help_body", keyboard=back_kb(user.language))
            return
        if data in ("home_more", "settings_help"):
            await s.commit()
            await show_home_more(user)
            return
        if data == "admin_open":
            await s.commit()
            from .bot_admin import admin_entry
            await admin_entry(user)
            return
        if data == "edit_bio":
            user.state = _st_with_after(user.state, {"step": "bio"})
            await send(user, "ask_bio")
            return
        if data == "edit_photo":
            user.state = _st_with_after(user.state, {"step": "photo"})
            await send(user, "ask_photo")
            return
        if data.startswith("buy_"):
            # v2.5 payment gate: the store list only offers available packages,
            # but a stale/old keyboard (or a forged callback) could still call
            # buy_<id>. Refuse to invoice when the package or the platform
            # gateway is disabled — previously the invoice was issued anyway.
            pkg = await s.get(StorePackage, data[4:])
            if not pkg or not pkg.active:
                await s.commit()
                await send(user, "pay_unavailable")
                return
            app_cfg = await service.get_setting(s, "app")
            if user.platform == "telegram":
                gate = (app_cfg.get("paymentsTelegramEnabled", True)
                        and bool(settings.telegram_bot_token) and pkg.telegram_enabled)
            else:
                gate = (app_cfg.get("paymentsBaleEnabled", False)
                        and bool(settings.bale_provider_token) and pkg.bale_enabled)
            if not gate:
                await s.commit()
                await send(user, "pay_unavailable")
                return
            await s.commit()
            await start_purchase(user, data[4:])
            return
        if data.startswith("wyr:"):
            parts = data.split(":")
            if len(parts) == 3 and parts[2] in ("0", "1"):
                user.state = None
                await s.commit()
                await chat_wyr_vote(user, parts[1], int(parts[2]))
            return
        # v2.5: stale-keyboard guard. A chat-control button pressed after the
        # chat already ended (old panel not editable, restart, …) must explain
        # itself instead of silently doing something else (e.g. «next» used to
        # re-queue the user into the search).
        if data.startswith("giftinfo:"):
            # Spec §4: legacy cards' popup (old buttons keep working).
            parts = data.split(":")
            if parts[1].isdigit():
                await s.commit()
                await chat_gift_popup(user, int(parts[1]), query.get("id"))
            return
        if data.startswith("giftlist:"):
            # v2.16: the 🎁 counter shows the gift LIST — one row per type.
            parts = data.split(":")
            if parts[1].isdigit():
                await s.commit()
                await chat_gift_popup(user, int(parts[1]), query.get("id"))
            return
        if data in ("chat_next", "chat_end", "chat_block", "chat_report", "chat_gift",
                    "chat_addfriend", "chat_icebreaker", "chat_wyr", "chat_compat",
                    "chat_partner", "chat_safety", "chat_tools", "chat_more",
                    "endok", "nextok", "cancelop", "giftcoins"):
            chat_now = await service.active_chat_for(s, user.id)
            if not chat_now:
                await s.commit()
                await send(user, "not_in_chat", keyboard=search_cta(user.language))
                return
            user.state = None
        if data == "chat_icebreaker":
            await s.commit()
            await chat_icebreaker_flow(user)
            return
        if data == "chat_wyr":
            await s.commit()
            await chat_wyr_flow(user)
            return
        if data == "chat_partner":
            await s.commit()
            await chat_partner_flow(user)
            return
        if data == "chat_safety":
            await s.commit()
            await chat_safety_flow(user)
            return
        if data == "chat_tools":
            await s.commit()
            await chat_tools_flow(user)
            return
        if data == "chat_more":
            await s.commit()
            await chat_partner_flow(user)
            return
        if data == "chat_next":
            # Spec §5: confirm first, bound to the exact chat id.  Friend
            # rooms never get a next-user action (§13): a ⏭ press there is
            # treated as ending the room (with the same confirmation).
            chat_now = await service.active_chat_for(s, user.id)
            friend_room = (chat_now.kind or "anon") == "friend"
            await s.commit()
            if friend_room:
                await confirm_end(user, chat_now.id)
            else:
                remaining = next_wait_seconds(chat_now)
                if remaining:
                    await send(user, "next_wait", seconds=remaining)
                else:
                    await confirm_next(user, chat_now.id)
            return
        if data == "chat_end":
            # Spec §5: confirm first, bound to the exact chat id.
            chat_now = await service.active_chat_for(s, user.id)
            await s.commit()
            await confirm_end(user, chat_now.id)
            return
        if data == "endok":
            await s.commit()
            await do_stop(user)
            return
        if data == "nextok":
            await s.commit()
            await do_next(user)
            return
        if data == "cancelop":
            chat_now = await service.active_chat_for(s, user.id)
            await s.commit()
            if chat_now:
                await send_controls(user, chat_now.id, key="chat_controls_hint")
            return
        if data == "giftcoins":
            await s.commit()
            await gift_coin_packages(user)
            return
        if data == "chat_block":
            await s.commit()
            await do_block(user)
            return
        # --- v2.4: friends ---
        if data == "chat_addfriend":
            # v2.16: ask before saving — بله/خیر confirm instead of adding
            # straight away (both the glass button and the bottom keyboard).
            await s.commit()
            await add_friend_confirm(user)
            return
        if data == "addfriend_yes":
            await s.commit()
            await _close_confirm_dialog(platform, query)
            await add_friend_flow(user)
            return
        if data == "addfriend_no":
            # خیر just closes the dialog — buttons removed, nothing saved.
            await s.commit()
            await _close_confirm_dialog(platform, query)
            return
        if data == "friends_list":
            await s.commit()
            await show_friends(user)
            return
        if data.startswith("frpg_"):
            await s.commit()
            await show_friends(user, max(0, int(data[5:])))
            return
        if data.startswith("frdm_"):
            await s.commit()
            await friend_message_flow(user, int(data[5:]))
            return
        if data.startswith("frok_"):
            # Spec §16: the ONLY action that creates a friendship from a link.
            from . import friends_v2 as _fv2
            await s.commit()
            result = await _fv2.accept_invite(user, data[5:])
            if result == "added":
                await send(user, "friend_added_via_link")
            elif result == "already":
                await send(user, "friend_already")
            else:
                await send(user, "link_expired")
            await show_friends(user)
            return
        if data.startswith("frtap_"):
            await s.commit()
            await friend_menu_flow(user, int(data[6:]))
            return
        if data.startswith("frdelask_"):
            await s.commit()
            await friend_remove_confirm(user, int(data[9:]))
            return
        if data.startswith("frdelok_"):
            await s.commit()
            await friend_remove(user, int(data[8:]))
            return
        if data.startswith("frdel_"):
            # v3: removal is confirmed first (spec §15); the old one-press
            # delete now opens the confirmation instead of destroying data.
            await s.commit()
            await friend_remove_confirm(user, int(data[6:]))
            return
        if data.startswith("frplay_"):
            await s.commit()
            await friend_play_menu(user, int(data[7:]))
            return
        if data == "fradd":
            await s.commit()
            await friend_link_flow(user)
            return
        if data == "gifthist":
            await s.commit()
            await gift_history_menu(user, "received", 0)
            return
        if data.startswith("ghist:"):
            parts = data.split(":")
            await s.commit()
            await gift_history_menu(user, parts[1], max(0, int(parts[2])))
            return
        if data == "pftpl":
            await s.commit()
            await profile_template_preview(user)
            return
        if data == "emset":
            await s.commit()
            await emoji_sets_menu(user)
            return
        if data.startswith("emsetpick:"):
            await s.commit()
            await emoji_set_pick(user, data.split(":", 1)[1])
            return
        if data == "privacy":
            await s.commit()
            await privacy_guide(user)
            return
        if data == "privacycoins":
            await s.commit()
            await privacy_toggle_coins(user)
            return
        if data == "notify":
            await s.commit()
            await notify_prefs_menu(user)
            return
        if data.startswith("notifytog:"):
            await s.commit()
            await notify_toggle(user, data.split(":", 1)[1])
            return
        if data in ("wallet", "back_profile"):
            await s.commit()
            if data == "wallet":
                await show_wallet(user)
            else:
                await show_profile(user)
            return
        if data == "wallet_hist":
            await s.commit()
            await wallet_history(user, 0)
            return
        if data.startswith("whist_"):
            await s.commit()
            await wallet_history(user, max(0, int(data[6:])))
            return
        if data == "wallet_pay":
            await s.commit()
            await wallet_payments(user, 0)
            return
        if data == "noop":
            # Non-functional template-preview button (spec §25) — explain it.
            if query.get("id"):
                try:
                    await adp.answer_callback(query["id"],
                        tr(user.language, "tpl_nonfunctional"), alert=True)
                except PlatformError:
                    pass
            return
        if data == "frsearch":
            await s.commit()
            await friend_search_flow(user)
            return
        # admin callbacks
        from .bot_admin import admin_callback, admin_inline_action
        # v2.4 BUGFIX: the ban/coin action buttons (admub_/admuc_) were never
        # wired — clicking them silently re-rendered the admin menu. They are
        # handled first; each action now also notifies the target user's PV.
        # v2.20: same policy as the admin TEXT steps — a crash inside a panel
        # button must answer visibly and keep this admin's inbox stream alive
        # instead of escaping to the requeue/backoff path («فقط برای من جواب
        # نمی‌دهد»).
        uid, uplat, upid = user.id, user.platform, user.platform_user_id
        await s.commit()
        try:
            if data.startswith(("admub_", "admuc_", "admux_")):
                await admin_inline_action(user, data)
            else:
                await admin_callback(user, data, chat_id)
        except Exception:
            log.exception("admin callback %s crashed (user %s %s:%s)",
                          str(data)[:32], uid, uplat, upid)
            try:
                await s.rollback()
            except Exception:
                log.exception("rollback after admin callback crash failed")
            from .bot_admin import admin_step_failed
            await admin_step_failed(uid, uplat, upid, f"callback={str(data)[:48]}",
                                    disarm=False)


# ------------------------------------------------------------------ update ----
async def process_update(platform: str, upd: dict) -> None:
    """Entry point with update deduplication."""
    uid = upd.get("update_id")
    if uid is None:
        return
    # Platform echo guard: some Bot-API implementations (notably Bale) can
    # re-deliver the bot's own outgoing messages as updates. Without this the
    # bot answers itself and every reply echoes into another update — an
    # unbounded self-conversation at the send-throttle ceiling. No legitimate
    # user update ever carries is_bot=True.
    _frm = ((upd.get("message") or upd.get("edited_message") or {}).get("from")
            or (upd.get("callback_query") or {}).get("from")
            or (upd.get("pre_checkout_query") or {}).get("from") or {})
    if _frm.get("is_bot"):
        return
    from .limits import message_limiter
    payment = bool((upd.get("message") or {}).get("successful_payment") or upd.get("pre_checkout_query"))
    if not payment and not message_limiter.allow(f"update:{platform}:{_frm.get('id')}", 120, 60):
        return
    async with session_scope() as s:
        from .db import ProcessedUpdate
        exists = (await s.execute(select(ProcessedUpdate.id).where(
            ProcessedUpdate.platform == platform, ProcessedUpdate.update_id == uid))).scalar_one_or_none()
        if exists:
            return
    from . import panels
    scope_token = panels.begin_scope()
    try:
        if "message" in upd and upd["message"]:
            msg = upd["message"]
            if msg.get("successful_payment"):
                log.info("successful_payment received (%s): payload=%s charge=%s total=%s %s",
                         platform, (msg["successful_payment"].get("invoice_payload") or "")[:64],
                         (msg["successful_payment"].get("telegram_payment_charge_id")
                          or msg["successful_payment"].get("provider_payment_charge_id") or "")[:32],
                         msg["successful_payment"].get("total_amount"),
                         msg["successful_payment"].get("currency"))
                await handle_successful_payment(platform, msg)
            else:
                await handle_message(platform, msg)
        elif "edited_message" in upd and upd["edited_message"]:
            await handle_edited_message(platform, upd["edited_message"])  # never relayed
        elif "callback_query" in upd and upd["callback_query"]:
            await handle_callback(platform, upd["callback_query"])
        elif "pre_checkout_query" in upd and upd["pre_checkout_query"]:
            log.info("pre_checkout_query received (%s): payload=%s currency=%s total=%s",
                     platform, (upd["pre_checkout_query"].get("invoice_payload") or "")[:64],
                     upd["pre_checkout_query"].get("currency"),
                     upd["pre_checkout_query"].get("total_amount"))
            await handle_pre_checkout(platform, upd["pre_checkout_query"])
    except Exception:
        log.exception("update processing failed (%s)", platform)
        await panels.drain(token=scope_token)
        raise
    await panels.drain(token=scope_token)
    async with session_scope() as s:
        from .db import ProcessedUpdate
        s.add(ProcessedUpdate(platform=platform, update_id=uid))
