"""Persona-driven chat UX tests (v2.8).

Every scenario drives the real bot through ``process_update`` exactly the way
Telegram/Bale would, with two people chatting (usually cross-platform). Each
persona represents a real-world behaviour that used to break the chat — most
visibly the user report «❌😕 ورودی نامعتبره…» appearing in the middle of a
conversation.

Global UX contract checked by every test (``Persona.assert_clean``):
  * no chatter ever sees the generic «invalid input» message;
  * no update raises (process_update re-raises → the test fails);
  * a message that is not delivered is never charged.
"""
from __future__ import annotations

import pytest
from sqlalchemy import select, update

from test_all import FakeAdapter, _UPD_SEQ, adapters, clean_db, register_via_bot  # noqa: F401
from app import db, service
from app.config import RUNTIME
from app.db import Chat, CoinTransaction, User
from app.i18n import tr
from app.platform import PlatformError, UnsupportedMethod

INVALID = {tr(lang, "invalid_input") for lang in ("fa", "en", "ru")}


# ------------------------------------------------------------------ harness --
class Persona:
    def __init__(self, platform: str, pid: int, name: str, age: int = 25, gender: str = "male"):
        self.platform, self.pid, self.name, self.age, self.gender = platform, pid, name, age, gender
        self._mark = 0

    # -- plumbing --
    @property
    def adp(self) -> FakeAdapter:
        return RUNTIME[f"adapter_{self.platform}"]

    def _mine(self):
        return [m for m in self.adp.sent if str(m[0]) == str(self.pid)]

    def mark(self) -> None:
        self._mark = len(self._mine())

    def inbox(self):
        """(text, keyboard) the bot sent to this persona since the last mark()."""
        return [(str(m[1]), m[2] if len(m) > 2 else None) for m in self._mine()[self._mark:]]

    def texts(self):
        # v2.16: every coin deduction pops a brief auto-deleting balance
        # toast; persona assertions care about what the bot actually SAYS,
        # so those pings are filtered here (raw inbox stays in inbox()).
        return [t for t, _ in self.inbox()
                if "سکه هات به" not in t and "Your coins are now" not in t
                and "Ваш баланс:" not in t]

    def last_kb(self):
        """Last keyboard of either kind (v2.11: glass list or normal-keyboard dict)."""
        kbs = [k for _, k in self.inbox() if isinstance(k, (list, dict)) and k]
        return kbs[-1] if kbs else []

    def last_glass(self):
        kbs = [k for _, k in self.inbox() if isinstance(k, list) and k]
        return kbs[-1] if kbs else []

    def last_reply_kb(self):
        kbs = [k for _, k in self.inbox() if isinstance(k, dict) and k.get("keyboard")]
        return kbs[-1] if kbs else {}

    def got(self, key: str, lang: str = "fa") -> bool:
        return tr(lang, key) in self.texts()

    def assert_clean(self) -> None:
        bad = [t for t, _ in [(str(m[1]), 0) for m in self._mine()] if t in INVALID]
        assert not bad, f"{self.name} saw the generic invalid-input message"

    async def user(self) -> User:
        async with db.session_scope() as s:
            return (await s.execute(select(User).where(
                User.platform == self.platform,
                User.platform_user_id == str(self.pid)))).scalar_one()

    async def coins(self) -> int:
        return (await self.user()).coin_balance

    async def set_coins(self, n: int) -> None:
        async with db.session_scope() as s:
            await s.execute(update(User).where(
                User.platform == self.platform,
                User.platform_user_id == str(self.pid)).values(coin_balance=n))

    async def set_state(self, state) -> None:
        async with db.session_scope() as s:
            u = (await s.execute(select(User).where(
                User.platform == self.platform,
                User.platform_user_id == str(self.pid)))).scalar_one()
            u.state = state

    # -- actions --
    async def _update(self, **kw) -> None:
        from app import bot
        _UPD_SEQ[0] += 1
        await bot.process_update(self.platform, {"update_id": _UPD_SEQ[0], **kw})
        await service.drain_coin_events()

    def _msg(self, **kw) -> dict:
        return {"message_id": _UPD_SEQ[0] + 1000, "chat": {"id": self.pid, "type": "private"},
                "from": {"id": self.pid, "first_name": self.name}, **kw}

    async def say(self, text: str) -> None:
        await self._update(message=self._msg(text=text))

    async def send(self, **payload) -> None:
        await self._update(message=self._msg(**payload))

    async def edit(self, text: str) -> None:
        await self._update(edited_message=self._msg(text=text, edit_date=1))

    async def press(self, data: str) -> None:
        _UPD_SEQ[0] += 1
        from app import bot
        await bot.process_update(self.platform, {"update_id": _UPD_SEQ[0], "callback_query": {
            "id": f"cb{_UPD_SEQ[0]}", "from": {"id": self.pid},
            "message": {"chat": {"id": self.pid}, "message_id": 1}, "data": data}})
        await service.drain_coin_events()

    async def press_chat(self, action: str) -> None:
        cid = await active_chat_id()
        await self.press(f"c:{cid}:{action}" if cid else action)

    async def end_chat(self) -> None:
        """🚪 + ✅ confirmation (spec §5: end always confirms first)."""
        await self.press_chat("chat_end")
        await self.press_chat("endok")

    async def next_chat(self) -> None:
        """⏭ + ✅ confirmation (spec §5: skip always confirms first)."""
        await self.press_chat("chat_next")
        await self.press_chat("nextok")

    async def register(self, adapters_) -> None:
        await register_via_bot(adapters_, self.platform, str(self.pid), self.name, self.age, self.gender)


