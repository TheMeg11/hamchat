"""Overhaul 2026-12-09 — content banks (§10), visual gifts (§6–§9),
gifted coins and name emoji sets (§26).

Every requirement is checked against the real engine/DB with the shared
``clean_db`` fixture from test_all.
"""
from __future__ import annotations

import pytest
from sqlalchemy import select

from test_all import FakeAdapter, adapters, clean_db, mk_user  # noqa: F401
from app import content_banks, db, gifts, service, shop_bot
from app import commerce as C
from app import emoji_sets

BANKS = ("compat", "askq", "coop", "truthdare", "guess", "common", "mood")


async def mk_pair(a, b):
    """Active anonymous chat between two users — visual gifts require it."""
    async with db.session_scope() as s:
        s.add(db.Chat(user_a_id=a.id, user_b_id=b.id, age_group="20-30",
                      status="active", kind="anon"))
        await s.flush()


# ============================================================== banks ======
def test_every_bank_has_1001_distinct_translated_entries():
    """Spec §10: ≥1001 DISTINCT source entries per bank × fa/en/ru.

    Translations of one entry do NOT count as separate entries; empty or
    duplicated entries fail validation.
    """
    import unicodedata

    def norm(s):
        return unicodedata.normalize("NFKC", (s or "")).replace("\u200c", "")

    for bank in BANKS:
        entries = content_banks.entries(bank)
        assert len(entries) >= 1001, bank
        seen = set()
        for e in entries:
            for loc in ("fa", "en", "ru"):
                assert e.get(loc), (bank, e.get("id"), loc)
            key = norm(e["fa"])
            assert key not in seen, (bank, e["id"], "duplicate fa")
            seen.add(key)
        # the validator used by CI agrees
        report = content_banks.validate_bank(bank)
        assert report["ok"] and report["blank"] == 0 and report["malformed"] == 0


def test_bank_specific_shapes():
    truthdare = content_banks.entries("truthdare")
    assert all(e.get("type") in ("truth", "dare") for e in truthdare)
    assert any(e["type"] == "truth" for e in truthdare) and any(e["type"] == "dare" for e in truthdare)
    guess = content_banks.entries("guess")
    for e in guess[:50] + guess[-50:]:
        assert e.get("answer") and e.get("clues")
        assert len(e["clues"]) >= 1
        for loc in ("fa", "en", "ru"):
            assert e["answer"].get(loc)
    common = content_banks.entries("common")
    assert all(e.get("options") for e in common)
    mood = content_banks.entries("mood")
    assert all(e.get("fa") for e in mood)


async def test_pick_fresh_cycles_without_repeats_until_exhausted():
    """Spec §13 (askq): no repeated question until the bank is exhausted."""
    picked = []
    async with db.session_scope() as s:
        for _ in range(25):
            picked.append(await content_banks.pick_fresh(s, 4242, "askq"))
    ids = [p["id"] for p in picked]
    assert all(ids)
    assert len(set(ids)) == len(ids), "25 draws from a 1000+ bank must not repeat"


def test_compat_question_bank_is_registered():
    from app.compat_questions import QUESTIONS
    assert len(QUESTIONS) >= 1001
    assert all(q.get("q", {}).get("fa") for q in QUESTIONS[:100])


# ============================================================== gifts ======
def test_visual_catalog_prices_and_invariants():
    """Spec §8: 🌹=5, 🧸=50 and the strict maximum — admin-enforced."""
    assert gifts.DEFAULT_PRICES["rose"] == 5
    assert gifts.DEFAULT_PRICES["teddy"] == 50
    assert list(gifts.CATALOG_ORDER) == ["rose", "heart", "candy", "coffee", "book",
                                         "cake", "balloon", "bouquet", "teddy"]
    # invariants hold for the defaults
    gifts.check_prices(gifts.DEFAULT_PRICES)
    # the teddy must stay the strict maximum
    with pytest.raises(gifts.GiftError, match="TEDDY_MUST_BE_MAX"):
        gifts.check_prices({**gifts.DEFAULT_PRICES, "cake": 50})
    with pytest.raises(gifts.GiftError, match="TEDDY_MUST_BE_MAX"):
        gifts.check_prices({**gifts.DEFAULT_PRICES, "cake": 60})
    # and the fixed product prices are enforced
    with pytest.raises(gifts.GiftError, match="TEDDY_MUST_BE_50"):
        gifts.check_prices({**gifts.DEFAULT_PRICES, "teddy": 40})
    with pytest.raises(gifts.GiftError, match="ROSE_MUST_BE_5"):
        gifts.check_prices({**gifts.DEFAULT_PRICES, "rose": 6})


