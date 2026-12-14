"""Owner observability, complete pagination, readable history archive and daily backup."""

from datetime import timedelta
import pytest
from sqlalchemy import select, func, delete
from test_all import clean_db, adapters, mk_user  # noqa: F401
from test_hardening import client
from app import db, service, backup, readable_archive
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
        for path in ("/economy/health", "/economy/ledger.csv"):
            assert (await c.get("/api/admin/v1" + path)).status_code == 403
        # the old separate history-archive endpoints are gone for good
        assert (await c.get("/api/admin/v1/backups/history/status")).status_code == 404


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


def _read_rows(blob: bytes) -> list[dict]:
    """Parse the inert application/json records of a .html.gz archive."""
    import gzip as _gzip, json as _json, re as _re
    text = _gzip.decompress(blob).decode("utf-8")
    out = []
    for kind, payload in _re.findall(
            r'<script type="application/json" class="([^"]+)">(.*?)</script>', text, _re.S):
        out.append({"kind": kind, "value": _json.loads(payload)})
    return out


async def test_readable_archive_is_escaped_complete_split_and_shows_panel_fields(
    adapters, tmp_path, monkeypatch
):
    import gzip as _gzip
    a, b, cid = await history_fixture()
    async with db.session_scope() as s:
        msg = await s.scalar(select(db.ChatMessage))
        msg.media_file_id = "FILE-CHAT-1"
        msg.media_size = 4096
        msg.mime = "image/jpeg"
        msg.flagged = True
        msg.flag_reason = "url"
        amsg = await s.scalar(select(db.AnonMessage))
        amsg.media_file_id = "FILE-ANON-1"
        amsg.is_reply = True
    monkeypatch.setattr(readable_archive, "PART_BYTES", 600)
    async with db.session_scope() as s:
        parts, manifest = await readable_archive.export_parts(s, tmp_path)
    assert len(parts) > 1, "bounded PART_BYTES must split the archive"
    assert manifest["parts"] == len(parts)
    assert manifest["messages"] == 2 and manifest["restorable"] is False
    assert manifest["counts"]["chat"] == 1 and manifest["counts"]["anon_thread"] == 1
    raw = b""
    for p in parts:
        raw += _gzip.decompress(p["path"].read_bytes())
    text = raw.decode("utf-8")
    # XSS payload is escaped both in HTML and in the inert JSON record.
    assert "<script>alert(1)" not in text
    assert "&lt;script&gt;" in text and "\\u003cscript" in text
    rows = _read_rows(_gzip.compress(raw))
    tables = {}
    for item in rows:
        if item["kind"] == "history-row":
            tables.setdefault(item["value"]["table"], []).append(item["value"]["row"])
    chat = tables["chat"][0]
    assert chat["participants"][0]["displayName"] == "Test"
    assert chat["participants"][0]["publicId"] and chat["participants"][0]["platform"]
    assert chat["participants"][0]["ageGroup"] and chat["participants"][0]["gender"]
    assert {"kind", "status", "messageCount", "hasReport", "startedAt"} <= set(chat)
    m = tables["chat_message"][0]
    assert m["senderName"] == "Test" and m["type"] == "text" and m["sentAt"]
    assert m["flagged"] is True and m["flagReason"] == "url"
    assert m["mediaMeta"] == {"fileId": "FILE-CHAT-1", "platform": "telegram",
                              "fileSizeKb": 4, "mimeType": "image/jpeg"}
    assert "mediaUrl" not in m["mediaMeta"], "session-bound URL must be omitted"
    thread = tables["anon_thread"][0]
    assert thread["owner"]["name"] and thread["sender"]["name"]
    am = tables["anon_message"][0]
    assert am["text"] == "anon secret" and am["sender"]["publicId"]
    assert am["recipient"]["platform"] == "telegram"
    assert am["isReply"] is True and am["mediaMeta"] == {"fileId": "FILE-ANON-1",
                                                         "platform": "telegram"}
    assert "mediaUrl" not in am["mediaMeta"]
    # the archive is NOT restorable — validation says so clearly.
    blob = b"".join(p["path"].read_bytes() for p in parts[:1])
    v = backup.validate_blob(blob)
    assert v["valid"] is False and v["encrypted"] is False
    assert any("قابل بازیابی نیست" in w for w in v["warnings"])
    with pytest.raises(ValueError, match="READABLE_NOT_RESTORABLE"):
        backup._load_payload(blob, "")


