"""Approved navigation, safety, anonymous audit and currency regressions."""
from datetime import timedelta

import pytest
from sqlalchemy import select, func

from test_all import adapters, clean_db, mk_user  # noqa: F401
from test_hardening import client
from test_overhaul_games_friends import pair
from app import bot, commerce, db, gifts, keyboards, migrations, service
from app.i18n import tr


async def test_navigation_categories_have_no_more_or_subscription_entry(adapters):
    u = await mk_user(coins=32)
    kb = await bot.reply_keyboard(u, "home")
    actions = [[keyboards.action_for(label) for label in row] for row in kb["keyboard"]]
    assert actions == [["search"], ["friends_list", "profile"], ["wallet", "rewards"], ["settings_help"]]
    assert set(commerce.PRODUCTS).isdisjoint({"vip30", "pass60", "links", "starters"})
    async with db.session_scope() as s:
        await service.set_setting(s, "monetization", {"vip30": 999, "pass60": 50, "links": 20})
    async with db.session_scope() as s:
        assert not {"vip30", "pass60", "links"} & (await commerce.config(s)).keys()
    # Every removed product is rejected even if a stale quote still exists.
    async with db.session_scope() as s:
        s.add(db.ShopQuote(id="oldvip", payer_id=u.id, recipient_id=u.id, sku="vip30",
                           coins=100, expires_at=db.utcnow() + timedelta(hours=1), detail={}))
    with pytest.raises(commerce.ShopError, match="NOT_FOUND"):
        await commerce.purchase(u.id, "oldvip")


async def test_partner_details_and_like_redraw_preserve_complete_panel(adapters):
    tg, _ = adapters
    a, b, cid = await pair(coins_a=32, coins_b=18)
    await bot.chat_partner_flow(a)
    rows = tg.sent[-1][2]
    assert len(rows) == 4 and rows[0][0]["text"] == tr("fa", "btn_chat_icebreaker")
    assert len(rows[1]) == 3 and rows[1][2]["text"] == "➕"
    expected = {button["callback_data"] for row in rows for button in row}
    assert {f"c:{cid}:chat_gift", f"c:{cid}:chat_addfriend", f"giftlist:{cid}", f"c:{cid}:chat_fun"} <= expected
    await bot.toggle_like_flow(a, cid, 99, callback_id="like", on_match_card=False)
    assert {b["callback_data"] for row in tg.edits[-1][2] for b in row} == expected
    keyboard = await bot.reply_keyboard(a, "chat")
    labels = [keyboards.action_for(b if isinstance(b, str) else b["text"]) for row in keyboard["keyboard"] for b in row]
    assert "chat_more" not in labels
    assert labels.count("chat_addfriend") == 1 and labels[-1] == "chat_end"


async def test_skip_is_guarded_before_confirmation_and_at_authoritative_execution(adapters, monkeypatch):
    a, b, cid = await pair()
    start = db.utcnow()
    async with db.session_scope() as s:
        (await s.get(db.Chat, cid)).started_at = start
    monkeypatch.setattr(bot, "utcnow", lambda: start + timedelta(seconds=29))
    await bot.do_next(a)  # forged nextok cannot bypass the 30-second guard
    async with db.session_scope() as s:
        assert (await s.get(db.Chat, cid)).status == "active"
        assert await s.scalar(select(func.count(db.QueueEntry.id))) == 0
    monkeypatch.setattr(bot, "run_match_cycle", _noop)
    monkeypatch.setattr(bot, "invite_recently_active", _noop)
    monkeypatch.setattr(bot, "utcnow", lambda: start + timedelta(seconds=30))
    await bot.do_next(a)
    async with db.session_scope() as s:
        assert (await s.get(db.Chat, cid)).status == "ended"
    # Safety: immediate exit stays possible in a newly-created conversation.
    c, d, cid2 = await pair()
    await bot.do_stop(c)
    async with db.session_scope() as s:
        assert (await s.get(db.Chat, cid2)).status == "ended"


async def _noop(*args, **kwargs):
    pass


