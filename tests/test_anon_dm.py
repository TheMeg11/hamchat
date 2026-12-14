"""v2.18 — the anonymous-message hub («💌 پیام ناشناس») next to «شروع گفت‌وگو».

Covers:
* the home reply keyboard offers the hub NEXT TO the start-chat button (also
  while searching) and the label is a bot action, never relayed chat text;
* the hub question «بفرستی یا دریافت کنی؟» carries Send / Receive (+ back);
* «دریافت» shows the user's own anonymous links with native copy buttons;
* «ارسال» → the ID/@username step answers EXPLICITLY: found / not a member /
  the funny self-target refusal (the old mystery flow is gone);
* a text message is delivered anonymously, charged messageCost, recorded and
  confirmed to the sender («ارسال شد»); the recipient keeps Reply/Report/Block;
* a PHOTO (any chat-supported media) is delivered with the anon-header caption
  + thread buttons and stored with msg_type=media_file_id;
* a blocked recipient → polite failure WITHOUT charging;
* out of coins → polite refusal, nothing delivered.
"""
from __future__ import annotations

from sqlalchemy import select

from test_all import FakeAdapter, adapters, clean_db, mk_user  # noqa: F401
from test_chat_personas import Persona, datas  # noqa: F401
from app import bot, db
from app.db import AnonMessage, Block
from app.i18n import tr


async def _latest_record() -> AnonMessage:
    async with db.session_scope() as s:
        return (await s.execute(
            select(AnonMessage).order_by(AnonMessage.id.desc()).limit(1))).scalar_one()


# ------------------------------------------------------------ keyboard ----
async def test_home_keyboard_offers_the_hub_next_to_start():
    from app import keyboards
    row1 = keyboards.home_keyboard("fa")["keyboard"][0]
    assert [keyboards.action_for(label) for label in row1] == ["search", "anon_hub"]
    row1s = keyboards.home_keyboard("fa", searching=True)["keyboard"][0]
    assert [keyboards.action_for(label) for label in row1s] == ["stop_search", "anon_hub"]
    assert keyboards.action_for(tr("fa", "btn_anon_hub")) == "anon_hub"


async def test_hub_button_label_opens_the_hub(adapters):
    t = Persona("telegram", 9905, "Narges", 28, "female")
    await t.register(adapters)
    t.mark()
    await t.say(tr("fa", "btn_anon_hub"))
    assert t.got("anon_hub_title")
    assert {"anon_send", "anon_recv", "back_home"} <= datas(t.last_glass())


async def test_hub_question_offers_send_and_receive(adapters):
    t = Persona("telegram", 9901, "Taraneh", 26, "female")
    await t.register(adapters)
    t.mark()
    await t.press("anon_hub")
    assert t.got("anon_hub_title")
    assert {"anon_send", "anon_recv", "back_home"} <= datas(t.last_glass())


# ------------------------------------------------------------- receive ----
async def test_receive_shows_own_anon_links_with_copy_buttons(adapters):
    t = Persona("telegram", 9902, "Shiva", 25, "female")
    await t.register(adapters)
    t.mark()
    await t.press("anon_recv")
    # the copy is parameterised with the live links — assert on a substring
    body = " ".join(str(m[1]) for m in t._mine()[t._mark:])
    assert "لینک‌های ناشناس تو آماده‌ست" in body
    rows = t.last_glass()
    assert any("copy_text" in b for row in rows for b in row), \
        "every link carries a native copy button"
    body = " ".join(str(m[1]) for m in t._mine()[t._mark:])
    assert "t.me/" in body and "ble.ir" in body


