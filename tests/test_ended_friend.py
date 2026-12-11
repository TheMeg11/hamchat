"""Post-chat add-friend actions stay pinned to an authorized historical chat."""
from datetime import timedelta

import pytest
from sqlalchemy import func, select

from test_all import adapters, clean_db, mk_user  # noqa: F401
from test_overhaul_games_friends import pair
from test_chat_personas import Persona
from app import bot, db, main, service
from app.i18n import tr


async def press(user, data):
    await Persona(user.platform, int(user.platform_user_id), user.display_name).press(data)


def actions(rows):
    return {b.get("callback_data") for row in rows for b in row}


async def test_partner_leaving_notice_offers_scoped_add_friend_and_confirmation(adapters):
    a, b, cid = await pair()
    await bot.do_stop(a)
    await service.drain_coin_events()
    notices = [m for m in adapters[0].sent if str(m[0]) == b.platform_user_id and m[1] == tr(b.language, "partner_left")]
    assert f"ef:{cid}:ask" in actions(notices[-1][2])
    assert "search" in actions(notices[-1][2])
    assert f"m:recon:{cid}" in actions(notices[-1][2])
    await press(b, f"ef:{cid}:ask")
    assert f"ef:{cid}:yes" in actions(adapters[0].sent[-1][2])
    async with db.session_scope() as s:
        assert await s.scalar(select(func.count(db.Friend.id))) == 0
    await press(b, f"ef:{cid}:yes")
    await press(b, f"ef:{cid}:yes")
    async with db.session_scope() as s:
        rows = list(await s.scalars(select(db.Friend)))
        assert len(rows) == 1 and rows[0].user_id == b.id and rows[0].friend_id == a.id


async def test_idle_notice_offers_add_friend_to_both_and_cancel_saves_nothing(adapters):
    a, b, cid = await pair()
    async with db.session_scope() as s:
        (await s.get(db.Chat, cid)).last_activity_at = db.utcnow() - timedelta(minutes=16)
    await main.enforce_idle_timeout()
    await service.drain_coin_events()
    for user in (a, b):
        notice = next(m for m in adapters[0].sent if str(m[0]) == user.platform_user_id and m[1] == tr(user.language, "chat_idle_timeout"))
        assert f"ef:{cid}:ask" in actions(notice[2])
        await press(user, f"ef:{cid}:ask")
        await press(user, f"ef:{cid}:no")
    async with db.session_scope() as s:
        assert await s.scalar(select(func.count(db.Friend.id))) == 0


async def test_historical_button_does_not_add_new_partner_or_change_current_chat(adapters):
    a, b, old = await pair()
    await bot.do_stop(a)
    await service.drain_coin_events()
    c = await mk_user(pid="99901")
    async with db.session_scope() as s:
        current = db.Chat(user_a_id=b.id, user_b_id=c.id, age_group="18-60")
        s.add(current)
        await s.flush()
        current_id = current.id
    await press(b, f"ef:{old}:ask")
    await press(b, f"ef:{old}:yes")
    async with db.session_scope() as s:
        assert await s.scalar(select(db.Friend.friend_id).where(db.Friend.user_id == b.id)) == a.id
        assert (await s.get(db.Chat, current_id)).status == "active"
        assert await s.scalar(select(func.count(db.CoinTransaction.id))) == 0


@pytest.mark.parametrize("reason", ["outsider", "active", "blocked", "deleted", "missing", "banned"])
async def test_unavailable_or_forged_target_cannot_be_added(reason, adapters):
    a, b, cid = await pair()
    async with db.session_scope() as s:
        if reason != "active":
            await service.end_chat(s, await s.get(db.Chat, cid), "left")
        if reason == "blocked":
            s.add(db.Block(blocker_id=a.id, blocked_id=b.id))
        if reason in ("deleted", "banned"):
            (await s.get(db.User, a.id)).status = reason
    await service.drain_coin_events()
    actor = await mk_user(pid="99902") if reason == "outsider" else b
    target = 9999999 if reason == "missing" else cid
    await press(actor, f"ef:{target}:yes")
    async with db.session_scope() as s:
        assert await s.scalar(select(func.count(db.Friend.id))) == 0
    assert adapters[0].sent[-1][1] == tr(actor.language, "ended_friend_unavailable")


async def test_confirmation_rechecks_block_added_after_question(adapters):
    a, b, cid = await pair()
    await bot.do_stop(a)
    await service.drain_coin_events()
    await press(b, f"ef:{cid}:ask")
    async with db.session_scope() as s:
        s.add(db.Block(blocker_id=a.id, blocked_id=b.id))
    await press(b, f"ef:{cid}:yes")
    async with db.session_scope() as s:
        assert await s.scalar(select(func.count(db.Friend.id))) == 0
