"""Consent-based, durable two-player games with stale-move protection."""

from datetime import timedelta
import secrets
from sqlalchemy import select, update
from . import db, service, commerce
from .config import RUNTIME
from .platform import PlatformError

LINES = (
    (0, 1, 2),
    (3, 4, 5),
    (6, 7, 8),
    (0, 3, 6),
    (1, 4, 7),
    (2, 5, 8),
    (0, 4, 8),
    (2, 4, 6),
)
GAME_KINDS = ("ttt", "coop", "compat")
PAID_KINDS = ("ttt", "compat")  # one coin per accepted game in anonymous chats
COMPAT_ROUND = 5
PUZZLES = (("۲ + ۳", "2 + 3", 5), ("۳ × ۲", "3 × 2", 6), ("۸ − ۴", "8 - 4", 4))


def _new_data(kind):
    if kind == "compat":
        from .compat_questions import QUESTIONS
        ids = secrets.SystemRandom().sample(range(len(QUESTIONS)), COMPAT_ROUND)
        return {"qs": ids, "ans": {}}
    return {"board": ".........", "round": 0}


def is_free(chat, kind):
    """Friend rooms are free; anonymous tic-tac-toe and compatibility cost one coin."""
    return kind not in PAID_KINDS or (getattr(chat, "kind", None) or "anon") == "friend"


async def start_now(chat_id, host_id, kind):
    """Friend rooms: the guest already consented by opening the invite, so the
    chosen game starts immediately (no extra accept step, never charged)."""
    if kind not in GAME_KINDS:
        raise commerce.ShopError("NOT_FOUND")
    async with db.session_scope() as s:
        await s.execute(
            update(db.SocialGame)
            .where(db.SocialGame.chat_id == chat_id,
                   db.SocialGame.status.in_(["invited", "playing"]))
            .values(status="cancelled")
        )
        game = db.SocialGame(
            id=secrets.token_hex(6),
            chat_id=chat_id,
            host_id=host_id,
            kind=kind,
            status="playing",
            expires_at=db.utcnow() + timedelta(minutes=30),
            data=_new_data(kind),
        )
        s.add(game)
        await s.flush()
        return game.id


async def invite(uid, kind):
    if kind not in GAME_KINDS:
        raise commerce.ShopError("NOT_FOUND")
    async with db.session_scope() as s:
        chat = await service.active_chat_for(s, uid)
        if not chat:
            raise commerce.ShopError("STALE")
        users = await commerce.lock_users(s, [chat.user_a_id, chat.user_b_id])
        target_id = chat.user_b_id if uid == chat.user_a_id else chat.user_a_id
        if await s.get(db.ChatRequestBlock, (chat.id, target_id)):
            raise commerce.ShopError("REQUESTS_PAUSED")
        if not await commerce.allowed_pair(
            s, users[chat.user_a_id], users[chat.user_b_id]
        ):
            raise commerce.ShopError("UNAVAILABLE")
        existing = (
            await s.execute(
                select(db.SocialGame)
                .where(
                    db.SocialGame.chat_id == chat.id,
                    db.SocialGame.status.in_(["invited", "playing"]),
                    db.SocialGame.expires_at > db.utcnow(),
                )
                .limit(1)
            )
        ).scalar_one_or_none()
        if existing:
            # re-send the running game's card to the requester at the bottom
            # of the conversation instead of silently editing an old message
            if uid == chat.user_a_id:
                existing.message_a = None
            else:
                existing.message_b = None
            return existing.id
        if kind == "coop" and (chat.kind or "anon") != "friend":
            p = await commerce.profile(s, uid)
            if p.game_trial_used and not await commerce.owns(s, uid, "games"):
                raise commerce.ShopError("LOCKED")
        game = db.SocialGame(
            id=secrets.token_hex(6),
            chat_id=chat.id,
            host_id=uid,
            kind=kind,
            expires_at=db.utcnow() + timedelta(minutes=20),
            data=_new_data(kind),
        )
        s.add(game)
        await s.flush()
        return game.id