async def test_daily_backup_carries_messages_while_small(adapters):
    a, b, cid = await history_fixture()
    async with db.session_scope() as s:
        _, blob = await backup.create_backup(s, "manual")
    payload, encrypted = backup._load_payload(blob, settings.backup_password)
    assert encrypted is True
    assert payload["manifest"]["scope"] == "full"
    assert {"chat_messages", "anon_messages"} <= payload["data"].keys()
    assert payload["data"]["chat_messages"][0]["text"].startswith("<script>")
    assert payload["data"]["anon_messages"][0]["text"] == "anon secret"
    assert payload["data"]["anon_threads"][0]["last_text"] == "anon secret"


async def test_backup_job_stays_single_encrypted_document_below_threshold(adapters):
    tg, _ = adapters
    await history_fixture()
    rec = await backup.run_backup_job(tg, "manual", created_by="test")
    docs = [c for c in tg.calls if c[0] == "sendDocument"]
    assert len(docs) == 1
    assert docs[0][2]["document"][0] == rec.filename
    assert rec.filename.endswith(".json.gz.enc")
    assert rec.delivery_status == "delivered" and rec.schema_version == "1.0.0"
    payload, _ = backup._load_payload(
        tg.files[rec.parts[0]["file_id"]], settings.backup_password)
    assert payload["manifest"]["scope"] == "full"
    assert "chat_messages" in payload["data"]


async def test_threshold_sends_readable_archive_and_operational_restorable_backup(
    adapters, monkeypatch
):
    import gzip as _gzip
    from sqlalchemy import delete as _delete
    tg, _ = adapters
    a, b, cid = await history_fixture()
    # Force the compressed-size threshold to trip on small data.
    monkeypatch.setattr(settings, "backup_history_compressed_max_bytes", 64)
    rec = await backup.run_backup_job(tg, "manual", created_by="test")
    docs = [c for c in tg.calls if c[0] == "sendDocument"]
    assert len(docs) == 2, "one encrypted backup + one readable archive document"
    enc_name = docs[0][2]["document"][0]
    readable_name = docs[1][2]["document"][0]
    assert enc_name.endswith(".json.gz.enc") and enc_name == rec.filename
    assert readable_name.endswith(".html.gz")
    assert "بدون رمز" in docs[1][1]["caption"] and "قابل بازیابی نیست" in docs[1][1]["caption"]
    # encrypted backup is operational (no message bodies) and still restorable
    enc_blob = tg.files[rec.parts[0]["file_id"]]
    payload, _ = backup._load_payload(enc_blob, settings.backup_password)
    assert payload["manifest"]["scope"] == "operational"
    assert not {"chat_messages", "anon_messages"} & payload["data"].keys()
    assert payload["data"]["anon_threads"][0]["last_text"] is None
    assert backup.validate_blob(enc_blob, password=settings.backup_password)["valid"]
    # readable archive carries the messages and is recorded as archived
    readable_rec = None
    async with db.session_scope() as s:
        rows = list(await s.scalars(select(db.BackupRecord)))
        readable_rec = [r for r in rows if r.schema_version == "readable-v1"][0]
    assert readable_rec.status == "archived"
    assert readable_rec.delivery_status == "delivered"
    assert readable_rec.filename == readable_name
    assert readable_rec.trigger == "readable_manual"
    assert readable_rec.parts and readable_rec.parts[0]["file_id"]
    html_text = _gzip.decompress(tg.files[readable_rec.parts[0]["file_id"]]).decode()
    assert "anon secret" in html_text and "&lt;script&gt;" in html_text
    # the readable archive is rejected from restore (server-history path)
    with pytest.raises(ValueError, match="READABLE_NOT_RESTORABLE"):
        await backup.fetch_record_blob(tg, readable_rec)
    # restore of the encrypted operational backup keeps the (newer) messages
    async with db.session_scope() as s:
        await s.execute(_delete(db.ChatMessage))
        await s.execute(_delete(db.AnonMessage))
    result = await backup.execute_restore(enc_blob, settings.backup_password)
    assert result["status"] == "succeeded", result
    async with db.session_scope() as s:
        assert await s.scalar(select(func.count(db.ChatMessage.id))) == 0
        assert (await s.get(db.User, a.id)) is not None