# -------------------------------------------------------- target lookup ----
async def test_send_step_resolves_target_explicitly(adapters):
    t = Persona("telegram", 9903, "Bahar", 24, "female")
    await t.register(adapters)
    target = await mk_user(pid="9909", coins=50, name="Kourosh")
    async with db.session_scope() as s:
        u = await s.get(db.User, target.id)
        u.username = "kourosh"
    t.mark()
    await t.press("anon_send")
    assert t.got("anon_send_ask_target")
    # unknown → explicit miss + a retry button; the lookup step STAYS armed so
    # a corrected ID can be typed right away («بازگشت»/«لغو» disarm it)
    await t.say("@does_not_exist")
    assert t.got("anon_target_not_found")
    assert "anon_send" in datas(t.last_glass())
    async with db.session_scope() as s:
        st = (await s.get(db.User, (await t.user()).id)).state or {}
        assert st.get("step") == "direct_msg_target"
    # a corrected ID typed directly re-enters the flow without re-pressing
    await t.say("@kourosh")
    assert t.got("anon_target_found")
    # self → the funny refusal, still no message step
    await t.press("anon_send")
    await t.say("9903")
    assert t.got("direct_msg_self")
    async with db.session_scope() as s:
        st = (await s.get(db.User, (await t.user()).id)).state or {}
        assert st.get("step") != "direct_msg_text"
    # known user → explicit hit + the message step armed with the target
    await t.press("anon_send")
    await t.say("@kourosh")
    assert t.got("anon_target_found")
    async with db.session_scope() as s:
        st = (await s.get(db.User, (await t.user()).id)).state or {}
        assert st.get("step") == "direct_msg_text" and st.get("target") == target.id


# -------------------------------------------------------- text delivery ----
async def test_text_dm_is_delivered_charged_and_confirmed(adapters):
    sender = Persona("telegram", 9911, "Dorna", 23, "female")
    await sender.register(adapters)
    target = await mk_user(pid="9912", coins=0, name="Arman")
    before = await sender.coins()
    await sender.press("anon_send")
    await sender.say(str(target.platform_user_id))
    assert sender.got("anon_target_found")
    sender.mark()
    await sender.say("یه پیام ناشناس محرمانه")
    assert sender.got("anon_dm_sent")
    assert (await sender.coins()) == before - 1, "messageCost is charged"
    # Only a sealed envelope is visible before the recipient opens it.
    rec = await _latest_record()
    recvd = [m for m in sender.adp.sent if str(m[0]) == "9912"]
    assert all("محرمانه" not in str(m[1]) for m in recvd)
    assert datas(recvd[-1][2]) == {f"anono_{rec.id}"}
    await bot.open_anon_envelope(target, rec.id, 1)
    # Once opened, the content has the existing thread buttons.
    recvd = [m for m in sender.adp.sent if str(m[0]) == "9912"]
    assert any("پیام ناشناس جدید گرفتی" in str(m[1]) for m in recvd)
    kb = [m[2] for m in recvd if m[2]][-1]
    acts = {b.get("callback_data", "") for row in kb for b in row}
    assert any(d.startswith("anonr_") for d in acts)
    assert any(d.startswith("anonrep_") for d in acts)
    assert any(d.startswith("anonblk_") for d in acts)
    rec = await _latest_record()
    assert rec.status == "opened" and rec.msg_type == "text"
    assert "محرمانه" in rec.text and rec.media_file_id is None


# -------------------------------------------------------- media delivery ----
async def test_photo_dm_is_delivered_with_anon_header_and_thread_buttons(adapters):
    sender = Persona("telegram", 9921, "Melika", 27, "female")
    await sender.register(adapters)
    target = await mk_user(pid="9922", coins=0, name="Saeed")
    before = await sender.coins()
    await sender.press("anon_send")
    await sender.say(str(target.platform_user_id))
    sender.mark()
    await sender.send(photo=[{"file_id": "ph-1", "file_size": 1234,
                              "width": 10, "height": 10}],
                      caption="یه عکس ناشناس")
    assert sender.got("anon_dm_sent")
    assert (await sender.coins()) == before - 1
    rec = await _latest_record()
    assert not getattr(sender.adp, "media", [])
    await bot.open_anon_envelope(target, rec.id, 1)
    media = [m for m in sender.adp.media if str(m["chat_id"]) == "9922"]
    assert media and media[-1]["type"] == "photo" and media[-1]["file_id"] == "ph-1"
    assert "رسانه ناشناس" in media[-1]["caption"]
    assert "یه عکس ناشناس" in media[-1]["caption"]
    photo_sends = [m for m in sender.adp.sent if str(m[0]) == "9922" and m[1] == "[photo]"]
    acts = {b.get("callback_data", "") for row in (photo_sends[-1][2] or []) for b in row}
    assert any(d.startswith("anonr_") for d in acts)
    rec = await _latest_record()
    assert rec.status == "opened" and rec.msg_type == "photo"
    assert rec.media_file_id == "ph-1" and "عکس ناشناس" in rec.text