async def active_chat_id():
    async with db.session_scope() as s:
        chat = (await s.execute(select(Chat).where(Chat.status == "active"))).scalars().first()
        return chat.id if chat else None


async def pair(adapters_, a: Persona, b: Persona) -> int:
    for p in (a, b):
        await p.register(adapters_)
    for p in (a, b):
        await p.press("search")
        await p.press("gf_everyone")
    cid = await active_chat_id()
    assert cid, "the two personas should be matched"
    a.mark(); b.mark()
    return cid


def datas(kb) -> set:
    out = set()
    if isinstance(kb, dict):    # v2.11 normal keyboard: label -> bot action
        from app import keyboards
        labels = [button if isinstance(button, str) else button["text"]
                  for row in kb.get("keyboard") or [] for button in row]
        return {keyboards.action_for(label) or label for label in labels}
    for row in kb or []:
        for b in row:
            d = b.get("callback_data", "")
            out.add(d.split(":", 2)[2] if d.startswith("c:") else d)
    return out


def sara():
    return Persona("telegram", 8101, "Sara", 24, "female")


def omid():
    return Persona("bale", 8102, "Omid", 26, "male")


# ---------------------------------------------------------------- personas ---
@pytest.mark.asyncio
async def test_persona_regular_chatters_have_noise_free_conversation(adapters):
    """Sara (Telegram) ↔ Omid (Bale): Persian, emoji, digits, long text, '/'-less
    words like «لغو» — everything is delivered verbatim, nothing else is sent."""
    s, o = sara(), omid()
    await pair(adapters, s, o)
    lines = ["سلام 👋", "خوبی؟ امروز ۳ ساعت کار کردم", "لغو", "cancel", "😂😂",
             "x" * 3500, "12345", "Hi! how are you?"]
    for i, line in enumerate(lines):
        (s if i % 2 == 0 else o).mark(); (o if i % 2 == 0 else s).mark()
        await (s if i % 2 == 0 else o).say(line)
        receiver = o if i % 2 == 0 else s
        sender = s if i % 2 == 0 else o
        assert receiver.texts() == [line], (line, receiver.texts())
        assert sender.texts() == [], (line, sender.texts())
    s.assert_clean(); o.assert_clean()


