"""Overhaul 2026-12-09 — in-chat games (§11–§13) and friends & referral (§12,
v2.12.1).  The menu, the fee matrix, request pausing, askq/guess mechanics and
the friends-link lifecycle are checked against the real engine.
"""
from __future__ import annotations

import pytest
from sqlalchemy import select

from test_all import FakeAdapter, adapters, clean_db, mk_user  # noqa: F401
from app import db, friends_v2, service, shop_bot, social_games
from app import commerce as C

FA_LABELS = ["💞 تست تفاهم", "⭕ دوز", "🤝 همکاری", "🎭 جرئت یا حقیقت",
             "❓ سؤال بپرس", "🤔 حدس بزن", "🧩 نقطه مشترک", "😊 حال‌وهوای من"]

_pid = iter(range(7400, 7900))


async def pair(kind="anon", coins_a=2000, coins_b=2000):
    a = await mk_user(pid=str(next(_pid)), coins=coins_a)
    b = await mk_user(pid=str(next(_pid)), coins=coins_b)
    async with db.session_scope() as s:
        chat = db.Chat(user_a_id=a.id, user_b_id=b.id, age_group="18-60",
                       status="active", kind=kind)
        s.add(chat)
        await s.flush()
        return a, b, chat.id


async def balance(uid):
    async with db.session_scope() as s:
        return (await s.get(db.User, uid)).coin_balance


# ============================================================== menu =======
async def test_game_menu_is_exactly_eight_items_with_exact_labels(monkeypatch):
    a, b, cid = await pair()
    captured = {}

    async def rec(user, text, rows=None, *args, **kwargs):
        captured["text"] = text
        captured["rows"] = rows

    monkeypatch.setattr(shop_bot, "say", rec)
    await shop_bot.fun(a)
    labels = [btn.get("text") for row in captured["rows"] for btn in row
              if isinstance(btn, dict) and (btn.get("callback_data") or "").startswith("m:game:")
              and btn.get("callback_data") != "m:game:pause"]
    assert labels == FA_LABELS
    flat = [btn for row in captured["rows"] for btn in row if isinstance(btn, dict)]
    pause = [b for b in flat if b.get("callback_data") == "m:game:pause"]
    assert pause and "توقف درخواست‌ها" in pause[0]["text"]
    # fee statement names both paid games and the guest-free rule
    assert "۱ سکه" in captured["text"] and "مهمان رایگان" in captured["text"]
    assert "دوز" in captured["text"] and "تست تفاهم" in captured["text"]


# ============================================================== fees =======
async def test_fee_matrix_per_kind_exactly_once():
    """§11: ttt/compat charge the INVITER 1 coin at accept (guest free, never
    twice per game); every other kind is free in anonymous chats."""
    for kind in ("ttt", "compat"):
        a, b, cid = await pair()
        gid = await social_games.invite(a.id, kind)
        assert await balance(a.id) == 2000          # no charge before accept
        await social_games.act(b.id, gid, 0, "accept")
        assert await balance(a.id) == 1999          # exactly one coin
        assert await balance(b.id) == 2000          # guests are free
        # exactly one entry charge per game, never a second one on replays
        async with db.session_scope() as s:
            txns = (await s.execute(select(db.CoinTransaction).where(
                db.CoinTransaction.reference_id == gid))).scalars().all()
            assert len([t for t in txns if t.type == "game_entry"]) == 1
        # a NEW game charges exactly once more (1998)
        await social_games.act(a.id, gid, 1, "stop")
        gid2 = await social_games.invite(a.id, kind)
        await social_games.act(b.id, gid2, 0, "accept")
        assert await balance(a.id) == 1998
    for kind in ("truthdare", "guess", "common", "mood", "coop"):
        a, b, cid = await pair()
        gid = await social_games.invite(a.id, kind)
        await social_games.act(b.id, gid, 0, "accept")
        assert await balance(a.id) == 2000, kind
        assert await balance(b.id) == 2000, kind


async def test_friend_rooms_are_free_for_every_game():
    a, b, cid = await pair(kind="friend")
    async with db.session_scope() as s:
        await friends_v2.add_friend(s, a.id, b.id)
    for kind in ("ttt", "compat"):
        gid = await social_games.start_now(cid, a.id, kind)
    assert await balance(a.id) == 2000 and await balance(b.id) == 2000


# ============================================================ pause =========
async def test_requests_paused_blocks_incoming_invites_and_own_accept():
    """§11: the toggle works in BOTH directions — nobody can create a game for
    a paused partner, and a paused user's stale accept can never start one."""
    a, b, cid = await pair()
    async with db.session_scope() as s:
        await social_games.set_requests_paused(s, cid, a.id, True)
    # b inviting a: partner (a) paused → blocked at create
    with pytest.raises(C.ShopError, match="REQUESTS_PAUSED"):
        await social_games.invite(b.id, "truthdare")
    # invite created BEFORE the pause, accepted after it → also blocked
    gid = await social_games.invite(b.id, "truthdare") if False else None
    async with db.session_scope() as s:
        await social_games.set_requests_paused(s, cid, a.id, False)
    gid = await social_games.invite(b.id, "truthdare")
    async with db.session_scope() as s:
        await social_games.set_requests_paused(s, cid, a.id, True)
    with pytest.raises(C.ShopError, match="REQUESTS_PAUSED"):
        await social_games.act(a.id, gid, 0, "accept")
    # unpausing restores everything
    async with db.session_scope() as s:
        await social_games.set_requests_paused(s, cid, a.id, False)
    await social_games.act(a.id, gid, 0, "accept")


