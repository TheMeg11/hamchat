"""Replies use identical sealed delivery; unreachable bots never imply user blocks."""

import asyncio
from sqlalchemy import select, func
import pytest
from test_all import adapters, clean_db, mk_user  # noqa: F401
from test_chat_personas import Persona
from app import bot, db
from app.i18n import tr
from app.platform import PlatformError


async def latest():
    async with db.session_scope() as s:
        return await s.scalar(
            select(db.AnonMessage).order_by(db.AnonMessage.id.desc()).limit(1)
        )


async def original(sender, owner):
    async with db.session_scope() as s:
        assert await bot.deliver_anon_message(s, sender, owner, "original evidence")
    return await latest()


async def test_cross_platform_reply_sealed_receipt_once_and_reply_back(adapters):
    tg, bale = adapters
    sender = await mk_user(platform="bale", pid="7011")
    owner = await mk_user(pid="7012")
    stranger = await mk_user(pid="7013")
    incoming = await original(sender, owner)
    await bot.anon_reply_flow(owner, "first reply secret", incoming.thread_id)
    reply = await latest()
    assert reply.is_reply and reply.confirmation_message_id
    assert not any("first reply secret" in str(m[1]) for m in bale.sent)
    assert any(m[1] == tr("fa", "anon_envelope") for m in bale.sent)
    assert not any(m[1] == tr("fa", "anon_read_receipt") for m in tg.sent)
    async with db.session_scope() as s:
        reverse = await s.get(db.AnonThread, reply.thread_id)
        assert reverse.owner_id == sender.id and reverse.sender_id == owner.id
        assert (
            await s.get(db.AnonThread, incoming.thread_id)
        ).last_text == "original evidence"
    await bot.open_anon_envelope(stranger, reply.id)
    await asyncio.gather(*(bot.open_anon_envelope(sender, reply.id) for _ in range(3)))
    assert sum("first reply secret" in str(m[1]) for m in bale.sent) == 1
    receipts = [
        i for i, m in enumerate(tg.sent, 1) if m[1] == tr("fa", "anon_read_receipt")
    ]
    assert (
        len(receipts) == 1 and tg.replies[receipts[0]] == reply.confirmation_message_id
    )
    await bot.anon_reply_flow(sender, "reply back secret", reply.thread_id)
    back = await latest()
    assert back.recipient_id == owner.id and back.thread_id == incoming.thread_id
    assert not any("reply back secret" in str(m[1]) for m in tg.sent)
    await bot.open_anon_envelope(owner, back.id)
    assert any("reply back secret" in str(m[1]) for m in tg.sent)


async def test_opening_one_reply_does_not_open_other_reply(adapters):
    sender = await mk_user(pid="7021")
    owner = await mk_user(pid="7022")
    incoming = await original(sender, owner)
    await bot.anon_reply_flow(owner, "reply one", incoming.thread_id)
    first = await latest()
    await bot.anon_reply_flow(owner, "reply two", incoming.thread_id)
    second = await latest()
    await bot.open_anon_envelope(sender, first.id)
    async with db.session_scope() as s:
        assert (await s.get(db.AnonMessage, first.id)).opened_at is not None
        assert (await s.get(db.AnonMessage, second.id)).opened_at is None
    assert not any("reply two" in str(m[1]) for m in adapters[0].sent)


