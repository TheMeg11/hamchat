"""v2.10 persona tests: invite-link counter, lifetime 20% purchase commission,
cash-out (card / IBAN) + convert-to-coins, admin settings, and the audited
admin export of all of a user's messages (bot button + web download)."""
from __future__ import annotations

import re
from contextlib import asynccontextmanager

import httpx
import pytest
from sqlalchemy import func, select, update

from test_all import adapters, clean_db, mk_user  # noqa: F401
from test_chat_personas import Persona, datas, pair
from app import db, orders, ref_wallet, security, service
from app.db import (AuditLog, AdminNotification, Payment, RefWalletTxn, Referral, User,
                    WithdrawalRequest)

CARD = "6037991234567893"            # Luhn-valid
CARD_FA = "۶۰۳۷-۹۹۱۲-۳۴۵۶-۷۸۹۳"      # same, Persian digits + dashes
IBAN = "IR062960000000100324200001"  # mod-97 valid
OWNER_TG = 860835914                 # ADMIN_TELEGRAM_IDS in test_all


def mina():
    return Persona("telegram", 9501, "Mina", 27, "female")


def reza():
    return Persona("telegram", 9502, "Reza", 25, "male")


def bale_friend():
    return Persona("bale", 9503, "Arash", 24, "male")


def owner():
    return Persona("telegram", OWNER_TG, "Boss", 35, "male")


async def ref_code(p: Persona) -> str:
    return (await p.user()).referral_code


async def invite(referrer: Persona, friend: Persona, adapters_, finish=True) -> None:
    """friend opens referrer's link (/start ref_CODE) and optionally registers."""
    await friend.say(f"/start ref_{await ref_code(referrer)}")
    if finish:
        await friend.register(adapters_)


async def pay(friend: Persona, coins: int, amount: int, charge: str, recipient: Persona | None = None):
    payer = await friend.user()
    target = await recipient.user() if recipient else None
    async with db.session_scope() as s:
        payload = await orders.create(s, payer, coins, amount, recipient=target)
    currency = "XTR" if friend.platform == "telegram" else "IRR"
    msg = {"from": {"id": friend.pid}, "successful_payment": {
        "invoice_payload": payload, "currency": currency, "total_amount": amount,
        "telegram_payment_charge_id": charge}}
    from app import bot
    await bot.handle_successful_payment(friend.platform, msg)


async def balance(p: Persona) -> int:
    return int((await p.user()).ref_balance or 0)


async def set_ref_balance(p: Persona, n: int) -> None:
    async with db.session_scope() as s:
        await s.execute(update(User).where(User.platform == p.platform,
                                           User.platform_user_id == str(p.pid)).values(ref_balance=n))


def all_text(p: Persona) -> str:
    return "\n".join(p.texts())


# ----------------------------------------------------------------- units ---
def test_destination_validation():
    assert ref_wallet.normalize_destination(CARD) == ("card", CARD)
    assert ref_wallet.normalize_destination(CARD_FA) == ("card", CARD)
    assert ref_wallet.normalize_destination("6037991234567890") is None     # bad Luhn
    assert ref_wallet.normalize_destination(IBAN) == ("sheba", IBAN)
    assert ref_wallet.normalize_destination(IBAN[2:]) == ("sheba", IBAN)    # without «IR»
    assert ref_wallet.normalize_destination("ir 0629 6000 0000 1003 2420 0001") == ("sheba", IBAN)
    assert ref_wallet.normalize_destination("IR072960000000100324200001") is None  # bad checksum
    assert ref_wallet.normalize_destination("hello") is None
    assert ref_wallet.mask("card", CARD) == "6037-99**-****-7893"
    assert ref_wallet.config({"referralCommissionPercent": 500, "referralMinWithdrawToman": -5}) == (90, 1000)


# --------------------------------------------------------------- counter ---
@pytest.mark.asyncio
async def test_link_counter_shows_everyone_who_came_and_completed_signups(adapters):
    m = mina()
    await m.register(adapters)
    a, b, c = reza(), bale_friend(), Persona("telegram", 9504, "Kian", 30, "male")
    await invite(m, a, adapters)                 # came + registered
    await invite(m, c, adapters, finish=False)   # came, signup unfinished
    await b.say(f"/start ref_{await ref_code(m)}")  # other platform: not counted (same-platform rule)
    m.mark()
    await m.press("referral")
    txt = all_text(m)
    assert "تا الان ۲ نفر با لینک تو اومدن" in txt
    assert "۱ نفر ثبت‌نامشون رو کامل کردن" in txt
    assert "۲۰٪" in txt and "rw:home" in datas(m.last_kb()) and "back_home" in datas(m.last_kb())
    m.assert_clean()


