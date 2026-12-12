"""v2.22 — the super admin's CHAT costs real coins, their COINS cost nothing.

Two halves of the same rule:

* a message debits the sender's wallet for everybody, the owner included
  (covered in `test_superadmin_free.py`);
* buying coins — for the owner themselves or gifted by them to a partner —
  costs no money, and ONLY for the owner.

The free path is `orders.grant_free`, which re-derives
`fee_policy.is_superadmin` server-side on every call: no callback payload,
role, linked account or platform confusion can reach it, and anything it does
not recognise falls through to the normal priced invoice.
"""
import pytest
from sqlalchemy import select, func

from test_all import adapters, clean_db, mk_user  # noqa: F401
from test_overhaul_games_friends import pair
from app import db
from app.bot import (send_gift_invoice, send_xpay_link, start_custom_invoice,
                     start_purchase)
from app.config import settings


async def _package():
    async with db.session_scope() as s:
        pkg = (await s.execute(select(db.StorePackage).where(
            db.StorePackage.active == True)  # noqa: E712
            .order_by(db.StorePackage.coins))).scalars().first()
    assert pkg is not None, "a coin package must be seeded"
    return pkg


async def _money_moved():
    async with db.session_scope() as s:
        return (await s.scalar(select(func.count(db.InvoiceOrder.id))),
                await s.scalar(select(func.count(db.Payment.id))))


# ------------------------------------------------- the owner pays nothing ---
async def test_owner_coin_package_is_free_with_no_order_and_no_payment(adapters, monkeypatch):
    monkeypatch.setattr(settings, "admin_telegram_ids", "96001")
    owner = await mk_user(pid="96001", coins=0)
    pkg = await _package()
    await start_purchase(owner, pkg.id)
    async with db.session_scope() as s:
        assert (await s.get(db.User, owner.id)).coin_balance == pkg.coins
        rows = list(await s.scalars(select(db.CoinTransaction).where(
            db.CoinTransaction.user_id == owner.id)))
        assert len(rows) == 1
        assert rows[0].amount == pkg.coins
        assert rows[0].type == "store_purchase"
        assert rows[0].reference_id.startswith("free:")
    # nothing was ever paid for, so no order snapshot and no payment record
    assert await _money_moved() == (0, 0)
    # no invoice went out, but the owner was still told what happened
    tg, _ = adapters
    assert not any(row[1] == "invoice" for row in tg.sent)
    assert any("سوپر ادمین" in str(row[1]) for row in tg.sent), tg.sent


async def test_owner_custom_topup_is_free_even_when_payments_are_off(adapters, monkeypatch):
    monkeypatch.setattr(settings, "admin_telegram_ids", "96001")
    owner = await mk_user(pid="96001", coins=0)
    await start_custom_invoice(owner, 50)
    async with db.session_scope() as s:
        assert (await s.get(db.User, owner.id)).coin_balance == 50
    assert await _money_moved() == (0, 0)


async def test_owner_rial_topup_is_free_and_mints_no_link(adapters, monkeypatch):
    monkeypatch.setattr(settings, "admin_telegram_ids", "96001")
    owner = await mk_user(pid="96001", coins=0)
    pkg = await _package()
    await send_xpay_link(owner, package_id=pkg.id)
    async with db.session_scope() as s:
        assert (await s.get(db.User, owner.id)).coin_balance == pkg.coins
        assert await s.scalar(select(func.count(db.CrossPayLink.id))) == 0
    assert await _money_moved() == (0, 0)


async def test_owner_gifted_coins_reach_the_partner_for_free(adapters, monkeypatch):
    a, b, _cid = await pair(coins_a=0, coins_b=0)
    monkeypatch.setattr(settings, "admin_telegram_ids", a.platform_user_id)
    await send_gift_invoice(a, 100)
    async with db.session_scope() as s:
        assert (await s.get(db.User, a.id)).coin_balance == 0
        assert (await s.get(db.User, b.id)).coin_balance == 100
        # the gift still lands in the gift history, at a zero price
        ev = (await s.scalars(select(db.GiftEvent))).first()
        assert ev is not None
        assert (ev.kind, ev.coins, ev.paid_amount, ev.status) == ("coins", 100, 0, "delivered")
        assert ev.sender_id == a.id and ev.recipient_id == b.id
    assert await _money_moved() == (0, 0)
    # both sides are told: the partner as after any paid gift, the gifting
    # super admin with their own confirmation (no invoice was ever shown)
    tg, _ = adapters
    assert any("پرداخت با موفقیت" in str(row[1]) for row in tg.sent), tg.sent
    assert any("هدیه داده شد" in str(row[1]) for row in tg.sent), tg.sent


