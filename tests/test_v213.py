"""v2.13: reply threading, robust same-platform media, Rial payment of
Telegram users through the Bale bot, and a web-panel restore that works."""
from __future__ import annotations

import gzip
import io
import json
import re
from datetime import timedelta

import pytest
from sqlalchemy import select, update

from test_all import FakeAdapter, adapters, clean_db, mk_user  # noqa: F401
from test_chat_personas import Persona, pair
from test_hardening import client
from app import backup, db, orders, service, uploads, xpay
from app.config import RUNTIME, settings
from app.db import ChatMessage, CoinTransaction, CrossPayLink, InvoiceOrder, Payment, User, utcnow
from app.i18n import tr
from app.platform import PlatformError, UnsupportedMethod

pytestmark = pytest.mark.asyncio


def got(p: Persona, key: str) -> bool:
    """Like Persona.got, for templates with {placeholders}."""
    prefix = tr("fa", key).split("{")[0]
    return any(t.startswith(prefix) for t in p.texts())


# ------------------------------------------------------------- replies ----
def _last_reply(adp, chat_id):
    """reply_to of the last text sent to chat_id."""
    idx = max(i for i, m in enumerate(adp.sent, 1) if str(m[0]) == str(chat_id) and isinstance(m[1], str)
              and not m[1].startswith("["))
    return adp.replies.get(idx)


async def _dst_of(src_msg_id):
    async with db.session_scope() as s:
        return (await s.execute(select(ChatMessage.dst_msg_id).where(
            ChatMessage.src_msg_id == src_msg_id))).scalar_one()


@pytest.mark.parametrize("plat_a,plat_b", [("telegram", "telegram"), ("bale", "bale"),
                                           ("telegram", "bale")])
async def test_reply_stays_a_reply_on_the_partner_side(adapters, plat_a, plat_b):
    tg, bale = adapters
    a = Persona(plat_a, 9701, "Arash", 25, "male")
    b = Persona(plat_b, 9702, "Bahar", 24, "female")
    await pair(adapters, a, b)
    adp_a, adp_b = (tg if plat_a == "telegram" else bale), (tg if plat_b == "telegram" else bale)

    await a.send(text="سلام، خوبی؟", message_id=50001)
    copy_at_b = await _dst_of(50001)
    assert copy_at_b
    # B replies to the copy they received → A sees a reply to A's ORIGINAL
    await b.send(text="مرسی، تو چطوری؟", message_id=60001,
                 reply_to_message={"message_id": copy_at_b})
    assert _last_reply(adp_a, a.pid) == 50001
    # A replies to their OWN earlier message → B sees a reply to B's copy
    await a.send(text="منظورم این بود", message_id=50002,
                 reply_to_message={"message_id": 50001})
    assert _last_reply(adp_b, b.pid) == copy_at_b
    # media replies thread too
    await b.send(photo=[{"file_id": "ph1", "file_unique_id": "u1", "file_size": 10}],
                 message_id=60002, reply_to_message={"message_id": copy_at_b})
    assert adp_a.media[-1]["reply_to"] == 50001
    # a reply to something unknown (e.g. a bot notice) is sent as a plain message
    await b.send(text="این یکی بی‌ربطه", message_id=60003, reply_to_message={"message_id": 1})
    assert _last_reply(adp_a, a.pid) is None


async def test_reply_target_gone_still_delivers(adapters, monkeypatch):
    tg, _ = adapters
    a, b = Persona("telegram", 9711, "Sami", 25, "male"), Persona("telegram", 9712, "Sima", 24, "female")
    await pair(adapters, a, b)
    await a.send(text="اولی", message_id=51001)
    copy_at_b = await _dst_of(51001)
    orig = tg.send_message

    async def picky(chat_id, text, keyboard=None, reply_to=None, bulk=False):
        if reply_to:
            raise PlatformError("sendMessage", 400, "Bad Request: message to be replied not found")
        return await orig(chat_id, text, keyboard, reply_to, bulk)
    monkeypatch.setattr(tg, "send_message", picky)
    before = await b.coins()
    await b.send(text="جواب", message_id=61001, reply_to_message={"message_id": copy_at_b})
    assert "جواب" in a.texts()
    assert await b.coins() == before - 1     # delivered → charged once, no refund dance


