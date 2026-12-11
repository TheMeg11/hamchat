"""v2.15 — the response-lag incident fix + «پیدا کردن همچت» + gift with a note.

Covers:
* ``answer_callback`` accepts the Bot-API spelling ``show_alert`` (the exact
  ``TypeError`` that stalled users' whole update streams), and the gift popup
  / template notice answer exactly once — as an ALERT.
* a programming error in a handler fails the inbox row immediately instead of
  parking the actor in a minutes-long exponential backoff (the «hangs, then
  suddenly works» report).
* the delivered-gift message is emoji-rich and carries the optional note.
* visual (wallet) gifts go to ANY member found by username — no active chat.
* the «🔍 پیدا کردن همچت» lookup: found → «عضو ربات هست» + gift / anon-DM
  buttons; unknown username → miss message.
* user-facing Persian copy no longer says «کاربر».
"""
from __future__ import annotations

from sqlalchemy import select

from test_all import FakeAdapter, adapters, clean_db, mk_user  # noqa: F401
from test_chat_personas import Persona, datas, pair  # noqa: F401
from app import bot, db, inbox, shop_bot
from app import commerce as C
from app.i18n import S
from app.platform import TelegramAdapter


# ------------------------------------------------------------- adapter -----
async def test_answer_callback_accepts_show_alert_alias():
    """Regression for: TypeError: answer_callback() got an unexpected keyword
    argument 'show_alert' (raised inside chat_gift_popup / the noop notice)."""
    adp = TelegramAdapter("123:token")
    seen: dict = {}

    async def fake_call(method, payload=None, files=None, **kw):
        seen.clear()
        seen.update(payload or {})
        return True

    adp.call = fake_call
    await adp.answer_callback("cb1", "hi", show_alert=True)
    assert seen["callback_query_id"] == "cb1" and seen["text"] == "hi"
    assert seen["show_alert"] is True
    await adp.answer_callback("cb2", "yo", alert=True)
    assert seen["show_alert"] is True
    await adp.answer_callback("cb3")
    assert "show_alert" not in seen


async def test_giftinfo_popup_answers_once_as_alert(adapters):
    """The exact incident path: pressing the gift counter must answer the
    callback as an alert WITHOUT raising (a TypeError here used to fail the
    update, requeue it with backoff and freeze the user's next actions)."""
    tg, _ = adapters
    a = Persona("telegram", 9811, "Amin", 25, "male")
    b = Persona("telegram", 9812, "Sara", 24, "female")
    cid = await pair(adapters, a, b)
    tg.toasts, tg.toasts_alert = [], []
    await a.press(f"giftinfo:{cid}")        # would raise on the old TypeError
    assert tg.toasts, "the callback must be answered"
    assert tg.toasts[-1][1], "the popup carries text"
    assert tg.toasts_alert and tg.toasts_alert[-1] is True, "shown as an alert"


async def test_noop_template_notice_answers_as_alert(adapters):
    tg, _ = adapters
    t = Persona("telegram", 9813, "Nima", 27, "male")
    await t.register(adapters)
    tg.toasts, tg.toasts_alert = [], []
    await t.press("noop")
    assert tg.toasts and tg.toasts_alert[-1] is True


# ------------------------------------------------------------ inbox bug -----
async def test_typeerror_fails_fast_and_never_blocks_the_actor(monkeypatch):
    """A deterministic handler crash must not park the user's whole stream in
    an exponential backoff (previously up to 8 retries × up to 300s)."""
    async def boom(platform, payload):
        raise TypeError("show_alert")

    monkeypatch.setattr(bot, "process_update", boom)
    await inbox.enqueue("telegram", {"update_id": 9101, "message": {
        "from": {"id": 4242}, "text": "one"}})
    await inbox.enqueue("telegram", {"update_id": 9102, "message": {
        "from": {"id": 4242}, "text": "two"}})

    assert await inbox.process_one(None) is True
    async with db.session_scope() as s:
        rows = list((await s.execute(
            select(db.UpdateInbox).order_by(db.UpdateInbox.id))).scalars())
        assert rows[0].status == "failed" and rows[0].attempts == 1
        assert rows[0].error == "TypeError"

    # the SAME actor's next update is claimable immediately — no queue stall
    assert await inbox.process_one(None) is True
    async with db.session_scope() as s:
        rows = list((await s.execute(
            select(db.UpdateInbox).order_by(db.UpdateInbox.id))).scalars())
        assert rows[1].status == "failed" and rows[1].attempts == 1


