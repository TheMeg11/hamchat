"""Bounded encrypted logical backups, authenticated validation and atomic restore.
Legacy plain gzip archives can be imported by an authenticated owner.

The daily encrypted backup normally carries message history as well. When it
reaches its restore budget (compressed archive ~60 MiB or expanded JSON
32 MiB) the encrypted backup switches to ``scope="operational"`` and the
chats / anonymous messages are written to one readable ``.html.gz`` archive
(app/readable_archive.py) that is sent to the owner for archiving instead.
That readable archive is never restorable.
"""
from __future__ import annotations

import asyncio
import gzip
import json
import logging
import secrets
import tempfile
from datetime import timedelta
from typing import Any, Optional

from sqlalchemy import delete, select, text

from . import db, security, service
from .config import settings, RUNTIME
from .db import BackupRecord, session_scope, utcnow

log = logging.getLogger("kanar.backup")

PART_SIZE = 18 * 1024 * 1024  # retrievable via getFile (20 MiB download cap)

# Tables (in FK-safe export order) included in every backup.
# Operational inbox and browser sessions are not historical business data.
# Keep queued receipts through restore; never resurrect old authenticated sessions.
EXCLUDED_TABLES = {"update_inbox", "web_sessions", "login_challenges"}
BACKUP_TABLES = [t.name for t in db.Base.metadata.sorted_tables if t.name not in EXCLUDED_TABLES]
HISTORY_CONTENT_TABLES = {"chat_messages", "anon_messages"}
MODEL_BY_TABLE = {t.name: t for t in db.Base.metadata.sorted_tables}


class HistoryThresholdExceeded(Exception):
    """The full export approached its history size budget.

    Raised only when the exporter asked for the history guard; the caller
    then builds an operational backup and one readable history archive.
    """


async def _export(session, compressed=False, *, include_history=True,
                  history_guard=False) -> bytes:
    """Stream rows to a bounded spool, no all-table Python object graph.

    Gzip output is generated incrementally; AES-GCM is bounded by backup_max_bytes.
    Export fails explicitly rather than OOMing or silently omitting any rows.
    With ``history_guard`` the export aborts (HistoryThresholdExceeded) as soon
    as the compressed archive or expanded JSON approaches the configured
    history thresholds — whichever comes first.
    """
    import tempfile
    def encode(value):
        return json.dumps(value, ensure_ascii=False, separators=(",", ":"),
                          default=lambda x: x.isoformat()).encode()
    tables = [name for name in BACKUP_TABLES if include_history or name not in HISTORY_CONTENT_TABLES]
    counts = {}
    for name in tables:
        counts[name] = (await session.execute(select(func_count(MODEL_BY_TABLE[name].c[next(iter(MODEL_BY_TABLE[name].primary_key.columns)).name])))).scalar_one()
    manifest = {"format":"kanar-db-backup", "version":1, "schema_version":"1.0.0",
        "created_at":utcnow().isoformat(), "table_order":tables, "row_counts":counts,
        "scope": "full" if include_history else "operational",
        "excluded_history": [] if include_history else sorted(HISTORY_CONTENT_TABLES)}
    with tempfile.SpooledTemporaryFile(max_size=1024 * 1024) as spool:
        stream = gzip.GzipFile(fileobj=spool, mode="wb", compresslevel=6) if compressed else spool
        expanded = 0
        last_compressed_check = 0
        def write(chunk):
            nonlocal expanded, last_compressed_check
            expanded += len(chunk)
            if history_guard and expanded > settings.backup_history_expanded_max_bytes:
                raise HistoryThresholdExceeded(f"expanded={expanded}")
            if expanded > settings.restore_expanded_max_bytes:
                raise ValueError("BACKUP_EXPANDED_LIMIT")
            stream.write(chunk)
            if spool.tell() > settings.backup_max_bytes:
                raise ValueError("BACKUP_SIZE_LIMIT")
            # Gzip buffers compressed output; flush every ~512 KiB of JSON so
            # the compressed budget is measured on real bytes (flushing on
            # every row would hurt compression).
            if (history_guard and compressed
                    and expanded - last_compressed_check > 512 * 1024):
                last_compressed_check = expanded
                stream.flush()
                if spool.tell() > settings.backup_history_compressed_max_bytes:
                    raise HistoryThresholdExceeded(
                        f"expanded={expanded} compressed={spool.tell()}")
        try:
            write(b'{"manifest":' + encode(manifest) + b',"data":{')
            for ti, name in enumerate(tables):
                write((b"," if ti else b"") + encode(name) + b":[")
                result = await session.stream(select(MODEL_BY_TABLE[name]).execution_options(yield_per=250))
                first = True
                try:
                    async for rows in result.mappings().partitions(250):
                        # Only one batch of rows is live at once.
                        for row in rows:
                            data = dict(row)
                            if not include_history and name == "anon_threads":
                                data["last_text"] = None
                            write((b"" if first else b",") + encode(data))
                            first = False
                finally:
                    await result.close()
                write(b"]")
            write(b"}}")
        except BaseException:
            if compressed and not stream.closed:
                try:
                    stream.close()
                except Exception:
                    pass
            raise
        if compressed:
            stream.close()
        if spool.tell() > settings.backup_max_bytes:
            raise ValueError("BACKUP_SIZE_LIMIT")
        if history_guard:
            if expanded > settings.backup_history_expanded_max_bytes:
                raise HistoryThresholdExceeded(f"expanded={expanded}")
            if compressed and spool.tell() > settings.backup_history_compressed_max_bytes:
                raise HistoryThresholdExceeded(
                    f"expanded={expanded} compressed={spool.tell()}")
        spool.seek(0)
        return spool.read()