# --------------------------------------------------------------- media ----
async def test_bale_to_bale_sticker_is_relayed_by_file_id(adapters):
    _, bale = adapters
    a, b = Persona("bale", 9501, "Arash", 25, "male"), Persona("bale", 9502, "Bahar", 24, "female")
    await pair(adapters, a, b)
    before = await a.coins()
    await a.send(sticker={"file_id": "st1", "file_unique_id": "u1", "width": 512, "height": 512})
    sent = [m for m in bale.media if m["chat_id"] == str(b.pid) and m["type"] == "sticker"]
    assert sent and sent[-1]["file_id"] == "st1" and not sent[-1]["bytes"]
    assert not a.got("msg_rejected_bale_kind") and not a.got("msg_rejected_cross")
    assert await a.coins() == before - 1


@pytest.mark.parametrize("plat", ["telegram", "bale"])
@pytest.mark.parametrize("kind,payload", [
    ("sticker", {"file_id": "st9", "file_unique_id": "s9"}),
    ("video_note", {"file_id": "vn9", "file_unique_id": "v9", "length": 240, "duration": 3}),
    ("animation", {"file_id": "an9", "file_unique_id": "a9"}),
    ("voice", {"file_id": "vo9", "file_unique_id": "o9", "duration": 2}),
])
async def test_same_platform_media_falls_back_to_copy_message(adapters, monkeypatch, plat, kind, payload):
    """If re-sending by file_id is refused (unsupported method, odd file id …)
    the original message is copied instead of being lost."""
    tg, bale = adapters
    adp = tg if plat == "telegram" else bale
    a, b = Persona(plat, 9801, "Kian", 25, "male"), Persona(plat, 9802, "Kimia", 24, "female")
    await pair(adapters, a, b)

    async def refuse(*args, **kw):
        if args[1] == "sticker":
            raise PlatformError("sendSticker", 400, "Bad Request: wrong file identifier")
        raise UnsupportedMethod(args[1], "not supported")
    monkeypatch.setattr(adp, "send_media", refuse)
    before = await a.coins()
    await a.send(message_id=52001, **{kind: payload})
    assert (str(b.pid), a.pid, 52001, None) in adp.copies or (b.pid, a.pid, 52001, None) in adp.copies
    assert await a.coins() == before - 1
    assert not a.got("msg_not_delivered")


async def test_cross_platform_sticker_still_explained(adapters):
    a, b = Persona("telegram", 9901, "Tara", 25, "female"), Persona("bale", 9902, "Babak", 26, "male")
    await pair(adapters, a, b)
    before = await a.coins()
    await a.send(sticker={"file_id": "st1", "file_unique_id": "u1"})
    assert a.got("msg_rejected_cross")
    assert await a.coins() == before


# ------------------------------------------------------- Rial via Bale ----
@pytest.fixture
def bale_pay(monkeypatch):
    monkeypatch.setattr(settings, "bale_provider_token", "provider-token")
    return True


async def _enable_bale_payments():
    async with db.session_scope() as s:
        cfg = await service.get_setting(s, "app")
        cfg["paymentsBaleEnabled"] = True
        await service.set_setting(s, "app", cfg)
    service.invalidate_cache()


def _link_from(adp, chat_id):
    for m in reversed(adp.sent):
        if m[0] == chat_id and isinstance(m[2], list):
            for row in m[2]:
                for b in row:
                    if "url" in b:
                        return b["url"]
    return None


async def _get_link(tg, buyer: Persona, pkg="p50"):
    await buyer.press("xpay_menu")
    assert buyer.got("xpay_menu_title")
    await buyer.press(f"xpb_{pkg}")
    assert got(buyer, "xpay_link_ready")
    url = _link_from(tg, buyer.pid) or _link_from(tg, str(buyer.pid))
    m = re.fullmatch(r"https://ble\.ir/kchatbot\?start=xp([0-9a-f]{32})", url or "")
    assert m, url
    return m.group(1)


def _invoices(bale, chat_id):
    return [m for m in bale.sent if m[1] == "invoice" and str(m[0]) == str(chat_id)]


async def _bale_start(bale_pid, token):
    p = Persona("bale", bale_pid, "Payer", 30, "male")
    await p.say(f"/start xp{token}")
    return p


