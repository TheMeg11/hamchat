"""Real PostgreSQL only. Use `npm run test:postgres` for a disposable database."""

import asyncio
import os
from datetime import timedelta
import pytest
import pytest_asyncio
from sqlalchemy import select, text, func
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import create_async_engine
from app import db, service, orders, backup
from app.config import settings, RUNTIME
from app.migrations import MIGRATION_VERSIONS, migrate

URL = os.getenv("TEST_PG_URL", "")
pytestmark = [
    pytest.mark.asyncio,
    pytest.mark.skipif(
        not URL, reason="Set TEST_PG_URL to an isolated *_test database"
    ),
]


def _assert_isolated_test_database(url: str) -> None:
    """Refuse to run against anything that is not a disposable test database.

    The fixture drops the ``public`` schema, so the target MUST be a database
    whose name ends in ``_test``.  Managed/production hosts (Railway, RDS, …)
    are additionally rejected outright — they can never host these tests,
    even if someone pointed TEST_PG_URL there.
    """
    from sqlalchemy.engine import make_url

    if not url.rsplit("/", 1)[-1].split("?")[0].endswith("_test"):
        raise RuntimeError("Postgres tests require a database name ending in _test")
    host = (make_url(url).host or "").lower()
    banned = (".railway.internal", ".railway.app", ".rlwy.net", ".amazonaws.com",
              ".cloud.google.com", ".azure.com", ".render.com")
    if any(host.endswith(suffix) for suffix in banned):
        raise RuntimeError(f"refusing to run destructive tests against host {host!r}")


@pytest_asyncio.fixture(autouse=True)
async def isolated(monkeypatch):
    if not URL:
        yield
        return
    _assert_isolated_test_database(URL)
    engine = create_async_engine(URL)
    async with engine.begin() as conn:
        await conn.execute(text("DROP SCHEMA public CASCADE"))
        await conn.execute(text("CREATE SCHEMA public"))
    await engine.dispose()
    db.init_engine(URL)
    await db.create_all(db.get_engine())
    await migrate(db.get_engine())
    await migrate(db.get_engine())
    async with db.session_scope() as s:
        await service.seed(s)
    monkeypatch.setattr(settings, "backup_password", "pg-backup-password-1234567890")
    RUNTIME.pop("restore_in_progress", None)
    RUNTIME.pop("backup_in_progress", None)
    yield
    await db.dispose_engine()


async def assert_migration_state(session) -> None:
    """Every canonical migration is recorded exactly once — no more, no less.

    The old tests hard-coded "2 rows"; that encoded a stale migration history
    and broke as soon as newer versions were added.  Assert the actual
    required versions instead, and prove none is duplicated (the primary key
    makes duplicates impossible, but repeated runs must not re-insert).
    """
    versions = list(
        (await session.execute(text("SELECT version FROM schema_migrations"))).scalars()
    )
    assert sorted(versions) == sorted(MIGRATION_VERSIONS), versions
    assert len(versions) == len(set(versions)), "a version was recorded twice"


async def person(pid="1", coins=100):
    async with db.session_scope() as s:
        user = db.User(
            platform="telegram",
            platform_user_id=pid,
            display_name="Test",
            age=25,
            gender="male",
            coin_balance=coins,
        )
        s.add(user)
        await s.flush()
        return user


async def test_concurrent_wallet_operations_and_idempotency():
    u = await person()

    async def credit(i):
        async with db.session_scope() as s:
            stale = await s.get(db.User, u.id)
            await asyncio.sleep(0.001)
            await service.credit(s, stale, 5, "test", idempotency_key=f"credit:{i}")

    await asyncio.gather(*(credit(i % 20) for i in range(40)))

    async def debit(i):
        async with db.session_scope() as s:
            stale = await s.get(db.User, u.id)
            return (
                await service.debit(s, stale, 30, "test", idempotency_key=f"debit:{i}")
                is not None
            )

    results = await asyncio.gather(*(debit(i) for i in range(10)))
    async with db.session_scope() as s:
        user = await s.get(db.User, u.id)
        assert user.coin_balance == 20 and sum(results) == 6
        assert (
            await s.execute(select(func.count(db.CoinTransaction.id)))
        ).scalar_one() == 26
        await assert_migration_state(s)