async def dump_database(session) -> bytes:
    return await _export(session)


def _coerce(table, row: dict) -> dict:
    """Parse ISO strings back into datetime columns.

    v2.13: columns that no longer exist in this version are skipped — an
    archive from an older/newer build used to abort the whole restore with
    «Unconsumed column names» (the panel then only said «rolled back»)."""
    import datetime as _dt
    out = {}
    for k, v in row.items():
        col = table.columns.get(k)
        if col is None:
            continue
        if v is not None and _is_dt(col.type):
            if isinstance(v, str):
                v = _dt.datetime.fromisoformat(v)
        out[k] = v
    return out


def _is_dt(type_) -> bool:
    import sqlalchemy as sa
    return isinstance(type_, (sa.DateTime, sa.types.DateTime))


def _selfref_columns(table) -> list[str]:
    """Columns whose FK points back at the SAME table (users.referred_by_id)."""
    return [fk.parent.name for fk in table.foreign_keys if fk.column.table is table]


async def _insert_rows(session, table, rows: list[dict]) -> None:
    """Insert rows with self-referential FK handling (v2.4.3).

    Real-Postgres incident 2026-11-15 05:27: users.referred_by_id -> users.id
    broke the bulk INSERT whenever a row referenced another row LATER in the
    file (FK checked immediately, no DEFERRABLE). Two-phase insert: first
    pass stores the self-ref columns as NULL, second pass UPDATEs the real
    values once every row of the table exists."""
    selfrefs = _selfref_columns(table)
    if not selfrefs or not rows:
        await session.execute(table.insert(), rows)
        return
    first = [{k: (None if k in selfrefs else v) for k, v in r.items()} for r in rows]
    await session.execute(table.insert(), first)
    from sqlalchemy import select as _sel
    pk = list(table.primary_key.columns)[0].name
    existing = {row[pk]: row for row in
                (await session.execute(_sel(table))).mappings().all()}
    for r in rows:
        key = r.get(pk)
        cur = existing.get(key)
        if cur is None or all(cur[c] == r.get(c) for c in selfrefs):
            continue
        await session.execute(
            table.update().where(table.c[pk] == key).values(
                **{c: r.get(c) for c in selfrefs}))


