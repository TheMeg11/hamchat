"""30-day local log retention with >100 KiB Telegram export (spec §36).

The structured JSON stdout logging for Railway is untouched; this module adds
a separate persistent local JSON log file with an atomic snapshot/export flow:

* Active file ``app-current.log`` receives redacted JSON lines (same
  redaction as :mod:`app.logging_config`).
* When the ACTIVE file grows past 100 KiB it is atomically renamed to a
  snapshot and a fresh active file is opened — log lines written during the
  export are never lost and the active file is never deleted by an export.
* The snapshot is delivered as a document ONLY to an explicitly configured,
  validated ``LOG_SUPERADMIN_TELEGRAM_ID``.  There is no fallback recipient:
  when it is unset or invalid, nothing is sent and the snapshot is retained
  for a later attempt (the health dashboard reports the unconfigured state).
  The snapshot is deleted only after Telegram confirms delivery; failures
  keep the file and retry with bounded attempts, and a ``log_exports`` row
  records status/timestamps for the health dashboard.
* Files older than 30 days are pruned at maintenance time.
"""
from __future__ import annotations

import hashlib
import logging
import logging.handlers
import os
import time
from datetime import timedelta
from pathlib import Path

from sqlalchemy import select

from . import db
from .config import RUNTIME, settings
from .logging_config import redact

EXPORT_THRESHOLD = 100 * 1024      # strictly greater than 100 KiB
RETENTION_DAYS = 30
MAX_ATTEMPTS = 12
LOG_DIR = Path(os.getenv("LOG_DIR", "logs"))
ACTIVE_NAME = "app-current.log"

log = logging.getLogger("hamchat.log_export")


class _JsonFileHandler(logging.StreamHandler):
    """Redacted JSON lines into the active local log file."""

    def __init__(self, path: Path):
        path.parent.mkdir(parents=True, exist_ok=True)
        super().__init__(open(path, "a", encoding="utf-8"))
        self.path = path

    def emit(self, record: logging.LogRecord) -> None:  # pragma: no cover
        try:
            import json
            from datetime import datetime, timezone
            message = record.getMessage()
            if record.exc_info:
                message += "\n" + self.format(record)
            self.stream.write(json.dumps({
                "timestamp": datetime.fromtimestamp(record.created, timezone.utc)
                .isoformat(timespec="milliseconds").replace("+00:00", "Z"),
                "level": record.levelname.lower(),
                "logger": record.name,
                "message": redact(message),
            }, ensure_ascii=False, separators=(",", ":")) + "\n")
            self.stream.flush()
        except Exception:
            self.handleError(record)


def active_path() -> Path:
    return LOG_DIR / ACTIVE_NAME


def install() -> None:
    """Attach the local file handler (called once at process start)."""
    if RUNTIME.get("log_file_handler"):
        return
    handler = _JsonFileHandler(active_path())
    handler.setLevel(logging.INFO)
    handler.setFormatter(logging.Formatter("%(message)s"))
    logging.getLogger().addHandler(handler)
    RUNTIME["log_file_handler"] = handler


def superadmin_id() -> int | None:
    """Validated destination — only an explicit LOG_SUPERADMIN_TELEGRAM_ID.

    There is deliberately NO fallback: an unset, invalid or non-positive value
    means "no destination", so pending snapshots are retained (never sent to
    the backup owner, a normal admin, or any other assumed recipient).
    """
    try:
        explicit = int(getattr(settings, "log_superadmin_telegram_id", 0) or 0)
    except (TypeError, ValueError):
        return None
    # Telegram user ids are positive integers; group/channel ids are negative.
    if explicit <= 0:
        return None
    return explicit


def _snapshot_name() -> str:
    stamp = time.strftime("%Y%m%d-%H%M%S", time.gmtime())
    return f"app-snapshot-{stamp}-{os.getpid()}.log"