async def test_matching_concurrency_and_cross_position_constraint():
    users = [await person(str(i)) for i in range(12)]
    async with db.session_scope() as s:
        for user in users:
            await service.enqueue(s, user, "everyone")

    async def match():
        async with db.session_scope() as s:
            return await service.try_match(s)

    for _ in range(6):
        await asyncio.gather(*(match() for _ in range(4)))
    async with db.session_scope() as s:
        chats = list((await s.execute(select(db.Chat))).scalars())
        ids = [uid for chat in chats for uid in (chat.user_a_id, chat.user_b_id)]
        assert len(chats) == 6 and len(set(ids)) == 12
    # Existing A may not be inserted as B in a different active conversation.
    outsider = await person("99")
    with pytest.raises(IntegrityError):
        async with db.session_scope() as s:
            s.add(
                db.Chat(
                    user_a_id=outsider.id,
                    user_b_id=chats[0].user_a_id,
                    age_group="18-60",
                )
            )


async def test_concurrent_payment_settlement():
    user = await person()
    async with db.session_scope() as s:
        payload = await orders.create(s, user, 20, 1)
    msg = {
        "from": {"id": 1},
        "successful_payment": {
            "invoice_payload": payload,
            "total_amount": 1,
            "currency": "XTR",
            "telegram_payment_charge_id": "one-charge",
        },
    }
    await asyncio.gather(*(orders.settle("telegram", msg) for _ in range(6)))
    async with db.session_scope() as s:
        assert (await s.get(db.User, user.id)).coin_balance == 120
        assert (await s.execute(select(func.count(db.Payment.id)))).scalar_one() == 1


async def test_encrypted_restore_with_fks_and_serial_sequences():
    user = await person()
    async with db.session_scope() as s:
        s.add(
            db.UpdateInbox(
                platform="telegram",
                update_id=10,
                actor="1",
                partition=0,
                payload={"update_id": 10},
            )
        )
        await service.credit(s, await s.get(db.User, user.id), 20, "test")
    async with db.session_scope() as s:
        _, blob = await backup.create_backup(s, "manual")
    async with db.session_scope() as s:
        (await s.get(db.User, user.id)).display_name = "Changed"
    result = await backup.execute_restore(blob, settings.backup_password)
    assert result["status"] == "succeeded", result
    async with db.session_scope() as s:
        assert (await s.get(db.User, user.id)).display_name == "Test"
        assert (
            await s.execute(select(func.count(db.UpdateInbox.id)))
        ).scalar_one() == 1
        s.add(
            db.User(
                platform="telegram",
                platform_user_id="after",
                display_name="After",
                age=25,
                gender="male",
            )
        )
        await s.flush()
        await service.delete_account(s, await s.get(db.User, user.id))
    async with db.session_scope() as s:
        assert (
            await s.execute(select(func.count(db.CoinTransaction.id)))
        ).scalar_one() == 2


async def test_indexes_present_and_query_plan():
    async with db.session_scope() as s:
        indexes = set(
            (
                await s.execute(
                    text("SELECT indexname FROM pg_indexes WHERE schemaname='public'")
                )
            ).scalars()
        )
        assert {
            "ix_queue_fifo",
            "ix_chats_status_activity",
            "ix_users_status_seen",
            "ix_inbox_ready",
        } <= indexes
        plan = (
            (
                await s.execute(
                    text(
                        "EXPLAIN SELECT * FROM queue_entries ORDER BY created_at,id LIMIT 50"
                    )
                )
            )
            .scalars()
            .all()
        )
        assert plan and "Limit" in plan[0]


