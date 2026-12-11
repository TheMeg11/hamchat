"""Consent-based, durable multiplayer chat games with stale-move protection.

Overhaul 2026-12-09 (spec §9–§13): the in-chat activity menu exposes exactly
eight activities — compat test, tic-tac-toe («دوز»), cooperation, truth or
dare, ask a question, guess, common ground and my mood.  Every activity has
persistent state in ``social_games`` (or ``chat_question_log`` for the direct
question cycle), participation validation, version-guarded transitions,
decline/cancel, expiry, chat-bound authorisation and duplicate-action
protection.  Friend rooms play everything free; in anonymous chats starting
tic-tac-toe or the compatibility test charges the inviter exactly one coin
after (and only after) the guest accepts.

Callback namespace: ``g:<id>:<version>:<action>`` (``m:game:<kind>`` creates).
"""
from __future__ import annotations

import secrets
import unicodedata
import re as _re
from datetime import timedelta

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

# The eight primary activities (spec §9).  Order = menu order.
GAME_KINDS = ("compat", "ttt", "coop", "truthdare", "askq", "guess", "common", "mood")

# Exact display names with emojis (fa, en, ru).
KIND_LABELS: dict[str, tuple] = {
    "compat":    ("💞 تست تفاهم", "💞 Compatibility test", "💞 Тест совместимости"),
    "ttt":       ("⭕ دوز", "⭕ Tic-tac-toe", "⭕ Крестики-нолики"),
    "coop":      ("🤝 همکاری", "🤝 Cooperation", "🤝 Сотрудничество"),
    "truthdare": ("🎭 جرئت یا حقیقت", "🎭 Truth or Dare", "🎭 Правда или действие"),
    "askq":      ("❓ سؤال بپرس", "❓ Ask a question", "❓ Задать вопрос"),
    "guess":     ("🤔 حدس بزن", "🤔 Guess", "🤔 Угадай"),
    "common":    ("🧩 نقطه مشترک", "🧩 Common Ground", "🧩 Общая точка"),
    "mood":      ("😊 حال‌وهوای من", "😊 My Mood", "😊 Моё настроение"),
}

# In anonymous chats these kinds charge the INVITER one coin on acceptance.
FEE_KINDS = {"ttt", "compat"}
ENTRY_FEE_COINS = 1
# Co-op keeps its established entitlement rule (one free hosted trial, then
# the Games entitlement) in anonymous chats; friend rooms stay free.
PAID_KINDS = {"coop"}
COMPAT_ROUND = 5
COMMON_ROUND = 5
MOOD_ROUND = 3
GUESS_ROUND = 3
TRUTHDARE_TURNS = 6
# Cooperation challenges come from the cooperation content bank (spec §10/§12)
# — the old built-in arithmetic placeholders are gone.  Each round shows one
# challenge; BOTH players complete it together (visible cooperative activity).
COOP_ROUND = 5

GUESS_POINTS_BY_CLUE = (3, 2, 1)


def kind_name(user, kind: str) -> str:
    labels = KIND_LABELS.get(kind)
    if not labels:
        return kind
    return labels[{"fa": 0, "en": 1, "ru": 2}.get(user.language, 0)]


def _norm_answer(s: str) -> str:
    s = unicodedata.normalize("NFKC", s or "").replace("\u200c", " ")
    s = _re.sub(r"\s+", " ", s).strip().casefold()
    return s.strip(" ?.!؟")


def _new_data(kind):
    if kind == "compat":
        from .compat_questions import QUESTIONS
        ids = secrets.SystemRandom().sample(range(len(QUESTIONS)), COMPAT_ROUND)
        return {"qs": ids, "ans": {}}
    if kind == "ttt":
        return {"board": ".........", "round": 0}
    if kind == "coop":
        from . import content_banks
        ids = secrets.SystemRandom().sample(
            range(content_banks.count("coop")), COOP_ROUND)
        return {"round": 0, "oks": [], "qs": ids}
    if kind == "truthdare":
        return {"n": 0, "turn": None, "qid": None, "mode": None, "log": []}
    if kind == "guess":
        from . import content_banks
        ids = secrets.SystemRandom().sample(
            range(content_banks.count("guess")), GUESS_ROUND)
        return {"qs": ids, "round": 0, "clue": 0, "scores": {}, "tries": []}
    if kind == "common":
        from . import content_banks
        ids = secrets.SystemRandom().sample(
            range(content_banks.count("common")), COMMON_ROUND)
        return {"qs": ids, "ans": {}}
    if kind == "mood":
        from . import content_banks
        ids = secrets.SystemRandom().sample(
            range(content_banks.count("mood")), MOOD_ROUND)
        return {"qs": ids, "picks": {}}
    return {"board": ".........", "round": 0}


