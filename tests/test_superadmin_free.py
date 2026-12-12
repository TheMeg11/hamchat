"""Owner-only digital fee exemptions must never mint coins or confer roles.

v2.22 splits the two privileges: chat messages are NO LONGER exempt (the
owner's wallet really moves and the partner sees it), while real-money coin
top-ups — the owner's own and the ones they gift — are granted free by
`orders.grant_free`. Both remain gated on nothing but the configured,
platform-scoped owner ids.
"""
import pytest
from sqlalchemy import select, func

from test_all import adapters, clean_db, mk_user  # noqa: F401
from test_chat_personas import Persona
from test_overhaul_games_friends import pair
from app import bot, commerce, db, emoji_sets, fee_policy, gifts, reconnect, service, social_games
from app.config import settings
from app.platform import PlatformError


@pytest.mark.parametrize("platform", ["telegram", "bale"])
async def test_only_configured_platform_owner_not_roles_linked_or_other_platform(monkeypatch, platform):
    monkeypatch.setattr(settings, "admin_telegram_ids", "90101")
    monkeypatch.setattr(settings, "admin_bale_ids", "90202")
    pid = "90101" if platform == "telegram" else "90202"
    owner = await mk_user(platform=platform, pid=pid, coins=0)
    impostor = await mk_user(platform="bale" if platform == "telegram" else "telegram", pid=pid, coins=0)
    delegate = await mk_user(pid="90303", coins=0)
    async with db.session_scope() as s:
        s.add(db.BotAdmin(platform="telegram", platform_user_id=delegate.platform_user_id, role="owner"))
        (await s.get(db.User, delegate.id)).linked_user_id = owner.id
    async with db.session_scope() as s:
        assert await fee_policy.is_superadmin(s, owner.id)
        for u in (impostor, delegate):
            assert not await fee_policy.is_superadmin(s, u.id)
            assert await service.debit(s, await s.get(db.User, u.id), 1, "game_entry") is None
            assert not await commerce.owns(s, u.id, "games")
        assert not await fee_policy.is_superadmin(s, 999999)
    monkeypatch.setattr(settings, "admin_telegram_ids", "")
    monkeypatch.setattr(settings, "admin_bale_ids", "")
    async with db.session_scope() as s:
        assert not await fee_policy.is_superadmin(s, owner.id)


@pytest.mark.parametrize("fee_type", sorted(fee_policy.FREE_FEE_TYPES))
async def test_all_digital_fees_are_zero_audited_and_idempotent(monkeypatch, fee_type):
    monkeypatch.setattr(settings, "admin_telegram_ids", "90404")
    a = await mk_user(pid="90404", coins=0)
    async with db.session_scope() as s:
        a = await s.get(db.User, a.id)
        one = await service.debit(s, a, 50, fee_type, idempotency_key="test:fee")
        two = await service.debit(s, a, 50, fee_type, idempotency_key="test:fee")
        assert one.id == two.id and one.amount == 0 and one.balance_after == 0
        assert "superadmin test" in one.description
        assert a.coin_balance == 0 and not s.info.get("coin_events_all")
    async with db.session_scope() as s:
        assert await s.scalar(select(func.count(db.CoinTransaction.id))) == 1
        assert await s.scalar(select(func.count(db.Payment.id))) == 0


@pytest.mark.parametrize("fee_type", ["admin_deduct", "purchase_refund", "account_closed", "transfer", "unknown_new_fee"])
async def test_monetary_and_unknown_debits_never_waived(monkeypatch, fee_type):
    monkeypatch.setattr(settings, "admin_telegram_ids", "90404")
    a = await mk_user(pid="90404", coins=5)
    async with db.session_scope() as s:
        a = await s.get(db.User, a.id)
        assert (await service.debit(s, a, 5, fee_type)).amount == -5
        assert await service.debit(s, a, 1, fee_type) is None