async def test_voice_dm_cross_platform_by_download(adapters):
    tg, bale = adapters
    sender = Persona("telegram", 9925, "Hana", 22, "female")
    await sender.register(adapters)
    target = await mk_user(platform="bale", pid="9926", coins=0, name="Babak")
    sender.mark()
    await sender.press("anon_send")
    await sender.say(str(target.platform_user_id))
    assert sender.got("anon_target_found")
    sender.mark()
    await sender.send(voice={"duration": 3, "file_id": "vc-9", "file_size": 5000})
    assert sender.got("anon_dm_sent")
    assert not getattr(bale, "media", [])
    await bot.open_anon_envelope(target, (await _latest_record()).id)
    media = [m for m in bale.media if str(m["chat_id"]) == "9926"]
    assert media and media[-1]["type"] == "voice"
    assert media[-1]["bytes"], "cross-platform media is downloaded and re-uploaded"
    rec = await _latest_record()
    assert rec.msg_type == "voice" and rec.media_file_id == "vc-9"


# ------------------------------------------------------- failure paths ----
async def test_blocked_recipient_fails_politely_without_charging(adapters):
    sender = Persona("telegram", 9931, "Roya", 25, "female")
    await sender.register(adapters)
    target = await mk_user(pid="9932", coins=0, name="Kamran")
    async with db.session_scope() as s:
        s.add(Block(blocker_id=target.id, blocked_id=(await sender.user()).id))
    before = await sender.coins()
    await sender.press("anon_send")
    await sender.say("9932")
    sender.mark()
    await sender.say("این پیام نباید برسه")
    assert sender.got("anon_dm_failed")
    assert not sender.got("anon_dm_sent")
    assert (await sender.coins()) == before, "nothing charged for a blocked recipient"
    recvd = [m for m in sender.adp.sent if str(m[0]) == "9932"]
    assert not recvd


async def test_send_refuses_when_out_of_coins(adapters):
    sender = Persona("telegram", 9941, "Shirin", 30, "female")
    await sender.register(adapters)
    target = await mk_user(pid="9942", coins=0, name="Behnam")
    await sender.set_coins(0)
    await sender.press("anon_send")
    await sender.say(str(target.platform_user_id))
    sender.mark()
    await sender.say("پیام بدون سکه")
    assert sender.got("anon_dm_no_coins")
    async with db.session_scope() as s:
        st = (await s.get(db.User, (await sender.user()).id)).state or {}
        assert st.get("step") != "direct_msg_text"
    assert not [m for m in sender.adp.sent if str(m[0]) == "9942"]


async def test_unsupported_type_is_rejected_without_charging(adapters):
    sender = Persona("telegram", 9945, "Yasi", 26, "female")
    await sender.register(adapters)
    target = await mk_user(pid="9946", coins=0, name="Nima")
    before = await sender.coins()
    await sender.press("anon_send")
    await sender.say(str(target.platform_user_id))
    sender.mark()
    await sender.send(poll={"question": "؟", "options": []})
    assert sender.got("msg_rejected_type")
    assert (await sender.coins()) == before


async def test_profanity_caption_is_rejected_without_charging(adapters):
    from app import service
    sender = Persona("telegram", 9947, "Parisa", 24, "female")
    await sender.register(adapters)
    target = await mk_user(pid="9948", coins=0, name="Shahram")
    # a guaranteed-blocked word from the moderation dictionary
    async with db.session_scope() as s:
        from app.db import DictionaryWord
        s.add(DictionaryWord(word="AHMAQ", severity="high", action="block_and_warn"))
        service.invalidate_cache()
    before = await sender.coins()
    await sender.press("anon_send")
    await sender.say(str(target.platform_user_id))
    sender.mark()
    await sender.send(photo=[{"file_id": "ph-2", "file_size": 10,
                              "width": 1, "height": 1}], caption="AHMAQ")
    assert sender.got("msg_rejected_profanity")
    assert (await sender.coins()) == before
    recvd = [m for m in sender.adp.sent if str(m[0]) == "9948"]
    assert not recvd