# --------------------------------------------- everybody else pays the price --
async def test_non_owner_coin_package_still_costs_money(adapters, monkeypatch):
    monkeypatch.setattr(settings, "admin_telegram_ids", "96001")
    other = await mk_user(pid="96002", coins=0)
    pkg = await _package()
    await start_purchase(other, pkg.id)
    async with db.session_scope() as s:
        assert (await s.get(db.User, other.id)).coin_balance == 0
        order = (await s.scalars(select(db.InvoiceOrder))).first()
        assert order is not None and not order.paid_at and order.amount > 0
        assert order.coins == pkg.coins
    tg, _ = adapters
    assert any(row[1] == "invoice" for row in tg.sent)


async def test_non_owner_gifted_coins_still_need_a_paid_invoice(adapters, monkeypatch):
    monkeypatch.setattr(settings, "admin_telegram_ids", "96001")
    a, b, _cid = await pair(coins_a=0, coins_b=0)
    await send_gift_invoice(a, 100)
    async with db.session_scope() as s:
        assert (await s.get(db.User, b.id)).coin_balance == 0
        order = (await s.scalars(select(db.InvoiceOrder))).first()
        assert order is not None and order.recipient_id == b.id
        assert not order.paid_at and order.amount > 0
        assert await s.scalar(select(func.count(db.GiftEvent.id))) == 0


async def test_non_owner_rial_topup_never_reaches_the_free_grant(adapters, monkeypatch):
    monkeypatch.setattr(settings, "admin_telegram_ids", "96001")
    other = await mk_user(pid="96002", coins=0)
    pkg = await _package()
    await send_xpay_link(other, package_id=pkg.id)
    async with db.session_scope() as s:
        assert (await s.get(db.User, other.id)).coin_balance == 0
        assert await s.scalar(select(func.count(db.CrossPayLink.id))) in (0, 1)
        assert await s.scalar(select(func.count(db.CoinTransaction.id))) == 0


# ------------------------------------------ the gate cannot be walked around --
@pytest.mark.parametrize("kind", ["role", "linked", "wrong_platform", "revoked", "blocked"])
async def test_only_the_configured_platform_owner_gets_free_coins(adapters, monkeypatch, kind):
    monkeypatch.setattr(settings, "admin_telegram_ids", "97001")
    monkeypatch.setattr(settings, "admin_bale_ids", "97002")
    owner = await mk_user(pid="97001", coins=0)
    if kind == "role":
        # a BotAdmin with the owner ROLE is still not the configured owner
        actor = await mk_user(pid="97101", coins=0)
        async with db.session_scope() as s:
            s.add(db.BotAdmin(platform="telegram",
                              platform_user_id=actor.platform_user_id, role="owner"))
    elif kind == "linked":
        # a linked account riding on the owner's identity
        actor = await mk_user(pid="97102", coins=0)
        async with db.session_scope() as s:
            (await s.get(db.User, actor.id)).linked_user_id = owner.id
    elif kind == "wrong_platform":
        # the SAME platform id, but on the platform it is not configured for
        actor = await mk_user(platform="bale", pid="97001", coins=0)
    elif kind == "revoked":
        actor = owner
        monkeypatch.setattr(settings, "admin_telegram_ids", "")
    else:
        actor = owner
        async with db.session_scope() as s:
            (await s.get(db.User, actor.id)).bot_blocked = True

    pkg = await _package()
    await start_purchase(actor, pkg.id)
    async with db.session_scope() as s:
        assert (await s.get(db.User, actor.id)).coin_balance == 0
        assert await s.scalar(select(func.count(db.CoinTransaction.id))) == 0
        assert await s.scalar(select(func.count(db.Payment.id))) == 0
        # the ordinary priced path ran instead — no silent free grant
        assert await s.scalar(select(func.count(db.InvoiceOrder.id))) == 1


async def test_grant_free_itself_fails_closed_for_everybody_else(monkeypatch):
    """Direct contract of the helper: no caller-chosen identity, no emoji
    entitlement, no malformed amount can squeeze a grant out of it."""
    from app import orders
    monkeypatch.setattr(settings, "admin_telegram_ids", "97001")
    monkeypatch.setattr(settings, "admin_bale_ids", "97002")
    owner = await mk_user(pid="97001", coins=0)
    impostor = await mk_user(platform="bale", pid="97001", coins=0)
    async with db.session_scope() as s:
        o = await s.get(db.User, owner.id)
        imp = await s.get(db.User, impostor.id)
        # the same platform id, but on the platform it is not configured for
        assert await orders.grant_free(s, imp, 100, package_id="p1") is None
        # an emoji entitlement is never minted as coins
        assert await orders.grant_free(s, o, 100, package_id="emoji:teddy") is None
        assert o.coin_balance == 0
        assert await orders.grant_free(s, o, 100, package_id="p1") == (o, 100)
    async with db.session_scope() as s:
        assert (await s.get(db.User, owner.id)).coin_balance == 100
        assert await s.scalar(select(func.count(db.InvoiceOrder.id))) == 0
    with pytest.raises(ValueError):
        async with db.session_scope() as s:
            await orders.grant_free(s, await s.get(db.User, owner.id), 0, package_id="p1")