def test_prices_read_admin_setting_and_validate():
    cfg = {"rose": 5, "teddy": 50, "cake": 15}
    out = gifts.prices(cfg)
    assert out["cake"] == 15 and out["rose"] == 5
    with pytest.raises(gifts.GiftError):
        gifts.prices({"teddy": 50, "rose": 5, "cake": 50})


async def test_visual_gift_purchase_delivery_exactly_once(adapters):
    """Spec §6: delivery enters history only after successful delivery; the
    same purchase is never delivered or charged twice."""
    tg, _ = adapters
    a = await mk_user(pid="2101", coins=100)
    b = await mk_user(pid="2102", coins=0)
    await mk_pair(a, b)
    q = await C.quote(a.id, "teddy", b.id)
    assert q.coins == 50
    q, fresh = await C.purchase(a.id, q.id)
    assert fresh
    async with db.session_scope() as s:
        assert (await s.get(db.User, a.id)).coin_balance == 50
    await shop_bot.deliver_purchase(a, q, fresh)
    async with db.session_scope() as s:
        ev = (await s.execute(select(db.GiftEvent))).scalars().all()
        assert len(ev) == 1
        assert ev[0].status == "delivered" and ev[0].kind == "visual"
        assert ev[0].idempotency_key == f"gift:visual:{q.id}"
        q2 = await s.get(db.ShopQuote, q.id)
        assert q2.status == "delivered"
    # a repeated deliver call never duplicates history or charges
    await shop_bot.deliver_purchase(a, q, fresh=False)
    async with db.session_scope() as s:
        assert len((await s.execute(select(db.GiftEvent))).scalars().all()) == 1
        assert (await s.get(db.User, a.id)).coin_balance == 50


async def test_gift_failure_refunds_exactly_once(adapters):
    tg, _ = adapters
    a = await mk_user(pid="2103", coins=100)
    b = await mk_user(pid="2104", coins=0)
    await mk_pair(a, b)
    q, fresh = await C.purchase(a.id, (await C.quote(a.id, "rose", b.id)).id)
    assert (await s_balance(a.id)) == 95
    original = tg.send_message

    async def fail(chat_id, *args, **kwargs):
        if str(chat_id) == str(b.platform_user_id):
            raise Exception("down")
        return await original(chat_id, *args, **kwargs)

    tg.send_message = fail
    with pytest.raises(Exception):
        await shop_bot.deliver_purchase(a, q, fresh)
    tg.send_message = original
    # exactly-once refund: the idempotent refund path may run repeatedly
    await C.refund_visual(q.id)
    await C.refund_visual(q.id)
    assert await s_balance(a.id) == 100
    async with db.session_scope() as s:
        ev = (await s.execute(select(db.GiftEvent))).scalars().all()
        assert len(ev) == 1 and ev[0].status == "refunded"


async def s_balance(uid):
    async with db.session_scope() as s:
        return (await s.get(db.User, uid)).coin_balance


async def test_gift_counter_and_popup_privacy():
    """Spec §4/§11: per-conversation counter; the popup ends with the gifted
    coin line, hidden when the recipient disabled its display."""
    a = await mk_user(pid="2105", coins=100)
    b = await mk_user(pid="2106", coins=0)
    await mk_pair(a, b)
    async with db.session_scope() as s:
        qa = await C.quote(a.id, "rose", b.id)
        await C.purchase(a.id, qa.id)
        q = (await s.execute(select(db.ShopQuote).where(db.ShopQuote.id == qa.id))).scalar_one()
        await gifts.record_purchase(s, q)
        await gifts.mark_delivered(s, q.id)
        # gifted coins recorded
        await gifts.record_coin_gift(s, sender_id=a.id, recipient_id=b.id,
                                    coins=100, paid_amount=290, paid_currency="XTR",
                                    charge="CH1")
        assert await gifts.received_from_count(s, b.id, a.id) == 2
        text = await gifts.popup_text(s, viewer=a, owner=b)
        assert "🌹" in text
        assert "سکه کادو" in text          # the coin summary line
        # privacy toggle hides only the coin line
        from app.db import MemberProfile
        prof = await s.get(MemberProfile, b.id)
        if prof is None:
            prof = MemberProfile(user_id=b.id)
            s.add(prof)
            await s.flush()
        prof.show_coin_gifts = False
        text2 = await gifts.popup_text(s, viewer=a, owner=b)
        assert "سکه کادو" not in text2 and "🌹" in text2