async def test_anonymous_history_captures_every_incoming_direct_message_and_reply(adapters):
    a = await mk_user(pid="9980", name="Sender")
    b = await mk_user(pid="9981", name="Owner")
    async with db.session_scope() as s:
        assert await bot.deliver_anon_message(s, a, b, "first original")
        assert await bot.deliver_anon_message(s, a, b, "second original")
        thread = await s.scalar(select(db.AnonThread))
        tid = thread.id
    await bot.anon_reply_flow(b, "owner reply", tid)
    await bot.deliver_direct_message(a, b.id, "direct original")
    async with db.session_scope() as s:
        rows = list(await s.scalars(select(db.AnonMessage).order_by(db.AnonMessage.id)))
        assert [m.text for m in rows] == ["first original", "second original", "owner reply", "direct original"]
        assert [(m.sender_id, m.recipient_id) for m in rows] == [(a.id, b.id), (a.id, b.id), (b.id, a.id), (a.id, b.id)]
        assert rows[2].is_reply and all(m.status == "delivered" for m in rows)
        from app import message_export
        _, exported, stats = await message_export.build(s, b, "owner")
        assert stats["anonymous"] == 4
        assert all(text.encode() in exported for text in ("first original", "second original", "owner reply", "direct original"))
    async with client() as c:
        r = await c.get("/api/admin/v1/anonymous-messages", params={"userId": b.id, "pageSize": 2})
        assert r.status_code == 200 and r.json()["total"] == 4
        assert [m["text"] for m in r.json()["items"]] == ["direct original", "owner reply"]
        page2 = (await c.get("/api/admin/v1/anonymous-messages", params={"userId": b.id, "pageSize": 2, "page": 2})).json()
        assert [m["text"] for m in page2["items"]] == ["second original", "first original"]
        dossier = (await c.get(f"/api/admin/v1/users/{b.id}/dossier")).json()
        assert dossier["permissions"]["viewAnonymous"] is True and dossier["anonymousTotal"] == 4
    async with db.session_scope() as s:
        assert await s.scalar(select(func.count(db.AuditLog.id)).where(db.AuditLog.action == "anonymous.viewed")) == 2


@pytest.mark.parametrize("role", ["support", "moderator", "senior_admin"])
async def test_nonowner_cannot_access_private_anonymous_history(role, adapters):
    a = await mk_user()
    b = await mk_user(pid="200")
    async with db.session_scope() as s:
        await bot.deliver_anon_message(s, a, b, "private text")
    async with client(role) as c:
        assert (await c.get("/api/admin/v1/anonymous-messages")).status_code == 403
        r = await c.get(f"/api/admin/v1/users/{a.id}/dossier")
        if r.status_code == 200:
            assert r.json()["anonymousMessages"] == []
            assert not r.json()["permissions"]["viewAnonymous"]
            assert "private text" not in r.text


async def test_revenue_is_converted_once_and_supply_includes_all_wallets():
    a = await mk_user(coins=32)
    async with db.session_scope() as s:
        s.add_all([db.User(platform="telegram", platform_user_id=str(800000 + i), coin_balance=i,
                           display_name="Wallet", age=25, gender="male", status="deleted" if i == 1 else "active") for i in range(350)])
        s.add_all([db.Payment(platform="bale", user_id=a.id, amount=400000, currency="IRR", status="succeeded"),
                   db.Payment(platform="telegram", user_id=a.id, amount=7, currency="XTR", status="succeeded"),
                   db.Payment(platform="bale", user_id=a.id, amount=900000, currency="IRR", status="failed")])
    async with client() as c:
        metrics = (await c.get("/api/admin/v1/dashboard/metrics")).json()
        assert metrics["revenueToman30d"] == 40000
        assert metrics["revenueStars30d"] == 7
        assert sum(day["revenueToman"] for day in metrics["dailyGrowth"]) == 40000
        supply = 32 + sum(range(350))
        assert metrics["walletCoinsTotal"] == supply
        economy = (await c.get("/api/admin/v1/economy")).json()
        assert economy["walletCoinsTotal"] == supply
        assert economy["walletHolders"] == 350
        assert len(economy["users"]) <= 300
        records = (await c.get(f"/api/admin/v1/users/{a.id}/records?kind=payments&pageSize=2")).json()
        assert records["total"] == 3 and len(records["items"]) == 2
        assert (await c.get(f"/api/admin/v1/users/{a.id}/records?kind=unknown")).status_code == 400


