"""Latest-received-only, commit-driven live balance markup regressions."""
import asyncio

import pytest
from sqlalchemy import select, func, update

from test_all import clean_db, adapters, mk_user  # noqa: F401
from test_chat_personas import Persona
from test_overhaul_games_friends import pair
from app import bot, db, live_balances, service
from app.config import RUNTIME
from app.i18n import tr
from app.platform import PlatformError


@pytest.fixture(autouse=True)
def fast_edits(monkeypatch):
    monkeypatch.setattr(live_balances, "COALESCE_SECONDS", 0)


def rows_for(adapter, pid):
    return [e for e in adapter.edits if str(e[0]) == str(pid) and e[2]
            and isinstance(e[2], list) and e[2][0][0].get("callback_data", "").startswith("bal:")]


async def say(user, text="hello friend"):
    await Persona(user.platform, int(user.platform_user_id), user.display_name).say(text)


async def settle():
    await service.drain_coin_events()
    await live_balances.drain()


async def test_latest_received_row_moves_without_stripping_control_panel(adapters):
    a, b, cid = await pair(coins_a=23, coins_b=8)
    tg, _ = adapters
    await bot.send_controls(b, cid, keyboard=[[{"text": "control", "callback_data": f"c:{cid}:chat_end"}]])
    from app import panels
    control_mid = panels.get(b.platform, b.platform_user_id)[0]
    await say(a)
    async with db.session_scope() as s:
        first = await s.scalar(select(db.ChatMessage).where(db.ChatMessage.chat_id == cid))
        first_mid = first.dst_msg_id
        assert (await s.get(db.Chat, cid)).balance_message_b == first_mid
    row = rows_for(tg, b.platform_user_id)[-1][2][0]
    assert [x["text"] for x in row] == [tr("fa", "balance_inline_self", n=8), tr("fa", "balance_inline_partner", n=22)]
    assert row[0]["style"] == "danger" and row[1]["style"] is None
    tg.edits.clear()
    await say(a, "another hello")
    async with db.session_scope() as s:
        latest = await s.scalar(select(db.ChatMessage).order_by(db.ChatMessage.id.desc()).limit(1))
        assert latest.dst_msg_id != first_mid
        assert (await s.get(db.Chat, cid)).balance_message_b == latest.dst_msg_id
    assert any(e[1] == first_mid and e[2] is None for e in tg.edits)
    assert rows_for(tg, b.platform_user_id)[-1][1] == latest.dst_msg_id
    assert not any(e[1] == control_mid and str(e[0]) == b.platform_user_id for e in tg.edits)
    assert panels.get(b.platform, b.platform_user_id)[0] == control_mid


async def test_both_latest_rows_update_after_send_credit_and_strict_threshold(adapters):
    a, b, cid = await pair(coins_a=11, coins_b=23)
    tg, _ = adapters
    await say(a)
    await say(b)
    before = len(tg.sent)
    tg.edits.clear()
    await say(a)
    assert len(tg.sent) == before + 1  # only the relayed message, no balance notices
    row_a = rows_for(tg, a.platform_user_id)[-1][2][0]
    row_b = rows_for(tg, b.platform_user_id)[-1][2][0]
    assert row_a[0]["text"] == tr("fa", "balance_inline_self", n=9)
    assert row_b[1]["text"] == tr("fa", "balance_inline_partner", n=9)
    assert row_a[0]["style"] == row_b[1]["style"] == "danger"
    before = len(tg.sent)
    async with db.session_scope() as s:
        await service.credit(s, await s.get(db.User, a.id), 1, "admin_add")
    await settle()
    assert len(tg.sent) == before
    assert rows_for(tg, a.platform_user_id)[-1][2][0][0]["style"] is None  # exactly ten
    assert rows_for(tg, b.platform_user_id)[-1][2][0][1]["style"] is None


@pytest.mark.parametrize("mtype,payload", [
    ("photo", {"photo": [{"file_id": "photo1"}]}),
    ("voice", {"voice": {"file_id": "voice1"}}),
    ("sticker", {"sticker": {"file_id": "sticker1"}}),
])
async def test_media_receives_same_moving_row(adapters, mtype, payload):
    a, b, cid = await pair(coins_a=23, coins_b=8)
    tg, _ = adapters
    await say(a)
    old = rows_for(tg, b.platform_user_id)[-1][1]
    await Persona(a.platform, int(a.platform_user_id), a.display_name).send(**payload)
    async with db.session_scope() as s:
        record = await s.scalar(select(db.ChatMessage).order_by(db.ChatMessage.id.desc()).limit(1))
        assert record.msg_type == mtype and record.dst_msg_id
    assert rows_for(tg, b.platform_user_id)[-1][1] == record.dst_msg_id
    assert any(e[1] == old and e[2] is None for e in tg.edits)


