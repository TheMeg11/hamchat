"""Unencrypted, inert HTML history archives with bounded independent parts.

Readable offline, with the panel CSS embedded (no CDN, JS, remote assets).
Every row also has inert application/json recovery data, escaped against XSS.
A completed manifest/watermark is persisted ONLY after all parts are delivered.
"""

from __future__ import annotations
import asyncio
import hashlib
import html
import json
import logging
import secrets
import tempfile
from datetime import datetime, timedelta
from pathlib import Path
from sqlalchemy import select, func, text
from . import db, service
from .config import RUNTIME, settings

log = logging.getLogger("kanar.history_archive")
TABLES = ("users", "chats", "anon_threads", "chat_messages", "anon_messages")
# Minimal identity dependencies allow recovering messages written after the
# operational snapshot. Never archive/recover wallets, secrets or privileges.
USER_COLUMNS = (
    "id",
    "platform",
    "platform_user_id",
    "public_id",
    "display_name",
    "age",
    "gender",
    "registered_at",
)
MESSAGES = ("chat_messages", "anon_messages")
PART_BYTES = 8 * 1024 * 1024
FORMAT = "hamchat-history-html-v1"


def json_text(value):
    # Prevent </script>, HTML comments and separators from breaking out.
    return (
        json.dumps(
            value,
            ensure_ascii=False,
            default=lambda x: x.isoformat(),
            separators=(",", ":"),
        )
        .replace("<", "\\u003c")
        .replace(">", "\\u003e")
        .replace("&", "\\u0026")
    )


def script(kind, value):
    return (
        f'<script type="application/json" class="{kind}">{json_text(value)}</script>\n'
    )


def header(title):
    css_path = Path(__file__).resolve().parent.parent / "webadmin" / "panel.css"
    css = css_path.read_text() if css_path.exists() else ""
    return (
        '<!doctype html><html lang="fa" dir="rtl"><head><meta charset="utf-8">'
        '<meta name="viewport" content="width=device-width,initial-scale=1">'
        "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'; img-src data:; script-src 'none'\">"
        f"<title>{html.escape(title)}</title><style>{css}</style>"
        "<style>body{margin:0;background:#12141c;color:#e7eaf3;font:14px Tahoma,sans-serif;padding:24px}"
        "main{max-width:1100px;margin:auto}.archive-message{background:#1e2230;border:1px solid #2a3042;border-radius:16px;padding:16px;margin:12px 0}"
        ".archive-meta{color:#949db3;font-size:12px;overflow-wrap:anywhere}pre{white-space:pre-wrap;overflow-wrap:anywhere}h1{font-size:24px;color:#aeb8ff}"
        "details{margin:8px 0}summary{cursor:pointer}code{direction:ltr;unicode-bidi:embed}</style></head><body><main>"
        f'<h1>💬 {html.escape(title)}</h1><p class="archive-meta">نسخه محرمانه سوپرادمین · بدون رمزنگاری · رسانه‌ها فقط شناسه فایل‌اند · زمان‌ها UTC</p>'
    )


def render_row(table, row):
    data = dict(row)
    recovery = script("history-row", {"table": table, "row": data})
    if table == "users":
        return recovery + (
            '<details class="archive-message"><summary>👤 '
            + html.escape(str(data.get("display_name") or ""))
            + " · #"
            + str(data["id"])
            + '</summary><p class="archive-meta">'
            + html.escape(str(data.get("platform")))
            + " · "
            + html.escape(str(data.get("public_id")))
            + "</p></details>"
        )
    if table not in MESSAGES:
        return recovery
    e = lambda x: html.escape(str(x or ""))
    title = "پیام ناشناس" if table == "anon_messages" else "پیام گفتگو"
    return (
        recovery + f'<article class="archive-message"><h2>{title} #{e(data["id"])}</h2>'
        f'<p class="archive-meta">گفتگو/رشته: {e(data.get("chat_id") or data.get("thread_id"))} · '
        f'فرستنده داخلی: {e(data.get("sender_id"))} · گیرنده داخلی: {e(data.get("recipient_id"))} · '
        f'{e(data.get("created_at"))} · {e(data.get("msg_type"))}</p>'
        f'<pre>{e(data.get("text"))}</pre>'
        + (
            f'<p class="archive-meta">شناسه رسانه: <code>{e(data["media_file_id"])}</code></p>'
            if data.get("media_file_id")
            else ""
        )
        + "</article>\n"
    )


