"""Owner observability, complete pagination and independent HTML recovery."""

from datetime import timedelta
import pytest
from sqlalchemy import select, func, delete
from test_all import clean_db, adapters, mk_user  # noqa: F401
from test_hardening import client
from app import db, service, backup, history_archive
from app.config import settings, RUNTIME


async def make_chat(a, b, *, text="message", count=1, days=0, reported=False):
    async with db.session_scope() as s:
        chat = db.Chat(
            user_a_id=a.id,
            user_b_id=b.id,
            age_group="18-60",
            status="ended",
            started_at=db.utcnow() - timedelta(days=days),
            message_count=count,
            has_report=reported,
        )
        s.add(chat)
        await s.flush()
        s.add(
            db.ChatMessage(chat_id=chat.id, sender_id=a.id, msg_type="text", text=text)
        )
        return chat.id


async def test_chat_pagination_filters_and_sort_apply_to_whole_dataset(adapters):
    a = await mk_user(pid="7101", name="Alpha")
    b = await mk_user(platform="bale", pid="7102", name="Beta")
    ids = []
    for i in range(56):
        ids.append(
            await make_chat(
                a,
                b,
                count=i + 1,
                days=i,
                text="needle old text" if i == 55 else "ordinary",
            )
        )
    async with client() as c:
        first = (await c.get("/api/admin/v1/chats")).json()
        second = (await c.get("/api/admin/v1/chats", params={"page": 2})).json()
        assert first["total"] == 56 and len(first["chats"]) == 50 and first["hasMore"]
        assert len(second["chats"]) == 6 and not second["hasMore"]
        assert not {x["id"] for x in first["chats"]} & {
            x["id"] for x in second["chats"]
        }
        for sort in ("oldest", "most_messages", "most_chats"):
            r = await c.get("/api/admin/v1/chats", params={"sort": sort, "pageSize": 1})
            assert r.status_code == 200, r.text
            if sort != "most_chats":
                assert r.json()["chats"][0]["id"] == str(ids[-1])
        found = (await c.get("/api/admin/v1/chats", params={"q": "needle old"})).json()
        assert found["total"] == 1 and found["chats"][0]["id"] == str(ids[-1])
        assert (await c.get("/api/admin/v1/chats", params={"q": "%"})).json()[
            "total"
        ] == 0
        assert (
            await c.get("/api/admin/v1/chats", params={"sort": "injection"})
        ).status_code == 400
        assert (await c.get("/api/admin/v1/chats", params={"q": "Beta"})).json()[
            "total"
        ] == 56
        assert (
            await c.get("/api/admin/v1/chats", params={"dateFrom": "bad"})
        ).status_code == 400


async def test_economy_totals_checks_filters_pagination_and_csv(adapters):
    a = await mk_user(pid="7111", coins=0)
    b = await mk_user(platform="bale", pid="7112", coins=0)
    async with db.session_scope() as s:
        u = await s.get(db.User, a.id)
        await service.credit(s, u, 100, "daily_bonus", reference_id="same-ref")
        await service.debit(s, u, 20, "message_cost")
        await service.credit(s, u, 10, "daily_bonus", reference_id="same-ref")
        u.coin_balance = 91  # simulate an out-of-ledger write
        s.add(
            db.Payment(
                platform="telegram",
                user_id=a.id,
                amount=15,
                currency="XTR",
                status="succeeded",
            )
        )
        s.add(
            db.Payment(
                platform="bale",
                user_id=b.id,
                amount=100000,
                currency="IRR",
                status="succeeded",
            )
        )
    async with client() as c:
        r = await c.get("/api/admin/v1/economy/health", params={"pageSize": 1})
        assert r.status_code == 200, r.text
        data = r.json()
        assert data["totals"]["inflow"] == 110 and data["totals"]["outflow"] == 20
        assert data["total"] == 3 and len(data["transactions"]) == 1
        assert (
            data["checks"]["walletMismatches"] == 1
            and data["checks"]["ledgerChainBreaks"] == 0
        )
        assert len(data["checks"]["repeatedReferences"]) == 1
        assert {x["currency"] for x in data["payments"]} == {"XTR", "IRR"}
        filtered = (
            await c.get(
                "/api/admin/v1/economy/health",
                params={"kind": "message_cost", "platform": "telegram"},
            )
        ).json()
        assert filtered["totals"]["outflow"] == 20 and filtered["totals"]["inflow"] == 0
        assert (
            filtered["checks"]["walletMismatches"] == 1
        )  # never compare partial ledger
        csv = await c.get("/api/admin/v1/economy/ledger.csv")
        assert csv.status_code == 200
        assert len(csv.text.strip().splitlines()) == 4
        assert (
            await c.get("/api/admin/v1/economy/health", params={"dateFrom": "bad"})
        ).status_code == 400


async def test_sensitive_economy_and_archives_are_owner_only(adapters):
    async with client("senior_admin") as c:
        for path in (
            "/economy/health",
            "/economy/ledger.csv",
            "/backups/history/status",
        ):
            assert (await c.get("/api/admin/v1" + path)).status_code == 403