async def test_gift_history_sent_received_paginated_with_statuses():
    a = await mk_user(pid="2107", coins=1000)
    b = await mk_user(pid="2108", coins=0)
    await mk_pair(a, b)
    ids = []
    for sku in ("rose", "candy", "heart", "coffee"):
        q = await C.quote(a.id, sku, b.id)
        await C.purchase(a.id, q.id)
        ids.append(q.id)
    async with db.session_scope() as s:
        for qid in ids:
            qq = (await s.execute(select(db.ShopQuote).where(
                db.ShopQuote.id == qid))).scalar_one()
            await gifts.record_purchase(s, qq)
        for qid in ids[:3]:
            await gifts.mark_delivered(s, qid)   # the coffee stays pending
        rows, total = await gifts.history(s, a, "sent", 0, per_page=2)
        assert total == 4 and len(rows) == 2
        statuses = {r["status"] for r in rows}
        assert statuses <= {"delivered", "pending", "refunded", "failed"}
        rows_b, total_b = await gifts.history(s, b, "received", 1, per_page=2)
        assert total_b == 4 and len(rows_b) == 2
        assert all(r["other"] == a.display_name for r in rows_b)


async def test_gifted_coins_are_real_money_only():
    """Spec §8: «🪙 خرید سکه برای هم‌چت» is paid ONLY via real Stars/Toman —
    the sender's HamChat wallet is never charged; the recipient is credited
    exactly once and the gift history keeps its rows."""
    from app import orders
    a = await mk_user(pid="2109", coins=777)
    b = await mk_user(pid="2110", coins=0)
    async with db.session_scope() as s:
        payload = await gifts.gift_coin_invoice(s, a, b, 100)
        assert payload.startswith("order:")
        order = (await s.execute(select(db.InvoiceOrder).where(
            db.InvoiceOrder.id == payload[6:]))).scalar_one()
        assert order.recipient_id == b.id and order.buyer_id is None or order.payer_id == a.id
        assert order.package_id == "gift_coins:100"
        # real currency only (Stars on Telegram, Rial on Bale)
        assert order.currency in ("XTR", "IRR") and order.amount > 0
        # the sender's coin wallet is untouched before settlement
        assert (await s.get(db.User, a.id)).coin_balance == 777
    msg = {"from": {"id": a.platform_user_id},
           "successful_payment": {
               "invoice_payload": payload, "currency": order.currency,
               "total_amount": order.amount,
               "telegram_payment_charge_id": "CHG-GIFT-1"}}
    target, coins = await orders.settle("telegram", msg)
    assert target.id == b.id and coins == 100
    async with db.session_scope() as s:
        assert (await s.get(db.User, b.id)).coin_balance == 100
        assert (await s.get(db.User, a.id)).coin_balance == 777
        ev = (await s.execute(select(db.GiftEvent).where(
            db.GiftEvent.kind == "coins"))).scalars().all()
        assert len(ev) == 1 and ev[0].status == "delivered"
        assert ev[0].recipient_id == b.id and ev[0].sender_id == a.id
    # a replayed settlement is idempotent: no second credit, no rows
    replay = await orders.settle("telegram", msg)
    assert replay is None
    async with db.session_scope() as s:
        assert (await s.get(db.User, b.id)).coin_balance == 100


async def test_emoji_sets_ownership_is_permanent_and_selection_is_separate():
    """Spec §26: ownership ≠ active selection; the first purchase activates,
    switching is free and never destroys ownership."""
    u = await mk_user(pid="2111", coins=0)
    async with db.session_scope() as s:
        row = await emoji_sets.create_order(s, u, "leaves")
        assert row
        order = (await s.execute(select(db.InvoiceOrder).where(
            db.InvoiceOrder.id == row[6:]))).scalar_one()
        assert order.currency in ("XTR", "IRR")
        ok = await emoji_sets.grant_on_settle(s, order, "CH-E1")  # returns the granted set
        assert ok
        # idempotent: settling again never duplicates the grant
        await emoji_sets.grant_on_settle(s, order, "CH-E2")
        owned = await emoji_sets.owned_sets(s, u.id)
        assert owned == {"leaves"}
        prof = await s.get(db.MemberProfile, u.id)
        assert prof.name_emoji == "leaves"
        # buying again is refused
        with pytest.raises(emoji_sets.EmojiError, match="OWNED"):
            await emoji_sets.create_order(s, u, "leaves")
        # selecting another OWNED set; un-owned is refused
        with pytest.raises(emoji_sets.EmojiError):
            await emoji_sets.select_set(s, u, "candy")
        await emoji_sets.select_set(s, u, "leaves")
        # clearing the decoration keeps ownership
        await emoji_sets.select_set(s, u, "")
        assert await emoji_sets.owned_sets(s, u.id) == {"leaves"}
        grants = (await s.execute(select(db.MemberGrant).where(
            db.MemberGrant.user_id == u.id))).scalars().all()
        assert len(grants) == 1