async def _restore_into(session, payload: dict) -> dict:
    """Wipe & load inside the caller's transaction; verify consistency.

    v2.4.3 fix: deletion MUST run in REVERSE dependency order (children
    before parents). The old manifest-order deletion started with `users`,
    so any current row still referencing a user (coin_transactions, chats,
    …) aborted the whole restore with a ForeignKeyViolationError on real
    Postgres (incident 2026-11-15 05:22) — the sqlite test suite never
    enforced FKs, which is why it slipped through. All metadata tables are
    wiped children-first (including tables absent from the archive), then
    rows load in manifest (parent-first) order."""
    order = payload.get("manifest", {}).get("table_order") or BACKUP_TABLES
    loaded: dict[str, int] = {}
    preserve_history = payload.get("manifest", {}).get("scope") == "operational"
    if preserve_history:
        # Transaction-local staging keeps arbitrarily large history on the DB,
        # not in Python RAM. Foreign keys are never disabled. If the restored
        # parents cannot support newer history, abort the entire replacement.
        for name in sorted(HISTORY_CONTENT_TABLES):
            await session.execute(text(f"DROP TABLE IF EXISTS keep_{name}"))
            await session.execute(text(f"CREATE TEMP TABLE keep_{name} AS SELECT * FROM {name}"))
        for name, query in (
            ("keep_chat_people", "SELECT id,user_a_id,user_b_id FROM chats WHERE id IN (SELECT chat_id FROM keep_chat_messages)"),
            ("keep_anon_people", "SELECT id,owner_id,sender_id FROM anon_threads WHERE id IN (SELECT thread_id FROM keep_anon_messages)"),
            ("keep_history_users", "SELECT id,platform,platform_user_id FROM users WHERE id IN (SELECT sender_id FROM keep_chat_messages UNION SELECT sender_id FROM keep_anon_messages UNION SELECT recipient_id FROM keep_anon_messages UNION SELECT user_a_id FROM chats WHERE id IN (SELECT chat_id FROM keep_chat_messages) UNION SELECT user_b_id FROM chats WHERE id IN (SELECT chat_id FROM keep_chat_messages))")):
            await session.execute(text(f"DROP TABLE IF EXISTS {name}"))
            await session.execute(text(f"CREATE TEMP TABLE {name} AS {query}"))
        await session.execute(text("DROP TABLE IF EXISTS keep_anon_text"))
        await session.execute(text("CREATE TEMP TABLE keep_anon_text AS SELECT id, last_text FROM anon_threads"))
    for table in reversed(db.Base.metadata.sorted_tables):
        if table.name == "update_inbox":
            continue
        await session.execute(delete(table))
    for tname in order:
        if tname in EXCLUDED_TABLES:
            continue
        table = MODEL_BY_TABLE.get(tname)
        if table is None:
            continue
        rows = payload.get("data", {}).get(tname, [])
        if rows:
            await _insert_rows(session, table, [_coerce(table, r) for r in rows])
        loaded[tname] = len(rows)
    if preserve_history:
        for saved, restored, identity in (
            ("keep_chat_people", "chats", ("user_a_id","user_b_id")),
            ("keep_anon_people", "anon_threads", ("owner_id","sender_id")),
            ("keep_history_users", "users", ("platform","platform_user_id"))):
            changed = " OR ".join(f"p.{c} != k.{c}" for c in identity)
            conflicts = await session.scalar(text(f"SELECT COUNT(*) FROM {saved} k LEFT JOIN {restored} p ON p.id=k.id WHERE p.id IS NULL OR {changed}"))
            if conflicts:
                raise ValueError("HISTORY_PARENT_CONFLICT: retained history refers to newer or different identities; restore cancelled without deleting history")
            await session.execute(text(f"DROP TABLE {saved}"))
        for name, parent, fk in (("chat_messages", "chats", "chat_id"),
                                  ("anon_messages", "anon_threads", "thread_id")):
            orphan = await session.scalar(text(f"SELECT COUNT(*) FROM keep_{name} m LEFT JOIN {parent} p ON p.id=m.{fk} WHERE p.id IS NULL"))
            sender_orphan = await session.scalar(text(f"SELECT COUNT(*) FROM keep_{name} m LEFT JOIN users u ON u.id=m.sender_id WHERE u.id IS NULL"))
            recipient_orphan = 0
            if name == "anon_messages":
                recipient_orphan = await session.scalar(text("SELECT COUNT(*) FROM keep_anon_messages m LEFT JOIN users u ON u.id=m.recipient_id WHERE u.id IS NULL"))
            if orphan or sender_orphan or recipient_orphan:
                raise ValueError("HISTORY_PARENT_CONFLICT: this backup predates retained history; no data changed. Restore to a separate empty database or use a newer operational backup.")
            columns = ", ".join(c.name for c in MODEL_BY_TABLE[name].columns)
            await session.execute(text(f"INSERT INTO {name} ({columns}) SELECT {columns} FROM keep_{name}"))
            await session.execute(text(f"DROP TABLE keep_{name}"))
        await session.execute(text("UPDATE anon_threads SET last_text=(SELECT last_text FROM keep_anon_text WHERE keep_anon_text.id=anon_threads.id) WHERE id IN (SELECT id FROM keep_anon_text)"))
        await session.execute(text("DROP TABLE keep_anon_text"))
        await session.execute(text("UPDATE chats SET message_count=(SELECT COUNT(*) FROM chat_messages m WHERE m.chat_id=chats.id) WHERE message_count < (SELECT COUNT(*) FROM chat_messages m WHERE m.chat_id=chats.id)"))
    # v2.4.3: rows are inserted with their EXPLICIT ids, which does NOT
    # advance the Postgres identity sequences — the first write after the
    # restore then collides with a restored id (UniqueViolationError on
    # security_events at the very next panel login, incident 05:36; and
    # processed_updates would make the dedup guard swallow EVERY update).
    # Re-sync every autoincrement sequence to MAX(id) after the load.
    if session.bind is not None and session.bind.dialect.name == "postgresql":
        from sqlalchemy import text as _text
        for table in db.Base.metadata.sorted_tables:
            pk = list(table.primary_key.columns)[0].name
            seq = (await session.execute(_text(
                "SELECT pg_get_serial_sequence(:t, :c)"),
                {"t": table.name, "c": pk})).scalar()
            if not seq:
                continue
            mx = (await session.execute(_text(
                f"SELECT COALESCE(MAX({pk}), 0) FROM {table.name}"))).scalar() or 0
            if mx > 0:
                await session.execute(_text(f"SELECT setval('{seq}', {mx}, true)"))
            else:
                await session.execute(_text(f"SELECT setval('{seq}', 1, false)"))
    # ---- consistency checks ----
    problems = []
    users = {u["id"]: u for u in payload.get("data", {}).get("users", [])}
    for txn in payload.get("data", {}).get("coin_transactions", []):
        if txn.get("user_id") not in users:
            problems.append(f"orphan coin txn {txn.get('id')}")
    for chat in payload.get("data", {}).get("chats", []):
        if chat.get("user_a_id") not in users or chat.get("user_b_id") not in users:
            problems.append(f"orphan chat {chat.get('id')}")
    if problems:
        raise ValueError("CONSISTENCY_CHECK_FAILED: " + "; ".join(problems[:5]))
    return {"tables": len(loaded), "rows": sum(loaded.values())}