async def test_expanded_threshold_also_triggers_split(adapters, monkeypatch):
    tg, _ = adapters
    await history_fixture()
    monkeypatch.setattr(settings, "backup_history_expanded_max_bytes", 512)
    monkeypatch.setattr(settings, "backup_history_compressed_max_bytes", 64 * 1024 * 1024)
    rec = await backup.run_backup_job(tg, "manual", created_by="test")
    docs = [c for c in tg.calls if c[0] == "sendDocument"]
    assert len(docs) == 2
    assert docs[1][2]["document"][0].endswith(".html.gz")
    payload, _ = backup._load_payload(
        tg.files[rec.parts[0]["file_id"]], settings.backup_password)
    assert payload["manifest"]["scope"] == "operational"


async def test_readable_delivery_failure_is_reported_and_not_restorable(adapters, monkeypatch):
    from app.platform import PlatformError
    tg, _ = adapters
    await history_fixture()
    monkeypatch.setattr(settings, "backup_history_compressed_max_bytes", 64)
    real_call = tg.call
    state = {"fail_readable": False}

    async def flaky(method, payload=None, files=None):
        if (method == "sendDocument" and files and "document" in files
                and str(files["document"][0]).endswith(".html.gz")):
            state["fail_readable"] = True
            raise PlatformError("sendDocument", 500, "down")
        return await real_call(method, payload, files)

    monkeypatch.setattr(tg, "call", flaky)
    rec = await backup.run_backup_job(tg, "manual", created_by="test")
    assert state["fail_readable"] is True
    assert rec.delivery_status == "delivered"  # the encrypted backup arrived
    assert getattr(rec, "readable_failed", False) is True
    assert "آرشیو خوانای تاریخچه" in (rec.error_message or "")
    async with db.session_scope() as s:
        rows = list(await s.scalars(select(db.BackupRecord)))
        readable_rec = [r for r in rows if r.schema_version == "readable-v1"][0]
        assert readable_rec.status == "failed" and readable_rec.delivery_status == "failed"
        from app.db import AdminNotification
        notes = list(await s.scalars(select(AdminNotification)))
        assert any("آرشیو خوانای تاریخچه" in n.title for n in notes)


async def test_restore_conflict_with_operational_backup_rolls_back(adapters):
    a, b, cid = await history_fixture()
    async with db.session_scope() as s:
        _, blob = await backup.create_backup(s, "manual", include_history=False)
    new_cid = await make_chat(a, b, text="newer chat not in operational snapshot")
    result = await backup.execute_restore(blob, settings.backup_password)
    assert result["status"] == "rolled_back"
    async with db.session_scope() as s:
        assert await s.get(db.Chat, new_cid)
        assert await s.scalar(select(func.count(db.ChatMessage.id))) == 2


async def test_shutdown_checkpoint_is_production_best_effort_and_respects_toggle(
    adapters, monkeypatch
):
    from app import main

    calls = []

    async def primary(*args, **kwargs):
        calls.append("primary")
        raise RuntimeError("network unavailable")

    monkeypatch.setenv("RAILWAY_ENVIRONMENT", "production")
    monkeypatch.setattr(backup, "run_backup_job", primary)
    await main.shutdown_backup()
    assert calls == ["primary"]
    async with db.session_scope() as s:
        await service.set_setting(s, "backup", {"autoBackupEnabled": False})
    calls.clear()
    await main.shutdown_backup()
    assert calls == []


def test_fallback_thresholds_never_undercut_restore_budget():
    """Option A invariant: a full backup that is still under the history
    thresholds must also be accepted by restore. The fallback may only engage
    when the full backup would no longer be restorable anyway."""
    from app.config import Settings
    s = Settings(_env_file=None)
    assert s.backup_history_expanded_max_bytes <= s.restore_expanded_max_bytes
    assert s.backup_history_compressed_max_bytes < s.backup_max_bytes <= s.restore_max_bytes
    # the expanded fallback must not be LOWER than the 1.5x-compressed budget
    # headroom the synthetic benchmark needs (~73k messages at 32 MiB)
    assert s.backup_history_expanded_max_bytes >= 32 * 1024 * 1024
    # a 60 MiB backup in 18 MiB parts stays inside the 8-part restore limit
    assert -(-s.backup_history_compressed_max_bytes // (18 * 1024 * 1024)) <= 8