async def _first_pkg():
    async with db.session_scope() as s:
        pkg = (await s.execute(select(db.StorePackage).where(
            db.StorePackage.active == True, db.StorePackage.bale_enabled == True)  # noqa: E712
            .order_by(db.StorePackage.coins))).scalars().first()
        return pkg.id, pkg.coins


async def _settle(order_payload, payer_pid, amount, charge="ch-1", currency="IRR"):
    return await orders.settle("bale", {"from": {"id": payer_pid}, "successful_payment": {
        "currency": currency, "total_amount": amount, "invoice_payload": order_payload,
        "provider_payment_charge_id": charge}})


async def test_rial_payment_through_bale_credits_the_telegram_account(adapters, bale_pay):
    tg, bale = adapters
    await _enable_bale_payments()
    buyer = Persona("telegram", 7101, "Nima", 25, "male")
    await buyer.register(adapters)
    pkg_id, coins = await _first_pkg()
    start_coins = await buyer.coins()
    token = await _get_link(tg, buyer, pkg_id)

    # a brand-new Bale user opens the link: ONLY the invoice, nothing else
    bale.sent.clear()
    payer = await _bale_start(7201, token)
    assert [m[1] for m in bale.sent if str(m[0]) == "7201"] == ["invoice"]
    inv = _invoices(bale, 7201)[0]
    payload, prices = inv[2], inv[3]
    assert payload.startswith("order:")
    async with db.session_scope() as s:
        store = await service.get_setting(s, "store")
        order = await s.get(InvoiceOrder, payload[6:])
        assert order.platform == "bale" and order.currency == "IRR"
        assert order.coins == coins and order.amount == service.coins_price_toman(store, coins) * 10
        assert prices[0]["amount"] == order.amount
        buyer_user = (await s.execute(select(User).where(User.platform_user_id == "7101"))).scalar_one()
        assert order.recipient_id == order.buyer_id == buyer_user.id
        amount = order.amount
        # only the hash of the token is stored
        assert not (await s.execute(select(CrossPayLink).where(CrossPayLink.token_hash == token))).first()

    # pre-checkout: only the claiming Bale account, the exact amount, IRR
    async def pre(from_id, total, currency="IRR"):
        bale.calls = []
        from app import bot
        await bot.handle_pre_checkout("bale", {"id": "q", "from": {"id": from_id}, "currency": currency,
                                               "total_amount": total, "invoice_payload": payload})
        return [c for c in bale.calls if c[0] == "answerPreCheckoutQuery"][-1][1]["ok"]
    assert await pre(7201, amount) is True
    assert await pre(7299, amount) is False          # someone else
    assert await pre(7201, amount - 10) is False     # tampered amount
    assert await pre(7201, amount, "XTR") is False   # tampered currency

    # successful payment → coins on the TELEGRAM account; payer is told
    from app import bot
    await bot.handle_successful_payment("bale", {"from": {"id": 7201}, "successful_payment": {
        "currency": "IRR", "total_amount": amount, "invoice_payload": payload,
        "provider_payment_charge_id": "bale-ch-1"}})
    assert await buyer.coins() == start_coins + coins
    assert got(buyer, "pay_ok")
    assert got(payer, "xpay_paid_payer")
    async with db.session_scope() as s:
        pay = (await s.execute(select(Payment))).scalar_one()
        assert pay.user_id == buyer_user.id and pay.platform == "bale" and pay.currency == "IRR"
        txn = (await s.execute(select(CoinTransaction).where(
            CoinTransaction.user_id == buyer_user.id, CoinTransaction.amount == coins))).scalars().all()
        assert txn and txn[-1].type == "store_purchase"
        payer_user = (await s.execute(select(User).where(User.platform == "bale",
                                                         User.platform_user_id == "7201"))).scalar_one()
        assert payer_user.coin_balance == 0       # the Bale account never gets the coins

    # replaying the same charge credits nothing; a second charge is refused
    assert await _settle(payload, 7201, amount, "bale-ch-1") is None
    with pytest.raises(ValueError):
        await _settle(payload, 7201, amount, "bale-ch-2")
    assert await buyer.coins() == start_coins + coins