def is_free(chat, kind):
    """Friend rooms play everything free.  Anonymous chats: ttt/compat pay the
    one-coin entry fee on acceptance; co-op keeps the entitlement rule; every
    other activity is free."""
    return kind not in PAID_KINDS or (getattr(chat, "kind", None) or "anon") == "friend"


def entry_fee(chat, kind) -> int:
    if (getattr(chat, "kind", None) or "anon") == "friend":
        return 0
    return ENTRY_FEE_COINS if kind in FEE_KINDS else 0


# ------------------------------------------------- request pause (§11) ------
async def requests_paused(session, chat_id: int, user_id: int) -> bool:
    row = (await session.execute(select(db.ChatRequestPref).where(
        db.ChatRequestPref.chat_id == chat_id,
        db.ChatRequestPref.user_id == user_id))).scalar_one_or_none()
    return bool(row and row.paused)


async def set_requests_paused(session, chat_id: int, user_id: int, paused: bool):
    row = (await session.execute(select(db.ChatRequestPref).where(
        db.ChatRequestPref.chat_id == chat_id,
        db.ChatRequestPref.user_id == user_id))).scalar_one_or_none()
    if row:
        row.paused = paused
        row.updated_at = db.utcnow()
    else:
        session.add(db.ChatRequestPref(
            chat_id=chat_id, user_id=user_id, paused=paused))
    await session.flush()


# --------------------------------------------------------- entry points -----
async def charge_entry(session, game, chat) -> None:
    """One idempotent coin charge to the inviter when the game really starts."""
    fee = entry_fee(chat, game.kind)
    if fee <= 0:
        return
    users = await commerce.lock_users(session, [game.host_id])
    host = users[game.host_id]
    txn = await service.debit(
        session, host, fee, "game_entry", f"ورودی بازی {game.kind}",
        reference_id=game.id, idempotency_key=f"game:{game.id}:entry")
    if txn is None:
        raise commerce.ShopError("BALANCE")