async def _create_backup(session, trigger: str, created_by: str, *,
                          include_history: bool,
                          history_guard: bool) -> tuple[BackupRecord, bytes, bool]:
    """Build the encrypted archive; returns (record, blob, history_included).

    With ``history_guard`` a full export that crosses the history size
    thresholds is abandoned and rebuilt as an operational backup (no message
    bodies) — the caller then writes the readable archive.
    """
    if not settings.backup_password or len(settings.backup_password) < 16:
        raise ValueError("BACKUP_PASSWORD must contain at least 16 characters")
    stamp = utcnow().strftime("%Y%m%d_%H%M%S")
    rec = BackupRecord(id=f"BKP-{stamp}-{secrets.token_hex(3)}",
        filename=f"hamchat_db_{stamp}.json.gz.enc", trigger=trigger,
        schema_version="1.0.0", created_by=created_by)
    if session.bind.dialect.name == "postgresql" and not session.in_transaction():
        await session.execute(text("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ"))
    included = include_history
    comp = None
    if include_history:
        try:
            comp = await _export(session, compressed=True, include_history=True,
                                 history_guard=history_guard)
        except HistoryThresholdExceeded as exc:
            if not history_guard:
                raise
            log.info("backup history crossed threshold (%s); "
                     "building operational backup + readable archive", exc)
            included = False
            comp = None
    if comp is None:
        comp = await _export(session, compressed=True, include_history=False)
    blob, checksum = await asyncio.to_thread(security.encrypt_backup, comp, settings.backup_password)
    rec.encrypted, rec.cipher = True, "AES-256-GCM / scrypt"
    rec.size_bytes, rec.sha256 = len(blob), checksum
    session.add(rec)
    return rec, blob, included


async def create_backup(session, trigger: str, created_by: str = "system", *,
                        include_history: bool | None = None,
                        history_guard: bool | None = None) -> tuple[BackupRecord, bytes]:
    """Encrypted backup; full (with messages) unless ``include_history=False``.

    Default is a full backup with the history threshold guard: if message
    history does not fit the budget, an operational backup is built instead so
    the backup ALWAYS succeeds and stays restorable.
    """
    if include_history is None:
        include_history = True
    if history_guard is None:
        history_guard = include_history
    rec, blob, _included = await _create_backup(
        session, trigger, created_by, include_history=include_history,
        history_guard=history_guard)
    return rec, blob