@pytest.mark.asyncio
async def test_persona_abandoned_age_edit_then_matched(adapters):
    """Reza started «edit age», walked away, later searched and got matched.
    His first chat messages used to be eaten as ages → «invalid input»."""
    reza, o = Persona("telegram", 8111, "Reza"), omid()
    await reza.register(adapters)
    await reza.press("edit_age")
    await o.register(adapters)
    for p in (reza, o):
        await p.press("search"); await p.press("gf_everyone")
    assert await active_chat_id()
    reza.mark(); o.mark()
    await reza.say("سلام، خوبی؟")
    assert o.texts() == ["سلام، خوبی؟"]
    await reza.say("۲۵")  # a number is a chat message now, not an age
    assert "۲۵" in o.texts()
    assert (await reza.user()).age == 25 and (await reza.user()).state is None
    reza.assert_clean(); o.assert_clean()


@pytest.mark.asyncio
@pytest.mark.parametrize("step", ["edit_name", "bio", "custom_coins", "m_promo", "photo",
                                  "anon_msg", "direct_msg_target", "friend_msg",
                                  "adm_finduser"])
async def test_persona_any_stale_input_state_never_hijacks_chat(adapters, step):
    """Whatever half-finished text flow a user left behind before the chat
    started, chat messages reach the partner (state set BEFORE the match)."""
    s, o = sara(), omid()
    await pair(adapters, s, o)
    async with db.session_scope() as ses:
        chat = await ses.get(Chat, await active_chat_id())
        chat.started_at = db.utcnow()
        u = (await ses.execute(select(User).where(User.platform_user_id == "8101"))).scalar_one()
        u.state = {"step": step, "target": 0, "ts": 1.0}  # set long before the chat
    s.mark(); o.mark()
    await s.say("پیام عادی چت")
    assert o.texts() == ["پیام عادی چت"], o.texts()
    assert (await s.user()).bio != "پیام عادی چت"
    assert (await s.user()).state is None
    await s.send(photo=[{"file_id": "PH1", "file_unique_id": "u1", "file_size": 10}])
    assert "[photo]" in o.texts()
    assert (await s.user()).photo_file_id is None
    s.assert_clean(); o.assert_clean()


@pytest.mark.asyncio
async def test_persona_matching_clears_leftover_input_states(adapters):
    s, o = sara(), omid()
    await s.register(adapters); await o.register(adapters)
    await s.press("edit_name")
    await o.press("custom_coins")
    for p in (s, o):
        await p.press("search"); await p.press("gf_everyone")
    assert await active_chat_id()
    assert (await s.user()).state is None and (await o.user()).state is None


@pytest.mark.asyncio
async def test_persona_mid_chat_shopper_custom_amount(adapters):
    """Mina opens «custom coin amount» inside the chat, then her partner talks
    and she answers. Her answer must go to the partner (with a gentle notice
    that the amount entry was closed) — not «enter a number between …»."""
    mina, o = Persona("telegram", 8121, "Mina", 23, "female"), omid()
    await pair(adapters, mina, o)
    await mina.press("custom_coins")
    assert (await mina.user()).state["step"] == "custom_coins"
    await o.say("کجایی؟")
    mina.mark(); o.mark()
    await mina.say("همینجام، داشتم سکه می‌خریدم")
    assert o.texts() == ["همینجام، داشتم سکه می‌خریدم"]
    assert mina.got("chat_input_closed")
    assert (await mina.user()).state is None
    # a deliberate numeric answer still works as an amount (not relayed)
    await mina.press("custom_coins")
    o.mark(); mina.mark()
    await mina.say("۵۰")
    assert o.texts() == []
    assert (await mina.user()).state is None or (await mina.user()).state.get("step") != "custom_coins"
    mina.assert_clean(); o.assert_clean()