async def history_fixture():
    a = await mk_user(pid="7121", coins=0)
    b = await mk_user(pid="7122", coins=0)
    cid = await make_chat(
        a, b, text="<script>alert(1)</script></script><img src=x onerror=alert(2)>"
    )
    async with db.session_scope() as s:
        thread = db.AnonThread(
            owner_id=b.id,
            sender_id=a.id,
            status="open",
            message_count=1,
            last_text="anon secret",
        )
        s.add(thread)
        await s.flush()
        s.add(
            db.AnonMessage(
                thread_id=thread.id,
                sender_id=a.id,
                recipient_id=b.id,
                text="anon secret",
                status="delivered",
            )
        )
    return a, b, cid


async def test_offline_html_is_escaped_complete_split_and_recoverable(
    adapters, tmp_path, monkeypatch
):
    a, b, cid = await history_fixture()
    # Force small, independent HTML parts without loading the whole DB.
    monkeypatch.setattr(
        history_archive,
        "PART_BYTES",
        len(history_archive.header("آرشیو تاریخچه هم‌چت").encode()) + 600,
    )
    async with db.session_scope() as s:
        parts, manifest = await history_archive.export_parts(s, tmp_path)
    assert len(parts) > 1
    blob = b"".join(p["path"].read_bytes() for p in parts)
    assert b"<script>alert(1)" not in blob
    assert b"&lt;script&gt;" in blob and b"\\u003cscript" in blob
    assert (
        "anon secret" in blob.decode() and manifest["totalCounts"]["chat_messages"] == 1
    )
    payload = history_archive.decode_archive(blob)
    assert backup.validate_blob(blob)["valid"]
    with pytest.raises(ValueError, match="MISSING_PARTS"):
        history_archive.decode_archive(parts[0]["path"].read_bytes())
    async with db.session_scope() as s:
        await s.execute(delete(db.ChatMessage))
        await s.execute(delete(db.AnonMessage))
        stats = await history_archive.merge_archive(s, payload)
        assert stats["rows"] == 2
    async with db.session_scope() as s:
        assert (await history_archive.merge_archive(s, payload))["rows"] == 0
        assert await s.scalar(select(func.count(db.ChatMessage.id))) == 1
        assert (await s.get(db.User, a.id)).coin_balance == 0


async def test_operational_backup_omits_content_and_preserves_existing_history(
    adapters,
):
    a, b, cid = await history_fixture()
    async with db.session_scope() as s:
        _, blob = await backup.create_backup(s, "manual")
    payload, _ = backup._load_payload(blob, settings.backup_password)
    assert payload["manifest"]["scope"] == "operational"
    assert not {"chat_messages", "anon_messages"} & payload["data"].keys()
    assert payload["data"]["anon_threads"][0]["last_text"] is None
    async with db.session_scope() as s:
        await backup._restore_into(s, payload)
    async with db.session_scope() as s:
        assert await s.scalar(select(func.count(db.ChatMessage.id))) == 1
        assert await s.scalar(select(func.count(db.AnonMessage.id))) == 1
        assert (await s.scalar(select(db.AnonThread))).last_text == "anon secret"


async def test_history_delivery_caption_watermarks_and_failed_retry(
    adapters, monkeypatch
):
    tg, _ = adapters
    await history_fixture()
    assert await history_archive.run_job(tg, full=True, force=True)
    calls = [c for c in tg.calls if c[0] == "sendDocument"]
    assert calls and calls[-1][2]["document"][0].endswith(".html")
    assert "2 پیام" in calls[-1][1]["caption"]
    async with db.session_scope() as s:
        cfg = await service.get_setting(s, "history_backup")
        original = dict(cfg["watermarks"])
        rec = await s.scalar(
            select(db.BackupRecord).where(
                db.BackupRecord.schema_version == "history-html-v1"
            )
        )
    downloaded = await backup.fetch_record_blob(tg, rec)
    assert backup.validate_blob(downloaded)["valid"]

    # Failed delivery does not claim success or move the recovery cursor.
    async def fail(*args, **kwargs):
        raise RuntimeError("offline")

    monkeypatch.setattr(tg, "call", fail)
    assert not await history_archive.run_job(tg, full=False, force=True)
    async with db.session_scope() as s:
        cfg = await service.get_setting(s, "history_backup")
        assert cfg["watermarks"] == original and cfg["lastError"] == "offline"
    assert not RUNTIME.get("history_backup_in_progress")