async def test_transient_errors_are_still_retried(monkeypatch):
    """Fail-fast must not eat ordinary retries (network/DB hiccups)."""
    calls = []

    async def flaky(platform, payload):
        calls.append(payload["update_id"])
        if len(calls) == 1:
            raise RuntimeError("transient")

    monkeypatch.setattr(bot, "process_update", flaky)
    await inbox.enqueue("telegram", {"update_id": 9201, "message": {
        "from": {"id": 4343}, "text": "hi"}})
    assert await inbox.process_one(None) is True
    async with db.session_scope() as s:
        row = (await s.execute(select(db.UpdateInbox))).scalar_one()
        assert row.status == "queued" and row.attempts == 1
        row.available_at = db.utcnow()
    assert await inbox.process_one(None) is True
    async with db.session_scope() as s:
        row = (await s.execute(select(db.UpdateInbox))).scalar_one()
        assert row.status == "done" and row.payload == {}


# ------------------------------------------------------- gift delivery -----
async def test_gift_announcement_is_emoji_rich_and_carries_the_note(adapters):
    tg, _ = adapters
    a = await mk_user(pid="3101", coins=100)
    b = await mk_user(pid="3102", coins=0, name="Bagher")
    # no chat between them: v2.15 lets wallet gifts reach any member
    q = await C.quote(a.id, "candy", b.id)
    assert "chat" not in (q.detail or {})
    await shop_bot.save_gift_note(a, q.id, "این هدیه رو با عشق فرستادم!")
    async with db.session_scope() as s:
        q = await s.get(db.ShopQuote, q.id)
        assert q.detail["note"] == "این هدیه رو با عشق فرستادم!"
    q, fresh = await C.purchase(a.id, q.id)
    assert fresh and (await s_balance(a.id)) == 94
    await shop_bot.deliver_purchase(a, q, fresh)

    texts = [m[1] for m in tg.sent if str(m[0]) == "3102"]
    assert texts, "the recipient must be announced"
    body = texts[-1]
    for emoji in ("🎉", "🥳", "🎊", "💝", "🎀"):
        assert emoji in body, f"missing {emoji} in the gift announcement"
    assert "شیرینی برای هم‌چت" in body          # the gift itself is named
    assert "این هدیه رو با عشق فرستادم!" in body  # …and the attached note
    assert "ارزش نقدی" in body                  # the cash-value disclaimer stays
    async with db.session_scope() as s:
        ev = (await s.execute(select(db.GiftEvent))).scalars().one()
        assert ev.status == "delivered" and ev.chat_id is None


async def test_gift_confirm_screen_offers_the_note_button(adapters):
    tg, _ = adapters
    a = await mk_user(pid="3111", coins=100)
    b = await mk_user(pid="3112", coins=0)
    q = await C.quote(a.id, "rose", b.id)
    await shop_bot.confirm_quote(a, q)
    kb = [m[2] for m in tg.sent if str(m[0]) == "3111" and len(m) > 2 and m[2]][-1]
    assert f"m:giftnote:{q.id}" in datas(kb)
    assert f"m:pay:{q.id}" in datas(kb)


async def test_find_hamchat_lookup_found_miss_and_self(adapters):
    tg, _ = adapters
    t = Persona("telegram", 9821, "Tina", 26, "female")
    await t.register(adapters)
    async with db.session_scope() as s:
        u = db.User(platform="telegram", platform_user_id="5550",
                    display_name="Reza", age=30, gender="male",
                    username="reza_ham", coin_balance=10, language="fa",
                    accepted_rules_at=db.utcnow(), registration_rewarded=True)
        s.add(u)
        await s.flush()
        rid = u.id

    t.mark()
    await t.press("find_hamchat")
    assert t.got("find_hamchat_intro")

    await t.say("@Reza_Ham")           # case-insensitive username lookup
    assert any("همچت پیدا شد" in x for x in t.texts())
    assert "عضو ربات هست" in t.texts()[-1]
    k = datas(t.last_glass())
    assert f"m:giftcat:{rid}" in k and f"findmsg:{rid}" in k

    await t.press("find_hamchat")
    await t.say("@definitely_not_a_member")
    assert t.got("find_hamchat_miss")

    # looking yourself up is refused politely
    async with db.session_scope() as s:
        me = await s.get(db.User, (await t.user()).id)
        me.username = "tina_f"
    await t.press("find_hamchat")
    await t.say("@tina_f")
    assert t.got("find_hamchat_self")