async def test_identity_comes_from_db_and_no_blocked_or_deleted_owner(monkeypatch):
    monkeypatch.setattr(settings, "admin_telegram_ids", "90404")
    a = await mk_user(pid="90404", coins=0)
    other = await mk_user(pid="90505", coins=0)
    other.platform_user_id = "90404"  # spoof a detached snapshot; no DB change
    async with db.session_scope() as s:
        assert await service.debit(s, other, 1, "message_cost") is None
        (await s.get(db.User, a.id)).bot_blocked = True
    async with db.session_scope() as s:
        assert not await fee_policy.is_superadmin(s, a.id)
        a = await s.get(db.User, a.id)
        a.bot_blocked = False
        a.status = "deleted"
    async with db.session_scope() as s:
        assert not await fee_policy.is_superadmin(s, a.id)


async def test_free_visual_gift_refund_after_revocation_cannot_mint(monkeypatch):
    a, b, _ = await pair(coins_a=0, coins_b=9)
    monkeypatch.setattr(settings, "admin_telegram_ids", a.platform_user_id)
    q = await commerce.quote(a.id, "teddy", b.id)
    paid, fresh = await commerce.purchase(a.id, q.id)
    assert fresh and not (await commerce.purchase(a.id, q.id))[1]
    async with db.session_scope() as s:
        event = await gifts.record_purchase(s, paid)
        assert event.coins == 0
    monkeypatch.setattr(settings, "admin_telegram_ids", "")
    await commerce.refund_visual(q.id)
    await commerce.refund_visual(q.id)
    async with db.session_scope() as s:
        assert (await s.get(db.User, a.id)).coin_balance == 0
        assert (await s.get(db.User, b.id)).coin_balance == 9
        assert await s.scalar(select(func.sum(db.CoinTransaction.amount))) == 0
        assert (await s.get(db.ShopQuote, q.id)).status == "refunded"
        assert await s.scalar(select(func.count(db.Payment.id))) == 0


async def test_paid_refund_uses_actual_charge_even_when_owner_added_later(monkeypatch):
    a, b, _ = await pair(coins_a=50, coins_b=0)
    q = await commerce.quote(a.id, "rose", b.id)
    await commerce.purchase(a.id, q.id)
    monkeypatch.setattr(settings, "admin_telegram_ids", a.platform_user_id)
    async with db.session_scope() as s:
        (await s.get(db.ShopQuote, q.id)).coins = 999  # cannot inflate refund
    await commerce.refund_visual(q.id)
    await commerce.refund_visual(q.id)
    async with db.session_scope() as s:
        assert (await s.get(db.User, a.id)).coin_balance == 50


async def test_stale_free_confirmation_and_forged_payer_do_not_bypass_charge(monkeypatch):
    a, b, _ = await pair(coins_a=0, coins_b=0)
    monkeypatch.setattr(settings, "admin_telegram_ids", a.platform_user_id)
    q = await commerce.quote(a.id, "rose", b.id)
    with pytest.raises(commerce.ShopError, match="STALE"):
        await commerce.purchase(b.id, q.id)
    monkeypatch.setattr(settings, "admin_telegram_ids", "")
    with pytest.raises(commerce.ShopError, match="BALANCE"):
        await commerce.purchase(a.id, q.id)


async def test_digital_access_is_personal_ephemeral_and_cannot_be_gifted(monkeypatch):
    a, b, _ = await pair(coins_a=0, coins_b=0)
    monkeypatch.setattr(settings, "admin_telegram_ids", a.platform_user_id)
    async with db.session_scope() as s:
        for sku in fee_policy.FREE_PRODUCTS:
            assert await commerce.owns(s, a.id, sku)
            assert not await commerce.owns(s, b.id, sku)
        assert await emoji_sets.owned_sets(s, a.id) == set(emoji_sets.SETS)
        assert not await emoji_sets.owned_sets(s, b.id)
        await emoji_sets.select_set(s, a, "teddy")
        assert await s.scalar(select(func.count(db.MemberGrant.id))) == 0
        assert await s.scalar(select(func.count(db.InvoiceOrder.id))) == 0
    with pytest.raises(commerce.ShopError, match="NOT_GIFTABLE"):
        await commerce.quote(a.id, "games", b.id)
    monkeypatch.setattr(settings, "admin_telegram_ids", "")
    async with db.session_scope() as s:
        assert not await commerce.owns(s, a.id, "games")
        assert not await emoji_sets.owned_sets(s, a.id)
        with pytest.raises(emoji_sets.EmojiError, match="NOT_OWNED"):
            await emoji_sets.select_set(s, a, "leaves")