async def export_parts(
    session, directory, *, full=True, watermarks=None, overlap_since=None
):
    """One consistent snapshot, server-side cursors, files bounded per part."""
    if session.bind.dialect.name == "postgresql":
        await session.execute(text("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ"))
    watermarks = watermarks or {}
    upper, counts = {}, {}
    for name in TABLES:
        table = db.Base.metadata.tables[name]
        upper[name] = int(
            await session.scalar(select(func.coalesce(func.max(table.c.id), 0))) or 0
        )
        q = select(func.count()).select_from(table).where(table.c.id <= upper[name])
        if not full and name in MESSAGES:
            from sqlalchemy import or_

            q = q.where(
                or_(
                    table.c.id > int(watermarks.get(name, 0)),
                    table.c.created_at >= overlap_since,
                )
                if overlap_since
                else table.c.id > int(watermarks.get(name, 0))
            )
        counts[name] = int(await session.scalar(q) or 0)
    archive_id = (
        db.utcnow().strftime("%Y%m%d_%H%M%S") + "-" + secrets.token_hex(3)
    )
    common = {
        "format": FORMAT,
        "archiveId": archive_id,
        "mode": "full" if full else "incremental",
        "createdAt": db.utcnow().isoformat(),
        "fromWatermarks": watermarks,
        "watermarks": upper,
        "totalCounts": counts,
        "mediaBytesIncluded": False,
        "overlapSince": overlap_since.isoformat() if overlap_since else None,
    }
    parts, out, size, part_counts = [], None, 0, {}

    def begin():
        nonlocal out, size, part_counts
        out = open(
            Path(directory) / f"history-{archive_id}-{len(parts)+1:03d}.html", "wb"
        )
        prefix = header("آرشیو تاریخچه هم‌چت")
        out.write(prefix.encode())
        size = len(prefix.encode())
        part_counts = {k: 0 for k in TABLES}

    def finish():
        nonlocal out
        manifest = {**common, "part": len(parts) + 1, "counts": dict(part_counts)}
        messages = sum(part_counts[k] for k in MESSAGES)
        out.write(
            (
                f'<footer class="archive-message">📊 این فایل: {messages} پیام · '
                f'{part_counts["chat_messages"]} پیام چت · {part_counts["anon_messages"]} پیام ناشناس · '
                f'{part_counts["chats"]} رکورد گفتگو · {part_counts["anon_threads"]} رشته ناشناس</footer>'
                + script("history-manifest", manifest)
            ).encode()
        )
        path = Path(out.name)
        out.close()
        out = None
        parts.append(
            {
                "path": path,
                "counts": dict(part_counts),
                "messages": messages,
                "sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
            }
        )

    begin()
    try:
        for name in TABLES:
            table = db.Base.metadata.tables[name]
            columns = [table.c[c] for c in USER_COLUMNS] if name == "users" else [table]
            q = select(*columns).where(table.c.id <= upper[name]).order_by(table.c.id)
            if not full and name in MESSAGES:
                from sqlalchemy import or_

                q = q.where(
                    or_(
                        table.c.id > int(watermarks.get(name, 0)),
                        table.c.created_at >= overlap_since,
                    )
                    if overlap_since
                    else table.c.id > int(watermarks.get(name, 0))
                )
            result = await session.stream(q.execution_options(yield_per=250))
            try:
                async for batch in result.mappings().partitions(250):
                    for row in batch:
                        chunk = render_row(name, row).encode()
                        if size + len(chunk) > PART_BYTES and sum(part_counts.values()):
                            finish()
                            begin()
                        if len(chunk) > PART_BYTES:
                            raise ValueError("HISTORY_ROW_TOO_LARGE")
                        out.write(chunk)
                        size += len(chunk)
                        part_counts[name] += 1
            finally:
                await result.close()
        finish()
    finally:
        if out:
            out.close()
    for part in parts:
        with part["path"].open("ab") as output:
            output.write(
                (
                    script("history-completion", {"parts": len(parts)})
                    + "</main></body></html>"
                ).encode()
            )
        part["sha256"] = hashlib.sha256(part["path"].read_bytes()).hexdigest()
    return parts, common


