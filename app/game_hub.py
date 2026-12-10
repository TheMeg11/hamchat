"""v2.9 «🎮 بازی با دوستان»: games hub, one-time invites, private friend rooms.

Flow
  main menu → 🎮 → pick a game → a ONE-TIME link (copy/share buttons) and an
  optional «invite one of my saved friends» list.
  The guest opens the link (``/start g<token>``) or presses «✅ قبول» on a
  friends-list invite → a private ``Chat(kind="friend")`` opens for both and
  the chosen game starts immediately. Messages and games are free there and
  «🚪 پایان اتاق بازی» closes the room.

Callback namespace: ``gh:`` (hub, host side) and ``gi:`` (invite, guest side).
"""
from __future__ import annotations

import logging
import re
import secrets
from datetime import timedelta

from sqlalchemy import delete, func, or_, select
from sqlalchemy.exc import IntegrityError

from . import db, service
from .commerce import local
from .config import RUNTIME
from .platform import PlatformError

log = logging.getLogger("hamchat.games")

LINK_TTL = timedelta(hours=24)
FRIEND_INVITE_TTL = timedelta(hours=2)
MAX_OPEN_LINKS = 5
FRIENDS_PAGE = 8
PAYLOAD_RE = re.compile(r"g([0-9a-f]{16})")

# kind → (fa, en, ru, short description fa/en/ru)
GAMES: dict[str, tuple] = {
    "compat": ("💞 تست تفاهم", "💞 Compatibility test", "💞 Тест совместимости",
               "۵ سؤال، جدا جواب می‌دید و آخرش درصد تفاهمتون رو می‌بینید",
               "5 questions answered separately, then your % match",
               "5 вопросов по отдельности, затем % совместимости"),
    "ttt": ("❌⭕ دوز", "❌⭕ Tic-tac-toe", "❌⭕ Крестики-нолики",
            "بازی کلاسیک دونفره، نوبتی",
            "The classic turn-based duel",
            "Классическая дуэль по очереди"),
    "coop": ("🧩 چالش همکاری", "🧩 Co-op challenge", "🧩 Совместная загадка",
             "سرنخ دست یکی‌ست؛ با هم رمز رو پیدا کنید",
             "One holds the clue — crack the code together",
             "Подсказка у одного — разгадайте вместе"),
    "wyr": ("⚖️ چالش دوراهی", "⚖️ Would you rather", "⚖️ Что выберешь",
            "هر دو انتخاب می‌کنید و جواب هم رو می‌بینید",
            "Both pick, then see each other's choice",
            "Оба выбираете и видите выбор друг друга"),
    "icebreaker": ("💡 سؤال یخ‌شکن", "💡 Icebreaker", "💡 Вопрос для разговора",
                   "یه موضوع جذاب برای گپ دونفره",
                   "A fun topic to talk about",
                   "Интересная тема для разговора"),
}


def L(user, fa, en=None, ru=None):
    return local(user, fa, en, ru)


def game_name(user, kind: str) -> str:
    g = GAMES.get(kind)
    if not g:
        return kind
    return L(user, g[0], g[1], g[2])


def game_desc(user, kind: str) -> str:
    g = GAMES[kind]
    return L(user, g[3], g[4], g[5])


def btn(text, data):
    return {"text": text, "callback_data": data}


def _home_row(user):
    return [btn(L(user, "🏠 منوی اصلی", "🏠 Main menu", "🏠 Главное меню"), "back_home")]


def invite_link(user, token: str) -> str:
    from .bot import deep_link
    return deep_link(user, "g" + token)