@pytest.mark.parametrize("kind", ["ttt", "compat"])
async def test_owner_game_invitation_and_acceptance_zero_cost_but_no_guest_privilege(monkeypatch, kind):
    a, b, _ = await pair(coins_a=0, coins_b=0)
    monkeypatch.setattr(settings, "admin_telegram_ids", a.platform_user_id)
    gid = await social_games.invite(a.id, kind)
    await social_games.act(b.id, gid, 0, "accept")
    async with db.session_scope() as s:
        assert (await s.get(db.SocialGame, gid)).status == "playing"
        assert (await s.get(db.User, a.id)).coin_balance == 0
        assert not await fee_policy.is_superadmin(s, b.id)
        assert (await s.scalar(select(db.CoinTransaction).where(db.CoinTransaction.type == "game_entry"))).amount == 0


async def test_unfunded_game_acceptance_rechecks_revoked_owner(monkeypatch):
    a, b, _ = await pair(coins_a=0, coins_b=0)
    monkeypatch.setattr(settings, "admin_telegram_ids", a.platform_user_id)
    gid = await social_games.invite(a.id, "ttt")
    monkeypatch.setattr(settings, "admin_telegram_ids", "")
    with pytest.raises(commerce.ShopError, match="BALANCE"):
        await social_games.act(b.id, gid, 0, "accept")


async def test_owner_undelivered_message_is_refunded_exactly_like_everyone_else(adapters, monkeypatch):
    """v2.22: the owner's message fee is a REAL fee, so the standing v2.8 rule
    (an undelivered message is refunded) applies to them too — no more
    zero-amount «nominal» rows that could never be refunded anyway."""
    a, b, _ = await pair(coins_a=7, coins_b=10)
    monkeypatch.setattr(settings, "admin_telegram_ids", a.platform_user_id)
    tg, _ = adapters
    original = tg.send_message
    async def fail(chat_id, *args, **kwargs):
        if str(chat_id) == b.platform_user_id:
            raise PlatformError("sendMessage", 500, "temporary failure")
        return await original(chat_id, *args, **kwargs)
    monkeypatch.setattr(tg, "send_message", fail)
    persona = Persona(a.platform, int(a.platform_user_id), a.display_name)
    await persona.say("hello friend")
    async with db.session_scope() as s:
        rows = list(await s.scalars(select(db.CoinTransaction).where(
            db.CoinTransaction.user_id == a.id,
            db.CoinTransaction.type.in_(("message_cost", "refund")))))
        # charged for real first, then refunded because nothing was delivered
        assert {t.type: t.amount for t in rows} == {"message_cost": -1, "refund": 1}
        assert (await s.get(db.User, a.id)).coin_balance == 7
        assert (await s.get(db.User, b.id)).coin_balance == 10


async def test_owner_reconnect_failure_after_revocation_refunds_zero(adapters, monkeypatch):
    from test_commerce import pair as ended_pair
    a, b, cid = await ended_pair(ended=True)
    async with db.session_scope() as s:
        (await s.get(db.User, a.id)).coin_balance = 0
    monkeypatch.setattr(settings, "admin_telegram_ids", a.platform_user_id)
    r = await reconnect.prepare(a.id, cid)
    await reconnect.confirm(a.id, r.id)
    async def failed_controls(*args, **kwargs):
        # Simulate revocation between the charge and delivery failure/refund.
        monkeypatch.setattr(settings, "admin_telegram_ids", "")
        return False
    monkeypatch.setattr(bot, "send_controls", failed_controls)
    await reconnect.decide(b.id, r.id, True)
    await reconnect.finish(r.id, False)
    async with db.session_scope() as s:
        assert (await s.get(db.User, a.id)).coin_balance == 0
        assert (await s.get(db.ReconnectRequest, r.id)).status == "refunded"
        assert not await s.scalar(select(db.CoinTransaction.id).where(db.CoinTransaction.amount > 0))