async def test_cross_platform_uses_recipient_orientation_and_adapter(adapters):
    a = await mk_user(pid="99001", coins=23)
    b = await mk_user(platform="bale", pid="99002", coins=8)
    async with db.session_scope() as s:
        chat = db.Chat(user_a_id=a.id, user_b_id=b.id, age_group="18-60", cross_platform=True)
        s.add(chat)
    tg, bale = adapters
    await say(a)
    await say(b)
    assert rows_for(tg, a.platform_user_id)[-1][2][0][0]["text"] == tr("fa", "balance_inline_self", n=22)
    assert rows_for(bale, b.platform_user_id)[-1][2][0][0]["text"] == tr("fa", "balance_inline_self", n=7)


async def test_popup_is_one_fresh_private_alert_not_message_or_debit(adapters):
    a, b, cid = await pair(coins_a=23, coins_b=8)
    tg, _ = adapters
    await say(a)
    async with db.session_scope() as s:
        await service.credit(s, await s.get(db.User, a.id), 10, "admin_add")
    await settle()
    sent = len(tg.sent)
    async with db.session_scope() as s:
        n = await s.scalar(select(func.count(db.CoinTransaction.id)))
    await Persona(b.platform, int(b.platform_user_id), b.display_name).press(f"bal:{cid}")
    assert len(tg.sent) == sent and len(tg.toasts) == 1 and tg.toasts_alert[-1]
    assert tg.toasts[-1][1] == tr("fa", "balance_popup", mine=8, partner=32)
    async with db.session_scope() as s:
        assert await s.scalar(select(func.count(db.CoinTransaction.id))) == n


@pytest.mark.parametrize("kind", ["stranger", "ended", "forged", "oversize", "bad"])
async def test_stale_or_forged_callback_never_discloses_wallets(adapters, kind):
    a, b, cid = await pair(coins_a=234567, coins_b=876543)
    tg, _ = adapters
    who = a
    if kind == "stranger":
        who = await mk_user(pid="88001")
    elif kind == "ended":
        async with db.session_scope() as s:
            await service.end_chat(s, await s.get(db.Chat, cid), "left")
        await settle()
    query = {"id": "private", "from": {"id": int(who.platform_user_id)}, "data": f"bal:{cid}",
             "message": {"message_id": 1, "chat": {"id": int(who.platform_user_id)}}}
    if kind == "forged":
        query["message"]["chat"]["id"] = int(b.platform_user_id)
    if kind == "oversize":
        query["data"] = "bal:" + "9" * 100
    if kind == "bad":
        query["data"] = "bal:not-a-number"
    before = len(tg.sent)
    await bot.handle_callback("telegram", query)
    assert len(tg.sent) == before and len(tg.toasts) == 1
    assert tg.toasts[-1][1] == tr("fa", "balance_popup_expired")
    assert tg.toasts_alert[-1]


async def test_ending_chat_removes_both_rows_without_touching_new_chat(adapters):
    a, b, cid = await pair(coins_a=23, coins_b=18)
    tg, _ = adapters
    await say(a)
    await say(b)
    mids = [(e[0], e[1]) for e in rows_for(tg, a.platform_user_id) + rows_for(tg, b.platform_user_id)]
    tg.edits.clear()
    async with db.session_scope() as s:
        await service.end_chat(s, await s.get(db.Chat, cid), "left")
    await settle()
    assert all(any(e[0] == pid and e[1] == mid and e[2] is None for e in tg.edits) for pid, mid in mids)
    async with db.session_scope() as s:
        chat = await s.get(db.Chat, cid)
        assert chat.balance_message_a is None and chat.balance_message_b is None


async def test_persisted_pointer_recovers_without_in_memory_panel_state(adapters):
    a, b, cid = await pair(coins_a=23, coins_b=18)
    tg, _ = adapters
    await say(a)
    old = rows_for(tg, b.platform_user_id)[-1][1]
    RUNTIME.pop("panels", None)  # simulate independent control-panel state loss
    await say(a)
    assert any(e[1] == old and e[2] is None for e in tg.edits)
    assert not live_balances._tasks