async def act(uid, gid, version, action):
    async with db.session_scope() as s:
        g = (
            await s.execute(
                select(db.SocialGame).where(db.SocialGame.id == gid).with_for_update()
            )
        ).scalar_one_or_none()
        if not g or g.expires_at <= db.utcnow():
            raise commerce.ShopError("STALE")
        # Compatibility answers are simultaneous: the partner's answer bumps
        # the version, so a compat answer is validated by its question index
        # instead of the global version (stale/double taps are ignored).
        compat_answer = g.kind == "compat" and g.status == "playing" and action.startswith("q")
        if g.version != version and not compat_answer:
            raise commerce.ShopError("STALE")
        chat = await s.get(db.Chat, g.chat_id)
        if (
            not chat
            or chat.status != "active"
            or uid not in (chat.user_a_id, chat.user_b_id)
        ):
            raise commerce.ShopError("STALE")
        users = await commerce.lock_users(s, [chat.user_a_id, chat.user_b_id])
        if not await commerce.allowed_pair(
            s, users[chat.user_a_id], users[chat.user_b_id]
        ):
            raise commerce.ShopError("UNAVAILABLE")
        chat.last_activity_at = db.utcnow()  # playing counts as chat activity
        if action == "stop":
            g.status = "cancelled"
        elif g.status == "invited":
            if await s.get(db.ChatRequestBlock, (chat.id, uid)):
                raise commerce.ShopError("REQUESTS_PAUSED")
            if uid == g.host_id or action != "accept":
                raise commerce.ShopError("STALE")
            if not is_free(chat, g.kind):
                charged = await service.debit(s, users[g.host_id], 1, "game_cost",
                                              "هزینه شروع بازی", reference_id=g.id,
                                              idempotency_key=f"game_start:{g.id}")
                if charged is None:
                    raise commerce.ShopError("BALANCE")
            elif g.kind == "coop" and (chat.kind or "anon") != "friend":
                p = await commerce.profile(s, g.host_id)
                if p.game_trial_used and not await commerce.owns(s, g.host_id, "games"):
                    raise commerce.ShopError("LOCKED")
                p.game_trial_used = True
            g.status = "playing"
        elif g.status == "playing":
            data = dict(g.data)
            if g.kind == "compat":
                from .compat_questions import QUESTIONS
                answers = {k: list(v) for k, v in (data.get("ans") or {}).items()}
                mine = answers.setdefault(str(uid), [])
                try:
                    pos_s, opt_s = action[1:].split("_", 1)
                    pos, opt = int(pos_s), int(opt_s)
                except ValueError:
                    raise commerce.ShopError("MOVE")
                if pos != len(mine) or pos >= len(data["qs"]):
                    raise commerce.ShopError("QUIET")  # double tap / old card
                if not 0 <= opt < len(QUESTIONS[data["qs"][pos]]["options"]):
                    raise commerce.ShopError("MOVE")
                mine.append(opt)
                data["ans"] = answers
                if all(len(answers.get(str(p), [])) >= len(data["qs"])
                       for p in (chat.user_a_id, chat.user_b_id)):
                    g.status = "won"
                g.data = data
                g.version += 1
                return g.id
            if g.kind == "ttt":
                board = list(data["board"])
                expected = (
                    chat.user_a_id
                    if board.count("X") == board.count("O")
                    else chat.user_b_id
                )
                if (
                    uid != expected
                    or not action.isdigit()
                    or not 0 <= int(action) < 9
                    or board[int(action)] != "."
                ):
                    raise commerce.ShopError("MOVE")
                board[int(action)] = "X" if uid == chat.user_a_id else "O"
                data["board"] = "".join(board)
                if any(
                    board[a] != "." and board[a] == board[b] == board[c]
                    for a, b, c in LINES
                ):
                    g.status = "won"
                    data["winner"] = uid
                elif "." not in board:
                    g.status = "draw"
            else:
                round_no = data["round"]
                answerer = chat.user_b_id if round_no % 2 == 0 else chat.user_a_id
                if uid != answerer or action != str(PUZZLES[round_no][2]):
                    raise commerce.ShopError("MOVE")
                data["round"] += 1
                if data["round"] == len(PUZZLES):
                    g.status = "won"
            g.data = data
        else:
            raise commerce.ShopError("STALE")
        g.version += 1
        return g.id