async def run_job(bot, *, full=None, trigger="scheduled", force=False):
    """Cross-worker lock shared with primary backups/restores; retry-safe IDs."""
    if (
        RUNTIME.get("history_backup_in_progress")
        or RUNTIME.get("backup_in_progress")
        or RUNTIME.get("restore_in_progress")
    ):
        return False
    if not bot or not settings.backup_owner_telegram_id:
        return False
    RUNTIME["history_backup_in_progress"] = True
    lock = None
    rec = None
    try:
        if db.get_engine().dialect.name == "postgresql":
            lock = await db.get_engine().connect()
            if not await lock.scalar(text("SELECT pg_try_advisory_lock(71389201)")):
                return False
        async with db.session_scope() as s:
            cfg = await service.get_setting(s, "history_backup")
        now = db.utcnow()
        last_full = (
            datetime.fromisoformat(cfg["lastFullAt"]) if cfg.get("lastFullAt") else None
        )
        if full is None:
            full = not last_full or now - last_full >= timedelta(days=10)
        if not force and not full and cfg.get("lastSuccessDay") == service.tehran_day():
            return True
        rec = db.BackupRecord(
            id="HST-" + now.strftime("%Y%m%d%H%M%S") + secrets.token_hex(4),
            filename="history-" + now.strftime("%Y%m%d%H%M%S") + ".html",
            trigger="history_" + trigger[:24],
            encrypted=False,
            cipher="none",
            schema_version="history-html-v1",
            created_by="system",
        )
        with tempfile.TemporaryDirectory(prefix="hamchat-history-") as directory:
            async with db.session_scope() as s:
                parts, manifest = await export_parts(
                    s,
                    directory,
                    full=full,
                    watermarks=cfg.get("watermarks"),
                    overlap_since=(
                        (
                            datetime.fromisoformat(cfg["lastSuccessAt"])
                            - timedelta(hours=48)
                        )
                        if cfg.get("lastSuccessAt")
                        else None
                    ),
                )
            rec.filename = parts[0]["path"].name
            rec.size_bytes = sum(x["path"].stat().st_size for x in parts)
            rec.sha256 = hashlib.sha256(
                "".join(p["sha256"] for p in parts).encode()
            ).hexdigest()
            rec.parts = []
            for i, part in enumerate(parts, 1):
                caption = (
                    f'🗂 آرشیو تاریخچه هم‌چت — {"کامل" if full else "تغییرات روزانه"}\n'
                    f'شناسه: {manifest["archiveId"]} | بخش {i}/{len(parts)}\n'
                    f'📊 این فایل: {part["messages"]} پیام\n'
                    f'💬 پیام چت: {part["counts"]["chat_messages"]} | 💌 ناشناس: {part["counts"]["anon_messages"]}\n'
                    f'گفتگو: {part["counts"]["chats"]} | رشته ناشناس: {part["counts"]["anon_threads"]}\n'
                    f'حجم: {part["path"].stat().st_size:,} بایت\n'
                    f'SHA-256: {part["sha256"]}\n'
                    "🔓 بدون رمز؛ محرمانه. فقط متن و شناسه رسانه. برای بازیابی همه بخش‌ها را نگه دارید."
                )
                response = await bot.call(
                    "sendDocument",
                    {"chat_id": settings.backup_owner_telegram_id, "caption": caption},
                    files={
                        "document": (
                            part["path"].name,
                            part["path"].read_bytes(),
                            "text/html",
                        )
                    },
                )
                rec.parts.append(
                    {
                        "index": i,
                        "message_id": response.get("message_id"),
                        "file_id": (response.get("document") or {}).get("file_id"),
                        "size": part["path"].stat().st_size,
                        "sha256": part["sha256"],
                        "messages": part["messages"],
                    }
                )
            # Final receipt disambiguates partial deliveries after interruption.
            await bot.send_message(
                settings.backup_owner_telegram_id,
                f'✅ آرشیو {manifest["archiveId"]} کامل ارسال شد؛ {len(parts)} فایل، '
                f'{sum(manifest["totalCounts"][k] for k in MESSAGES)} پیام. '
                "این آرشیو جای بکاپ عملیاتی را نمی‌گیرد.",
            )
            rec.delivery_status = "delivered"
            rec.delivery_target = f"Telegram owner {settings.backup_owner_telegram_id}"
            cfg.update(
                watermarks=manifest["watermarks"],
                lastSuccessDay=service.tehran_day(),
                lastSuccessAt=now.isoformat(),
                lastError="",
            )
            if full:
                cfg["lastFullAt"] = now.isoformat()
            async with db.session_scope() as s:
                s.add(rec)
                await service.set_setting(s, "history_backup", cfg)
        return True
    except asyncio.CancelledError:
        raise
    except Exception as exc:
        log.exception("history archive failed")
        async with db.session_scope() as s:
            if rec:
                rec.status = "failed"
                rec.delivery_status = "failed"
                rec.error_message = str(exc)[:1000]
                s.add(rec)
            cfg = await service.get_setting(s, "history_backup")
            cfg["lastError"] = str(exc)[:1000]
            await service.set_setting(s, "history_backup", cfg)
            await service.notify(
                s, "خطای آرشیو تاریخچه", str(exc)[:500], "critical", "/backups"
            )
        return False
    finally:
        RUNTIME["history_backup_in_progress"] = False
        if lock:
            try:
                await lock.execute(text("SELECT pg_advisory_unlock(71389201)"))
            finally:
                await lock.close()


