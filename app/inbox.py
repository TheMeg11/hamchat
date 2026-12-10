"""Durable bounded update workers. ACK only after the inbox commit.

At-least-once delivery: domain idempotency protects money; remote Bot APIs do
not offer exactly-once send semantics. A crash after sending can repeat a reply.
"""
import asyncio
from contextvars import ContextVar
active_update = ContextVar("active_update", default=False)
import hashlib
import logging
from datetime import timedelta
from sqlalchemy import select, exists
from sqlalchemy.orm import aliased
from sqlalchemy.exc import IntegrityError
from . import db
from .config import settings, RUNTIME

log = logging.getLogger("kanar.inbox")
_wakeups = {}

# v2.15 incident fix: exceptions a retry can NEVER fix (programming errors).
# Previously every failure — including a TypeError — was re-queued with an
# exponential backoff (up to 300s, 8 attempts), and because the claim rule
# «no older open row of the same actor» holds, that one broken row blocked
# ALL of that user's later messages and button presses for minutes: the
# buttons spun, nothing arrived, then everything «suddenly» worked. Such rows
# now fail immediately so the actor's stream keeps flowing.
NON_RETRYABLE = (TypeError, AttributeError, KeyError, NameError, IndexError,
                 ImportError, ModuleNotFoundError, SyntaxError, AssertionError)

def wakeup(partition):
    return _wakeups.setdefault(partition, asyncio.Event())


def validate_update(payload):
    if not isinstance(payload, dict) or type(payload.get("update_id")) is not int:
        raise ValueError("invalid update_id")
    if not 0 <= payload["update_id"] < 2**63:
        raise ValueError("invalid update_id")
    for key in ("message", "edited_message", "callback_query", "pre_checkout_query"):
        if key in payload and not isinstance(payload[key], dict):
            raise ValueError("invalid update object")
        if key in payload:
            obj = payload[key]
            for field in ("from", "chat", "message", "successful_payment"):
                if field in obj and not isinstance(obj[field], dict):
                    raise ValueError("invalid nested object")
            for field, limit in (("text",4096),("caption",1024),("data",64)):
                if field in obj and (not isinstance(obj[field], str) or len(obj[field]) > limit):
                    raise ValueError("invalid text field")


async def enqueue(platform, payload):
    validate_update(payload)
    source = next((payload[k] for k in ("message", "edited_message", "callback_query", "pre_checkout_query") if payload.get(k)), {})
    actor = str((source.get("from") or {}).get("id") or (source.get("chat") or {}).get("id") or payload["update_id"])[:64]
    from .limits import message_limiter
    if not (source.get("successful_payment") or payload.get("pre_checkout_query")):
        if not message_limiter.allow(f"ingress:{platform}:{actor}", 120, 60):
            return
    partition = int.from_bytes(hashlib.sha256(f"{platform}:{actor}".encode()).digest()[:4], "big") % max(1, settings.update_workers)
    if payload.get("pre_checkout_query"):
        partition = checkout_lane()  # dedicated fast checkout lane
    async with db.session_scope() as session:
        try:
            async with session.begin_nested():
                session.add(db.UpdateInbox(platform=platform, update_id=payload["update_id"],
                    actor=actor, partition=partition, payload=payload))
                await session.flush()
        except IntegrityError:
            existing = (await session.execute(select(db.UpdateInbox.id).where(
                db.UpdateInbox.platform == platform, db.UpdateInbox.update_id == payload["update_id"]))).scalar_one_or_none()
            if existing is None:
                raise
    wakeup("shared" if partition != checkout_lane() else partition).set()


def checkout_lane() -> int:
    return max(1, settings.update_workers)


# v2.11 (speed): claims are serialised in-process (single-process deployment)
# so many workers can share the queue safely on SQLite too; Postgres also gets
# SKIP LOCKED. Per-actor ordering is kept by the «no older open row of the
# same actor» rule, so one person's updates still run strictly in order while
# different people are served in parallel.
_claim_locks: dict = {}


def _lock():
    loop = asyncio.get_running_loop()
    lock = _claim_locks.get(id(loop))
    if lock is None or getattr(lock, "_hamchat_loop", None) is not loop:
        _claim_locks.clear()   # one event loop per process; tests create many
        lock = _claim_locks[id(loop)] = asyncio.Lock()
        lock._hamchat_loop = loop
    return lock