@pytest.mark.asyncio
async def test_persona_promo_code_inside_chat_and_cancel_returns_to_chat(adapters):
    s, o = sara(), omid()
    await pair(adapters, s, o)
    await s.press("m:promo")
    assert (await s.user()).state["step"] == "m_promo"
    s.mark(); o.mark()
    await s.say("خب بریم سراغ ادامه حرفمون")
    assert o.texts() == ["خب بریم سراغ ادامه حرفمون"]
    assert s.got("chat_input_closed")
    # cancel word inside a deliberate flow → back to the CHAT panel
    await s.press("edit_bio")
    s.mark(); o.mark()
    await s.say("لغو")
    assert o.texts() == []
    assert "chat_next" in datas(s.last_kb())
    assert (await s.user()).state is None
    s.assert_clean(); o.assert_clean()


@pytest.mark.asyncio
async def test_persona_bio_editor_mid_chat_deliberate_flow_still_works(adapters):
    babak, o = Persona("telegram", 8131, "Babak"), omid()
    await pair(adapters, babak, o)
    await babak.press("edit_bio")
    o.mark()
    await babak.say("عاشق موسیقی و کوه")
    assert o.texts() == []  # it was a bio, not a chat line
    assert (await babak.user()).bio == "عاشق موسیقی و کوه"
    o.mark()
    await babak.say("حالا دوباره چت")
    assert o.texts() == ["حالا دوباره چت"]
    babak.assert_clean(); o.assert_clean()


@pytest.mark.asyncio
async def test_persona_sticker_fan_cross_and_same_platform(adapters):
    s, o = sara(), omid()
    await pair(adapters, s, o)
    before = await s.coins()
    await s.send(sticker={"file_id": "ST1", "file_unique_id": "st1"})
    assert s.got("msg_rejected_cross") and len(s.texts()) == 1
    assert o.texts() == []
    assert await s.coins() == before
    s.assert_clean()


@pytest.mark.asyncio
@pytest.mark.parametrize("payload", [
    {"dice": {"emoji": "🎲", "value": 3}},
    {"poll": {"id": "1", "question": "?", "options": []}},
    {"venue": {"title": "x", "location": {"latitude": 1, "longitude": 2}}},
    {"story": {"id": 1}},
    {"game": {"title": "g"}},
    {},
])
async def test_persona_unsupported_message_types_get_clear_feedback(adapters, payload):
    """Dana sends dice / polls / venues / stories: a clear «not supported in
    chat» message, no charge, no crash, nothing reaches the partner."""
    dana, o = Persona("telegram", 8141, "Dana", 22, "female"), omid()
    await pair(adapters, dana, o)
    before = await dana.coins()
    await dana.send(**payload)
    assert dana.texts() == [tr("fa", "msg_rejected_type")]
    assert o.texts() == []
    assert await dana.coins() == before
    dana.assert_clean()


@pytest.mark.asyncio
async def test_persona_big_file_cross_platform(adapters):
    class BigFiles(FakeAdapter):
        async def download_file(self, file_id, max_bytes):
            raise UnsupportedMethod("download", f"file exceeds {max_bytes} bytes limit")
    RUNTIME["adapter_telegram"] = BigFiles("telegram")
    bob, o = Persona("telegram", 8151, "Bob"), omid()
    await pair(adapters, bob, o)
    before = await bob.coins()
    await bob.send(document={"file_id": "D1", "file_unique_id": "d1", "file_size": 10})
    assert bob.texts() == [tr("fa", "msg_rejected_media_big")]
    assert await bob.coins() == before and o.texts() == []
    bob.assert_clean()