async def commerce_pair(ended=False):
    a, b = await person("801", 1000), await person("802", 1000)
    async with db.session_scope() as s:
        for uid in (a.id, b.id):
            (await s.get(db.User, uid)).accepted_rules_at = db.utcnow()
        chat = db.Chat(
            user_a_id=a.id,
            user_b_id=b.id,
            age_group="18-60",
            status="ended" if ended else "active",
            end_reason="left" if ended else None,
            ended_at=db.utcnow() if ended else None,
        )
        s.add(chat)
        await s.flush()
        return a, b, chat.id


async def test_commerce_simultaneous_purchase_grants_one_entitlement():
    from app import commerce as C

    a, b, cid = await commerce_pair()
    q = await C.quote(a.id, "games")
    results = await asyncio.gather(*(C.purchase(a.id, q.id) for _ in range(6)))
    assert sum(fresh for _, fresh in results) == 1
    async with db.session_scope() as s:
        assert (await s.get(db.User, a.id)).coin_balance == 975
        assert (await s.get(db.User, b.id)).coin_balance == 1000
        assert await C.owns(s, a.id, "games")
        assert (
            await s.execute(select(func.count(db.MemberGrant.id)))
        ).scalar_one() == 1


async def test_commerce_simultaneous_distinct_quotes_cannot_overdraw():
    from app import commerce as C

    a = await person("801", 25)
    qs = [await C.quote(a.id, "games") for _ in range(4)]
    results = await asyncio.gather(
        *(C.purchase(a.id, q.id) for q in qs), return_exceptions=True
    )
    assert sum(isinstance(r, C.ShopError) for r in results) == 3
    async with db.session_scope() as s:
        assert (await s.get(db.User, a.id)).coin_balance == 0
        assert (
            await s.execute(select(func.count(db.MemberGrant.id)))
        ).scalar_one() == 1


async def test_commerce_shared_last_coupon_slot_atomic():
    from app import commerce as C

    a, b, cid = await commerce_pair()
    async with db.session_scope() as s:
        s.add(
            db.PromoCode(
                code="LAST",
                gift_coins=9,
                max_uses=1,
                expires_at=db.utcnow() + timedelta(days=1),
            )
        )
    results = await asyncio.gather(
        C.redeem(a.id, "LAST"), C.redeem(b.id, "LAST"), return_exceptions=True
    )
    assert sum(isinstance(r, C.ShopError) for r in results) == 1
    async with db.session_scope() as s:
        assert (await s.get(db.PromoCode, "LAST")).used == 1
        assert (await s.execute(select(func.count(db.PromoUse.id)))).scalar_one() == 1
        assert (
            await s.execute(select(func.sum(db.User.coin_balance)))
        ).scalar_one() == 2009


async def test_commerce_first_offer_concurrent_immutable_invoice():
    from app import commerce as C

    a = await person("801")
    results = await asyncio.gather(*(C.first_order(a.id) for _ in range(5)))
    assert len({r.id for r in results}) == 1
    assert {r.coins for r in results} == {150}


async def test_commerce_game_simultaneous_move_and_persisted_restart():
    from app import commerce as C, social_games as G

    a, b, cid = await commerce_pair()
    gid = await G.invite(a.id, "ttt")
    await G.act(b.id, gid, 0, "accept")
    moves = await asyncio.gather(
        G.act(a.id, gid, 1, "0"), G.act(a.id, gid, 1, "1"), return_exceptions=True
    )
    assert sum(isinstance(r, C.ShopError) for r in moves) == 1
    G._render_locks.clear()  # No board state lives in process memory.
    async with db.session_scope() as s:
        g = await s.get(db.SocialGame, gid)
        assert g.version == 2 and g.data["board"].count("X") == 1
    await G.act(b.id, gid, 2, "4")