async def maybe_archive(bot):
    cfg = None
    async with db.session_scope() as s:
        cfg = await service.get_setting(s, "backup")
    if not cfg.get("autoBackupEnabled", True):
        return
    now = service.tehran_now()
    hh, mm = (cfg.get("scheduleTimeTehran") or "03:00").split(":")
    if (now.hour, now.minute) < (int(hh), int(mm)):
        return
    clock = asyncio.get_running_loop().time()
    if clock - RUNTIME.get("history_last_attempt", -3600) < 300:
        return
    RUNTIME["history_last_attempt"] = clock
    await run_job(bot)


def decode_archive(blob):
    """Parse inert recovery records, never execute HTML or trust its UI text."""
    from html.parser import HTMLParser

    if len(blob) > settings.restore_max_bytes:
        raise ValueError("ARCHIVE_SIZE_LIMIT")

    class Parser(HTMLParser):
        def __init__(self):
            super().__init__(convert_charrefs=False)
            self.kind = None
            self.chunks = []
            self.rows = []
            self.manifests = []
            self.completions = []

        def handle_starttag(self, tag, attrs):
            attrs = dict(attrs)
            if tag == "script" and attrs.get("type") == "application/json":
                kind = attrs.get("class")
                if kind in ("history-row", "history-manifest", "history-completion"):
                    self.kind = kind
                    self.chunks = []

        def handle_data(self, data):
            if self.kind:
                self.chunks.append(data)

        def handle_endtag(self, tag):
            if tag == "script" and self.kind:
                value = json.loads("".join(self.chunks))
                {
                    "history-row": self.rows,
                    "history-manifest": self.manifests,
                    "history-completion": self.completions,
                }[self.kind].append(value)
                self.kind = None
                self.chunks = []

    parser = Parser()
    parser.feed(blob.decode("utf-8"))
    parser.close()
    manifests = parser.manifests
    if not manifests or any(m.get("format") != FORMAT for m in manifests):
        raise ValueError("BAD_HISTORY_FORMAT")
    ids = {m.get("archiveId") for m in manifests}
    if len(ids) != 1:
        raise ValueError("MIXED_HISTORY_ARCHIVES")
    total_parts = {c.get("parts") for c in parser.completions}
    if len(total_parts) != 1 or len(parser.completions) != len(manifests):
        raise ValueError("HISTORY_INCOMPLETE")
    expected = next(iter(total_parts))
    if (
        not isinstance(expected, int)
        or len(manifests) != expected
        or {m.get("part") for m in manifests} != set(range(1, expected + 1))
    ):
        raise ValueError("HISTORY_MISSING_PARTS")
    data = {name: [] for name in TABLES}
    seen = set()
    for item in parser.rows:
        if item.get("table") not in TABLES or not isinstance(item.get("row"), dict):
            raise ValueError("BAD_HISTORY_ROW")
        name = item["table"]
        row = item["row"]
        key = (name, row.get("id"))
        if not isinstance(row.get("id"), int) or key in seen:
            raise ValueError("DUPLICATE_HISTORY_ROW")
        seen.add(key)
        data[name].append(row)
    for name in TABLES:
        if len(data[name]) != sum(m.get("counts", {}).get(name, 0) for m in manifests):
            raise ValueError("HISTORY_COUNT_MISMATCH")
        if len(data[name]) != manifests[0].get("totalCounts", {}).get(name):
            raise ValueError("HISTORY_TOTAL_MISMATCH")
    return {
        "manifest": {
            "format": FORMAT,
            "schema_version": "history-html-v1",
            "archiveId": next(iter(ids)),
            "table_order": list(TABLES),
        },
        "data": data,
    }