@pytest.mark.asyncio
async def test_second_invite_link_does_not_steal_the_referral(adapters):
    m, r = mina(), reza()
    await m.register(adapters); await r.register(adapters)
    f = Persona("telegram", 9505, "Taha", 22, "male")
    await f.say(f"/start ref_{await ref_code(m)}")
    await f.say(f"/start ref_{await ref_code(r)}")
    await f.register(adapters)
    assert (await f.user()).referred_by_id == (await m.user()).id
    async with db.session_scope() as s:
        assert (await s.execute(select(func.count(Referral.id)))).scalar_one() == 1


# ------------------------------------------------------------ commission ---
@pytest.mark.asyncio
async def test_stars_purchase_pays_20_percent_for_life_and_is_idempotent(adapters):
    m, r = mina(), reza()
    await m.register(adapters)
    await invite(m, r, adapters)
    async with db.session_scope() as s:
        store = await service.get_setting(s, "store")
    rate = store["coinsPerStar"] * store["tomanPerCoin"]   # toman per star
    m.mark()
    await pay(r, 500, 25, "stars-1")
    expected = 25 * rate * 20 // 100
    assert await balance(m) == expected
    assert (await m.user()).ref_earned_total == expected
    assert "یکی از دوستانی که دعوت کردی خرید کرد" in all_text(m)
    # duplicate delivery of the same payment → no second commission
    from app import bot
    async with db.session_scope() as s:
        p = (await s.execute(select(Payment))).scalar_one()
    dup = {"from": {"id": r.pid}, "successful_payment": {"invoice_payload": p.invoice_payload,
           "currency": "XTR", "total_amount": 25, "telegram_payment_charge_id": "stars-1"}}
    await bot.handle_successful_payment("telegram", dup)
    assert await balance(m) == expected
    # lifetime: a second (later) purchase earns again
    await pay(r, 100, 5, "stars-2")
    assert await balance(m) == expected + 5 * rate * 20 // 100
    async with db.session_scope() as s:
        rows = list((await s.execute(select(RefWalletTxn))).scalars())
    assert [t.kind for t in rows] == ["commission", "commission"] and rows[0].percent == 20


@pytest.mark.asyncio
async def test_bale_toman_purchase_example_500k_gives_100k(adapters):
    m, f = Persona("bale", 9511, "Mahsa", 28, "female"), bale_friend()
    await m.register(adapters)
    await invite(m, f, adapters)
    await pay(f, 2500, 5_000_000, "bale-500k")       # 5,000,000 Rial = 500,000 Toman
    assert await balance(m) == 100_000


@pytest.mark.asyncio
async def test_gift_purchase_counts_for_the_payer_and_non_referred_earns_nothing(adapters):
    m, r = mina(), reza()
    await m.register(adapters)
    await invite(m, r, adapters)
    other = Persona("telegram", 9506, "Sina", 29, "male")
    await other.register(adapters)
    await pay(other, 100, 5, "no-ref")                 # nobody invited Sina
    assert await balance(m) == 0
    await pay(r, 100, 5, "gift-charge", recipient=other)  # Reza gifts coins
    assert await balance(m) > 0


@pytest.mark.asyncio
async def test_percent_is_configurable_and_zero_disables(adapters):
    m, r = mina(), reza()
    await m.register(adapters)
    await invite(m, r, adapters)
    async with db.session_scope() as s:
        eco = await service.get_setting(s, "economy")
        eco["referralCommissionPercent"] = 0
        await service.set_setting(s, "economy", eco)
    await pay(r, 100, 5, "zero-pct")
    assert await balance(m) == 0
    async with db.session_scope() as s:
        eco = await service.get_setting(s, "economy")
        eco["referralCommissionPercent"] = 50
        await service.set_setting(s, "economy", eco)
    await pay(r, 100, 4, "half-pct")
    async with db.session_scope() as s:
        store = await service.get_setting(s, "store")
    assert await balance(m) == 4 * store["coinsPerStar"] * store["tomanPerCoin"] // 2


@pytest.mark.asyncio
async def test_fraud_flagged_referral_earns_nothing(adapters):
    m, r = mina(), reza()
    await m.register(adapters)
    await invite(m, r, adapters)
    async with db.session_scope() as s:
        await s.execute(update(Referral).values(status="fraud"))
    await pay(r, 100, 5, "fraud-charge")
    assert await balance(m) == 0