@pytest.mark.parametrize("known", [False, True])
async def test_link_delivery_unreachable_is_neutral_not_specific_sender_block(
    adapters, monkeypatch, known
):
    tg, _ = adapters
    sender = Persona("telegram", 7031, "Sender", 25, "male")
    await sender.register(adapters)
    target = await mk_user(pid="7032")
    async with db.session_scope() as s:
        (await s.get(db.User, (await sender.user()).id)).state = {
            "step": "anon_msg",
            "target": target.id,
        }
        (await s.get(db.User, target.id)).bot_blocked = known
    original_send = tg.send_message
    attempts = []

    async def blocked(chat_id, text, **kwargs):
        if str(chat_id) == target.platform_user_id:
            attempts.append(True)
            raise PlatformError(
                "sendMessage", 403, "Forbidden: bot was blocked by the user"
            )
        return await original_send(chat_id, text, **kwargs)

    monkeypatch.setattr(tg, "send_message", blocked)
    sender.mark()
    await sender.say("undeliverable link secret")
    assert sender.got("anon_dm_failed")
    assert not sender.got("anon_msg_sent") and not sender.got(
        "anon_sender_blocked_notice"
    )
    assert len(attempts) == (0 if known else 1)
    async with db.session_scope() as s:
        assert (await s.get(db.User, target.id)).bot_blocked
    assert (await latest()).status == "failed"


@pytest.mark.parametrize(
    "code,description,isolated",
    [
        (403, "Forbidden: bot blocked", True),
        (400, "Bad Request: chat not found", True),
        (429, "Too Many Requests", False),
        (500, "Internal Server Error", False),
        (400, "Bad Request: wrong file identifier", False),
    ],
)
async def test_direct_failure_refunds_and_only_isolates_unreachable(
    adapters, monkeypatch, code, description, isolated
):
    tg, _ = adapters
    sender = await mk_user(pid="7041", coins=25)
    target = await mk_user(pid="7042")
    original_send = tg.send_message

    async def failing(chat_id, text, **kwargs):
        if str(chat_id) == target.platform_user_id:
            raise PlatformError("sendMessage", code, description)
        return await original_send(chat_id, text, **kwargs)

    monkeypatch.setattr(tg, "send_message", failing)
    await bot.deliver_direct_message(sender, target.id, "failed direct secret")
    async with db.session_scope() as s:
        assert (await s.get(db.User, sender.id)).coin_balance == 25
        assert (await s.get(db.User, target.id)).bot_blocked == isolated
        assert (
            await s.scalar(
                select(func.count(db.CoinTransaction.id)).where(
                    db.CoinTransaction.type == "refund"
                )
            )
            == 1
        )
    assert (await latest()).status == "failed"
    assert any(m[1] == tr("fa", "anon_dm_failed") for m in tg.sent)
    assert not any(m[1] == tr("fa", "anon_dm_sent") for m in tg.sent)


async def test_known_bot_block_avoids_charge_and_network_attempt(adapters):
    sender = await mk_user(pid="7051", coins=25)
    target = await mk_user(pid="7052")
    async with db.session_scope() as s:
        (await s.get(db.User, target.id)).bot_blocked = True
    await bot.deliver_direct_message(sender, target.id, "do not attempt")
    async with db.session_scope() as s:
        assert (await s.get(db.User, sender.id)).coin_balance == 25
        assert await s.scalar(select(func.count(db.CoinTransaction.id))) == 0
    assert not any(str(m[0]) == target.platform_user_id for m in adapters[0].sent)


@pytest.mark.parametrize("muted", [False, True])
async def test_reply_blocked_or_muted_does_not_claim_delivered(adapters, muted):
    sender = await mk_user(pid="7061")
    owner = await mk_user(pid="7062")
    incoming = await original(sender, owner)
    async with db.session_scope() as s:
        if muted:
            s.add(db.MemberProfile(user_id=sender.id, notify_anon=False))
        else:
            (await s.get(db.User, sender.id)).bot_blocked = True
    await bot.anon_reply_flow(owner, "quiet reply secret", incoming.thread_id)
    reply = await latest()
    assert reply.status == ("stored" if muted else "failed")
    texts = [m[1] for m in adapters[0].sent if str(m[0]) == owner.platform_user_id]
    assert tr("fa", "anon_reply_sent") not in texts
    assert tr("fa", "anon_msg_stored" if muted else "anon_dm_failed") in texts
    assert not any("quiet reply secret" in str(m[1]) for m in adapters[0].sent)