_FA_DIGITS = str.maketrans("0123456789", "۰۱۲۳۴۵۶۷۸۹")


def num(user, n):
    return str(n).translate(_FA_DIGITS) if user.language == "fa" else str(n)


def compat_score(g, chat):
    """(matches, total, percent) of a finished/partial compatibility round."""
    ans = (g.data or {}).get("ans") or {}
    a = ans.get(str(chat.user_a_id), [])
    b = ans.get(str(chat.user_b_id), [])
    total = len((g.data or {}).get("qs") or []) or COMPAT_ROUND
    matches = sum(1 for x, y in zip(a, b) if x == y)
    return matches, total, round(100 * matches / total)


def _render_compat(g, chat, user, L, B, end, title):
    from .compat_questions import QUESTIONS, text_of
    lang = user.language
    data = g.data or {}
    qs = data.get("qs") or []
    ans = data.get("ans") or {}
    other_id = chat.user_b_id if user.id == chat.user_a_id else chat.user_a_id
    mine = ans.get(str(user.id), [])
    theirs = ans.get(str(other_id), [])
    total = len(qs)
    if g.status == "won":
        matches, total, pct = compat_score(g, chat)
        lines = [title, ""]
        for i, qid in enumerate(qs):
            entry = QUESTIONS[qid]
            mine_txt = text_of(entry["options"][mine[i]], lang) if i < len(mine) else "—"
            their_txt = text_of(entry["options"][theirs[i]], lang) if i < len(theirs) else "—"
            same = i < len(mine) and i < len(theirs) and mine[i] == theirs[i]
            lines.append(f"{'✅' if same else '❌'} {num(user, i + 1)}. {text_of(entry['q'], lang)}")
            lines.append(L(f"   تو: {mine_txt}", f"   You: {mine_txt}", f"   Вы: {mine_txt}"))
            lines.append(L(f"   هم‌بازی: {their_txt}", f"   Partner: {their_txt}",
                           f"   Партнёр: {their_txt}"))
        lines.append("")
        p = num(user, pct)
        verdict = (
            L("🔥 هم‌فکرِ هم‌فکر!", "🔥 Perfect match!", "🔥 Идеальное совпадение!") if pct >= 80
            else L("😊 تفاهم خوبی دارید!", "😊 Great understanding!", "😊 Хорошее взаимопонимание!") if pct >= 60
            else L("🙂 بد نیست؛ بیشتر آشنا شید!", "🙂 Not bad — get to know each other!",
                   "🙂 Неплохо — узнайте друг друга лучше!") if pct >= 40
            else L("🌶 تفاوت‌ها جذابش می‌کنه!", "🌶 Opposites attract!", "🌶 Противоположности притягиваются!")
        )
        lines.append(L(f"💞 شما {p}٪ تفاهم دارید", f"💞 You are {p}% compatible",
                       f"💞 Ваша совместимость: {p}%"))
        lines.append(verdict)
        again = [{"text": L("🔁 یه دور دیگه", "🔁 Another round", "🔁 Ещё раунд"),
                  "callback_data": "m:game:compat"}]
        return "\n".join(lines), [again]
    progress = L(
        f"هم‌بازی: {num(user, len(theirs))}/{num(user, total)} جواب داده",
        f"Partner answered {len(theirs)}/{total}",
        f"Партнёр ответил: {len(theirs)}/{total}",
    )
    if len(mine) >= total:
        return (
            title + "\n\n"
            + L("✅ جواب‌هات ثبت شد! منتظر هم‌بازی…",
                "✅ Your answers are in! Waiting for your partner…",
                "✅ Ответы приняты! Ждём партнёра…")
            + "\n" + progress
            + "\n" + L("وقتی هر دو تموم کنید، جواب‌ها کنار هم نمایش داده می‌شن.",
                        "When you both finish, all answers are revealed side by side.",
                        "Когда оба закончите, ответы покажут рядом."),
            [end],
        )
    pos = len(mine)
    entry = QUESTIONS[qs[pos]]
    text = (
        title + f" · {num(user, pos + 1)}/{num(user, total)}\n\n"
        + "❓ " + text_of(entry["q"], lang) + "\n\n"
        + L("جوابت رو انتخاب کن؛ هم‌بازی تا آخر بازی جوابت رو نمی‌بینه.",
            "Pick your answer — your partner sees it only at the end.",
            "Выберите ответ — партнёр увидит его только в конце.")
        + "\n" + progress
    )
    rows = [[B(text_of(opt, lang), f"q{pos}_{i}")] for i, opt in enumerate(entry["options"])]
    return text, rows + [end]