async def test_gender_filter_only_owner_can_match_with_empty_wallet(monkeypatch):
    monkeypatch.setattr(settings, "admin_telegram_ids", "90606")
    a = await mk_user(pid="90606", coins=0, gender="male")
    b = await mk_user(pid="90707", coins=10, gender="female")
    async with db.session_scope() as s:
        assert await service.enqueue(s, await s.get(db.User, a.id), "female")
        assert await service.enqueue(s, await s.get(db.User, b.id), "male")
    async with db.session_scope() as s:
        assert await service.try_match(s)
    async with db.session_scope() as s:
        assert (await s.get(db.User, a.id)).coin_balance == 0
        assert (await s.get(db.User, b.id)).coin_balance == 5
        txns = list(await s.scalars(select(db.CoinTransaction).where(db.CoinTransaction.type == "gender_filter_cost")))
        assert sorted(t.amount for t in txns) == [-5, 0]


async def test_owner_successful_message_costs_coins_and_partner_pays_normally(adapters, monkeypatch):
    """v2.22: the owner's chat balance really moves, so the partner watching
    the wallet sees a normal deduction instead of an obviously-waived zero."""
    a, b, _ = await pair(coins_a=5, coins_b=10)
    monkeypatch.setattr(settings, "admin_telegram_ids", a.platform_user_id)
    await Persona(a.platform, int(a.platform_user_id), a.display_name).say("hello friend")
    await Persona(b.platform, int(b.platform_user_id), b.display_name).say("hello there")
    async with db.session_scope() as s:
        owner_fee = (await s.scalar(select(db.CoinTransaction).where(
            db.CoinTransaction.user_id == a.id,
            db.CoinTransaction.type == "message_cost"))).amount
        partner_fee = (await s.scalar(select(db.CoinTransaction).where(
            db.CoinTransaction.user_id == b.id,
            db.CoinTransaction.type == "message_cost"))).amount
        assert owner_fee == -1 and partner_fee == -1
        assert (await s.get(db.User, a.id)).coin_balance == 4
        assert (await s.get(db.User, b.id)).coin_balance == 9
        assert await s.scalar(select(func.count(db.ChatMessage.id))) == 2


async def test_owner_without_coins_gets_no_free_ride(adapters, monkeypatch):
    """Zero wallet ⇒ the owner is refused exactly like everybody else."""
    a, b, _ = await pair(coins_a=0, coins_b=10)
    monkeypatch.setattr(settings, "admin_telegram_ids", a.platform_user_id)
    await Persona(a.platform, int(a.platform_user_id), a.display_name).say("hello friend")
    async with db.session_scope() as s:
        assert (await s.get(db.User, a.id)).coin_balance == 0
        assert not await s.scalar(select(db.CoinTransaction.id).where(
            db.CoinTransaction.type == "message_cost"))
        assert await s.scalar(select(func.count(db.ChatMessage.id))) == 0


async def test_orders_create_still_prices_every_real_money_order(monkeypatch):
    """v2.22: the free owner grants never reach this layer. `orders.create`
    still snapshots a real price for anybody, and an unpaid order credits
    nothing — free coins come from `orders.grant_free` instead."""
    from app import orders
    monkeypatch.setattr(settings, "admin_telegram_ids", "90606")
    a = await mk_user(pid="90606", coins=0)
    b = await mk_user(pid="90707", coins=0)
    async with db.session_scope() as s:
        payload = await orders.create(s, a, 100, 10, recipient=b)
        order = await s.get(db.InvoiceOrder, payload[6:])
        assert order.amount == 10 and order.coins == 100 and not order.paid_at
        assert (await s.get(db.User, a.id)).coin_balance == 0
        assert (await s.get(db.User, b.id)).coin_balance == 0
        assert await s.scalar(select(func.count(db.Payment.id))) == 0