async def start_now(chat_id, host_id, kind):
    """Friend rooms: the guest consented by opening the invite; start free."""
    if kind not in GAME_KINDS or kind == "askq":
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
    if kind == "askq":
        # Ask-a-Question is instant — never an invitation.
        raise commerce.ShopError("NOT_FOUND")
    if kind not in GAME_KINDS:
        raise commerce.ShopError("NOT_FOUND")
    async with db.session_scope() as s:
        chat = await service.active_chat_for(s, uid)
        if not chat:
            raise commerce.ShopError("STALE")
        users = await commerce.lock_users(s, [chat.user_a_id, chat.user_b_id])
        if not await commerce.allowed_pair(
            s, users[chat.user_a_id], users[chat.user_b_id]
        ):
            raise commerce.ShopError("UNAVAILABLE")
        partner_id = chat.user_b_id if chat.user_a_id == uid else chat.user_a_id
        # Spec §11: the invited partner may pause requests in this conversation.
        if await requests_paused(s, chat.id, partner_id):
            raise commerce.ShopError("REQUESTS_PAUSED")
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
            # re-send the running game's card to the requester instead of
            # silently editing an old message
            if uid == chat.user_a_id:
                existing.message_a = None
            else:
                existing.message_b = None
            return existing.id
        # Validate affordability BEFORE persisting/publishing an invitation.
        # Do not charge/reserve here; acceptance still performs the atomic
        # debit because the host may spend their coins in the meantime.
        if users[uid].coin_balance < await service.fee_policy.fee_amount(
                s, uid, entry_fee(chat, kind), "game_entry"):
            raise commerce.ShopError("BALANCE")
        if not is_free(chat, kind):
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
        if kind == "truthdare":
            game.data["turn"] = uid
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
        # Compatibility and common-ground answers are simultaneous: the
        # partner's answer bumps the version, so those answers are validated
        # by their question index instead of the global version.
        sim_answer = (g.kind in ("compat", "common", "mood") and g.status == "playing"
                      and (action.startswith("q") or action.startswith("p")))
        # Cooperative completion presses are simultaneous as well.
        coop_ok = (g.kind == "coop" and g.status == "playing" and action == "ok")
        if g.version != version and not (sim_answer or coop_ok):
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
            partner_id = chat.user_b_id if chat.user_a_id == uid else chat.user_a_id
            if action == "decline":
                # Spec §11: visible ❌ رد — decline is free and final.
                if uid == g.host_id:
                    raise commerce.ShopError("STALE")
                g.status = "cancelled"
                g.data = {**(g.data or {}), "declined_by": uid}
            elif uid == g.host_id or action != "accept":
                raise commerce.ShopError("STALE")
            else:
                # Acceptance re-checks the pause setting (stale callbacks must
                # not bypass it) and charges exactly once, only now.
                if await requests_paused(s, chat.id, uid):
                    raise commerce.ShopError("REQUESTS_PAUSED")
                if not is_free(chat, g.kind):
                    p = await commerce.profile(s, g.host_id)
                    if p.game_trial_used and not await commerce.owns(s, g.host_id, "games"):
                        raise commerce.ShopError("LOCKED")
                await charge_entry(s, g, chat)
                if not is_free(chat, g.kind):
                    p = await commerce.profile(s, g.host_id)
                    if not await commerce.owns(s, g.host_id, "games"):
                        p.game_trial_used = True
                g.status = "playing"
                if g.kind == "truthdare":
                    g.data = {**(g.data or {}), "turn": g.host_id}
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
            if g.kind == "common":
                from . import content_banks
                answers = {k: list(v) for k, v in (data.get("ans") or {}).items()}
                mine = answers.setdefault(str(uid), [])
                try:
                    pos_s, opt_s = action[1:].split("_", 1)
                    pos, opt = int(pos_s), int(opt_s)
                except ValueError:
                    raise commerce.ShopError("MOVE")
                if pos != len(mine) or pos >= len(data["qs"]):
                    raise commerce.ShopError("QUIET")
                entry = content_banks.entry("common", data["qs"][pos])
                if not 0 <= opt < len(entry.get("options") or []):
                    raise commerce.ShopError("MOVE")
                mine.append(opt)
                data["ans"] = answers
                if all(len(answers.get(str(p), [])) >= len(data["qs"])
                       for p in (chat.user_a_id, chat.user_b_id)):
                    g.status = "won"
                g.data = data
                g.version += 1
                return g.id
            if g.kind == "mood":
                picks = {k: list(v) for k, v in (data.get("picks") or {}).items()}
                mine = picks.setdefault(str(uid), [])
                try:
                    pos_s, opt_s = action[1:].split("_", 1)
                    pos, opt = int(pos_s), int(opt_s)
                except ValueError:
                    raise commerce.ShopError("MOVE")
                if pos != len(mine) or pos >= len(data["qs"]):
                    raise commerce.ShopError("QUIET")
                if not 0 <= opt < 8:
                    raise commerce.ShopError("MOVE")
                mine.append(opt)
                data["picks"] = picks
                if all(len(picks.get(str(p), [])) >= len(data["qs"])
                       for p in (chat.user_a_id, chat.user_b_id)):
                    g.status = "won"
                g.data = data
                g.version += 1
                return g.id
            if g.kind == "truthdare":
                turn = data.get("turn")
                if action == "done":
                    if uid != turn:
                        raise commerce.ShopError("QUIET")
                    data["log"].append({"qid": data.get("qid"),
                                        "mode": data.get("mode"), "by": uid})
                    data["n"] = int(data.get("n", 0)) + 1
                    data["qid"] = None
                    data["mode"] = None
                    data["turn"] = (chat.user_b_id if turn == chat.user_a_id
                                    else chat.user_a_id)
                    if data["n"] >= TRUTHDARE_TURNS:
                        g.status = "won"
                        data["turn"] = None
                elif action in ("mode:truth", "mode:dare"):
                    if uid != turn or data.get("qid") is not None:
                        raise commerce.ShopError("QUIET")
                    from . import content_banks
                    mode = action.split(":", 1)[1]
                    rows = [e for e in content_banks.entries("truthdare")
                            if e.get("type") == mode]
                    pick = secrets.choice(rows)
                    data["mode"] = mode
                    data["qid"] = pick["id"]
                else:
                    raise commerce.ShopError("MOVE")
                g.data = data
                g.version += 1
                return g.id
            if g.kind == "guess":
                if action == "clue":
                    if int(data.get("clue", 0)) >= 2:
                        raise commerce.ShopError("QUIET")
                    data["clue"] = int(data.get("clue", 0)) + 1
                elif action == "guessbox":
                    # Hand the guessing input to the bot FSM (text entry).
                    users[uid].state = {"step": "game_guess", "gid": gid}
                else:
                    raise commerce.ShopError("MOVE")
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
            elif g.kind == "coop":
                # Both players complete each bank challenge together; a second
                # press of the same player is a quiet no-op (double tap).
                oks = list(data.get("oks") or [])
                if uid in oks:
                    raise commerce.ShopError("QUIET")
                oks.append(uid)
                data["oks"] = oks
                if {chat.user_a_id, chat.user_b_id} <= set(oks):
                    data["round"] = int(data.get("round", 0)) + 1
                    data["oks"] = []
                    if data["round"] >= len(data.get("qs") or []) or data["round"] >= COOP_ROUND:
                        g.status = "won"
            else:
                raise commerce.ShopError("MOVE")
            g.data = data
        else:
            raise commerce.ShopError("STALE")
        g.version += 1
        return g.id