async def _claim(partition):
    older = aliased(db.UpdateInbox)
    lane = checkout_lane()
    if partition is None:          # shared lane: every non-checkout partition
        where_part = db.UpdateInbox.partition != lane
        older_part = older.partition != lane
    else:
        where_part = db.UpdateInbox.partition == partition
        older_part = older.partition == partition if partition == lane else older.partition != lane
    async with _lock():
        async with db.session_scope() as s:
            row = (await s.execute(select(db.UpdateInbox).where(
                where_part,
                db.UpdateInbox.status.in_(["queued", "processing"]),
                db.UpdateInbox.available_at <= db.utcnow(),
                ~exists(select(older.id).where(older.platform == db.UpdateInbox.platform,
                    older.actor == db.UpdateInbox.actor, older_part, older.id < db.UpdateInbox.id,
                    older.status.in_(["queued", "processing"]))))
                .order_by(db.UpdateInbox.id).with_for_update(skip_locked=True).limit(1))).scalar_one_or_none()
            if row is None:
                return None
            row.status = "processing"
            row.attempts += 1
            row.available_at = db.utcnow() + timedelta(seconds=120)
            return row.id, row.payload, row.platform, row.attempts


async def process_one(partition=None):
    """Process one ready update. ``partition`` None = shared lane (all regular
    partitions); the checkout lane number = pre-checkout queries only; any
    other number = only that partition (kept for tooling/tests)."""
    from .bot import process_update
    if RUNTIME.get("restore_in_progress"):
        return False
    claimed = await _claim(partition)
    if claimed is None:
        return False
    rid, payload, platform, attempts = claimed
    RUNTIME["inbox_active"] = RUNTIME.get("inbox_active", 0) + 1
    context_token = active_update.set(True)
    try:
        await asyncio.wait_for(process_update(platform, payload), timeout=90)
        async with db.session_scope() as s:
            row = await s.get(db.UpdateInbox, rid)
            if row:
                row.status, row.payload, row.error = "done", {}, ""
    except asyncio.CancelledError:
        raise  # lease makes an unfinished item retryable after restart
    except Exception as exc:
        log.exception("update failed: inbox=%s attempt=%s", rid, attempts)
        permanent = isinstance(exc, NON_RETRYABLE)
        async with db.session_scope() as s:
            row = await s.get(db.UpdateInbox, rid)
            if row:
                # fail-fast for programming errors: never park the actor in a
                # minutes-long backoff that would stall their whole stream.
                row.status = ("failed" if permanent or attempts >= settings.update_max_attempts
                              else "queued")
                row.error = type(exc).__name__[:64]  # no tokens/content in error field
                row.available_at = db.utcnow() + timedelta(
                    seconds=0 if permanent else min(2 ** attempts, 60))
                if row.status == "failed":
                    s.add(db.AdminNotification(title="خطای پردازش پیام", body=f"Inbox #{rid}: {row.error}", severity="critical", route="/"))
    finally:
        active_update.reset(context_token)
        RUNTIME["inbox_active"] -= 1
    return True


async def worker(partition=None):
    """One update worker. ``partition`` None = shared lane."""
    key = "shared" if partition is None else partition
    while True:
        event = wakeup(key)
        event.clear()
        try:
            if await process_one(partition):
                continue
        except asyncio.CancelledError:
            raise
        except Exception:
            log.exception("inbox worker unavailable")
            await asyncio.sleep(1)
        try:
            await asyncio.wait_for(event.wait(), 5)
        except asyncio.TimeoutError:
            pass


def concurrency() -> int:
    n = max(1, int(getattr(settings, "update_concurrency", 0) or 0) or 1)
    try:
        if db.get_engine().dialect.name == "sqlite":
            n = min(n, 4)   # SQLite has one writer; more workers only add lock waits
    except Exception:
        pass
    return n


async def rebalance() -> int:
    """Startup fix-up: rows queued under a larger old UPDATE_WORKERS value
    would never be claimed by the shared lane's partition filter otherwise
    (only the checkout lane is special)."""
    from sqlalchemy import update
    lane = checkout_lane()
    async with db.session_scope() as s:
        res = await s.execute(update(db.UpdateInbox).where(
            db.UpdateInbox.status.in_(["queued", "processing"]),
            db.UpdateInbox.partition > lane).values(partition=0))
        return res.rowcount or 0