@pytest.mark.asyncio
async def test_persona_network_hiccup_refunds_and_explains(adapters):
    class Flaky(FakeAdapter):
        fail = None

        async def send_message(self, chat_id, text, keyboard=None, reply_to=None):
            if self.fail and str(chat_id) == "8102":
                raise self.fail
            return await super().send_message(chat_id, text, keyboard, reply_to)

        async def download_file(self, file_id, max_bytes):
            import httpx
            raise httpx.ConnectError("boom")
    s, o = sara(), omid()
    RUNTIME["adapter_bale"] = Flaky("bale")
    await pair(adapters, s, o)
    before = await s.coins()
    RUNTIME["adapter_bale"].fail = PlatformError("sendMessage", 429, "Too Many Requests")
    await s.say("پیام اول")
    assert s.texts() == [tr("fa", "msg_not_delivered")]
    assert await s.coins() == before
    RUNTIME["adapter_bale"].fail = PlatformError("sendMessage", 502, "Bad Gateway")
    s.mark()
    await s.say("پیام دوم")
    assert s.texts() == [tr("fa", "msg_not_delivered")]
    assert await active_chat_id(), "transient errors must not end the chat"
    RUNTIME["adapter_bale"].fail = None
    # media download dies mid-way (network) → refunded, explained, no crash
    s.mark()
    RUNTIME["adapter_telegram"].download_file = Flaky.download_file.__get__(RUNTIME["adapter_telegram"])
    await s.send(photo=[{"file_id": "P", "file_unique_id": "p", "file_size": 5}])
    assert s.texts() == [tr("fa", "msg_not_delivered")]
    assert await s.coins() == before
    s.mark()
    await s.say("پیام سوم")
    assert "پیام سوم" in o.texts()
    s.assert_clean()


@pytest.mark.asyncio
@pytest.mark.parametrize("err", [
    PlatformError("sendMessage", 403, "Forbidden: bot was blocked by the user"),
    PlatformError("sendMessage", 403, "Forbidden: user is deactivated"),
    PlatformError("sendMessage", 400, "Bad Request: chat not found"),
])
async def test_persona_ghost_partner_blocked_the_bot(adapters, err):
    """Omid blocked the bot mid-chat. Sara must not be stuck sending into the
    void: she is told, refunded, the chat ends and she can search again."""
    class Ghost(FakeAdapter):
        async def send_message(self, chat_id, text, keyboard=None, reply_to=None):
            if str(chat_id) == "8102" and RUNTIME.get("ghost"):
                raise err
            return await super().send_message(chat_id, text, keyboard, reply_to)
    RUNTIME["adapter_bale"] = Ghost("bale")
    s, o = sara(), omid()
    cid = await pair(adapters, s, o)
    RUNTIME["ghost"] = True
    try:
        before = await s.coins()
        await s.say("هستی؟")
        assert s.got("partner_unreachable")
        assert "search" in datas(s.last_kb())
        assert await s.coins() == before
        async with db.session_scope() as ses:
            assert (await ses.get(Chat, cid)).status != "active"
        assert (await o.user()).bot_blocked
        s.mark()
        await s.say("سلام؟")
        assert s.got("not_in_chat")
    finally:
        RUNTIME.pop("ghost", None)
    s.assert_clean()


@pytest.mark.asyncio
async def test_persona_editor_is_told_once_that_edits_are_not_relayed(adapters):
    elham, o = Persona("telegram", 8161, "Elham", 27, "female"), omid()
    await pair(adapters, elham, o)
    await elham.say("سلم")
    elham.mark(); o.mark()
    await elham.edit("سلام")
    await elham.edit("سلام!")
    assert elham.texts() == [tr("fa", "edit_not_relayed")]
    assert o.texts() == []
    # outside a chat edits stay silent
    await elham.press_chat("chat_end")
    elham.mark()
    await elham.edit("whatever")
    assert elham.texts() == []