async def submit_guess(uid, gid, text: str) -> dict:
    """Validate a typed guess for the Guess game (called from the bot FSM).

    Returns a result dict: ``{"outcome": "correct"|"wrong"|"stale", ...}``.
    """
    async with db.session_scope() as s:
        g = (await s.execute(select(db.SocialGame).where(
            db.SocialGame.id == gid).with_for_update())).scalar_one_or_none()
        if (not g or g.kind != "guess" or g.status != "playing"
                or g.expires_at <= db.utcnow()):
            return {"outcome": "stale"}
        chat = await s.get(db.Chat, g.chat_id)
        if not chat or chat.status != "active" or uid not in (chat.user_a_id, chat.user_b_id):
            return {"outcome": "stale"}
        from . import content_banks
        data = dict(g.data)
        entry = content_banks.entry("guess", data["qs"][data["round"]])
        answer = entry["answer"]
        guess = _norm_answer(text)
        correct = any(_norm_answer(answer[loc]) == guess for loc in ("fa", "en", "ru"))
        scores = {k: int(v) for k, v in (data.get("scores") or {}).items()}
        if correct:
            clue = int(data.get("clue", 0))
            scores[str(uid)] = scores.get(str(uid), 0) + GUESS_POINTS_BY_CLUE[min(clue, 2)]
            data["scores"] = scores
            data["last"] = {"winner": uid, "answer": answer}
            data["round"] = int(data.get("round", 0)) + 1
            data["clue"] = 0
            data["tries"] = []
            if data["round"] >= GUESS_ROUND:
                g.status = "won"
            g.data = data
            g.version += 1
            return {"outcome": "correct", "answer": answer, "scores": scores}
        tries = list(data.get("tries") or [])
        tries.append({"by": uid, "text": text[:60]})
        data["tries"] = tries
        if int(data.get("clue", 0)) < 2:
            data["clue"] = int(data.get("clue", 0)) + 1
        g.data = data
        g.version += 1
        return {"outcome": "wrong"}