async def test_open_is_recipient_only_and_notifies_once_under_duplicate_taps(adapters):
    import asyncio
    tg, _ = adapters
    sender = await mk_user(pid="9951")
    owner = await mk_user(pid="9952")
    intruder = await mk_user(pid="9953")
    await bot.deliver_direct_message(sender, owner.id, "private envelope")
    rec = await _latest_record()
    assert rec.opened_at is None
    await bot.open_anon_envelope(intruder, rec.id)
    assert not any("private envelope" in str(m[1]) for m in tg.sent)
    assert not any(tr("fa", "anon_read_receipt") == m[1] for m in tg.sent)
    await asyncio.gather(*(bot.open_anon_envelope(owner, rec.id, 1) for _ in range(3)))
    assert sum("private envelope" in str(m[1]) for m in tg.sent) == 1
    receipts = [i for i, m in enumerate(tg.sent, 1) if m[1] == tr("fa", "anon_read_receipt")]
    assert len(receipts) == 1
    assert tg.replies[receipts[0]] == rec.confirmation_message_id
    assert (await _latest_record()).opened_at is not None


async def test_failed_reveal_is_retryable_and_does_not_send_receipt(adapters, monkeypatch):
    tg, _ = adapters
    sender = await mk_user(pid="9961")
    owner = await mk_user(pid="9962")
    async with db.session_scope() as s:
        assert await bot.deliver_anon_message(s, sender, owner, "secret text")
    rec = await _latest_record()
    original = tg.send_message

    async def fail_content(chat_id, text, **kw):
        if "secret text" in text:
            raise RuntimeError("temporary send failure")
        return await original(chat_id, text, **kw)

    monkeypatch.setattr(tg, "send_message", fail_content)
    await bot.open_anon_envelope(owner, rec.id)
    assert (await _latest_record()).opened_at is None
    assert not any(m[1] == tr("fa", "anon_read_receipt") for m in tg.sent)
    monkeypatch.setattr(tg, "send_message", original)
    await bot.open_anon_envelope(owner, rec.id)
    assert (await _latest_record()).status == "opened"


async def test_multiple_messages_open_exact_record_and_replies_are_sealed(adapters):
    tg, _ = adapters
    sender = await mk_user(pid="9971")
    owner = await mk_user(pid="9972")
    async with db.session_scope() as s:
        assert await bot.deliver_anon_message(s, sender, owner, "older secret")
    first = await _latest_record()
    async with db.session_scope() as s:
        assert await bot.deliver_anon_message(s, sender, owner, "newer secret")
    await bot.handle_callback("telegram", {"id": "open_old", "from": {"id": 9972},
        "message": {"chat": {"id": 9972}, "message_id": 1}, "data": f"anono_{first.id}"})
    assert any("older secret" in str(m[1]) for m in tg.sent)
    assert not any("newer secret" in str(m[1]) for m in tg.sent)
    assert (await _latest_record()).opened_at is None
    await bot.anon_reply_flow(owner, "a direct reply", first.thread_id)
    assert not any("a direct reply" in str(m[1]) for m in tg.sent)
    reply = await _latest_record()
    assert reply.is_reply and reply.confirmation_message_id
    await bot.open_anon_envelope(sender, reply.id)
    assert any("a direct reply" in str(m[1]) for m in tg.sent)


async def test_link_media_is_sealed_and_free(adapters):
    sender = Persona("telegram", 9981, "Sender", 25, "male")
    await sender.register(adapters)
    owner = await mk_user(pid="9982")
    async with db.session_scope() as s:
        u = await s.get(db.User, (await sender.user()).id)
        u.state = {"step": "anon_msg", "target": owner.id}
    before = await sender.coins()
    await sender.send(photo=[{"file_id": "link-photo", "file_size": 100}], caption="hidden caption")
    rec = await _latest_record()
    assert rec.msg_type == "photo"
    assert await sender.coins() == before
    assert not getattr(sender.adp, "media", [])
    await bot.open_anon_envelope(owner, rec.id)
    assert sender.adp.media[-1]["file_id"] == "link-photo"


async def test_envelope_migration_upgrades_existing_table_idempotently(adapters):
    from sqlalchemy import text
    from app.migrations import migrate
    sender = await mk_user(pid="9991")
    owner = await mk_user(pid="9992")
    async with db.session_scope() as s:
        assert await bot.deliver_anon_message(s, sender, owner, "legacy content")
    engine = db.get_engine()
    await migrate(engine)
    async with engine.begin() as conn:
        for column in ("opened_at", "media_payload", "confirmation_message_id"):
            await conn.execute(text(f"ALTER TABLE anon_messages DROP COLUMN {column}"))
        await conn.execute(text("DELETE FROM schema_migrations WHERE version = '20261214_anon_envelope'"))
    await migrate(engine)
    await migrate(engine)
    rec = await _latest_record()
    assert rec.text == "legacy content"
    assert rec.opened_at is None and rec.media_payload is None