async def test_commerce_reconnect_accept_replay_serialized(monkeypatch):
    from app import commerce as C, reconnect as R, bot

    a, b, cid = await commerce_pair(ended=True)
    r = await R.prepare(a.id, cid)
    async with db.session_scope() as s:
        (await s.get(db.ReconnectRequest, r.id)).status = "pending"

    async def delivered(*args, **kwargs):
        return True

    monkeypatch.setattr(bot, "send_controls", delivered)
    results = await asyncio.gather(
        *(R.decide(b.id, r.id, True) for _ in range(5)), return_exceptions=True
    )
    assert sum(isinstance(r, C.ShopError) for r in results) == 4
    async with db.session_scope() as s:
        assert (await s.get(db.User, a.id)).coin_balance == 995
        assert (await s.get(db.ReconnectRequest, r.id)).status == "connected"
        assert (
            await s.execute(
                select(func.count(db.Chat.id)).where(db.Chat.status == "active")
            )
        ).scalar_one() == 1


async def test_commerce_backup_restore_deletion_and_retention_fks():
    from app import commerce as C, social_games as G, reconnect as R

    a, b, cid = await commerce_pair()
    q = await C.quote(a.id, "games")
    await C.purchase(a.id, q.id)
    # Retired topic rows remain historical data, but cannot be created by the bot.
    async with db.session_scope() as s:
        link = db.TopicLink(id="legacy-link", owner_id=a.id, label="work")
        thread = db.AnonThread(owner_id=b.id, sender_id=a.id, last_text="archived original")
        s.add_all([link, thread]); await s.flush()
        s.add(db.AnonMessage(thread_id=thread.id, sender_id=a.id, recipient_id=b.id,
                             text="archived original", status="delivered"))
    gid = await G.invite(a.id, "ttt")
    await G.act(b.id, gid, 0, "accept")
    async with db.session_scope() as s:
        s.add(
            db.PromoCode(
                code="SAFE",
                gift_coins=2,
                max_uses=1,
                expires_at=db.utcnow() + timedelta(days=1),
            )
        )
        await service.end_chat(s, await s.get(db.Chat, cid), "left", a.id)
    await C.redeem(a.id, "SAFE")
    r = await R.prepare(a.id, cid)
    async with db.session_scope() as s:
        _, blob = await backup.create_backup(s, "manual")
    result = await backup.execute_restore(blob, settings.backup_password)
    assert result["status"] == "succeeded", result
    async with db.session_scope() as s:
        assert await s.get(db.TopicLink, link.id)
        assert await s.scalar(select(func.count(db.AnonMessage.id))) == 1
        assert (await s.get(db.SocialGame, gid)).status == "playing"
        assert await s.get(db.ReconnectRequest, r.id)
        assert await C.owns(s, a.id, "games")
        assert (await s.get(db.PromoCode, "SAFE")).used == 1
        await service.delete_account(s, await s.get(db.User, a.id))
    async with db.session_scope() as s:
        assert await s.get(db.SocialGame, gid) is None
        assert await s.scalar(select(func.count(db.AnonMessage.id))) == 0
        assert await s.get(db.ReconnectRequest, r.id) is None
        assert not await C.owns(s, a.id, "games")
        assert await s.get(db.ShopQuote, q.id)  # Financial reconciliation retained.
        assert (await s.get(db.PromoCode, "SAFE")).used == 1


async def test_commerce_upgrade_from_existing_hardening_schema():
    from app import commerce as C

    new_tables = {
        "member_profiles",
        "shop_quotes",
        "member_grants",
        "promo_codes",
        "promo_uses",
        "topic_links",
        "reconnect_requests",
        "social_games",
    }
    async with db.get_engine().begin() as conn:
        for table in reversed(db.Base.metadata.sorted_tables):
            if table.name in new_tables:
                await conn.run_sync(lambda sync, t=table: t.drop(sync))
        await conn.execute(
            text("DELETE FROM schema_migrations WHERE version='20261128_commerce_v2'")
        )
    await migrate(db.get_engine())
    await migrate(db.get_engine())
    a, b, cid = await commerce_pair()
    q = await C.quote(a.id, "games")
    assert (await C.purchase(a.id, q.id))[1]
    async with db.session_scope() as s:
        # The upgrade re-records exactly ONE version; the other three rows
        # (overhaul v1/v2 and hardening) are untouched by the commerce step.
        versions = list(
            (await s.execute(text("SELECT version FROM schema_migrations"))).scalars()
        )
        assert sorted(versions) == sorted(MIGRATION_VERSIONS)