# ------------------------------------------------- ask a question (§12) -----
async def send_shared_question(user) -> None:
    """Immediately send one fresh shared question to BOTH participants.

    Each side receives the same question in their own language.  The per-chat
    cycle guarantees no repetition until the bank is exhausted.
    """
    from . import content_banks
    from . import bot as _bot
    async with db.session_scope() as s:
        chat = await service.active_chat_for(s, user.id)
        if not chat:
            raise commerce.ShopError("STALE")
        pick = await content_banks.pick_fresh(s, chat.id, "askq")
        if pick is None:
            raise commerce.ShopError("STALE")
        others = [await s.get(db.User, chat.user_a_id),
                  await s.get(db.User, chat.user_b_id)]
        cid = chat.id
        lines = {}
        for u in others:
            lines[u.id] = (
                "❓ " + content_banks.text(pick, u.language) + "\n\n"
                + commerce.local(
                    u,
                    "هر دوتاتون تو همین گفتگو جواب بدید؛ بعدی رو با دوباره زدن همین دکمه بگیرید.",
                    "You both answer right here in the chat; tap the same button again for the next one.",
                    "Отвечайте обоюдно прямо в чате; нажмите кнопку снова для следующего.",
                )
            )
    for u in others:
        rows = [[{"text": commerce.local(u, "❓ سؤال بعدی", "❓ Next question",
                                         "❓ Следующий вопрос"),
                  "callback_data": "m:game:askq"}],
                [{"text": commerce.local(u, "↩️ بازگشت به چت", "↩️ Back to chat",
                                         "↩️ Назад в чат"),
                  "callback_data": "chat_back"}]]
        await _bot.send(u, lines[u.id], keyboard=rows, kind="chat", chat_id=cid)


# ----------------------------------------------------------- rendering ------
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


def _render_common(g, chat, user, L, B, end, title):
    from . import content_banks
    data = g.data or {}
    qs = data.get("qs") or []
    ans = data.get("ans") or {}
    other_id = chat.user_b_id if user.id == chat.user_a_id else chat.user_a_id
    mine = ans.get(str(user.id), [])
    theirs = ans.get(str(other_id), [])
    total = len(qs)
    if g.status == "won":
        lines = [title, "",
                 L("🧩 نتیجهٔ نقطهٔ مشترک شما:",
                   "🧩 Your common ground:",
                   "🧩 Ваша общая точка:"), ""]
        found = 0
        for i, qid in enumerate(qs):
            entry = content_banks.entry("common", qid)
            same = i < len(mine) and i < len(theirs) and mine[i] == theirs[i]
            if same:
                found += 1
            opt_txt = ""
            if i < len(mine):
                opts = content_banks.options(entry, user.language)
                if 0 <= mine[i] < len(opts):
                    opt_txt = opts[mine[i]]
            lines.append(f"{'✅' if same else '❌'} {content_banks.text(entry, user.language)}"
                         + (f"  «{opt_txt}»" if opt_txt else ""))
        lines.append("")
        lines.append(L(f"✨ {num(user, found)} نقطهٔ مشترک پیدا شد!",
                       f"✨ You share {found} answers!",
                       f"✨ Совпавших ответов: {found}!"))
        again = [{"text": L("🔁 یه دور دیگه", "🔁 Another round", "🔁 Ещё раунд"),
                  "callback_data": "m:game:common"}]
        return "\n".join(lines), [again]
    if len(mine) >= total:
        return (title + "\n\n" + L("✅ جواب‌هات ثبت شد! منتظر هم‌بازی…",
                                   "✅ Your answers are in! Waiting for your partner…",
                                   "✅ Ответы приняты! Ждём партнёра…"), [end])
    pos = len(mine)
    entry = content_banks.entry("common", qs[pos])
    text = (title + f" · {num(user, pos + 1)}/{num(user, total)}\n\n"
            + content_banks.text(entry, user.language) + "\n"
            + L("جواب بده؛ نتیجه از جواب‌های واقعی هر دوتاتون حساب می‌شه.",
                "Answer — the result is computed from both real answers.",
                "Отвечайте — результат считается из ваших ответов."))
    rows = [[B(opt, f"q{pos}_{i}")]
            for i, opt in enumerate(content_banks.options(entry, user.language))]
    return text, rows + [end]