async def test_rial_link_is_one_time_and_expires(adapters, bale_pay):
    tg, bale = adapters
    await _enable_bale_payments()
    buyer = Persona("telegram", 7111, "Mina", 25, "female")
    await buyer.register(adapters)
    pkg_id, _ = await _first_pkg()

    token = await _get_link(tg, buyer, pkg_id)
    await _bale_start(7211, token)
    assert len(_invoices(bale, 7211)) == 1
    # second use — by anyone, including the first payer — is refused
    other = await _bale_start(7212, token)
    again = await _bale_start(7211, token)
    assert other.got("xpay_expired") and again.got("xpay_expired")
    assert not _invoices(bale, 7212) and len(_invoices(bale, 7211)) == 1

    # expiry after 10 minutes
    token2 = await _get_link(tg, buyer, pkg_id)
    async with db.session_scope() as s:
        await s.execute(update(CrossPayLink).where(CrossPayLink.token_hash == xpay.token_hash(token2))
                        .values(expires_at=utcnow() - timedelta(seconds=1)))
    late = await _bale_start(7213, token2)
    assert late.got("xpay_expired") and not _invoices(bale, 7213)

    # a new link revokes the previous unused one
    t3 = await _get_link(tg, buyer, pkg_id)
    t4 = await _get_link(tg, buyer, pkg_id)
    p3 = await _bale_start(7214, t3)
    assert p3.got("xpay_expired")
    await _bale_start(7215, t4)
    assert _invoices(bale, 7215)

    # guessed / malformed tokens
    g = await _bale_start(7216, "0" * 32)
    assert g.got("xpay_expired")
    async with db.session_scope() as s:
        link = (await s.execute(select(CrossPayLink).where(
            CrossPayLink.token_hash == xpay.token_hash(t4)))).scalar_one()
        assert abs((link.expires_at - link.created_at) - timedelta(minutes=10)) < timedelta(seconds=2)


async def test_rial_link_cannot_be_abused(adapters, bale_pay):
    tg, bale = adapters
    # gateway off → no link at all
    buyer = Persona("telegram", 7121, "Reza", 25, "male")
    await buyer.register(adapters)
    await buyer.press("xpay_menu")
    assert buyer.got("pay_unavailable")
    await _enable_bale_payments()
    # Bale users can't mint links; first-offer / unknown packages refused
    baler = Persona("bale", 7122, "Bale", 25, "male")
    await baler.register(adapters)
    await baler.press("xpb_p50")
    assert baler.got("pay_unavailable")
    await buyer.press("xpb_first_offer")
    assert buyer.got("xpay_bad_package")
    await buyer.press("xpb_nope")
    assert buyer.got("xpay_bad_package")
    async with db.session_scope() as s:
        assert not (await s.execute(select(CrossPayLink))).first()
    # /start xp… on TELEGRAM is not a payment entry
    pkg_id, _ = await _first_pkg()
    token = await _get_link(tg, buyer, pkg_id)
    tg_user = Persona("telegram", 7123, "Tg", 25, "male")
    await tg_user.say(f"/start xp{token}")
    assert not [m for m in tg.sent if m[1] == "invoice"]
    # creation is rate limited
    for _ in range(8):
        await buyer.press(f"xpb_{pkg_id}")
    assert buyer.got("xpay_rate")
    # a banned buyer cannot open the menu path
    async with db.session_scope() as s:
        u = (await s.execute(select(User).where(User.platform_user_id == "7121"))).scalar_one()
        u.status = "banned"
    from app.limits import message_limiter
    message_limiter.entries.clear()
    with pytest.raises(xpay.XPayError):
        await xpay.create_link(u, package_id=pkg_id)


async def test_rial_custom_amount(adapters, bale_pay):
    tg, bale = adapters
    await _enable_bale_payments()
    buyer = Persona("telegram", 7131, "Ava", 25, "female")
    await buyer.register(adapters)
    await buyer.press("xpay_custom")
    assert got(buyer, "store_custom_ask")
    await buyer.say("۷۵")
    assert got(buyer, "xpay_link_ready")
    url = _link_from(tg, buyer.pid) or _link_from(tg, str(buyer.pid))
    token = url.split("start=xp")[1]
    await _bale_start(7231, token)
    inv = _invoices(bale, 7231)[0]
    async with db.session_scope() as s:
        store = await service.get_setting(s, "store")
        assert inv[3][0]["amount"] == service.coins_price_toman(store, 75) * 10
        assert (await s.get(InvoiceOrder, inv[2][6:])).coins == 75