async def deliver_backup(bot, rec: BackupRecord, blob: bytes, owner_id: int) -> bool:
    """Send the backup to the owner via the PRODUCT bot, chunked if needed.

    New files are AES-GCM encrypted. Keys are never placed in captions."""
    from .platform import PlatformError
    try:
        parts = (blob[i:i + PART_SIZE] for i in range(0, len(blob), PART_SIZE))
        sent_ids = []
        total = max(1, (len(blob) + PART_SIZE - 1) // PART_SIZE)
        for idx, part in enumerate(parts, 1):
            suffix = f".part{idx:02d}of{total:02d}" if total > 1 else ""
            fname = rec.filename + suffix
            msg = await bot.call("sendDocument", {
                "chat_id": owner_id, "caption": (
                    f"📦 پشتیبان پایگاه‌داده هم‌چت\nشناسه: <code>{rec.id}</code>\n"
                    f"حجم: {rec.size_bytes / 1e6:.2f} MB | SHA-256: <code>{rec.sha256[:16]}…</code>\n"
                    f"بخش {idx} از {total}\n"
                    "🔒 رمزگذاری‌شده با AES-256-GCM؛ کلید را جداگانه و امن نگهداری کنید."
                    + ("\n(برای بازیابی، همه بخش‌ها را به ترتیب فوروارد کن)" if total > 1 else "")
                    + "\n↩️ برای بازگردانی، همین فایل را با همین کپشن به ربات فوروارد کن."),
                "parse_mode": "HTML",
            }, files={"document": (fname, part)})
            doc = (msg or {}).get("document") or {}
            sent_ids.append((msg.get("message_id"), doc.get("file_id"), len(part)))
        rec.delivery_status = "delivered"
        rec.delivery_target = f"Telegram product bot -> {owner_id}"
        # v2.13: the file_id of every part lets the panel restore straight
        # from «server history» (the server downloads the parts itself).
        rec.parts = [{"index": i + 1, "message_id": mid, "file_id": fid, "size": size}
                     for i, (mid, fid, size) in enumerate(sent_ids)]
        return True
    except PlatformError as exc:
        log.error("backup delivery failed: %s", exc)
        rec.delivery_status = "failed"
        rec.error_message = f"delivery failed: {exc}"
        return False


async def _backup_with_optional_readable(session, trigger: str, created_by: str,
                                          directory) -> tuple[BackupRecord, bytes, Optional[tuple]]:
    """Build the encrypted backup; when message history crosses the size
    threshold, also export ONE readable archive into ``directory``.

    Returns ``(record, blob, readable)`` where ``readable`` is ``None`` or
    ``(parts, manifest)`` from app/readable_archive.py. Both files come from
    the SAME repeatable-read snapshot.
    """
    rec, blob, included = await _create_backup(
        session, trigger, created_by, include_history=True, history_guard=True)
    readable = None
    if not included:
        from . import readable_archive
        parts, manifest = await readable_archive.export_parts(session, directory)
        readable = (parts, manifest)
    return rec, blob, readable


async def deliver_readable(bot, parts: list[dict], manifest: dict, owner_id: int,
                           *, trigger: str, created_by: str = "system"
                           ) -> tuple[bool, BackupRecord, str]:
    """Send the readable archive to the owner's PV; record it as archived."""
    from . import readable_archive
    from .platform import PlatformError
    stamp = utcnow().strftime("%Y%m%d_%H%M%S")
    rec = BackupRecord(
        id=f"RDA-{stamp}-{secrets.token_hex(3)}",
        filename=parts[0].get("filename", "hamchat_history.html.gz"),
        trigger=("readable_" + trigger)[:32], status="archived",
        encrypted=False, cipher="none",
        schema_version=readable_archive.SCHEMA_VERSION, created_by=created_by,
        size_bytes=manifest.get("sizeBytes", 0), sha256=manifest.get("sha256", ""))
    try:
        rec.parts = await readable_archive.deliver(bot, owner_id, parts, manifest)
        rec.delivery_status = "delivered"
        rec.delivery_target = f"Telegram product bot -> {owner_id}"
        return True, rec, ""
    except PlatformError as exc:
        log.error("readable history archive delivery failed: %s", exc)
        rec.status = "failed"
        rec.delivery_status = "failed"
        rec.error_message = f"delivery failed: {exc}"
        return False, rec, str(exc)


async def run_backup_job(bot, trigger: str, created_by: str = "system") -> Optional[BackupRecord]:
    if RUNTIME.get("backup_in_progress") or RUNTIME.get("restore_in_progress"):
        return None
    RUNTIME["backup_in_progress"] = True
    lock_conn = None
    try:
        if db.get_engine().dialect.name == "postgresql":
            lock_conn = await db.get_engine().connect()
            locked = (await lock_conn.execute(text("SELECT pg_try_advisory_lock(71389201)"))).scalar_one()
            if not locked:
                await lock_conn.close()
                lock_conn = None
                return None
        readable_record = None
        readable_ok, readable_error = True, ""
        with tempfile.TemporaryDirectory(prefix="hamchat-backup-") as directory:
            async with session_scope() as session:
                rec, blob, readable = await _backup_with_optional_readable(
                    session, trigger, created_by, directory)
            ok = await deliver_backup(bot, rec, blob, settings.backup_owner_telegram_id)
            if readable is not None:
                parts, manifest = readable
                readable_ok, readable_record, readable_error = await deliver_readable(
                    bot, parts, manifest, settings.backup_owner_telegram_id,
                    trigger=trigger, created_by=created_by)
        if not readable_ok and not rec.error_message:
            rec.error_message = f"ارسال آرشیو خوانای تاریخچه ناموفق بود: {readable_error}"[:1000]
        async with session_scope() as session:
            rec = await session.merge(rec)
            if readable_record is not None:
                session.add(readable_record)
            if not ok:
                await service.notify(session, "خطای ارسال پشتیبان",
                                     f"پشتیبان {rec.id} ساخته شد اما ارسال ناموفق بود.",
                                     "critical", "/backups")
            if not readable_ok:
                await service.notify(session, "خطای ارسال آرشیو خوانای تاریخچه",
                                     f"آرشیو خوانای گفتگوها ارسال نشد: {readable_error}"[:500],
                                     "critical", "/backups")
            # retention of backup records (files live in Telegram chat)
            cfg = await service.get_setting(session, "backup")
            cutoff = utcnow() - timedelta(days=cfg.get("retentionDays", 90))
            keep_ids = [rec.id] + ([readable_record.id] if readable_record else [])
            old = await session.execute(select(BackupRecord).where(
                BackupRecord.created_at < cutoff, BackupRecord.id.not_in(keep_ids)))
            for r in old.scalars():
                await session.delete(r)
            today = service.tehran_day()
            if ok:
                cfg["lastRunDate"] = today
            await service.set_setting(session, "backup", cfg)
            # Transient marker for the scheduler's owner alert (not persisted).
            rec.readable_failed = not readable_ok
            return rec
    finally:
        RUNTIME["backup_in_progress"] = False
        if lock_conn is not None:
            try:
                await lock_conn.execute(text("SELECT pg_advisory_unlock(71389201)"))
            finally:
                await lock_conn.close()


# ---------------------------------------------------------------- restore ----
GZIP_MAGIC = b"\x1f\x8b"


def _looks_like_html(raw: bytes) -> bool:
    return raw.lstrip()[:32].lower().startswith(b"<!doctype html>")


def _decode_json(comp):
    import io
    with gzip.GzipFile(fileobj=io.BytesIO(comp)) as gz:
        raw = gz.read(settings.restore_expanded_max_bytes + 1)
    if len(raw) > settings.restore_expanded_max_bytes:
        raise ValueError("EXPANDED_SIZE_LIMIT")
    if _looks_like_html(raw):
        # A readable history archive (.html.gz) is archive-only by design.
        raise ValueError("READABLE_NOT_RESTORABLE")
    payload = json.loads(raw)
    if not isinstance(payload, dict) or not isinstance(payload.get("data"), dict):
        raise ValueError("BAD_MANIFEST")
    return payload


def _load_payload(blob: bytes, password: str) -> tuple[dict, bool]:
    """Auto-detect the archive format and return (payload, encrypted).

    Raises ValueError with a user-safe message on any failure.
    """
    if len(blob) > settings.restore_max_bytes:
        raise ValueError("ARCHIVE_SIZE_LIMIT")
    if _looks_like_html(blob):
        raise ValueError("READABLE_NOT_RESTORABLE")
    if blob[:5] == security.BACKUP_MAGIC:
        if not password:
            raise ValueError("ENCRYPTED_NO_PASSWORD")
        try:
            comp = security.decrypt_backup(blob, password)
        except ValueError as exc:
            raise ValueError(f"AUTH_FAILED: {exc}") from exc
        return _decode_json(comp), True
    if blob[:2] == GZIP_MAGIC:
        return _decode_json(blob), False
    raise ValueError("BAD_FORMAT: not a kanar backup archive")


def validate_blob(blob: bytes, expected_sha256: str = "", password: str = "") -> dict:
    """Manifest/format/checksum/encryption validation without touching the DB.

    Auto-detects AES-encrypted archives and legacy plaintext gzip."""
    result: dict[str, Any] = {"valid": False, "encrypted": True, "warnings": [],
                              "sha256": security.sha256_hex(blob), "checksumMatch": None,
                              "schemaVersion": "", "currentSchemaVersion": "1.0.0",
                              "compatible": False, "sizeMb": round(len(blob) / 1e6, 2)}
    if expected_sha256:
        result["checksumMatch"] = (expected_sha256 == result["sha256"])
    if blob[:5] == security.BACKUP_MAGIC:
        result["encrypted"] = True
        if not password:
            result["warnings"].append("این فایل رمزنگاری‌شده است؛ رمز بازیابی لازم است "
                                      "(کلید BACKUP_PASSWORD زمان تهیه پشتیبان لازم است).")
            return result
    elif blob[:2] == GZIP_MAGIC or blob.lstrip().startswith(b"<!doctype html>"):
        result["encrypted"] = False
    else:
        result["warnings"].append("فرمت آرشیو ناشناخته است (نه gzip و نه KNRB1).")
        return result
    try:
        payload, _ = _load_payload(blob, password)
    except ValueError as exc:
        code = str(exc).split(":")[0]
        if code == "READABLE_NOT_RESTORABLE":
            result["warnings"].append(
                "این فایل آرشیو خوانای تاریخچه (HTML) است و قابل بازیابی نیست؛ بازیابی پایگاه\u200cداده "
                "فقط از فایل پشتیبان رمزنگاری\u200cشده (.json.gz.enc) انجام می\u200cشود.")
        else:
            result["warnings"].append(f"باز کردن آرشیو ناموفق بود: {exc}")
        return result
    except Exception:
        result["warnings"].append("محتوای آرشیو معتبر نیست.")
        return result
    manifest = payload.get("manifest", {})
    if manifest.get("format") != "kanar-db-backup":
        result["warnings"].append("فرمت آرشیو ناشناخته است.")
        return result
    if manifest.get("scope") == "operational":
        result["warnings"].append(
            "این بکاپ عملیاتی فاقد محتوای پیام\u200cهاست (حجم تاریخچه از سقف گذشته و پیام\u200cها در "
            "آرشیو خوانای HTML ارسال شده\u200cاند). تاریخچه موجود در پایگاه\u200cداده حفظ می\u200cشود؛ "
            "تعارض والدها باعث لغو کامل بازیابی خواهد شد.")
    result["schemaVersion"] = str(manifest.get("schema_version", "?"))
    result["compatible"] = result["schemaVersion"] == result["currentSchemaVersion"]
    if not result["compatible"]:
        result["warnings"].append("نسخه اسکیمای آرشیو با نسخه فعلی متفاوت است.")
    result["valid"] = result["compatible"] and result["checksumMatch"] is not False
    result["warnings"].append("تمامی نشست‌های فعال در طول بازیابی قطع می‌شوند.")
    result["warnings"].append("پیش از شروع، یک اسنپ‌شات اضطراری برای بازگشت ایجاد می‌شود.")
    return result


async def execute_restore(blob: bytes, password: str = "") -> dict:
    if RUNTIME.get("restore_in_progress") or RUNTIME.get("backup_in_progress"):
        raise ValueError("RESTORE_BUSY")
    RUNTIME["restore_in_progress"] = True
    lock_conn = None
    t0 = asyncio.get_running_loop().time()
    try:
        if db.get_engine().dialect.name == "postgresql":
            lock_conn = await db.get_engine().connect()
            if not (await lock_conn.execute(text("SELECT pg_try_advisory_lock(71389201)"))).scalar_one():
                raise ValueError("RESTORE_BUSY")
        # Drain in-flight domain updates; the calling bot update is excluded.
        from .inbox import active_update
        own = int(active_update.get())
        for _ in range(100):
            if RUNTIME.get("inbox_active", 0) <= own and RUNTIME.get("admin_writes", 0) <= 1:
                break
            await asyncio.sleep(.1)
        else:
            raise ValueError("RESTORE_DRAIN_TIMEOUT")
        payload, _ = await asyncio.to_thread(_load_payload, blob, password)
        if payload.get("manifest", {}).get("schema_version") != "1.0.0":
            raise ValueError("INCOMPATIBLE_SCHEMA")
        async with session_scope() as s:
            rec, snapshot = await create_backup(s, "restore_rb", "system")
            emergency_id = rec.id
        bot = RUNTIME.get("adapter_telegram")
        if bot:
            if not await deliver_backup(bot, rec, snapshot, settings.backup_owner_telegram_id):
                raise ValueError("ROLLBACK_SNAPSHOT_DELIVERY_FAILED")
        elif settings.production:
            raise ValueError("ROLLBACK_SNAPSHOT_DELIVERY_UNAVAILABLE")
        snapshot_record = {column.name:getattr(rec,column.name) for column in db.BackupRecord.__table__.columns}
        del snapshot
        # Replacement is ONE transaction. Any failure rolls back the original DB.
        try:
            async with session_scope() as s:
                stats = await _restore_into(s, payload)
                cfg = await service.get_setting(s, "app")
                cfg["maintenanceMode"] = False
                await service.set_setting(s, "app", cfg)
                # No archived browser session/challenge is ever reactivated.
                await s.execute(delete(db.WebSession))
                await s.execute(delete(db.LoginChallenge))
                snapshot_record["delivery_status"] = rec.delivery_status if bot else "local"
                await s.merge(BackupRecord(**snapshot_record))
            service.invalidate_cache()
            return {"status":"succeeded", "rollbackSnapshotId":emergency_id,
                "maintenanceEnabled":False, "durationSec":round(asyncio.get_running_loop().time()-t0, 1),
                "message":f"بازیابی کامل شد: {stats['tables']} جدول، {stats['rows']} ردیف. برای امنیت دوباره وارد شوید."}
        except Exception:
            log.exception("restore transaction rolled back; original data retained")
            return {"status":"rolled_back", "rollbackSnapshotId":emergency_id,
                "maintenanceEnabled":False, "durationSec":round(asyncio.get_running_loop().time()-t0, 1),
                "message":"بازیابی ناموفق بود؛ تراکنش لغو شد و داده‌های قبلی حفظ شدند."}
    finally:
        RUNTIME["restore_in_progress"] = False
        if lock_conn is not None:
            try:
                await lock_conn.execute(text("SELECT pg_advisory_unlock(71389201)"))
            finally:
                await lock_conn.close()


async def fetch_record_blob(bot, rec: BackupRecord) -> bytes:
    """v2.13: download a delivered backup back from Telegram by the stored
    file_ids, re-join the parts and verify the recorded SHA-256."""
    if rec.schema_version in ("history-html-v1", "readable-v1"):
        raise ValueError("READABLE_NOT_RESTORABLE")
    parts = sorted(rec.parts or [], key=lambda p: p.get("index", 0))
    if not parts or not all(isinstance(p.get("file_id"), str) and p["file_id"] for p in parts):
        raise ValueError("NO_REMOTE_FILE")
    if bot is None:
        raise ValueError("BOT_UNAVAILABLE")
    buf = bytearray()
    for p in parts:
        chunk = await bot.download_file(p["file_id"], 20 * 1024 * 1024)
        buf.extend(chunk)
        if len(buf) > settings.restore_max_bytes:
            raise ValueError("ARCHIVE_SIZE_LIMIT")
    blob = bytes(buf)
    if rec.sha256 and security.sha256_hex(blob) != rec.sha256:
        raise ValueError("CHECKSUM_MISMATCH")
    return blob


def part_order(name: str) -> tuple:
    """Sort key for uploaded parts: «….enc.part02of03» → (2, name)."""
    import re as _re
    m = _re.search(r"part(\d+)of(\d+)$", name or "")
    return (int(m.group(1)) if m else 0, name or "")


def func_count(col):
    from sqlalchemy import func
    return func.count(col)


async def reassemble_parts(blobs: list[bytes], manifest_hint: str = "") -> bytes:
    if len(blobs) == 1:
        return blobs[0]
    return b"".join(blobs)