def _render_mood(g, chat, user, L, B, end, title):
    from . import content_banks
    from .content_banks import MOOD_PALETTE
    data = g.data or {}
    qs = data.get("qs") or []
    picks = data.get("picks") or {}
    other_id = chat.user_b_id if user.id == chat.user_a_id else chat.user_a_id
    mine = picks.get(str(user.id), [])
    theirs = picks.get(str(other_id), [])
    total = len(qs)
    pal = MOOD_PALETTE
    if g.status == "won":
        lines = [title, "",
                 L("😊 حال‌وهوای شما کنار هم:", "😊 Your moods side by side:",
                   "😊 Ваши настроения рядом:"), ""]
        for i, qid in enumerate(qs):
            entry = content_banks.entry("mood", qid)
            m = pal[mine[i]] if i < len(mine) else None
            t = pal[theirs[i]] if i < len(theirs) else None
            mtxt = (m or {}).get(user.language) or "—"
            ttxt = (t or {}).get(user.language) or "—"
            same = i < len(mine) and i < len(theirs) and mine[i] == theirs[i]
            lines.append(f"{'💞' if same else '🌙'} {content_banks.text(entry, user.language)}")
            lines.append(L(f"   تو: {mtxt}", f"   You: {mtxt}", f"   Вы: {mtxt}"))
            lines.append(L(f"   هم‌بازی: {ttxt}", f"   Partner: {ttxt}",
                           f"   Партнёр: {ttxt}"))
        matches = sum(1 for i in range(min(len(mine), len(theirs)))
                      if mine[i] == theirs[i])
        lines.append("")
        lines.append(L(f"✨ {num(user, matches)} حس مشترک!",
                       f"✨ {matches} shared moods!",
                       f"✨ Общих настроений: {matches}!"))
        again = [{"text": L("🔁 یه دور دیگه", "🔁 Another round", "🔁 Ещё раунд"),
                  "callback_data": "m:game:mood"}]
        return "\n".join(lines), [again]
    if len(mine) >= total:
        return (title + "\n\n" + L("✅ انتخابت ثبت شد! منتظر هم‌بازی…",
                                   "✅ Picked! Waiting for your partner…",
                                   "✅ Выбрано! Ждём партнёра…"), [end])
    pos = len(mine)
    entry = content_banks.entry("mood", qs[pos])
    text = (title + f" · {num(user, pos + 1)}/{num(user, total)}\n\n"
            + content_banks.text(entry, user.language) + "\n"
            + L("کدوم حس الان بهت نزدیک‌تره؟",
                "Which mood fits you right now?",
                "Какое настроение вам ближе сейчас?"))
    rows = [[B(pal[i].get(user.language) or pal[i]["fa"], f"p{pos}_{i}")
             for i in range(j, j + 2)] for j in (0, 2, 4, 6)]
    return text, rows + [end]