async def merge_archive(session, payload):
    """Add missing history only; no wallet/config writes, no active chat revival.

    Parent identity conflicts abort atomically, including on SQLite without FK
    enforcement. Missing users become inactive zero-balance historical stubs;
    existing user profiles and balances are never overwritten.
    """
    from .backup import _coerce

    inserted = 0
    for name in TABLES:
        table = db.Base.metadata.tables[name]
        for row in payload["data"].get(name, []):
            row = _coerce(table, row)
            if name == "users":
                row = {k: v for k, v in row.items() if k in USER_COLUMNS}
                if row.get("platform") not in ("telegram", "bale"):
                    raise ValueError("BAD_HISTORY_PLATFORM")
            existing = (
                (await session.execute(select(table).where(table.c.id == row["id"])))
                .mappings()
                .first()
            )
            identity = {
                "users": ("platform", "platform_user_id"),
                "chats": ("user_a_id", "user_b_id"),
                "anon_threads": ("owner_id", "sender_id"),
                "chat_messages": ("chat_id", "sender_id", "text", "media_file_id"),
                "anon_messages": (
                    "thread_id",
                    "sender_id",
                    "recipient_id",
                    "text",
                    "media_file_id",
                ),
            }[name]
            if existing:
                if any(existing[k] != row.get(k) for k in identity):
                    raise ValueError(f"HISTORY_ID_CONFLICT:{name}:{row['id']}")
                continue
            for fk in table.foreign_keys:
                value = row.get(fk.parent.name)
                if value is not None and not await session.scalar(
                    select(fk.column).where(fk.column == value)
                ):
                    raise ValueError(
                        f"HISTORY_MISSING_PARENT:{name}:{fk.parent.name}:{value}"
                    )
            if name == "users":
                # Historical placeholder only, not an account/wallet restore.
                row.update(coin_balance=0, status="deleted", state=None)
            if name == "chats":
                row.update(
                    status="ended",
                    end_reason="archive_restore",
                    ended_at=row.get("ended_at") or db.utcnow(),
                    balance_message_a=None,
                    balance_message_b=None,
                )
            if name == "anon_threads":
                # Historical records are evidence, not permission to re-contact.
                row["status"] = "blocked"
            await session.execute(table.insert().values(**row))
            inserted += 1
    if session.bind.dialect.name == "postgresql":
        for name in TABLES:
            await session.execute(
                text(
                    "SELECT setval(pg_get_serial_sequence(:name, 'id'), GREATEST((SELECT COALESCE(MAX(id),1) FROM "
                    + name
                    + "),1), true)"
                ),
                {"name": name},
            )
    return {"tables": len(TABLES), "rows": inserted}