async def maybe_rotate() -> bool:
    """Atomically snapshot the active file once it exceeds 100 KiB."""
    path = active_path()
    if not path.exists() or path.stat().st_size <= EXPORT_THRESHOLD:
        return False
    handler = RUNTIME.get("log_file_handler")
    if handler is not None:
        try:
            handler.stream.close()
        except Exception:  # noqa: BLE001
            pass
    snap = LOG_DIR / _snapshot_name()
    os.rename(path, snap)                       # atomic on the same filesystem
    if handler is not None:
        handler.stream = open(path, "a", encoding="utf-8")
    else:
        # Rotation must always leave an ACTIVE file behind, so later log
        # lines are never written into a rotated snapshot.
        path.touch()
    data = snap.read_bytes()
    row = db.LogExport(filename=snap.name, size_bytes=len(data),
                       sha256=hashlib.sha256(data).hexdigest(), status="pending")
    async with db.session_scope() as s:
        s.add(row)
        await s.flush()
        rid = row.id
    log.info("log snapshot created %s (%d bytes, export #%d)",
             snap.name, len(data), rid)
    return True


async def deliver_pending(bot=None) -> int:
    """Deliver pending snapshots to the Telegram superadmin (idempotent).

    A snapshot with a ``delivering`` row is never re-sent blindly: rows keep
    ``attempts`` bounded and the file survives every failure for retry.
    """
    from .platform import PlatformError
    bot = bot or RUNTIME.get("adapter_telegram")
    if bot is None:
        return 0
    dest = superadmin_id()
    if dest is None:
        return 0
    delivered = 0
    async with db.session_scope() as s:
        rows = list((await s.execute(select(db.LogExport).where(
            db.LogExport.status.in_(["pending", "failed", "delivering"]),
            db.LogExport.attempts < MAX_ATTEMPTS)
            .order_by(db.LogExport.id))).scalars())
        for row in rows:
            snap = LOG_DIR / row.filename
            if not snap.exists():
                # Completed earlier but the row missed its update (crash):
                # nothing left to deliver — close the row conservatively.
                row.status = "delivered"
                row.delivered_at = row.delivered_at or db.utcnow()
                row.error = "snapshot file missing; treated as delivered"
                continue
            if row.status == "delivering" and row.attempts >= 1:
                # A previous delivery attempt is uncertain (crash mid-send).
                # Retry is allowed (the superadmin can delete a duplicate);
                # the bounded attempts stop uncontrolled repeats.
                pass
            row.status = "delivering"
            row.attempts += 1
            await s.commit()
            try:
                data = snap.read_bytes()
                await bot.call("sendDocument", {
                    "chat_id": dest,
                    "caption": (f"🧾 HamChat log snapshot\n"
                                f"file: {row.filename}\n"
                                f"size: {len(data)} B | sha256: {row.sha256[:16]}…"),
                }, files={"document": (row.filename, data)})
            except (PlatformError, OSError) as exc:
                row.status = "failed"
                row.error = str(exc)[:500]
                log.warning("log export delivery failed for %s: %s",
                            row.filename, exc)
                continue
            row.status = "delivered"
            row.delivered_at = db.utcnow()
            row.error = None
            # Delete ONLY the delivered snapshot — never the active file.
            try:
                snap.unlink()
            except OSError:
                pass
            delivered += 1
    return delivered


def prune_old() -> int:
    """30-day retention for local log files."""
    cutoff = time.time() - RETENTION_DAYS * 86400
    removed = 0
    if not LOG_DIR.exists():
        return 0
    for f in LOG_DIR.glob("app-*.log"):
        try:
            if f.name == ACTIVE_NAME:
                continue
            if f.stat().st_mtime < cutoff:
                f.unlink()
                removed += 1
        except OSError:
            continue
    return removed


async def maintenance(bot=None) -> dict:
    """One scheduler tick: rotate if needed, deliver, prune."""
    rotated = await maybe_rotate()
    delivered = await deliver_pending(bot)
    pruned = prune_old()
    return {"rotated": rotated, "delivered": delivered, "pruned": pruned}