def _render_truthdare(g, chat, user, L, B, end, title):
    from . import content_banks
    data = g.data or {}
    n = int(data.get("n", 0))
    if g.status == "won":
        lines = [title, "",
                 L(f"✅ بازی تمام شد؛ {num(user, n)} دور انجام شد!",
                   f"✅ Game over — {n} rounds completed!",
                   f"✅ Игра окончена — раундов: {n}!"), ""]
        for item in (data.get("log") or []):
            if item.get("qid") is None:
                continue
            e = content_banks.entry("truthdare", item["qid"])
            who = L("تو", "You", "Вы") if item.get("by") == user.id else L(
                "هم‌بازی", "Partner", "Партнёр")
            lines.append(f"{'🎭' if item.get('mode') == 'truth' else '🎯'} ({who}) "
                         + content_banks.text(e, user.language))
        again = [{"text": L("🔁 یه دور دیگه", "🔁 Another round", "🔁 Ещё раунد"),
                  "callback_data": "m:game:truthdare"}]
        return "\n".join(lines), [again]
    turn = data.get("turn")
    your_turn = turn == user.id
    mode = data.get("mode")
    qid = data.get("qid")
    text = title + f" · {num(user, n + 1)}/{num(user, TRUTHDARE_TURNS)}\n\n"
    if qid is not None:
        entry = content_banks.entry("truthdare", qid)
        text += ("🎭 " if mode == "truth" else "🎯 ") + content_banks.text(entry, user.language)
        text += "\n" + (L("وقتی انجامش دادی دکمه رو بزن.",
                          "Press the button when done.",
                          "Нажмите кнопку, когда выполните.")
                        if your_turn else
                        L("منتظر جواب هم‌بازی…", "Waiting for your partner…",
                          "Ждём партнёра…"))
        rows = ([[B(L("✅ انجامش دادم", "✅ Done", "✅ Готово"), "done")]] if your_turn
                else []) + [end]
        return text, rows
    text += (L("نوبت توئه؛ انتخاب کن: حقیقت یا جرئت؟",
               "Your turn — truth or dare?",
               "Ваш ход — правда или действие?") if your_turn else
             L("نوبت هم‌بازیه برای انتخاب…", "Partner is choosing…",
               "Партнёр выбирает…"))
    rows = ([[B(L("🎭 حقیقت", "🎭 Truth", "🎭 Правда"), "mode:truth"),
              B(L("🎯 جرئت", "🎯 Dare", "🎯 Действие"), "mode:dare")]] if your_turn
            else []) + [end]
    return text, rows


def _render_guess(g, chat, user, L, B, end, title):
    from . import content_banks
    data = g.data or {}
    qs = data.get("qs") or []
    rnd = int(data.get("round", 0))
    scores = data.get("scores") or {}
    score_line = L(
        f"امتیاز — تو: {num(user, scores.get(str(user.id), 0))} · هم‌بازی: "
        f"{num(user, scores.get(str(chat.user_b_id if user.id == chat.user_a_id else chat.user_a_id), 0))}",
        f"Score — you: {scores.get(str(user.id), 0)} · partner: "
        f"{scores.get(str(chat.user_b_id if user.id == chat.user_a_id else chat.user_a_id), 0)}",
        f"Счёт — вы: {scores.get(str(user.id), 0)} · партнёр: "
        f"{scores.get(str(chat.user_b_id if user.id == chat.user_a_id else chat.user_a_id), 0)}",
    )
    if g.status == "won":
        best = max(scores.values()) if scores else 0
        winners = [k for k, v in scores.items() if v == best]
        text = title + "\n\n" + L(
            f"🏁 بازی تمام شد! {score_line}",
            f"🏁 Game over! {score_line}",
            f"🏁 Игра окончена! {score_line}",
        )
        return text, [[B(L("🔁 یه دور دیگه", "🔁 Another round", "🔁 Ещё раз"),
                         "m:game:guess")]]
    if rnd >= len(qs):
        return title + "\n" + score_line, [end]
    entry = content_banks.entry("guess", qs[rnd])
    clue = int(data.get("clue", 0))
    clues = entry["clues"][user.language] if user.language in entry["clues"] else entry["clues"]["fa"]
    text = (title + f" · {num(user, rnd + 1)}/{num(user, len(qs))}\n\n"
            + L("سرنخ‌ها رو ببین و حدس بزن! 🤔",
                "Read the clues and guess! 🤔",
                "Читайте подсказки и угадывайте! 🤔") + "\n")
    for i in range(clue + 1):
        text += f"\n🔎 {clues[i]}"
    tries = (data.get("tries") or [])[-2:]
    for t in tries:
        text += "\n" + L(f"❌ «{t['text']}» درست نبود",
                         f"❌ «{t['text']}» was wrong",
                         f"❌ «{t['text']}» — неверно")
    text += "\n" + score_line
    rows = [
        [B(L("✍️ حدس من", "✍️ My guess", "✍️ Моя версия"), "guessbox")],
    ]
    if clue < 2:
        rows.append([B(L("🔎 سرنخ بعدی", "🔎 Next clue", "🔎 Следующая подсказка"), "clue")])
    rows.append(end)
    return text, rows