async def test_concurrent_claims_issue_one_invoice(adapters, bale_pay):
    import asyncio
    tg, bale = adapters
    await _enable_bale_payments()
    buyer = Persona("telegram", 7141, "Leo", 25, "male")
    await buyer.register(adapters)
    pkg_id, _ = await _first_pkg()
    token = await _get_link(tg, buyer, pkg_id)
    payers = []
    async with db.session_scope() as s:
        for pid in ("7241", "7242", "7243"):
            u = User(platform="bale", platform_user_id=pid, display_name="P", age=0, gender="male")
            s.add(u)
            await s.flush()
            payers.append(u)
    await asyncio.gather(*(xpay.claim(p, token) for p in payers), return_exceptions=True)
    assert len([m for m in bale.sent if m[1] == "invoice"]) == 1


# ------------------------------------------------------------- restore ----
async def _owner_headers(c):
    token = (await c.get("/api/admin/v1/auth/me")).headers["x-csrf-token"]
    return {"X-CSRF-Token": token}


async def test_restore_from_server_history_downloads_and_verifies(adapters):
    tg, _ = adapters
    await mk_user(pid="8101", name="Before")
    rec = await backup.run_backup_job(tg, "manual", created_by="test")
    assert rec.parts and rec.parts[0]["file_id"]
    async with client() as c:
        h = await _owner_headers(c)
        r = await c.post("/api/admin/v1/backups/restore/validate", json={"backupId": rec.id}, headers=h)
        body = r.json()
        assert r.status_code == 200 and body["valid"] and body["checksumMatch"] is True, body
        r = await c.post("/api/admin/v1/backups/restore/execute", json={
            "uploadId": body["uploadId"], "confirmationPhrase": "RESTORE HAMCHAT DB",
            "password": "OwnerPassword123!"}, headers=h)
        assert r.status_code == 200 and r.json()["status"] == "succeeded", r.text


async def test_restore_from_history_old_record_explains_upload(adapters):
    async with db.session_scope() as s:
        s.add(db.BackupRecord(id="BKP-old", filename="old.enc", schema_version="1.0.0",
                              sha256="x" * 64, parts=[{"index": 1, "message_id": 5}]))
    async with client() as c:
        h = await _owner_headers(c)
        r = await c.post("/api/admin/v1/backups/restore/validate", json={"backupId": "BKP-old"}, headers=h)
        body = r.json()
        assert not body["valid"] and "uploadId" not in body
        assert any("آپلود" in w for w in body["warnings"])


async def test_restore_from_history_detects_tampered_file(adapters):
    tg, _ = adapters
    await mk_user(pid="8111")
    rec = await backup.run_backup_job(tg, "manual")
    tg.files[rec.parts[0]["file_id"]] = b"tampered"
    async with client() as c:
        h = await _owner_headers(c)
        body = (await c.post("/api/admin/v1/backups/restore/validate", json={"backupId": rec.id},
                             headers=h)).json()
        assert not body["valid"] and body["checksumMatch"] is False and "uploadId" not in body


async def test_restore_upload_of_split_parts_in_any_order(adapters):
    await mk_user(pid="8121")
    async with db.session_scope() as s:
        _, blob = await backup.create_backup(s, "manual")
    half = len(blob) // 2
    files = [("file", ("hamchat_db.json.gz.enc.part02of02", blob[half:])),
             ("file", ("hamchat_db.json.gz.enc.part01of02", blob[:half]))]
    async with client() as c:
        h = await _owner_headers(c)
        r = await c.post("/api/admin/v1/backups/restore/validate-file", files=files, headers=h)
        assert r.status_code == 200 and r.json()["valid"], r.text