async def test_find_hamchat_button_is_offered_inline():
    from app import bot as bot_mod
    cta = bot_mod.search_cta("fa")
    assert any(b["callback_data"] == "find_hamchat"
               for row in cta for b in row)
    more = bot_mod.home_more_rows("fa")
    assert not any(b["callback_data"] == "find_hamchat"
                   for row in more for b in row)  # lives under Friends now


async def test_gift_and_anonymous_message_from_the_found_panel(adapters):
    """Two taps from the lookup result: gift catalog for that member, and the
    anonymous-message step with the target pre-pinned."""
    tg, _ = adapters
    t = Persona("telegram", 9831, "Omid", 28, "male")
    await t.register(adapters)
    target = await mk_user(pid="5601", coins=50, name="Yasmin")
    async with db.session_scope() as s:
        u = await s.get(db.User, target.id)
        u.username = "yasmin"
    t.mark()

    await t.press("find_hamchat")
    await t.say("@yasmin")
    await t.press(f"m:giftcat:{target.id}")
    kb = [m[2] for m in tg.sent if str(m[0]) == "9831" and len(m) > 2 and m[2]][-1]
    gk = datas(kb)
    assert any(str(d).startswith("m:gift:rose:") for d in gk)

    await t.press("find_hamchat")
    await t.say("@yasmin")
    await t.press(f"findmsg:{target.id}")
    assert t.got("anon_target_found")
    async with db.session_scope() as s:
        st = (await s.get(db.User, (await t.user()).id)).state or {}
        assert st.get("step") == "direct_msg_text" and st.get("target") == target.id


async def test_end_to_end_note_reaches_the_recipient(adapters):
    tg, _ = adapters
    t = Persona("telegram", 9841, "Kian", 29, "male")
    await t.register(adapters)
    target = await mk_user(pid="5701", coins=0, name="Niloufar")
    async with db.session_scope() as s:
        u = await s.get(db.User, target.id)
        u.username = "nilofar"
    q = await C.quote((await t.user()).id, "cake", target.id)
    t.mark()
    await t.press(f"m:giftnote:{q.id}")
    async with db.session_scope() as s:
        st = (await s.get(db.User, (await t.user()).id)).state or {}
        assert st.get("step") == "gift_note" and st.get("quote") == q.id
    await t.say("این کیک رو بخور و لبخند بزن!")
    async with db.session_scope() as s:
        q2 = await s.get(db.ShopQuote, q.id)
        assert q2.detail["note"] == "این کیک رو بخور و لبخند بزن!"
    assert any("این کیک رو بخور و لبخند بزن!" in x for x in t.texts())
    await t.press(f"m:pay:{q.id}")
    texts = [m[1] for m in tg.sent if str(m[0]) == "5701"]
    assert texts and "این کیک رو بخور و لبخند بزن!" in texts[-1]
    assert "🎉" in texts[-1]


# ------------------------------------------------------------- wording -----
def test_user_facing_copy_says_hamchat_not_karbar():
    """«در همه بخش‌های ربات به جای کاربر، از همچت استفاده بشه» — user-facing
    Persian strings only (the owner's ops alert keeps the literal word)."""
    offenders = [k for k, v in S.items()
                 if "کاربر" in (v.get("fa") or "") and k != "alert_poll_down"]
    assert not offenders, f"کاربر still present in: {offenders}"
    from app import main as main_mod  # command descriptions are user-facing
    assert not any("کاربر" in (c.get("description") or "")
                   for c in getattr(main_mod, "COMMANDS", []))


async def s_balance(uid):
    async with db.session_scope() as s:
        return (await s.get(db.User, uid)).coin_balance