@pytest.mark.asyncio
async def test_persona_commands_inside_chat(adapters):
    kian, o = Persona("telegram", 8171, "Kian"), omid()
    await pair(adapters, kian, o)
    await kian.say("/start")
    assert "chat_next" in datas(kian.last_kb()) and o.texts() == []
    kian.mark()
    await kian.say("/help")
    assert o.texts() == [] and kian.texts()
    kian.mark()
    await kian.say("/cancel")
    assert o.texts() == []
    kian.assert_clean(); o.assert_clean()


@pytest.mark.asyncio
async def test_persona_rule_breaker_contact_sharing(adapters):
    s, o = sara(), omid()
    await pair(adapters, s, o)
    before = await s.coins()
    await s.say("شمارمو بگیر 09121234567")
    assert s.got("msg_rejected_contact") and o.texts() == []
    assert await s.coins() == before
    s.mark()
    await s.send(photo=[{"file_id": "P", "file_unique_id": "p", "file_size": 5}],
                 caption="insta: @my_page")
    assert o.texts() == []
    s.assert_clean()


@pytest.mark.asyncio
async def test_persona_impatient_double_sender_and_duplicates(adapters):
    s, o = sara(), omid()
    await pair(adapters, s, o)
    from app import bot
    msg = s._msg(text="یه بار")
    for _ in range(2):  # the platform retries the very same message
        _UPD_SEQ[0] += 1
        await bot.process_update("telegram", {"update_id": _UPD_SEQ[0], "message": dict(msg)})
    assert o.texts() == ["یه بار"]
    for i in range(15):
        await s.say(f"پیام {i}")
    assert len(o.texts()) == 16
    s.assert_clean()


@pytest.mark.asyncio
async def test_persona_same_platform_media_and_location(adapters):
    a = Persona("telegram", 8181, "Ali")
    b = Persona("telegram", 8182, "Bita", 25, "female")
    await pair(adapters, a, b)
    await a.send(sticker={"file_id": "ST", "file_unique_id": "st"})
    await a.send(voice={"file_id": "V", "file_unique_id": "v", "file_size": 3})
    await a.send(location={"latitude": 35.7, "longitude": 51.4})
    assert b.texts().count("[sticker]") == 1 and "[voice]" in b.texts()
    assert a.texts() == []
    a.assert_clean(); b.assert_clean()


@pytest.mark.asyncio
async def test_persona_out_of_coins_never_sees_invalid_input(adapters):
    s, o = sara(), omid()
    await pair(adapters, s, o)
    await s.set_coins(1)
    await s.say("آخرین")
    await s.say("بدون سکه")
    assert s.got("coins_out_self") and o.got("coins_out_partner")
    s.assert_clean(); o.assert_clean()


@pytest.mark.asyncio
async def test_persona_partner_leaves_then_old_buttons_and_texts(adapters):
    s, o = sara(), omid()
    cid = await pair(adapters, s, o)
    # 🚪 asks for confirmation first (spec §5); ✅ actually ends the chat
    await o.press(f"c:{cid}:chat_end")
    await o.press(f"c:{cid}:endok")
    s.mark()
    await s.say("کجا رفتی؟")
    assert s.got("not_in_chat")
    for action in ("chat_icebreaker", "chat_gift", "chat_next"):
        s.mark()
        await s.press(f"c:{cid}:{action}")
        assert s.texts(), action
    s.assert_clean(); o.assert_clean()


@pytest.mark.asyncio
async def test_persona_english_speaker_gets_localised_feedback(adapters):
    s, o = sara(), omid()
    await pair(adapters, s, o)
    async with db.session_scope() as ses:
        (await ses.execute(select(User).where(User.platform_user_id == "8101"))).scalar_one().language = "en"
    s.mark()
    await s.send(dice={"emoji": "🎲"})
    assert s.texts() == [tr("en", "msg_rejected_type")]
    await s.press("custom_coins")
    s.mark()
    await s.say("hey there")
    assert tr("en", "chat_input_closed") in s.texts()
    s.assert_clean()