@pytest.mark.asyncio
async def test_refund_reverses_the_commission_once(adapters):
    tg, _ = adapters
    calls = []

    async def refund(pid, charge):
        calls.append(charge)
    tg.refund_payment = refund
    m, r = mina(), reza()
    await m.register(adapters)
    await invite(m, r, adapters)
    await pay(r, 100, 5, "refund-me")
    earned = await balance(m)
    assert earned > 0
    async with db.session_scope() as s:
        pid = (await s.execute(select(Payment.id))).scalar_one()
    await orders.refund(pid, "owner")
    await orders.refund(pid, "owner")
    assert await balance(m) == 0 and (await m.user()).ref_earned_total == 0
    async with db.session_scope() as s:
        kinds = [t.kind for t in (await s.execute(select(RefWalletTxn).order_by(RefWalletTxn.id))).scalars()]
    assert kinds == ["commission", "reversal"] and calls == ["refund-me"]


# ------------------------------------------------------------- withdraw ----
@pytest.mark.asyncio
async def test_withdraw_below_minimum_is_explained_and_convert_works(adapters):
    m = mina()
    await m.register(adapters)
    await set_ref_balance(m, 1_000)
    coins0 = await m.coins()
    m.mark()
    await m.press("rw:home")
    kb = datas(m.last_kb())
    assert "rw:wd" in kb and "rw:conv" in kb and "rw:hist" in kb
    await m.press("rw:wd")
    assert "حداقل مبلغ برداشت ۱۰۰٬۰۰۰ تومانه" in all_text(m)
    assert (await m.user()).state is None
    async with db.session_scope() as s:
        rate = (await service.get_setting(s, "store"))["tomanPerCoin"]
    m.mark()
    await m.press("rw:conv")
    ok = [d for d in datas(m.last_kb()) if d.startswith("rw:convok:")]
    assert ok == [f"rw:convok:{1000 // rate}:{rate}"]
    await m.press(ok[0])
    await m.press(ok[0])                      # double tap: no double conversion
    assert await m.coins() == coins0 + 1000 // rate
    assert await balance(m) == 1000 - (1000 // rate) * rate
    m.assert_clean()


@pytest.mark.asyncio
async def test_full_withdrawal_flow_card_then_admin_pays(adapters):
    m = mina()
    await m.register(adapters)
    await set_ref_balance(m, 150_000)
    await m.press("rw:wd")
    assert (await m.user()).state["step"] == "ref_wd_dest"
    m.mark()
    await m.say("1234")
    assert "معتبر نیست" in all_text(m)
    await m.say(CARD_FA)
    st = (await m.user()).state
    assert st["step"] == "ref_wd_name" and CARD not in str(st)       # stored encrypted
    await m.say("123")
    assert (await m.user()).state["step"] == "ref_wd_name"
    m.mark()
    await m.say("مینا رضایی")
    assert "6037-99**-****-7893" in all_text(m) and "rw:wdok" in datas(m.last_kb())
    await m.press("rw:wdok")
    await m.press("rw:wdok")                    # double tap → still one request
    async with db.session_scope() as s:
        reqs = list((await s.execute(select(WithdrawalRequest))).scalars())
        notes = (await s.execute(select(func.count(AdminNotification.id)).where(
            AdminNotification.title == "درخواست برداشت درآمد دعوت"))).scalar_one()
    assert len(reqs) == 1 and reqs[0].amount == 150_000 and reqs[0].status == "pending"
    assert ref_wallet.unseal(reqs[0].destination_enc) == CARD and reqs[0].holder_name == "مینا رضایی"
    assert await balance(m) == 0 and notes == 1
    # a second request while one is pending is impossible
    await set_ref_balance(m, 200_000)
    await m.press("rw:wd")
    assert (await m.user()).state is None
    await set_ref_balance(m, 0)
    # admin marks it paid
    m.mark()
    r = await ref_wallet.decide(reqs[0].id, "paid", "web:boss", tracking="TRK-77")
    assert r.status == "paid"
    assert "واریز شد" in all_text(m) and "TRK-77" in all_text(m)
    assert await ref_wallet.decide(reqs[0].id, "rejected", "web:boss") is None   # final
    assert await balance(m) == 0
    m.assert_clean()


@pytest.mark.asyncio
async def test_iban_withdraw_reject_and_user_cancel_release_the_money(adapters):
    m = mina()
    await m.register(adapters)
    await set_ref_balance(m, 120_000)
    await m.press("rw:wd"); await m.say(IBAN); await m.say("Mina Rezaei"); await m.press("rw:wdok")
    async with db.session_scope() as s:
        req = (await s.execute(select(WithdrawalRequest))).scalar_one()
    assert req.method == "sheba" and await balance(m) == 0
    m.mark()
    await ref_wallet.decide(req.id, "rejected", "web:boss", note="نام صاحب حساب مطابقت ندارد")
    assert await balance(m) == 120_000
    assert "رد شد" in all_text(m) and "مطابقت ندارد" in all_text(m)
    # second request, cancelled by the user
    await m.press("rw:wd"); await m.say(CARD); await m.say("Mina Rezaei"); await m.press("rw:wdok")
    async with db.session_scope() as s:
        req2 = (await s.execute(select(WithdrawalRequest).where(WithdrawalRequest.status == "pending"))).scalar_one()
    m.mark()
    await m.press("rw:home")
    assert f"rw:wdcancel:{req2.id}" in datas(m.last_kb())
    await m.press(f"rw:wdcancel:{req2.id}")
    assert await balance(m) == 120_000
    async with db.session_scope() as s:
        assert (await s.get(WithdrawalRequest, req2.id)).status == "cancelled"
    # another user can't cancel someone else's request
    r = reza()
    await r.register(adapters)
    await m.press("rw:wd"); await m.say(CARD); await m.say("Mina Rezaei"); await m.press("rw:wdok")
    async with db.session_scope() as s:
        req3 = (await s.execute(select(WithdrawalRequest).where(WithdrawalRequest.status == "pending"))).scalar_one()
    await r.press(f"rw:wdcancel:{req3.id}")
    async with db.session_scope() as s:
        assert (await s.get(WithdrawalRequest, req3.id)).status == "pending"


@pytest.mark.asyncio
async def test_cancel_word_and_commands_abandon_the_withdraw_flow(adapters):
    m = mina()
    await m.register(adapters)
    await set_ref_balance(m, 150_000)
    await m.press("rw:wd")
    await m.say("لغو")
    assert (await m.user()).state is None
    await m.press("rw:wd")
    await m.say("/start")
    assert (await m.user()).state is None
    async with db.session_scope() as s:
        assert (await s.execute(select(func.count(WithdrawalRequest.id)))).scalar_one() == 0
    m.assert_clean()


@pytest.mark.asyncio
async def test_withdraw_form_never_runs_inside_a_chat(adapters):
    """Card numbers / holder names must never be relayed to a chat partner."""
    a, b = mina(), Persona("bale", 9521, "Omid", 26, "male")
    await pair(adapters, a, b)
    await set_ref_balance(a, 150_000)
    a.mark()
    await a.press("rw:wd")
    assert "اول گفتگوی فعلی‌ت رو تموم کن" in all_text(a)
    assert (await a.user()).state is None
    # a leftover step from before (e.g. armed just now) never swallows chat lines
    await a.set_state({"step": "ref_wd_name", "method": "card", "dest": "x", "mask": "m"})
    b.mark()
    await a.say("سلام خوبی؟")
    assert "سلام خوبی؟" in all_text(b)
    assert (await a.user()).state is None
    async with db.session_scope() as s:
        assert (await s.execute(select(func.count(WithdrawalRequest.id)))).scalar_one() == 0
    a.assert_clean()


@pytest.mark.asyncio
async def test_banned_user_cannot_use_the_wallet(adapters):
    m = mina()
    await m.register(adapters)
    await set_ref_balance(m, 150_000)
    async with db.session_scope() as s:
        u = (await s.execute(select(User).where(User.platform_user_id == str(m.pid)))).scalar_one()
        await service.ban_user(s, u, "temporary", "manual_admin", "test", "test", hours=2)
    m.mark()
    await m.press("rw:wd")
    await m.press("rw:home")
    assert (await m.user()).state is None
    assert not any("برداشت" in t for t in m.texts())


@pytest.mark.asyncio
async def test_deleting_the_account_cancels_pending_withdrawal(adapters):
    m = mina()
    await m.register(adapters)
    await set_ref_balance(m, 150_000)
    await m.press("rw:wd"); await m.say(CARD); await m.say("Mina R"); await m.press("rw:wdok")
    async with db.session_scope() as s:
        u = (await s.execute(select(User).where(User.platform_user_id == str(m.pid)))).scalar_one()
        await service.delete_account(s, u)
    async with db.session_scope() as s:
        assert (await s.execute(select(WithdrawalRequest))).scalar_one().status == "cancelled"


# ---------------------------------------------------------------- export ---
async def _chat_with_messages(adapters_):
    a, b = mina(), Persona("bale", 9531, "Omid", 26, "male")
    await pair(adapters_, a, b)
    await a.say("سلام از مینا")
    await b.say("سلام از امید")
    await a.say("خط اول\nخط دوم")
    await a.press_chat("chat_end")
    return a, b


@pytest.mark.asyncio
async def test_bot_owner_gets_messages_txt_and_it_is_audited(adapters, monkeypatch):
    a, b = await _chat_with_messages(adapters)
    o = owner()
    await o.register(adapters)
    target = await a.user()
    o.mark()
    await o.press(f"admuser_{target.id}")
    assert f"admux_{target.id}" in datas(o.last_kb())
    sent = []
    tg, _ = adapters

    async def send_media(chat_id, msg_type, file_id=None, *, caption="", bytes_data=None,
                         filename="file", reply_to=None, extra=None):
        sent.append((chat_id, msg_type, filename, bytes_data, caption))
        return {"message_id": 1}
    monkeypatch.setattr(tg, "send_media", send_media)
    await o.press(f"admux_{target.id}")
    assert len(sent) == 1
    chat_id, mtype, filename, data, caption = sent[0]
    assert str(chat_id) == str(OWNER_TG) and mtype == "document"
    assert filename.startswith(f"hamchat-messages-{target.public_id}-") and filename.endswith(".txt")
    text = data.decode("utf-8-sig")
    partner = await b.user()
    assert "سلام از مینا" in text and "سلام از امید" in text and "خط دوم" in text
    assert partner.public_id in text and "گفتگو #" in text
    assert re.search(r"\[\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\]", text)
    assert "پیام‌ها: 3" in caption
    async with db.session_scope() as s:
        log = (await s.execute(select(AuditLog).where(AuditLog.action == "users.messages_exported"))).scalar_one()
    assert log.target_id == target.public_id


@pytest.mark.asyncio
async def test_non_owner_bot_admin_has_no_export(adapters):
    a, b = await _chat_with_messages(adapters)
    mod = Persona("telegram", 9541, "Mod", 30, "male")
    await mod.register(adapters)
    async with db.session_scope() as s:
        s.add(db.BotAdmin(platform="telegram", platform_user_id=str(mod.pid), role="senior_admin"))
    target = await a.user()
    mod.mark()
    await mod.press(f"admuser_{target.id}")
    assert f"admux_{target.id}" not in datas(mod.last_kb())
    mod.mark()
    await mod.press(f"admux_{target.id}")
    assert "[document]" not in mod.texts()
    async with db.session_scope() as s:
        assert (await s.execute(select(func.count(AuditLog.id)).where(
            AuditLog.action == "users.messages_exported"))).scalar_one() == 0


@pytest.mark.asyncio
async def test_bot_eco_panel_sets_commission_and_minimum_with_bounds(adapters):
    o = owner()
    await o.register(adapters)
    o.mark()
    await o.press("adm_eco")
    kb = datas(o.last_kb())
    assert "admeco_refpct" in kb and "admeco_refmin" in kb
    await o.press("admeco_refpct")
    o.mark()
    await o.say("95")
    assert "باید بین" in all_text(o)
    await o.press("admeco_refpct")
    await o.say("۲۵")
    await o.press("admeco_refmin")
    await o.say("200000")
    async with db.session_scope() as s:
        eco = await service.get_setting(s, "economy")
    assert eco["referralCommissionPercent"] == 25 and eco["referralMinWithdrawToman"] == 200000


# ------------------------------------------------------------------- web ---
@asynccontextmanager
async def client(role="owner", username="aff"):
    from app.main import app
    async with db.session_scope() as s:
        s.add(db.WebAdmin(username=username, password_hash=security.hash_password("OwnerPassword123!"), role=role))
    c = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")
    r = await c.post("/api/admin/v1/auth/login", json={"username": username, "password": "OwnerPassword123!"})
    assert r.status_code == 200, r.text
    try:
        yield c
    finally:
        await c.aclose()


async def csrf(c) -> dict:
    me = await c.get("/api/admin/v1/auth/me")
    return {"X-CSRF-Token": me.headers["x-csrf-token"]}


@pytest.mark.asyncio
async def test_web_export_download_and_dossier_flag(adapters):
    a, b = await _chat_with_messages(adapters)
    target = await a.user()
    async with client() as c:
        d = (await c.get(f"/api/admin/v1/users/{target.id}/dossier")).json()
        assert d["permissions"]["exportMessages"] is True
        assert d["refWallet"]["balance"] == 0
        r = await c.get(f"/api/admin/v1/users/{target.public_id}/messages-export")
        assert r.status_code == 200
        assert r.headers["content-type"].startswith("text/plain")
        assert "attachment" in r.headers["content-disposition"] and ".txt" in r.headers["content-disposition"]
        assert r.headers["x-export-messages"] == "3"
        body = r.content.decode("utf-8-sig")
        assert "سلام از مینا" in body and "سلام از امید" in body
    async with db.session_scope() as s:
        assert (await s.execute(select(func.count(AuditLog.id)).where(
            AuditLog.action == "users.messages_exported"))).scalar_one() == 1


@pytest.mark.asyncio
async def test_web_export_forbidden_for_senior_admin(adapters):
    a, _ = await _chat_with_messages(adapters)
    target = await a.user()
    async with client("senior_admin") as c:
        d = (await c.get(f"/api/admin/v1/users/{target.id}/dossier")).json()
        assert d["permissions"]["exportMessages"] is False
        r = await c.get(f"/api/admin/v1/users/{target.id}/messages-export")
        assert r.status_code == 403


@pytest.mark.asyncio
async def test_web_withdrawals_list_reveal_and_decide(adapters):
    m = mina()
    await m.register(adapters)
    await set_ref_balance(m, 150_000)
    await m.press("rw:wd"); await m.say(CARD); await m.say("Mina R"); await m.press("rw:wdok")
    async with client() as c:
        data = (await c.get("/api/admin/v1/referral-earnings")).json()
        assert data["summary"]["pending"] == {"count": 1, "amount": 150_000}
        req = data["requests"][0]
        assert req["destinationMask"] == "6037-99**-****-7893" and CARD not in str(data)
        full = (await c.get(f"/api/admin/v1/withdrawals/{req['id']}/destination")).json()
        assert full["destination"] == CARD
        h = await csrf(c)
        r = await c.post(f"/api/admin/v1/withdrawals/{req['id']}/decide", json={"status": "rejected"}, headers=h)
        assert r.status_code == 422          # reason required
        r = await c.post(f"/api/admin/v1/withdrawals/{req['id']}/decide",
                         json={"status": "paid", "trackingCode": "123456"}, headers=h)
        assert r.status_code == 200 and r.json()["status"] == "paid"
        r = await c.post(f"/api/admin/v1/withdrawals/{req['id']}/decide",
                         json={"status": "paid"}, headers=h)
        assert r.status_code == 409
        paid = (await c.get("/api/admin/v1/referral-earnings", params={"status": "paid"})).json()
        assert paid["summary"]["paid"]["amount"] == 150_000 and len(paid["requests"]) == 1
    async with db.session_scope() as s:
        actions = {a.action for a in (await s.execute(select(AuditLog))).scalars()}
    assert {"withdrawal.destination_viewed", "withdrawal.paid"} <= actions
    async with client("moderator", "mod") as c2:   # moderators have no access
        assert (await c2.get("/api/admin/v1/referral-earnings")).status_code == 403
        assert (await c2.get(f"/api/admin/v1/withdrawals/{req['id']}/destination")).status_code == 403


@pytest.mark.asyncio
async def test_web_economy_config_accepts_new_keys_with_bounds(adapters):
    async with client() as c:
        h = await csrf(c)
        cfg = (await c.get("/api/admin/v1/economy")).json()["config"]
        assert cfg["referralCommissionPercent"] == 20 and cfg["referralMinWithdrawToman"] == 100000
        body = {k: cfg[k] for k in ("initialReward", "messageCost", "dailyBonus",
                                    "genderFilterMatchCost", "referralRewardPerParty")}
        r = await c.put("/api/admin/v1/economy/config", json=dict(body, referralCommissionPercent=91), headers=h)
        assert r.status_code == 422
        r = await c.put("/api/admin/v1/economy/config",
                        json=dict(body, referralCommissionPercent=15, referralMinWithdrawToman=250000), headers=h)
        assert r.status_code == 200 and r.json()["referralCommissionPercent"] == 15
        # an older panel build that doesn't send the new keys keeps them unchanged
        r = await c.put("/api/admin/v1/economy/config", json=body, headers=h)
        assert r.json()["referralMinWithdrawToman"] == 250000