async def test_migration_backfills_only_last_known_text_and_is_idempotent():
    a = await mk_user()
    b = await mk_user(pid="200")
    async with db.session_scope() as s:
        s.add(db.AnonThread(owner_id=b.id, sender_id=a.id, last_text="last known", message_count=9))
    await migrations.migrate(db.get_engine())
    await migrations.migrate(db.get_engine())
    async with db.session_scope() as s:
        records = list(await s.scalars(select(db.AnonMessage)))
        assert len(records) == 1 and records[0].text == "last known" and records[0].legacy_snapshot


async def test_copy_links_are_native_in_telegram_and_truthful_fallback_in_bale(adapters):
    a = await mk_user(pid="9910")
    b = await mk_user(platform="bale", pid="9911")
    link = "https://ble.ir/example?start=" + "x" * 80
    native = bot.copy_link_row(a, link)
    assert native[0][0]["copy_text"] == {"text": link}
    fallback = bot.copy_link_row(b, link)
    data = fallback[0][0]["callback_data"]
    assert data.startswith("copylink:") and len(data) <= 64
    await bot.handle_callback("bale", {"id": "copy", "from": {"id": int(b.platform_user_id)}, "data": data})
    assert link in adapters[1].sent[-1][1]
    await bot.show_referral(a)
    final_kb = adapters[0].sent[-1][2]
    assert any("copy_text" in button for row in final_kb for button in row)


async def test_anonymous_history_obeys_muting_and_retention(adapters):
    a = await mk_user(pid="9930")
    b = await mk_user(pid="9931")
    async with db.session_scope() as s:
        s.add(db.MemberProfile(user_id=b.id, notify_anon=False))
    async with db.session_scope() as s:
        assert await bot.deliver_anon_message(s, a, b, "quiet message")
    await bot.deliver_direct_message(a, b.id, "quiet direct")
    assert not any(str(m[0]) == b.platform_user_id for m in adapters[0].sent)
    async with db.session_scope() as s:
        messages = list(await s.scalars(select(db.AnonMessage)))
        assert len(messages) == 2 and all(m.status == "stored" for m in messages)
        for m in messages:
            m.created_at = db.utcnow() - timedelta(days=100)
        thread = await s.scalar(select(db.AnonThread))
        thread.updated_at = db.utcnow() - timedelta(days=100)
    async with db.session_scope() as s:
        await service.purge_expired(s)
    async with db.session_scope() as s:
        assert await s.scalar(select(func.count(db.AnonMessage.id))) == 0
        assert (await s.scalar(select(db.AnonThread))).last_text is None


async def test_large_gift_alert_keeps_all_gift_types_and_coin_privacy(adapters, monkeypatch):
    a, b, cid = await pair()
    async with db.session_scope() as s:
        s.add(db.MemberProfile(user_id=b.id, show_coin_gifts=False))
        for i, sku in enumerate(gifts.CATALOG_ORDER):
            s.add(db.GiftEvent(sender_id=a.id, recipient_id=b.id, chat_id=cid, kind="visual",
                               sku=sku, coins=5, status="delivered", idempotency_key=f"all:{i}"))
    async def long_list(*args, **kwargs):
        return "a" * 250
    monkeypatch.setattr(gifts, "gift_list_text", long_list)
    await bot.chat_gift_popup(a, cid, "all-gifts")
    text = adapters[0].toasts[-1][1]
    assert len(text) <= 200 and adapters[0].toasts_alert[-1]
    assert all(gifts.VISUAL_GIFTS[sku][0] in text for sku in gifts.CATALOG_ORDER)
    assert "🪙" not in text