@pytest.mark.asyncio
async def test_persona_no_charge_when_delivery_fails_ledger_is_balanced(adapters):
    """Ledger check across several failure modes: every message_cost debit for
    an undelivered message has a matching refund."""
    class Flaky(FakeAdapter):
        async def send_message(self, chat_id, text, keyboard=None, reply_to=None):
            if str(chat_id) == "8102" and text.startswith("FAIL"):
                raise PlatformError("sendMessage", 500, "Internal")
            return await super().send_message(chat_id, text, keyboard, reply_to)
    RUNTIME["adapter_bale"] = Flaky("bale")
    s, o = sara(), omid()
    await pair(adapters, s, o)
    before = await s.coins()
    for t in ("ok1", "FAIL1", "ok2", "FAIL2"):
        await s.say(t)
    assert await s.coins() == before - 2
    async with db.session_scope() as ses:
        uid = (await s.user()).id
        rows = (await ses.execute(select(CoinTransaction.type).where(
            CoinTransaction.user_id == uid))).scalars().all()
    assert rows.count("message_cost") - rows.count("refund") == 2
    s.assert_clean()


@pytest.mark.asyncio
async def test_persona_answering_partner_question_is_not_an_age_edit(adapters):
    """Nima tapped «edit age» by mistake; Omid asks «چند سالته؟» and Nima
    answers «۲۵». That is a chat reply — not a paid age change."""
    nima, o = Persona("telegram", 8191, "Nima", 30), omid()
    await pair(adapters, nima, o)
    await nima.press("edit_age")
    coins = await nima.coins()
    await o.say("چند سالته؟")
    nima.mark(); o.mark()
    await nima.say("۲۵")
    assert o.texts() == ["۲۵"]
    assert nima.got("chat_input_closed")
    u = await nima.user()
    assert u.age == 30 and u.state is None
    assert await nima.coins() == coins - 1  # only the message cost
    # same for a paid name change
    await nima.press("edit_name")
    await o.say("اسمت چیه؟")
    o.mark()
    await nima.say("نیما")
    assert o.texts() == ["نیما"] and (await nima.user()).display_name == "Nima"
    nima.assert_clean(); o.assert_clean()


@pytest.mark.asyncio
async def test_persona_step_opened_long_ago_in_chat_expires(adapters):
    import time
    s, o = sara(), omid()
    await pair(adapters, s, o)
    await s.set_state({"step": "bio", "ts": time.time() - 3600})
    async with db.session_scope() as ses:  # the chat itself is older than the step
        chat = await ses.get(Chat, await active_chat_id())
        from datetime import timedelta
        chat.started_at = db.utcnow() - timedelta(hours=2)
    await s.say("هنوز اینجام")
    assert o.texts() == ["هنوز اینجام"] and (await s.user()).bio != "هنوز اینجام"
    s.assert_clean()


@pytest.mark.asyncio
async def test_persona_waiting_in_queue_types_a_message(adapters):
    """Leila is still in the search queue and types «سلام». She must hear that
    the search is still running — not «you're not in a chat, press search»."""
    leila = Persona("telegram", 8201, "Leila", 21, "female")
    await leila.register(adapters)
    await leila.press("search"); await leila.press("gf_everyone")
    leila.mark()
    await leila.say("سلام")
    assert leila.texts() == [tr("fa", "still_searching")]
    assert "stop_search" in datas(leila.last_kb())
    await leila.press("stop_search")
    leila.mark()
    await leila.say("سلام")
    assert leila.got("not_in_chat")
    leila.assert_clean()