async def test_html_recovery_through_owner_upload_flow(adapters, tmp_path):
    await history_fixture()
    async with db.session_scope() as s:
        parts, _ = await history_archive.export_parts(s, tmp_path)
    async with db.session_scope() as s:
        await s.execute(delete(db.ChatMessage))
        await s.execute(delete(db.AnonMessage))
    async with client() as c:
        me = await c.get("/api/admin/v1/auth/me")
        headers = {"X-CSRF-Token": me.headers["x-csrf-token"]}
        files = [
            ("file", (p["path"].name, p["path"].read_bytes(), "text/html"))
            for p in parts
        ]
        result = await c.post(
            "/api/admin/v1/backups/restore/validate-file", files=files, headers=headers
        )
        assert result.status_code == 200, result.text
        assert result.json()["valid"] and not result.json()["encrypted"]
        result = await c.post(
            "/api/admin/v1/backups/restore/execute",
            json={
                "uploadId": result.json()["uploadId"],
                "confirmationPhrase": "RESTORE HAMCHAT DB",
                "password": "OwnerPassword123!",
            },
            headers=headers,
        )
        assert result.status_code == 200, result.text
        assert result.json()["status"] == "succeeded", result.text
    async with db.session_scope() as s:
        assert await s.scalar(select(func.count(db.ChatMessage.id))) == 1
        assert await s.scalar(select(func.count(db.AnonMessage.id))) == 1


async def test_light_restore_conflict_rolls_back_without_erasing_newer_messages(
    adapters,
):
    a, b, cid = await history_fixture()
    async with db.session_scope() as s:
        _, blob = await backup.create_backup(s, "manual")
    new_cid = await make_chat(a, b, text="newer chat not in operational snapshot")
    result = await backup.execute_restore(blob, settings.backup_password)
    assert result["status"] == "rolled_back"
    async with db.session_scope() as s:
        assert await s.get(db.Chat, new_cid)
        assert await s.scalar(select(func.count(db.ChatMessage.id))) == 2


async def test_schedule_ten_day_full_and_daily_incremental(adapters, monkeypatch):
    tg, _ = adapters
    await history_fixture()
    assert await history_archive.run_job(tg, force=True)
    count = len(tg.calls)
    assert await history_archive.run_job(tg)  # no duplicate same-day run
    assert len(tg.calls) == count
    async with db.session_scope() as s:
        cfg = await service.get_setting(s, "history_backup")
        cfg["lastFullAt"] = (db.utcnow() - timedelta(days=11)).isoformat()
        await service.set_setting(s, "history_backup", cfg)
    assert await history_archive.run_job(tg)
    assert len(tg.calls) > count
    assert "کامل" in tg.calls[-1][1]["caption"]


async def test_history_dependency_profiles_never_restore_money_or_privileges(
    adapters, tmp_path
):
    await history_fixture()
    async with db.session_scope() as s:
        parts, _ = await history_archive.export_parts(s, tmp_path)
    payload = history_archive.decode_archive(
        b"".join(p["path"].read_bytes() for p in parts)
    )
    assert all("coin_balance" not in r for r in payload["data"]["users"])
    # Even an owner-supplied HTML file cannot smuggle balances through the
    # history importer. The operational restore is the ONLY wallet restore.
    for row in payload["data"]["users"]:
        row.update(coin_balance=999999, status="active", state={"step": "admin"})
    async with db.session_scope() as s:
        for name in reversed(history_archive.TABLES):
            await s.execute(delete(db.Base.metadata.tables[name]))
        await history_archive.merge_archive(s, payload)
    async with db.session_scope() as s:
        users = list(await s.scalars(select(db.User)))
        assert len(users) == 2
        assert all(
            u.coin_balance == 0 and u.status == "deleted" and u.state is None
            for u in users
        )
        assert await s.scalar(select(func.count(db.ChatMessage.id))) == 1


async def test_shutdown_checkpoint_is_production_best_effort_and_respects_toggle(
    adapters, monkeypatch
):
    from app import main

    calls = []

    async def primary(*args, **kwargs):
        calls.append("primary")
        raise RuntimeError("network unavailable")

    async def history(*args, **kwargs):
        calls.append("history")
        return True

    monkeypatch.setenv("RAILWAY_ENVIRONMENT", "production")
    monkeypatch.setattr(backup, "run_backup_job", primary)
    monkeypatch.setattr(history_archive, "run_job", history)
    await main.shutdown_backup()
    assert calls == ["primary", "history"]
    async with db.session_scope() as s:
        await service.set_setting(s, "backup", {"autoBackupEnabled": False})
    calls.clear()
    await main.shutdown_backup()
    assert calls == []


async def test_history_scheduler_does_not_block_match_ticks_or_spawn_duplicates(
    adapters, monkeypatch
):
    import asyncio
    from app import main

    entered = asyncio.Event()
    release = asyncio.Event()
    calls = []

    async def slow_archive(bot):
        calls.append(True)
        entered.set()
        await release.wait()

    monkeypatch.setattr(history_archive, "maybe_archive", slow_archive)
    RUNTIME.pop("history_scheduler_task", None)
    try:
        await asyncio.wait_for(main.maybe_history_backup(), timeout=0.5)
        await entered.wait()
        await main.maybe_history_backup()
        assert len(calls) == 1
    finally:
        release.set()
        await RUNTIME.pop("history_scheduler_task")