async def _say(user, text, rows=None):
    """Plain panel message (falls back without exotic buttons if rejected)."""
    from . import panels
    adp = RUNTIME.get(f"adapter_{user.platform}")
    if not adp:
        return
    try:
        await panels.send(adp, user.platform, user.platform_user_id, text,
                          keyboard=rows, kind="panel", chat_id=None)
    except PlatformError as exc:
        plain = [[b for b in r if "callback_data" in b] for r in (rows or [])]
        plain = [r for r in plain if r]
        if exc.error_code == 400 and plain != (rows or []):
            try:
                await panels.send(adp, user.platform, user.platform_user_id, text,
                                  keyboard=plain, kind="panel", chat_id=None)
                return
            except PlatformError as exc2:
                exc = exc2
        log.warning("games hub send failed to %s: %s", user.public_id, exc)


# ------------------------------------------------------------------ hub ----
async def show_hub(user) -> None:
    rows = [[btn(f"{game_name(user, k)}", f"gh:pick:{k}")] for k in GAMES]
    rows.append([btn(L(user, "📨 دعوت‌های فعال من", "📨 My open invites", "📨 Мои приглашения"),
                     "gh:mine")])
    rows.append(_home_row(user))
    lines = [L(user, "🎮 بازی با دوستان", "🎮 Play with friends", "🎮 Играть с друзьями"), ""]
    lines += [f"{game_name(user, k)} — {game_desc(user, k)}" for k in GAMES]
    lines += ["", L(
        user,
        "یه بازی انتخاب کن؛ یه لینک یک‌بارمصرف برات می‌سازم که برای دوستت بفرستی (یا مستقیم از دوستای ذخیره‌شده‌ات دعوت کن). "
        "با باز شدن لینک، یه اتاق خصوصی برای شما دو نفر باز می‌شه — پیام و همهٔ بازی‌ها رایگان.",
        "Pick a game and I'll make a one-time link to send to a friend (or invite a saved friend directly). "
        "Opening it starts a private room for you two — messages and all games are free.",
        "Выберите игру — я создам одноразовую ссылку для друга (или пригласите сохранённого друга). "
        "По ссылке откроется приватная комната — сообщения и игры бесплатны.",
    )]
    await _say(user, "\n".join(lines), rows)


async def _open_link_count(s, host_id) -> int:
    return (await s.execute(select(func.count()).select_from(db.GameInvite).where(
        db.GameInvite.host_id == host_id, db.GameInvite.status == "open",
        db.GameInvite.target_id.is_(None), db.GameInvite.expires_at > db.utcnow()))).scalar_one()