async def test_refused_restore_keeps_the_upload_for_a_retry(adapters):
    await mk_user(pid="8131")
    async with db.session_scope() as s:
        _, blob = await backup.create_backup(s, "manual")
    async with client() as c:
        h = await _owner_headers(c)
        up = (await c.post("/api/admin/v1/backups/restore/validate-file",
                           files={"file": ("b.enc", blob)}, headers=h)).json()["uploadId"]
        RUNTIME["backup_in_progress"] = True
        try:
            r = await c.post("/api/admin/v1/backups/restore/execute", json={
                "uploadId": up, "confirmationPhrase": "RESTORE HAMCHAT DB",
                "password": "OwnerPassword123!"}, headers=h)
        finally:
            RUNTIME["backup_in_progress"] = False
        assert r.status_code == 409 and r.json()["code"] == "RESTORE_BUSY"
        assert "چند دقیقه" in r.json()["detail"]
        r = await c.post("/api/admin/v1/backups/restore/execute", json={
            "uploadId": up, "confirmationPhrase": "RESTORE HAMCHAT DB",
            "password": "OwnerPassword123!"}, headers=h)
        assert r.status_code == 200 and r.json()["status"] == "succeeded", r.text
    assert up not in uploads._uploads


async def test_restore_tolerates_columns_from_another_version(adapters):
    await mk_user(pid="8141", name="Keep")
    async with db.session_scope() as s:
        raw = await backup._export(s)
    payload = json.loads(raw)
    for row in payload["data"]["users"]:
        row["legacy_column_removed_later"] = 1
    blob = gzip.compress(json.dumps(payload).encode())
    res = await backup.execute_restore(blob, settings.backup_password)
    assert res["status"] == "succeeded", res
    async with db.session_scope() as s:
        assert (await s.execute(select(User).where(User.display_name == "Keep"))).first()


# ------------------------------------------- dashboard card filters ----
async def test_dashboard_card_filters_match_their_metrics(adapters):
    """Clicking «فعال امروز» / «ثبت‌نام جدید ۷ یا ۳۰ روز» lands on the same population."""
    old = await mk_user(pid="8201", name="Old")
    week = await mk_user(pid="8202", name="Week")
    today = await mk_user(pid="8203", name="Today")
    peer = await mk_user(pid="8204", name="Peer")
    now = utcnow()
    async with db.session_scope() as s:
        await s.execute(update(User).where(User.id == old.id).values(registered_at=now - timedelta(days=40)))
        await s.execute(update(User).where(User.id == week.id).values(registered_at=now - timedelta(days=5)))
        await s.execute(update(User).where(User.id == peer.id).values(registered_at=now - timedelta(days=20)))
        chat = db.Chat(user_a_id=old.id, user_b_id=today.id, age_group="18-25")
        s.add(chat)
        await s.flush()
        s.add(ChatMessage(chat_id=chat.id, sender_id=old.id, msg_type="text", text="hi", created_at=now - timedelta(hours=2)))
        s.add(ChatMessage(chat_id=chat.id, sender_id=week.id, msg_type="text", text="hey", created_at=now - timedelta(days=3)))
    async with client() as c:
        async def ids(status):
            r = await c.get("/api/admin/v1/users", params={"status": status, "pageSize": 100})
            assert r.status_code == 200, r.text
            return {u["publicId"] for u in r.json()}
        pub = {}
        async with db.session_scope() as s:
            for u in (old, week, today, peer):
                pub[u.display_name] = (await s.get(User, u.id)).public_id
        assert await ids("active24h") == {pub["Old"]}                 # sent a message today
        assert await ids("active7d") == {pub["Old"], pub["Week"]}
        assert pub["Week"] in await ids("new7d") and pub["Old"] not in await ids("new7d")
        assert pub["Peer"] in await ids("new30d") and pub["Old"] not in await ids("new30d")


# ---------------------------------------------- report → conversation ----
async def _reported_chat(minutes_after=0):
    a = await mk_user(pid="8301", name="Reporter")
    b = await mk_user(pid="8302", name="Reported")
    now = utcnow()
    async with db.session_scope() as s:
        chat = db.Chat(user_a_id=a.id, user_b_id=b.id, age_group="18-25", has_report=True)
        s.add(chat)
        await s.flush()
        s.add(ChatMessage(chat_id=chat.id, sender_id=a.id, msg_type="text", text="سلام", created_at=now - timedelta(minutes=3)))
        s.add(ChatMessage(chat_id=chat.id, sender_id=b.id, msg_type="text", text="بی‌ادبی", flagged=True,
                          flag_reason="profanity", created_at=now - timedelta(minutes=2)))
        s.add(ChatMessage(chat_id=chat.id, sender_id=b.id, msg_type="photo", media_file_id="F1",
                          created_at=now - timedelta(minutes=1)))
        s.add(ChatMessage(chat_id=chat.id, sender_id=a.id, msg_type="text", text="long after",
                          created_at=now + timedelta(minutes=30)))
        rep = db.Report(chat_id=chat.id, reporter_id=a.id, reported_id=b.id, reason="insult", created_at=now)
        s.add(rep)
        await s.flush()
        return rep.id, a, b