async def test_v211_shared_lane_claims_are_exclusive_and_ordered_per_actor(monkeypatch):
    """Many shared-lane workers on real Postgres: every update runs exactly
    once, one actor's updates never overlap, different actors overlap."""
    from app import bot, inbox
    seen, running, overlap = [], {}, [0]

    async def fake_process(platform, payload):
        actor = payload["message"]["from"]["id"]
        assert not running.get(actor), "two updates of one actor ran at once"
        running[actor] = True
        overlap[0] = max(overlap[0], sum(running.values()))
        await asyncio.sleep(0.02)
        seen.append((actor, payload["update_id"]))
        running[actor] = False
    monkeypatch.setattr(bot, "process_update", fake_process)
    uid = 50000
    for k in range(4):
        for actor in range(1, 7):
            uid += 1
            await inbox.enqueue("telegram", {"update_id": uid, "message": {
                "message_id": uid, "chat": {"id": actor}, "from": {"id": actor}, "text": str(k)}})
    workers = [asyncio.create_task(inbox.worker(None)) for _ in range(8)]
    try:
        for _ in range(400):
            if len(seen) == 24:
                break
            await asyncio.sleep(0.02)
    finally:
        for w in workers:
            w.cancel()
        await asyncio.gather(*workers, return_exceptions=True)
    assert len(seen) == 24 and len({u for _, u in seen}) == 24
    for actor in range(1, 7):
        ids = [u for a, u in seen if a == actor]
        assert ids == sorted(ids)
    assert overlap[0] >= 2


async def test_v211_concurrent_like_double_tap_keeps_one_row():
    a, b = await person("71"), await person("72")

    async def tap():
        async with db.session_scope() as s:
            return await service.toggle_like(s, a.id, b.id)
    results = await asyncio.gather(tap(), tap(), return_exceptions=True)
    assert not [r for r in results if isinstance(r, Exception)], results
    async with db.session_scope() as s:
        rows = (await s.execute(select(db.ProfileLike))).scalars().all()
        assert len(rows) == 1
        # two toggles → the pair is either liked or not, never counted twice
        assert await service.like_count(s, b.id) in (0, 1)
    assert sum(1 for r in results if r[2]) == 1        # «someone liked you» at most once


async def test_v214_report_columns_added_and_trusted_auto_ban():
    # an older deployment: reports table without the v2.14 columns
    async with db.get_engine().begin() as conn:
        await conn.execute(text("ALTER TABLE reports DROP COLUMN evidence"))
        await conn.execute(text("ALTER TABLE reports DROP COLUMN trusted"))
    added = await db.ensure_added_columns(db.get_engine())
    assert {"reports.evidence", "reports.trusted"} <= set(added)
    target = await person("80")
    reporters = [await person(str(81 + i)) for i in range(3)]
    async with db.session_scope() as s:
        t = await s.get(db.User, target.id)
        results = []
        for r in reporters:
            u = await s.get(db.User, r.id)
            u.registered_at = db.utcnow() - timedelta(days=3)
            u.total_chats = 5
            results.append(await service.create_report(
                s, None, u, t, "abuse", "proof", evidence=[{"type": "text", "text": "bad"}]))
        assert [r["auto_ban"] for r in results] == [False, False, True]
        rep = (await s.execute(select(db.Report).order_by(db.Report.id))).scalars().first()
        assert rep.evidence[0]["text"] == "bad" and rep.trusted is True
        assert await service.report_block_reason(s, await s.get(db.User, reporters[0].id)) is None