async def create_link(user, kind: str) -> None:
    from .limits import message_limiter
    if kind not in GAMES:
        await show_hub(user)
        return
    if not message_limiter.allow(f"gamelink:{user.id}", 8, 600):
        await _say(user, L(user, "⏳ چند لحظه صبر کن و دوباره امتحان کن؛ لینک‌های قبلی هنوز معتبرند.",
                           "⏳ Slow down a little — your previous links still work.",
                           "⏳ Подождите немного — прежние ссылки ещё действуют."),
                   [[btn(L(user, "📨 دعوت‌های فعال من", "📨 My open invites", "📨 Мои приглашения"), "gh:mine")],
                    _home_row(user)])
        return
    async with db.session_scope() as s:
        # keep at most MAX_OPEN_LINKS open links — the oldest one is retired
        open_links = list((await s.execute(select(db.GameInvite).where(
            db.GameInvite.host_id == user.id, db.GameInvite.status == "open",
            db.GameInvite.target_id.is_(None), db.GameInvite.expires_at > db.utcnow())
            .order_by(db.GameInvite.created_at.asc()))).scalars())
        for old in open_links[:max(0, len(open_links) - MAX_OPEN_LINKS + 1)]:
            old.status = "cancelled"
        token = secrets.token_hex(8)
        s.add(db.GameInvite(token=token, host_id=user.id, game=kind,
                            expires_at=db.utcnow() + LINK_TTL))
    link = invite_link(user, token)
    name = game_name(user, kind)
    text = L(
        user,
        f"🔗 لینک دعوت «{name}» آماده‌ست!\n\n{link}\n\n"
        "👆 این لینک رو برای دوستت بفرست. یک‌بارمصرفه و تا ۲۴ ساعت اعتبار داره؛ "
        "به محض باز شدنش، اتاق خصوصی شما باز می‌شه و بازی شروع می‌شه.",
        f"🔗 Your «{name}» invite link is ready!\n\n{link}\n\n"
        "👆 Send it to a friend. It works once and expires in 24 hours; "
        "as soon as it's opened, your private room opens and the game starts.",
        f"🔗 Ссылка на «{name}» готова!\n\n{link}\n\n"
        "👆 Отправьте её другу. Она одноразовая и действует 24 часа; "
        "как только её откроют, начнётся приватная комната и игра.",
    )
    rows = []
    if user.platform == "telegram":
        rows.append([{"text": L(user, "📋 کپی لینک", "📋 Copy link", "📋 Копировать"),
                      "copy_text": {"text": link}}])
        from urllib.parse import quote
        share = ("https://t.me/share/url?url=" + quote(link, safe="")
                 + "&text=" + quote(L(user, f"بیا با هم «{name}» بازی کنیم 🎮",
                                      f"Let's play «{name}» together 🎮",
                                      f"Давай сыграем в «{name}» 🎮"), safe=""))
        rows.append([{"text": L(user, "📤 ارسال برای دوست", "📤 Share with a friend", "📤 Отправить другу"),
                      "url": share}])
    rows.append([btn(L(user, "👥 دعوت از دوستانم", "👥 Invite a saved friend", "👥 Пригласить друга"),
                     f"gh:fr:{kind}:0")])
    rows.append([btn(L(user, "🎮 بازی دیگه", "🎮 Another game", "🎮 Другая игра"), "gh:home")])
    rows.append(_home_row(user))
    await _say(user, text, rows)


async def show_mine(user) -> None:
    async with db.session_scope() as s:
        invites = list((await s.execute(select(db.GameInvite).where(
            db.GameInvite.host_id == user.id, db.GameInvite.status == "open",
            db.GameInvite.expires_at > db.utcnow()).order_by(db.GameInvite.created_at.desc())
            .limit(MAX_OPEN_LINKS + 5))).scalars())
        targets = {}
        for inv in invites:
            if inv.target_id:
                t = await s.get(db.User, inv.target_id)
                targets[inv.token] = t.display_name if t else "?"
    if not invites:
        await _say(user, L(user, "📭 دعوت فعالی نداری. از منوی بازی یه دعوت تازه بساز.",
                           "📭 No open invites. Create one from the games menu.",
                           "📭 Нет активных приглашений. Создайте новое в меню игр."),
                   [[btn(L(user, "🎮 منوی بازی", "🎮 Games menu", "🎮 Меню игр"), "gh:home")], _home_row(user)])
        return
    lines = [L(user, "📨 دعوت‌های فعال تو:", "📨 Your open invites:", "📨 Ваши приглашения:"), ""]
    rows = []
    for i, inv in enumerate(invites, 1):
        who = targets.get(inv.token)
        where = (L(user, f"برای «{who}»", f"to «{who}»", f"для «{who}»") if who
                 else invite_link(user, inv.token))
        lines.append(f"{i}. {game_name(user, inv.game)} — {where}")
        rows.append([btn(L(user, f"❌ لغو دعوت {i}", f"❌ Cancel invite {i}", f"❌ Отменить {i}"),
                         f"gh:cancel:{inv.token}")])
    rows.append([btn(L(user, "🎮 منوی بازی", "🎮 Games menu", "🎮 Меню игр"), "gh:home")])
    rows.append(_home_row(user))
    await _say(user, "\n".join(lines), rows)


async def cancel_invite(user, token: str) -> None:
    async with db.session_scope() as s:
        inv = await s.get(db.GameInvite, token)
        if inv and inv.host_id == user.id and inv.status == "open":
            inv.status = "cancelled"
    await show_mine(user)