async def test_report_conversation_shows_messages_up_to_the_report(adapters):
    rid, a, b = await _reported_chat()
    async with client("moderator") as c:
        r = await c.get(f"/api/admin/v1/reports/{rid}/conversation")
        assert r.status_code == 200, r.text
        body = r.json()
    assert body["available"] and body["reporterId"] == str(a.id) and body["reportedId"] == str(b.id)
    texts = [m["text"] for m in body["messages"]]
    assert "سلام" in texts and "long after" not in texts      # cut at the report (+5 min)
    flagged = [m for m in body["messages"] if m["flagged"]]
    assert len(flagged) == 1 and flagged[0]["senderId"] == str(b.id)
    assert any(m["type"] == "photo" for m in body["messages"])
    async with db.session_scope() as s:
        logs = (await s.execute(select(db.AuditLog).where(db.AuditLog.action == "reports.conversation_viewed"))).scalars().all()
    assert len(logs) == 1


async def test_report_conversation_needs_chat_permission(adapters):
    rid, _, _ = await _reported_chat()
    async with client("support") as c:          # support can list reports but not read chats
        r = await c.get(f"/api/admin/v1/reports/{rid}/conversation")
        assert r.status_code == 403
        assert (await c.get("/api/admin/v1/reports/999999/conversation")).status_code in (403, 404)


async def test_report_conversation_for_anonymous_message_report(adapters):
    a = await mk_user(pid="8311", name="R1")
    b = await mk_user(pid="8312", name="R2")
    async with db.session_scope() as s:
        rep = db.Report(chat_id=None, reporter_id=a.id, reported_id=b.id, reason="spam")
        s.add(rep)
        await s.flush()
        rid = rep.id
    async with client() as c:
        body = (await c.get(f"/api/admin/v1/reports/{rid}/conversation")).json()
        assert body["available"] is False and body["note"] and body["messages"] == []
        assert (await c.get("/api/admin/v1/reports/999999/conversation")).status_code == 404


async def test_resolve_rejects_unknown_action_and_warn_reaches_user(adapters):
    tg, _ = adapters
    rid, _, b = await _reported_chat()
    async with client() as c:
        me = await c.get("/api/admin/v1/auth/me")
        h = {"X-CSRF-Token": me.headers["x-csrf-token"]}
        r = await c.post(f"/api/admin/v1/reports/{rid}/resolve", json={"action": "nuke", "note": ""}, headers=h)
        assert r.status_code == 400 and r.json()["code"] == "INVALID_ACTION"
        r = await c.post(f"/api/admin/v1/reports/{rid}/resolve", json={"action": "warn", "note": "x"}, headers=h)
        body = r.json()
        assert r.status_code == 200 and body["status"] == "action_taken" and body["warningDelivered"] is True
    assert any(str(m[0]) == "8302" and str(m[1]).startswith(tr("fa", "report_warning")[:20]) for m in tg.sent)
    async with db.session_scope() as s:
        assert (await s.get(User, b.id)).status != "banned"     # a warning is not a ban


async def test_dismiss_is_harmless(adapters):
    tg, _ = adapters
    rid, _, b = await _reported_chat()
    before = len(tg.sent)
    async with client() as c:
        me = await c.get("/api/admin/v1/auth/me")
        r = await c.post(f"/api/admin/v1/reports/{rid}/resolve", json={"action": "dismiss", "note": ""},
                         headers={"X-CSRF-Token": me.headers["x-csrf-token"]})
        assert r.status_code == 200 and r.json()["status"] == "dismissed"
    assert len(tg.sent) == before