# ============================================================ askq =========
async def test_askq_one_shared_question_per_tap_without_repeats():
    """§13: each tap surfaces ONE shared question to both; no question repeats
    until the 1000+ entry bank is exhausted."""
    a, b, cid = await pair()
    for _ in range(6):
        await social_games.send_shared_question(a)
    async with db.session_scope() as s:
        logs = (await s.execute(select(db.ChatQuestionLog).where(
            db.ChatQuestionLog.chat_id == cid,
            db.ChatQuestionLog.bank == "askq"))).scalars().all()
        qids = [q.qid for q in logs]
        assert len(qids) == 6
        assert len(set(qids)) == 6, "no repeats in six taps"


# ============================================================ guess ========
async def test_guess_game_clues_answer_lifecycle():
    """§13: three rounds with clue-counted scoring; a right answer advances the
    round and three wins finish the game."""
    a, b, cid = await pair()
    gid = await social_games.invite(a.id, "guess")
    await social_games.act(b.id, gid, 0, "accept")
    for expected_round in range(3):
        async with db.session_scope() as s:
            g = await s.get(db.SocialGame, gid)
            data = g.data
            entry = __import__("app.content_banks", fromlist=["entry"]).entry(
                "guess", data["qs"][data["round"]])
            answer = entry["answer"]["fa"]
        res = await social_games.submit_guess(b.id, gid, answer)
        assert res["outcome"] == "correct"
    async with db.session_scope() as s:
        g = await s.get(db.SocialGame, gid)
        assert g.status == "won"
        assert int(g.data["scores"][str(b.id)]) > 0
    # a stale game can never be guessed again
    res2 = await social_games.submit_guess(b.id, gid, answer)
    assert res2["outcome"] == "stale"


async def test_guess_wrong_answer_is_recorded_and_never_wins():
    a, b, cid = await pair()
    gid = await social_games.invite(a.id, "guess")
    await social_games.act(b.id, gid, 0, "accept")
    res = await social_games.submit_guess(b.id, gid, "پاسخ کاملاً اشتباه")
    assert res["outcome"] == "wrong"
    async with db.session_scope() as s:
        g = await s.get(db.SocialGame, gid)
        assert g.status == "playing"               # one wrong guess never ends it


# ============================================================ friends ======
async def test_friend_link_reuse_explicit_accept_no_auto_friendship():
    """v2.12.1: one link per user (reuse), accepts are explicit — opening the
    link never befriends by itself."""
    a, b = await mk_user(pid=str(next(_pid))), await mk_user(pid=str(next(_pid)))
    async with db.session_scope() as s:
        inv1 = await friends_v2.get_or_create_invite(s, a)
        inv2 = await friends_v2.get_or_create_invite(s, a)
        assert inv1.token == inv2.token                      # reuse the same link
        resolved = await friends_v2.resolve_invite(s, inv1.token)
        assert resolved is not None
        assert not await friends_v2.is_friend(s, a.id, b.id)
        assert not await friends_v2.is_friend(s, b.id, a.id)
        await friends_v2.accept_invite(s, b, inv1.token)
        assert await friends_v2.is_friend(s, b.id, a.id)


async def test_friend_removal_is_one_sided():
    a, b = await mk_user(pid=str(next(_pid))), await mk_user(pid=str(next(_pid)))
    async with db.session_scope() as s:
        await friends_v2.add_friend(s, a.id, b.id)
        await friends_v2.add_friend(s, b.id, a.id)
        await friends_v2.remove_friend(s, a.id, b.id)
        # one-sided removal: a's row is gone, b's row survives
        assert not await friends_v2.is_friend(s, a.id, b.id)
        assert await friends_v2.is_friend(s, b.id, a.id)


async def test_friend_list_paging_and_server_side_search():
    a = await mk_user(pid=str(next(_pid)), name="Host")
    for i in range(25):
        f = await mk_user(pid=str(next(_pid)), name=f"Friend{i:02d}")
        async with db.session_scope() as s:
            await friends_v2.add_friend(s, a.id, f.id)
    async with db.session_scope() as s:
        rows1, total, _ = await friends_v2.list_friends(s, a, page=0)
        rows2, _, _ = await friends_v2.list_friends(s, a, page=1)
        assert total == 25 and len(rows1) == 10 and len(rows2) == 10
        found, ftotal, _ = await friends_v2.list_friends(s, a, search="Friend07")
        assert ftotal == 1
        none, ntotal, _ = await friends_v2.list_friends(s, a, search="Stranger99")
        assert ntotal == 0


async def test_referral_reward_is_idempotent_once_per_invited_user():
    """§12: the 50+50 reward fires once per referred user and never twice."""
    inviter = await mk_user(pid=str(next(_pid)), coins=0)
    async with db.session_scope() as s:
        inv = await friends_v2.get_or_create_invite(s, inviter)
        token = inv.token
    newbie = await mk_user(pid=str(next(_pid)), coins=0, name="Newbie")
    async with db.session_scope() as s:
        assert await friends_v2.attribute_referral(s, newbie, token) is True
        first = await friends_v2.record_reward(s, referred_id=newbie.id,
                                               inviter_id=inviter.id,
                                               coins=50, source="registration")
        second = await friends_v2.record_reward(s, referred_id=newbie.id,
                                                inviter_id=inviter.id,
                                                coins=50, source="registration")
    assert first is True and second is False