def render(g, chat, user):
    L = lambda fa, en, ru=None: commerce.local(user, fa, en, ru)
    base = f"g:{g.id}:{g.version}:"
    B = lambda label, action: {"text": label, "callback_data": base + action}
    end = [B(L("⏹ پایان بازی", "⏹ End game", "⏹ Завершить"), "stop")]
    title = {
        "ttt": L("🎮 دوز", "🎮 Tic-tac-toe", "🎮 Крестики-нолики"),
        "compat": L("💞 تست تفاهم", "💞 Compatibility test", "💞 Тест совместимости"),
    }.get(g.kind) or L("🧩 رمز مشترک", "🧩 Shared code", "🧩 Общий код")
    if g.kind == "compat" and g.status in ("playing", "won"):
        return _render_compat(g, chat, user, L, B, end, title)
    if g.status == "invited":
        rows = (
            [end]
            if user.id == g.host_id
            else [[B(L("✅ قبول دعوت", "✅ Accept", "✅ Принять"), "accept"),
                   B(L("❌ رد دعوت", "❌ Decline", "❌ Отклонить"), "stop")]]
        )
        if not is_free(chat, g.kind):
            note = L(
                "دعوت بازی؛ با پذیرش، ۱ سکه از دعوت‌کننده کسر می‌شود. مهمان هزینه‌ای نمی‌پردازد.",
                "The game starts on acceptance and costs the host one coin. The guest plays free.",
                "Игра начнётся после согласия; с пригласившего спишется одна монета.",
            )
        else:
            note = L(
                "دعوت بازی؛ شروع با پذیرش هم‌بازی. بازی‌های اتاق دوستان رایگان‌اند.",
                "Game invitation; starts on acceptance. Friend-room games are free.",
                "Игра начнётся после согласия; игры в комнате друзей бесплатны.",
            )
        if user.id == g.host_id:
            note += "\n" + L("⏳ منتظر پذیرش هم‌بازی…", "⏳ Waiting for your partner…",
                              "⏳ Ждём согласия…")
        return title + "\n" + note, rows
    if g.status not in {"playing"}:
        if g.status == "won" and g.kind == "ttt":
            result = (
                L("🏆 تو برنده شدی!", "🏆 You won!", "🏆 Вы выиграли!")
                if g.data.get("winner") == user.id
                else L(
                    "بازی تمام شد؛ هم‌چت برنده شد.",
                    "Your partner won.",
                    "Собеседник выиграл.",
                )
            )
        else:
            result = (
                L(
                    "✅ چالش با همکاری شما حل شد!",
                    "✅ Solved together!",
                    "✅ Решено вместе!",
                )
                if g.status == "won"
                else L(
                    "بازی پایان یافت؛ گفتگو ادامه دارد.",
                    "Game ended; the chat continues.",
                    "Игра окончена; чат продолжается.",
                )
            )
        return title + "\n" + result, []
    if g.kind == "ttt":
        board = g.data["board"]
        expected = (
            chat.user_a_id if board.count("X") == board.count("O") else chat.user_b_id
        )
        text = (
            L("نوبت توست", "Your turn", "Ваш ход")
            if expected == user.id
            else L("منتظر حرکت هم‌چت…", "Waiting for partner…", "Ход собеседника…")
        )
        text += " · " + ("❌" if user.id == chat.user_a_id else "⭕")
        rows = [
            [
                B({"X": "❌", "O": "⭕", ".": "▫️"}[board[i]], str(i))
                for i in range(j, j + 3)
            ]
            for j in (0, 3, 6)
        ]
        return title + "\n" + text, rows + [end]
    round_no = g.data["round"]
    answerer = chat.user_b_id if round_no % 2 == 0 else chat.user_a_id
    if user.id != answerer:
        clue = PUZZLES[round_no][0 if user.language == "fa" else 1]
        return title + f" · {round_no+1}/3\n" + L(
            "سرنخ را در گفتگو برای هم‌چت توضیح بده: ",
            "Explain this clue to your partner in the chat: ",
            "Объясните подсказку собеседнику: ",
        ) + clue, [end]
    return title + f" · {round_no+1}/3\n" + L(
        "سرنخ دست هم‌چت است؛ با هم جواب را پیدا کنید.",
        "Your partner has the clue. Solve it together.",
        "Подсказка у собеседника. Решите вместе.",
    ), [[B(str(i), str(i)) for i in range(j, j + 3)] for j in (1, 4, 7)] + [end]