# ============================================ match-card gift counter ======
async def _seed_partner_gifts(viewer, partner, other_sender):
    """Active chat + gift rows around the partner.

    Only the two *delivered visual* gifts (from two different senders) may be
    counted by the match-card counter.  Pending, refunded and gifted-coin
    rows — and gifts the viewer received — must never leak into it.
    """
    async with db.session_scope() as s:
        chat = db.Chat(user_a_id=viewer.id, user_b_id=partner.id,
                       age_group="20-30", status="active", kind="anon")
        s.add(chat)
        await s.flush()
        s.add_all([
            db.GiftEvent(kind="visual", sku="rose", sender_id=viewer.id,
                         recipient_id=partner.id, chat_id=chat.id, coins=5,
                         status="delivered", idempotency_key="mc-g1"),
            db.GiftEvent(kind="visual", sku="heart", sender_id=other_sender.id,
                         recipient_id=partner.id, chat_id=chat.id, coins=7,
                         status="delivered", idempotency_key="mc-g2"),
            db.GiftEvent(kind="visual", sku="candy", sender_id=viewer.id,
                         recipient_id=partner.id, chat_id=chat.id, coins=6,
                         status="pending", idempotency_key="mc-g3"),
            db.GiftEvent(kind="visual", sku="coffee", sender_id=viewer.id,
                         recipient_id=partner.id, chat_id=chat.id, coins=8,
                         status="refunded", idempotency_key="mc-g4"),
            db.GiftEvent(kind="coins", sku="gift_coins", sender_id=viewer.id,
                         recipient_id=partner.id, chat_id=chat.id, coins=100,
                         status="delivered", idempotency_key="mc-g5"),
            db.GiftEvent(kind="visual", sku="rose", sender_id=partner.id,
                         recipient_id=viewer.id, chat_id=chat.id, coins=5,
                         status="delivered", idempotency_key="mc-g6"),
        ])
        return chat.id


async def test_match_card_counter_is_partner_total_visual_delivered_only():
    """The counter belongs to the displayed partner: delivered visual gifts
    from ALL senders; pending/refunded/coin rows and the viewer's own
    received gifts are excluded."""
    viewer = await mk_user(pid="2201", coins=100)
    partner = await mk_user(pid="2202", coins=0)
    other = await mk_user(pid="2203", coins=100)
    await _seed_partner_gifts(viewer, partner, other)
    async with db.session_scope() as s:
        assert await gifts.received_visual_total(s, partner.id) == 2
        assert await gifts.received_visual_total(s, viewer.id) == 1
        # the old per-sender counter (pending included) differs — the match
        # card must not use it
        assert await gifts.received_from_count(s, partner.id, viewer.id) == 3


async def test_match_card_shows_partner_counter_on_send(adapters):
    from app import bot
    tg, _ = adapters
    viewer = await mk_user(pid="2211", coins=100)
    partner = await mk_user(pid="2212", coins=0)
    other = await mk_user(pid="2213", coins=100)
    chat_id = await _seed_partner_gifts(viewer, partner, other)
    assert await bot.send_match_card(viewer, partner, chat_id, "card text")
    card_kb = None
    for chat_id_sent, text, kb in tg.sent:
        if str(chat_id_sent) == str(viewer.platform_user_id) and text == "card text":
            card_kb = kb
    assert card_kb, "match card must be sent to the viewer"
    texts = [b.get("text", "") for row in card_kb for b in row]
    assert "🎁 2" in texts, texts


async def test_match_card_counter_survives_like_refresh(adapters):
    """After a Like refreshes the card in place, the gift button still shows
    the partner's delivered-visual total."""
    from app import bot
    tg, _ = adapters
    viewer = await mk_user(pid="2221", coins=100)
    partner = await mk_user(pid="2222", coins=0)
    other = await mk_user(pid="2223", coins=100)
    chat_id = await _seed_partner_gifts(viewer, partner, other)
    await bot.toggle_like_flow(viewer, chat_id, message_id=99,
                               callback_id="cb1", on_match_card=True)
    assert tg.edits, "like refresh must edit the match card keyboard"
    rows = tg.edits[-1][2]
    texts = [b.get("text", "") for row in rows for b in row]
    assert "🎁 2" in texts, texts