def render(g, chat, user):
    L = lambda fa, en, ru=None: commerce.local(user, fa, en, ru)
    base = f"g:{g.id}:{g.version}:"
    B = lambda label, action: {"text": label, "callback_data": base + action}
    end = [B(L("⏹ پایان بازی", "⏹ End game", "⏹ Завершить"), "stop")]
    title = kind_name(user, g.kind)
    if g.kind == "compat" and g.status in ("playing", "won"):
        return _render_compat(g, chat, user, L, B, end, title)
    if g.kind == "common" and g.status in ("playing", "won"):
        return _render_common(g, chat, user, L, B, end, title)
    if g.kind == "mood" and g.status in ("playing", "won"):
        return _render_mood(g, chat, user, L, B, end, title)
    if g.kind == "truthdare" and g.status in ("playing", "won"):
        return _render_truthdare(g, chat, user, L, B, end, title)
    if g.kind == "guess" and g.status in ("playing", "won"):
        return _render_guess(g, chat, user, L, B, end, title)
    if g.status == "invited":
        fee = entry_fee(chat, g.kind)
        rows = (
            [end]
            if user.id == g.host_id
            else [[B(L("✅ قبول", "✅ Accept", "✅ Принять"), "accept"),
                   B(L("❌ رد", "❌ Decline", "❌ Отклонить"), "decline")], end]
        )
        if fee > 0:
            note = L(
                f"دعوت به «{title}»؛ با پذیرش هم‌بازی، {num(user, fee)} سکه از دعوت‌کننده کسر می‌شه. مهمان رایگان.",
                f"Invitation to «{title}» — {fee} coin is charged to the inviter after you accept. Guests are free.",
                f"Приглашение в «{title}» — после принятия с приглашающего спишется {fee} монета. Гость бесплатно.",
            )
        elif g.kind == "compat":
            note = L(
                "دعوت به تست تفاهم: ۵ سؤال، جدا جواب می‌دید و آخرش درصد تفاهم.",
                "Compatibility test: 5 questions answered separately, then your % match.",
                "Тест совместимости: 5 вопросов, ответы отдельно, затем %.",
            )
        elif is_free(chat, g.kind):
            note = L(
                "دعوت بازی؛ شروع با پذیرش هم‌بازی. در اتاق دوستان همه بازی‌ها رایگان است.",
                "Game invitation; starts when your partner accepts. Free in friend rooms.",
                "Приглашение; начнётся после согласия. В комнате друзей бесплатно.",
            )
        else:
            note = L(
                "دعوت بازی؛ شروع فقط با پذیرش هم‌چت. یک بازی آزمایشی رایگان، مهمان همیشه رایگان.",
                "Game invitation. Starts with partner consent. One free hosted trial; guests always free.",
                "Приглашение. Игра после согласия. Одна пробная игра; гость играет бесплатно.",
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
        elif g.status == "draw" and g.kind == "ttt":
            result = L("🤝 مساوی شد!", "🤝 It's a draw!", "🤝 Ничья!")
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
    # coop: a fresh cooperation challenge from the bank each round; BOTH
    # players press ✅ when done (spec §12: cooperative game with visible
    # activity; content from the cooperation bank, §10).
    round_no = int(g.data.get("round", 0))
    qs = g.data.get("qs") or []
    oks = set(g.data.get("oks") or [])
    if g.status == "won" or round_no >= len(qs):
        return title + "\n" + L(
            "🎉 همهٔ چالش‌های همکاری انجام شد!",
            "🎉 All cooperation challenges completed!",
            "🎉 Все совместные задания выполнены!",
        ), [end]
    from . import content_banks
    entry = content_banks.entry("coop", qs[min(round_no, len(qs) - 1)])
    challenge = entry.get(user.language) or entry.get("fa") or ""
    done = user.id in oks
    rows = [[B(("✅ " if done else "☑️ ") + L(
        "انجام شد", "Done", "Готово"), "ok")]]
    return (title + f" · {round_no + 1}/{len(qs)}\n"
            + challenge + "\n"
            + ("⏳ " + L("در انتظار هم‌چت…", "Waiting for partner…", "Ждём собеседника…")
               if done else ""),
            rows + [end])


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
    # Persist per-player message IDs; edit the same inline board on each move.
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