import asyncio
import weakref

_render_locks = weakref.WeakValueDictionary()


async def publish(gid):
    lock = _render_locks.get(gid)
    if lock is None:
        lock = asyncio.Lock()
        _render_locks[gid] = lock
    async with lock:
        await _publish(gid)


async def _publish(gid):
    # Persist per-player message IDs; edit the same inline 3x3 board on each move.
    async with db.session_scope() as s:
        g = await s.get(db.SocialGame, gid)
        if not g:
            return
        chat = await s.get(db.Chat, g.chat_id)
        if not chat:
            return
        if chat.status != "active" or g.expires_at <= db.utcnow():
            return
        users = [
            await s.get(db.User, chat.user_a_id),
            await s.get(db.User, chat.user_b_id),
        ]
        snapshots = [
            (u, *render(g, chat, u), g.message_a if i == 0 else g.message_b)
            for i, u in enumerate(users)
        ]
    ids = []
    for user, text, keyboard, mid in snapshots:
        adp = RUNTIME.get(f"adapter_{user.platform}")
        if not adp:
            continue
        try:
            if mid:
                await adp.edit_message(
                    user.platform_user_id, mid, text, keyboard=keyboard
                )
                if not keyboard:
                    await adp.edit_reply_markup(user.platform_user_id, mid, [], optional=True)
            else:
                res = await adp.send_message(
                    user.platform_user_id, text, keyboard=keyboard
                )
                ids.append((user.id, (res or {}).get("message_id")))
        except PlatformError as exc:
            # Deleted/too-old boards can be recreated from durable state. Do
            # not duplicate on a transient error or "message not modified".
            missing = any(
                phrase in exc.description.lower()
                for phrase in (
                    "message to edit not found",
                    "message can't be edited",
                    "message_id_invalid",
                )
            )
            if mid and exc.error_code == 400 and missing:
                try:
                    res = await adp.send_message(
                        user.platform_user_id, text, keyboard=keyboard
                    )
                    ids.append((user.id, (res or {}).get("message_id")))
                except PlatformError:
                    pass
    async with db.session_scope() as s:
        current = await s.get(db.SocialGame, gid)
        if not current:
            return
        for uid, mid in ids:
            if uid == chat.user_a_id:
                current.message_a = mid
            else:
                current.message_b = mid
        # Per-game render lock keeps both boards ordered; every move is version-checked.