async def test_migrations_record_exactly_the_required_versions_and_are_idempotent():
    """Repeated migrate() runs are safe and record each version exactly once.

    Also proves migrations are additive: pre-existing business rows survive.
    """
    async with db.session_scope() as s:
        await assert_migration_state(s)
        assert len(
            list((await s.execute(text("SELECT version FROM schema_migrations"))).scalars())
        ) == len(MIGRATION_VERSIONS)

    user = await person(pid="migr-keep", coins=123)
    before_balance = user.coin_balance

    # Re-running migrations twice more must be a complete no-op.
    await migrate(db.get_engine())
    await migrate(db.get_engine())

    async with db.session_scope() as s:
        await assert_migration_state(s)
        kept = await s.get(db.User, user.id)
        assert kept is not None, "migration must never remove existing rows"
        assert kept.coin_balance == before_balance
        assert kept.platform_user_id == "migr-keep"


async def test_superadmin_free_gift_concurrency_and_refund_cannot_mint(monkeypatch):
    from app import commerce as C, fee_policy
    a, b, _ = await commerce_pair()
    monkeypatch.setattr(settings, "admin_telegram_ids", a.platform_user_id)
    async with db.session_scope() as s:
        (await s.get(db.User, a.id)).coin_balance = 0
    q = await C.quote(a.id, "teddy", b.id)
    results = await asyncio.gather(*(C.purchase(a.id, q.id) for _ in range(6)))
    assert sum(fresh for _, fresh in results) == 1
    monkeypatch.setattr(settings, "admin_telegram_ids", "")
    await asyncio.gather(*(C.refund_visual(q.id) for _ in range(6)))
    async with db.session_scope() as s:
        assert not await fee_policy.is_superadmin(s, a.id)
        assert (await s.get(db.User, a.id)).coin_balance == 0
        assert (await s.get(db.User, b.id)).coin_balance == 1000
        rows = list(await s.scalars(select(db.CoinTransaction).where(db.CoinTransaction.user_id == a.id)))
        assert len(rows) == 1 and rows[0].amount == 0
        assert (await s.get(db.ShopQuote, q.id)).status == "refunded"


async def test_live_balance_upgrade_and_persisted_latest_message_pointer(monkeypatch):
    from app import live_balances
    # Simulate the deployed schema before this additive migration, not merely
    # a new metadata-created schema which already contains the new columns.
    async with db.get_engine().begin() as conn:
        await conn.execute(text("ALTER TABLE chats DROP COLUMN balance_message_a"))
        await conn.execute(text("ALTER TABLE chats DROP COLUMN balance_message_b"))
        await conn.execute(text("DELETE FROM schema_migrations WHERE version='20261210_live_balances'"))
    await migrate(db.get_engine())
    await migrate(db.get_engine())
    a, b, cid = await commerce_pair()
    class Adapter:
        def __init__(self):
            self.edits = []
        async def edit_reply_markup(self, pid, mid, keyboard=None, *, optional=False):
            assert optional
            self.edits.append((pid, mid, keyboard))
            return {"ok": True}
    adapter = Adapter()
    monkeypatch.setitem(RUNTIME, "adapter_telegram", adapter)
    async with db.session_scope() as s:
        s.add(db.ChatMessage(chat_id=cid, sender_id=a.id, msg_type="text", dst_msg_id=10001))
    live_balances.request(cid)
    await service.drain_coin_events()
    async with db.session_scope() as s:
        assert (await s.get(db.Chat, cid)).balance_message_b == 10001
        s.add(db.ChatMessage(chat_id=cid, sender_id=a.id, msg_type="text", dst_msg_id=10002))
    live_balances.request(cid)
    await service.drain_coin_events()
    assert any(mid == 10001 and rows is None for _, mid, rows in adapter.edits)
    async with db.session_scope() as s:
        assert (await s.get(db.Chat, cid)).balance_message_b == 10002
        (await s.get(db.Chat, cid)).status = "terminated"
    await service.drain_coin_events()
    assert any(mid == 10002 and rows is None for _, mid, rows in adapter.edits)
    async with db.session_scope() as s:
        assert (await s.get(db.Chat, cid)).balance_message_b is None
        await assert_migration_state(s)