async def test_receipt_block_failure_preserves_open_and_is_not_retried(
    adapters, monkeypatch
):
    tg, _ = adapters
    sender = await mk_user(pid="7071")
    owner = await mk_user(pid="7072")
    incoming = await original(sender, owner)
    await bot.anon_reply_flow(owner, "opened reply secret", incoming.thread_id)
    reply = await latest()
    original_send = tg.send_message
    attempts = []

    async def fail_receipt(chat_id, text, **kwargs):
        if str(chat_id) == owner.platform_user_id and text == tr(
            "fa", "anon_read_receipt"
        ):
            attempts.append(True)
            raise PlatformError("sendMessage", 403, "Forbidden: bot was blocked")
        return await original_send(chat_id, text, **kwargs)

    monkeypatch.setattr(tg, "send_message", fail_receipt)
    await bot.open_anon_envelope(sender, reply.id)
    await bot.open_anon_envelope(sender, reply.id)
    assert len(attempts) == 1
    async with db.session_scope() as s:
        assert (await s.get(db.User, owner.id)).bot_blocked
        assert (await s.get(db.AnonMessage, reply.id)).opened_at is not None


async def test_incoming_activity_clears_bot_block_without_replaying_failed_messages(
    adapters,
):
    target = Persona("telegram", 7081, "Recipient", 25, "male")
    await target.register(adapters)
    sender = await mk_user(pid="7082")
    async with db.session_scope() as s:
        (await s.get(db.User, (await target.user()).id)).bot_blocked = True
        assert not await bot.deliver_anon_message(
            s,
            sender,
            await s.get(db.User, (await target.user()).id),
            "old failed secret",
        )
    failed = await latest()
    await target.press("anon_recv")
    async with db.session_scope() as s:
        assert not (await s.get(db.User, (await target.user()).id)).bot_blocked
        assert (await s.get(db.AnonMessage, failed.id)).status == "failed"
    assert not any("old failed secret" in str(m[1]) for m in adapters[0].sent)


async def test_app_block_stops_reverse_replies_without_marking_bot_blocked(adapters):
    sender = await mk_user(pid="7091")
    owner = await mk_user(pid="7092")
    incoming = await original(sender, owner)
    await bot.anon_reply_flow(owner, "reply to block", incoming.thread_id)
    reverse = await latest()
    await bot.anon_block(sender, str(reverse.thread_id))
    count = len(adapters[0].sent)
    await bot.anon_reply_flow(owner, "must not arrive", incoming.thread_id)
    new = adapters[0].sent[count:]
    assert not any(str(m[0]) == sender.platform_user_id for m in new)
    assert any(m[1] == tr("fa", "anon_dm_failed") for m in new)
    async with db.session_scope() as s:
        assert not (await s.get(db.User, sender.id)).bot_blocked
        assert not (await s.get(db.User, owner.id)).bot_blocked
        assert await s.scalar(
            select(db.Block.id).where(
                db.Block.blocker_id == sender.id, db.Block.blocked_id == owner.id
            )
        )


async def test_reveal_unreachable_does_not_mark_open_or_send_receipt(
    adapters, monkeypatch
):
    tg, _ = adapters
    sender = await mk_user(pid="7095")
    owner = await mk_user(pid="7096")
    incoming = await original(sender, owner)
    original_send = tg.send_message
    attempts = []

    async def blocked(chat_id, text, **kw):
        if str(chat_id) == owner.platform_user_id:
            attempts.append(True)
            raise PlatformError("sendMessage", 403, "Forbidden: bot was blocked")
        return await original_send(chat_id, text, **kw)

    monkeypatch.setattr(tg, "send_message", blocked)
    await bot.open_anon_envelope(owner, incoming.id)
    assert len(attempts) == 1  # no futile follow-up error message to a blocked user
    async with db.session_scope() as s:
        assert (await s.get(db.User, owner.id)).bot_blocked
        assert (await s.get(db.AnonMessage, incoming.id)).opened_at is None
    assert not any(m[1] == tr("fa", "anon_read_receipt") for m in tg.sent)