# --------------------------------------------------------- friends list ----
async def show_friend_picker(user, kind: str, page: int = 0) -> None:
    if kind not in GAMES:
        await show_hub(user)
        return
    async with db.session_scope() as s:
        query = select(db.User).join(db.Friend, db.Friend.friend_id == db.User.id).where(
            db.Friend.user_id == user.id, db.User.status == "active")
        count = (await s.execute(select(func.count()).select_from(query.subquery()))).scalar_one()
        page = min(max(0, page), max(0, (count - 1) // FRIENDS_PAGE))
        chunk = list((await s.execute(query.order_by(db.Friend.id.desc())
                                      .offset(page * FRIENDS_PAGE).limit(FRIENDS_PAGE))).scalars())
    name = game_name(user, kind)
    if not count:
        await _say(user, L(
            user,
            "👥 هنوز کسی رو به دوستانت اضافه نکردی.\n"
            "در گفتگوی ناشناس با «➕ افزودن به دوستان» دوست ذخیره کن، یا همین حالا لینک یک‌بارمصرف بساز 👇",
            "👥 You haven't saved any friends yet.\n"
            "Save people with «➕ Add friend» during a chat, or create a one-time link now 👇",
            "👥 У вас пока нет сохранённых друзей.\n"
            "Добавляйте их кнопкой «➕ В друзья» в чате или создайте ссылку 👇"),
            [[btn(L(user, f"🔗 لینک «{name}»", f"🔗 «{name}» link", f"🔗 Ссылка «{name}»"), f"gh:pick:{kind}")],
             [btn(L(user, "🎮 منوی بازی", "🎮 Games menu", "🎮 Меню игр"), "gh:home")], _home_row(user)])
        return
    rows = [[btn(f"🎮 {p.display_name}", f"gh:send:{kind}:{p.id}")] for p in chunk]
    nav = []
    if page > 0:
        nav.append(btn(L(user, "◀️ قبلی", "◀️ Prev", "◀️ Назад"), f"gh:fr:{kind}:{page - 1}"))
    if (page + 1) * FRIENDS_PAGE < count:
        nav.append(btn(L(user, "▶️ بعدی", "▶️ Next", "▶️ Далее"), f"gh:fr:{kind}:{page + 1}"))
    if nav:
        rows.append(nav)
    rows.append([btn(L(user, "🎮 منوی بازی", "🎮 Games menu", "🎮 Меню игр"), "gh:home")])
    rows.append(_home_row(user))
    await _say(user, L(user, f"👥 کدوم دوستت رو به «{name}» دعوت کنم؟",
                       f"👥 Which friend should I invite to «{name}»?",
                       f"👥 Кого пригласить в «{name}»?"), rows)


async def send_friend_invite(user, kind: str, friend_id: int) -> None:
    from .limits import message_limiter
    if kind not in GAMES:
        await show_hub(user)
        return
    back = [[btn(L(user, "🎮 منوی بازی", "🎮 Games menu", "🎮 Меню игр"), "gh:home")], _home_row(user)]
    async with db.session_scope() as s:
        rel = (await s.execute(select(db.Friend).where(
            db.Friend.user_id == user.id, db.Friend.friend_id == friend_id))).scalar_one_or_none()
        friend = await s.get(db.User, friend_id)
        if not rel or not friend or friend.status != "active" or friend.id == user.id:
            await _say(user, L(user, "این دوست دیگه در لیستت نیست.", "That friend is no longer in your list.",
                               "Этого друга больше нет в списке."), back)
            return
        blocked = (await service.is_blocked(s, friend.id, user.id)
                   or await service.is_blocked(s, user.id, friend.id))
        if blocked or friend.bot_blocked or friend.age == 0 or not friend.accepted_rules_at:
            # never reveal a block — a neutral «not available»
            await _say(user, L(user, "😕 فعلاً امکان دعوت این دوست وجود نداره؛ می‌تونی با لینک یک‌بارمصرف دعوتش کنی.",
                               "😕 This friend can't be invited right now; try a one-time link instead.",
                               "😕 Сейчас этого друга нельзя пригласить; попробуйте ссылку."), back)
            return
        existing = (await s.execute(select(db.GameInvite).where(
            db.GameInvite.host_id == user.id, db.GameInvite.target_id == friend.id,
            db.GameInvite.status == "open", db.GameInvite.expires_at > db.utcnow()))).scalars().first()
        if existing and existing.game == kind:
            await _say(user, L(user, f"📨 دعوتت قبلاً برای «{friend.display_name}» فرستاده شده؛ منتظر جوابش باش.",
                               f"📨 «{friend.display_name}» already has your invite — waiting for a reply.",
                               f"📨 «{friend.display_name}» уже получил приглашение — ждём ответа."), back)
            return
        if not message_limiter.allow(f"gameinv:{user.id}", 6, 600):
            await _say(user, L(user, "⏳ چند دقیقه صبر کن و بعد دوباره دعوت بفرست.",
                               "⏳ Please wait a few minutes before sending more invites.",
                               "⏳ Подождите несколько минут."), back)
            return
        if existing:
            existing.status = "cancelled"  # one live invite per friend
        token = secrets.token_hex(8)
        s.add(db.GameInvite(token=token, host_id=user.id, game=kind, target_id=friend.id,
                            expires_at=db.utcnow() + FRIEND_INVITE_TTL))
        host_name = user.display_name
        fname = friend.display_name
    gname = game_name(friend, kind)
    # Spec §28: game notifications honour the preference — the invite row is
    # already created and stays valid (visible in the hub) regardless.
    async with db.session_scope() as _pref_s:
        from .bot import notify_allowed
        if not await notify_allowed(_pref_s, friend.id, "games"):
            await _say(user, L(user,
                "📨 دعوت ثبت شد؛ دوستت اعلان‌های بازی را خاموش کرده و دعوت در منوی بازی‌ها منتظر او می‌ماند.",
                "📨 Invite saved; your friend has game notifications off — it waits in their games menu.",
                "📨 Приглашение сохранено; у друга уведомления выключены — оно ждёт в меню игр."), back)
            return
    await _say(friend, L(
        friend,
        f"🎮 «{host_name}» از دوستانت تو رو به «{gname}» دعوت کرده!\n"
        f"{game_desc(friend, kind)}\n\nبا قبول دعوت، یه اتاق خصوصی برای شما دو نفر باز می‌شه (رایگان).",
        f"🎮 «{host_name}» invited you to «{gname}»!\n"
        f"{game_desc(friend, kind)}\n\nAccept to open a private room for you two (free).",
        f"🎮 «{host_name}» приглашает вас в «{gname}»!\n"
        f"{game_desc(friend, kind)}\n\nПримите, чтобы открыть приватную комнату (бесплатно).",
    ), [[btn(L(friend, "✅ قبول", "✅ Accept", "✅ Принять"), f"gi:join:{token}"),
         btn(L(friend, "❌ رد", "❌ Decline", "❌ Отклонить"), f"gi:no:{token}")]])
    await _say(user, L(
        user,
        f"📨 دعوت «{game_name(user, kind)}» برای «{fname}» فرستاده شد. وقتی قبول کنه، اتاق بازی برای هر دوتون باز می‌شه.",
        f"📨 Invite to «{game_name(user, kind)}» sent to «{fname}». The room opens as soon as they accept.",
        f"📨 Приглашение в «{game_name(user, kind)}» отправлено «{fname}». Комната откроется, когда он примет.",
    ), back)


async def decline(user, token: str) -> None:
    async with db.session_scope() as s:
        inv = await s.get(db.GameInvite, token)
        if not inv or inv.target_id != user.id or inv.status != "open":
            host = None
        else:
            inv.status = "declined"
            host = await s.get(db.User, inv.host_id)
            game = inv.game
    await _say(user, L(user, "باشه، دعوت رد شد.", "OK, invite declined.", "Хорошо, приглашение отклонено."),
               [_home_row(user)])
    if host:
        await _say(host, L(host, f"🙂 دوستت فعلاً نمی‌تونه «{game_name(host, game)}» بازی کنه.",
                           f"🙂 Your friend can't play «{game_name(host, game)}» right now.",
                           f"🙂 Друг сейчас не может сыграть в «{game_name(host, game)}»."),
                   [[btn(L(host, "🎮 منوی بازی", "🎮 Games menu", "🎮 Меню игр"), "gh:home")]])


# ----------------------------------------------------------------- join ----
async def join(user, token: str) -> None:
    """Consume an invite (link or friends list) and open the private room."""
    from . import bot
    lang_rows = [[btn(L(user, "🎮 بازی با دوستان", "🎮 Play with friends", "🎮 Играть с друзьями"), "gh:home")],
                 _home_row(user)]
    outcome = None
    host = None
    chat_id = None
    game = None
    async with db.session_scope() as s:
        inv = (await s.execute(select(db.GameInvite).where(db.GameInvite.token == token)
                               .with_for_update())).scalar_one_or_none()
        u = await s.get(db.User, user.id)
        if not inv:
            outcome = "invalid"
        elif inv.host_id == u.id:
            outcome = "self"
        elif inv.status != "open":
            outcome = "used"
        elif inv.expires_at <= db.utcnow():
            outcome = "expired"
        elif inv.target_id and inv.target_id != u.id:
            outcome = "not_yours"
        else:
            host = await s.get(db.User, inv.host_id)
            game = inv.game
            if (not host or host.status != "active" or host.bot_blocked
                    or await service.active_ban(s, host)
                    or await service.is_blocked(s, host.id, u.id)
                    or await service.is_blocked(s, u.id, host.id)):
                outcome = "unavailable"
            elif await service.active_chat_for(s, u.id):
                outcome = "you_busy"
            elif await service.active_chat_for(s, host.id):
                outcome = "host_busy"
            else:
                await s.execute(delete(db.QueueEntry).where(
                    db.QueueEntry.user_id.in_([u.id, host.id])))
                a, b = sorted((u.id, host.id))
                chat = db.Chat(user_a_id=a, user_b_id=b, kind="friend", age_group="friend",
                               cross_platform=u.platform != host.platform, status="active")
                s.add(chat)
                try:
                    await s.flush()
                except IntegrityError:
                    await s.rollback()
                    outcome = "you_busy"
                else:
                    inv.status = "used"
                    inv.used_by = u.id
                    inv.chat_id = chat.id
                    if u.state and not str(u.state.get("step", "")).startswith("adm"):
                        u.state = None
                    chat_id = chat.id
                    outcome = "ok"
    if outcome == "self":
        await _say(user, L(user, "🙂 این لینک دعوت خودته! برای دوستت بفرستش تا با هم بازی کنید.",
                           "🙂 That's your own invite link! Send it to a friend to play together.",
                           "🙂 Это ваша ссылка! Отправьте её другу."), lang_rows)
        return
    if outcome in ("invalid", "used", "expired", "not_yours", "unavailable"):
        msg = {
            "used": ("⌛ این لینک دعوت قبلاً استفاده شده (لینک‌ها یک‌بارمصرف‌اند). از دوستت بخواه یه لینک تازه بفرسته.",
                     "⌛ This invite was already used (links work once). Ask your friend for a fresh one.",
                     "⌛ Приглашение уже использовано (ссылки одноразовые). Попросите новое."),
            "expired": ("⌛ اعتبار این لینک دعوت تموم شده. از دوستت بخواه یه لینک تازه بفرسته.",
                        "⌛ This invite has expired. Ask your friend for a fresh one.",
                        "⌛ Срок приглашения истёк. Попросите новое."),
        }.get(outcome, ("😕 این دعوت معتبر نیست یا دیگه در دسترس نیست.",
                        "😕 This invite is invalid or no longer available.",
                        "😕 Приглашение недействительно или недоступно."))
        await _say(user, L(user, *msg), lang_rows)
        return
    if outcome == "you_busy":
        await _say(user, L(
            user,
            "💬 الان در یه گفتگوی دیگه هستی. اول اون رو تموم کن، بعد دکمهٔ زیر رو بزن تا وارد اتاق بازی بشی.",
            "💬 You're in another chat right now. End it first, then tap below to enter the game room.",
            "💬 Вы сейчас в другом чате. Завершите его и нажмите кнопку ниже."),
            [[btn(L(user, "🎮 ورود به اتاق بازی", "🎮 Enter the game room", "🎮 Войти в комнату"),
                  f"gi:join:{token}")]])
        return
    if outcome == "host_busy":
        await _say(user, L(
            user,
            "⏳ دوستت الان در گفتگوی دیگه‌ایه. بهش خبر دادم؛ کمی بعد دوباره دکمهٔ زیر رو بزن.",
            "⏳ Your friend is in another chat right now. I let them know — tap below again in a bit.",
            "⏳ Друг сейчас в другом чате. Я сообщил ему — попробуйте чуть позже."),
            [[btn(L(user, "🔁 دوباره امتحان کن", "🔁 Try again", "🔁 Попробовать снова"), f"gi:join:{token}")],
             _home_row(user)])
        await _say(host, L(
            host,
            f"🎮 دوستت لینک دعوت «{game_name(host, game)}» رو باز کرد ولی تو الان در گفتگوی دیگه‌ای هستی. "
            "گفتگو رو تموم کن تا دوستت بتونه وارد بشه (لینک هنوز معتبره).",
            f"🎮 Your friend opened your «{game_name(host, game)}» invite but you're in another chat. "
            "End it so they can join (the link is still valid).",
            f"🎮 Друг открыл приглашение в «{game_name(host, game)}», но вы в другом чате. "
            "Завершите его, чтобы друг смог войти (ссылка ещё действует)."))
        return
    # ---- ok: the private room is open -------------------------------------
    for person, other in ((host, user), (user, host)):
        await bot.send_controls(
            person, chat_id,
            text=bot.tr(person.language, "friend_room_panel_title", name=other.display_name))
    await start_game(host, chat_id, game)


async def start_game(host, chat_id: int, kind: str) -> None:
    from . import bot, social_games
    try:
        if kind in social_games.GAME_KINDS:
            gid = await social_games.start_now(chat_id, host.id, kind)
            await social_games.publish(gid)
        elif kind == "wyr":
            await bot.chat_wyr_flow(host)
        elif kind == "icebreaker":
            await bot.chat_icebreaker_flow(host)
    except Exception:  # noqa: BLE001 — the room itself is open either way
        log.exception("friend-room game start failed (%s)", kind)


# ------------------------------------------------------------- routing ----
async def handle(user, data: str) -> None:
    parts = data.split(":")
    ns, action = parts[0], parts[1] if len(parts) > 1 else ""
    if ns == "gi":
        token = parts[2] if len(parts) > 2 else ""
        if action == "join":
            await join(user, token)
        elif action == "no":
            await decline(user, token)
        return
    if action == "pick" and len(parts) == 3:
        await create_link(user, parts[2])
    elif action == "fr" and len(parts) == 4 and parts[3].isdigit():
        await show_friend_picker(user, parts[2], int(parts[3]))
    elif action == "send" and len(parts) == 4 and parts[3].isdigit():
        await send_friend_invite(user, parts[2], int(parts[3]))
    elif action == "mine":
        await show_mine(user)
    elif action == "cancel" and len(parts) == 3:
        await cancel_invite(user, parts[2])
    else:
        await show_hub(user)