async def test_operational_backup_keeps_history_under_real_fks():
    """The encrypted backup normally carries messages; an operational backup
    (messages moved to the readable archive) still preserves newer history on
    restore and never breaks foreign keys."""
    from app import economy_health
    a, b = await person('history-a', 0), await person('history-b', 0)
    async with db.session_scope() as s:
        chat = db.Chat(user_a_id=a.id, user_b_id=b.id, age_group='18-60', message_count=1)
        s.add(chat); await s.flush()
        s.add(db.ChatMessage(chat_id=chat.id, sender_id=a.id, msg_type='text', text='pg history'))
        await service.credit(s, await s.get(db.User, a.id), 10, 'test')
    async with db.session_scope() as s:
        _, full_blob = await backup.create_backup(s, 'manual')
    payload, _ = backup._load_payload(full_blob, settings.backup_password)
    assert payload['manifest']['scope'] == 'full'
    assert any(m['text'] == 'pg history' for m in payload['data']['chat_messages'])
    async with db.session_scope() as s:
        await backup._restore_into(s, payload)
        assert await s.scalar(select(func.count(db.ChatMessage.id))) == 1
    async with db.session_scope() as s:
        _, operational_blob = await backup.create_backup(s, 'manual', include_history=False)
    operational, _ = backup._load_payload(operational_blob, settings.backup_password)
    assert operational['manifest']['scope'] == 'operational'
    async with db.session_scope() as s:
        await backup._restore_into(s, operational)
        assert await s.scalar(select(func.count(db.ChatMessage.id))) == 1
    async with db.session_scope() as s:
        report = await economy_health.report(s, None, None, '', '', None, 1, 50)
        assert report['totals']['inflow'] == 10
        assert report['checks']['walletMismatches'] == 0

async def test_parallel_anonymous_open_is_once_across_database_transactions(monkeypatch):
    from app import bot
    from test_all import FakeAdapter
    tg=FakeAdapter();monkeypatch.setitem(RUNTIME,'adapter_telegram',tg)
    a,b=await person('10011'),await person('10012')
    await bot.deliver_direct_message(a,b.id,'once')
    async with db.session_scope() as s:
        rec=await s.scalar(select(db.AnonMessage))
    await asyncio.gather(*(bot.open_anon_envelope(b,rec.id) for _ in range(3)))
    assert sum('once' in str(m[1]) for m in tg.sent)==1


async def test_reply_envelope_and_reverse_thread_receipt(monkeypatch):
    from app import bot
    from app.i18n import tr
    from test_all import FakeAdapter
    tg=FakeAdapter();monkeypatch.setitem(RUNTIME,'adapter_telegram',tg)
    a,b=await person('10101'),await person('10102')
    async with db.session_scope() as s:
        assert await bot.deliver_anon_message(s,a,b,'original text')
        incoming=await s.scalar(select(db.AnonMessage))
    await bot.anon_reply_flow(b,'sealed reply',incoming.thread_id)
    async with db.session_scope() as s:
        reply=await s.scalar(select(db.AnonMessage).where(db.AnonMessage.is_reply.is_(True)))
        assert reply.recipient_id==a.id and reply.thread_id!=incoming.thread_id
    assert not any('sealed reply' in str(m[1]) for m in tg.sent)
    await asyncio.gather(*(bot.open_anon_envelope(a,reply.id) for _ in range(3)))
    assert sum('sealed reply' in str(m[1]) for m in tg.sent)==1
    assert sum(m[1]==tr('fa','anon_read_receipt') for m in tg.sent)==1