@pytest.mark.asyncio
async def test_persona_panel_tour_every_button_then_keep_chatting(adapters):
    """Tara presses every button of the in-chat panel (and their sub-panels),
    returns to the chat each time, and keeps talking: nothing hijacks her
    next message and nobody sees «invalid input»."""
    tara, o = Persona("telegram", 8211, "Tara", 25, "female"), omid()
    await pair(adapters, tara, o)
    for action in ("chat_icebreaker", "chat_wyr", "chat_fun", "chat_gift", "chat_partner",
                   "chat_safety", "chat_tools", "chat_addfriend"):
        await tara.press_chat(action)
        await tara.press_chat("chat_back")
        o.mark()
        await tara.say(f"بعد از {action}")
        assert f"بعد از {action}" in o.texts(), action
    # sub-panels opened from tools: store, VIP, bonus, profile → back → chat
    for data in ("m:coins", "m:cat:vip", "bonus", "profile"):
        await tara.press(data)
        await tara.press_chat("chat_back")
        o.mark()
        await tara.say(f"after {data}")
        assert f"after {data}" in o.texts(), data
    assert await active_chat_id()
    tara.assert_clean(); o.assert_clean()


@pytest.mark.asyncio
async def test_persona_reporter_flow_mid_chat(adapters):
    s, o = sara(), omid()
    await pair(adapters, s, o)
    # v2.14: no report in the first seconds of a chat
    await s.press_chat("chat_safety")
    s.mark()
    await s.press_chat("chat_report")
    assert any("ثانیه" in t for t in s.texts())
    async with db.session_scope() as ss:
        await ss.execute(update(Chat).where(Chat.status == "active").values(
            started_at=db.utcnow() - __import__("datetime").timedelta(minutes=2)))
    await o.say("یه پیام بد")
    s.mark()
    await s.press_chat("chat_report")
    assert any(d.startswith("rp:r:") for d in datas(s.last_kb()))
    # reason → evidence picker (edited in place) → tick → continue → confirm
    await s.press("rp:r:a")
    picker = s.adp.edits[-1][2]
    toggle = next(d for d in datas(picker) if d.startswith("rp:t:"))
    await s.press(toggle)
    nxt = next(d for d in datas(s.adp.edits[-1][2]) if d.startswith("rp:n:"))
    await s.press(nxt)
    ok = next(d for d in datas(s.adp.edits[-1][2]) if d.startswith("rp:ok:"))
    await s.press(ok)
    assert s.adp.edits[-1][3] == tr("fa", "report_done")
    s.mark(); o.mark()
    await s.say("بعد از گزارش")
    # either the chat continues (message delivered) or it was closed with a CTA
    assert ("بعد از گزارش" in o.texts()) or s.got("not_in_chat")
    s.assert_clean(); o.assert_clean()


@pytest.mark.asyncio
async def test_persona_payments_off_custom_amount_does_not_trap_user(adapters):
    """Outside a chat too: with payments disabled the amount step is closed, so
    the next text is not answered with «enter a number between …»."""
    p = Persona("bale", 8221, "Pouya")
    await p.register(adapters)
    await p.press("custom_coins")
    await p.say("50")
    assert (await p.user()).state is None
    p.assert_clean()


@pytest.mark.asyncio
async def test_persona_profile_editor_skip_cancel_and_commands(adapters):
    """Outside a chat: /skip, /cancel and any other command really leave the
    step, and the photo step does not claim «updated» for a text."""
    p = Persona("telegram", 8231, "Parsa")
    await p.register(adapters)
    await p.press("edit_photo")
    p.mark()
    await p.say("این عکس نیست")
    assert p.texts() == [tr("fa", "ask_photo")] and (await p.user()).state["step"] == "photo"
    await p.say("/skip")
    assert (await p.user()).state is None
    await p.press("edit_bio")
    await p.say("/skip")
    assert (await p.user()).state is None
    await p.press("edit_name")
    p.mark()
    await p.say("/cancel")
    assert p.got("flow_cancelled") and (await p.user()).state is None
    await p.press("edit_bio")
    await p.say("/profile")
    assert (await p.user()).state is None
    await p.say("متن تصادفی")
    assert (await p.user()).bio != "متن تصادفی"
    p.assert_clean()