async def test_rolled_back_wallet_changes_do_not_schedule_or_edit(adapters):
    a, b, cid = await pair(coins_a=23, coins_b=18)
    tg, _ = adapters
    await say(a)
    tg.edits.clear()
    async with db.session_scope() as s:
        await service.debit(s, await s.get(db.User, a.id), 1, "test")
        s.info.setdefault("balance_refresh_chats", set()).add(cid)
        await s.rollback()
    await settle()
    assert not tg.edits and not live_balances._tasks


async def test_failed_relay_keeps_previous_row_and_refunds_current_balance(adapters, monkeypatch):
    a, b, cid = await pair(coins_a=23, coins_b=18)
    tg, _ = adapters
    await say(a)
    old = rows_for(tg, b.platform_user_id)[-1][1]
    original = tg.send_message
    async def fail(pid, *args, **kwargs):
        if str(pid) == b.platform_user_id:
            raise PlatformError("sendMessage", 500, "temporary failure")
        return await original(pid, *args, **kwargs)
    monkeypatch.setattr(tg, "send_message", fail)
    await say(a)
    async with db.session_scope() as s:
        assert await s.scalar(select(func.count(db.ChatMessage.id))) == 1
        assert (await s.get(db.User, a.id)).coin_balance == 22
        assert (await s.get(db.Chat, cid)).balance_message_b == old
    assert rows_for(tg, b.platform_user_id)[-1][2][0][1]["text"] == tr("fa", "balance_inline_partner", n=22)


async def test_many_refresh_requests_coalesce_to_one_worker_and_two_edits(adapters):
    a, b, cid = await pair(coins_a=23, coins_b=18)
    tg, _ = adapters
    await say(a)
    await say(b)
    tg.edits.clear()
    for _ in range(100):
        live_balances.request(cid)
    assert len(live_balances._tasks) == 1
    await settle()
    assert len(rows_for(tg, a.platform_user_id)) == 1
    assert len(rows_for(tg, b.platform_user_id)) == 1
    assert not live_balances._tasks


async def test_busy_platform_retries_cleanup_before_attaching_new_row(adapters, monkeypatch):
    a, b, cid = await pair(coins_a=23, coins_b=18)
    tg, _ = adapters
    await say(a)
    old = rows_for(tg, b.platform_user_id)[-1][1]
    original = tg.edit_reply_markup
    skips = []
    async def busy_once(pid, mid, keyboard=None, *, optional=False):
        assert optional
        if mid == old and keyboard is None and not skips:
            skips.append(True)
            return None  # adapter's spare-capacity budget was exhausted
        return await original(pid, mid, keyboard, optional=optional)
    monkeypatch.setattr(tg, "edit_reply_markup", busy_once)
    tg.edits.clear()
    await say(a)
    assert skips
    removal = next(i for i, e in enumerate(tg.edits) if e[1] == old and e[2] is None)
    added = next(i for i, e in enumerate(tg.edits) if e[2] and e[1] != old)
    assert removal < added
    assert not live_balances._tasks


async def test_no_phantom_row_when_new_message_transaction_rolls_back(adapters):
    a, b, cid = await pair(coins_a=23, coins_b=18)
    tg, _ = adapters
    async with db.session_scope() as s:
        s.add(db.ChatMessage(chat_id=cid, sender_id=a.id, msg_type="text", text="not committed", dst_msg_id=999))
        s.info.setdefault("balance_refresh_chats", set()).add(cid)
        await s.flush()
        await s.rollback()
    await settle()
    assert not tg.edits
    async with db.session_scope() as s:
        assert (await s.get(db.Chat, cid)).balance_message_b is None


async def test_admin_termination_cleans_up_even_without_end_chat_helper(adapters):
    a, b, cid = await pair(coins_a=23, coins_b=18)
    tg, _ = adapters
    await say(a)
    old = rows_for(tg, b.platform_user_id)[-1][1]
    tg.edits.clear()
    async with db.session_scope() as s:
        (await s.get(db.Chat, cid)).status = "terminated"
    await settle()
    assert any(e[1] == old and e[2] is None for e in tg.edits)
